import type {
  Language,
  NdrEvent,
  PaymentConfirmationSource,
  PaymentState,
  PendingAction,
  PendingData,
  Shipment,
  ShipmentNextAttempt,
  WritePayload,
} from "../shared/domain.js";
import {
  emptyPendingData,
  isCodPayment,
  isExactPrepaidPayment,
  isTerminalOutcome,
  normalizePaymentState,
} from "../shared/domain.js";
import type { AppConfig } from "./config.js";
import { decryptSecret, encryptSecret, randomToken } from "./crypto.js";
import { NotFoundError, ValidationError } from "./errors.js";
import type {
  LlmConversationTurn,
  LlmInterpretation,
  SemanticInterpreter,
  SemanticOutcome,
} from "./llm.js";
import type { RealityChecker, RealityVerdict } from "./reality.js";
import type {
  AddressParse,
  DayIssue,
  DisruptionHint,
  MessageClassification,
  RetryParse,
} from "./understanding.js";
import {
  isSixDigitPincode,
  resolveLanguage,
  unknownClassification,
} from "./understanding.js";
import type {
  ConversationPatch,
  ConversationRecord,
  MessageRecord,
  MessageSender,
  Store,
  WriteIntentRecord,
} from "./store.js";
import {
  renderAddressConflict,
  renderAddressFailed,
  renderAddressSuccess,
  renderAskAddress,
  renderAskRetryBoth,
  renderAskRetryDay,
  renderAskRetrySlot,
  renderAssistantUnavailable,
  renderCancelPending,
  renderCloseAbuse,
  renderConfirmAddress,
  renderConfirmPrepaid,
  renderConfirmRetry,
  renderConfirmRto,
  renderFallback,
  renderGreeting,
  renderInvalidPincode,
  renderNeedAction,
  renderNoPromise,
  renderNotAllowed,
  renderOpsFollowup,
  renderOptoutConfirmed,
  renderPendingVerification,
  renderPincodeUnavailable,
  renderPrepaidConfirmed,
  renderPrepaidFailed,
  renderPrepaidIneligible,
  renderPrepaidPending,
  renderRedirect,
  renderReminder,
  renderRetryConflict,
  renderRetryFailed,
  renderRetryIssue,
  renderRetryReality,
  renderRetrySuccess,
  renderRtoFailed,
  renderRtoSuccess,
  renderUnserviceablePincode,
  renderVoiceReminder,
} from "./templates.js";
import type { RetryWhen } from "./templates.js";
import type { TmsClient } from "./tms.js";
import {
  addDaysIso,
  differenceInDays,
  istTodayIso,
  isSunday,
} from "./time.js";
import { Writeback } from "./writeback.js";
import type { WriteResult } from "./writeback.js";
import type { VoiceCaller, VoiceCallResult } from "./voice.js";
import { isVoiceQuietHour, normalizeIndianPhone } from "./voice.js";
import type { WhatsAppSender } from "./whatsapp.js";

export interface CreatedConversation {
  readonly conversation: ConversationRecord;
  readonly greeting: string;
  readonly created: boolean;
}

export interface WriteRecoverySummary {
  readonly checked: number;
  readonly confirmed: number;
  readonly pending: number;
  readonly conflicts: number;
  readonly failed: number;
  readonly skipped: number;
}

export interface PaymentRecoverySummary {
  readonly checked: number;
  readonly confirmed: number;
  readonly pending: number;
  readonly failed: number;
}

type PaymentCheck =
  | {
      readonly ok: true;
      readonly state: PaymentState;
      readonly paymentLink: string | null;
      readonly response: Readonly<Record<string, unknown>>;
    }
  | {
      readonly ok: false;
      readonly errorName: string;
    };

function confirmationSourceFor(
  verifiedBy: Extract<WriteResult, { readonly kind: "success" }>["verifiedBy"],
): PaymentConfirmationSource {
  if (verifiedBy === "response") return "tms_write_response";
  if (verifiedBy === "idempotent-replay") return "idempotent_replay";
  return "tms_get_reconciliation";
}

function safePaymentLink(value: string | undefined): string | null {
  if (value === undefined || value.trim() === "") return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? value : null;
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

function storedPaymentState(conversation: ConversationRecord): PaymentState {
  return conversation.paymentState ?? normalizePaymentState(conversation.paymentMode);
}

export type InboundMessageChannel = "web" | "whatsapp";

export interface ProcessOutcome {
  readonly conversation: ConversationRecord;
  readonly replies: readonly string[];
}

interface TimelineEventInput {
  readonly eventType: string;
  readonly detail: Readonly<Record<string, unknown>> | null;
}

interface FlowResult {
  readonly patch: ConversationPatch;
  readonly reply: string | null;
  readonly messageKind: string;
  readonly events: readonly TimelineEventInput[];
}

interface RetryAdvance {
  readonly pending: PendingAction;
  readonly reply: string;
}

interface RetryRealityAdvance {
  readonly advanced: RetryAdvance;
  readonly events: readonly TimelineEventInput[];
  readonly disrupted: boolean;
}

interface AddressAdvance {
  readonly pending: PendingAction;
  readonly reply: string;
  readonly needsOps: boolean;
}

function isAllowed(brand: { readonly allowedActions: readonly string[] }, action: string): boolean {
  return brand.allowedActions.includes(action);
}

function normalizeMessageText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) throw new ValidationError("Message text is required");
  if (trimmed.length > 4000) throw new ValidationError("Message text is too long");
  return trimmed;
}

export function languageForTurn(
  current: Language,
  detected: Language | null,
  allowedLanguages: readonly Language[],
): Language {
  return resolveLanguage(current, detected, allowedLanguages);
}

function hasAddressInput(parsed: AddressParse): boolean {
  return (
    parsed.line1 !== null ||
    parsed.landmark !== null ||
    parsed.pincode !== null ||
    parsed.city !== null
  );
}

function mergeAddressData(base: PendingData, parsed: AddressParse): PendingData {
  return {
    ...base,
    line1: parsed.line1 ?? base.line1,
    landmark: parsed.landmark ?? base.landmark,
    pincode: parsed.pincode ?? base.pincode,
    city: parsed.city ?? base.city,
  };
}

function addressMissing(data: PendingData): Array<"line1" | "landmark" | "pincode"> {
  const missing: Array<"line1" | "landmark" | "pincode"> = [];
  if (data.line1 === null || data.line1.trim() === "") missing.push("line1");
  if (data.landmark === null || data.landmark.trim() === "") missing.push("landmark");
  if (data.pincode === null || data.pincode.trim() === "") missing.push("pincode");
  return missing;
}

function mergeRetryData(
  base: PendingData,
  parsed: RetryParse,
): { readonly data: PendingData; readonly issue: DayIssue | null } {
  let dayOffset = base.dayOffset;
  let slot = base.slot;
  let issue: DayIssue | null = null;

  if (parsed.dayIssue !== null) {
    dayOffset = null;
    if (parsed.slot !== null) slot = parsed.slot;
    issue = parsed.dayIssue;
  } else {
    if (parsed.dayOffset !== null) dayOffset = parsed.dayOffset;
    if (parsed.slot !== null) slot = parsed.slot;
  }
  return { data: { ...base, dayOffset, slot }, issue };
}

function retryWhenFromData(data: PendingData, todayIso: string): RetryWhen | null {
  if (data.dayOffset === null || data.slot === null) return null;
  if (!Number.isInteger(data.dayOffset) || data.dayOffset < 0 || data.dayOffset > 3) return null;
  const dateIso = addDaysIso(todayIso, data.dayOffset);
  if (isSunday(dateIso)) return null;
  return { dayOffset: data.dayOffset, dateIso, slot: data.slot };
}

function retryWhenFromNextAttempt(existing: ShipmentNextAttempt | null, todayIso: string): RetryWhen | null {
  if (existing === null) return null;
  return {
    dayOffset: differenceInDays(todayIso, existing.date),
    dateIso: existing.date,
    slot: existing.slot,
  };
}

function pendingRetry(data: PendingData, stage: PendingAction["stage"]): PendingAction {
  return { action: "reattempt", stage, data };
}

function advanceRetryForToday(
  base: PendingData,
  parsed: RetryParse,
  language: Language,
  todayIso: string,
): RetryAdvance {
  const merged = mergeRetryData(base, parsed);
  if (merged.issue !== null) {
    return {
      pending: pendingRetry({ ...merged.data, dayOffset: null }, "collecting"),
      reply: renderRetryIssue(language, merged.issue),
    };
  }
  const when = retryWhenFromData(merged.data, todayIso);
  if (when !== null) {
    return {
      pending: pendingRetry(merged.data, "confirming"),
      reply: renderConfirmRetry(language, when),
    };
  }
  if (merged.data.dayOffset !== null) {
    const dateIso = Number.isInteger(merged.data.dayOffset) && merged.data.dayOffset >= 0 && merged.data.dayOffset <= 3
      ? addDaysIso(todayIso, merged.data.dayOffset)
      : null;
    if (dateIso === null || isSunday(dateIso)) {
      return {
        pending: pendingRetry({ ...merged.data, dayOffset: null }, "collecting"),
        reply: renderRetryIssue(language, dateIso === null ? "out_of_range" : "sunday"),
      };
    }
    return {
      pending: pendingRetry(merged.data, "collecting"),
      reply: renderAskRetrySlot(language, merged.data.dayOffset),
    };
  }
  if (merged.data.slot !== null) {
    return {
      pending: pendingRetry(merged.data, "collecting"),
      reply: renderAskRetryDay(language, merged.data.slot),
    };
  }
  return {
    pending: pendingRetry(merged.data, "collecting"),
    reply: renderAskRetryBoth(language),
  };
}

