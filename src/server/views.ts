import type { BrandConfig } from "../shared/domain.js";
import { maskPhone } from "./crypto.js";
import type {
  ConversationPreview,
  ConversationRecord,
  MessageRecord,
  TimelineRecord,
  WriteIntentRecord,
} from "./store.js";

const RAW_URL_PATTERN = /https?:\/\/[^\s<>"']+/gi;

function messageChannel(message: MessageRecord): string | null {
  const channel = message.meta?.channel;
  return typeof channel === "string" && channel.trim() !== "" ? channel : null;
}

function messageSenderName(message: MessageRecord): string | null {
  const name = message.meta?.actor_name;
  return typeof name === "string" && name.trim() !== "" ? name : null;
}

export function redactLinks(text: string): string {
  return text.replace(RAW_URL_PATTERN, (match) => {
    const trimmed = match.replace(/[.,;:!?]+$/, "");
    return `[link]${match.slice(trimmed.length)}`;
  });
}

function redactLinksDeep(value: unknown): unknown {
  if (typeof value === "string") return redactLinks(value);
  if (Array.isArray(value)) return value.map(redactLinksDeep);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, redactLinksDeep(entry)]),
    );
  }
  return value;
}

export function opsSummary(conversation: ConversationPreview): Readonly<Record<string, unknown>> {
  return {
    id: conversation.id,
    awb: conversation.awb,
    brand: conversation.brand,
    customerName: conversation.customerName,
    customerPhone: conversation.customerPhone,
    language: conversation.language,
    ndrReason: conversation.ndrReason,
    paymentMode: conversation.paymentMode,
    paymentState: conversation.paymentState,
    paymentLinkPresent:
      typeof conversation.paymentLink === "string" && conversation.paymentLink.trim() !== "",
    paymentLinkSentAt: conversation.paymentLinkSentAt,
    paymentConfirmedAt: conversation.paymentConfirmedAt,
    paymentConfirmationSource: conversation.paymentConfirmationSource,
    paymentLastCheckedAt: conversation.paymentLastCheckedAt,
    paymentNextCheckAt: conversation.paymentNextCheckAt,
    status: conversation.status,
    outcomeAction: conversation.outcomeAction,
    pendingAction: conversation.pending?.action ?? null,
    pendingStage: conversation.pending?.stage ?? null,
    needsOps: conversation.needsOps,
    takeover: conversation.takeover,
    reminderSentAt: conversation.reminderSentAt,
    reminderDueAt: conversation.reminderDueAt,
    handoffDueAt: conversation.handoffDueAt,
    voiceCalledAt: conversation.voiceCalledAt,
    outcomeVerifiedAt: conversation.outcomeVerifiedAt,
    firstContactedAt: conversation.firstContactedAt,
    lastMessageAt: conversation.lastMessageAt,
    lastUserAt: conversation.lastUserAt,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    preview: {
      body: conversation.previewBody === null ? null : redactLinks(conversation.previewBody),
      sender: conversation.previewSender,
      at: conversation.previewAt,
    },
  };
}

export interface OpsViewAudience {
  readonly includeFinancials: boolean;
  readonly includeWritebackDiagnostics: boolean;
  readonly includeChatLink: boolean;
}

const FULL_OPS_AUDIENCE: OpsViewAudience = {
  includeFinancials: true,
  includeWritebackDiagnostics: true,
  includeChatLink: true,
};

function safeWriteIntent(
  intent: WriteIntentRecord,
  includeDiagnostics: boolean,
): Readonly<Record<string, unknown>> {
  const response = intent.response ?? {};
  const nextAttempt =
    typeof response.next_attempt === "object" && response.next_attempt !== null
      ? response.next_attempt
      : null;
  return {
    id: intent.id,
    action: intent.action,
    state: intent.state,
    attempts: intent.attempts,
    lastStatus: intent.lastStatus,
    errorCode: intent.errorCode,
    errorMessage: intent.errorMessage === null ? null : redactLinks(intent.errorMessage),
    ...(includeDiagnostics
      ? {
          idempotencyKey: intent.idempotencyKey,
          payload: redactLinksDeep(intent.payload),
        }
      : {}),
    paymentLinkPresent:
      typeof response.payment_link === "string" && response.payment_link.trim() !== "",
    nextAttempt,
    nextRetryAt: intent.nextRetryAt,
    confirmedAt: intent.confirmedAt,
    createdAt: intent.createdAt,
    updatedAt: intent.updatedAt,
  };
}

