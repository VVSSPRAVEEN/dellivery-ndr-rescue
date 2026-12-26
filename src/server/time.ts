import type { Slot } from "../shared/domain.js";
import { SLOTS } from "../shared/domain.js";

export function istTodayIso(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value ?? "1970";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  const day = parts.find((part) => part.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

export function addDaysIso(isoDate: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (match === null) throw new Error(`Invalid ISO date: ${isoDate}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

export function dayOfWeekIso(isoDate: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (match === null) throw new Error(`Invalid ISO date: ${isoDate}`);
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay();
}

export function differenceInDays(fromIso: string, toIso: string): number {
  const from = Date.parse(`${fromIso}T00:00:00Z`);
  const to = Date.parse(`${toIso}T00:00:00Z`);
  return Math.round((to - from) / 86_400_000);
}

export function isSunday(isoDate: string): boolean {
  return dayOfWeekIso(isoDate) === 0;
}

export function formatDateLabel(isoDate: string, locale: string): string {
  const locales: Record<string, string> = {
    en: "en-IN",
    hinglish: "en-IN",
    hi: "hi-IN",
    ta: "ta-IN",
  };
  const localeTag = locales[locale] ?? "en-IN";
  const date = new Date(`${isoDate}T12:00:00Z`);
  return new Intl.DateTimeFormat(localeTag, {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(date);
}

export function slotWord(slot: Slot, language: string): string {
  const words: Record<string, Record<Slot, string>> = {
    en: { morning: "morning", afternoon: "afternoon", evening: "evening" },
    hinglish: { morning: "subah", afternoon: "dopahar", evening: "shaam" },
    hi: { morning: "सुबह", afternoon: "दोपहर", evening: "शाम" },
    ta: { morning: "காலை", afternoon: "மதியம்", evening: "மாலை" },
  };
  return (words[language] ?? words["en"])?.[slot] ?? slot;
}

export function dayWord(dayOffset: number, language: string): string {
  const words: Record<string, Record<number, string>> = {
    en: { 0: "today", 1: "tomorrow", 2: "day after tomorrow", 3: "in 3 days" },
    hinglish: { 0: "aaj", 1: "kal", 2: "parso", 3: "3 din mein" },
    hi: { 0: "आज", 1: "कल", 2: "परसों", 3: "3 दिन में" },
    ta: { 0: "இன்று", 1: "நாளை", 2: "நாளை மறுநாள்", 3: "3 நாட்களில்" },
  };
  return (words[language] ?? words["en"])?.[dayOffset] ?? String(dayOffset);
}

export function parseIsoDate(value: string): string | null {
  const normalized = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return null;
  const [yearRaw, monthRaw, dayRaw] = normalized.split("-");
  if (yearRaw === undefined || monthRaw === undefined || dayRaw === undefined) return null;
  const year = Number(yearRaw);
  const month = Number(monthRaw);
  const day = Number(dayRaw);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return normalized;
}

export function isAllowedSlot(value: string): value is Slot {
  return (SLOTS as readonly string[]).includes(value);
}
