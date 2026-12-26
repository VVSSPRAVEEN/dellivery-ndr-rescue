import type { Language } from "../shared/domain.js";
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
  readonly apiBaseUrl?: string;
  readonly timeoutMs?: number;
}

const DEFAULT_TWILIO_BASE_URL = "https://api.twilio.com";
const DEFAULT_TWILIO_TIMEOUT_MS = 8000;
const IST_OFFSET_MS = 330 * 60 * 1000;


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

export class TwilioVoiceCaller implements VoiceCaller {
  readonly #config: Required<TwilioVoiceCallerConfig>;

  constructor(config: TwilioVoiceCallerConfig) {
    this.#config = {
      accountSid: config.accountSid,
      authToken: config.authToken,
      fromNumber: config.fromNumber,
      apiBaseUrl: (config.apiBaseUrl ?? DEFAULT_TWILIO_BASE_URL).replace(/\/+$/, ""),
      timeoutMs: config.timeoutMs ?? DEFAULT_TWILIO_TIMEOUT_MS,
    };
  }

  async call(input: VoiceCallInput): Promise<VoiceCallResult> {
    const url = `${this.#config.apiBaseUrl}/2010-04-01/Accounts/${encodeURIComponent(this.#config.accountSid)}/Calls.json`;
    const body = new URLSearchParams({
      To: input.to,
      From: this.#config.fromNumber,
      Twiml: buildVoiceTwiml(input.language, input.text),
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
  >,
): VoiceCaller | null {
  if (!config.voiceCallsEnabled) return null;
  const accountSid = config.twilioAccountSid.trim();
  const authToken = config.twilioAuthToken.trim();
  const fromNumber = config.twilioFromNumber.trim();
  if (accountSid === "" || authToken === "" || fromNumber === "") return null;
  return new TwilioVoiceCaller({ accountSid, authToken, fromNumber });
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
