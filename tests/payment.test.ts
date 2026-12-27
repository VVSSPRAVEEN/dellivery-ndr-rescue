import { createServer } from "node:http";
import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/server/config.js";
import { ConversationService } from "../src/server/conversation.js";
import { encryptSecret } from "../src/server/crypto.js";
import type { LlmInterpretInput, SemanticOutcome } from "../src/server/llm.js";
import { Scheduler } from "../src/server/scheduler.js";
import type {
  Store,
  WriteIntentInsert,
  WriteIntentPatch,
  WriteIntentRecord,
} from "../src/server/store.js";
import { TmsClient, type TmsWriteOutcome } from "../src/server/tms.js";
import { opsDetail, opsSummary } from "../src/server/views.js";
import { Writeback, idempotencyKeyFor } from "../src/server/writeback.js";
import type { WriteResult, WritebackService } from "../src/server/writeback.js";
import {
  isCodPayment,
  isExactPrepaidPayment,
  normalizePaymentState,
} from "../src/shared/domain.js";
import type {
  BrandConfig,
  ConversationRecord,
  Language,
  PaymentMode,
  PaymentState,
  PendingAction,
  Shipment,
} from "../src/shared/domain.js";

const awb = "DLV717C100001";
const testSecret = "payment-test-application-secret-0123456789";
const paymentUrl = "https://pay.dellivery.example/private/token-123";
const config = loadConfig({
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  APP_SECRET: testSecret,
  SESSION_SECRET: "payment-test-session-secret-0123456789",
  PAYMENT_RECHECK_DELAY_MS: "60000",
});
const now = new Date("2026-12-24T09:00:00.000Z");

const brand: BrandConfig = {
  brand: "dellivery",
  displayName: "Dellivery",
  tone: "friendly",
  allowedActions: ["reattempt", "address_update", "prepaid", "rto"],
  languages: ["en", "hi", "hinglish", "ta"],
};

function applyIntentPatch(record: WriteIntentRecord, patch: WriteIntentPatch): WriteIntentRecord {
  return {
    ...record,
    ...(patch.state === undefined ? {} : { state: patch.state }),
    ...(patch.attempts === undefined ? {} : { attempts: patch.attempts }),
    ...(patch.lastStatus === undefined ? {} : { lastStatus: patch.lastStatus }),
    ...(patch.errorCode === undefined ? {} : { errorCode: patch.errorCode }),
    ...(patch.errorMessage === undefined ? {} : { errorMessage: patch.errorMessage }),
    ...(patch.response === undefined ? {} : { response: patch.response }),
    ...(patch.nextRetryAt === undefined ? {} : { nextRetryAt: patch.nextRetryAt }),
    ...(patch.confirmedAt === undefined ? {} : { confirmedAt: patch.confirmedAt }),
    updatedAt: new Date(),
  };
}

