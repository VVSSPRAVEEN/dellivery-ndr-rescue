export type BadgeTone = "neutral" | "success" | "warning" | "danger" | "info" | "accent";

export interface StatusMeta {
  readonly label: string;
  readonly tone: BadgeTone;
}

const STATUS_META: Readonly<Record<string, StatusMeta>> = {
  open: { label: "Open", tone: "info" },
  payment_pending: { label: "Payment pending", tone: "warning" },
  needs_ops: { label: "Needs ops", tone: "warning" },
  rescued: { label: "Rescued", tone: "success" },
  rto: { label: "RTO", tone: "danger" },
  opted_out: { label: "Opted out", tone: "neutral" },
  closed: { label: "Closed", tone: "neutral" },
};

export function statusMeta(status: string): StatusMeta {
  return STATUS_META[status] ?? { label: titleCase(status.replaceAll("_", " ")), tone: "neutral" };
}

export const STATUS_OPTIONS = [
  "open",
  "payment_pending",
  "needs_ops",
  "rescued",
  "rto",
  "opted_out",
  "closed",
] as const;

export const LANGUAGE_LABELS: Readonly<Record<string, string>> = {
  en: "English",
  hi: "Hindi",
  hinglish: "Hinglish",
  ta: "Tamil",
};

export const LANGUAGE_SHORT: Readonly<Record<string, string>> = {
  en: "EN",
  hi: "HI",
  hinglish: "HI-EN",
  ta: "TA",
};

export const ACTION_LABELS: Readonly<Record<string, string>> = {
  reattempt: "Reattempt",
  address_update: "Address update",
  prepaid: "Prepaid conversion",
  rto: "RTO confirmation",
  opt_out: "Opt-out",
  close_politely: "Polite close",
  no_reply: "No reply",
  redirect: "Redirect",
  no_promise: "No promise",
  none: "—",
};

export const INTENT_STATE_LABELS: Readonly<Record<string, string>> = {
  pending: "Pending",
  payment_pending: "Payment pending",
  confirmed: "Confirmed",
  failed: "Failed",
  unknown: "Unknown",
  conflict: "Conflict",
};

export function actionLabel(action: string | null | undefined): string {
  if (action === null || action === undefined || action === "") return "—";
  return ACTION_LABELS[action] ?? titleCase(action.replaceAll("_", " "));
}

export function languageLabel(language: string): string {
  return LANGUAGE_LABELS[language] ?? language.toUpperCase();
}

export function humanize(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  return titleCase(value.replaceAll("_", " "));
}

function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function formatDateTime(iso: string | null | undefined): string {
  if (iso === null || iso === undefined || iso === "") return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}

export function formatTime(iso: string | null | undefined): string {
  if (iso === null || iso === undefined || iso === "") return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}

export function formatRelative(iso: string | null | undefined, nowMs: number = Date.now()): string {
  if (iso === null || iso === undefined || iso === "") return "—";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "—";
  const deltaSec = Math.round((nowMs - ms) / 1000);
  if (Math.abs(deltaSec) < 45) return "just now";
  const abs = Math.abs(deltaSec);
  const suffix = deltaSec >= 0 ? "ago" : "from now";
  if (abs < 3600) return `${Math.round(abs / 60)}m ${suffix}`;
  if (abs < 86400) return `${Math.round(abs / 3600)}h ${suffix}`;
  const days = Math.round(abs / 86400);
  return `${days}d ${suffix}`;
}

export function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return `${Math.round(value * 1000) / 10}%`;
}

export function formatInr(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const fractionDigits = Math.abs(value) < 10 && !Number.isInteger(value) ? 2 : 0;
  return `₹${new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: 2,
  }).format(value)}`;
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
  if (ms < 86_400_000) return `${(ms / 3_600_000).toFixed(1)} h`;
  return `${(ms / 86_400_000).toFixed(1)} d`;
}

export function previewText(text: string | null | undefined, max = 92): string {
  if (text === null || text === undefined || text === "") return "No messages yet";
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > max ? `${collapsed.slice(0, max - 1).trimEnd()}…` : collapsed;
}

export function channelLabel(channel: string | null | undefined): string | null {
  switch (channel) {
    case "whatsapp":
      return "WhatsApp";
    case "web":
      return "Web chat";
    case "ops_console":
      return "Support console";
    case null:
    case undefined:
    case "":
      return null;
    default:
      return humanize(channel);
  }
}

export function messageKindLabel(kind: string, channel?: string | null): string {
  const channelText = channelLabel(channel);
  const kindText = humanize(kind);
  if (channelText === null) return kindText;
  if (kindText === "—") return channelText;
  return `${channelText} · ${kindText}`;
}

export function senderLabel(sender: string): string {
  switch (sender) {
    case "customer":
      return "Customer";
    case "agent":
      return "Agent";
    case "ops":
      return "Support";
    case "system":
      return "System";
    default:
      return humanize(sender);
  }
}

export function formatEventType(eventType: string): string {
  const map: Readonly<Record<string, string>> = {
    created: "Conversation created",
    greeting_sent: "Greeting sent",
    reminder_sent: "Reminder sent",
    handoff_triggered: "Handed off to ops",
    callback: "Callback applied",
    takeover: "Ops takeover",
    ops_release: "Released to automation",
    ops_message: "Support message sent",
    ops_takeover: "Support replied",
    flag_created: "Flagged for ops",
    flagged_for_ops: "Flagged for ops",
    unflagged_for_ops: "Unflagged for ops",
    ops_released: "Released to automation",
    reminder_delivered: "Reminder delivered on WhatsApp",
    reminder_failed: "Reminder delivery failed",
    handoff_failed: "Handoff failed",
    voice_call: "Voice follow-up called",
    voice_call_failed: "Voice follow-up failed",
    voice_call_skipped: "Voice follow-up skipped",
    payment_pending: "Payment pending confirmed",
    payment_confirmed: "Payment confirmed",
    payment_recheck: "Payment status rechecked",
    payment_recheck_failed: "Payment status recheck failed",
    prepaid_offer_rejected: "Prepaid offer rejected",
    prepaid_execution_rejected: "Prepaid conversion rejected",
    llm_interpretation: "LLM interpretation",
    assistant_unavailable: "Assistant unavailable",
    delivery_reality_checked: "Delivery reality checked",
    llm_fallback: "LLM fallback used",
    llm_failed: "LLM fallback failed",
  };
  return map[eventType] ?? humanize(eventType);
}

export function formatPayload(payload: Readonly<Record<string, unknown>>): string {
  try {
    return JSON.stringify(payload);
  } catch {
    return "[unserializable]";
  }
}

export function isTerminalStatus(status: string): boolean {
  return status === "rescued" || status === "rto" || status === "opted_out" || status === "closed";
}

export function describeNextAttempt(
  nextAttempt: Readonly<{ date?: string; slot?: string }> | null,
): string {
  if (nextAttempt === null || nextAttempt.date === undefined) return "—";
  const rawDate = nextAttempt.date;
  const parsed = new Date(`${rawDate}T00:00:00`);
  const dateText = Number.isNaN(parsed.getTime())
    ? rawDate
    : new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric" }).format(
        parsed,
      );
  const slot = nextAttempt.slot === undefined ? "" : ` · ${humanize(nextAttempt.slot)}`;
  return `${dateText}${slot}`;
}
