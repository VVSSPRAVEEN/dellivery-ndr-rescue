import { createHmac, timingSafeEqual } from "node:crypto";
import type { AppConfig } from "./config.js";
import { normalizeIndianPhone } from "./voice.js";

export const WHATSAPP_INBOUND_PATH = "/api/whatsapp/inbound";
export const WHATSAPP_UNMATCHED_REPLY =
  "We could not match this WhatsApp number to an active delivery request. Please use the chat link sent for your order or contact the delivery brand's support.";

const DEFAULT_TWILIO_BASE_URL = "https://api.twilio.com";
const DEFAULT_TWILIO_TIMEOUT_MS = 8000;
const MAX_INBOUND_BODY_LENGTH = 4000;
const MAX_WHATSAPP_MESSAGE_LENGTH = 1500;

export type WhatsAppSendResult =
  | {
      readonly kind: "sent";
      readonly messageSid: string | null;
      readonly parts: number;
    }
  | {
      readonly kind: "failed";
      readonly code: string;
      readonly httpStatus: number | null;
    };

export interface WhatsAppSendInput {
  readonly toE164: string;
  readonly body: string;
}

export interface WhatsAppSender {
  send(input: WhatsAppSendInput): Promise<WhatsAppSendResult>;
}

export interface TwilioWhatsAppSenderConfig {
  readonly accountSid: string;
  readonly authToken: string;
  readonly from: string;
  readonly redirectTo?: string | null;
  readonly apiBaseUrl?: string;
  readonly timeoutMs?: number;
}

export type ParsedInboundWhatsApp =
  | {
      readonly kind: "message";
      readonly messageSid: string;
      readonly fromE164: string;
      readonly body: string;
      readonly numMedia: number;
    }
  | {
      readonly kind: "ignored";
      readonly messageSid: string | null;
      readonly reason:
        | "invalid_message_sid"
        | "invalid_from"
        | "media_only"
        | "empty_body"
        | "body_too_long";
    };

function isGenericE164(value: string): boolean {
  return /^\+[1-9]\d{7,14}$/.test(value);
}

/**
 * Normalizes an inbound Twilio WhatsApp address (`whatsapp:+91...` or plain
 * Indian mobile formats) to E.164. Only Indian mobile numbers are accepted for
 * customers so the routing rule cannot accidentally match another country.
 */
export function normalizeWhatsAppPhone(raw: string): string | null {
  const stripped = raw.trim().replace(/^whatsapp:/i, "");
  return normalizeIndianPhone(stripped);
}

/**
 * Normalizes the configured Twilio WhatsApp sender. Twilio sandbox and
 * production senders can be non-Indian numbers, so only E.164 syntax is enforced.
 */
export function normalizeWhatsAppSender(raw: string): string | null {
  const stripped = raw.trim().replace(/^whatsapp:/i, "");
  if (!isGenericE164(stripped)) return null;
  return `whatsapp:${stripped}`;
}

export function whatsAppAddressForPhone(e164: string): string {
  return `whatsapp:${e164}`;
}

