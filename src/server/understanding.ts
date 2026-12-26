import type { Language, Slot } from "../shared/domain.js";
import { dayOfWeekIso, differenceInDays, parseIsoDate } from "./time.js";

export type DayIssue = "sunday" | "out_of_range";

export interface RetryParse {
  readonly dayOffset: number | null;
  readonly slot: Slot | null;
  readonly dayIssue: DayIssue | null;
}

export interface AddressParse {
  readonly line1: string | null;
  readonly landmark: string | null;
  readonly pincode: string | null;
  readonly city: string | null;
}

export type MessageKind =
  | "abuse"
  | "opt_out"
  | "redirect"
  | "rto"
  | "no_promise"
  | "prepaid"
  | "address"
  | "reattempt"
  | "affirmative"
  | "negative"
  | "unknown";

export interface MessageClassification {
  readonly kind: MessageKind;
  readonly retry: RetryParse;
  readonly address: AddressParse;
}

export const SEMANTIC_INTENTS = [
  "reattempt",
  "address",
  "prepaid",
  "rto",
  "opt_out",
  "abuse",
  "redirect",
  "no_promise",
  "affirmative",
  "negative",
  "unknown",
] as const;

export type SemanticIntent = (typeof SEMANTIC_INTENTS)[number];
export type ClassifiedIntent = Exclude<SemanticIntent, "unknown">;

export const DISRUPTION_KINDS = ["holiday", "festival", "strike", "weather", "other"] as const;
export type DisruptionKind = (typeof DISRUPTION_KINDS)[number];
export type RealityKind = DisruptionKind | null;

export interface DisruptionHint {
  readonly kind: DisruptionKind;
  readonly dateIso: string | null;
  readonly city: string | null;
}

export const EMPTY_RETRY: RetryParse = { dayOffset: null, slot: null, dayIssue: null };
export const EMPTY_ADDRESS: AddressParse = {
  line1: null,
  landmark: null,
  pincode: null,
  city: null,
};

export function unknownClassification(): MessageClassification {
  return { kind: "unknown", retry: EMPTY_RETRY, address: EMPTY_ADDRESS };
}

export function isSixDigitPincode(value: string): boolean {
  return /^\d{6}$/.test(value) && value[0] !== "0";
}

export function deriveRetryParse(input: {
  readonly intent: SemanticIntent;
  readonly dateIso: string | null;
  readonly rangeOutOfRange: boolean;
  readonly slot: Slot | null;
  readonly todayIso: string;
}): RetryParse {
  if (input.intent !== "reattempt") return EMPTY_RETRY;
  if (input.dateIso === null) {
    return {
      dayOffset: null,
      slot: input.slot,
      dayIssue: input.rangeOutOfRange ? "out_of_range" : null,
    };
  }
  const validIso = parseIsoDate(input.dateIso);
  if (validIso === null) {
    return { dayOffset: null, slot: input.slot, dayIssue: "out_of_range" };
  }
  const dayOffset = differenceInDays(input.todayIso, validIso);
  if (!Number.isInteger(dayOffset) || dayOffset < 0 || dayOffset > 3) {
    return { dayOffset, slot: input.slot, dayIssue: "out_of_range" };
  }
  if (dayOfWeekIso(validIso) === 0) {
    return { dayOffset, slot: input.slot, dayIssue: "sunday" };
  }
  return { dayOffset, slot: input.slot, dayIssue: null };
}

export function classificationFromIntent(
  intent: SemanticIntent,
  options: {
    readonly retry?: RetryParse;
    readonly address?: AddressParse;
  } = {},
): MessageClassification {
  return {
    kind: intent,
    retry: intent === "reattempt" ? (options.retry ?? EMPTY_RETRY) : EMPTY_RETRY,
    address: intent === "address" ? (options.address ?? EMPTY_ADDRESS) : EMPTY_ADDRESS,
  };
}

export function resolveLanguage(
  current: Language,
  detected: Language | null,
  allowedLanguages: readonly Language[],
): Language {
  if (detected !== null && allowedLanguages.includes(detected)) return detected;
  if (allowedLanguages.includes(current)) return current;
  return allowedLanguages[0] ?? "en";
}
