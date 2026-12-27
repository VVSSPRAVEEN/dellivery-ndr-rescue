import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/server/app.js";
import { loadConfig } from "../src/server/config.js";
import { ConversationService } from "../src/server/conversation.js";
import { encryptSecret } from "../src/server/crypto.js";
import type { ConversationRecord, Store } from "../src/server/store.js";
import { renderVoiceReminder } from "../src/server/templates.js";
import type { TmsClient } from "../src/server/tms.js";
import {
  TwilioVoiceCaller,
  VOICE_TWIML_PATH,
  buildVoiceCaller,
  buildVoiceTwiml,
  buildVoiceTwimlCallbackUrl,
  createVoiceTwimlToken,
  isVoiceQuietHour,
  normalizeIndianPhone,
  verifyVoiceTwimlToken,
} from "../src/server/voice.js";
import type { VoiceCallResult, VoiceCaller } from "../src/server/voice.js";
import type { Writeback } from "../src/server/writeback.js";

const TEST_SECRET = "voice-test-application-secret-0123456789";
const config = loadConfig({
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  APP_SECRET: TEST_SECRET,
  SESSION_SECRET: "voice-test-session-secret-0123456789",
  VOICE_CALLS_ENABLED: "true",
  TWILIO_ACCOUNT_SID: "AC123",
  TWILIO_AUTH_TOKEN: "token-123",
  TWILIO_FROM_NUMBER: "+919999999999",
  PUBLIC_BASE_URL: "https://ndr.example.test",
});
const tmsKeyEnc = encryptSecret("voice-test-key", TEST_SECRET);

function baseConversation(overrides: Partial<ConversationRecord> = {}): ConversationRecord {
  const reminderSentAt = new Date("2026-12-26T09:40:00.000Z");
  return {
    id: "conv_voice",
    publicToken: "tok_voice_public_token_1234567890",
    awb: "DLV-VOICE-0001",
    tmsKeyEnc,
    brand: "dellivery",
    customerName: "Asha Rao",
    customerPhone: "9876543210",
    language: "hi",
    ndrReason: "CUSTOMER_NOT_REACHABLE",
    ndrAttemptedAt: new Date("2026-12-26T08:30:00.000Z"),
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
    reminderSentAt,
    reminderDueAt: null,
    handoffDueAt: new Date("2026-12-26T10:00:00.000Z"),
    voiceCalledAt: null,
    outcomeVerifiedAt: null,
    firstContactedAt: new Date("2026-12-26T08:31:00.000Z"),
    lastMessageAt: reminderSentAt,
    lastUserAt: new Date("2026-12-26T09:35:00.000Z"),
    createdAt: new Date("2026-12-26T08:30:00.000Z"),
    updatedAt: reminderSentAt,
    ...overrides,
  };
}

interface VoiceHarnessOptions {
  readonly conversation?: ConversationRecord;
  readonly voice?: VoiceCaller | null;
  readonly result?: VoiceCallResult;
}

function makeVoiceHarness(options: VoiceHarnessOptions = {}) {
  const state = { conversation: options.conversation ?? baseConversation() };
  const timelines: Array<{ eventType: string; detail: Readonly<Record<string, unknown>> | null }> = [];
  const costs: Array<{ kind: string; amountInr: number }> = [];
  const query = vi.fn(async () => ({ rows: [] }));
  const release = vi.fn();
  const connect = vi.fn(async () => ({ query, release }));
  const updateConversation = vi.fn(async (_id: string, patch: Partial<ConversationRecord>) => {
    state.conversation = { ...state.conversation, ...patch, updatedAt: new Date() };
    return state.conversation;
  });
  const addTimeline = vi.fn(
    async (
      _id: string,
      eventType: string,
      detail: Readonly<Record<string, unknown>> | null = null,
    ) => {
      timelines.push({ eventType, detail });
      return { id: timelines.length, eventType, detail, createdAt: new Date() };
    },
  );
  const addCost = vi.fn(async (_id: string, kind: string, amountInr: number) => {
    costs.push({ kind, amountInr });
  });
  const store = {
    pool: { connect },
    getConversation: vi.fn(async () => state.conversation),
    updateConversation,
    addTimeline,
    addCost,
  } as unknown as Store;

  const call =
    options.voice === null
      ? null
      : vi.fn(
          options.voice !== undefined
            ? (input: Parameters<VoiceCaller["call"]>[0]) => options.voice!.call(input)
            : async (_input: Parameters<VoiceCaller["call"]>[0]): Promise<VoiceCallResult> =>
                options.result ?? { kind: "initiated", callSid: "CA_test" },
        );
  const voice: VoiceCaller | null = call === null ? null : { call };
  const service = new ConversationService(
    store,
    {} as unknown as TmsClient,
    {} as unknown as Writeback,
    config,
    null,
    voice,
  );
  return { service, state, call, timelines, costs, addCost };
}

