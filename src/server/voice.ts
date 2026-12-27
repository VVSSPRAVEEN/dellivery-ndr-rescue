import { createHmac, timingSafeEqual } from "node:crypto";
import { LANGUAGES, type Language } from "../shared/domain.js";
import type { AppConfig } from "./config.js";

export type VoiceCallResult =
  | {
      readonly kind: "initiated";
      readonly callSid: string | null;
    }
  | {
      readonly kind: "failed";
      readonly code: string;
      readonly httpStatus: number | null;
    };

export interface VoiceCallInput {
  readonly to: string;
  readonly language: Language;
  readonly text: string;
}

export interface VoiceCaller {
  call(input: VoiceCallInput): Promise<VoiceCallResult>;
}

export interface TwilioVoiceCallerConfig {
  readonly accountSid: string;
  readonly authToken: string;
  readonly fromNumber: string;
  readonly redirectTo?: string | null;
  readonly publicBaseUrl: string;
  readonly signingSecret: string;
  readonly apiBaseUrl?: string;
  readonly timeoutMs?: number;
}

interface VoiceTwimlTokenPayload {
  readonly v: 1;
  readonly l: Language;
  readonly t: string;
  readonly e: number;
}

export interface VoiceTwimlPayload {
  readonly language: Language;
  readonly text: string;
}

const DEFAULT_TWILIO_BASE_URL = "https://api.twilio.com";
const DEFAULT_TWILIO_TIMEOUT_MS = 8000;
const IST_OFFSET_MS = 330 * 60 * 1000;
const VOICE_TWIML_TOKEN_TTL_SECONDS = 15 * 60;
const MAX_VOICE_TEXT_LENGTH = 2000;
export const VOICE_TWIML_PATH = "/api/voice/twiml";


/**
 * Normalizes an Indian mobile number to E.164 (+91XXXXXXXXXX). Returns null for
 * anything that is not a valid Indian mobile number so the caller can fall back
 * to the operations handoff without placing a call.
 */
export function normalizeIndianPhone(raw: string): string | null {
  const compact = raw.trim().replace(/[\s().-]/g, "");
  if (compact === "") return null;
  let digits: string;
  if (compact.startsWith("+")) {
    if (!/^\+91\d{10}$/.test(compact)) return null;
    digits = compact.slice(3);
  } else if (compact.startsWith("0091") && compact.length === 14) {
    digits = compact.slice(4);
  } else if (compact.startsWith("91") && compact.length === 12) {
    digits = compact.slice(2);
  } else if (compact.startsWith("0") && compact.length === 11) {
    digits = compact.slice(1);
  } else {
    digits = compact;
  }
  if (!/^[6-9]\d{9}$/.test(digits)) return null;
  return `+91${digits}`;
}

export function voiceLocale(language: Language): string {
  if (language === "ta") return "ta-IN";
  if (language === "hi" || language === "hinglish") return "hi-IN";
  return "en-IN";
}

export function voiceName(language: Language): string {
  if (language === "ta") return "Google.ta-IN-Standard-C";
  if (language === "hi" || language === "hinglish") return "Google.hi-IN-Standard-A";
  return "Google.en-IN-Standard-A";
}

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function buildVoiceTwiml(language: Language, text: string): string {
  return `<Response><Say language="${voiceLocale(language)}" voice="${voiceName(language)}">${escapeXml(text)}</Say><Hangup/></Response>`;
}

function signVoiceToken(encodedPayload: string, signingSecret: string): string {
  if (signingSecret === "") return "";
  return createHmac("sha256", signingSecret).update(encodedPayload).digest("base64url");
}