function historyTurns(messages: readonly MessageRecord[]): readonly LlmConversationTurn[] {
  const turns: LlmConversationTurn[] = [];
  for (const message of messages) {
    if (message.sender === "customer") {
      turns.push({ role: "customer", text: message.body });
    } else if (message.sender === "agent") {
      turns.push({ role: "agent", text: message.body });
    }
  }
  return turns.slice(-8);
}

function pendingContextFor(pending: PendingAction | null): Readonly<Record<string, unknown>> | null {
  if (pending === null) return null;
  const base = { action: pending.action, stage: pending.stage };
  if (pending.action === "reattempt") {
    return { ...base, day_offset: pending.data.dayOffset, slot: pending.data.slot };
  }
  if (pending.action === "address_update") {
    return {
      ...base,
      missing_fields: addressMissing(pending.data),
      has_line1: pending.data.line1 !== null,
      has_landmark: pending.data.landmark !== null,
      has_pincode: pending.data.pincode !== null,
      has_city: pending.data.city !== null,
    };
  }
  return base;
}

function interpretationEvent(interpretation: LlmInterpretation): TimelineEventInput {
  return {
    eventType: "llm_interpretation",
    detail: {
      outcome: "classified",
      intent: interpretation.intent,
      confidence: interpretation.confidence,
      language: interpretation.language,
      day_offset: interpretation.dayOffset,
      slot: interpretation.slot,
      model: interpretation.model,
      total_tokens: interpretation.totalTokens,
      cost_inr: interpretation.costInr,
      disruption_kinds: (interpretation.disruptions ?? []).map((hint) => hint.kind),
    },
  };
}

function skippedEvent(reason: string, reasons?: readonly string[]): TimelineEventInput {
  return {
    eventType: "llm_interpretation",
    detail: {
      outcome: "skipped",
      reason,
      ...(reasons !== undefined && reasons.length > 0 ? { reasons } : {}),
    },
  };
}

function errorEvent(errorName: string, httpStatus: number | null): TimelineEventInput {
  return {
    eventType: "llm_interpretation",
    detail: { outcome: "error", error_name: errorName, http_status: httpStatus },
  };
}

function realityEvent(verdict: RealityVerdict): TimelineEventInput {
  return {
    eventType: "delivery_reality_checked",
    detail: {
      status: verdict.status,
      source: verdict.source,
      kind: verdict.kind,
      date_iso: verdict.dateIso,
      city: verdict.city,
    },
  };
}

function isUnavailableOutcome(outcome: SemanticOutcome): boolean {
  return (
    outcome.kind === "error" ||
    (outcome.kind === "skipped" &&
      (outcome.reason === "unconfigured" || outcome.reason === "invalid_response"))
  );
}

export type ConversationSource = "pilot" | "eval" | "manual" | "poll";

export class ConversationService {
  readonly #store: Store;
  readonly #tms: TmsClient;
  readonly #writeback: Writeback;
  readonly #config: AppConfig;
  readonly #semantic: SemanticInterpreter | null;
  readonly #voice: VoiceCaller | null;
  readonly #reality: RealityChecker | null;
  readonly #whatsapp: WhatsAppSender | null;

  constructor(
    store: Store,
    tms: TmsClient,
    writeback: Writeback,
    config: AppConfig,
    semantic: SemanticInterpreter | null = null,
    voice: VoiceCaller | null = null,
    reality: RealityChecker | null = null,
    whatsapp: WhatsAppSender | null = null,
  ) {
    this.#store = store;
    this.#tms = tms;
    this.#writeback = writeback;
    this.#config = config;
    this.#semantic = semantic;
    this.#voice = voice;
    this.#reality = reality;
    this.#whatsapp = whatsapp;
  }

  async createFromTms(input: {
    readonly awb: string;
    readonly apiKey: string;
    readonly source: ConversationSource;
  }): Promise<CreatedConversation> {
    const awb = input.awb.trim();
    if (awb === "") throw new ValidationError("AWB is required");
    if (input.apiKey.trim() === "") throw new ValidationError("TMS API key is required");

    const ndr = await this.#tms.getNdrByAwb(input.apiKey, awb);
    return this.createFromNdr({ apiKey: input.apiKey, ndr, source: input.source });
  }

  async createFromNdr(input: {
    readonly apiKey: string;
    readonly ndr: NdrEvent;
    readonly source: ConversationSource;
  }): Promise<CreatedConversation> {
    const apiKey = input.apiKey.trim();
    if (apiKey === "") throw new ValidationError("TMS API key is required");
    const ndr = input.ndr;
    if (ndr.awb.trim() === "") throw new ValidationError("AWB is required");

    const brand = await this.#store.getBrandConfig(ndr.brand, ndr.brand);
    const preferred = ndr.customer.preferred_language;
    const language: Language =
      preferred !== null && brand.languages.includes(preferred)
        ? preferred
        : (brand.languages[0] ?? "en");

    const now = new Date();
    const id = `conv_${randomToken(9)}`;
    const publicToken = randomToken(24);
    const insert = {
      id,
      publicToken,
      awb: ndr.awb.trim(),
      tmsKeyEnc: encryptSecret(apiKey, this.#config.appSecret),
      brand: ndr.brand,
      customerName: ndr.customer.name,
      customerPhone: ndr.customer.phone,
      language,
      ndrReason: ndr.reason_code,
      ndrAttemptedAt: new Date(ndr.attempted_at),
      paymentMode: ndr.payment_mode,
      paymentState: normalizePaymentState(ndr.payment_mode),
      paymentLink: null,
      paymentLinkSentAt: null,
      paymentConfirmedAt: null,
      paymentConfirmationSource: null,
      paymentLastCheckedAt: null,
      paymentNextCheckAt: null,
      codAmount: ndr.cod_amount,
      addressLine1: ndr.address.line1,
      addressCity: ndr.address.city,
      addressPincode: ndr.address.pincode,
    };
    const dedupe = input.source === "poll" || input.source === "pilot";
    const outcome = dedupe
      ? await this.#store.createConversationIfAbsent(insert)
      : { conversation: await this.#store.createConversation(insert), created: true };
    const conversation = outcome.conversation;
    if (!outcome.created) {
      return { conversation, greeting: "", created: false };
    }

    const greeting = renderGreeting({
      name: ndr.customer.name,
      brand: brand.displayName,
      language,
      tone: brand.tone,
      reasonCode: ndr.reason_code,
    });

    await this.#store.addMessage(id, "agent", greeting, "greeting");
    await this.#store.addCost(id, "outbound_message", this.#config.outboundMessageCostInr, "greeting");
    await this.#store.addTimeline(id, "conversation_created", {
      source: input.source,
      brand: ndr.brand,
      reason_code: ndr.reason_code,
      ndr_id: ndr.ndr_id,
    });

    const updated = await this.#store.updateConversation(id, {
      firstContactedAt: now,
      lastMessageAt: now,
      reminderDueAt: new Date(now.getTime() + this.#config.reminderDelayMs),
    });

