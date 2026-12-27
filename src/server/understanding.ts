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

export interface AddressExtractionOptions {
  readonly customerName?: string | null;
  readonly pendingAddress?: boolean;
}

interface PincodeSpan {
  readonly pincode: string;
  readonly start: number;
  readonly end: number;
}

const ADDRESS_CONTENT_CUE =
  /(?:\b(?:address|flat|house|plot|building|apt|apartment|apartments|floor|sector|block|phase|lane|street|road|nagar|colony|enclave|extension|residency|tower|villa|mansion|chowk|market|bazaar|bazar|village|district|city|state|landmark|near|opposite|beside|behind|ghar)\b|\b(?:live|stay|reside|residing|located)\s+(?:at|in)\b|\b(?:deliver|send|ship|drop)(?:\s+(?:it|the\s+(?:parcel|package|order)|my\s+(?:parcel|package|order)))?\s+(?:to|at)\b|\bcome\s+to\b|\breach\b|\barrive\s+at\b|\b(?:rehta|rehti|rehte|rahta|rahti|rahte)\s+(?:hoon|hu|hun|ho|hai|hain)\b|(?:पता|फ्लैट|मकान|प्लॉट|गली|सड़क|कॉलोनी|नगर|लैंडमार्क|के\s+पास|के\s+सामने|घर)|(?:रहता|रहती|रहते)\s+(?:हूँ|हूं|हू|है|हैं)|(?:முகவரி|வீடு|தெரு|சாலை|நகர்|காலனி|அடையாளம்|அருகில்|அருகே|எதிரில்|வசிக்கிறேன்|வசிக்கிறோம்))/iu;

const PROPER_PLACE_PATTERN = /\p{Lu}[\p{L}\p{M}]+(?:\s+\p{Lu}[\p{L}\p{M}]+)+/u;

const ADDRESS_DETAIL_WORD =
  /(?:\b(?:flat|house|plot|building|apartment|apartments|floor|sector|block|phase|lane|street|road|nagar|colony|enclave|extension|residency|tower|villa|mansion|chowk|market|bazaar|bazar)\b|(?:फ्लैट|मकान|प्लॉट|गली|सड़क|कॉलोनी|नगर)|(?:வீடு|தெரு|சாலை|நகர்|காலனி))/iu;

const PINCODE_LABEL_PATTERN =
  /(?:\b(?:pin\s*code|pincode|pin|postal\s*code|zip(?:\s*code)?)\b|(?:पिन\s*कोड|पिनकोड|पिन|பின்கோடு))\s*(?:is|hai|है|:|-)?\s*([1-9][0-9]{2}[ -][0-9]{3}|[0-9]{4,7})/giu;

const LANDMARK_SUFFIX_PATTERN =
  /\s+(?:ke\s+(?:paas|nazdeek|samne|saamne|bagal|peeche|piche)|के\s+(?:पास|नज़दीक|नजदीक|सामने|बगल|पीछे)|அருகில்|அருகே|எதிரில்|எதிரே)\s*$/iu;

const LANDMARK_PREFIX_PATTERN =
  /^(?:(?:near|landmark|opposite|opp\.?|beside|behind|next\s+to|close\s+to|adjacent\s+to|across\s+from)\b|लैंडमार्क|के\s+पास|அடையாளம்)\s*[:\-]?\s*/iu;

const LANDMARK_INLINE_PATTERN =
  /^(.+?)\s+(?:near|opposite|opp\.?|beside|behind|next\s+to|close\s+to|adjacent\s+to|across\s+from)\s+(.+)$/iu;