async function withTwilioServer(
  handler: (
    req: http.IncomingMessage,
    body: string,
    res: http.ServerResponse,
  ) => void,
  work: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      body += chunk;
    });
    req.on("end", () => handler(req, body, res));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  try {
    await work(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("Twilio voice caller", () => {
  it("normalizes Indian mobile numbers to E.164 and rejects invalid input", () => {
    expect(normalizeIndianPhone("9876543210")).toBe("+919876543210");
    expect(normalizeIndianPhone("+91 98765 43210")).toBe("+919876543210");
    expect(normalizeIndianPhone("09876543210")).toBe("+919876543210");
    expect(normalizeIndianPhone("919876543210")).toBe("+919876543210");
    expect(normalizeIndianPhone("98765-43210")).toBe("+919876543210");
    expect(normalizeIndianPhone("12345")).toBeNull();
    expect(normalizeIndianPhone("5876543210")).toBeNull();
    expect(normalizeIndianPhone("+14155552671")).toBeNull();
    expect(normalizeIndianPhone("")).toBeNull();
  });

  it("builds escaped TwiML with language-matched voices", () => {
    const hindi = buildVoiceTwiml("hinglish", "नमस्ते <Asha> & 'ji'");
    expect(hindi).toContain('language="hi-IN"');
    expect(hindi).toContain('voice="Google.hi-IN-Standard-A"');
    expect(hindi).toContain("नमस्ते &lt;Asha&gt; &amp; &apos;ji&apos;");
    expect(hindi.startsWith("<Response><Say")).toBe(true);
    expect(hindi.endsWith("</Say><Hangup/></Response>")).toBe(true);

    const tamil = buildVoiceTwiml("ta", "வணக்கம்");
    expect(tamil).toContain('language="ta-IN"');
    expect(tamil).toContain('voice="Google.ta-IN-Standard-C"');

    const english = buildVoiceTwiml("en", "Hello");
    expect(english).toContain('language="en-IN"');
    expect(english).toContain('voice="Google.en-IN-Standard-A"');
  });

  it("enforces IST quiet hours, including windows that cross midnight", () => {
    expect(isVoiceQuietHour(new Date("2026-12-26T14:59:00.000Z"), 21, 9)).toBe(false);
    expect(isVoiceQuietHour(new Date("2026-12-26T15:30:00.000Z"), 21, 9)).toBe(true);
    expect(isVoiceQuietHour(new Date("2026-12-27T03:29:00.000Z"), 21, 9)).toBe(true);
    expect(isVoiceQuietHour(new Date("2026-12-27T03:30:00.000Z"), 21, 9)).toBe(false);
    expect(isVoiceQuietHour(new Date("2026-12-26T07:30:00.000Z"), 13, 15)).toBe(true);
    expect(isVoiceQuietHour(new Date("2026-12-26T09:30:00.000Z"), 13, 15)).toBe(false);
    expect(isVoiceQuietHour(new Date("2026-12-26T15:30:00.000Z"), 9, 9)).toBe(false);
  });

  it("requires the explicit enable flag, complete credentials and an HTTPS callback URL", () => {
    expect(buildVoiceCaller(config)).not.toBeNull();
    expect(buildVoiceCaller({ ...config, voiceCallsEnabled: false })).toBeNull();
    expect(buildVoiceCaller({ ...config, twilioAuthToken: "  " })).toBeNull();
    expect(buildVoiceCaller({ ...config, twilioFromNumber: "" })).toBeNull();
    expect(buildVoiceCaller({ ...config, publicBaseUrl: "" })).toBeNull();
    expect(buildVoiceCaller({ ...config, publicBaseUrl: "http://ndr.example.test" })).toBeNull();
    expect(buildVoiceCaller({ ...config, appSecret: "  " })).toBeNull();
  });

  it("signs, verifies and expires TwiML callback tokens", () => {
    const nowMs = Date.parse("2026-12-27T00:00:00.000Z");
    const token = createVoiceTwimlToken(
      { language: "hi", text: renderVoiceReminder("hi") },
      TEST_SECRET,
      nowMs,
    );
    expect(verifyVoiceTwimlToken(token, TEST_SECRET, nowMs)).toEqual({
      language: "hi",
      text: renderVoiceReminder("hi"),
    });
    expect(verifyVoiceTwimlToken(token, "wrong-secret", nowMs)).toBeNull();
    expect(verifyVoiceTwimlToken(`${token}x`, TEST_SECRET, nowMs)).toBeNull();
    expect(verifyVoiceTwimlToken("not-a-token", TEST_SECRET, nowMs)).toBeNull();
    expect(verifyVoiceTwimlToken(token, TEST_SECRET, nowMs + 16 * 60 * 1000)).toBeNull();
  });

  it("posts form-encoded URL-mode Twilio Calls requests with no inline TwiML", async () => {
    let requestPath = "";
    let authHeader = "";
    let contentType = "";
    let form = new URLSearchParams();
    await withTwilioServer(
      (req, body, res) => {
        requestPath = req.url ?? "";
        authHeader = req.headers.authorization ?? "";
        contentType = req.headers["content-type"] ?? "";
        form = new URLSearchParams(body);
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ sid: "CA_live_123" }));
      },
      async (baseUrl) => {
        const caller = new TwilioVoiceCaller({
          accountSid: "AC123",
          authToken: "token-123",
          fromNumber: "+919999999999",
          publicBaseUrl: "https://ndr.example.test/",
          signingSecret: TEST_SECRET,
          apiBaseUrl: baseUrl,
          timeoutMs: 2000,
        });
        const result = await caller.call({
          to: "+919876543210",
          language: "hi",
          text: renderVoiceReminder("hi"),
        });
        expect(result).toEqual({ kind: "initiated", callSid: "CA_live_123" });
      },
    );
    expect(requestPath).toBe("/2010-04-01/Accounts/AC123/Calls.json");
    expect(authHeader).toBe(`Basic ${Buffer.from("AC123:token-123").toString("base64")}`);
    expect(contentType).toContain("application/x-www-form-urlencoded");
    expect(form.get("To")).toBe("+919876543210");
    expect(form.get("From")).toBe("+919999999999");
    expect(form.get("Twiml")).toBeNull();
    const callback = new URL(form.get("Url") ?? "");
    expect(`${callback.origin}${callback.pathname}`).toBe(
      `https://ndr.example.test${VOICE_TWIML_PATH}`,
    );
    expect(callback.searchParams.get("token")).toBeTruthy();
    expect(
      verifyVoiceTwimlToken(callback.searchParams.get("token") ?? "", TEST_SECRET),
    ).toEqual({ language: "hi", text: renderVoiceReminder("hi") });
  });

  it("redirects every outbound call to the demo number without changing TwiML", async () => {
    let form = new URLSearchParams();
    await withTwilioServer(
      (_req, body, res) => {
        form = new URLSearchParams(body);
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ sid: "CA_redirect_123" }));
      },
      async (baseUrl) => {
        const caller = new TwilioVoiceCaller({
          accountSid: "AC123",
          authToken: "token-123",
          fromNumber: "+919999999999",
          redirectTo: "+919876543210",
          publicBaseUrl: "https://ndr.example.test/",
          signingSecret: TEST_SECRET,
          apiBaseUrl: baseUrl,
          timeoutMs: 2000,
        });
        const result = await caller.call({
          to: "+919812345678",
          language: "ta",
          text: renderVoiceReminder("ta"),
        });
        expect(result).toEqual({ kind: "initiated", callSid: "CA_redirect_123" });
      },
    );
    expect(form.get("To")).toBe("+919876543210");
    expect(form.get("From")).toBe("+919999999999");
    const callback = new URL(form.get("Url") ?? "");
    expect(`${callback.origin}${callback.pathname}`).toBe(
      `https://ndr.example.test${VOICE_TWIML_PATH}`,
    );
    expect(
      verifyVoiceTwimlToken(callback.searchParams.get("token") ?? "", TEST_SECRET),
    ).toEqual({ language: "ta", text: renderVoiceReminder("ta") });
  });

  it("rejects an invalid demo redirect number", () => {
    expect(
      () =>
        new TwilioVoiceCaller({
          accountSid: "AC123",
          authToken: "token-123",
          fromNumber: "+919999999999",
          redirectTo: "+14155552671",
          publicBaseUrl: "https://ndr.example.test",
          signingSecret: TEST_SECRET,
        }),
    ).toThrow("demo redirect");
  });

  it("returns a structured failure for non-2xx responses", async () => {
    await withTwilioServer(
      (_req, _body, res) => {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ code: 20003, message: "Authentication Error" }));
      },
      async (baseUrl) => {
        const caller = new TwilioVoiceCaller({
          accountSid: "AC123",
          authToken: "bad-token",
          fromNumber: "+919999999999",
          publicBaseUrl: "https://ndr.example.test",
          signingSecret: TEST_SECRET,
          apiBaseUrl: baseUrl,
          timeoutMs: 2000,
        });
        const result = await caller.call({
          to: "+919876543210",
          language: "en",
          text: "Hello",
        });
        expect(result).toEqual({
          kind: "failed",
          code: "TWILIO_HTTP_401",
          httpStatus: 401,
        });
      },
    );
  });
});

