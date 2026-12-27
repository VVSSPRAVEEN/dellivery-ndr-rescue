import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/server/config.js";
import { ConversationService } from "../src/server/conversation.js";
import type { ConversationRecord, Store } from "../src/server/store.js";
import { renderReminder } from "../src/server/templates.js";
import type { TmsClient } from "../src/server/tms.js";
import type { WhatsAppSendResult, WhatsAppSender } from "../src/server/whatsapp.js";
import type { Writeback } from "../src/server/writeback.js";

const config = loadConfig({
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  APP_SECRET: "reminder-test-application-secret-0123456789",
  SESSION_SECRET: "reminder-test-session-secret-0123456789",
  WHATSAPP_ENABLED: "true",
  TWILIO_ACCOUNT_SID: "AC123",
  TWILIO_AUTH_TOKEN: "token-123",
  TWILIO_WHATSAPP_FROM: "whatsapp:+14155238886",
});

const NOW = new Date("2026-12-27T11:00:00.000Z");

function baseConversation(overrides: Partial<ConversationRecord> = {}): ConversationRecord {
  const createdAt = new Date("2026-12-27T10:30:00.000Z");
  return {
    id: "conv_reminder",
    publicToken: "tok_reminder_public_token_1234567890",
    awb: "DLV-REMINDER-0001",
    tmsKeyEnc: "not-used-in-this-test",
    brand: "dellivery",
    customerName: "Asha Rao",
    customerPhone: "+919876543210",
    language: "en",
    ndrReason: "CUSTOMER_NOT_REACHABLE",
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
    reminderDueAt: new Date("2026-12-27T10:59:00.000Z"),
    handoffDueAt: null,
    voiceCalledAt: null,
    outcomeVerifiedAt: null,
    firstContactedAt: createdAt,
    lastMessageAt: createdAt,
    lastUserAt: null,
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

function makeHarness(options: {
  readonly sendResult?: WhatsAppSendResult;
  readonly sendError?: Error;
  readonly whatsappNull?: boolean;
} = {}) {
  const state = { conversation: baseConversation() };
  const messages: Array<{
    conversationId: string;
    sender: string;
    body: string;
    kind: string;
  }> = [];
  const timelines: Array<{
    eventType: string;
    detail: Readonly<Record<string, unknown>> | null;
  }> = [];
  const costs: Array<{ kind: string; amountInr: number; detail: string | null }> = [];
  const query = vi.fn(async () => ({ rows: [] }));
  const release = vi.fn();
  const connect = vi.fn(async () => ({ query, release }));
  const addMessage = vi.fn(
    async (conversationId: string, sender: string, body: string, kind: string) => {
      messages.push({ conversationId, sender, body, kind });
      return {
        id: messages.length,
        conversationId,
        sender,
        body,
        kind,
        meta: null,
        createdAt: NOW,
      };
    },
  );
  const addCost = vi.fn(async (_id: string, kind: string, amountInr: number, detail: string) => {
    costs.push({ kind, amountInr, detail });
  });
  const addTimeline = vi.fn(
    async (
      _id: string,
      eventType: string,
      detail: Readonly<Record<string, unknown>> | null = null,
    ) => {
      timelines.push({ eventType, detail });
      return { id: timelines.length, eventType, detail, createdAt: NOW };
    },
  );
  const updateConversation = vi.fn(
    async (_id: string, patch: Partial<ConversationRecord>) => {
      state.conversation = { ...state.conversation, ...patch, updatedAt: new Date() };
      return state.conversation;
    },
  );
  const store = {
    pool: { connect },
    getConversation: vi.fn(async () => state.conversation),
    updateConversation,
    addMessage,
    addCost,
    addTimeline,
  } as unknown as Store;

  const send = vi.fn(async (): Promise<WhatsAppSendResult> => {
    if (options.sendError !== undefined) throw options.sendError;
    return (
      options.sendResult ?? {
        kind: "sent",
        messageSid: "SM_reminder_123",
        parts: 1,
      }
    );
  });
  const whatsapp: WhatsAppSender | null = options.whatsappNull
    ? null
    : ({ send } as unknown as WhatsAppSender);
  const service = new ConversationService(
    store,
    {} as unknown as TmsClient,
    {} as unknown as Writeback,
    config,
    null,
    null,
    null,
    whatsapp,
  );
  return {
    service,
    state,
    send,
    messages,
    timelines,
    costs,
    addMessage,
    addCost,
    addTimeline,
  };
}

describe("scheduled WhatsApp reminder delivery", () => {
  it("sends one reminder through the sender and records sanitized delivery evidence", async () => {
    const harness = makeHarness();
    const text = renderReminder("en");

    expect(await harness.service.sendReminderIfDue("conv_reminder", NOW)).toBe(true);
    expect(await harness.service.sendReminderIfDue("conv_reminder", NOW)).toBe(false);

    expect(harness.send).toHaveBeenCalledTimes(1);
    expect(harness.send).toHaveBeenCalledWith({
      toE164: "+919876543210",
      body: text,
    });
    expect(harness.addMessage).toHaveBeenCalledWith(
      "conv_reminder",
      "agent",
      text,
      "reminder",
    );
    expect(harness.addCost).toHaveBeenCalledWith(
      "conv_reminder",
      "outbound_message",
      config.outboundMessageCostInr,
      "reminder",
    );
    expect(harness.state.conversation.reminderSentAt).toEqual(NOW);
    expect(harness.state.conversation.reminderDueAt).toBeNull();
    expect(harness.state.conversation.handoffDueAt).toEqual(
      new Date(NOW.getTime() + config.handoffDelayMs),
    );
    expect(harness.timelines).toEqual([
      { eventType: "reminder_sent", detail: { reminder_number: 1 } },
      {
        eventType: "reminder_delivered",
        detail: { message_sid: "SM_reminder_123", parts: 1 },
      },
    ]);
    expect(JSON.stringify(harness.timelines)).not.toContain(text);
  });

  it("keeps reminder state and records a sanitized failure when Twilio rejects delivery", async () => {
    const harness = makeHarness({
      sendResult: { kind: "failed", code: "TWILIO_HTTP_401", httpStatus: 401 },
    });

    expect(await harness.service.sendReminderIfDue("conv_reminder", NOW)).toBe(true);
    expect(harness.send).toHaveBeenCalledTimes(1);
    expect(harness.state.conversation.reminderSentAt).toEqual(NOW);
    expect(harness.timelines).toContainEqual({
      eventType: "reminder_failed",
      detail: { code: "TWILIO_HTTP_401", http_status: 401 },
    });
  });

  it("records a sanitized failure when the sender throws or is not configured", async () => {
    const thrown = makeHarness({ sendError: new Error("network body must not leak") });
    expect(await thrown.service.sendReminderIfDue("conv_reminder", NOW)).toBe(true);
    expect(thrown.timelines).toContainEqual({
      eventType: "reminder_failed",
      detail: { code: "WHATSAPP_SENDER_ERROR", http_status: null },
    });
    expect(JSON.stringify(thrown.timelines)).not.toContain("network body");

    const unconfigured = makeHarness({ whatsappNull: true });
    expect(await unconfigured.service.sendReminderIfDue("conv_reminder", NOW)).toBe(true);
    expect(unconfigured.timelines).toContainEqual({
      eventType: "reminder_failed",
      detail: { code: "WHATSAPP_SENDER_NOT_CONFIGURED", http_status: null },
    });
  });
});