function makeIntent(overrides: Partial<WriteIntentRecord> = {}): WriteIntentRecord {
  return {
    id: "wi_pay_1",
    conversationId: "conv_pay_test",
    action: "prepaid",
    awb,
    idempotencyKey: idempotencyKeyFor(awb, "prepaid", { mode: "prepaid" }),
    payload: { mode: "prepaid" },
    state: "payment_pending",
    attempts: 1,
    lastStatus: 200,
    errorCode: "PAYMENT_PENDING",
    errorMessage: "Prepaid conversion is awaiting payment confirmation",
    response: { payment_mode: "PREPAID_PENDING", payment_link: paymentUrl },
    nextRetryAt: null,
    confirmedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeWritebackStore(
  initial: WriteIntentRecord | null = null,
): { readonly store: Store; readonly current: () => WriteIntentRecord | null } {
  let current: WriteIntentRecord | null = initial;
  const store = {
    async getWriteIntentByKey(): Promise<WriteIntentRecord | null> {
      return current;
    },
    async insertWriteIntent(input: WriteIntentInsert): Promise<WriteIntentRecord> {
      current = {
        id: input.id,
        conversationId: input.conversationId,
        action: input.action,
        awb: input.awb,
        idempotencyKey: input.idempotencyKey,
        payload: input.payload,
        state: "pending",
        attempts: 0,
        lastStatus: null,
        errorCode: null,
        errorMessage: null,
        response: null,
        nextRetryAt: null,
        confirmedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      return current;
    },
    async claimWriteIntent(): Promise<WriteIntentRecord | null> {
      if (current === null) return null;
      current = {
        ...current,
        state: "in_progress",
        nextRetryAt: new Date(Date.now() + 10 * 60_000),
      };
      return current;
    },
    async updateWriteIntent(_id: string, patch: WriteIntentPatch): Promise<WriteIntentRecord | null> {
      if (current === null) return null;
      current = applyIntentPatch(current, patch);
      return current;
    },
    async getWriteIntent(): Promise<WriteIntentRecord | null> {
      return current;
    },
  } as unknown as Store;
  return { store, current: () => current };
}

function shipment(
  paymentMode: string,
  options: { readonly link?: string; readonly status?: string } = {},
): Shipment {
  return {
    awb,
    status: options.status ?? "NDR_PENDING",
    payment_mode: paymentMode,
    ...(options.link === undefined ? {} : { payment_link: options.link }),
    next_attempt: null,
    opted_out: false,
  };
}

function fakeTms(
  reads: readonly Shipment[],
  writeOutcome: TmsWriteOutcome = {
    kind: "success",
    status: 200,
    body: { payment_mode: "PREPAID_PENDING", payment_link: paymentUrl },
  },
): {
  readonly client: TmsClient;
  readonly getShipment: ReturnType<typeof vi.fn>;
  readonly writeShipment: ReturnType<typeof vi.fn>;
} {
  const getShipment = vi.fn();
  for (const read of reads) getShipment.mockResolvedValueOnce(read);
  const writeShipment = vi.fn(async () => writeOutcome);
  return {
    client: {
      getShipment,
      writeShipment,
      getPincode: vi.fn(),
    } as unknown as TmsClient,
    getShipment,
    writeShipment,
  };
}

describe("payment state normalization", () => {
  it("accepts only exact normalized COD, PREPAID and PREPAID_PENDING states", () => {
    expect(normalizePaymentState(" COD ")).toBe("cod");
    expect(normalizePaymentState("prepaid")).toBe("prepaid");
    expect(normalizePaymentState("prepaid-pending")).toBe("prepaid_pending");
    expect(normalizePaymentState("PREPAID_PENDING")).toBe("prepaid_pending");
    expect(normalizePaymentState("PREPAID-PENDING-EXTRA")).toBe("unknown");
    expect(normalizePaymentState("PREPAID PAID")).toBe("unknown");
    expect(normalizePaymentState("cop")).toBe("unknown");
    expect(normalizePaymentState(null)).toBe("unknown");
  });

  it("never treats PREPAID_PENDING or lookalikes as confirmed prepaid", () => {
    expect(isExactPrepaidPayment("PREPAID")).toBe(true);
    expect(isExactPrepaidPayment(" prepaid ")).toBe(true);
    expect(isExactPrepaidPayment("PREPAID_PENDING")).toBe(false);
    expect(isExactPrepaidPayment("PREPAID-EXTRA")).toBe(false);
    expect(isCodPayment("COD")).toBe(true);
    expect(isCodPayment("prepaid_pending")).toBe(false);
  });
});

describe("TMS prepaid writes are not retried", () => {
  it("performs a single POST for prepaid even when TMS returns 500", async () => {
    let requests = 0;
    const server = createServer((request, response) => {
      request.resume();
      requests += 1;
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { code: "TMS_ERROR", message: "outage" } }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Unexpected address");
    const limiterPool = {
      connect: async () => ({
        query: async (sql: string) => {
          if (sql.includes("COUNT(*)")) return { rows: [{ request_count: 0, oldest_at: null }] };
          return { rows: [] };
        },
        release: () => undefined,
      }),
    } as unknown as Pool;
    const tms = new TmsClient(limiterPool, {
      baseUrl: `http://127.0.0.1:${address.port}`,
      rateLimitPerMinute: 30,
      requestTimeoutMs: 2000,
      maxAttempts: 3,
    });
    try {
      const result = await tms.writeShipment(
        "test-key",
        awb,
        "prepaid",
        { mode: "prepaid" },
        "idem-payment-test",
      );
      expect(result).toMatchObject({ kind: "unknown", status: 500, code: "TMS_ERROR" });
      expect(requests).toBe(1);
    } finally {
      await tms.close();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error === undefined ? resolve() : reject(error)));
      });
    }
  });
});

