import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/server/app.js";
import { loadConfig } from "../src/server/config.js";
import type { ConversationService } from "../src/server/conversation.js";
import type { ConversationRecord, Store, TimelineRecord } from "../src/server/store.js";
import type { TmsClient } from "../src/server/tms.js";
import type { WhatsAppSendResult, WhatsAppSender } from "../src/server/whatsapp.js";
import {
  WHATSAPP_INBOUND_PATH,
  WHATSAPP_UNMATCHED_REPLY,
  TwilioWhatsAppSender,
  buildWhatsAppSender,
  buildWhatsAppTwiml,
  buildWhatsAppWebhookUrl,
  computeTwilioSignature,
  normalizeWhatsAppPhone,
  normalizeWhatsAppSender,
  parseWhatsAppInbound,
  splitWhatsAppText,
  verifyTwilioSignature,
  whatsAppAddressForPhone,
} from "../src/server/whatsapp.js";

const TEST_SECRET = "whatsapp-test-application-secret-0123456789";
const WHATSAPP_TOKEN = "whatsapp-test-auth-token-123";
const WHATSAPP_URL = "https://ndr.example.test/api/whatsapp/inbound";

const config = loadConfig({
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  APP_SECRET: TEST_SECRET,
  SESSION_SECRET: "whatsapp-test-session-secret-0123456789",
  OPS_PASSWORD: "whatsapp-ops-admin-password",
  WHATSAPP_ENABLED: "true",
  TWILIO_ACCOUNT_SID: "AC123",
  TWILIO_AUTH_TOKEN: WHATSAPP_TOKEN,
  TWILIO_WHATSAPP_FROM: "whatsapp:+14155238886",
  PUBLIC_BASE_URL: "https://ndr.example.test",
  VOICE_CALLS_ENABLED: "false",
});

function webhookParams(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    MessageSid: "SM1234567890abcdef",
    SmsMessageSid: "SM1234567890abcdef",
    AccountSid: "AC123",
    From: "whatsapp:+919876543210",
    To: "whatsapp:+14155238886",
    Body: "  Please reschedule for tomorrow  ",
    NumMedia: "0",
    ProfileName: "Asha",
    WaId: "919876543210",
    ...overrides,
  };
}

function signatureFor(params: Record<string, string>, url = WHATSAPP_URL): string {
  return computeTwilioSignature(WHATSAPP_TOKEN, url, new URLSearchParams(params));
}

function webhookBody(params: Record<string, string>): string {
  return new URLSearchParams(params).toString();
}

