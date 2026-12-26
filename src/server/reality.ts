import type { AppConfig } from "./config.js";
import { parseIsoDate } from "./time.js";
import type { DisruptionHint, DisruptionKind, RealityKind } from "./understanding.js";
import { DISRUPTION_KINDS } from "./understanding.js";

export type RealityStatus = "clear" | "disrupted" | "unknown";
export type RealitySource = "calendar" | "exa" | "none";

export interface RealityVerdict {
  readonly status: RealityStatus;
  readonly source: RealitySource;
  readonly kind: RealityKind;
  readonly dateIso: string;
  readonly city: string | null;
  readonly label: string | null;
}

export interface RealityCheckInput {
  readonly dateIso: string;
  readonly city: string | null;
  readonly hints?: readonly DisruptionHint[];
}

export interface RealityChecker {
  check(input: RealityCheckInput): Promise<RealityVerdict>;
}

export interface ExaRealityCheckerConfig {
  readonly apiKey: string | null;
  readonly liveEnabled: boolean;
  readonly checkEnabled: boolean;
  readonly timeoutMs: number;
  readonly cacheTtlMs: number;
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
}

interface CalendarDay {
  readonly kind: DisruptionKind;
  readonly label: string;
}

const STATIC_CALENDAR: Readonly<Record<string, CalendarDay>> = {
  "2026-01-26": { kind: "holiday", label: "Republic Day" },
  "2026-03-04": { kind: "festival", label: "Holi" },
  "2026-03-21": { kind: "festival", label: "Id-ul-Fitr" },
  "2026-03-26": { kind: "festival", label: "Ram Navami" },
  "2026-03-31": { kind: "festival", label: "Mahavir Jayanti" },
  "2026-04-03": { kind: "holiday", label: "Good Friday" },
  "2026-05-01": { kind: "festival", label: "Buddha Purnima" },
  "2026-05-27": { kind: "festival", label: "Id-Ul-Zuha" },
  "2026-06-26": { kind: "festival", label: "Muharram" },
  "2026-08-15": { kind: "holiday", label: "Independence Day" },
  "2026-08-26": { kind: "festival", label: "Milad-un-Nabi" },
  "2026-09-04": { kind: "festival", label: "Janmashtami" },
  "2026-10-02": { kind: "holiday", label: "Gandhi Jayanti" },
  "2026-10-20": { kind: "festival", label: "Mahanavami/Dussehra" },
  "2026-11-08": { kind: "festival", label: "Diwali" },
  "2026-11-24": { kind: "festival", label: "Guru Nanak Jayanti" },
  "2026-12-25": { kind: "holiday", label: "Christmas" },
  "2027-01-26": { kind: "holiday", label: "Republic Day" },
  "2027-03-10": { kind: "festival", label: "Id-ul-Fitr" },
  "2027-03-23": { kind: "festival", label: "Holi" },
  "2027-03-26": { kind: "holiday", label: "Good Friday" },
  "2027-04-15": { kind: "festival", label: "Ram Navami" },
  "2027-04-19": { kind: "festival", label: "Mahavir Jayanti" },
  "2027-05-17": { kind: "festival", label: "Id-Ul-Zuha" },
  "2027-05-20": { kind: "festival", label: "Buddha Purnima" },
  "2027-06-16": { kind: "festival", label: "Muharram" },
  "2027-08-15": { kind: "holiday", label: "Independence Day and Milad-un-Nabi" },
  "2027-08-25": { kind: "festival", label: "Janmashtami" },
  "2027-10-02": { kind: "holiday", label: "Gandhi Jayanti" },
  "2027-10-09": { kind: "festival", label: "Dussehra" },
  "2027-10-29": { kind: "festival", label: "Diwali" },
  "2027-11-14": { kind: "festival", label: "Guru Nanak Birthday" },
  "2027-12-25": { kind: "holiday", label: "Christmas" },
};