describe("Writeback payment lifecycle", () => {
  it("maps a TMS response waiting for payment to payment_pending after reconciliation", async () => {
    const { store, current } = makeWritebackStore();
    const tms = fakeTms(
      [
        shipment("COD"),
        shipment("PREPAID_PENDING", { link: paymentUrl }),
      ],
      {
        kind: "success",
        status: 200,
        body: { payment_mode: "PREPAID_PENDING", payment_link: paymentUrl },
      },
    );
    const writeback = new Writeback(store, tms.client);

    const result = await writeback.execute({
      conversationId: "conv_pay_test",
      awb,
      apiKey: "tms-key",
      action: "prepaid",
      payload: { mode: "prepaid" },
    });

    expect(result).toMatchObject({
      kind: "payment_pending",
      code: "PAYMENT_PENDING",
      paymentState: "prepaid_pending",
      paymentLink: paymentUrl,
    });
    expect(tms.writeShipment).toHaveBeenCalledTimes(1);
    expect(tms.getShipment).toHaveBeenCalledTimes(2);
    expect(current()).toMatchObject({ state: "payment_pending", nextRetryAt: null });
  });

  it("does not POST when the precheck already reports PREPAID_PENDING", async () => {
    const { store, current } = makeWritebackStore();
    const tms = fakeTms([shipment("PREPAID_PENDING", { link: paymentUrl })]);
    const writeback = new Writeback(store, tms.client);

    const result = await writeback.execute({
      conversationId: "conv_pay_test",
      awb,
      apiKey: "tms-key",
      action: "prepaid",
      payload: { mode: "prepaid" },
    });

    expect(result).toMatchObject({ kind: "payment_pending", paymentState: "prepaid_pending" });
    expect(tms.writeShipment).not.toHaveBeenCalled();
    expect(current()?.state).toBe("payment_pending");
  });

  it("reconciles an existing failed prepaid intent with GET only and confirms exact PREPAID", async () => {
    const { store, current } = makeWritebackStore(
      makeIntent({
        state: "failed",
        errorCode: "NETWORK_TIMEOUT",
        nextRetryAt: new Date(Date.now() - 60_000),
      }),
    );
    const tms = fakeTms([shipment("PREPAID")]);
    const writeback = new Writeback(store, tms.client);

    const result = await writeback.execute({
      conversationId: "conv_pay_test",
      awb,
      apiKey: "tms-key",
      action: "prepaid",
      payload: { mode: "prepaid" },
    });

    expect(result).toMatchObject({ kind: "success", verifiedBy: "reconcile" });
    expect(tms.writeShipment).not.toHaveBeenCalled();
    expect(tms.getShipment).toHaveBeenCalledTimes(1);
    expect(current()).toMatchObject({ state: "confirmed", errorCode: null, nextRetryAt: null });
  });

  it("fails an existing failed prepaid intent when GET still shows COD or an unknown mode", async () => {
    for (const [mode, expectedCode] of [
      ["COD", "PAYMENT_NOT_CONFIRMED"],
      ["PREPAID_EXTRA", "PAYMENT_MODE_NOT_COD"],
    ] as const) {
      const { store, current } = makeWritebackStore(
        makeIntent({
          state: "failed",
          errorCode: "NETWORK_TIMEOUT",
          nextRetryAt: new Date(Date.now() - 60_000),
        }),
      );
      const tms = fakeTms([shipment(mode)]);
      const writeback = new Writeback(store, tms.client);
      const result = await writeback.execute({
        conversationId: "conv_pay_test",
        awb,
        apiKey: "tms-key",
        action: "prepaid",
        payload: { mode: "prepaid" },
      });
      expect(result).toMatchObject({ kind: "failed", code: expectedCode });
      expect(tms.writeShipment).not.toHaveBeenCalled();
      expect(current()).toMatchObject({ state: "failed", nextRetryAt: null });
    }
  });

  it("claims and sends one prepaid POST for an abandoned pending intent", async () => {
    const { store, current } = makeWritebackStore(
      makeIntent({
        state: "pending",
        attempts: 0,
        lastStatus: null,
        errorCode: null,
        errorMessage: null,
        response: null,
      }),
    );
    const tms = fakeTms([
      shipment("COD"),
      shipment("PREPAID_PENDING", { link: paymentUrl }),
    ]);
    const writeback = new Writeback(store, tms.client);

    const result = await writeback.execute({
      conversationId: "conv_pay_test",
      awb,
      apiKey: "tms-key",
      action: "prepaid",
      payload: { mode: "prepaid" },
    });

    expect(result).toMatchObject({ kind: "payment_pending", paymentLink: paymentUrl });
    expect(tms.writeShipment).toHaveBeenCalledTimes(1);
    expect(current()).toMatchObject({ state: "payment_pending", nextRetryAt: null });
  });

  it("returns a stored payment_pending intent without contacting TMS", async () => {
    const { store } = makeWritebackStore(makeIntent());
    const tms = fakeTms([]);
    const writeback = new Writeback(store, tms.client);
    const result = await writeback.execute({
      conversationId: "conv_pay_test",
      awb,
      apiKey: "tms-key",
      action: "prepaid",
      payload: { mode: "prepaid" },
    });
    expect(result).toMatchObject({ kind: "payment_pending", paymentLink: paymentUrl });
    expect(tms.getShipment).not.toHaveBeenCalled();
    expect(tms.writeShipment).not.toHaveBeenCalled();
  });
});

