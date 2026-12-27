import type { OpsCapability, OpsRole } from "../shared/domain";

export type { OpsCapability, OpsRole };

export type Language = "en" | "hi" | "hinglish" | "ta";
export type BrandAction = "reattempt" | "address_update" | "prepaid" | "rto";
export type Tone = "friendly" | "formal" | "playful";

export interface OpsUser {
  readonly username: string;
  readonly displayName: string;
  readonly role: OpsRole;
  readonly roleLabel: string;
  readonly capabilities: readonly OpsCapability[];
}

export interface AuthMeResponse {
  readonly authenticated: boolean;
  readonly user?: OpsUser;
}

export interface LoginResponse {
  readonly ok: boolean;
  readonly user: OpsUser;
}

export interface CustomerLoginResponse {
  readonly ok: boolean;
  readonly chat_path: string;
}

export interface ChatMessage {
  readonly id: number;
  readonly sender: "customer" | "agent" | "ops" | "system" | string;
  readonly body: string;
  readonly kind: string;
  readonly channel?: string | null;
  readonly senderName?: string | null;
  readonly createdAt: string;
}

export interface ChatView {
  readonly brand: string;
  readonly customerName?: string;
  readonly status: string;
  readonly language: Language;
  readonly canReply: boolean;
  readonly messages: readonly ChatMessage[];
}

export interface ConversationPreviewView {
  readonly body: string | null;
  readonly sender: string | null;
  readonly at: string | null;
}

export interface ConversationSummary {
  readonly id: string;
  readonly awb: string;
  readonly brand: string;
  readonly customerName: string | null;
  readonly customerPhone?: string;
  readonly language: Language;
  readonly ndrReason: string;
  readonly paymentMode: string | null;
  readonly paymentState: string;
  readonly paymentLinkPresent: boolean;
  readonly paymentLinkSentAt: string | null;
  readonly paymentConfirmedAt: string | null;
  readonly paymentConfirmationSource: string | null;
  readonly paymentLastCheckedAt: string | null;
  readonly paymentNextCheckAt: string | null;
  readonly status: string;
  readonly outcomeAction: string | null;
  readonly pendingAction: string | null;
  readonly pendingStage: string | null;
  readonly needsOps: boolean;
  readonly takeover: boolean;
  readonly reminderSentAt: string | null;
  readonly reminderDueAt: string | null;
  readonly handoffDueAt: string | null;
  readonly voiceCalledAt: string | null;
  readonly outcomeVerifiedAt: string | null;
  readonly firstContactedAt: string | null;
  readonly lastMessageAt: string | null;
  readonly lastUserAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly preview: ConversationPreviewView;
}

export interface WriteIntentView {
  readonly id: string;
  readonly action: string;
  readonly state: string;
  readonly attempts: number;
  readonly lastStatus: number | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly idempotencyKey?: string;
  readonly payload?: Readonly<Record<string, unknown>>;
  readonly paymentLinkPresent: boolean;
  readonly nextAttempt: Readonly<{ date?: string; slot?: string }> | null;
  readonly nextRetryAt: string | null;
  readonly confirmedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TimelineEvent {
  readonly id: number;
  readonly eventType: string;
  readonly detail: Readonly<Record<string, unknown>> | null;
  readonly createdAt: string;
}

export interface CostEntryView {
  readonly kind: string;
  readonly amountInr: number;
  readonly detail: string | null;
}

export interface ConversationDetail {
  readonly id: string;
  readonly awb: string;
  readonly brand: string;
  readonly customerName: string | null;
  readonly customerPhone?: string;
  readonly customerPhoneMasked: string;
  readonly language: Language;
  readonly ndrReason: string;
  readonly ndrAttemptedAt: string | null;
  readonly paymentMode: string | null;
  readonly paymentState: string;
  readonly paymentLinkPresent: boolean;
  readonly paymentLinkSentAt: string | null;
  readonly paymentConfirmedAt: string | null;
  readonly paymentConfirmationSource: string | null;
  readonly paymentLastCheckedAt: string | null;
  readonly paymentNextCheckAt: string | null;
  readonly codAmount: number | string | null;
  readonly address: Readonly<{
    line1: string | null;
    city: string | null;
    pincode: string | null;
  }>;
  readonly status: string;
  readonly outcomeAction: string | null;
  readonly pending: Readonly<Record<string, unknown>> | null;
  readonly needsOps: boolean;
  readonly takeover: boolean;
  readonly reminderSentAt: string | null;
  readonly reminderDueAt: string | null;
  readonly handoffDueAt: string | null;
  readonly voiceCalledAt: string | null;
  readonly outcomeVerifiedAt: string | null;
  readonly firstContactedAt: string | null;
  readonly lastMessageAt: string | null;
  readonly lastUserAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly chatPath?: string;
  readonly messages: readonly ChatMessage[];
  readonly timeline: readonly TimelineEvent[];
  readonly writeIntents: readonly WriteIntentView[];
  readonly cost?: Readonly<{ totalInr: number; entries: readonly CostEntryView[] }>;
}

export interface Metrics {
  readonly total: number;
  readonly contacted: number;
  readonly rescued: number;
  readonly rto: number;
  readonly optedOut: number;
  readonly closed: number;
  readonly paymentPending: number;
  readonly awaitingOps: number;
  readonly takeover: number;
  readonly reminders: number;
  readonly voiceCalls: number;
  readonly engaged: number;
  readonly active: number;
  readonly reachedWithin30Min: number;
  readonly rescueRate: number;
  readonly rtoRate: number;
  readonly reachWithin30MinRate: number;
  readonly medianTimeToVerifyMs: number | null;
  readonly medianTimeToFirstContactMs: number | null;
  readonly outcomes: Readonly<Record<string, number>>;
  readonly financialsVisible: boolean;
  readonly costTotalInr?: number;
  readonly costPerRescuedInr?: number;
  readonly rescuedCostInr?: number;
  readonly intentStates: Readonly<Record<string, number>>;
}

export interface BrandConfig {
  readonly brand: string;
  readonly displayName: string;
  readonly tone: Tone;
  readonly allowedActions: readonly BrandAction[];
  readonly languages: readonly Language[];
}

export interface ConversationListResponse {
  readonly items: readonly ConversationSummary[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

export interface ConversationFilterState {
  readonly status: string;
  readonly language: string;
  readonly action: string;
  readonly brand: string;
  readonly awaitingOps: boolean;
  readonly q: string;
}

export interface PilotLoadResult {
  readonly conversation_id: string;
  readonly chat_path: string;
  readonly greeting: string;
}