const CITY_ALIASES: Readonly<Record<string, readonly string[]>> = {
  bengaluru: ["bengaluru", "bangalore", "bengalooru", "blr"],
  mumbai: ["mumbai", "bombay"],
  chennai: ["chennai", "madras"],
  kolkata: ["kolkata", "calcutta"],
  delhi: ["delhi", "new delhi", "ncr"],
  gurugram: ["gurugram", "gurgaon"],
  noida: ["noida", "greater noida"],
  hyderabad: ["hyderabad", "secunderabad"],
};

const KEYWORDS_BY_KIND: Readonly<Record<DisruptionKind, readonly string[]>> = {
  holiday: ["public holiday", "holiday", "holidays", "offices closed", "shops closed"],
  festival: [
    "festival",
    "festivals",
    "festivities",
    "celebration",
    "celebrations",
    "utsav",
    "jayanti",
    "puja",
    "pooja",
    "mela",
  ],
  strike: ["strike", "bandh", "hartal", "shutdown", "protest", "agitation", "curfew"],
  weather: [
    "cyclone",
    "heavy rain",
    "rainfall",
    "flood",
    "floods",
    "flooding",
    "storm",
    "thunderstorm",
    "weather alert",
    "weather warning",
    "landslide",
    "cloudburst",
    "rain alert",
    "red alert",
    "orange alert",
    "heatwave",
    "fog",
  ],
  other: [
    "disruption",
    "disruptions",
    "disrupted",
    "cancelled",
    "canceled",
    "suspended",
    "closure",
    "closed",
    "traffic block",
    "diversion",
  ],
};

const KIND_QUERY_TERMS: Readonly<Record<DisruptionKind, string>> = {
  holiday: "public holiday",
  festival: "festival celebration",
  strike: "strike bandh hartal",
  weather: "cyclone heavy rain flood weather alert",
  other: "disruption closure cancellation",
};

const MONTH_NAMES: Readonly<Record<string, string>> = {
  "01": "january|jan",
  "02": "february|feb",
  "03": "march|mar",
  "04": "april|apr",
  "05": "may",
  "06": "june|jun",
  "07": "july|jul",
  "08": "august|aug",
  "09": "september|sept|sep",
  "10": "october|oct",
  "11": "november|nov",
  "12": "december|dec",
};

const WORD_START = `(?<!\\p{L}|\\p{N})`;
const WORD_END = `(?!\\p{L}|\\p{N})`;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function cleanCity(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.normalize("NFKC").trim().replace(/\s+/g, " ");
  return cleaned === "" ? null : cleaned;
}

function cityAliasesFor(city: string): readonly string[] {
  const normalized = city.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  if (normalized === "") return [];
  const aliases = new Set<string>();
  for (const [canonical, values] of Object.entries(CITY_ALIASES)) {
    if (
      canonical.toLowerCase() === normalized ||
      values.some((value) => value.toLowerCase() === normalized)
    ) {
      aliases.add(valueKey(canonical));
      for (const value of values) aliases.add(valueKey(value));
    }
  }
  if (aliases.size === 0) aliases.add(valueKey(normalized));
  return [...aliases];
}

function valueKey(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
}