function baseConversation(overrides: Partial<ConversationRecord> = {}): ConversationRecord {
  const createdAt = new Date("2026-12-24T03:00:00.000Z");
  return {
    id: "conv_pay_test",
    publicToken: "tok_pay_test_public_token_1234567890",
    awb,
    tmsKeyEnc: encryptSecret("tms-key", testSecret),
    brand: "dellivery",
    customerName: "Asha Rao",
    customerPhone: "9876543210",
    language: "en",
    ndrReason: "CUSTOMER_NOT_REACHABLE",
    ndrAttemptedAt: createdAt,
    paymentMode: "COD",
    paymentState: "cod",
    paymentLink: null,
    paymentLinkSentAt: null,
    paymentConfirmedAt: null,
    paymentConfirmationSource: null,
    paymentLastCheckedAt: null,
    paymentNextCheckAt: null,
    codAmount: 499,
    addressLine1: "12 Lake View Road",
    addressCity: "Bengaluru",
    addressPincode: "560001",
    status: "open",
    outcomeAction: null,
    pending: null,
    needsOps: false,
    takeover: false,
    reminderSentAt: null,
    reminderDueAt: null,
    handoffDueAt: null,
    voiceCalledAt: null,
    outcomeVerifiedAt: null,
    firstContactedAt: createdAt,
    lastMessageAt: createdAt,
    lastUserAt: createdAt,
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

const prepaidPendingAction: PendingAction = {
  action: "prepaid",
  stage: "confirming",
  data: { dayOffset: null, slot: null, line1: null, landmark: null, pincode: null, city: null },
};

function classified(kind: "prepaid" | "affirmative" | "unknown" | "abuse"): SemanticOutcome {
  return {
    kind: "classified",
    interpretation: {
      intent: kind,
      confidence: 0.95,
      language: "en",
      dayOffset: null,
      slot: null,
      classification: {
        kind,
        retry: { dayOffset: null, slot: null, dayIssue: null },
        address: { line1: null, landmark: null, city: null, pincode: null },
      },
      disruptions: [],
      model: "stub-model",
      totalTokens: 10,
      costInr: 0.01,
    },
  } as unknown as SemanticOutcome;
}

interface ConversationHarnessOptions {
  readonly conversation?: Partial<ConversationRecord>;
  readonly semantic?: { readonly interpret: (input: LlmInterpretInput) => Promise<SemanticOutcome> } | null;
  readonly shipment?: Shipment;
  readonly shipmentError?: Error;
  readonly writeResult?: WriteResult;
  readonly intents?: readonly WriteIntentRecord[];
  readonly duePaymentIds?: readonly string[];
  readonly dueWriteIntents?: readonly WriteIntentRecord[];
  readonly priorMessages?: readonly { readonly sender: string; readonly text: string; readonly kind: string }[];
}

function makeConversationHarness(options: ConversationHarnessOptions = {}) {
  let conversation = baseConversation(options.conversation);
  const messages: Array<{ readonly sender: string; readonly text: string; readonly kind: string }> = [
    ...(options.priorMessages ?? []),
  ];
  const timeline: Array<{ readonly eventType: string; readonly detail: Readonly<Record<string, unknown>> | null }> = [];
  const intents: WriteIntentRecord[] = [...(options.intents ?? [])];
  const duePaymentIds = options.duePaymentIds ?? [];
  const query = vi.fn(async () => ({ rows: [] }));
  const release = vi.fn();
  const connect = vi.fn(async () => ({ query, release }));
  const store = {
    pool: { connect },
    getConversation: vi.fn(async () => conversation),
    getBrandConfig: vi.fn(async () => brand),
    listMessages: vi.fn(async () =>
      messages.map((message, index) => ({
        id: index + 1,
        conversationId: conversation.id,
        sender: message.sender,
        body: message.text,
        kind: message.kind,
        createdAt: now,
      })),
    ),
    addMessage: vi.fn(async (id: string, sender: string, text: string, kind: string) => {
      messages.push({ sender, text, kind });
      return { id: messages.length, conversationId: id, sender, text, kind, createdAt: now };
    }),
    updateConversation: vi.fn(async (_id: string, patch: Partial<ConversationRecord>) => {
      conversation = { ...conversation, ...patch, updatedAt: new Date() };
      return conversation;
    }),
    addTimeline: vi.fn(
      async (_id: string, eventType: string, detail: Readonly<Record<string, unknown>> | null = null) => {
        timeline.push({ eventType, detail });
        return { id: timeline.length, conversationId: _id, eventType, detail, createdAt: now };
      },
    ),
    addCost: vi.fn(async () => undefined),
    listWriteIntents: vi.fn(async () => intents),
    updateWriteIntent: vi.fn(async (id: string, patch: WriteIntentPatch) => {
      const index = intents.findIndex((intent) => intent.id === id);
      if (index < 0) return null;
      const next = applyIntentPatch(intents[index]!, patch);
      intents[index] = next;
      return next;
    }),
    listDuePaymentRecheckIds: vi.fn(async () => duePaymentIds),
    listDueReminderIds: vi.fn(async () => []),
    listDueHandoffIds: vi.fn(async () => []),
    listDueWriteIntents: vi.fn(async () => options.dueWriteIntents ?? []),
  } as unknown as Store;

  const getShipment = vi.fn(async () => {
    if (options.shipmentError !== undefined) throw options.shipmentError;
    return options.shipment ?? shipment("COD");
  });
  const writeShipment = vi.fn();
  const tms = { getShipment, writeShipment, getPincode: vi.fn() } as unknown as TmsClient;
  const execute = vi.fn(
    async (): Promise<WriteResult> =>
      options.writeResult ?? {
        kind: "success",
        code: "CONFIRMED",
        response: { status: "NDR_PENDING" },
        paymentLink: null,
        nextAttempt: null,
        verifiedBy: "response",
      },
  );
  const writeback = { execute } as unknown as WritebackService;
  const service = new ConversationService(
    store,
    tms,
    writeback,
    config,
    options.semantic ?? null,
    null,
    null,
  );
  return { service, store, tms, getShipment, writeShipment, execute, messages, timeline, intents, conversation: () => conversation };
}

describe("ConversationService prepaid gating and pending lifecycle", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each<PaymentState>(["prepaid", "prepaid_pending", "unknown"])(
    "rejects a prepaid offer when the stored payment state is %s",
    async (paymentState) => {
      const harness = makeConversationHarness({
        conversation: { paymentState, pending: null },
        semantic: { interpret: vi.fn(async () => classified("prepaid")) },
      });
      const outcome = await harness.service.receiveMessage("conv_pay_test", "Can I pay online?");
      expect(harness.execute).not.toHaveBeenCalled();
      expect(outcome.conversation.pending).toBeNull();
      expect(harness.timeline.some((event) => event.eventType === "prepaid_offer_rejected")).toBe(true);
      expect(outcome.replies).toHaveLength(1);
    },
  );

  it("moves a confirmed COD prepaid request into payment_pending", async () => {
    const harness = makeConversationHarness({
      conversation: { paymentState: "cod", pending: prepaidPendingAction },
      semantic: { interpret: vi.fn(async () => classified("affirmative")) },
      writeResult: {
        kind: "payment_pending",
        code: "PAYMENT_PENDING",
        message: "awaiting payment",
        paymentLink: paymentUrl,
        verifiedBy: "reconcile",
        paymentState: "prepaid_pending",
      },
    });
    const outcome = await harness.service.receiveMessage("conv_pay_test", "Yes, send the link");
    expect(harness.execute).toHaveBeenCalledWith(expect.objectContaining({ action: "prepaid" }));
    expect(outcome.conversation).toMatchObject({
      status: "payment_pending",
      paymentState: "prepaid_pending",
      paymentLink: paymentUrl,
      pending: null,
      reminderDueAt: null,
      handoffDueAt: null,
    });
    expect(outcome.conversation.paymentLinkSentAt).toBeInstanceOf(Date);
    expect(outcome.conversation.paymentNextCheckAt).toBeInstanceOf(Date);
    expect(outcome.replies[0]).toContain(paymentUrl);
    expect(harness.timeline.some((event) => event.eventType === "payment_pending")).toBe(true);
  });

  it("confirms a background payment recheck and closes the pending write intent", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const intent = makeIntent({
      conversationId: "conv_pay_test",
      state: "payment_pending",
      response: { payment_mode: "PREPAID_PENDING", payment_link: paymentUrl },
    });
    const harness = makeConversationHarness({
      conversation: {
        status: "payment_pending",
        paymentState: "prepaid_pending",
        paymentLink: paymentUrl,
        paymentNextCheckAt: new Date(now.getTime() - 1000),
      },
      shipment: shipment("PREPAID", { link: paymentUrl }),
      intents: [intent],
      duePaymentIds: ["conv_pay_test"],
    });
    const scheduler = new Scheduler(harness.store, harness.service, 60_000);
    const result = await scheduler.runOnce(now);

    expect(result).toMatchObject({
      paymentRechecksChecked: 1,
      paymentRechecksConfirmed: 1,
      paymentRechecksPending: 0,
      paymentRechecksFailed: 0,
    });
    expect(harness.getShipment).toHaveBeenCalledTimes(1);
    expect(harness.writeShipment).not.toHaveBeenCalled();
    expect(harness.conversation()).toMatchObject({
      status: "rescued",
      outcomeAction: "prepaid",
      paymentState: "prepaid",
      paymentConfirmationSource: "tms_get_reconciliation",
      paymentConfirmedAt: now,
      paymentNextCheckAt: null,
    });
    expect(harness.intents[0]).toMatchObject({
      state: "confirmed",
      errorCode: null,
      errorMessage: null,
      nextRetryAt: null,
      confirmedAt: now,
    });
    expect(harness.intents[0]?.response).toMatchObject({ payment_mode: "PREPAID" });
    expect(harness.timeline.map((event) => event.eventType)).toContain("payment_confirmed");
    expect(harness.messages).toHaveLength(1);
    expect(harness.messages[0]).toMatchObject({ sender: "agent", kind: "payment_confirmed" });
    expect(harness.messages[0]?.text).not.toContain(paymentUrl);
    expect(harness.store.addCost).toHaveBeenCalledWith(
      "conv_pay_test",
      "outbound_message",
      config.outboundMessageCostInr,
      "payment_confirmed",
    );
    expect(harness.conversation().lastMessageAt).toEqual(now);
  });

  it("does not send duplicate pending replies when pending recovery is repeated", async () => {
    const intent = makeIntent({
      state: "unknown",
      errorCode: "UNKNOWN",
      errorMessage: "Write outcome unknown",
      nextRetryAt: new Date(now.getTime() - 1000),
    });
    const harness = makeConversationHarness({
      conversation: { status: "needs_ops", needsOps: true },
      writeResult: {
        kind: "payment_pending",
        code: "PAYMENT_PENDING",
        message: "awaiting payment",
        paymentLink: paymentUrl,
        verifiedBy: "reconcile",
        paymentState: "prepaid_pending",
      },
      intents: [intent],
      dueWriteIntents: [intent],
    });

    const first = await harness.service.reconcileDueWriteIntents(now);
    const second = await harness.service.reconcileDueWriteIntents(now);

    expect(first.pending).toBe(1);
    expect(second.pending).toBe(1);
    expect(harness.conversation().status).toBe("payment_pending");
    expect(harness.messages.filter((message) => message.kind === "payment_pending")).toHaveLength(1);
  });

  it("delivers a newly available link when pending recovery previously had no link", async () => {
    const intent = makeIntent({
      state: "unknown",
      errorCode: "UNKNOWN",
      errorMessage: "Write outcome unknown",
      nextRetryAt: new Date(now.getTime() - 1000),
    });
    const harness = makeConversationHarness({
      conversation: {
        status: "payment_pending",
        paymentState: "prepaid_pending",
        paymentLink: null,
        paymentLinkSentAt: null,
        paymentNextCheckAt: new Date(now.getTime() - 1000),
      },
      writeResult: {
        kind: "payment_pending",
        code: "PAYMENT_PENDING",
        message: "awaiting payment",
        paymentLink: paymentUrl,
        verifiedBy: "reconcile",
        paymentState: "prepaid_pending",
      },
      intents: [intent],
      dueWriteIntents: [intent],
    });

    await harness.service.reconcileDueWriteIntents(now);

    expect(harness.messages.filter((message) => message.kind === "payment_pending")).toHaveLength(1);
    expect(harness.messages[0]?.text).toContain(paymentUrl);
    expect(harness.conversation().paymentLink).toBe(paymentUrl);
    expect(harness.conversation().paymentLinkSentAt).toBeInstanceOf(Date);
  });

  it("confirms on a customer message recheck and updates the intent", async () => {
    const harness = makeConversationHarness({
      conversation: {
        status: "payment_pending",
        paymentState: "prepaid_pending",
        paymentLink: paymentUrl,
        paymentNextCheckAt: new Date(now.getTime() + 60_000),
      },
      semantic: { interpret: vi.fn(async () => classified("affirmative")) },
      shipment: shipment("PREPAID"),
      intents: [makeIntent({ conversationId: "conv_pay_test" })],
    });
    const outcome = await harness.service.receiveMessage("conv_pay_test", "I have paid now");
    expect(outcome.conversation.status).toBe("rescued");
    expect(outcome.conversation.paymentConfirmationSource).toBe("tms_get_reconciliation");
    expect(harness.intents[0]?.state).toBe("confirmed");
    expect(harness.writeShipment).not.toHaveBeenCalled();
  });

  it("keeps payment_pending when a recheck still reports PREPAID_PENDING", async () => {
    const intent = makeIntent({ conversationId: "conv_pay_test" });
    const harness = makeConversationHarness({
      conversation: {
        status: "payment_pending",
        paymentState: "prepaid_pending",
        paymentLink: paymentUrl,
        paymentNextCheckAt: new Date(now.getTime() - 1000),
      },
      shipment: shipment("PREPAID_PENDING", { link: paymentUrl }),
      intents: [intent],
      duePaymentIds: ["conv_pay_test"],
    });
    const outcome = await harness.service.reconcileDuePaymentRechecks(now);
    expect(outcome).toEqual({ checked: 1, confirmed: 0, pending: 1, failed: 0 });
    expect(harness.conversation().status).toBe("payment_pending");
    expect(harness.conversation().paymentNextCheckAt).toEqual(
      new Date(now.getTime() + config.paymentRecheckDelayMs),
    );
    expect(harness.intents[0]?.state).toBe("payment_pending");
    expect(harness.timeline.some((event) => event.eventType === "payment_recheck")).toBe(true);
  });

  it.each([
    ["COD", "cod", "PAYMENT_NOT_CONFIRMED"],
    ["PREPAID-EXTRA", "unknown", "PAYMENT_MODE_NOT_COD"],
  ] as const)(
    "fails closed when a scheduled recheck reports %s",
    async (rawPaymentMode, expectedState, expectedCode) => {
      const intent = makeIntent({ conversationId: "conv_pay_test" });
      const harness = makeConversationHarness({
        conversation: {
          status: "payment_pending",
          paymentState: "prepaid_pending",
          paymentLink: paymentUrl,
          paymentNextCheckAt: new Date(now.getTime() - 1000),
        },
        shipment: shipment(rawPaymentMode),
        intents: [intent],
        duePaymentIds: ["conv_pay_test"],
      });

      const outcome = await harness.service.reconcileDuePaymentRechecks(now);

      expect(outcome).toEqual({ checked: 1, confirmed: 0, pending: 0, failed: 1 });
      expect(harness.conversation()).toMatchObject({
        status: "needs_ops",
        needsOps: true,
        paymentState: expectedState,
        paymentNextCheckAt: null,
      });
      expect(harness.intents[0]).toMatchObject({
        state: "failed",
        errorCode: expectedCode,
        nextRetryAt: null,
      });
      expect(harness.timeline).toContainEqual(
        expect.objectContaining({
          eventType: "payment_recheck_failed",
          detail: expect.objectContaining({ state: expectedState, code: expectedCode }),
        }),
      );
      expect(harness.writeShipment).not.toHaveBeenCalled();
    },
  );

  it("fails closed when the scheduled payment status check errors", async () => {
    const intent = makeIntent({ conversationId: "conv_pay_test" });
    const harness = makeConversationHarness({
      conversation: {
        status: "payment_pending",
        paymentState: "prepaid_pending",
        paymentLink: paymentUrl,
        paymentNextCheckAt: new Date(now.getTime() - 1000),
      },
      shipmentError: new Error("network unavailable"),
      intents: [intent],
      duePaymentIds: ["conv_pay_test"],
    });

    const outcome = await harness.service.reconcileDuePaymentRechecks(now);

    expect(outcome).toEqual({ checked: 1, confirmed: 0, pending: 0, failed: 1 });
    expect(harness.conversation()).toMatchObject({
      status: "needs_ops",
      needsOps: true,
      paymentNextCheckAt: null,
    });
    expect(harness.intents[0]).toMatchObject({
      state: "failed",
      errorCode: "PAYMENT_RECONCILE_UNAVAILABLE",
      nextRetryAt: null,
    });
    expect(harness.timeline).toContainEqual(
      expect.objectContaining({
        eventType: "payment_recheck_failed",
        detail: expect.objectContaining({
          error_name: "Error",
          code: "PAYMENT_RECONCILE_UNAVAILABLE",
        }),
      }),
    );
    expect(harness.writeShipment).not.toHaveBeenCalled();
  });

  it("fails closed when a customer-requested recheck still reports COD", async () => {
    const intent = makeIntent({ conversationId: "conv_pay_test" });
    const harness = makeConversationHarness({
      conversation: {
        status: "payment_pending",
        paymentState: "prepaid_pending",
        paymentLink: paymentUrl,
        paymentNextCheckAt: new Date(now.getTime() - 1000),
      },
      semantic: { interpret: vi.fn(async () => classified("affirmative")) },
      shipment: shipment("COD"),
      intents: [intent],
      duePaymentIds: ["conv_pay_test"],
    });

    const outcome = await harness.service.receiveMessage("conv_pay_test", "I have paid now");

    expect(outcome.conversation).toMatchObject({
      status: "needs_ops",
      needsOps: true,
      paymentState: "cod",
      paymentNextCheckAt: null,
    });
    expect(harness.intents[0]).toMatchObject({
      state: "failed",
      errorCode: "PAYMENT_NOT_CONFIRMED",
      nextRetryAt: null,
    });
    expect(outcome.replies[0]).toContain("could not switch");
    expect(harness.timeline.some((event) => event.eventType === "payment_recheck_failed")).toBe(true);
    expect(harness.writeShipment).not.toHaveBeenCalled();

    const recheck = await harness.service.reconcileDuePaymentRechecks(now);
    expect(recheck.checked).toBe(1);
    expect(recheck.failed).toBe(0);
    expect(harness.getShipment).toHaveBeenCalledTimes(1);
  });

  it("closes payment_pending on abuse and stops automatic payment rechecks", async () => {
    const harness = makeConversationHarness({
      conversation: {
        status: "payment_pending",
        paymentState: "prepaid_pending",
        paymentLink: paymentUrl,
        paymentNextCheckAt: new Date(now.getTime() - 1000),
      },
      semantic: { interpret: vi.fn(async () => classified("abuse")) },
      shipment: shipment("PREPAID", { link: paymentUrl }),
      intents: [makeIntent({ conversationId: "conv_pay_test" })],
      duePaymentIds: ["conv_pay_test"],
    });

    const outcome = await harness.service.receiveMessage("conv_pay_test", "abusive message");
    expect(outcome.conversation).toMatchObject({
      status: "closed",
      paymentNextCheckAt: null,
      outcomeAction: null,
    });
    expect(outcome.replies).toHaveLength(1);
    expect(harness.intents[0]).toMatchObject({
      state: "failed",
      errorCode: "CONVERSATION_CLOSED",
      nextRetryAt: null,
    });
    expect(harness.getShipment).not.toHaveBeenCalled();

    const recheck = await harness.service.reconcileDuePaymentRechecks(now);
    expect(recheck.confirmed).toBe(0);
    expect(harness.getShipment).not.toHaveBeenCalled();
    expect(harness.writeShipment).not.toHaveBeenCalled();
  });

  it("fails closed and clears the recheck schedule when the interpreter is unavailable during pending", async () => {
    const harness = makeConversationHarness({
      conversation: {
        status: "payment_pending",
        paymentState: "prepaid_pending",
        paymentLink: paymentUrl,
        paymentNextCheckAt: new Date(now.getTime() - 1000),
      },
      semantic: {
        interpret: vi.fn(async () => ({
          kind: "error" as const,
          errorName: "TimeoutError",
          httpStatus: null,
        })),
      },
      shipment: shipment("PREPAID", { link: paymentUrl }),
      intents: [makeIntent({ conversationId: "conv_pay_test" })],
      duePaymentIds: ["conv_pay_test"],
    });

    const outcome = await harness.service.receiveMessage("conv_pay_test", "hello?");
    expect(outcome.conversation).toMatchObject({
      status: "needs_ops",
      needsOps: true,
      paymentNextCheckAt: null,
    });
    expect(harness.intents[0]).toMatchObject({
      state: "failed",
      errorCode: "PAYMENT_RECONCILE_UNAVAILABLE",
      nextRetryAt: null,
    });
    expect(outcome.replies).toHaveLength(1);
    expect(harness.getShipment).not.toHaveBeenCalled();
    expect(harness.writeShipment).not.toHaveBeenCalled();

    const recheck = await harness.service.reconcileDuePaymentRechecks(now);
    expect(recheck.confirmed).toBe(0);
    expect(harness.getShipment).not.toHaveBeenCalled();
  });
});