export function createVoiceTwimlToken(
  input: Pick<VoiceCallInput, "language" | "text">,
  signingSecret: string,
  nowMs: number = Date.now(),
): string {
  if (signingSecret === "") throw new Error("Voice TwiML signing secret is required");
  const payload: VoiceTwimlTokenPayload = {
    v: 1,
    l: input.language,
    t: input.text,
    e: Math.floor(nowMs / 1000) + VOICE_TWIML_TOKEN_TTL_SECONDS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${encoded}.${signVoiceToken(encoded, signingSecret)}`;
}

export function verifyVoiceTwimlToken(
  token: string,
  signingSecret: string,
  nowMs: number = Date.now(),
): VoiceTwimlPayload | null {
  if (token === "" || signingSecret === "") return null;
  const separator = token.indexOf(".");
  if (separator <= 0 || separator !== token.lastIndexOf(".")) return null;
  const encoded = token.slice(0, separator);
  const receivedSignature = token.slice(separator + 1);
  if (encoded === "" || receivedSignature === "") return null;

  const expectedSignature = signVoiceToken(encoded, signingSecret);
  const received = Buffer.from(receivedSignature, "utf8");
  const expected = Buffer.from(expectedSignature, "utf8");
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as unknown;
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    if (
      record.v !== 1 ||
      typeof record.l !== "string" ||
      !(LANGUAGES as readonly string[]).includes(record.l) ||
      typeof record.t !== "string" ||
      record.t === "" ||
      record.t.length > MAX_VOICE_TEXT_LENGTH ||
      typeof record.e !== "number" ||
      !Number.isInteger(record.e) ||
      record.e < Math.floor(nowMs / 1000)
    ) {
      return null;
    }
    return { language: record.l as Language, text: record.t };
  } catch {
    return null;
  }
}

export function buildVoiceTwimlCallbackUrl(publicBaseUrl: string, token: string): string {
  return `${publicBaseUrl.replace(/\/+$/, "")}${VOICE_TWIML_PATH}?token=${encodeURIComponent(token)}`;
}

export class TwilioVoiceCaller implements VoiceCaller {
  readonly #config: Required<TwilioVoiceCallerConfig>;

  constructor(config: TwilioVoiceCallerConfig) {
    const redirectTo = config.redirectTo ?? null;
    const normalizedRedirect = redirectTo === null ? null : normalizeIndianPhone(redirectTo);
    if (redirectTo !== null && normalizedRedirect === null) {
      throw new Error("A valid Indian mobile number is required for the demo redirect");
    }
    this.#config = {
      accountSid: config.accountSid,
      authToken: config.authToken,
      fromNumber: config.fromNumber,
      redirectTo: normalizedRedirect,
      publicBaseUrl: config.publicBaseUrl.replace(/\/+$/, ""),
      signingSecret: config.signingSecret,
      apiBaseUrl: (config.apiBaseUrl ?? DEFAULT_TWILIO_BASE_URL).replace(/\/+$/, ""),
      timeoutMs: config.timeoutMs ?? DEFAULT_TWILIO_TIMEOUT_MS,
    };
  }

  async call(input: VoiceCallInput): Promise<VoiceCallResult> {
    const url = `${this.#config.apiBaseUrl}/2010-04-01/Accounts/${encodeURIComponent(this.#config.accountSid)}/Calls.json`;
    const token = createVoiceTwimlToken(input, this.#config.signingSecret);
    // Twilio trial accounts reject inline Twiml. A pre-signed callback URL keeps
    // the spoken text off Twilio request parameters and still works on trial.
    const body = new URLSearchParams({
      To: this.#config.redirectTo ?? input.to,
      From: this.#config.fromNumber,
      Url: buildVoiceTwimlCallbackUrl(this.#config.publicBaseUrl, token),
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
        body,
        signal: controller.signal,
      });
      if (!response.ok) {
        // Drain without logging: provider errors can echo request data.
        await response.text().catch(() => "");
        return {
          kind: "failed",
          code: `TWILIO_HTTP_${response.status}`,
          httpStatus: response.status,
        };
      }
      const parsed = (await response.json().catch(() => null)) as unknown;
      const callSid =
        typeof parsed === "object" &&
        parsed !== null &&
        typeof (parsed as Record<string, unknown>).sid === "string"
          ? ((parsed as Record<string, unknown>).sid as string)
          : null;
      return { kind: "initiated", callSid };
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
}

export function buildVoiceCaller(
  config: Pick<
    AppConfig,
    | "voiceCallsEnabled"
    | "twilioAccountSid"
    | "twilioAuthToken"
    | "twilioFromNumber"
    | "publicBaseUrl"
    | "appSecret"
  > & {
    readonly demoRedirectPhone?: string | null;
  },
): VoiceCaller | null {
  if (!config.voiceCallsEnabled) return null;
  const accountSid = config.twilioAccountSid.trim();
  const authToken = config.twilioAuthToken.trim();
  const fromNumber = config.twilioFromNumber.trim();
  const publicBaseUrl = config.publicBaseUrl.trim();
  const signingSecret = config.appSecret.trim();
  if (
    accountSid === "" ||
    authToken === "" ||
    fromNumber === "" ||
    !/^https:\/\//.test(publicBaseUrl) ||
    signingSecret === ""
  ) {
    return null;
  }
  return new TwilioVoiceCaller({
    accountSid,
    authToken,
    fromNumber,
    redirectTo: config.demoRedirectPhone ?? null,
    publicBaseUrl,
    signingSecret,
  });
}

function istParts(now: Date): {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
} {
  const shifted = new Date(now.getTime() + IST_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
  };
}

export function isVoiceQuietHour(now: Date, startHour: number, endHour: number): boolean {
  if (startHour === endHour) return false;
  const hour = istParts(now).hour;
  if (startHour > endHour) return hour >= startHour || hour < endHour;
  return hour >= startHour && hour < endHour;
}