function normalizeForMatch(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

function containsPhrase(haystack: string, phrase: string): boolean {
  const key = valueKey(phrase);
  if (key === "") return false;
  const pattern = key
    .split(" ")
    .map((part) => escapeRegex(part))
    .join("\\s+");
  return new RegExp(`${WORD_START}${pattern}${WORD_END}`, "u").test(haystack);
}

function containsCity(text: string, city: string): boolean {
  const normalized = normalizeForMatch(text);
  return cityAliasesFor(city).some((alias) => {
    if (alias === "") return false;
    const pattern = alias
      .split(" ")
      .map((part) => escapeRegex(part))
      .join("\\s+");
    return new RegExp(`${WORD_START}${pattern}${WORD_END}`, "u").test(normalized);
  });
}

function dateMatches(text: string, dateIso: string): boolean {
  const parts = dateIso.split("-");
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (year === undefined || month === undefined || day === undefined) return false;
  const monthPattern = MONTH_NAMES[month];
  if (monthPattern === undefined) return false;
  const normalized = normalizeForMatch(text);
  const dayNumber = String(Number(day));
  const dayPattern = `${escapeRegex(dayNumber)}(?:st|nd|rd|th)?`;
  const yearGroup = `(?:,?\\s+(${escapeRegex(year)}|\\d{4}))?`;
  const patterns: readonly RegExp[] = [
    new RegExp(`(?<!\\d)${escapeRegex(dateIso)}(?!\\d)`),
    new RegExp(`(?<!\\d)${escapeRegex(day)}[/.\\-]${escapeRegex(month)}[/.\\-](\\d{4})(?!\\d)`),
    new RegExp(`${WORD_START}${dayPattern}\\s+(?:of\\s+)?(?:${monthPattern})${yearGroup}${WORD_END}`),
    new RegExp(`${WORD_START}(?:${monthPattern})\\s+${dayPattern}${yearGroup}${WORD_END}`),
  ];
  for (const [index, pattern] of patterns.entries()) {
    const match = pattern.exec(normalized);
    if (match === null) continue;
    if (index === 0) return true;
    const capturedYear = match[1];
    if (capturedYear !== undefined && capturedYear !== year) continue;
    return true;
  }
  return false;
}

function orderedKinds(hints: readonly DisruptionHint[] | undefined): readonly DisruptionKind[] {
  const ordered: DisruptionKind[] = [];
  if (hints !== undefined) {
    for (const hint of hints) {
      if (!ordered.includes(hint.kind)) ordered.push(hint.kind);
    }
  }
  for (const kind of DISRUPTION_KINDS) {
    if (!ordered.includes(kind)) ordered.push(kind);
  }
  return ordered;
}

function hintCity(hints: readonly DisruptionHint[] | undefined): string | null {
  if (hints === undefined) return null;
  for (const hint of hints) {
    const city = cleanCity(hint.city);
    if (city !== null) return city;
  }
  return null;
}

function queryFor(city: string, dateIso: string, hints: readonly DisruptionHint[] | undefined): string {
  const kinds = orderedKinds(hints);
  const hinted = hints?.map((hint) => hint.kind) ?? [];
  const preferred = [...new Set(hinted)];
  const terms = (preferred.length > 0 ? preferred : kinds).map((kind) => KIND_QUERY_TERMS[kind]);
  const formatted = new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${dateIso}T00:00:00Z`));
  return `${city} India ${dateIso} ${formatted} ${terms.join(" ")} delivery disruption news`;
}

function matchedKind(
  text: string,
  ordered: readonly DisruptionKind[],
): DisruptionKind | null {
  const normalized = normalizeForMatch(text);
  for (const kind of ordered) {
    if (KEYWORDS_BY_KIND[kind].some((keyword) => containsPhrase(normalized, keyword))) {
      return kind;
    }
  }
  return null;
}

function labelFromResult(title: string, highlight: string): string {
  const raw = title.trim() !== "" ? title : highlight;
  const cleaned = raw.normalize("NFKC").replace(/\s+/g, " ").trim();
  return cleaned.length > 160 ? `${cleaned.slice(0, 159)}…` : cleaned;
}

export class ExaRealityChecker implements RealityChecker {
  readonly #config: ExaRealityCheckerConfig;
  readonly #fetch: typeof fetch;
  readonly #now: () => Date;
  readonly #cache = new Map<string, { readonly verdict: RealityVerdict; readonly expiresAt: number }>();

  constructor(config: ExaRealityCheckerConfig) {
    this.#config = config;
    this.#fetch = config.fetchImpl ?? fetch;
    this.#now = config.now ?? (() => new Date());
  }

  async check(input: RealityCheckInput): Promise<RealityVerdict> {
    const dateIso = parseIsoDate(input.dateIso);
    const city = cleanCity(input.city) ?? hintCity(input.hints);
    if (dateIso === null) {
      return { status: "unknown", source: "none", kind: null, dateIso: input.dateIso, city, label: null };
    }
    if (!this.#config.checkEnabled) {
      return { status: "clear", source: "none", kind: null, dateIso, city, label: null };
    }
    const calendar = STATIC_CALENDAR[dateIso];
    if (calendar !== undefined) {
      return {
        status: "disrupted",
        source: "calendar",
        kind: calendar.kind,
        dateIso,
        city,
        label: calendar.label,
      };
    }
    if (!this.#config.liveEnabled) {
      return { status: "clear", source: "calendar", kind: null, dateIso, city, label: null };
    }
    const apiKey = (this.#config.apiKey ?? "").trim();
    if (apiKey === "" || city === null) {
      return { status: "unknown", source: "none", kind: null, dateIso, city, label: null };
    }

    const cacheKey = `${dateIso}|${normalizeForMatch(city)}`;
    const now = this.#now();
    const cached = this.#cache.get(cacheKey);
    if (cached !== undefined) {
      if (cached.expiresAt > now.getTime()) return cached.verdict;
      this.#cache.delete(cacheKey);
    }

    const result = await this.#search(apiKey, city, dateIso, input.hints, now);
    if (result === null) {
      return { status: "unknown", source: "none", kind: null, dateIso, city, label: null };
    }
    if (result.status !== "unknown") {
      this.#cache.set(cacheKey, {
        verdict: result,
        expiresAt: now.getTime() + this.#config.cacheTtlMs,
      });
    }
    return result;
  }

  async #search(
    apiKey: string,
    city: string,
    dateIso: string,
    hints: readonly DisruptionHint[] | undefined,
    now: Date,
  ): Promise<RealityVerdict | null> {
    const baseUrl = (this.#config.baseUrl ?? "https://api.exa.ai").replace(/\/+$/, "");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.#config.timeoutMs);
    if (typeof timer.unref === "function") timer.unref();

    let body: unknown;
    try {
      const response = await this.#fetch(`${baseUrl}/search`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "x-api-key": apiKey,
        },
        body: JSON.stringify({
          query: queryFor(city, dateIso, hints),
          type: "auto",
          numResults: 5,
          startPublishedDate: new Date(now.getTime() - 21 * 86_400_000).toISOString(),
          contents: { highlights: true },
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        await response.text().catch(() => "");
        return null;
      }
      body = (await response.json().catch(() => null)) as unknown;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }

    if (typeof body !== "object" || body === null) return null;
    const resultsRaw = (body as Record<string, unknown>).results;
    if (!Array.isArray(resultsRaw)) return null;

    const ordered = orderedKinds(hints);
    for (const raw of resultsRaw) {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
      const record = raw as Record<string, unknown>;
      const title = typeof record.title === "string" ? record.title : "";
      const text = typeof record.text === "string" ? record.text : "";
      const highlights = Array.isArray(record.highlights)
        ? record.highlights.filter((item): item is string => typeof item === "string").join(" ")
        : "";
      const combined = [title, highlights, text].filter((part) => part !== "").join(" ");
      if (combined === "") continue;
      if (!containsCity(combined, city)) continue;
      if (!dateMatches(combined, dateIso)) continue;
      const kind = matchedKind(combined, ordered);
      if (kind === null) continue;
      return {
        status: "disrupted",
        source: "exa",
        kind,
        dateIso,
        city,
        label: labelFromResult(title, highlights),
      };
    }
    return { status: "clear", source: "exa", kind: null, dateIso, city, label: null };
  }
}

export function buildRealityChecker(config: AppConfig): RealityChecker {
  return new ExaRealityChecker({
    apiKey: config.exaApiKey,
    liveEnabled: config.realityLiveEnabled,
    checkEnabled: config.realityCheckEnabled,
    timeoutMs: config.realityTimeoutMs,
    cacheTtlMs: config.realityCacheTtlMs,
  });
}