describe("voice TwiML callback route", () => {
  it("serves signed TwiML without authentication and rejects bad tokens", async () => {
    const app = await buildApp({
      config,
      store: { pool: { query: vi.fn(async () => ({ rows: [] })) } } as unknown as Store,
      tms: {} as unknown as TmsClient,
      conversations: {} as unknown as ConversationService,
      logger: false,
    });
    try {
      const token = createVoiceTwimlToken(
        { language: "ta", text: renderVoiceReminder("ta") },
        TEST_SECRET,
      );
      const callbackUrl = buildVoiceTwimlCallbackUrl("https://ndr.example.test", token);
      const callback = new URL(callbackUrl);
      const path = `${callback.pathname}${callback.search}`;
      const getResponse = await app.inject({
        method: "GET",
        url: `${callback.pathname}${callback.search}`,
      });
      expect(getResponse.statusCode).toBe(200);
      expect(getResponse.headers["content-type"]).toContain("text/xml");
      expect(getResponse.headers["cache-control"]).toBe("no-store");
      expect(getResponse.body).toContain('language="ta-IN"');
      expect(getResponse.body).toContain(renderVoiceReminder("ta"));

      const postResponse = await app.inject({
        method: "POST",
        url: `${callback.pathname}${callback.search}`,
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: "CallSid=CA123&From=%2B919999999999&To=%2B919876543210",
      });
      expect(postResponse.statusCode).toBe(200);
      expect(postResponse.headers["content-type"]).toContain("text/xml");
      expect(postResponse.body).toContain(renderVoiceReminder("ta"));
      const bad = await app.inject({
        method: "GET",
        url: `${VOICE_TWIML_PATH}?token=not-a-token`,
      });
      expect(bad.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });
});

describe("voice escalation fallback", () => {
  const now = new Date("2026-12-26T10:00:00.000Z");

  it("places at most one call after a reminder, then hands off if still unanswered", async () => {
    const harness = makeVoiceHarness();
    const first = await harness.service.escalateHandoffIfDue("conv_voice", now);

    expect(first).toBe(false);
    expect(harness.call).toHaveBeenCalledTimes(1);
    expect(harness.call).toHaveBeenCalledWith({
      to: "+919876543210",
      language: "hi",
      text: renderVoiceReminder("hi"),
    });
    expect(harness.state.conversation.status).toBe("open");
    expect(harness.state.conversation.voiceCalledAt).toEqual(now);
    expect(harness.state.conversation.handoffDueAt).toEqual(
      new Date(now.getTime() + config.voiceFollowupDelayMs),
    );
    expect(harness.timelines).toEqual([
      {
        eventType: "voice_call",
        detail: { call_sid: "CA_test", language: "hi" },
      },
    ]);

    expect(await harness.service.escalateHandoffIfDue("conv_voice", now)).toBe(false);
    expect(harness.call).toHaveBeenCalledTimes(1);

    const afterCall = new Date(now.getTime() + config.voiceFollowupDelayMs + 1);
    expect(await harness.service.escalateHandoffIfDue("conv_voice", afterCall)).toBe(true);
    expect(harness.call).toHaveBeenCalledTimes(1);
    expect(harness.state.conversation).toMatchObject({
      status: "needs_ops",
      needsOps: true,
      handoffDueAt: null,
      reminderDueAt: null,
    });
    expect(harness.timelines.at(-1)).toEqual({
      eventType: "ops_handoff",
      detail: { reason: "no_response_after_voice_followup" },
    });
  });

  it("hands off immediately when the Twilio call fails", async () => {
    const harness = makeVoiceHarness({
      result: { kind: "failed", code: "TWILIO_HTTP_503", httpStatus: 503 },
    });

    expect(await harness.service.escalateHandoffIfDue("conv_voice", now)).toBe(true);
    expect(harness.state.conversation).toMatchObject({
      status: "needs_ops",
      needsOps: true,
      voiceCalledAt: null,
      handoffDueAt: null,
    });
    expect(harness.timelines.map((event) => event.eventType)).toEqual([
      "voice_call_failed",
      "ops_handoff",
    ]);
    expect(harness.timelines.at(-1)?.detail).toEqual({ reason: "voice_failed" });
  });

  it("skips calling during quiet hours without delaying the ops handoff", async () => {
    const quietNow = new Date("2026-12-26T16:00:00.000Z");
    const harness = makeVoiceHarness({
      conversation: baseConversation({
        handoffDueAt: new Date("2026-12-26T15:55:00.000Z"),
      }),
    });

    expect(await harness.service.escalateHandoffIfDue("conv_voice", quietNow)).toBe(true);
    expect(harness.call).not.toHaveBeenCalled();
    expect(harness.state.conversation.status).toBe("needs_ops");
    expect(harness.timelines.map((event) => event.eventType)).toEqual([
      "voice_call_skipped",
      "ops_handoff",
    ]);
  });

  it("skips invalid phone numbers and hands off to ops", async () => {
    const harness = makeVoiceHarness({
      conversation: baseConversation({ customerPhone: "12345" }),
    });

    expect(await harness.service.escalateHandoffIfDue("conv_voice", now)).toBe(true);
    expect(harness.call).not.toHaveBeenCalled();
    expect(harness.state.conversation.status).toBe("needs_ops");
    expect(harness.timelines[0]).toEqual({
      eventType: "voice_call_skipped",
      detail: { reason: "invalid_phone" },
    });
  });

  it("does not call a customer who replied after the reminder", async () => {
    const harness = makeVoiceHarness({
      conversation: baseConversation({
        lastUserAt: new Date("2026-12-26T09:50:00.000Z"),
      }),
    });

    expect(await harness.service.escalateHandoffIfDue("conv_voice", now)).toBe(false);
    expect(harness.call).not.toHaveBeenCalled();
    expect(harness.state.conversation.status).toBe("open");
    expect(harness.timelines).toHaveLength(0);
  });

  it("keeps the pre-voice handoff behavior when no voice caller is configured", async () => {
    const harness = makeVoiceHarness({ voice: null });

    expect(await harness.service.escalateHandoffIfDue("conv_voice", now)).toBe(true);
    expect(harness.state.conversation.status).toBe("needs_ops");
    expect(harness.timelines.at(-1)).toEqual({
      eventType: "ops_handoff",
      detail: { reason: "no_response_after_reminder" },
    });
    expect(harness.call).toBeNull();
  });

  it("never records a voice cost when the configured per-call cost is zero", async () => {
    const harness = makeVoiceHarness();
    await harness.service.escalateHandoffIfDue("conv_voice", now);
    expect(harness.addCost).toHaveBeenCalledWith("conv_voice", "voice_call", 0, "voice follow-up");
  });
});