async function withHttpServer(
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

describe("Twilio WhatsApp primitives", () => {
  it("normalizes Indian WhatsApp addresses and sender addresses", () => {
    expect(normalizeWhatsAppPhone("whatsapp:+919876543210")).toBe("+919876543210");
    expect(normalizeWhatsAppPhone("whatsapp:+91 98765 43210")).toBe("+919876543210");
    expect(normalizeWhatsAppPhone("+919876543210")).toBe("+919876543210");
    expect(normalizeWhatsAppPhone("09876543210")).toBe("+919876543210");
    expect(normalizeWhatsAppPhone("whatsapp:+14155552671")).toBeNull();
    expect(normalizeWhatsAppPhone("whatsapp:not-a-number")).toBeNull();
    expect(normalizeWhatsAppPhone("")).toBeNull();

    expect(normalizeWhatsAppSender("whatsapp:+14155238886")).toBe("whatsapp:+14155238886");
    expect(normalizeWhatsAppSender("+14155238886")).toBe("whatsapp:+14155238886");
    expect(normalizeWhatsAppSender("whatsapp:+919876543210")).toBe("whatsapp:+919876543210");
    expect(normalizeWhatsAppSender("whatsapp:")).toBeNull();
    expect(normalizeWhatsAppSender("whatsapp:14155238886")).toBeNull();
    expect(whatsAppAddressForPhone("+919876543210")).toBe("whatsapp:+919876543210");
  });

  it("signs sorted params and rejects tampered signatures", () => {
    const params = new URLSearchParams({
      MessageSid: "SM1234567890abcdef",
      From: "whatsapp:+919876543210",
      Body: "Hello & <there>",
    });
    const signature = computeTwilioSignature(WHATSAPP_TOKEN, WHATSAPP_URL, params);
    expect(
      verifyTwilioSignature({
        authToken: WHATSAPP_TOKEN,
        signature,
        url: WHATSAPP_URL,
        params,
      }),
    ).toBe(true);
    expect(
      verifyTwilioSignature({
        authToken: WHATSAPP_TOKEN,
        signature,
        url: WHATSAPP_URL,
        params: new URLSearchParams({ ...Object.fromEntries(params), Body: "Changed" }),
      }),
    ).toBe(false);
    expect(
      verifyTwilioSignature({
        authToken: WHATSAPP_TOKEN,
        signature: `${signature}x`,
        url: WHATSAPP_URL,
        params,
      }),
    ).toBe(false);
    expect(
      verifyTwilioSignature({
        authToken: "wrong-token",
        signature,
        url: WHATSAPP_URL,
        params,
      }),
    ).toBe(false);
    expect(
      verifyTwilioSignature({
        authToken: WHATSAPP_TOKEN,
        signature: "",
        url: WHATSAPP_URL,
        params,
      }),
    ).toBe(false);
  });

  it("requires explicit or inferred config, credentials and HTTPS webhook URL", () => {
    expect(buildWhatsAppWebhookUrl(config)).toBe(WHATSAPP_URL);
    expect(buildWhatsAppWebhookUrl({ ...config, whatsappEnabled: false })).toBeNull();
    expect(buildWhatsAppWebhookUrl({ ...config, twilioAuthToken: "" })).toBeNull();
    expect(buildWhatsAppWebhookUrl({ ...config, publicBaseUrl: "" })).toBeNull();
    expect(buildWhatsAppWebhookUrl({ ...config, publicBaseUrl: "http://ndr.example.test" })).toBeNull();
    expect(buildWhatsAppSender(config)).not.toBeNull();
    expect(buildWhatsAppSender({ ...config, whatsappEnabled: false })).toBeNull();
    expect(buildWhatsAppSender({ ...config, twilioAccountSid: "" })).toBeNull();
    expect(buildWhatsAppSender({ ...config, twilioAuthToken: "" })).toBeNull();
    expect(buildWhatsAppSender({ ...config, twilioWhatsAppFrom: "whatsapp:invalid" })).toBeNull();

    const inferred = loadConfig({
      NODE_ENV: "test",
      TWILIO_WHATSAPP_FROM: "whatsapp:+14155238886",
    });
    expect(inferred.whatsappEnabled).toBe(true);
    const disabled = loadConfig({
      NODE_ENV: "test",
      TWILIO_WHATSAPP_FROM: "whatsapp:+14155238886",
      WHATSAPP_ENABLED: "false",
    });
    expect(disabled.whatsappEnabled).toBe(false);
  });

  it("parses inbound messages and ignores media-only, malformed, empty and oversized content", () => {
    const parsed = parseWhatsAppInbound(new URLSearchParams(webhookParams()));
    expect(parsed).toEqual({
      kind: "message",
      messageSid: "SM1234567890abcdef",
      fromE164: "+919876543210",
      body: "Please reschedule for tomorrow",
      numMedia: 0,
    });

    const media = parseWhatsAppInbound(new URLSearchParams(webhookParams({ NumMedia: "1" })));
    expect(media).toEqual({
      kind: "ignored",
      messageSid: "SM1234567890abcdef",
      reason: "media_only",
    });
    const empty = parseWhatsAppInbound(new URLSearchParams(webhookParams({ Body: "   " })));
    expect(empty).toEqual({
      kind: "ignored",
      messageSid: "SM1234567890abcdef",
      reason: "empty_body",
    });
    const tooLong = parseWhatsAppInbound(
      new URLSearchParams(webhookParams({ Body: "a".repeat(4001) })),
    );
    expect(tooLong).toEqual({
      kind: "ignored",
      messageSid: "SM1234567890abcdef",
      reason: "body_too_long",
    });
    const badFrom = parseWhatsAppInbound(
      new URLSearchParams(webhookParams({ From: "whatsapp:+14155552671" })),
    );
    expect(badFrom).toEqual({
      kind: "ignored",
      messageSid: "SM1234567890abcdef",
      reason: "invalid_from",
    });
    const badSid = parseWhatsAppInbound(new URLSearchParams(webhookParams({ MessageSid: "bad sid!" })));
    expect(badSid).toEqual({
      kind: "ignored",
      messageSid: null,
      reason: "invalid_message_sid",
    });
  });

  it("builds escaped TwiML and splits long replies into bounded message parts", () => {
    expect(buildWhatsAppTwiml([])).toBe("<Response></Response>");
    expect(buildWhatsAppTwiml(["Hello <Asha> & 'ji'"])).toBe(
      '<?xml version="1.0" encoding="UTF-8"?><Response><Message><Body>Hello &lt;Asha&gt; &amp; &apos;ji&apos;</Body></Message></Response>',
    );
    const long = Array.from({ length: 400 }, (_, index) => `word${index}`).join(" ");
    const chunks = splitWhatsAppText(long, 100);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(Array.from(chunk).length).toBeLessThanOrEqual(100);
      expect(chunk.startsWith(" ")).toBe(false);
      expect(chunk.endsWith(" ")).toBe(false);
    }
    expect(chunks.join(" ")).toBe(long);
    expect(buildWhatsAppTwiml([long]).match(/<Message>/g)?.length).toBeGreaterThan(1);
  });
});