const ADDRESS_INTRO_PATTERNS: readonly RegExp[] = [
  /^(?:i\s+(?:live|stay)|i['’]m\s+(?:living|staying)|i\s+am\s+(?:living|staying))\s+(?:at|in)\s+/iu,
  /^(?:please\s+)?(?:come\s+to|reach|arrive\s+at|drop\s+(?:it\s+)?at)\s+/iu,
  /^(?:the\s+|my\s+)?address\s+(?:is\s+)?(?:wrong|incorrect|not\s+correct|galat(?:\s+hai)?|sahi\s+nahi\s+hai)\b[\s.!।,:-]*/iu,
  /^(?:address|पता)\s*(?:galat|wrong|incorrect|गलत|सही\s+नहीं)\s*(?:hai|है|is)?[\s.!।,:-]*/iu,
  /^(?:house\s*(?:no\.?|number)\s*(?:is\s*)?(?:missing|wrong|galat)|ghar\s*(?:ka\s*)?number\s*(?:missing|wrong|galat))\s*(?:tha|hai|is)?[\s.!।,:-]*/iu,
  /^(?:(?:my|the|new|correct(?:ed)?|full|delivery)\s+)*address\s*(?:is)?\s*[:.\-]\s*/iu,
  /^(?:(?:my|the|new|correct(?:ed)?|full|delivery)\s+)*address\s+is\s+/iu,
  /^(?:(?:please\s+)?(?:can\s+you\s+|could\s+you\s+|i\s+want\s+to\s+|i\s+need\s+to\s+)?(?:change|update|correct)\s+(?:my\s+|the\s+)?(?:delivery\s+)?address(?:\s+to|\s+as|\s+is)?)\s*[:,.\-]?\s*/iu,
  /^(?:please\s+)?(?:deliver|send|ship)\s+(?:(?:it|the\s+(?:parcel|package|order)|my\s+(?:parcel|package|order))\s+)?(?:to\s+)?/iu,
  /^(?:it\s+is|it's|this\s+is|यह|இது)\s+/iu,
  /^(?:पता\s+गलत\s+है|पता\s+सही\s+नहीं\s+है|घर\s+का\s+नंबर\s+(?:नहीं\s+था|गलत\s+है)|(?:पूरा|नया|सही)\s+पता(?:\s+है)?|(?:मेरा\s+)?पता\s+है)\s*[:।.!\-]*\s*/u,
  /^(?:முகவரி\s+தவறு(?:ாக\s+உள்ளது)?|முகவரி\s+சரியில்லை|(?:முழு|புதிய|சரியான)\s+முகவரி(?:\s+உள்ளது)?)\s*[:.!\-]*\s*/u,
];

const CITY_NAMES: ReadonlySet<string> = new Set(
  [
    "Agra", "Ahmedabad", "Aizawl", "Ajmer", "Aligarh", "Allahabad", "Amaravati", "Amritsar",
    "Aurangabad", "Bengaluru", "Bangalore", "Bareilly", "Bhavnagar", "Bhopal", "Bhubaneswar",
    "Bikaner", "Calicut", "Chandigarh", "Chennai", "Coimbatore", "Cochin", "Cuttack", "Dehradun",
    "Delhi", "Dhanbad", "Erode", "Faridabad", "Gandhinagar", "Ghaziabad", "Gorakhpur", "Guntur",
    "Gurgaon", "Gurugram", "Guwahati", "Gwalior", "Hyderabad", "Indore", "Jabalpur", "Jaipur",
    "Jalandhar", "Jammu", "Jamnagar", "Jamshedpur", "Jodhpur", "Kanpur", "Kochi", "Kolkata",
    "Kota", "Kozhikode", "Lucknow", "Ludhiana", "Madurai", "Mangalore", "Mangaluru", "Meerut",
    "Moradabad", "Mumbai", "Mysore", "Mysuru", "Nagpur", "Nashik", "Navi Mumbai", "Nellore",
    "New Delhi", "Noida", "Patna", "Prayagraj", "Pune", "Raipur", "Rajkot", "Ranchi", "Salem",
    "Shimla", "Srinagar", "Surat", "Thane", "Thiruvananthapuram", "Thrissur",
    "Tiruchirappalli", "Tirunelveli", "Tiruppur", "Trichy", "Trivandrum", "Udaipur", "Ujjain",
    "Vadodara", "Varanasi", "Vellore", "Vijayawada", "Visakhapatnam", "Warangal", "Vizag",
  ].map((name) => name.toLowerCase()),
);

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeAddressText(value: string): string {
  return value.normalize("NFKC").replace(/\s+/g, " ").trim();
}

function cleanSegment(value: string): string {
  return value
    .replace(/^[\s,.;:!|\-–—]+/u, "")
    .replace(/[\s,.;:|]+$/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isKnownCity(value: string): boolean {
  const candidate = cleanSegment(value).replace(/[.?!]+$/u, "").trim();
  return candidate !== "" && CITY_NAMES.has(candidate.toLowerCase());
}

function hasTrailingCitySegment(text: string): boolean {
  const segments = text.split(/[,;]+/u).map(cleanSegment).filter((segment) => segment !== "");
  if (segments.length < 2) return false;
  return isKnownCity(segments[segments.length - 1] ?? "");
}

function stripLeadingGreeting(text: string, customerName: string | null | undefined): string {
  let result = text;
  if (typeof customerName === "string" && customerName.trim() !== "") {
    const fullName = customerName.trim();
    const firstName = fullName.split(/\s+/)[0] ?? fullName;
    const names = Array.from(new Set([fullName, firstName])).filter((name) => name.length >= 2);
    for (const name of names) {
      const escaped = escapeRegexLiteral(name);
      const delimiter = new RegExp(`^${escaped}\\s*[,;:!\\-–—]\\s*`, "iu");
      const request = new RegExp(
        `^${escaped}\\s+(?=(?:please\\b|deliver\\b|send\\b|ship\\b|address\\b|change\\b|update\\b|my\\b))`,
        "iu",
      );
      result = result.replace(delimiter, "").replace(request, "");
    }
  }
  result = result.replace(/^(?:hi|hello|hey|namaste|नमस्ते|vanakkam|வணக்கம்)\b[\s,!.:;\-–—]*/iu, "");
  return result.trim();
}

function hasAddressContentCue(text: string): boolean {
  return ADDRESS_CONTENT_CUE.test(text);
}

function hasAddressDetailSignal(text: string): boolean {
  return ADDRESS_DETAIL_WORD.test(text) || /\d/u.test(text) || LANDMARK_SUFFIX_PATTERN.test(text) || LANDMARK_INLINE_PATTERN.test(text);
}

function stripAddressIntro(text: string): string {
  let result = text;
  for (let pass = 0; pass < 5; pass += 1) {
    let changed = false;
    for (const pattern of ADDRESS_INTRO_PATTERNS) {
      const next = result.replace(pattern, "").replace(/^[\s,.;:!|\-–—]+/u, "").trim();
      if (next !== result) {
        result = next;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return result.trim();
}

function lastSpan(spans: readonly PincodeSpan[]): PincodeSpan | null {
  let found: PincodeSpan | null = null;
  for (const span of spans) {
    if (found === null || span.start > found.start) found = span;
  }
  return found;
}

function findPincodeSpan(text: string, pendingAddress: boolean, hasCue: boolean): PincodeSpan | null {
  const labeled: PincodeSpan[] = [];
  for (const match of text.matchAll(PINCODE_LABEL_PATTERN)) {
    const raw = match[1];
    if (typeof raw !== "string" || match.index === undefined) continue;
    const digits = raw.replace(/[ -]/g, "");
    if (digits.length < 3 || digits.length > 7) continue;
    labeled.push({ pincode: digits, start: match.index, end: match.index + match[0].length });
  }
  const labeledSpan = lastSpan(labeled);
  if (labeledSpan !== null) return labeledSpan;

  const spaces: PincodeSpan[] = [];
  for (const match of text.matchAll(/(?<!\d)([1-9][0-9]{2})[ -]([0-9]{3})(?!\d)/g)) {
    if (match.index === undefined) continue;
    const first = match[1];
    const second = match[2];
    if (first === undefined || second === undefined) continue;
    spaces.push({ pincode: `${first}${second}`, start: match.index, end: match.index + match[0].length });
  }
  const spacedSpan = lastSpan(spaces);
  if (spacedSpan !== null) return spacedSpan;

  const six: PincodeSpan[] = [];
  for (const match of text.matchAll(/(?<!\d)([1-9]\d{5})(?!\d)/g)) {
    if (match.index === undefined) continue;
    const digits = match[1];
    if (digits === undefined) continue;
    six.push({ pincode: digits, start: match.index, end: match.index + match[0].length });
  }
  const sixSpan = lastSpan(six);
  if (sixSpan !== null) return sixSpan;

  if (pendingAddress) {
    const pending: PincodeSpan[] = [];
    for (const match of text.matchAll(/(?<!\d)(\d{4,7})(?!\d)/g)) {
      if (match.index === undefined) continue;
      const digits = match[1];
      if (digits === undefined) continue;
      if (digits.length === 4) {
        const numeric = Number(digits);
        if (numeric >= 1900 && numeric <= 2099) continue;
      }
      pending.push({ pincode: digits, start: match.index, end: match.index + match[0].length });
    }
    return lastSpan(pending);
  }

  if (!hasCue) return null;
  const trailing = /(?<!\d)(\d{4,7})[ \t]*[.!]?[ \t]*$/u.exec(text);
  if (trailing === null || trailing.index === undefined) return null;
  const digits = trailing[1];
  if (digits === undefined) return null;
  if (digits.length === 4) {
    const numeric = Number(digits);
    if (numeric >= 1900 && numeric <= 2099) return null;
  }
  return { pincode: digits, start: trailing.index, end: trailing.index + digits.length };
}

function looksLikeQuestion(segment: string): boolean {
  return (
    /\?$/u.test(segment) ||
    /^(?:can|could|would|will|should|is|are|do|does|did|what|when|where|why|how)\b/iu.test(segment) ||
    /^(?:kya|क्या)\b/iu.test(segment) ||
    /^என்ன\b/u.test(segment)
  );
}

function cleanLandmark(value: string): string | null {
  const cleaned = cleanSegment(value).slice(0, 200);
  return cleaned === "" ? null : cleaned;
}

function splitAddressSegments(addressText: string): {
  readonly lineParts: readonly string[];
  readonly landmark: string | null;
} {
  const lineParts: string[] = [];
  let landmark: string | null = null;
  let expectLandmark = false;

  for (const rawSegment of addressText.split(/[,;|\n]+|\.(?=\s|$)/u)) {
    const segment = cleanSegment(rawSegment);
    if (segment === "") continue;
    if (/^(?:pincode|pin\b|postal\s*code|zip(?:\s*code)?|पिन|பின்கோடு)/iu.test(segment)) continue;
    if (expectLandmark) {
      if (landmark === null) landmark = cleanLandmark(segment);
      expectLandmark = false;
      continue;
    }
    if (looksLikeQuestion(segment)) continue;

    const suffix = LANDMARK_SUFFIX_PATTERN.exec(segment);
    if (suffix !== null) {
      const value = cleanSegment(segment.slice(0, suffix.index));
      if (value === "") expectLandmark = true;
      else if (landmark === null) landmark = cleanLandmark(value);
      continue;
    }

    const prefix = LANDMARK_PREFIX_PATTERN.exec(segment);
    if (prefix !== null) {
      const rest = cleanSegment(segment.slice(prefix[0].length));
      if (rest === "") expectLandmark = true;
      else if (landmark === null) landmark = cleanLandmark(rest);
      continue;
    }

    const inline = LANDMARK_INLINE_PATTERN.exec(segment);
    if (inline !== null) {
      const before = cleanSegment(inline[1] ?? "");
      const after = cleanSegment(inline[2] ?? "");
      if (before !== "") lineParts.push(before);
      if (landmark === null && after !== "") landmark = cleanLandmark(after);
      continue;
    }

    lineParts.push(segment);
  }

  return { lineParts, landmark };
}

/**
 * Extracts address fields locally so they never need to be sent to an LLM.
 * Address data is only returned when the message contains actual address detail
 * (pincode, landmark, house/street digits, or address vocabulary), not when it
 * merely says "change my address".
 */
export function extractAddressDetails(
  rawText: string,
  options: AddressExtractionOptions = {},
): AddressParse {
  const normalized = normalizeAddressText(rawText);
  if (normalized === "") return EMPTY_ADDRESS;
  const working = stripLeadingGreeting(normalized, options.customerName);
  const cue = hasAddressContentCue(working) || hasTrailingCitySegment(working);
  const pincodeSpan = findPincodeSpan(working, options.pendingAddress === true, cue);
  const pincode = pincodeSpan?.pincode ?? null;

  let addressText = working;
  if (pincodeSpan !== null) {
    const before = working.slice(0, pincodeSpan.start).trim();
    const after = working.slice(pincodeSpan.end).trim();
    const beforeHasAddress =
      hasAddressContentCue(before) || hasTrailingCitySegment(before) || isKnownCity(before);
    const afterHasAddress =
      hasAddressContentCue(after) || hasTrailingCitySegment(after) || isKnownCity(after);
    if (beforeHasAddress) addressText = before;
    else if (afterHasAddress) addressText = after;
    else addressText = "";
  }

  if (!cue && pincode === null) return EMPTY_ADDRESS;
  if (addressText.trim() === "") {
    return pincode === null ? EMPTY_ADDRESS : { ...EMPTY_ADDRESS, pincode };
  }

  const stripped = stripAddressIntro(addressText);
  if (stripped === "") {
    return pincode === null ? EMPTY_ADDRESS : { ...EMPTY_ADDRESS, pincode };
  }

  const parsedSegments = splitAddressSegments(stripped);
  let lineParts = parsedSegments.lineParts.map(cleanSegment).filter((part) => part !== "");
  let city: string | null = null;
  if (lineParts.length >= 1) {
    const last = lineParts[lineParts.length - 1];
    if (last !== undefined) {
      const candidate = last.replace(/[.?!]+$/u, "").trim();
      if (CITY_NAMES.has(candidate.toLowerCase())) {
        city = candidate;
        lineParts = lineParts.slice(0, -1);
      }
    }
  }
  const landmark = parsedSegments.landmark;
  const hasDetails =
    landmark !== null ||
    city !== null ||
    pincode !== null ||
    hasAddressDetailSignal(stripped) ||
    (cue && PROPER_PLACE_PATTERN.test(stripped));
  if (!hasDetails) {
    return pincode === null ? EMPTY_ADDRESS : { ...EMPTY_ADDRESS, pincode };
  }

  const line1 = lineParts.length > 0 ? lineParts.join(", ").slice(0, 500) : null;
  return {
    line1,
    landmark: landmark === null ? null : landmark.slice(0, 200),
    pincode,
    city: city === null ? null : city.slice(0, 120),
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
