export const LANGUAGES = ["en", "hi", "hinglish", "ta"] as const;
export type Language = (typeof LANGUAGES)[number];

export const SLOTS = ["morning", "afternoon", "evening"] as const;
export type Slot = (typeof SLOTS)[number];

export const BRAND_ACTIONS = ["reattempt", "address_update", "prepaid", "rto"] as const;
export type BrandAction = (typeof BRAND_ACTIONS)[number];

export const ACTIONS = [...BRAND_ACTIONS, "opt_out"] as const;
export type Action = (typeof ACTIONS)[number];

export const TONES = ["friendly", "formal", "playful"] as const;
export type Tone = (typeof TONES)[number];

export const CONVERSATION_STATUSES = [
  "open",
  "payment_pending",
  "needs_ops",
  "rescued",
  "rto",
  "opted_out",
  "closed",
] as const;
export type ConversationStatus = (typeof CONVERSATION_STATUSES)[number];

export const PAYMENT_STATES = ["cod", "prepaid", "prepaid_pending", "unknown"] as const;
export type PaymentState = (typeof PAYMENT_STATES)[number];

export const PAYMENT_CONFIRMATION_SOURCES = [
  "tms_write_response",
  "tms_get_reconciliation",
  "idempotent_replay",
] as const;
export type PaymentConfirmationSource = (typeof PAYMENT_CONFIRMATION_SOURCES)[number];

/**
 * Normalizes a raw TMS payment mode and classifies it fail-closed.
 * Only the exact states COD, PREPAID, and PREPAID_PENDING are recognized after
 * trimming, uppercasing, and converting whitespace/hyphens to underscores.
 * Anything else (including prefix variants such as PREPAID_PENDING or
 * PREPAID_EXTRA for the exact PREPAID state) is unknown and cannot rescue.
 */
export function normalizePaymentState(raw: string | null | undefined): PaymentState {
  if (raw === null || raw === undefined) return "unknown";
  const normalized = raw.trim().toUpperCase().replace(/[\s-]+/g, "_");
  switch (normalized) {
    case "COD":
      return "cod";
    case "PREPAID":
      return "prepaid";
    case "PREPAID_PENDING":
      return "prepaid_pending";
    default:
      return "unknown";
  }
}

export function isExactPrepaidPayment(raw: string | null | undefined): boolean {
  return normalizePaymentState(raw) === "prepaid";
}

export function isCodPayment(raw: string | null | undefined): boolean {
  return normalizePaymentState(raw) === "cod";
}

export const REASON_CODES = [
  "CUSTOMER_NOT_REACHABLE",
  "CUSTOMER_REFUSED",
  "ADDRESS_ISSUE",
  "COD_NOT_READY",
  "FUTURE_DELIVERY_REQUESTED",
] as const;
export type ReasonCode = (typeof REASON_CODES)[number] | string;

export interface NdrAddress {
  readonly line1: string;
  readonly city: string;
  readonly pincode: string;
}

export interface NdrCustomer {
  readonly name: string;
  readonly phone: string;
  readonly preferred_language: Language | "hi" | "ta" | null;
}

export interface NdrEvent {
  readonly ndr_id: string;
  readonly awb: string;
  readonly brand: string;
  readonly reason_code: string;
  readonly courier_remark: string;
  readonly attempt_no: number;
  readonly attempted_at: string;
  readonly payment_mode: string;
  readonly cod_amount: number;
  readonly customer: NdrCustomer;
  readonly address: NdrAddress;
}

export interface ShipmentNextAttempt {
  readonly date: string;
  readonly slot: Slot;
}

export interface ShipmentTimelineEntry {
  readonly at: string;
  readonly event: string;
  readonly detail?: string;
}

export interface ShipmentAddress {
  readonly line1: string;
  readonly city?: string;
  readonly landmark?: string;
  readonly pincode: string;
}

export interface Shipment {
  readonly awb: string;
  readonly brand?: string;
  readonly status: string;
  readonly payment_mode?: string;
  readonly payment_link?: string;
  readonly address?: ShipmentAddress;
  readonly next_attempt?: ShipmentNextAttempt | null;
  readonly opted_out?: boolean;
  readonly timeline?: readonly ShipmentTimelineEntry[];
}

export interface PincodeResult {
  readonly pincode: string;
  readonly valid: boolean;
  readonly serviceable: boolean;
}

export interface PendingData {
  readonly dayOffset: number | null;
  readonly slot: Slot | null;
  readonly line1: string | null;
  readonly landmark: string | null;
  readonly pincode: string | null;
  readonly city: string | null;
}

export interface PendingAction {
  readonly action: BrandAction;
  readonly stage: "collecting" | "confirming";
  readonly data: PendingData;
}

export interface BrandConfig {
  readonly brand: string;
  readonly displayName: string;
  readonly tone: Tone;
  readonly allowedActions: readonly BrandAction[];
  readonly languages: readonly Language[];
}

export interface WritePayload {
  readonly date?: string;
  readonly slot?: Slot;
  readonly note?: string;
  readonly line1?: string;
  readonly landmark?: string;
  readonly city?: string;
  readonly pincode?: string;
  readonly mode?: "prepaid";
  readonly reason?: string;
}

export interface ApiMessage {
  readonly text: string;
}

export function emptyPendingData(): PendingData {
  return {
    dayOffset: null,
    slot: null,
    line1: null,
    landmark: null,
    pincode: null,
    city: null,
  };
}

export function isTerminalOutcome(status: ConversationStatus): boolean {
  return (
    status === "rescued" ||
    status === "rto" ||
    status === "opted_out" ||
    status === "closed"
  );
}

export const OPS_ROLES = ["agent", "supervisor", "admin"] as const;
export type OpsRole = (typeof OPS_ROLES)[number];

export const OPS_CAPABILITIES = [
  "conversation:read",
  "conversation:reply",
  "conversation:flag",
  "conversation:release",
  "conversation:share",
  "metrics:view",
  "metrics:financial",
  "writeback:inspect",
  "brand:read",
  "brand:write",
  "pilot:load",
] as const;
export type OpsCapability = (typeof OPS_CAPABILITIES)[number];

const AGENT_CAPABILITIES: readonly OpsCapability[] = [
  "conversation:read",
  "conversation:reply",
  "conversation:flag",
  "conversation:release",
  "metrics:view",
  "brand:read",
];

const SUPERVISOR_CAPABILITIES: readonly OpsCapability[] = [
  ...AGENT_CAPABILITIES,
  "metrics:financial",
  "writeback:inspect",
];

export const ROLE_CAPABILITIES: Readonly<Record<OpsRole, readonly OpsCapability[]>> = {
  agent: AGENT_CAPABILITIES,
  supervisor: SUPERVISOR_CAPABILITIES,
  admin: [...SUPERVISOR_CAPABILITIES, "conversation:share", "brand:write", "pilot:load"],
};

export const ROLE_LABELS: Readonly<Record<OpsRole, string>> = {
  agent: "Support agent",
  supervisor: "Support supervisor",
  admin: "Ops admin",
};

export function isOpsRole(value: string): value is OpsRole {
  return (OPS_ROLES as readonly string[]).includes(value);
}

export function capabilitiesForRole(role: OpsRole): readonly OpsCapability[] {
  return ROLE_CAPABILITIES[role];
}