describe("Twilio WhatsApp REST sender", () => {
  it("posts form-encoded messages and maps Twilio success", async () => {
    let requestPath = "";
    let authHeader = "";
    let contentType = "";
    let form = new URLSearchParams();
    await withHttpServer(
      (req, body, res) => {
        requestPath = req.url ?? "";
        authHeader = req.headers.authorization ?? "";
        contentType = req.headers["content-type"] ?? "";
        form = new URLSearchParams(body);
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ sid: "SM_live_123" }));
      },
      async (baseUrl) => {
        const sender = new TwilioWhatsAppSender({
          accountSid: "AC123",
          authToken: "secret-token",
          from: "whatsapp:+14155238886",
          apiBaseUrl: baseUrl,
          timeoutMs: 2000,
        });
        const result = await sender.send({
          toE164: "+919876543210",
          body: "Reply from ops",
        });
        expect(result).toEqual({ kind: "sent", messageSid: "SM_live_123", parts: 1 });
      },
    );
    expect(requestPath).toBe("/2010-04-01/Accounts/AC123/Messages.json");
    expect(authHeader).toBe(`Basic ${Buffer.from("AC123:secret-token").toString("base64")}`);
    expect(contentType).toContain("application/x-www-form-urlencoded");
    expect(form.get("From")).toBe("whatsapp:+14155238886");
    expect(form.get("To")).toBe("whatsapp:+919876543210");
    expect(form.get("Body")).toBe("Reply from ops");
  });

  it("reports HTTP failures without treating them as delivered", async () => {
    await withHttpServer(
      (_req, _body, res) => {
        res.writeHead(429, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ code: 20429, message: "Too many requests" }));
      },
      async (baseUrl) => {
        const sender = new TwilioWhatsAppSender({
          accountSid: "AC123",
          authToken: "secret-token",
          from: "whatsapp:+14155238886",
          apiBaseUrl: baseUrl,
          timeoutMs: 2000,
        });
        const result = await sender.send({ toE164: "+919876543210", body: "Hello" });
        expect(result).toEqual({ kind: "failed", code: "TWILIO_HTTP_429", httpStatus: 429 });
      },
    );
  });

  it("overrides every outbound recipient with the demo redirect number", async () => {
    const forms: URLSearchParams[] = [];
    await withHttpServer(
      (_req, body, res) => {
        forms.push(new URLSearchParams(body));
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ sid: `SM_redirect_${forms.length}` }));
      },
      async (baseUrl) => {
        const sender = new TwilioWhatsAppSender({
          accountSid: "AC123",
          authToken: "secret-token",
          from: "whatsapp:+14155238886",
          redirectTo: "+919876543210",
          apiBaseUrl: baseUrl,
          timeoutMs: 2000,
        });
        const first = await sender.send({
          toE164: "+919812345678",
          body: "First redirected reply",
        });
        const second = await sender.send({
          toE164: "+14155552671",
          body: "Invalid original still redirected",
        });
        expect(first).toEqual({ kind: "sent", messageSid: "SM_redirect_1", parts: 1 });
        expect(second).toEqual({ kind: "sent", messageSid: "SM_redirect_2", parts: 1 });
      },
    );
    expect(forms).toHaveLength(2);
    expect(forms.map((form) => form.get("To"))).toEqual([
      "whatsapp:+919876543210",
      "whatsapp:+919876543210",
    ]);
    expect(forms.map((form) => form.get("Body"))).toEqual([
      "First redirected reply",
      "Invalid original still redirected",
    ]);
  });

  it("rejects an invalid demo redirect number", () => {
    expect(
      () =>
        new TwilioWhatsAppSender({
          accountSid: "AC123",
          authToken: "secret-token",
          from: "whatsapp:+14155238886",
          redirectTo: "+14155552671",
        }),
    ).toThrow("demo redirect");
  });

  it("rejects invalid recipients locally before making a request", async () => {
    let requests = 0;
    await withHttpServer(
      (_req, _body, res) => {
        requests += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ sid: "SM_unexpected" }));
      },
      async (baseUrl) => {
        const sender = new TwilioWhatsAppSender({
          accountSid: "AC123",
          authToken: "secret-token",
          from: "whatsapp:+14155238886",
          apiBaseUrl: baseUrl,
          timeoutMs: 2000,
        });
        const result = await sender.send({ toE164: "+14155552671", body: "Hello" });
        expect(result).toEqual({
          kind: "failed",
          code: "INVALID_WHATSAPP_RECIPIENT",
          httpStatus: null,
        });
        expect(requests).toBe(0);
      },
    );
  });
});

