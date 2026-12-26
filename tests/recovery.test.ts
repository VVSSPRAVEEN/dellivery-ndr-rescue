import { describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../src/server/config.js";
import { loadConfig } from "../src/server/config.js";
import { ConversationService } from "../src/server/conversation.js";
import { encryptSecret } from "../src/server/crypto.js";
import type { Store, WriteIntentRecord } from "../src/server/store.js";
import type { TmsClient } from "../src/server/tms.js";
import type { Writeback, ExecuteWriteInput, WriteResult } from "../src/server/writeback.js";
import type { ConversationRecord, WritePayload } from "../src/shared/domain.js";

const TEST_SECRET = "recovery-test-application-secret-0123456789";
const config: AppConfig = loadConfig({
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  APP_SECRET: TEST_SECRET,
  SESSION_SECRET: "recovery-test-session-secret-0123456789",
});
const tmsKeyEnc = encryptSecret("recovery-key", TEST_SECRET);

const createdAt = new Date("2026-12-23T09:00:00.000Z");
const now = new Date("2026-12-23T10:00:00.000Z");
const payload: WritePayload = {
  date: "2026-12-24",
  slot: "evening",
  note: "Call before arrival",
};

function baseConversation(overrides: Partial<ConversationRecord> = {}): ConversationRecord {
  return {
    id: "conv_recovery",
    publicToken: "tok_recovery_public_token_1234567890",
    awb: "DLV717C100001",
    tmsKeyEnc,
    brand: "dellivery",
    customerName: "Asha Rao",
    customerPhone: "9876543210",
    language: "en",
    ndrReason: "ADDRESS_ISSUE",
    ndrAttemptedAt: createdAt,
    paymentMode: "COD",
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
    reminderDueAt: new Date("2026-12-23T10:30:00.000Z"),
    handoffDueAt: new Date("2026-12-23T10:30:00.000Z"),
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

function dueIntent(overrides: Partial<WriteIntentRecord> = {}): WriteIntentRecord {
  return {
    id: "wi_due_1",
    conversationId: "conv_recovery",
    action: "reattempt",
    awb: "DLV717C100001",
    idempotencyKey: "idem-recovery-key-123",
    payload,
    state: "unknown",
    attempts: 1,
    lastStatus: null,
    errorCode: "NETWORK_TIMEOUT",
    errorMessage: "TMS did not respond",
    response: null,
    nextRetryAt: new Date("2026-12-23T09:59:00.000Z"),
    confirmedAt: null,
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

const successResult: Extract<WriteResult, { kind: "success" }> = {
  kind: "success",
  code: "CONFIRMED",
  response: { next_attempt: payload, status: "REATTEMPT_SCHEDULED" },
  paymentLink: null,
  nextAttempt: { date: "2026-12-24", slot: "evening" },
  verifiedBy: "reconcile",
};

const conflictResult: Extract<WriteResult, { kind: "conflict" }> = {
  kind: "conflict",
  code: "REATTEMPT_ALREADY_SCHEDULED",
  message: "Another re-attempt is already scheduled",
  existingNextAttempt: { date: "2026-12-25", slot: "morning" },
};

const failedResult: Extract<WriteResult, { kind: "failed" }> = {
  kind: "failed",
  code: "NOT_SERVICEABLE",
  status: null,
  message: "Pincode is not serviceable",
};

interface HarnessOptions {
  readonly conversationOverrides?: Partial<ConversationRecord>;
  readonly intents?: readonly WriteIntentRecord[];
  readonly outcome?: WriteResult;
  readonly onExecute?: (
    input: ExecuteWriteInput,
    state: { conversation: ConversationRecord },
  ) => void;
}

function makeHarness(options: HarnessOptions = {}) {
  const state = {
    conversation: baseConversation(options.conversationOverrides),
  };
  const intents = options.intents ?? [dueIntent()];
  const outcome = options.outcome ?? successResult;
  const lockQueries: string[] = [];
  const release = vi.fn();
  const query = vi.fn(async (sql: string) => {
    lockQueries.push(sql);
    return { rows: [] };
  });
  const connect = vi.fn(async () => ({ query, release }));
  const listDueWriteIntents = vi.fn(async () => intents);
  const getConversation = vi.fn(async () => state.conversation);
  const updateConversation = vi.fn(async (_id: string, patch: object) => {
    state.conversation = { ...state.conversation, ...patch, updatedAt: new Date() };
    return state.conversation;
  });
  const addTimeline = vi.fn(
    async (
      conversationId: string,
      eventType: string,
      detail: Readonly<Record<string, unknown>> | null = null,
    ) => ({
      id: 1,
      conversationId,
      eventType,
      detail,
      createdAt: new Date(),
    }),
  );
  const updateWriteIntent = vi.fn(async () => null);
  const store = {
    pool: { connect },
    listDueWriteIntents,
    getConversation,
    updateConversation,
    addTimeline,
    updateWriteIntent,
  } as unknown as Store;

  const execute = vi.fn(async (input: ExecuteWriteInput): Promise<WriteResult> => {
    options.onExecute?.(input, state);
    return outcome;
  });
  const writeback = { execute } as unknown as Writeback;
  const service = new ConversationService(
    store,
    {} as unknown as TmsClient,
    writeback,
    config,
  );
  return {
    service,
    state,
    intents,
    execute,
    connect,
    release,
    lockQueries,
    listDueWriteIntents,
    getConversation,
    updateConversation,
    addTimeline,
    updateWriteIntent,
  };
}

describe("background write-intent recovery", () => {
  it("reprocesses a due intent with the decrypted key and marks the conversation rescued", async () => {
    const harness = makeHarness();

    const summary = await harness.service.reconcileDueWriteIntents(now);

    expect(summary).toEqual({
      checked: 1,
      confirmed: 1,
      pending: 0,
      conflicts: 0,
      failed: 0,
      skipped: 0,
    });
    expect(harness.execute).toHaveBeenCalledWith({
      conversationId: "conv_recovery",
      awb: "DLV717C100001",
      apiKey: "recovery-key",
      action: "reattempt",
      payload,
    });
    expect(harness.updateConversation).toHaveBeenCalledWith(
      "conv_recovery",
      expect.objectContaining({
        status: "rescued",
        outcomeAction: "reattempt",
        outcomeVerifiedAt: now,
        pending: null,
        needsOps: false,
        reminderDueAt: null,
        handoffDueAt: null,
      }),
    );
    expect(harness.addTimeline).toHaveBeenCalledWith(
      "conv_recovery",
      "write_confirmed",
      expect.objectContaining({
        action: "reattempt",
        verified_by: "reconcile",
        background: true,
      }),
    );
    expect(harness.lockQueries.join(" ")).toContain("pg_advisory_lock");
    expect(harness.lockQueries.join(" ")).toContain("pg_advisory_unlock");
    expect(harness.release).toHaveBeenCalledTimes(1);
  });

  it("records a background conflict and leaves the conversation awaiting ops", async () => {
    const harness = makeHarness({ outcome: conflictResult });

    const summary = await harness.service.reconcileDueWriteIntents(now);

    expect(summary).toMatchObject({ checked: 1, conflicts: 1, failed: 0 });
    expect(harness.state.conversation).toMatchObject({
      status: "needs_ops",
      needsOps: true,
      pending: null,
      reminderDueAt: null,
      handoffDueAt: null,
    });
    expect(harness.addTimeline).toHaveBeenCalledWith(
      "conv_recovery",
      "write_conflict",
      expect.objectContaining({
        action: "reattempt",
        code: "REATTEMPT_ALREADY_SCHEDULED",
        background: true,
      }),
    );
  });

  it("records a background failure for ops without messaging the customer", async () => {
    const harness = makeHarness({ outcome: failedResult });

    const summary = await harness.service.reconcileDueWriteIntents(now);

    expect(summary).toMatchObject({ checked: 1, failed: 1 });
    expect(harness.state.conversation).toMatchObject({
      status: "needs_ops",
      needsOps: true,
      pending: null,
      reminderDueAt: null,
      handoffDueAt: null,
    });
    expect(harness.addTimeline).toHaveBeenCalledWith(
      "conv_recovery",
      "write_failed",
      expect.objectContaining({
        action: "reattempt",
        code: "NOT_SERVICEABLE",
        background: true,
      }),
    );
  });

  it("does not resend or rewrite when the conversation became terminal before recovery ran", async () => {
    const intent = dueIntent();
    const harness = makeHarness({
      conversationOverrides: { status: "opted_out", outcomeAction: "opt_out" },
      intents: [intent],
    });

    const summary = await harness.service.reconcileDueWriteIntents(now);

    expect(summary).toMatchObject({ checked: 1, skipped: 1, confirmed: 0 });
    expect(harness.execute).not.toHaveBeenCalled();
    expect(harness.connect).not.toHaveBeenCalled();
    expect(harness.updateWriteIntent).toHaveBeenCalledWith(intent.id, {
      state: "failed",
      errorCode: "CONVERSATION_TERMINAL",
      errorMessage: "Automatic retry stopped because the conversation is already terminal",
      nextRetryAt: null,
    });
    expect(harness.updateConversation).not.toHaveBeenCalled();
    expect(harness.addTimeline).not.toHaveBeenCalled();
  });

  it("does not duplicate a confirmation timeline when another worker applied the same outcome", async () => {
    const harness = makeHarness({
      onExecute: (_input, state) => {
        state.conversation = {
          ...state.conversation,
          status: "rescued",
          outcomeAction: "reattempt",
          outcomeVerifiedAt: now,
          pending: null,
          needsOps: false,
          reminderDueAt: null,
          handoffDueAt: null,
        };
      },
    });

    const summary = await harness.service.reconcileDueWriteIntents(now);

    expect(summary).toMatchObject({ checked: 1, confirmed: 1 });
    expect(harness.execute).toHaveBeenCalledTimes(1);
    expect(harness.updateConversation).not.toHaveBeenCalled();
    expect(harness.addTimeline).not.toHaveBeenCalled();
  });

  it("records an audit timeline when the terminal state is different from the recovered write", async () => {
    const harness = makeHarness({
      onExecute: (_input, state) => {
        state.conversation = {
          ...state.conversation,
          status: "closed",
          outcomeAction: null,
        };
      },
    });

    const summary = await harness.service.reconcileDueWriteIntents(now);

    expect(summary).toMatchObject({ checked: 1, confirmed: 1 });
    expect(harness.updateConversation).not.toHaveBeenCalled();
    expect(harness.addTimeline).toHaveBeenCalledWith(
      "conv_recovery",
      "write_confirmed",
      expect.objectContaining({
        action: "reattempt",
        verified_by: "reconcile",
        background: true,
        conversation_already_terminal: true,
      }),
    );
  });
});