export function opsMetrics(
  metrics: Readonly<Record<string, unknown>>,
  includeFinancials: boolean,
): Readonly<Record<string, unknown>> {
  if (includeFinancials) {
    return { ...metrics, financialsVisible: true };
  }
  const {
    costTotalInr: _costTotalInr,
    costPerRescuedInr: _costPerRescuedInr,
    rescuedCostInr: _rescuedCostInr,
    ...operational
  } = metrics;
  return { ...operational, financialsVisible: false };
}

export function opsDetail(
  input: {
    readonly conversation: ConversationRecord;
    readonly messages: readonly MessageRecord[];
    readonly timeline: readonly TimelineRecord[];
    readonly intents: readonly WriteIntentRecord[];
    readonly cost: {
      readonly totalInr: number;
      readonly entries: readonly { readonly kind: string; readonly amountInr: number; readonly detail: string | null }[];
    };
  },
  audience: OpsViewAudience = FULL_OPS_AUDIENCE,
): Readonly<Record<string, unknown>> {
  const c = input.conversation;
  return {
    id: c.id,
    awb: c.awb,
    brand: c.brand,
    customerName: c.customerName,
    customerPhone: c.customerPhone,
    customerPhoneMasked: maskPhone(c.customerPhone),
    language: c.language,
    ndrReason: c.ndrReason,
    ndrAttemptedAt: c.ndrAttemptedAt,
    paymentMode: c.paymentMode,
    paymentState: c.paymentState,
    paymentLinkPresent: typeof c.paymentLink === "string" && c.paymentLink.trim() !== "",
    paymentLinkSentAt: c.paymentLinkSentAt,
    paymentConfirmedAt: c.paymentConfirmedAt,
    paymentConfirmationSource: c.paymentConfirmationSource,
    paymentLastCheckedAt: c.paymentLastCheckedAt,
    paymentNextCheckAt: c.paymentNextCheckAt,
    codAmount: c.codAmount,
    address: {
      line1: c.addressLine1,
      city: c.addressCity,
      pincode: c.addressPincode,
    },
    status: c.status,
    outcomeAction: c.outcomeAction,
    pending: c.pending,
    needsOps: c.needsOps,
    takeover: c.takeover,
    reminderSentAt: c.reminderSentAt,
    reminderDueAt: c.reminderDueAt,
    handoffDueAt: c.handoffDueAt,
    voiceCalledAt: c.voiceCalledAt,
    outcomeVerifiedAt: c.outcomeVerifiedAt,
    firstContactedAt: c.firstContactedAt,
    lastMessageAt: c.lastMessageAt,
    lastUserAt: c.lastUserAt,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    ...(audience.includeChatLink ? { chatPath: `/chat/${c.publicToken}` } : {}),
    messages: input.messages.map((message) => ({
      id: message.id,
      sender: message.sender,
      body: redactLinks(message.body),
      kind: message.kind,
      channel: messageChannel(message),
      senderName: messageSenderName(message),
      createdAt: message.createdAt,
    })),
    timeline: input.timeline.map((event) => ({
      id: event.id,
      eventType: event.eventType,
      detail: redactLinksDeep(event.detail),
      createdAt: event.createdAt,
    })),
    writeIntents: input.intents.map((intent) =>
      safeWriteIntent(intent, audience.includeWritebackDiagnostics),
    ),
    ...(audience.includeFinancials ? { cost: input.cost } : {}),
  };
}

export function chatView(input: {
  readonly conversation: ConversationRecord;
  readonly brand: BrandConfig;
  readonly messages: readonly MessageRecord[];
}): Readonly<Record<string, unknown>> {
  return {
    brand: input.brand.displayName,
    customerName: input.conversation.customerName,
    status: input.conversation.status,
    language: input.conversation.language,
    canReply:
      input.conversation.status !== "opted_out" &&
      input.conversation.status !== "closed" &&
      input.conversation.status !== "rescued" &&
      input.conversation.status !== "rto",
    messages: input.messages
      .filter((message) => message.sender !== "system")
      .map((message) => ({
        id: message.id,
        sender: message.sender,
        body: message.body,
        kind: message.kind,
        channel: messageChannel(message),
        senderName: messageSenderName(message),
        createdAt: message.createdAt,
      })),
  };
}
