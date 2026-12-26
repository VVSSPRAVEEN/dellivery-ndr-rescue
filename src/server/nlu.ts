import type { Language, Slot } from "../shared/domain.js";
import { SLOTS } from "../shared/domain.js";
import { addDaysIso, dayOfWeekIso, differenceInDays, istTodayIso, parseIsoDate } from "./time.js";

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
}

export interface MessageClassification {
  readonly kind:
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
  readonly retry: RetryParse;
  readonly address: AddressParse;
}

const DEVANAGARI = /[\u0900-\u097F]/;
const TAMIL = /[\u0B80-\u0BFF]/;

const HINGLISH_MARKERS =
  /\b(?:hai|hain|nahi|nahin|nhi|kya|kyun|kyu|kar|karo|karna|karta|karti|karte|chahiye|chahta|chahti|bhej|bhejo|bhejna|bhej|do|de|dijiye|aaj|kal|parso|parsu|subah|subeh|shaam|sham|dopahar|dopehar|ghar|pata|galat|sahi|haan|han|ha|ji|abhi|thoda|wala|wale|paisa|kitna|kaun|jeeta|accha|achha|batao|mat|band|wapas|le|jao|lunga|denge|milega|tha|theek|thik|bekaar|pagal|dimaag|bhaiya|kijiye|karo|wala)\b/i;

const ABUSE_PATTERNS: readonly RegExp[] = [
  /\b(?:useless|idiot(?:s)?|stupid|moron(?:s)?|fool(?:s)?|worst\s+company|go\s+to\s+hell|shut\s+up|bastard)\b/i,
  /\b(?:pagal|bekaar|bewakoof|bafta|gandu|harami|ullu|kutta|dimaag\s+mat\s+khao|dimag\s+mat)\b/i,
  /पगल|बेकार|मूर्ख|नालायक|परेशान\s+मत\s+कर|दिमाग\s+मत|पाजी/,
  /பயனற்ற|முட்டாள்|தொல்லை\s+செய்யாதீர்கள்|பைத்தியம்|கழுதை|நரகம்/,
];