    return { conversation: updated ?? conversation, greeting, created: true };
  }

  async recoverIncompleteGreetings(limit = 500): Promise<number> {
    const incomplete = await this.#store.listConversationsMissingFirstContact(limit);
    let recovered = 0;

    for (const conversation of incomplete) {
      const [messages, timeline, brand, cost] = await Promise.all([
        this.#store.listMessages(conversation.id),
        this.#store.listTimeline(conversation.id),
        this.#store.getBrandConfig(conversation.brand, conversation.brand),
        this.#store.getConversationCost(conversation.id),
      ]);

      const existingGreeting = messages.find(
        (message) => message.sender === "agent" && message.kind === "greeting",
      );
      const hasGreetingCost = cost.entries.some(
        (entry) => entry.kind === "outbound_message" && entry.detail === "greeting",
      );
      let greetingAt: Date;

      if (existingGreeting === undefined) {
        const greeting = renderGreeting({
          name: conversation.customerName,
          brand: brand.displayName,
          language: conversation.language,
          tone: brand.tone,
          reasonCode: conversation.ndrReason,
        });
        const message = await this.#store.addMessage(conversation.id, "agent", greeting, "greeting");
        await this.#store.addCost(
          conversation.id,
          "outbound_message",
          this.#config.outboundMessageCostInr,
          "greeting",
        );
        greetingAt = message.createdAt;
      } else {
        greetingAt = existingGreeting.createdAt;
        if (!hasGreetingCost) {
          await this.#store.addCost(
            conversation.id,
            "outbound_message",
            this.#config.outboundMessageCostInr,
            "greeting",
          );
        }
      }

      if (!timeline.some((event) => event.eventType === "conversation_created")) {
        await this.#store.addTimeline(conversation.id, "conversation_created", {
          source: "recovery",
          brand: conversation.brand,
          reason_code: conversation.ndrReason,
        });
      }

      let lastMessageAt = greetingAt;
      for (const message of messages) {
        if (message.createdAt > lastMessageAt) lastMessageAt = message.createdAt;
      }

      const patch: ConversationPatch = {
        firstContactedAt: greetingAt,
        lastMessageAt,
        ...(conversation.reminderDueAt === null
          ? { reminderDueAt: new Date(greetingAt.getTime() + this.#config.reminderDelayMs) }
          : {}),
      };
      await this.#store.updateConversation(conversation.id, patch);
      recovered += 1;
    }

    return recovered;
  }

  async receiveByToken(token: string, text: string): Promise<ProcessOutcome> {
    const conversation = await this.#store.getConversationByToken(token);
    if (conversation === null) throw new NotFoundError("Conversation not found");
    return this.receiveMessage(conversation.id, text, "web");
  }

  async receiveMessage(
    conversationId: string,
    text: string,
    channel: InboundMessageChannel = "web",
  ): Promise<ProcessOutcome> {
    const clean = normalizeMessageText(text);
    return this.#withLock(conversationId, async () =>
      this.#receiveLocked(conversationId, clean, channel),
    );
  }

  async reconcileDueWriteIntents(now = new Date(), limit = 20): Promise<WriteRecoverySummary> {
    const due = await this.#store.listDueWriteIntents(now, limit);
    let confirmed = 0;
    let pending = 0;
    let conflicts = 0;
    let failed = 0;
    let skipped = 0;

    for (const intent of due) {
      try {
        const conversation = await this.#store.getConversation(intent.conversationId);
        if (conversation === null) {
          skipped += 1;
          continue;
        }
        if (isTerminalOutcome(conversation.status)) {
          await this.#store.updateWriteIntent(intent.id, {
            state: "failed",
            errorCode: "CONVERSATION_TERMINAL",
            errorMessage: "Automatic retry stopped because the conversation is already terminal",
            nextRetryAt: null,
          });
          skipped += 1;
          continue;
        }

        const result = await this.#writeback.execute({
          conversationId: intent.conversationId,
          awb: intent.awb,
          apiKey: this.#apiKey(conversation),
          action: intent.action,
          payload: intent.payload,
        });

        if (result.kind === "success") {
          await this.#applyRecoveredWrite(intent, result, now);
          confirmed += 1;
        } else if (result.kind === "payment_pending") {
          await this.#applyRecoveredPaymentPending(intent, result, now);
          pending += 1;
        } else if (result.kind === "conflict") {
          await this.#recordRecoveredConflict(intent, result);
          conflicts += 1;
        } else if (result.kind === "unknown" || result.kind === "precheck_unavailable") {
          pending += 1;
        } else {
          await this.#recordRecoveredFailure(intent, result);
          failed += 1;
        }
      } catch (error) {
        failed += 1;
        const name = error instanceof Error ? error.name : "UnknownError";
        process.stderr.write(`Write recovery failed for ${intent.conversationId}: ${name}\n`);
      }
    }

    return { checked: due.length, confirmed, pending, conflicts, failed, skipped };
  }

  async reconcileDuePaymentRechecks(
    now = new Date(),
    limit = 50,
  ): Promise<PaymentRecoverySummary> {
    const due = await this.#store.listDuePaymentRecheckIds(now, limit);
    let confirmed = 0;
    let pending = 0;
    let failed = 0;

    for (const id of due) {
      try {
        await this.#withLock(id, async () => {
          const conversation = await this.#store.getConversation(id);
          if (conversation === null || conversation.status !== "payment_pending") return;
          const check = await this.#checkPayment(conversation);
          if (!check.ok) {
            const code = "PAYMENT_RECONCILE_UNAVAILABLE";
            await this.#failPendingPrepaidIntents(
              id,
              code,
              "Could not verify payment status during scheduled payment recheck",
            );
            await this.#finish(
              conversation,
              { status: "needs_ops", needsOps: true, pending: null, paymentLastCheckedAt: now },
              null,
              "payment_recheck_failed",
              now,
              [
                {
                  eventType: "payment_recheck_failed",
                  detail: { error_name: check.errorName, code },
                },
              ],
              conversation.language,
            );
            failed += 1;
            return;
          }
          if (check.state === "prepaid") {
            await this.#store.updateConversation(id, {
              ...this.#confirmedPaymentPatch(
                conversation,
                now,
                "tms_get_reconciliation",
                check.paymentLink,
              ),
              lastMessageAt: now,
            });
            await this.#store.addMessage(
              id,
              "agent",
              renderPrepaidConfirmed(conversation.language),
              "payment_confirmed",
            );
            await this.#store.addCost(
              id,
              "outbound_message",
              this.#config.outboundMessageCostInr,
              "payment_confirmed",
            );
            await this.#confirmPendingPrepaidIntents(id, now, check.response);
            await this.#store.addTimeline(id, "payment_confirmed", {
              state: check.state,
              source: "tms_get_reconciliation",
            });
            await this.#store.addTimeline(id, "write_confirmed", {
              action: "prepaid",
              verified_by: "reconcile",
              background: true,
            });
            confirmed += 1;
            return;
          }
          if (check.state === "prepaid_pending") {
            await this.#store.updateConversation(
              id,
              this.#pendingPaymentPatch(conversation, now, check.state, check.paymentLink, false),
            );
            await this.#store.addTimeline(id, "payment_recheck", {
              state: check.state,
              next_check_at: new Date(now.getTime() + this.#config.paymentRecheckDelayMs).toISOString(),
            });
            pending += 1;
            return;
          }
          const code =
            check.state === "cod" ? "PAYMENT_NOT_CONFIRMED" : "PAYMENT_MODE_NOT_COD";
          await this.#failPendingPrepaidIntents(
            id,
            code,
            check.state === "cod"
              ? "Shipment remains COD; payment was not confirmed"
              : "Shipment payment mode is not eligible for prepaid confirmation",
          );
          await this.#finish(
            conversation,
            {
              status: "needs_ops",
              needsOps: true,
              pending: null,
              paymentState: check.state,
              paymentLastCheckedAt: now,
            },
            null,
            "payment_recheck_failed",
            now,
            [{ eventType: "payment_recheck_failed", detail: { state: check.state, code } }],
            conversation.language,
          );
          failed += 1;
        });
      } catch (error) {
        failed += 1;
        const name = error instanceof Error ? error.name : "UnknownError";
        process.stderr.write(`Payment recheck failed for ${id}: ${name}\n`);
      }
    }

    return { checked: due.length, confirmed, pending, failed };
  }

  async #applyRecoveredWrite(
    intent: WriteIntentRecord,
    result: Extract<WriteResult, { readonly kind: "success" }>,
    now: Date,
  ): Promise<boolean> {
    return this.#withLock(intent.conversationId, async () => {
      const current = await this.#store.getConversation(intent.conversationId);
      if (current === null) return false;
      const status =
        intent.action === "rto"
          ? "rto"
          : intent.action === "opt_out"
            ? "opted_out"
            : "rescued";
      if (isTerminalOutcome(current.status)) {
        const alreadyApplied = current.status === status && current.outcomeAction === intent.action;
        if (!alreadyApplied) {
          await this.#store.addTimeline(intent.conversationId, "write_confirmed", {
            action: intent.action,
            verified_by: result.verifiedBy,
            background: true,
            conversation_already_terminal: true,
          });
        }
        return false;
      }
      await this.#store.updateConversation(intent.conversationId, {
        status,
        outcomeAction: intent.action,
        outcomeVerifiedAt: now,
        pending: null,
        needsOps: false,
        reminderDueAt: null,
        handoffDueAt: null,
        ...(intent.action === "prepaid"
          ? {
              paymentState: "prepaid",
              paymentConfirmedAt: now,
              paymentConfirmationSource: confirmationSourceFor(result.verifiedBy),
              paymentLastCheckedAt: now,
              paymentNextCheckAt: null,
              ...(result.paymentLink === null ? {} : { paymentLink: result.paymentLink }),
            }
          : {}),
      });
      if (intent.action === "prepaid") {
        await this.#store.addTimeline(intent.conversationId, "payment_confirmed", {
          state: "prepaid",
          source: confirmationSourceFor(result.verifiedBy),
          background: true,
        });
      }
      await this.#store.addTimeline(intent.conversationId, "write_confirmed", {
        action: intent.action,
        verified_by: result.verifiedBy,
        background: true,
      });
      return true;
    });
  }

  async #applyRecoveredPaymentPending(
    intent: WriteIntentRecord,
    result: Extract<WriteResult, { readonly kind: "payment_pending" }>,
    now: Date,
  ): Promise<void> {
    await this.#withLock(intent.conversationId, async () => {
      const current = await this.#store.getConversation(intent.conversationId);
      if (current === null || isTerminalOutcome(current.status)) return;
      if (
        current.status === "payment_pending" &&
        (result.paymentLink === null || current.paymentLinkSentAt !== null)
      ) {
        return;
      }
      const reply = renderPrepaidPending(current.language, result.paymentLink);
      await this.#store.updateConversation(intent.conversationId, {
        ...this.#pendingPaymentPatch(
          current,
          now,
          "prepaid_pending",
          result.paymentLink,
          true,
        ),
        lastMessageAt: now,
      });
      await this.#store.addMessage(intent.conversationId, "agent", reply, "payment_pending");
      await this.#store.addCost(
        intent.conversationId,
        "outbound_message",
        this.#config.outboundMessageCostInr,
        "payment_pending",
      );
      await this.#store.addTimeline(intent.conversationId, "payment_pending", {
        action: "prepaid",
        verified_by: result.verifiedBy,
        payment_link_present: result.paymentLink !== null,
        background: true,
      });
    });
  }

  async #recordRecoveredConflict(
    intent: WriteIntentRecord,
    result: Extract<WriteResult, { readonly kind: "conflict" }>,
  ): Promise<void> {
    await this.#withLock(intent.conversationId, async () => {
      const current = await this.#store.getConversation(intent.conversationId);
      if (current === null || isTerminalOutcome(current.status)) return;
      await this.#store.updateConversation(intent.conversationId, {
        status: "needs_ops",
        needsOps: true,
        pending: null,
        reminderDueAt: null,
        handoffDueAt: null,
      });
      await this.#store.addTimeline(intent.conversationId, "write_conflict", {
        action: intent.action,
        code: result.code,
        background: true,
      });
    });
  }

  async #recordRecoveredFailure(
    intent: WriteIntentRecord,
    result: Extract<WriteResult, { readonly kind: "failed" }>,
  ): Promise<void> {
    await this.#withLock(intent.conversationId, async () => {
      const current = await this.#store.getConversation(intent.conversationId);
      if (current === null) return;
      if (!isTerminalOutcome(current.status)) {
        await this.#store.updateConversation(intent.conversationId, {
          status: "needs_ops",
          needsOps: true,
          pending: null,
          reminderDueAt: null,
          handoffDueAt: null,
        });
      }
      await this.#store.addTimeline(intent.conversationId, "write_failed", {
        action: intent.action,
        code: result.code,
        background: true,
      });
    });
  }

  async sendReminderIfDue(conversationId: string, now = new Date()): Promise<boolean> {
    return this.#withLock(conversationId, async () => {
      const conversation = await this.#store.getConversation(conversationId);
      if (
        conversation === null ||
        conversation.status !== "open" ||
        conversation.takeover ||
        conversation.reminderSentAt !== null ||
        conversation.reminderDueAt === null ||
        conversation.reminderDueAt.getTime() > now.getTime()
      ) {
        return false;
      }
      const text = renderReminder(conversation.language);
      await this.#store.addMessage(conversationId, "agent", text, "reminder");
      await this.#store.addCost(
        conversationId,
        "outbound_message",
        this.#config.outboundMessageCostInr,
        "reminder",
      );
      await this.#store.addTimeline(conversationId, "reminder_sent", {
        reminder_number: 1,
      });
      await this.#store.updateConversation(conversationId, {
        reminderSentAt: now,
        reminderDueAt: null,
        handoffDueAt: new Date(now.getTime() + this.#config.handoffDelayMs),
        lastMessageAt: now,
      });
      await this.#deliverReminder(conversationId, conversation.customerPhone, text);
      return true;
    });
  }

  async #deliverReminder(conversationId: string, toE164: string, body: string): Promise<void> {
    if (this.#whatsapp === null) {
      if (this.#config.whatsappEnabled) {
        await this.#store.addTimeline(conversationId, "reminder_failed", {
          code: "WHATSAPP_SENDER_NOT_CONFIGURED",
          http_status: null,
        });
      }
      return;
    }
    try {
      const result = await this.#whatsapp.send({ toE164, body });
      if (result.kind === "sent") {
        await this.#store.addTimeline(conversationId, "reminder_delivered", {
          message_sid: result.messageSid,
          parts: result.parts,
        });
      } else {
        await this.#store.addTimeline(conversationId, "reminder_failed", {
          code: result.code,
          http_status: result.httpStatus,
        });
      }
    } catch {
      await this.#store.addTimeline(conversationId, "reminder_failed", {
        code: "WHATSAPP_SENDER_ERROR",
        http_status: null,
      });
    }
  }

  async escalateHandoffIfDue(conversationId: string, now = new Date()): Promise<boolean> {
    return this.#withLock(conversationId, async () => {
      const conversation = await this.#store.getConversation(conversationId);
      if (
        conversation === null ||
        conversation.status !== "open" ||
        conversation.takeover ||
        conversation.reminderSentAt === null ||
        conversation.handoffDueAt === null ||
        conversation.handoffDueAt.getTime() > now.getTime()
      ) {
        return false;
      }

      if (this.#voice === null) {
        return this.#escalateNoReply(conversationId, "no_response_after_reminder");
      }
      if (conversation.voiceCalledAt !== null) {
        return this.#escalateNoReply(conversationId, "no_response_after_voice_followup");
      }
      if (
        conversation.lastUserAt !== null &&
        conversation.lastUserAt.getTime() > conversation.reminderSentAt.getTime()
      ) {
        return false;
      }

      const to = normalizeIndianPhone(conversation.customerPhone);
      if (to === null) {
        await this.#store.addTimeline(conversationId, "voice_call_skipped", {
          reason: "invalid_phone",
        });
        return this.#escalateNoReply(conversationId, "voice_unavailable");
      }

      const quietStart = this.#config.voiceQuietStartHour;
      const quietEnd = this.#config.voiceQuietEndHour;
      if (isVoiceQuietHour(now, quietStart, quietEnd)) {
        await this.#store.addTimeline(conversationId, "voice_call_skipped", {
          reason: "quiet_hours",
        });
        return this.#escalateNoReply(conversationId, "voice_skipped_quiet_hours");
      }

      let result: VoiceCallResult;
      try {
        result = await this.#voice.call({
          to,
          language: conversation.language,
          text: renderVoiceReminder(conversation.language),
        });
      } catch {
        result = { kind: "failed", code: "VOICE_CALLER_ERROR", httpStatus: null };
      }

      if (result.kind === "failed") {
        await this.#store.addTimeline(conversationId, "voice_call_failed", {
          code: result.code,
          http_status: result.httpStatus,
        });
        return this.#escalateNoReply(conversationId, "voice_failed");
      }

      await this.#store.addTimeline(conversationId, "voice_call", {
        call_sid: result.callSid,
        language: conversation.language,
      });
      await this.#store.updateConversation(conversationId, {
        voiceCalledAt: now,
        handoffDueAt: new Date(now.getTime() + this.#config.voiceFollowupDelayMs),
      });
      await this.#store.addCost(
        conversationId,
        "voice_call",
        this.#config.voiceCallCostInr,
        "voice follow-up",
      );
      return false;
    });
  }

  async #escalateNoReply(conversationId: string, reason: string): Promise<true> {
    await this.#store.updateConversation(conversationId, {
      status: "needs_ops",
      needsOps: true,
      handoffDueAt: null,
      reminderDueAt: null,
    });
    await this.#store.addTimeline(conversationId, "ops_handoff", { reason });
    return true;
  }

  async #withLock<T>(conversationId: string, work: () => Promise<T>): Promise<T> {
    const client = await this.#store.pool.connect();
    let locked = false;
    try {
      await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [conversationId]);
      locked = true;
      return await work();
    } finally {
      if (locked) {
        try {
          await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [conversationId]);
        } catch (error) {
          if (!(error instanceof Error)) throw error;
        }
      }
      client.release();
    }
  }

  #apiKey(conversation: ConversationRecord): string {
    return decryptSecret(conversation.tmsKeyEnc, this.#config.appSecret);
  }

  #isStoredCodEligible(conversation: ConversationRecord): boolean {
    return isCodPayment(storedPaymentState(conversation));
  }

  async #checkPayment(conversation: ConversationRecord): Promise<PaymentCheck> {
    try {
      const shipment: Shipment = await this.#tms.getShipment(
        this.#apiKey(conversation),
        conversation.awb,
      );
      return {
        ok: true,
        state: normalizePaymentState(shipment.payment_mode),
        paymentLink: safePaymentLink(shipment.payment_link) ?? conversation.paymentLink,
        response: {
          awb: shipment.awb,
          status: shipment.status,
          ...(shipment.payment_mode === undefined ? {} : { payment_mode: shipment.payment_mode }),
          ...(shipment.payment_link === undefined ? {} : { payment_link: shipment.payment_link }),
          ...(shipment.opted_out === undefined ? {} : { opted_out: shipment.opted_out }),
        },
      };
    } catch (error) {
      return {
        ok: false,
        errorName: error instanceof Error ? error.name : "UnknownError",
      };
    }
  }

  async #confirmPendingPrepaidIntents(
    conversationId: string,
    now: Date,
    response: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    const intents = await this.#store.listWriteIntents(conversationId);
    for (const intent of intents) {
      if (intent.action !== "prepaid" || intent.state !== "payment_pending") continue;
      await this.#store.updateWriteIntent(intent.id, {
        state: "confirmed",
        errorCode: null,
        errorMessage: null,
        response,
        nextRetryAt: null,
        confirmedAt: now,
      });
    }
  }

  async #failPendingPrepaidIntents(
    conversationId: string,
    errorCode: string,
    errorMessage: string,
  ): Promise<void> {
    const intents = await this.#store.listWriteIntents(conversationId);
    for (const intent of intents) {
      if (intent.action !== "prepaid" || intent.state !== "payment_pending") continue;
      await this.#store.updateWriteIntent(intent.id, {
        state: "failed",
        errorCode,
        errorMessage,
        nextRetryAt: null,
      });
    }
  }

  #confirmedPaymentPatch(
    conversation: ConversationRecord,
    now: Date,
    source: PaymentConfirmationSource,
    paymentLink: string | null,
  ): ConversationPatch {
    return {
      status: "rescued",
      outcomeAction: "prepaid",
      outcomeVerifiedAt: now,
      pending: null,
      needsOps: false,
      paymentState: "prepaid",
      paymentConfirmedAt: now,
      paymentConfirmationSource: source,
      paymentLastCheckedAt: now,
      paymentNextCheckAt: null,
      ...(paymentLink === null ? {} : { paymentLink }),
      reminderDueAt: null,
      handoffDueAt: null,
    };
  }

  #pendingPaymentPatch(
    conversation: ConversationRecord,
    now: Date,
    state: PaymentState,
    paymentLink: string | null,
    markLinkSent: boolean,
  ): ConversationPatch {
    const nextCheckAt = new Date(now.getTime() + this.#config.paymentRecheckDelayMs);
    const resolvedLink = paymentLink ?? conversation.paymentLink;
    return {
      status: "payment_pending",
      pending: null,
      needsOps: false,
      paymentState: state,
      paymentLink: resolvedLink,
      paymentLinkSentAt:
        markLinkSent && resolvedLink !== null
          ? (conversation.paymentLinkSentAt ?? now)
          : conversation.paymentLinkSentAt,
      paymentLastCheckedAt: now,
      paymentNextCheckAt: nextCheckAt,
      reminderDueAt: null,
      handoffDueAt: null,
    };
  }

  async #recheckPaymentFromMessage(
    conversation: ConversationRecord,
    language: Language,
    now: Date,
    llmEvent: TimelineEventInput | null,
    intentEvent: TimelineEventInput,
  ): Promise<ProcessOutcome> {
    const check = await this.#checkPayment(conversation);
    const baseEvents: TimelineEventInput[] = [
      ...(llmEvent !== null ? [llmEvent] : []),
      intentEvent,
    ];
    if (!check.ok) {
      const code = "PAYMENT_RECONCILE_UNAVAILABLE";
      await this.#failPendingPrepaidIntents(
        conversation.id,
        code,
        "Could not verify payment status during customer-requested payment recheck",
      );
      return this.#finish(
        conversation,
        {
          status: "needs_ops",
          needsOps: true,
          pending: null,
          paymentLastCheckedAt: now,
        },
        renderPrepaidFailed(language),
        "write_failed",
        now,
        [
          ...baseEvents,
          { eventType: "payment_recheck_failed", detail: { error_name: check.errorName, code } },
        ],
        language,
      );
    }
    if (check.state === "prepaid") {
      const outcome = await this.#finish(
        conversation,
        this.#confirmedPaymentPatch(conversation, now, "tms_get_reconciliation", check.paymentLink),
        renderPrepaidConfirmed(language),
        "payment_confirmed",
        now,
        [
          ...baseEvents,
          { eventType: "payment_confirmed", detail: { state: check.state, source: "tms_get_reconciliation" } },
        ],
        language,
      );
      await this.#confirmPendingPrepaidIntents(conversation.id, now, check.response);
      return outcome;
    }
    if (check.state === "prepaid_pending") {
      return this.#finish(
        conversation,
        this.#pendingPaymentPatch(conversation, now, check.state, check.paymentLink, true),
        renderPrepaidPending(language, check.paymentLink),
        "payment_pending",
        now,
        [...baseEvents, { eventType: "payment_recheck", detail: { state: check.state } }],
        language,
      );
    }
    const code = check.state === "cod" ? "PAYMENT_NOT_CONFIRMED" : "PAYMENT_MODE_NOT_COD";
    await this.#failPendingPrepaidIntents(
      conversation.id,
      code,
      check.state === "cod"
        ? "Shipment remains COD; payment was not confirmed"
        : "Shipment payment mode is not eligible for prepaid confirmation",
    );
    return this.#finish(
      conversation,
      {
        status: "needs_ops",
        needsOps: true,
        pending: null,
        paymentState: check.state,
        paymentLastCheckedAt: now,
      },
      renderPrepaidFailed(language),
      "write_failed",
      now,
      [
        ...baseEvents,
        { eventType: "payment_recheck_failed", detail: { state: check.state, code } },
      ],
      language,
    );
  }

  async #receiveLocked(
    conversationId: string,
    text: string,
    channel: InboundMessageChannel,
  ): Promise<ProcessOutcome> {
    let conversation = await this.#store.getConversation(conversationId);
    if (conversation === null) throw new NotFoundError("Conversation not found");

    const brand = await this.#store.getBrandConfig(conversation.brand, conversation.brand);
    const now = new Date();
    const todayIso = istTodayIso(now);
    const history = await this.#store.listMessages(conversationId);

    await this.#store.addMessage(conversationId, "customer", text, "chat", { channel });
    conversation =
      (await this.#store.updateConversation(conversationId, {
        lastUserAt: now,
        lastMessageAt: now,
        reminderDueAt: null,
        handoffDueAt: null,
      })) ?? conversation;

    if (
      conversation.status === "opted_out" ||
      conversation.status === "closed" ||
      conversation.status === "rescued" ||
      conversation.status === "rto" ||
      conversation.takeover
    ) {
      return { conversation, replies: [] };
    }

    const baseLanguage = brand.languages.includes(conversation.language)
      ? conversation.language
      : (brand.languages[0] ?? conversation.language);

    if (this.#semantic === null) {
      return this.#failClosed(conversation, baseLanguage, now, null);
    }

    let outcome: SemanticOutcome;
    try {
      outcome = await this.#semantic.interpret({
        conversationId: conversation.id,
        text,
        todayIso,
        language: baseLanguage,
        allowedLanguages: brand.languages,
        pendingAction: conversation.pending?.action ?? null,
        pendingStage: conversation.pending?.stage ?? null,
        pendingContext: pendingContextFor(conversation.pending),
        customerName: conversation.customerName,
        recentMessages: historyTurns(history),
      });
    } catch (error) {
      outcome = {
        kind: "error",
        errorName: error instanceof Error ? error.name : "UnknownError",
        httpStatus: null,
      };
    }

    let llmEvent: TimelineEventInput | null = null;
    let classification: MessageClassification;
    let language = baseLanguage;
    let disruptions: readonly DisruptionHint[] = [];

    if (outcome.kind === "classified") {
      const interpretation = outcome.interpretation;
      classification = interpretation.classification;
      language = languageForTurn(baseLanguage, interpretation.language, brand.languages);
      disruptions = interpretation.disruptions;
      llmEvent = interpretationEvent(interpretation);
      await this.#store.addCost(
        conversation.id,
        "llm_inference",
        interpretation.costInr,
        `${interpretation.model}:${interpretation.totalTokens}tok`,
      );
    } else if (outcome.kind === "skipped") {
      llmEvent = skippedEvent(outcome.reason, outcome.reasons);
      if (isUnavailableOutcome(outcome)) {
        return this.#failClosed(conversation, baseLanguage, now, llmEvent);
      }
      classification = unknownClassification();
    } else {
      llmEvent = errorEvent(outcome.errorName, outcome.httpStatus);
      return this.#failClosed(conversation, baseLanguage, now, llmEvent);
    }

    const intentEvent: TimelineEventInput = {
      eventType: "intent_detected",
      detail: { kind: classification.kind },
    };

    if (classification.kind === "opt_out") {
      return this.#handleOptOut(conversation, language, now, llmEvent);
    }

    if (classification.kind === "abuse") {
      await this.#failPendingPrepaidIntents(
        conversation.id,
        "CONVERSATION_CLOSED",
        "Prepaid confirmation stopped because the conversation was closed for abuse",
      );
      const patch: ConversationPatch = {
        status: isTerminalOutcome(conversation.status) ? conversation.status : "closed",
        pending: null,
        needsOps: false,
        paymentNextCheckAt: null,
      };
      return this.#finish(
        conversation,
        patch,
        renderCloseAbuse(language),
        "abuse_closure",
        now,
        [
          ...(llmEvent !== null ? [llmEvent] : []),
          intentEvent,
          { eventType: "abuse_closure", detail: null },
        ],
        language,
      );
    }

    if (conversation.status === "payment_pending") {
      return this.#recheckPaymentFromMessage(
        conversation,
        language,
        now,
        llmEvent,
        intentEvent,
      );
    }

    if (conversation.status === "needs_ops") {
      return this.#finish(
        conversation,
        { needsOps: true, status: "needs_ops" },
        null,
        "needs_ops",
        now,
        [
          ...(llmEvent !== null ? [llmEvent] : []),
          intentEvent,
          { eventType: "customer_waiting_for_ops", detail: null },
        ],
        language,
      );
    }

    const flow = await this.#processFlow(
      conversation,
      brand,
      classification,
      language,
      todayIso,
      now,
      disruptions,
    );
    return this.#finish(
      conversation,
      flow.patch,
      flow.reply,
      flow.messageKind,
      now,
      [
        ...(llmEvent !== null ? [llmEvent] : []),
        intentEvent,
        ...flow.events,
      ],
      language,
    );
  }

  async #failClosed(
    conversation: ConversationRecord,
    language: Language,
    now: Date,
    llmEvent: TimelineEventInput | null,
  ): Promise<ProcessOutcome> {
    const alreadyNeedsOps = conversation.status === "needs_ops";
    const events: TimelineEventInput[] = [];
    if (llmEvent !== null) events.push(llmEvent);
    events.push({
      eventType: "assistant_unavailable",
      detail: { already_needs_ops: alreadyNeedsOps, replied: !alreadyNeedsOps },
    });
    if (alreadyNeedsOps) {
      events.push({ eventType: "customer_waiting_for_ops", detail: null });
    }
    if (conversation.status === "payment_pending") {
      await this.#failPendingPrepaidIntents(
        conversation.id,
        "PAYMENT_RECONCILE_UNAVAILABLE",
        "Payment confirmation could not continue because the assistant was unavailable",
      );
    }
    return this.#finish(
      conversation,
      { status: "needs_ops", needsOps: true },
      alreadyNeedsOps ? null : renderAssistantUnavailable(language),
      alreadyNeedsOps ? "needs_ops" : "assistant_unavailable",
      now,
      events,
      language,
    );
  }

  async #finish(
    conversation: ConversationRecord,
    patch: ConversationPatch,
    reply: string | null,
    messageKind: string,
    now: Date,
    events: readonly TimelineEventInput[],
    language: Language,
  ): Promise<ProcessOutcome> {
    const extra: { -readonly [K in keyof ConversationPatch]: ConversationPatch[K] } = { ...patch };
    extra.language = language;
    const finalStatus = patch.status ?? conversation.status;
    const finalReminderSentAt =
      patch.reminderSentAt !== undefined ? patch.reminderSentAt : conversation.reminderSentAt;

    if (finalStatus === "needs_ops" || isTerminalOutcome(finalStatus)) {
      extra.reminderDueAt = null;
      extra.handoffDueAt = null;
      extra.paymentNextCheckAt = null;
    } else if (finalStatus === "payment_pending") {
      extra.reminderDueAt = null;
      extra.handoffDueAt = null;
      if (reply !== null) extra.lastMessageAt = now;
    } else if (reply !== null) {
      extra.lastMessageAt = now;
      if (finalReminderSentAt === null) {
        if (patch.reminderDueAt === undefined) {
          extra.reminderDueAt = new Date(now.getTime() + this.#config.reminderDelayMs);
        }
        if (patch.handoffDueAt === undefined) extra.handoffDueAt = null;
      } else {
        if (patch.reminderDueAt === undefined) extra.reminderDueAt = null;
        if (patch.handoffDueAt === undefined) {
          extra.handoffDueAt = new Date(now.getTime() + this.#config.handoffDelayMs);
        }
      }
    }

    const updated = await this.#store.updateConversation(conversation.id, extra);
    if (updated === null) throw new NotFoundError("Conversation not found");

    if (reply !== null) {
      const sender: MessageSender = "agent";
      await this.#store.addMessage(conversation.id, sender, reply, messageKind);
      await this.#store.addCost(
        conversation.id,
        "outbound_message",
        this.#config.outboundMessageCostInr,
        messageKind,
      );
    }
    for (const event of events) {
      await this.#store.addTimeline(conversation.id, event.eventType, event.detail);
    }
    return { conversation: updated, replies: reply === null ? [] : [reply] };
  }

  async #handleOptOut(
    conversation: ConversationRecord,
    language: Language,
    now: Date,
    llmEvent: TimelineEventInput | null = null,
  ): Promise<ProcessOutcome> {
    const result = await this.#writeback.execute({
      conversationId: conversation.id,
      awb: conversation.awb,
      apiKey: this.#apiKey(conversation),
      action: "opt_out",
      payload: {},
    });
    const verified = result.kind === "success";
    await this.#failPendingPrepaidIntents(
      conversation.id,
      "CONVERSATION_TERMINAL",
      "Prepaid confirmation stopped because the customer opted out",
    );
    const code =
      result.kind === "success"
        ? "CONFIRMED"
        : result.kind === "conflict"
          ? result.code
          : result.code;
    return this.#finish(
      conversation,
      {
        status: "opted_out",
        outcomeAction: "opt_out",
        pending: null,
        needsOps: !verified,
        outcomeVerifiedAt: verified ? now : null,
      },
      renderOptoutConfirmed(language),
      "opt_out",
      now,
      [
        ...(llmEvent !== null ? [llmEvent] : []),
        { eventType: "intent_detected", detail: { kind: "opt_out" } },
        {
          eventType: "opt_out_recorded",
          detail: { tms_result: result.kind, code, verified },
        },
      ],
      language,
    );
  }

  #cancelPending(
    conversation: ConversationRecord,
    language: Language,
    pending: PendingAction,
    now: Date,
  ): FlowResult {
    void conversation;
    void now;
    return {
      patch: { pending: null, status: "open", needsOps: false },
      reply: renderCancelPending(language),
      messageKind: "cancel_pending",
      events: [{ eventType: "pending_cancelled", detail: { action: pending.action } }],
    };
  }

  async #processFlow(
    conversation: ConversationRecord,
    brand: { readonly allowedActions: readonly string[] },
    classification: MessageClassification,
    language: Language,
    todayIso: string,
    now: Date,
    disruptions: readonly DisruptionHint[],
  ): Promise<FlowResult> {
    const pending = conversation.pending;
    if (pending === null) {
      return this.#handleFresh(
        conversation,
        brand,
        classification,
        language,
        todayIso,
        now,
        disruptions,
      );
    }
    if (pending.action === "reattempt") {
      return this.#handlePendingRetry(
        conversation,
        brand,
        pending,
        classification,
        language,
        todayIso,
        now,
        disruptions,
      );
    }
    if (pending.action === "address_update") {
      return this.#handlePendingAddress(
        conversation,
        brand,
        pending,
        classification,
        language,
        todayIso,
        now,
        disruptions,
      );
    }
    if (pending.action === "prepaid") {
      if (classification.kind === "affirmative") {
        return this.#executePrepaid(conversation, brand, language, now);
      }
      if (classification.kind === "negative") {
        return this.#cancelPending(conversation, language, pending, now);
      }
      return this.#handleFresh(
        conversation,
        brand,
        classification,
        language,
        todayIso,
        now,
        disruptions,
      );
    }
    // pending.action === "rto"
    if (classification.kind === "affirmative") {
      return this.#executeRto(conversation, brand, language, now);
    }
    if (classification.kind === "negative") {
      return this.#cancelPending(conversation, language, pending, now);
    }
    return this.#handleFresh(
      conversation,
      brand,
      classification,
      language,
      todayIso,
      now,
      disruptions,
    );
  }

  async #handleFresh(
    conversation: ConversationRecord,
    brand: { readonly allowedActions: readonly string[] },
    classification: MessageClassification,
    language: Language,
    todayIso: string,
    now: Date,
    disruptions: readonly DisruptionHint[],
  ): Promise<FlowResult> {
    switch (classification.kind) {
      case "redirect":
        return this.#simpleFlow(renderRedirect(language), "redirect");
      case "no_promise":
        return this.#simpleFlow(renderNoPromise(language), "no_promise");
      case "prepaid": {
        if (!isAllowed(brand, "prepaid")) {
          return this.#simpleFlow(renderNotAllowed(language), "not_allowed");
        }
        if (!this.#isStoredCodEligible(conversation)) {
          return {
            patch: { pending: null, status: "open", needsOps: false },
            reply: renderPrepaidIneligible(language),
            messageKind: "prepaid_ineligible",
            events: [
              {
                eventType: "prepaid_offer_rejected",
                detail: { reason: "stored_payment_not_cod" },
              },
            ],
          };
        }
        const pending: PendingAction = {
          action: "prepaid",
          stage: "confirming",
          data: emptyPendingData(),
        };
        return {
          patch: { pending, status: "open", needsOps: false },
          reply: renderConfirmPrepaid(language),
          messageKind: "prepaid_confirm",
          events: [],
        };
      }
      case "rto": {
        if (!isAllowed(brand, "rto")) {
          return this.#simpleFlow(renderNotAllowed(language), "not_allowed");
        }
        const pending: PendingAction = {
          action: "rto",
          stage: "confirming",
          data: emptyPendingData(),
        };
        return {
          patch: { pending, status: "open", needsOps: false },
          reply: renderConfirmRto(language),
          messageKind: "rto_confirm",
          events: [],
        };
      }
      case "address": {
        if (!isAllowed(brand, "address_update")) {
          return this.#simpleFlow(renderNotAllowed(language), "not_allowed");
        }
        const base = emptyPendingData();
        const data = mergeAddressData(base, classification.address);
        if (!hasAddressInput(classification.address)) {
          return {
            patch: {
              pending: { action: "address_update", stage: "collecting", data: base },
              status: "open",
              needsOps: false,
            },
            reply: renderAskAddress(language, ["line1", "landmark", "pincode"]),
            messageKind: "address_collect",
            events: [],
          };
        }
        const advanced = await this.#advanceAddress(
          conversation,
          language,
          data,
          false,
        );
        return this.#addressFlowResult(language, advanced);
      }
      case "reattempt": {
        if (!isAllowed(brand, "reattempt")) {
          return this.#simpleFlow(renderNotAllowed(language), "not_allowed");
        }
        const advanced = advanceRetryForToday(
          emptyPendingData(),
          classification.retry,
          language,
          todayIso,
        );
        const checked = await this.#advanceRetryWithReality(
          conversation,
          advanced,
          language,
          todayIso,
          disruptions,
        );
        return {
          patch: { pending: checked.advanced.pending, status: "open", needsOps: false },
          reply: checked.advanced.reply,
          messageKind: checked.disrupted ? "retry_reality" : "retry_prompt",
          events: checked.events,
        };
      }
      case "affirmative":
      case "negative":
        return this.#simpleFlow(renderNeedAction(language), "need_action");
      default:
        return this.#simpleFlow(renderFallback(language), "fallback");
    }
    void now;
  }

  #simpleFlow(reply: string, messageKind: string): FlowResult {
    return {
      patch: { pending: null, status: "open", needsOps: false },
      reply,
      messageKind,
      events: [],
    };
  }

  async #handlePendingRetry(
    conversation: ConversationRecord,
    brand: { readonly allowedActions: readonly string[] },
    pending: PendingAction,
    classification: MessageClassification,
    language: Language,
    todayIso: string,
    now: Date,
    disruptions: readonly DisruptionHint[],
  ): Promise<FlowResult> {
    const parsed = classification.retry;
    const hasNew =
      parsed.dayIssue !== null || parsed.dayOffset !== null || parsed.slot !== null;

    if (!hasNew) {
      if (pending.stage === "confirming") {
        if (classification.kind === "affirmative") {
          return this.#executeRetry(
            conversation,
            brand,
            language,
            pending.data,
            todayIso,
            now,
            disruptions,
          );
        }
        if (classification.kind === "negative") {
          return this.#cancelPending(conversation, language, pending, now);
        }
        if (
          classification.kind === "redirect" ||
          classification.kind === "no_promise" ||
          classification.kind === "prepaid" ||
          classification.kind === "rto" ||
          classification.kind === "address"
        ) {
          return this.#handleFresh(
            conversation,
            brand,
            classification,
            language,
            todayIso,
            now,
            disruptions,
          );
        }
        const when = retryWhenFromData(pending.data, todayIso);
        if (when !== null) {
          const checked = await this.#advanceRetryWithReality(
            conversation,
            { pending, reply: renderConfirmRetry(language, when) },
            language,
            todayIso,
            disruptions,
          );
          return {
            patch: { pending: checked.advanced.pending, status: "open", needsOps: false },
            reply: checked.advanced.reply,
            messageKind: checked.disrupted ? "retry_reality" : "retry_confirm",
            events: checked.events,
          };
        }
      } else {
        if (classification.kind === "negative") {
          return this.#cancelPending(conversation, language, pending, now);
        }
        if (
          classification.kind === "redirect" ||
          classification.kind === "no_promise" ||
          classification.kind === "prepaid" ||
          classification.kind === "rto" ||
          classification.kind === "address"
        ) {
          return this.#handleFresh(
            conversation,
            brand,
            classification,
            language,
            todayIso,
            now,
            disruptions,
          );
        }
      }
    }

    const advanced = advanceRetryForToday(pending.data, parsed, language, todayIso);
    const checked = await this.#advanceRetryWithReality(
      conversation,
      advanced,
      language,
      todayIso,
      disruptions,
    );
    return {
      patch: { pending: checked.advanced.pending, status: "open", needsOps: false },
      reply: checked.advanced.reply,
      messageKind: checked.disrupted ? "retry_reality" : "retry_prompt",
      events: checked.events,
    };
  }

  async #handlePendingAddress(
    conversation: ConversationRecord,
    brand: { readonly allowedActions: readonly string[] },
    pending: PendingAction,
    classification: MessageClassification,
    language: Language,
    todayIso: string,
    now: Date,
    disruptions: readonly DisruptionHint[],
  ): Promise<FlowResult> {
    const hasNew = hasAddressInput(classification.address);

    if (!hasNew) {
      if (pending.stage === "confirming" && classification.kind === "affirmative") {
        return this.#executeAddress(conversation, brand, language, pending.data, todayIso, now);
      }
      if (classification.kind === "negative") {
        return this.#cancelPending(conversation, language, pending, now);
      }
      if (
        classification.kind === "redirect" ||
        classification.kind === "no_promise" ||
        classification.kind === "prepaid" ||
        classification.kind === "rto" ||
        classification.kind === "reattempt"
      ) {
        return this.#handleFresh(
          conversation,
          brand,
          classification,
          language,
          todayIso,
          now,
          disruptions,
        );
      }
      const missing = addressMissing(pending.data);
      if (missing.length === 0) {
        return {
          patch: { pending, status: "open", needsOps: false },
          reply: renderConfirmAddress(language, {
            line1: pending.data.line1 ?? "",
            landmark: pending.data.landmark ?? "",
            pincode: pending.data.pincode ?? "",
          }),
          messageKind: "address_confirm",
          events: [],
        };
      }
      return {
        patch: { pending, status: "open", needsOps: false },
        reply: renderAskAddress(language, missing),
        messageKind: "address_collect",
        events: [],
      };
    }

    const data = mergeAddressData(pending.data, classification.address);
    const advanced = await this.#advanceAddress(conversation, language, data, true);
    return this.#addressFlowResult(language, advanced);
  }

  async #advanceRetryWithReality(
    conversation: ConversationRecord,
    advanced: RetryAdvance,
    language: Language,
    todayIso: string,
    disruptions: readonly DisruptionHint[],
  ): Promise<RetryRealityAdvance> {
    const pending = advanced.pending;
    if (pending.action !== "reattempt" || pending.stage !== "confirming") {
      return { advanced, events: [], disrupted: false };
    }
    const when = retryWhenFromData(pending.data, todayIso);
    if (when === null) return { advanced, events: [], disrupted: false };
    const verdict = await this.#checkReality(when.dateIso, conversation.addressCity, disruptions);
    if (verdict === null) return { advanced, events: [], disrupted: false };
    const events: readonly TimelineEventInput[] = [realityEvent(verdict)];
    if (verdict.status !== "disrupted") return { advanced, events, disrupted: false };
    const disruptedPending = pendingRetry({ ...pending.data, dayOffset: null }, "collecting");
    return {
      advanced: {
        pending: disruptedPending,
        reply: renderRetryReality(language, when, verdict),
      },
      events,
      disrupted: true,
    };
  }

  async #checkReality(
    dateIso: string,
    city: string | null,
    hints: readonly DisruptionHint[],
  ): Promise<RealityVerdict | null> {
    if (this.#reality === null) return null;
    try {
      return await this.#reality.check({ dateIso, city, hints });
    } catch {
      return { status: "unknown", source: "none", kind: null, dateIso, city, label: null };
    }
  }

  #addressFlowResult(language: Language, advanced: AddressAdvance): FlowResult {
    void language;
    if (advanced.needsOps) {
      return {
        patch: {
          pending: advanced.pending,
          status: "needs_ops",
          needsOps: true,
        },
        reply: advanced.reply,
        messageKind: "needs_ops",
        events: [{ eventType: "pincode_check_unavailable", detail: null }],
      };
    }
    return {
      patch: { pending: advanced.pending, status: "open", needsOps: false },
      reply: advanced.reply,
      messageKind: "address_confirm",
      events: [],
    };
  }

  async #advanceAddress(
    conversation: ConversationRecord,
    language: Language,
    data: PendingData,
    justUpdated: boolean,
  ): Promise<AddressAdvance> {
    void justUpdated;
    if (data.pincode !== null && data.pincode !== "" && !isSixDigitPincode(data.pincode)) {
      return {
        pending: {
          action: "address_update",
          stage: "collecting",
          data: { ...data, pincode: null },
        },
        reply: renderInvalidPincode(language, data.pincode),
        needsOps: false,
      };
    }
    const missing = addressMissing(data);
    if (missing.length > 0) {
      return {
        pending: {
          action: "address_update",
          stage: "collecting",
          data,
        },
        reply: renderAskAddress(language, missing),
        needsOps: false,
      };
    }
    try {
      const pincode = await this.#tms.getPincode(this.#apiKey(conversation), data.pincode ?? "");
      if (!pincode.valid || !pincode.serviceable) {
        return {
          pending: {
            action: "address_update",
            stage: "collecting",
            data: { ...data, pincode: null },
          },
          reply: renderUnserviceablePincode(language, data.pincode ?? ""),
          needsOps: false,
        };
      }
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return {
        pending: { action: "address_update", stage: "collecting", data },
        reply: renderPincodeUnavailable(language),
        needsOps: true,
      };
    }
    return {
      pending: {
        action: "address_update",
        stage: "confirming",
        data,
      },
      reply: renderConfirmAddress(language, {
        line1: data.line1 ?? "",
        landmark: data.landmark ?? "",
        pincode: data.pincode ?? "",
      }),
      needsOps: false,
    };
  }

  async #executeRetry(
    conversation: ConversationRecord,
    brand: { readonly allowedActions: readonly string[] },
    language: Language,
    data: PendingData,
    todayIso: string,
    now: Date,
    disruptions: readonly DisruptionHint[],
  ): Promise<FlowResult> {
    if (!isAllowed(brand, "reattempt")) {
      return this.#simpleFlow(renderNotAllowed(language), "not_allowed");
    }
    const when = retryWhenFromData(data, todayIso);
    if (when === null) {
      const advanced = advanceRetryForToday(data, { dayOffset: null, slot: null, dayIssue: null }, language, todayIso);
      return {
        patch: { pending: advanced.pending, status: "open", needsOps: false },
        reply: advanced.reply,
        messageKind: "retry_prompt",
        events: [],
      };
    }
    const verdict = await this.#checkReality(when.dateIso, conversation.addressCity, disruptions);
    const realityEvents: readonly TimelineEventInput[] =
      verdict === null ? [] : [realityEvent(verdict)];
    if (verdict !== null && verdict.status === "disrupted") {
      return {
        patch: {
          pending: pendingRetry({ ...data, dayOffset: null }, "collecting"),
          status: "open",
          needsOps: false,
        },
        reply: renderRetryReality(language, when, verdict),
        messageKind: "retry_reality",
        events: realityEvents,
      };
    }
    const payload: WritePayload = {
      date: when.dateIso,
      slot: when.slot,
      note: "Customer confirmed via NDR chat",
    };
    const result = await this.#writeback.execute({
      conversationId: conversation.id,
      awb: conversation.awb,
      apiKey: this.#apiKey(conversation),
      action: "reattempt",
      payload,
    });
    const withReality = (flow: FlowResult): FlowResult =>
      realityEvents.length === 0
        ? flow
        : { ...flow, events: [...realityEvents, ...flow.events] };

    if (result.kind === "success") {
      return withReality({
        patch: {
          pending: null,
          status: "rescued",
          outcomeAction: "reattempt",
          outcomeVerifiedAt: now,
          needsOps: false,
        },
        reply: renderRetrySuccess(language, when),
        messageKind: "write_success",
        events: [
          {
            eventType: "write_confirmed",
            detail: { action: "reattempt", verified_by: result.verifiedBy },
          },
        ],
      });
    }
    if (result.kind === "failed") {
      if (result.code === "BAD_DATE") {
        return withReality({
          patch: {
            pending: pendingRetry({ ...data, dayOffset: null }, "collecting"),
            status: "open",
            needsOps: false,
          },
          reply: renderRetryIssue(language, "out_of_range"),
          messageKind: "write_failed",
          events: [{ eventType: "write_failed", detail: { action: "reattempt", code: result.code } }],
        });
      }
      if (result.code === "BAD_SLOT") {
        return withReality({
          patch: {
            pending: pendingRetry({ ...data, slot: null }, "collecting"),
            status: "open",
            needsOps: false,
          },
          reply: renderAskRetrySlot(language, when.dayOffset),
          messageKind: "write_failed",
          events: [{ eventType: "write_failed", detail: { action: "reattempt", code: result.code } }],
        });
      }
      return withReality({
        patch: {
          pending: pendingRetry(data, "collecting"),
          status: "open",
          needsOps: false,
        },
        reply: renderRetryFailed(language),
        messageKind: "write_failed",
        events: [{ eventType: "write_failed", detail: { action: "reattempt", code: result.code } }],
      });
    }
    if (result.kind === "conflict") {
      return withReality({
        patch: { pending: null, status: "needs_ops", needsOps: true },
        reply: renderRetryConflict(
          language,
          retryWhenFromNextAttempt(result.existingNextAttempt, todayIso),
        ),
        messageKind: "write_conflict",
        events: [{ eventType: "write_conflict", detail: { action: "reattempt", code: result.code } }],
      });
    }
    if (result.kind === "unknown") {
      return withReality({
        patch: { pending: null, status: "needs_ops", needsOps: true },
        reply: renderPendingVerification(language),
        messageKind: "write_unknown",
        events: [{ eventType: "write_unknown", detail: { action: "reattempt", code: result.code } }],
      });
    }
    return withReality({
      patch: { pending: null, status: "needs_ops", needsOps: true },
      reply: renderOpsFollowup(language),
      messageKind: "write_precheck_failed",
      events: [{ eventType: "write_precheck_failed", detail: { action: "reattempt", code: result.code } }],
    });
  }

  async #executeAddress(
    conversation: ConversationRecord,
    brand: { readonly allowedActions: readonly string[] },
    language: Language,
    data: PendingData,
    todayIso: string,
    now: Date,
  ): Promise<FlowResult> {
    if (!isAllowed(brand, "address_update")) {
      return this.#simpleFlow(renderNotAllowed(language), "not_allowed");
    }
    const missing = addressMissing(data);
    if (missing.length > 0) {
      return {
        patch: {
          pending: { action: "address_update", stage: "collecting", data },
          status: "open",
          needsOps: false,
        },
        reply: renderAskAddress(language, missing),
        messageKind: "address_collect",
        events: [],
      };
    }
    const payload: WritePayload = {
      line1: data.line1 ?? "",
      landmark: data.landmark ?? "",
      city: data.city ?? conversation.addressCity,
      pincode: data.pincode ?? "",
    };
    const result = await this.#writeback.execute({
      conversationId: conversation.id,
      awb: conversation.awb,
      apiKey: this.#apiKey(conversation),
      action: "address_update",
      payload,
    });
    if (result.kind === "success") {
      return {
        patch: {
          pending: null,
          status: "rescued",
          outcomeAction: "address_update",
          outcomeVerifiedAt: now,
          needsOps: false,
        },
        reply: renderAddressSuccess(language, {
          line1: payload.line1 ?? "",
          landmark: payload.landmark ?? "",
          pincode: payload.pincode ?? "",
        }),
        messageKind: "write_success",
        events: [
          {
            eventType: "write_confirmed",
            detail: { action: "address_update", verified_by: result.verifiedBy },
          },
        ],
      };
    }
    if (result.kind === "failed") {
      if (result.code === "NOT_SERVICEABLE") {
        return {
          patch: {
            pending: { action: "address_update", stage: "collecting", data: { ...data, pincode: null } },
            status: "open",
            needsOps: false,
          },
          reply: renderUnserviceablePincode(language, payload.pincode ?? ""),
          messageKind: "write_failed",
          events: [{ eventType: "write_failed", detail: { action: "address_update", code: result.code } }],
        };
      }
      return {
        patch: {
          pending: { action: "address_update", stage: "collecting", data },
          status: "open",
          needsOps: false,
        },
        reply: renderAddressFailed(language),
        messageKind: "write_failed",
        events: [{ eventType: "write_failed", detail: { action: "address_update", code: result.code } }],
      };
    }
    if (result.kind === "conflict") {
      return {
        patch: { pending: null, status: "needs_ops", needsOps: true },
        reply: renderAddressConflict(
          language,
          retryWhenFromNextAttempt(result.existingNextAttempt, todayIso),
        ),
        messageKind: "write_conflict",
        events: [{ eventType: "write_conflict", detail: { action: "address_update", code: result.code } }],
      };
    }
    if (result.kind === "unknown") {
      return {
        patch: { pending: null, status: "needs_ops", needsOps: true },
        reply: renderPendingVerification(language),
        messageKind: "write_unknown",
        events: [{ eventType: "write_unknown", detail: { action: "address_update", code: result.code } }],
      };
    }
    return {
      patch: { pending: null, status: "needs_ops", needsOps: true },
      reply: renderOpsFollowup(language),
      messageKind: "write_precheck_failed",
      events: [{ eventType: "write_precheck_failed", detail: { action: "address_update", code: result.code } }],
    };
  }

  async #executePrepaid(
    conversation: ConversationRecord,
    brand: { readonly allowedActions: readonly string[] },
    language: Language,
    now: Date,
  ): Promise<FlowResult> {
    if (!isAllowed(brand, "prepaid")) {
      return this.#simpleFlow(renderNotAllowed(language), "not_allowed");
    }
    if (!this.#isStoredCodEligible(conversation)) {
      return {
        patch: { pending: null, status: "open", needsOps: false },
        reply: renderPrepaidIneligible(language),
        messageKind: "prepaid_ineligible",
        events: [
          {
            eventType: "prepaid_execution_rejected",
            detail: { reason: "stored_payment_not_cod" },
          },
        ],
      };
    }
    const result = await this.#writeback.execute({
      conversationId: conversation.id,
      awb: conversation.awb,
      apiKey: this.#apiKey(conversation),
      action: "prepaid",
      payload: { mode: "prepaid" },
    });
    if (result.kind === "success") {
      return {
        patch: {
          ...this.#confirmedPaymentPatch(
            conversation,
            now,
            confirmationSourceFor(result.verifiedBy),
            result.paymentLink,
          ),
        },
        reply: renderPrepaidConfirmed(language),
        messageKind: "write_success",
        events: [
          {
            eventType: "write_confirmed",
            detail: {
              action: "prepaid",
              verified_by: result.verifiedBy,
              payment_link_present: result.paymentLink !== null,
            },
          },
          {
            eventType: "payment_confirmed",
            detail: {
              state: "prepaid",
              source: confirmationSourceFor(result.verifiedBy),
            },
          },
        ],
      };
    }
    if (result.kind === "payment_pending") {
      return {
        patch: this.#pendingPaymentPatch(
          conversation,
          now,
          result.paymentState,
          result.paymentLink,
          true,
        ),
        reply: renderPrepaidPending(language, result.paymentLink),
        messageKind: "payment_pending",
        events: [
          {
            eventType: "payment_pending",
            detail: {
              action: "prepaid",
              verified_by: result.verifiedBy,
              payment_link_present: result.paymentLink !== null,
            },
          },
        ],
      };
    }
    if (result.kind === "failed") {
      if (result.code === "PAYMENT_MODE_NOT_COD") {
        return {
          patch: { pending: null, status: "open", needsOps: false },
          reply: renderPrepaidIneligible(language),
          messageKind: "prepaid_ineligible",
          events: [
            {
              eventType: "prepaid_execution_rejected",
              detail: { reason: "tms_payment_not_cod", code: result.code },
            },
          ],
        };
      }
      return {
        patch: { pending: null, status: "open", needsOps: false },
        reply: renderPrepaidFailed(language),
        messageKind: "write_failed",
        events: [{ eventType: "write_failed", detail: { action: "prepaid", code: result.code } }],
      };
    }
    if (result.kind === "unknown") {
      return {
        patch: { pending: null, status: "needs_ops", needsOps: true },
        reply: renderPendingVerification(language),
        messageKind: "write_unknown",
        events: [{ eventType: "write_unknown", detail: { action: "prepaid", code: result.code } }],
      };
    }
    if (result.kind === "conflict") {
      return {
        patch: { pending: null, status: "needs_ops", needsOps: true },
        reply: renderOpsFollowup(language),
        messageKind: "write_conflict",
        events: [{ eventType: "write_conflict", detail: { action: "prepaid", code: result.code } }],
      };
    }
    return {
      patch: { pending: null, status: "needs_ops", needsOps: true },
      reply: renderOpsFollowup(language),
      messageKind: "write_precheck_failed",
      events: [{ eventType: "write_precheck_failed", detail: { action: "prepaid", code: result.code } }],
    };
  }

  async #executeRto(
    conversation: ConversationRecord,
    brand: { readonly allowedActions: readonly string[] },
    language: Language,
    now: Date,
  ): Promise<FlowResult> {
    if (!isAllowed(brand, "rto")) {
      return this.#simpleFlow(renderNotAllowed(language), "not_allowed");
    }
    const result = await this.#writeback.execute({
      conversationId: conversation.id,
      awb: conversation.awb,
      apiKey: this.#apiKey(conversation),
      action: "rto",
      payload: { reason: "CUSTOMER_REQUESTED_RTO" },
    });
    if (result.kind === "success") {
      return {
        patch: {
          pending: null,
          status: "rto",
          outcomeAction: "rto",
          outcomeVerifiedAt: now,
          needsOps: false,
        },
        reply: renderRtoSuccess(language),
        messageKind: "write_success",
        events: [
          {
            eventType: "write_confirmed",
            detail: { action: "rto", verified_by: result.verifiedBy },
          },
        ],
      };
    }
    if (result.kind === "failed") {
      return {
        patch: { pending: null, status: "open", needsOps: false },
        reply: renderRtoFailed(language),
        messageKind: "write_failed",
        events: [{ eventType: "write_failed", detail: { action: "rto", code: result.code } }],
      };
    }
    if (result.kind === "unknown") {
      return {
        patch: { pending: null, status: "needs_ops", needsOps: true },
        reply: renderPendingVerification(language),
        messageKind: "write_unknown",
        events: [{ eventType: "write_unknown", detail: { action: "rto", code: result.code } }],
      };
    }
    if (result.kind === "conflict") {
      return {
        patch: { pending: null, status: "needs_ops", needsOps: true },
        reply: renderOpsFollowup(language),
        messageKind: "write_conflict",
        events: [{ eventType: "write_conflict", detail: { action: "rto", code: result.code } }],
      };
    }
    return {
      patch: { pending: null, status: "needs_ops", needsOps: true },
      reply: renderOpsFollowup(language),
      messageKind: "write_precheck_failed",
      events: [{ eventType: "write_precheck_failed", detail: { action: "rto", code: result.code } }],
    };
  }
}