export function buildWhatsAppWebhookUrl(
  config: Pick<AppConfig, "whatsappEnabled" | "twilioAuthToken" | "publicBaseUrl">,
): string | null {
  if (!config.whatsappEnabled) return null;
  if (config.twilioAuthToken.trim() === "") return null;
  const base = config.publicBaseUrl.trim().replace(/\/+$/, "");
  if (!/^https:\/\//.test(base)) return null;
  return `${base}${WHATSAPP_INBOUND_PATH}`;
}

export function computeTwilioSignature(
  authToken: string,
  url: string,
  params: URLSearchParams,
): string {
  let data = url;
  const entries = [...params.entries()].sort(([leftKey, leftValue], [rightKey, rightValue]) => {
    if (leftKey === rightKey) return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
    return leftKey < rightKey ? -1 : 1;
  });
  for (const [key, value] of entries) data += `${key}${value}`;
  return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

export function verifyTwilioSignature(input: {
  readonly authToken: string;
  readonly signature: string;
  readonly url: string;
  readonly params: URLSearchParams;
}): boolean {
  if (input.authToken === "" || input.signature === "") return false;
  const expected = computeTwilioSignature(input.authToken, input.url, input.params);
  const receivedBuffer = Buffer.from(input.signature, "utf8");
  const expectedBuffer = Buffer.from(expected, "utf8");
  if (receivedBuffer.length !== expectedBuffer.length) return false;
  return timingSafeEqual(receivedBuffer, expectedBuffer);
}

export function parseWhatsAppInbound(params: URLSearchParams): ParsedInboundWhatsApp {
  const messageSid = (params.get("MessageSid") ?? params.get("SmsMessageSid") ?? "").trim();
  const safeSid = /^[A-Za-z0-9]{8,64}$/.test(messageSid) ? messageSid : null;
  if (safeSid === null) {
    return { kind: "ignored", messageSid: null, reason: "invalid_message_sid" };
  }

  const fromE164 = normalizeWhatsAppPhone(params.get("From") ?? "");
  if (fromE164 === null) {
    return { kind: "ignored", messageSid: safeSid, reason: "invalid_from" };
  }

  const mediaText = (params.get("NumMedia") ?? "0").trim();
  const numMedia = /^\d+$/.test(mediaText) ? Number(mediaText) : 0;
  if (numMedia > 0) {
    return { kind: "ignored", messageSid: safeSid, reason: "media_only" };
  }

  const body = (params.get("Body") ?? "").trim().normalize("NFC");
  if (body === "") {
    return { kind: "ignored", messageSid: safeSid, reason: "empty_body" };
  }
  if (body.length > MAX_INBOUND_BODY_LENGTH) {
    return { kind: "ignored", messageSid: safeSid, reason: "body_too_long" };
  }

  return { kind: "message", messageSid: safeSid, fromE164, body, numMedia };
}

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function splitWhatsAppText(text: string, maxLength = MAX_WHATSAPP_MESSAGE_LENGTH): string[] {
  const trimmed = text.trim();
  if (trimmed === "") return [];
  const points = Array.from(trimmed);
  if (points.length <= maxLength) return [trimmed];

  const chunks: string[] = [];
  let remaining = points;
  while (remaining.length > maxLength) {
    let cut = maxLength;
    for (let index = maxLength; index > Math.floor(maxLength / 2); index -= 1) {
      const candidate = remaining[index - 1];
      if (candidate === " " || candidate === "\n" || candidate === "\t") {
        cut = index;
        break;
      }
    }
    const chunk = remaining.slice(0, cut).join("").trim();
    if (chunk !== "") chunks.push(chunk);
    remaining = remaining.slice(cut);
    while (remaining[0] === " ") remaining = remaining.slice(1);
  }
  const tail = remaining.join("").trim();
  if (tail !== "") chunks.push(tail);
  return chunks;
}

export function buildWhatsAppTwiml(replies: readonly string[]): string {
  const parts = replies.flatMap((reply) => splitWhatsAppText(reply));
  if (parts.length === 0) return "<Response></Response>";
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${parts
    .map((part) => `<Message><Body>${escapeXml(part)}</Body></Message>`)
    .join("")}</Response>`;
}

export class TwilioWhatsAppSender implements WhatsAppSender {
  readonly #config: Required<TwilioWhatsAppSenderConfig>;

  constructor(config: TwilioWhatsAppSenderConfig) {
    const from = normalizeWhatsAppSender(config.from);
    if (from === null) throw new Error("A valid Twilio WhatsApp sender is required");
    const redirectTo = config.redirectTo ?? null;
    const normalizedRedirect = redirectTo === null ? null : normalizeWhatsAppPhone(redirectTo);
    if (redirectTo !== null && normalizedRedirect === null) {
      throw new Error("A valid Indian mobile number is required for the demo redirect");
    }
    this.#config = {
      accountSid: config.accountSid.trim(),
      authToken: config.authToken.trim(),
      from,
      redirectTo: normalizedRedirect,
      apiBaseUrl: (config.apiBaseUrl ?? DEFAULT_TWILIO_BASE_URL).replace(/\/+$/, ""),
      timeoutMs: config.timeoutMs ?? DEFAULT_TWILIO_TIMEOUT_MS,
    };
  }

  async #sendPart(to: string, body: string): Promise<WhatsAppSendResult> {
    const url = `${this.#config.apiBaseUrl}/2010-04-01/Accounts/${encodeURIComponent(this.#config.accountSid)}/Messages.json`;
    const form = new URLSearchParams({
      From: this.#config.from,
      To: to,
      Body: body,
    }).toString();
    const authorization = Buffer.from(
      `${this.#config.accountSid}:${this.#config.authToken}`,
      "utf8",
    ).toString("base64");

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.#config.timeoutMs);
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Basic ${authorization}`,
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: form,
        signal: controller.signal,
      });
      if (!response.ok) {
        // Drain without logging; provider errors can echo request/PII data.
        await response.text().catch(() => "");
        return {
          kind: "failed",
          code: `TWILIO_HTTP_${response.status}`,
          httpStatus: response.status,
        };
      }
      const parsed = (await response.json().catch(() => null)) as unknown;
      const messageSid =
        typeof parsed === "object" &&
        parsed !== null &&
        typeof (parsed as Record<string, unknown>).sid === "string"
          ? ((parsed as Record<string, unknown>).sid as string)
          : null;
      return { kind: "sent", messageSid, parts: 1 };
    } catch {
      return {
        kind: "failed",
        code: timedOut ? "TWILIO_TIMEOUT" : "TWILIO_NETWORK_ERROR",
        httpStatus: null,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async send(input: WhatsAppSendInput): Promise<WhatsAppSendResult> {
    const toE164 = this.#config.redirectTo ?? normalizeWhatsAppPhone(input.toE164);
    if (toE164 === null) {
      return { kind: "failed", code: "INVALID_WHATSAPP_RECIPIENT", httpStatus: null };
    }
    const parts = splitWhatsAppText(input.body);
    if (parts.length === 0) {
      return { kind: "failed", code: "EMPTY_WHATSAPP_BODY", httpStatus: null };
    }
    let lastSid: string | null = null;
    for (const part of parts) {
      const result = await this.#sendPart(whatsAppAddressForPhone(toE164), part);
      if (result.kind === "failed") return result;
      lastSid = result.messageSid;
    }
    return { kind: "sent", messageSid: lastSid, parts: parts.length };
  }
}

export function buildWhatsAppSender(
  config: Pick<
    AppConfig,
    | "whatsappEnabled"
    | "twilioAccountSid"
    | "twilioAuthToken"
    | "twilioWhatsAppFrom"
  > & {
    readonly demoRedirectPhone?: string | null;
  },
): WhatsAppSender | null {
  if (!config.whatsappEnabled) return null;
  const accountSid = config.twilioAccountSid.trim();
  const authToken = config.twilioAuthToken.trim();
  const from = normalizeWhatsAppSender(config.twilioWhatsAppFrom);
  if (accountSid === "" || authToken === "" || from === null) return null;
  return new TwilioWhatsAppSender({
    accountSid,
    authToken,
    from,
    redirectTo: config.demoRedirectPhone ?? null,
  });
}
