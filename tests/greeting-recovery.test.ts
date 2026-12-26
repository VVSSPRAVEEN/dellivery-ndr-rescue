import { describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../src/server/config.js";
import { loadConfig } from "../src/server/config.js";
import { ConversationService } from "../src/server/conversation.js";
import type {
  ConversationRecord,
  MessageRecord,
  Store,
  TimelineRecord,
} from "../src/server/store.js";
import type { TmsClient } from "../src/server/tms.js";
import type { Writeback } from "../src/server/writeback.js";
import type { BrandConfig } from "../src/shared/domain.js";

const config: AppConfig = loadConfig({
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  APP_SECRET: "greeting-recovery-test-application-secret-0123456789",
  SESSION_SECRET: "greeting-recovery-test-session-secret-0123456789",
});

const createdAt = new Date("2026-12-26T03:52:02.953Z");
const greetingAt = new Date("2026-12-26T03:52:03.000Z");
const newMessageAt = new Date("2026-12-26T05:00:00.000Z");

function baseConversation(overrides: Partial<ConversationRecord> = {}): ConversationRecord {
  return {
    id: "conv_recovery",
    publicToken: "tok_recovery_public_token_1234567890",
    awb: "DLV7BF0101188",
    tmsKeyEnc: "not-used-in-this-test",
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
    reminderDueAt: null,
    handoffDueAt: null,
    voiceCalledAt: null,
    outcomeVerifiedAt: null,
    firstContactedAt: null,
    lastMessageAt: null,
    lastUserAt: null,
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

const brand: BrandConfig = {
  brand: "dellivery",
  displayName: "Dellivery",
  tone: "friendly",
  allowedActions: ["reattempt", "address_update", "prepaid", "rto"],
  languages: ["en"],
};

function greetingMessage(): MessageRecord {
  return {
    id: 1,
    conversationId: "conv_recovery",
    sender: "agent",
    body: "Hi Asha, this is Dellivery about your delivery.",
    kind: "greeting",
    meta: null,
    createdAt: greetingAt,
  };
}

function makeService(options: {
  readonly messages: readonly MessageRecord[];
  readonly timeline?: readonly TimelineRecord[];
  readonly costEntries?: readonly {
    readonly kind: string;
    readonly amountInr: number;
    readonly detail: string | null;
  }[];
}) {
  const listConversationsMissingFirstContact = vi.fn(async () => [baseConversation()]);
  const getBrandConfig = vi.fn(async () => brand);
  const listMessages = vi.fn(async () => options.messages);
  const listTimeline = vi.fn(async () => options.timeline ?? []);
  const costEntries = options.costEntries ?? [];
  const getConversationCost = vi.fn(async () => ({
    totalInr: costEntries.reduce((sum, entry) => sum + entry.amountInr, 0),
    entries: costEntries,
  }));
  const addMessage = vi.fn(async (_conversationId: string, sender: string, body: string, kind: string) => ({
    id: 2,
    conversationId: "conv_recovery",
    sender,
    body,
    kind,
    meta: null,
    createdAt: newMessageAt,
  }));
  const addCost = vi.fn(async () => undefined);
  const addTimeline = vi.fn(async (conversationId: string, eventType: string, detail?: object) => ({
    id: 1,
    conversationId,
    eventType,
    detail: detail ?? null,
    createdAt: newMessageAt,
  }));
  const updateConversation = vi.fn(async () => baseConversation({ firstContactedAt: greetingAt }));
  const store = {
    listConversationsMissingFirstContact,
    getBrandConfig,
    listMessages,
    listTimeline,
    getConversationCost,
    addMessage,
    addCost,
    addTimeline,
    updateConversation,
  } as unknown as Store;
  const service = new ConversationService(store, {} as TmsClient, {} as Writeback, config);
  return {
    service,
    listConversationsMissingFirstContact,
    listMessages,
    listTimeline,
    getConversationCost,
    addMessage,
    addCost,
    addTimeline,
    updateConversation,
  };
}

describe("incomplete greeting recovery", () => {
  it("finishes metadata and timeline without resending an existing greeting", async () => {
    const harness = makeService({
      messages: [greetingMessage()],
      costEntries: [
        {
          kind: "outbound_message",
          amountInr: config.outboundMessageCostInr,
          detail: "greeting",
        },
      ],
    });

    const recovered = await harness.service.recoverIncompleteGreetings();

    expect(recovered).toBe(1);
    expect(harness.listConversationsMissingFirstContact).toHaveBeenCalledTimes(1);
    expect(harness.addMessage).not.toHaveBeenCalled();
    expect(harness.addCost).not.toHaveBeenCalled();
    expect(harness.addTimeline).toHaveBeenCalledWith("conv_recovery", "conversation_created", {
      source: "recovery",
      brand: "dellivery",
      reason_code: "ADDRESS_ISSUE",
    });
    expect(harness.updateConversation).toHaveBeenCalledWith("conv_recovery", {
      firstContactedAt: greetingAt,
      lastMessageAt: greetingAt,
      reminderDueAt: new Date(greetingAt.getTime() + config.reminderDelayMs),
    });
  });

  it("sends the greeting when the crash happened immediately after inserting the conversation", async () => {
    const harness = makeService({ messages: [] });

    const recovered = await harness.service.recoverIncompleteGreetings();

    expect(recovered).toBe(1);
    expect(harness.addMessage).toHaveBeenCalledWith(
      "conv_recovery",
      "agent",
      expect.any(String),
      "greeting",
    );
    expect(harness.addCost).toHaveBeenCalledWith(
      "conv_recovery",
      "outbound_message",
      config.outboundMessageCostInr,
      "greeting",
    );
    expect(harness.addTimeline).toHaveBeenCalledWith(
      "conv_recovery",
      "conversation_created",
      expect.objectContaining({ source: "recovery" }),
    );
    expect(harness.updateConversation).toHaveBeenCalledWith("conv_recovery", {
      firstContactedAt: newMessageAt,
      lastMessageAt: newMessageAt,
      reminderDueAt: new Date(newMessageAt.getTime() + config.reminderDelayMs),
    });
  });

  it("records a missing greeting cost when the crash happened between message and cost inserts", async () => {
    const harness = makeService({ messages: [greetingMessage()], costEntries: [] });

    const recovered = await harness.service.recoverIncompleteGreetings();

    expect(recovered).toBe(1);
    expect(harness.addMessage).not.toHaveBeenCalled();
    expect(harness.addCost).toHaveBeenCalledWith(
      "conv_recovery",
      "outbound_message",
      config.outboundMessageCostInr,
      "greeting",
    );
    expect(harness.addTimeline).toHaveBeenCalledWith(
      "conv_recovery",
      "conversation_created",
      expect.objectContaining({ source: "recovery" }),
    );
  });
});