interface WebhookHarnessOptions {
  readonly activePhone?: string | null;
  readonly receiveError?: Error;
  readonly conversationId?: string;
}

function makeWebhookHarness(options: WebhookHarnessOptions = {}) {
  const conversationId = options.conversationId ?? "conv_wa";
  const activePhone = options.activePhone === undefined ? "+919876543210" : options.activePhone;
  const claimed = new Set<string>();
  const completed = new Set<string>();
  const bound: Array<{ phone: string; conversationId: string }> = [];
  const timelines: Array<{ eventType: string; detail: Readonly<Record<string, unknown>> | null }> = [];

  const findActiveConversationByPhone = vi.fn(async (phone: string) =>
    phone === activePhone ? ({ id: conversationId } as ConversationRecord) : null,
  );
  const claimWhatsAppInbound = vi.fn(
    async (messageSid: string, _phone: string, _conversationId: string | null) => {
      if (claimed.has(messageSid)) return false;
      claimed.add(messageSid);
      return true;
    },
  );
  const completeWhatsAppInbound = vi.fn(async (messageSid: string) => {
    completed.add(messageSid);
  });
  const releaseWhatsAppInbound = vi.fn(async (messageSid: string) => {
    claimed.delete(messageSid);
  });
  const bindWhatsAppThread = vi.fn(async (phone: string, conversation: string) => {
    bound.push({ phone, conversationId: conversation });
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
  const store = {
    findActiveConversationByPhone,
    claimWhatsAppInbound,
    completeWhatsAppInbound,
    releaseWhatsAppInbound,
    bindWhatsAppThread,
    addTimeline,
    addMessage: vi.fn(async () => undefined),
    addCost: vi.fn(async () => undefined),
    getConversation: vi.fn(async () => null),
    updateConversation: vi.fn(async () => null),
    listMessages: vi.fn(async () => []),
    listTimeline: vi.fn(async () => timelines),
    getWhatsAppThreadByConversation: vi.fn(async () => null),
  } as unknown as Store;

  const receiveMessage = vi.fn(async (_id: string, _text: string) => {
    if (options.receiveError !== undefined) throw options.receiveError;
    return { replies: ["Please pay Rs 499 using the secure link."] };
  });
  const conversations = { receiveMessage } as unknown as ConversationService;

  return {
    store,
    conversations,
    claimed,
    completed,
    bound,
    timelines,
    findActiveConversationByPhone,
    claimWhatsAppInbound,
    completeWhatsAppInbound,
    releaseWhatsAppInbound,
    bindWhatsAppThread,
    receiveMessage,
  };
}

async function createWebhookApp(
  harness: ReturnType<typeof makeWebhookHarness>,
  overrideConfig = config,
) {
  return buildApp({
    config: overrideConfig,
    store: harness.store,
    tms: {} as unknown as TmsClient,
    conversations: harness.conversations,
    whatsappSender: null,
    logger: false,
  });
}

describe("WhatsApp webhook route", () => {
  it("verifies the signature, routes the reply and acknowledges duplicates once", async () => {
    const harness = makeWebhookHarness();
    const app = await createWebhookApp(harness);
    try {
      const params = webhookParams();
      const body = webhookBody(params);
      const first = await app.inject({
        method: "POST",
        url: WHATSAPP_INBOUND_PATH,
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-twilio-signature": signatureFor(params),
        },
        payload: body,
      });
      expect(first.statusCode).toBe(200);
      expect(first.headers["content-type"]).toContain("text/xml");
      expect(first.body).toContain("Please pay Rs 499 using the secure link.");
      expect(harness.findActiveConversationByPhone).toHaveBeenCalledWith("+919876543210");
      expect(harness.bindWhatsAppThread).toHaveBeenCalledWith("+919876543210", "conv_wa");
      expect(harness.receiveMessage).toHaveBeenCalledWith(
        "conv_wa",
        "Please reschedule for tomorrow",
        "whatsapp",
      );
      expect(harness.completeWhatsAppInbound).toHaveBeenCalledWith("SM1234567890abcdef");

      const duplicate = await app.inject({
        method: "POST",
        url: WHATSAPP_INBOUND_PATH,
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-twilio-signature": signatureFor(params),
        },
        payload: body,
      });
      expect(duplicate.statusCode).toBe(200);
      expect(duplicate.body).toBe("<Response></Response>");
      expect(harness.receiveMessage).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });

  it("rejects a tampered request before parsing or touching the store", async () => {
    const harness = makeWebhookHarness();
    const app = await createWebhookApp(harness);
    try {
      const params = webhookParams();
      const body = webhookBody({ ...params, Body: "Tampered" });
      const response = await app.inject({
        method: "POST",
        url: WHATSAPP_INBOUND_PATH,
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-twilio-signature": signatureFor(params),
        },
        payload: body,
      });
      expect(response.statusCode).toBe(403);
      expect(harness.findActiveConversationByPhone).not.toHaveBeenCalled();
      expect(harness.claimWhatsAppInbound).not.toHaveBeenCalled();
      expect(harness.receiveMessage).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("ignores media-only webhooks after signature verification", async () => {
    const harness = makeWebhookHarness();
    const app = await createWebhookApp(harness);
    try {
      const params = webhookParams({ NumMedia: "1", Body: "" });
      const response = await app.inject({
        method: "POST",
        url: WHATSAPP_INBOUND_PATH,
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-twilio-signature": signatureFor(params),
        },
        payload: webhookBody(params),
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe("<Response></Response>");
      expect(harness.claimWhatsAppInbound).not.toHaveBeenCalled();
      expect(harness.receiveMessage).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("returns a generic matching prompt for an unmatched phone and records the message once", async () => {
    const harness = makeWebhookHarness({ activePhone: null });
    const app = await createWebhookApp(harness);
    try {
      const params = webhookParams();
      const response = await app.inject({
        method: "POST",
        url: WHATSAPP_INBOUND_PATH,
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-twilio-signature": signatureFor(params),
        },
        payload: webhookBody(params),
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain(WHATSAPP_UNMATCHED_REPLY.replaceAll("'", "&apos;"));
      expect(harness.receiveMessage).not.toHaveBeenCalled();
      expect(harness.bindWhatsAppThread).not.toHaveBeenCalled();
      expect(harness.completeWhatsAppInbound).toHaveBeenCalledWith("SM1234567890abcdef");
      expect(harness.findActiveConversationByPhone).toHaveBeenCalledWith("+919876543210");

      const paramsWithPii = webhookParams({ From: "whatsapp:+919876543211" });
      const responseWithPii = await app.inject({
        method: "POST",
        url: WHATSAPP_INBOUND_PATH,
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-twilio-signature": signatureFor(paramsWithPii),
        },
        payload: webhookBody(paramsWithPii),
      });
      expect(responseWithPii.statusCode).toBe(200);
      expect(harness.findActiveConversationByPhone).toHaveBeenLastCalledWith("+919876543211");
    } finally {
      await app.close();
    }
  });

  it("releases the inbound claim when the conversation step fails so Twilio can retry", async () => {
    const harness = makeWebhookHarness({ receiveError: new Error("temporary store failure") });
    const app = await createWebhookApp(harness);
    try {
      const params = webhookParams();
      const response = await app.inject({
        method: "POST",
        url: WHATSAPP_INBOUND_PATH,
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-twilio-signature": signatureFor(params),
        },
        payload: webhookBody(params),
      });
      expect(response.statusCode).toBe(500);
      expect(harness.releaseWhatsAppInbound).toHaveBeenCalledWith("SM1234567890abcdef");
      expect(harness.claimed.has("SM1234567890abcdef")).toBe(false);
      expect(harness.completed.has("SM1234567890abcdef")).toBe(false);
    } finally {
      await app.close();
    }
  });

  it("returns 503 without a configured WhatsApp channel", async () => {
    const harness = makeWebhookHarness();
    const app = await createWebhookApp(harness, { ...config, whatsappEnabled: false });
    try {
      const params = webhookParams();
      const response = await app.inject({
        method: "POST",
        url: WHATSAPP_INBOUND_PATH,
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: webhookBody(params),
      });
      expect(response.statusCode).toBe(503);
      expect(harness.claimWhatsAppInbound).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});

async function makeOpsTakeoverApp(sendResult: WhatsAppSendResult | Error) {
  const createdAt = new Date("2026-12-26T08:30:00.000Z");
  let conversation: ConversationRecord = {
    id: "conv_wa_ops",
    publicToken: "tok_wa_ops_public_1234567890",
    awb: "DLV-WA-0001",
    tmsKeyEnc: "encrypted",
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
    status: "needs_ops",
    outcomeAction: null,
    pending: null,
    needsOps: true,
    takeover: false,
    reminderSentAt: createdAt,
    reminderDueAt: null,
    handoffDueAt: null,
    voiceCalledAt: null,
    outcomeVerifiedAt: null,
    firstContactedAt: createdAt,
    lastMessageAt: createdAt,
    lastUserAt: createdAt,
    createdAt,
    updatedAt: createdAt,
  };
  const timelines: TimelineRecord[] = [];
  const messages: Array<Record<string, unknown>> = [];
  const send = vi.fn(async (): Promise<WhatsAppSendResult> => {
    if (sendResult instanceof Error) throw sendResult;
    return sendResult;
  });
  const store = {
    getConversation: vi.fn(async (id: string) => (id === conversation.id ? conversation : null)),
    updateConversation: vi.fn(async (_id: string, patch: Partial<ConversationRecord>) => {
      conversation = { ...conversation, ...patch, updatedAt: new Date() };
      return conversation;
    }),
    addMessage: vi.fn(async (_id: string, sender: string, body: string, kind: string) => {
      messages.push({ id: messages.length + 1, conversationId: conversation.id, sender, body, kind, meta: null, createdAt: new Date() });
      return messages[messages.length - 1];
    }),
    addCost: vi.fn(async () => undefined),
    addTimeline: vi.fn(
      async (
        conversationId: string,
        eventType: string,
        detail: Readonly<Record<string, unknown>> | null = null,
      ) => {
        const row: TimelineRecord = {
          id: timelines.length + 1,
          conversationId,
          eventType,
          detail,
          createdAt: new Date(),
        };
        timelines.push(row);
        return row;
      },
    ),
    listMessages: vi.fn(async () => messages),
    listTimeline: vi.fn(async () => [...timelines]),
    listWriteIntents: vi.fn(async () => []),
    getConversationCost: vi.fn(async () => ({ totalInr: 0, entries: [] })),
    getWhatsAppThreadByConversation: vi.fn(async () => "+919876543210"),
  } as unknown as Store;
  const app = await buildApp({
    config,
    store,
    tms: {} as unknown as TmsClient,
    conversations: {} as unknown as ConversationService,
    whatsappSender: { send } as unknown as WhatsAppSender,
    logger: false,
  });
  return { app, store, send, timelines, messages };
}

async function loginOps(app: Awaited<ReturnType<typeof makeOpsTakeoverApp>>["app"]) {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "admin", password: "whatsapp-ops-admin-password" },
  });
  expect(response.statusCode).toBe(200);
  const rawHeader = response.headers["set-cookie"];
  const header = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (typeof header !== "string") throw new Error("Expected a session cookie");
  return header.split(";")[0] ?? "";
}

describe("WhatsApp ops takeover replies", () => {
  it("forwards an ops reply through the sender and records sanitized delivery evidence", async () => {
    const harness = await makeOpsTakeoverApp({ kind: "sent", messageSid: "SM_out_123", parts: 1 });
    try {
      const cookie = await loginOps(harness.app);
      const response = await harness.app.inject({
        method: "POST",
        url: "/api/conversations/conv_wa_ops/takeover",
        headers: { cookie },
        payload: { text: "We will call before 5pm." },
      });
      expect(response.statusCode).toBe(200);
      expect(harness.send).toHaveBeenCalledWith({
        toE164: "+919876543210",
        body: "We will call before 5pm.",
      });
      expect(harness.timelines.at(-1)).toMatchObject({
        eventType: "whatsapp_reply_sent",
        detail: { message_sid: "SM_out_123", parts: 1 },
      });
      expect(JSON.stringify(harness.timelines)).not.toContain("We will call before 5pm.");
    } finally {
      await harness.app.close();
    }
  });

  it("keeps the takeover successful and records a sanitized failure when WhatsApp delivery fails", async () => {
    const harness = await makeOpsTakeoverApp(new Error("network down with secret body"));
    try {
      const cookie = await loginOps(harness.app);
      const response = await harness.app.inject({
        method: "POST",
        url: "/api/conversations/conv_wa_ops/takeover",
        headers: { cookie },
        payload: { text: "Private reply body" },
      });
      expect(response.statusCode).toBe(200);
      expect(harness.send).toHaveBeenCalledTimes(1);
      expect(harness.timelines.at(-1)).toMatchObject({
        eventType: "whatsapp_reply_failed",
        detail: { code: "WHATSAPP_SENDER_ERROR", http_status: null },
      });
      expect(JSON.stringify(harness.timelines)).not.toContain("Private reply body");
      expect(JSON.stringify(harness.timelines)).not.toContain("secret body");
    } finally {
      await harness.app.close();
    }
  });
});