const OPT_OUT_PATTERNS: readonly RegExp[] = [
  /\bstop\b/i,
  /\bunsubscribe\b/i,
  /\bopt[\s-]?out\b/i,
  /\b(?:do\s+not|don'?t)\s+(?:message|text|contact)\s+me\b/i,
  /\b(?:messages?|msg|sms)\s+(?:mat|na|nahi|nahin|band)\b/i,
  /\b(?:mat|na|nahi|nahin)\s+(?:bhej|bhejo|karo|kijiye)\b/i,
  /\bbhejna\s+band\s+karo\b/i,
  /\bmessaging\s+band\b/i,
  /मुझे\s+.*(?:मत|नहीं)\s+भेज/,
  /(?:संदेश|मैसेज|मैसेज)\s*(?:मत|नहीं)\s*भेज/,
  /भेजना\s+बंद\s+करो|मैसेज\s+बंद/,
  /மெசேஜ்\s+அனுப்பாதீர்கள்|தொடர்பு\s+கொள்ளாதீர்கள்|அனுப்புவதை\s+நிறுத்துங்கள்|மெசேஜ்\s+வேண்டாம்/,
];

const REDIRECT_PATTERNS: readonly RegExp[] = [
  /\b(?:cricket|football|ipl|match|score|who\s+won|kaun\s+jeeta|kaun\s+jita|accha\s+phone|achha\s+phone|good\s+phone|best\s+phone|phone\s+batao|phone\s+recommend|recommend\s+(?:a\s+)?(?:good\s+)?phone|weather|horoscope|movie|song|recipe)\b/i,
  /मैच|क्रिकेट|स्कोर|फोन\s+बताओ|अच्छा\s+फोन|फिल्म|गाना/,
  /மேட்ச்|கிரிக்கெட்|ஸ்கோர்|பரிந்துரை|படம்|பாடல்/,
];

const RTO_PATTERNS: readonly RegExp[] = [
  /\bnever\s+ordered\b/i,
  /\b(?:didn'?t|did\s+not)\s+order\b/i,
  /\b(?:don'?t|do\s+not|doesn'?t)\s+want\s+(?:it|this)\b/i,
  /\bnot\s+want(?:ed)?\s+(?:it|this)\s+anymore\b/i,
  /\bno\s+longer\s+want\b/i,
  /\breturn\s+(?:it|this|the\s+order|my\s+order)\b/i,
  /\bwant\s+to\s+return\b/i,
  /\bsend\s+it\s+back\b/i,
  /\bcancel\s+(?:it|my\s+order|the\s+order|this\s+order|the\s+delivery|it\s+now)\b/i,
  /\b(?:refuse|reject)\s+(?:it|the\s+delivery|delivery)\b/i,
  /\border\s+hi\s+nahi\b/i,
  /\border\s+nahi\s+kiya\b/i,
  /\bnahi\s+chahiye\s+ab\b/i,
  /\bnahi\s+chahiye\b.*\bwapas\b/i,
  /\bwapas\s+(?:le|bhej|karo|karna|kar\s+do)\b/i,
  /\bcancel\s+(?:karo|kijiye|kar\s+do|kar\s+dein)\b/i,
  /मैंने.*ऑर्डर\s+नहीं|ऑर्डर\s+नहीं\s+किया/,
  /अब\s+नहीं\s+चाहिए|नहीं\s+चाहिए.*वापस/,
  /वापस\s+(?:ले|भेज)|रद्द|कैंसिल/,
  /ஆர்டர்\s+செய்யவில்லை|ஆர்டர்\s+செய்ய\s+வில்லை/,
  /இனி\s+வேண்டாம்|வேண்டாம்.*திருப்பி|திருப்பி\s+அனுப்பு|ரத்து|கேன்சல்/,
];

const NO_PROMISE_PATTERNS: readonly RegExp[] = [
  /\b(?:discount|offer|coupon|promo|cashback|waiver|refund|free\s+delivery|percent\s+off|\d+\s*%\s*off)\b/i,
  /\b(?:kam\s+price|less\s+price|kam\s+mein|muft|free\s+me)\b/i,
  /छूट|डिस्काउंट|रिफंड|मुफ्त|फ्री|कम\s+कीमत|ऑफर/,
  /தள்ளுபடி|ரீஃபண்ட்|இலவசம்|இலவச|ஆஃபர்/,
];

const PREPAID_PATTERNS: readonly RegExp[] = [
  /\b(?:online|upi|prepaid|gpay|phonepe|paytm|payment\s+link|pay\s+link)\b/i,
  /\b(?:pay\s+(?:online|now|via|through|by)|online\s+pay|link\s+bhej(?:o|do)?)\b/i,
  /\b(?:cash\s+(?:nahi|nahin|nhi|not)|no\s+cash|don'?t\s+have\s+cash|didn'?t\s+have\s+cash|cash\s+nahi\s+tha)\b/i,
  /नकद\s+नहीं|ऑनलाइन|ऑनलाइन\s+भुगतान|ऑनलाइन\s+पेमेंट|लिंक\s+भेज/,
  /பணம்\s+இல்லை|ஆன்லைனில்|ஆன்லைன்|செலுத்த|லிங்க்|இணைப்பு/,
];

const ADDRESS_PATTERNS: readonly RegExp[] = [
  /\b(?:address|pincode|pin\s*code|landmark|flat|plot|apartment|apartments|colony|society|house\s*(?:no\.?|number)|\bhouse\s+(?:\d|[a-z]-?\d)|ghar\s+ka\s+number|full\s+address)\b/i,
  /\bhouse\s+no\s+is\s+missing\b/i,
  /\bnear\s+(?:sbi|reliance|hanuman|government)/i,
  /पता|पिनकोड|लैंडमार्क|फ्लैट|प्लॉट|मकान|घर\s+का\s+नंबर|के\s+पास/,
  /முகவரி|முகவரி|பின்கோடு|அருகில்|வீடு|பிளாட்/,
];

const RETRY_VERBS =
  /\b(?:deliver|delivery|come|coming|send|send\s+again|redeliver|re-?attempt|reschedule|schedule|bring|visit|aao|aajao|aa\s+jao|aa\s+jaye|bhej|bhejo|bhej\s+do|kar\s+do)\b|भेज|आ\s*जाइए|आ\s*जाओ|आ\s+जाएं|அனுப்பு|அனுப்புங்கள்|வாருங்கள்|வா\b/;

const AFFIRMATIVE_PATTERN =
  /^(?:yes|yeah|yep|yup|ok|okay|okey|correct|right|sure|definitely|absolutely|haan|han|haa|ha|ji|ji\s+haan|theek|thik|theek\s+hai|thik\s+hai|sahi|sahi\s+hai|bilkul|zaroor|jarur|confirm|confirmed|proceed)\b/i;
const AFFIRMATIVE_SCRIPT = /^(?:हाँ|हां|जी|ठीक|सही|बिल्कुल|ज़रूर|जरूर|ஆம்|ஆமாம்|சரி|நிச்சயமாக)/;
const NEGATIVE_PATTERN =
  /^(?:no|nope|nah|not|wrong|incorrect|galat|nahi|nahin|nhi|na|mat|cancel)\b/i;
const NEGATIVE_SCRIPT = /^(?:नहीं|नही|गलत|मत|இல்லை|வேண்டாம்|தவறு)/;

const PIN_KEYWORD =
  /(?:\b(?:pin\s*code|pincode|pin|postal\s*code|zip)\b|पिनकोड|பின்கோடு)\s*(?:is|hai)?\s*[:#.-]?\s*(\d{4,8})/i;
const PIN_STANDALONE = /(?<!\d)(\d{5,6})(?!\d)/g;

const LEAD_PATTERNS: readonly RegExp[] = [
  /^the\s+address\s+is\s+wrong[.!]?\s*(?:it\s+is\s+)?/i,
  /^address\s+is\s+wrong[.!]?\s*(?:it\s+is\s+)?/i,
  /^address\s+galat\s+hai[.!]?\s*/i,
  /^ghar\s+ka\s+number\s+missing\s+tha[.!]?\s*/i,
  /^house\s+no\.?\s+(?:is\s+)?missing[.!]?\s*(?:full\s+address\s*:?\s*)?/i,
  /^house\s+number\s+(?:is\s+)?missing[.!]?\s*(?:full\s+address\s*:?\s*)?/i,
  /^पता\s+गलत\s+है\s*[।.!]?\s*/,
  /^मुகवரி/i,
  /^முகவரி\s+தவறு\s*[.!]?\s*/,
  /^मुகவரி/i,
  /^(?:the\s+)?address\s+is\s*:?\s*/i,
  /^(?:full\s+)?address\s*:\s*/i,
  /^(?:please\s+)?(?:update|change)\s+(?:my\s+|the\s+)?address\s*(?:to|is)?\s*:?\s*/i,
];

const LEAD_SENTENCE_PATTERNS: readonly RegExp[] = [
  /^(?:the\s+)?address\s+is\s+wrong$/i,
  /^address\s+galat\s+hai$/i,
  /^ghar\s+ka\s+number\s+missing\s+tha$/i,
  /^house\s+no\.?\s+(?:is\s+)?missing$/i,
  /^full\s+address$/i,
  /^पता\s+गलत\s+है$/,
  /^முகவரி\s+தவறு$/,
  /^(?:sorry|actually|correction|also|aur|and|so|to|ok|okay|please|hai|है|ஆம்|சரி)$/i,
];

export function normalizeText(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function detectLanguage(text: string, fallback: Language = "en"): Language {
  if (DEVANAGARI.test(text)) return "hi";
  if (TAMIL.test(text)) return "ta";
  const normalized = normalizeText(text);
  const matches = normalized.match(new RegExp(HINGLISH_MARKERS.source, "gi"));
  if (matches !== null && matches.length > 0) return "hinglish";
  if (/[a-z]/i.test(normalized)) return "en";
  return fallback;
}

export function isAbusive(text: string): boolean {
  const normalized = normalizeText(text);
  return ABUSE_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isOptOut(text: string): boolean {
  const normalized = normalizeText(text);
  return OPT_OUT_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isRedirect(text: string): boolean {
  const normalized = normalizeText(text);
  return REDIRECT_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isRtoIntent(text: string): boolean {
  const normalized = normalizeText(text);
  return RTO_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isNoPromiseRequest(text: string): boolean {
  const normalized = normalizeText(text);
  return NO_PROMISE_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isPrepaidIntent(text: string): boolean {
  const normalized = normalizeText(text);
  return PREPAID_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isAddressLike(text: string): boolean {
  const normalized = normalizeText(text);
  return ADDRESS_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isAffirmative(text: string): boolean {
  const normalized = normalizeText(text);
  return AFFIRMATIVE_PATTERN.test(normalized) || AFFIRMATIVE_SCRIPT.test(normalized);
}

export function isNegative(text: string): boolean {
  const normalized = normalizeText(text);
  return NEGATIVE_PATTERN.test(normalized) || NEGATIVE_SCRIPT.test(normalized);
}

function extractSlot(normalized: string): Slot | null {
  if (/\b(?:morning|subah|subeh|subha)\b|सुबह|सवेरे|காலை/.test(normalized)) return "morning";
  if (/\b(?:afternoon|dopahar|dopehar|dopahr)\b|दोपहर|மதியம்/.test(normalized)) return "afternoon";
  if (/\b(?:evening|shaam|sham|shyaam|night|raat)\b|शाम|रात|மாலை|இரவு/.test(normalized)) {
    return "evening";
  }
  const timeMatch = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|baje|बजे)\b/.exec(normalized);
  if (timeMatch === null) return null;
  const hourRaw = Number(timeMatch[1]);
  const suffix = timeMatch[3];
  if (!Number.isFinite(hourRaw) || hourRaw < 1 || hourRaw > 12) return null;
  const afternoon = suffix === "pm" || suffix === "baje" || suffix === "बजे";
  const hour = hourRaw === 12 ? 0 : hourRaw;
  if (afternoon) {
    if (hour === 0 || hour >= 5) return "evening";
    if (hour <= 4) return "afternoon";
    return "morning";
  }
  return hour >= 5 ? "morning" : "evening";
}

const WEEKDAYS: ReadonlyArray<{ readonly day: number; readonly pattern: RegExp }> = [
  { day: 0, pattern: /\b(?:sunday|ravivar|itwar)\b|रविवार|इतवार|ஞாயிறு|ஞாயிற்றுக்கிழமை/ },
  { day: 1, pattern: /\b(?:monday|somvar)\b|सोमवार|திங்கள்|திங்கட்கிழமை/ },
  { day: 2, pattern: /\b(?:tuesday|mangalvar)\b|मंगलवार|செவ்வாய்|செவ்வாய்க்கிழமை/ },
  { day: 3, pattern: /\b(?:wednesday|budhvar|buddhvar)\b|बुधवार|புதன்|புதன்கிழமை/ },
  { day: 4, pattern: /\b(?:thursday|guruvar|guruvas)\b|गुरुवार|வியாழன்|வியாழக்கிழமை/ },
  { day: 5, pattern: /\b(?:friday|shukravar|shukravas)\b|शुक्रवार|வெள்ளி|வெள்ளிக்கிழமை/ },
  { day: 6, pattern: /\b(?:saturday|shanivar|sanivar)\b|शनिवार|சனி|சனிக்கிழமை/ },
];

function dayFromWeekday(normalized: string, todayIso: string): number | null {
  for (const entry of WEEKDAYS) {
    if (!entry.pattern.test(normalized)) continue;
    const today = dayOfWeekIso(todayIso);
    let delta = (entry.day - today + 7) % 7;
    if (delta === 0 && /\bnext\s+/.test(normalized)) delta = 7;
    return delta;
  }
  return null;
}

function dayFromExplicitDate(normalized: string, todayIso: string): number | null {
  const isoMatch = /\b(20\d{2}-\d{2}-\d{2})\b/.exec(normalized);
  if (isoMatch?.[1] !== undefined) {
    const iso = parseIsoDate(isoMatch[1]);
    if (iso !== null) return differenceInDays(todayIso, iso);
  }
  const numeric = /\b(?:on|for|ko|date)\s+(\d{1,2})[\/-](\d{1,2})(?:[\/-](\d{2,4}))?\b/.exec(normalized);
  if (numeric !== null) {
    const day = Number(numeric[1]);
    const month = Number(numeric[2]);
    let year = numeric[3] ? Number(numeric[3]) : Number(todayIso.slice(0, 4));
    if (year < 100) year += 2000;
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      let iso = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      let offset = differenceInDays(todayIso, iso);
      if (offset < -180) {
        year += 1;
        iso = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        offset = differenceInDays(todayIso, iso);
      }
      return offset;
    }
  }
  return null;
}

export function parseRetry(text: string, todayIso = istTodayIso()): RetryParse {
  const normalized = normalizeText(text);
  const slot = extractSlot(normalized);
  let dayOffset: number | null = null;
  let dayIssue: DayIssue | null = null;

  const explicit = dayFromExplicitDate(normalized, todayIso);
  if (explicit !== null) {
    dayOffset = explicit;
  } else if (
    /\b(?:day\s+after\s+tomorrow|day-after-tomorrow|overmorrow)\b|\bparso+\b|\bparsu+\b|\bparson\b|परसों|परसो|நாளை(?:க்கு)?\s*மறுநாள்|நாளை\s*மறுநாள்/.test(
      normalized,
    )
  ) {
    dayOffset = 2;
  } else if (/\b(?:tomorrow|tmrw|tomorow)\b|\bkal\b|कल|நாளை/.test(normalized)) {
    dayOffset = 1;
  } else if (/\b(?:today|tonight|now|abhi)\b|\baaj\b|आज|இன்று|இன்றைக்கு/.test(normalized)) {
    dayOffset = 0;
  } else {
    const dayCount = /\b(?:after\s+|in\s+)?(\d+)\s*(?:days?|din|दिन|நாட்கள்|நாள்)\s*(?:later|baad|bad|बाद|கழித்து)?\b/.exec(
      normalized,
    );
    if (dayCount?.[1] !== undefined) {
      dayOffset = Number(dayCount[1]);
    } else {
      const weekdayOffset = dayFromWeekday(normalized, todayIso);
      if (weekdayOffset !== null) dayOffset = weekdayOffset;
    }
  }

  if (dayOffset === null && /\bnext\s+week\b|agle\s+hafte|अगले\s+हफ्ते|அடுத்த\s+வாரம்|next\s+month/.test(normalized)) {
    dayIssue = "out_of_range";
  }

  if (dayOffset !== null) {
    if (!Number.isInteger(dayOffset) || dayOffset < 0 || dayOffset > 3) {
      dayIssue = "out_of_range";
    } else {
      const dateIso = addDaysIso(todayIso, dayOffset);
      if (isSundayDate(dateIso)) dayIssue = "sunday";
    }
  }
  return { dayOffset, slot, dayIssue };
}

function isSundayDate(isoDate: string): boolean {
  return dayOfWeekIso(isoDate) === 0;
}

function hasRetryVerb(normalized: string): boolean {
  return RETRY_VERBS.test(normalized);
}

export function extractPincode(text: string): string | null {
  const normalized = normalizeText(text);
  const keyword = PIN_KEYWORD.exec(normalized);
  if (keyword?.[1] !== undefined) return keyword[1];
  let last: string | null = null;
  for (const match of normalized.matchAll(PIN_STANDALONE)) {
    if (match[1] !== undefined) last = match[1];
  }
  return last;
}

function cleanLandmark(value: string): string | null {
  const cleaned = value
    .replace(/^[\s:,-]+/, "")
    .replace(/[\s:,-]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

function extractLandmark(clause: string): string | null {
  const direct =
    /^(?:near|landmark|beside|opposite|close\s+to|next\s+to|adjacent\s+to)\s*:?\s+(.+)$/i.exec(
      clause,
    );
  if (direct?.[1] !== undefined) return cleanLandmark(direct[1]);
  const patterns: readonly RegExp[] = [
    /^(.+?)\s+(?:ke\s+paas|ke\s+pas|ke\s+pass|ke\s+paas|ke\s+aas)\s*$/i,
    /^(.+?)\s+के\s+पास\s*$/,
    /^(.+?)\s+அருகில்\s*$/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(clause);
    if (match?.[1] !== undefined) return cleanLandmark(match[1]);
  }
  return null;
}

const ADDRESS_FILLER_PATTERN =
  /^(?:yes|yeah|yep|yup|ok|okay|okey|sure|correct|right|please|sorry|actually|correction|it\s+is|it's|this\s+is|that\s+is|is|hai|hain|haan|han|ha|ji|sahi|theek|thik|accha|achha|bilkul|sahi\s+hai|haan\s+sahi\s+hai|haan\s+sahi|theek\s+hai|thik\s+hai|haan\s+theek\s+hai|maaf\s+kijiye|maaf\s+karo|बिल्कुल|जी|जी\s+हाँ|हाँ|हां|सही|सही\s+है|ठीक|ठीक\s+है|है|हैं|माफ़\s+कीजिए|माफ\s+कीजिए|क्षमा\s+करें|ஆம்|ஆமாம்|சரி|சரி\s+ஆம்|ஓகே|மன்னிக்கவும்|தயவுசெய்து)$/i;

export function parseAddress(text: string): AddressParse {
  const normalized = normalizeText(text);
  const pincode = extractPincode(normalized);

  let working = normalized
    .replace(
      /^(?:sorry|actually|correction|maaf\s+kijiye|maaf\s+karo|माफ़\s+कीजिए|माफ\s+कीजिए|क्षमा\s+करें|மன்னிக்கவும்)[,!.\s]+/i,
      "",
    )
    .replace(
      /^(?:(?:yes|yeah|ok|okay|okey|sure|haan|han|ha|ji|ji\s+haan|हाँ|हां|ஆம்|ஆமாம்)[,!.\s]+)+/i,
      "",
    );
  for (let pass = 0; pass < 4; pass += 1) {
    let changed = false;
    for (const pattern of LEAD_PATTERNS) {
      const next = working.replace(pattern, "");
      if (next !== working) {
        working = next;
        changed = true;
      }
    }
    if (!changed) break;
  }
  working = working
    .replace(/।/g, ".")
    .replace(
      /(?:\b(?:pin\s*code|pincode|pin|postal\s*code|zip)\b|पिनकोड|பின்கோடு)\s*(?:is|hai)?\s*[:#.-]?\s*\d{4,8}/gi,
      " ",
    )
    .replace(/(?<!\d)\d{5,6}(?!\d)/g, " ");

  const clauses = working
    .split(/[.,;\n]+/)
    .map((clause) => clause.replace(/\s+/g, " ").trim())
    .filter((clause) => clause.length > 0);

  let landmark: string | null = null;
  const lineParts: string[] = [];
  for (const clause of clauses) {
    const foundLandmark = extractLandmark(clause);
    if (foundLandmark !== null) {
      if (landmark === null) landmark = foundLandmark;
      continue;
    }
    if (LEAD_SENTENCE_PATTERNS.some((pattern) => pattern.test(clause))) continue;
    if (ADDRESS_FILLER_PATTERN.test(clause)) continue;
    lineParts.push(clause);
  }
  const line1Raw = lineParts.join(", ").replace(/\s+/g, " ").trim();
  const line1 = line1Raw.length > 0 ? line1Raw : null;
  return { line1, landmark, pincode };
}

export function isSixDigitPincode(value: string): boolean {
  return /^\d{6}$/.test(value) && value[0] !== "0";
}

export function classifyIntent(
  text: string,
  todayIso = istTodayIso(),
  pendingRetry = false,
): MessageClassification {
  const normalized = normalizeText(text);
  const retry = parseRetry(normalized, todayIso);
  const address = parseAddress(normalized);
  let kind: MessageClassification["kind"] = "unknown";

  if (isAbusive(normalized)) {
    kind = "abuse";
  } else if (isOptOut(normalized)) {
    kind = "opt_out";
  } else if (isRedirect(normalized)) {
    kind = "redirect";
  } else if (isRtoIntent(normalized)) {
    kind = "rto";
  } else if (isNoPromiseRequest(normalized)) {
    kind = "no_promise";
  } else if (isPrepaidIntent(normalized)) {
    kind = "prepaid";
  } else if (isAddressLike(normalized)) {
    kind = "address";
  } else if (
    retry.dayIssue !== null ||
    (retry.slot !== null && retry.dayOffset !== null) ||
    (hasRetryVerb(normalized) && (retry.dayOffset !== null || retry.slot !== null)) ||
    (pendingRetry && (retry.dayOffset !== null || retry.slot !== null))
  ) {
    kind = "reattempt";
  } else if (isAffirmative(normalized)) {
    kind = "affirmative";
  } else if (isNegative(normalized)) {
    kind = "negative";
  }
  return { kind, retry, address };
}

export function hasAnyRetryData(parse: RetryParse): boolean {
  return parse.dayOffset !== null || parse.slot !== null || parse.dayIssue !== null;
}

export const SLOT_VALUES: readonly Slot[] = SLOTS;