describe("operator views hide payment links", () => {
  it("exposes link presence without raw payment URLs", () => {
    const conversation = baseConversation({
      status: "payment_pending",
      paymentState: "prepaid_pending",
      paymentLink: paymentUrl,
    });
    const intentWithLink = makeIntent({
      errorMessage: `TMS response referenced ${paymentUrl} verbatim`,
    });
    const intentWithEmptyLink = makeIntent({
      id: "wi_pay_2",
      response: { payment_link: "   " },
      errorMessage: null,
    });
    const timeline = [
      {
        id: 1,
        conversationId: conversation.id,
        eventType: "payment_recheck_failed",
        detail: {
          state: "PREPAID_PENDING",
          nested: { note: `gateway link ${paymentUrl} still pending` },
        },
        createdAt: new Date("2026-12-24T03:06:00.000Z"),
      },
    ];
    const conversationWithPreview = {
      ...conversation,
      previewBody: `Pay here: ${paymentUrl} before the slot closes`,
      previewSender: "agent",
      previewAt: new Date("2026-12-24T03:05:00.000Z"),
    };
    const messages = [
      {
        id: 1,
        conversationId: conversation.id,
        sender: "agent" as const,
        body: `Please pay securely here: ${paymentUrl}. Then reply paid.`,
        kind: "payment_pending",
        meta: null,
        createdAt: new Date("2026-12-24T03:05:00.000Z"),
      },
    ];
    const summary = JSON.stringify(opsSummary(conversationWithPreview));
    const detail = JSON.stringify(
      opsDetail({
        conversation,
        messages,
        timeline,
        intents: [intentWithLink, intentWithEmptyLink],
        cost: { totalInr: 0, entries: [] },
      }),
    );
    expect(summary).not.toContain(paymentUrl);
    expect(detail).not.toContain(paymentUrl);
    expect(summary).toContain('"paymentLinkPresent":true');
    expect(summary).toContain('"body":"Pay here: [link] before the slot closes"');
    expect(detail).toContain('"body":"Please pay securely here: [link]. Then reply paid."');
    const parsed = opsDetail({
      conversation,
      messages,
      timeline,
      intents: [intentWithLink, intentWithEmptyLink],
      cost: { totalInr: 0, entries: [] },
    }) as {
      messages: Array<{ body: string }>;
      writeIntents: Array<{ paymentLinkPresent: boolean }>;
    };
    expect(parsed.writeIntents[0]?.paymentLinkPresent).toBe(true);
    expect(parsed.writeIntents[1]?.paymentLinkPresent).toBe(false);
    expect(parsed.messages[0]?.body).toBe("Please pay securely here: [link]. Then reply paid.");

    const blankLinkConversation = {
      ...baseConversation({
        status: "payment_pending",
        paymentState: "prepaid_pending",
        paymentLink: "   ",
      }),
      previewBody: null,
      previewSender: null,
      previewAt: null,
    };
    expect(JSON.stringify(opsSummary(blankLinkConversation))).toContain('"paymentLinkPresent":false');
    const blankDetail = opsDetail({
      conversation: blankLinkConversation,
      messages: [],
      timeline: [],
      intents: [],
      cost: { totalInr: 0, entries: [] },
    });
    expect(blankDetail.paymentLinkPresent).toBe(false);
  });
});
