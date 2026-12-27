import { z } from "zod";
import type {
  Action,
  BrandAction,
  BrandConfig,
  ConversationStatus,
  Language,
  PaymentConfirmationSource,
  PaymentState,
  PendingAction,
  PendingData,
  Slot,
  Tone,
  WritePayload,
} from "../shared/domain.js";
import {
  BRAND_ACTIONS,
  CONVERSATION_STATUSES,
  LANGUAGES,
  PAYMENT_CONFIRMATION_SOURCES,
  SLOTS,
  TONES,
  normalizePaymentState,
} from "../shared/domain.js";
import type { Db } from "./db.js";

export type MessageSender = "customer" | "agent" | "ops" | "system";

export interface ConversationRecord {
  readonly id: string;
  readonly publicToken: string;
  readonly awb: string;
  readonly tmsKeyEnc: string;
  readonly brand: string;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly language: Language;
  readonly ndrReason: string;
  readonly ndrAttemptedAt: Date | null;
  readonly paymentMode: string;
  readonly paymentState: PaymentState;
  readonly paymentLink: string | null;
  readonly paymentLinkSentAt: Date | null;
  readonly paymentConfirmedAt: Date | null;
  readonly paymentConfirmationSource: PaymentConfirmationSource | null;
  readonly paymentLastCheckedAt: Date | null;
  readonly paymentNextCheckAt: Date | null;
  readonly codAmount: number;
  readonly addressLine1: string;
  readonly addressCity: string;
  readonly addressPincode: string;
  readonly status: ConversationStatus;
  readonly outcomeAction: Action | null;
  readonly pending: PendingAction | null;
  readonly needsOps: boolean;
  readonly takeover: boolean;
  readonly reminderSentAt: Date | null;
  readonly reminderDueAt: Date | null;
  readonly handoffDueAt: Date | null;
  readonly voiceCalledAt: Date | null;
  readonly outcomeVerifiedAt: Date | null;
  readonly firstContactedAt: Date | null;
  readonly lastMessageAt: Date | null;
  readonly lastUserAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ConversationPreview extends ConversationRecord {
  readonly previewBody: string | null;
  readonly previewSender: string | null;
  readonly previewAt: Date | null;
}

export interface MessageRecord {
  readonly id: number;
  readonly conversationId: string;
  readonly sender: MessageSender;
  readonly body: string;
  readonly kind: string;
  readonly meta: Readonly<Record<string, unknown>> | null;
  readonly createdAt: Date;
}

export interface TimelineRecord {
  readonly id: number;
  readonly conversationId: string;
  readonly eventType: string;
  readonly detail: Readonly<Record<string, unknown>> | null;
  readonly createdAt: Date;
}

export interface WriteIntentRecord {
  readonly id: string;
  readonly conversationId: string;
  readonly action: Action;
  readonly awb: string;
  readonly idempotencyKey: string;
  readonly payload: WritePayload;
  readonly state:
    | "pending"
    | "in_progress"
    | "payment_pending"
    | "confirmed"
    | "failed"
    | "conflict"
    | "unknown";
  readonly attempts: number;
  readonly lastStatus: number | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly response: Readonly<Record<string, unknown>> | null;
  readonly nextRetryAt: Date | null;
  readonly confirmedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ConversationInsert {
  readonly id: string;
  readonly publicToken: string;
  readonly awb: string;
  readonly tmsKeyEnc: string;
  readonly brand: string;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly language: Language;
  readonly ndrReason: string;
  readonly ndrAttemptedAt: Date | null;
  readonly paymentMode: string;
  readonly paymentState: PaymentState;
  readonly paymentLink: string | null;
  readonly paymentLinkSentAt: Date | null;
  readonly paymentConfirmedAt: Date | null;
  readonly paymentConfirmationSource: PaymentConfirmationSource | null;
  readonly paymentLastCheckedAt: Date | null;
  readonly paymentNextCheckAt: Date | null;
  readonly codAmount: number;
  readonly addressLine1: string;
  readonly addressCity: string;
  readonly addressPincode: string;
}

export interface CreateConversationOutcome {
  readonly conversation: ConversationRecord;
  readonly created: boolean;
}

export interface ConversationPatch {
  readonly language?: Language;
  readonly paymentState?: PaymentState;
  readonly paymentLink?: string | null;
  readonly paymentLinkSentAt?: Date | null;
  readonly paymentConfirmedAt?: Date | null;
  readonly paymentConfirmationSource?: PaymentConfirmationSource | null;
  readonly paymentLastCheckedAt?: Date | null;
  readonly paymentNextCheckAt?: Date | null;
  readonly status?: ConversationStatus;
  readonly outcomeAction?: Action | null;
  readonly pending?: PendingAction | null;
  readonly needsOps?: boolean;
  readonly takeover?: boolean;
  readonly reminderSentAt?: Date | null;
  readonly reminderDueAt?: Date | null;
  readonly handoffDueAt?: Date | null;
  readonly voiceCalledAt?: Date | null;
  readonly outcomeVerifiedAt?: Date | null;
  readonly firstContactedAt?: Date | null;
  readonly lastMessageAt?: Date | null;
  readonly lastUserAt?: Date | null;
}

export interface WriteIntentInsert {
  readonly id: string;
  readonly conversationId: string;
  readonly action: Action;
  readonly awb: string;
  readonly idempotencyKey: string;
  readonly payload: WritePayload;
}

export interface WriteIntentPatch {
  readonly state?: WriteIntentRecord["state"];
  readonly attempts?: number;
  readonly lastStatus?: number | null;
  readonly errorCode?: string | null;
  readonly errorMessage?: string | null;
  readonly response?: Readonly<Record<string, unknown>> | null;
  readonly nextRetryAt?: Date | null;
  readonly confirmedAt?: Date | null;
}

export interface ConversationFilter {
  readonly status?: string;
  readonly language?: string;
  readonly brand?: string;
  readonly action?: string;
  readonly awaitingOps?: boolean;
  readonly takeover?: boolean;
  readonly q?: string;
  readonly limit: number;
  readonly offset: number;
}

export interface ConversationListResult {
  readonly items: readonly ConversationPreview[];
  readonly total: number;
}

const pendingDataSchema = z.object({
  dayOffset: z.number().int().nullable(),
  slot: z.enum(SLOTS).nullable(),
  line1: z.string().nullable(),
  landmark: z.string().nullable(),
  pincode: z.string().nullable(),
  city: z.string().nullable(),
});

const pendingActionSchema = z.object({
  action: z.enum(BRAND_ACTIONS),
  stage: z.enum(["collecting", "confirming"]),
  data: pendingDataSchema,
});

const brandConfigSchema = z.object({
  brand: z.string(),
  displayName: z.string(),
  tone: z.enum(TONES),
  allowedActions: z.array(z.enum(BRAND_ACTIONS)),
  languages: z.array(z.enum(LANGUAGES)),
});

const writePayloadSchema = z.object({
  date: z.string().optional(),
  slot: z.enum(SLOTS).optional(),
  note: z.string().optional(),
  line1: z.string().optional(),
  landmark: z.string().optional(),
  city: z.string().optional(),
  pincode: z.string().optional(),
  mode: z.literal("prepaid").optional(),
  reason: z.string().optional(),
});

const statusSchema = z.enum(CONVERSATION_STATUSES);
const languageSchema = z.enum(LANGUAGES);
const actionSchema = z.enum([...BRAND_ACTIONS, "opt_out"] as const);
const toneSchema = z.enum(TONES);

interface ConversationDbRow {
  readonly id: string;
  readonly public_token: string;
  readonly awb: string;
  readonly tms_key_enc: string;
  readonly brand: string;
  readonly customer_name: string;
  readonly customer_phone: string;
  readonly language: string;
  readonly ndr_reason: string;
  readonly ndr_attempted_at: Date | null;
  readonly payment_mode: string | null;
  readonly payment_state: string | null;
  readonly payment_link: string | null;
  readonly payment_link_sent_at: Date | null;
  readonly payment_confirmed_at: Date | null;
  readonly payment_confirmation_source: string | null;
  readonly payment_last_checked_at: Date | null;
  readonly payment_next_check_at: Date | null;
  readonly cod_amount: number;
  readonly address_line1: string;
  readonly address_city: string;
  readonly address_pincode: string;
  readonly status: string;
  readonly outcome_action: string | null;
  readonly pending: unknown;
  readonly needs_ops: boolean;
  readonly takeover: boolean;
  readonly reminder_sent_at: Date | null;
  readonly reminder_due_at: Date | null;
  readonly handoff_due_at: Date | null;
  readonly voice_called_at: Date | null;
  readonly outcome_verified_at: Date | null;
  readonly first_contacted_at: Date | null;
  readonly last_message_at: Date | null;
  readonly last_user_at: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface ConversationPreviewDbRow extends ConversationDbRow {
  readonly preview_body: string | null;
  readonly preview_sender: string | null;
  readonly preview_at: Date | null;
}

interface MessageDbRow {
  readonly id: string;
  readonly conversation_id: string;
  readonly sender: string;
  readonly body: string;
  readonly kind: string;
  readonly meta: unknown;
  readonly created_at: Date;
}

interface TimelineDbRow {
  readonly id: string;
  readonly conversation_id: string;
  readonly event_type: string;
  readonly detail: unknown;
  readonly created_at: Date;
}

interface WriteIntentDbRow {
  readonly id: string;
  readonly conversation_id: string;
  readonly action: string;
  readonly awb: string;
  readonly idempotency_key: string;
  readonly payload: unknown;
  readonly state: string;
  readonly attempts: number;
  readonly last_status: number | null;
  readonly error_code: string | null;
  readonly error_message: string | null;
  readonly response: unknown;
  readonly next_retry_at: Date | null;
  readonly confirmed_at: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface BrandDbRow {
  readonly brand: string;
  readonly display_name: string;
  readonly tone: string;
  readonly allowed_actions: unknown;
  readonly languages: unknown;
}

const SENDER_VALUES = ["customer", "agent", "ops", "system"] as const;
const INTENT_STATES = [
  "pending",
  "in_progress",
  "payment_pending",
  "confirmed",
  "failed",
  "conflict",
  "unknown",
] as const;

function senderSchema() {
  return z.enum(SENDER_VALUES);
}

function intentStateSchema() {
  return z.enum(INTENT_STATES);
}

function parsePending(value: unknown): PendingAction | null {
  if (value === null || value === undefined) return null;
  const parsed = pendingActionSchema.safeParse(value);
  if (!parsed.success) return null;
  const data: PendingData = parsed.data.data;
  return { action: parsed.data.action, stage: parsed.data.stage, data };
}

function parseRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Readonly<Record<string, unknown>>;
}

function parseLanguage(value: string): Language {
  const parsed = languageSchema.safeParse(value);
  return parsed.success ? parsed.data : "en";
}

function parseStatus(value: string): ConversationStatus {
  const parsed = statusSchema.safeParse(value);
  return parsed.success ? parsed.data : "open";
}

function parseAction(value: string | null): Action | null {
  if (value === null) return null;
  const parsed = actionSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parsePaymentConfirmationSource(value: string | null): PaymentConfirmationSource | null {
  if (value === null) return null;
  const parsed = z.enum(PAYMENT_CONFIRMATION_SOURCES).safeParse(value);
  return parsed.success ? parsed.data : null;
}

function mapConversation(row: ConversationDbRow): ConversationRecord {
  return {
    id: row.id,
    publicToken: row.public_token,
    awb: row.awb,
    tmsKeyEnc: row.tms_key_enc,
    brand: row.brand,
    customerName: row.customer_name,
    customerPhone: row.customer_phone,
    language: parseLanguage(row.language),
    ndrReason: row.ndr_reason,
    ndrAttemptedAt: row.ndr_attempted_at,
    paymentMode: row.payment_mode ?? "COD",
    paymentState: normalizePaymentState(row.payment_state ?? row.payment_mode),
    paymentLink: row.payment_link,
    paymentLinkSentAt: row.payment_link_sent_at,
    paymentConfirmedAt: row.payment_confirmed_at,
    paymentConfirmationSource: parsePaymentConfirmationSource(row.payment_confirmation_source),
    paymentLastCheckedAt: row.payment_last_checked_at,
    paymentNextCheckAt: row.payment_next_check_at,
    codAmount: Number(row.cod_amount),
    addressLine1: row.address_line1,
    addressCity: row.address_city,
    addressPincode: row.address_pincode,
    status: parseStatus(row.status),
    outcomeAction: parseAction(row.outcome_action),
    pending: parsePending(row.pending),
    needsOps: row.needs_ops,
    takeover: row.takeover,
    reminderSentAt: row.reminder_sent_at,
    reminderDueAt: row.reminder_due_at,
    handoffDueAt: row.handoff_due_at,
    voiceCalledAt: row.voice_called_at,
    outcomeVerifiedAt: row.outcome_verified_at,
    firstContactedAt: row.first_contacted_at,
    lastMessageAt: row.last_message_at,
    lastUserAt: row.last_user_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMessage(row: MessageDbRow): MessageRecord {
  const sender = senderSchema().safeParse(row.sender);
  return {
    id: Number(row.id),
    conversationId: row.conversation_id,
    sender: sender.success ? sender.data : "system",
    body: row.body,
    kind: row.kind,
    meta: parseRecord(row.meta),
    createdAt: row.created_at,
  };
}

function parseWritePayload(value: unknown): WritePayload | null {
  const parsed = writePayloadSchema.safeParse(value);
  if (!parsed.success) return null;
  const data = parsed.data;
  return {
    ...(data.date === undefined ? {} : { date: data.date }),
    ...(data.slot === undefined ? {} : { slot: data.slot }),
    ...(data.note === undefined ? {} : { note: data.note }),
    ...(data.line1 === undefined ? {} : { line1: data.line1 }),
    ...(data.landmark === undefined ? {} : { landmark: data.landmark }),
    ...(data.city === undefined ? {} : { city: data.city }),
    ...(data.pincode === undefined ? {} : { pincode: data.pincode }),
    ...(data.mode === undefined ? {} : { mode: data.mode }),
    ...(data.reason === undefined ? {} : { reason: data.reason }),
  };
}

function mapIntent(row: WriteIntentDbRow): WriteIntentRecord {
  const action = parseAction(row.action);
  const state = intentStateSchema().safeParse(row.state);
  return {
    id: row.id,
    conversationId: row.conversation_id,
    action: action ?? "reattempt",
    awb: row.awb,
    idempotencyKey: row.idempotency_key,
    payload: parseWritePayload(row.payload) ?? {},
    state: state.success ? state.data : "failed",
    attempts: row.attempts,
    lastStatus: row.last_status,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    response: parseRecord(row.response),
    nextRetryAt: row.next_retry_at,
    confirmedAt: row.confirmed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapBrand(row: BrandDbRow): BrandConfig {
  const allowed = z.array(z.enum(BRAND_ACTIONS)).safeParse(row.allowed_actions);
  const languages = z.array(z.enum(LANGUAGES)).safeParse(row.languages);
  const tone = toneSchema.safeParse(row.tone);
  const config = brandConfigSchema.parse({
    brand: row.brand,
    displayName: row.display_name,
    tone: tone.success ? tone.data : "friendly",
    allowedActions: allowed.success ? allowed.data : [...BRAND_ACTIONS],
    languages: languages.success ? languages.data : [...LANGUAGES],
  });
  return config;
}

export class Store {
  readonly #pool: Db;

  constructor(pool: Db) {
    this.#pool = pool;
  }

  get pool(): Db {
    return this.#pool;
  }

  async getConversation(id: string): Promise<ConversationRecord | null> {
    const result = await this.#pool.query<ConversationDbRow>(
      "SELECT * FROM conversations WHERE id = $1",
      [id],
    );
    const row = result.rows[0];
    return row ? mapConversation(row) : null;
  }

  async getConversationByToken(token: string): Promise<ConversationRecord | null> {
    const result = await this.#pool.query<ConversationDbRow>(
      "SELECT * FROM conversations WHERE public_token = $1",
      [token],
    );
    const row = result.rows[0];
    return row ? mapConversation(row) : null;
  }

  async findConversationForCustomerLogin(
    awb: string,
    nationalPhone: string,
  ): Promise<ConversationRecord | null> {
    const result = await this.#pool.query<ConversationDbRow>(
      `SELECT *
       FROM conversations
       WHERE UPPER(BTRIM(awb)) = UPPER(BTRIM($1))
         AND RIGHT(REGEXP_REPLACE(customer_phone, '[^0-9]', '', 'g'), 10) = $2
       ORDER BY created_at DESC
       LIMIT 1`,
      [awb, nationalPhone],
    );
    const row = result.rows[0];
    return row ? mapConversation(row) : null;
  }

  async findActiveConversationByPhone(phoneE164: string): Promise<ConversationRecord | null> {
    const digits = phoneE164.replace(/\D/g, "");
    const national = digits.slice(-10);
    if (!/^[6-9]\d{9}$/.test(national)) return null;
    const result = await this.#pool.query<ConversationDbRow>(
      `SELECT *
       FROM conversations
       WHERE status IN ('open', 'payment_pending', 'needs_ops')
         AND RIGHT(REGEXP_REPLACE(customer_phone, '[^0-9]', '', 'g'), 10) = $1
       ORDER BY updated_at DESC, created_at DESC
       LIMIT 1`,
      [national],
    );
    const row = result.rows[0];
    return row ? mapConversation(row) : null;
  }

  async bindWhatsAppThread(phoneE164: string, conversationId: string): Promise<void> {
    await this.#pool.query(
      `INSERT INTO whatsapp_threads (phone_e164, conversation_id)
       VALUES ($1, $2)
       ON CONFLICT (phone_e164) DO UPDATE
       SET conversation_id = EXCLUDED.conversation_id,
           updated_at = NOW()`,
      [phoneE164, conversationId],
    );
  }

  async getWhatsAppThreadByConversation(conversationId: string): Promise<string | null> {
    const result = await this.#pool.query<{ phone_e164: string }>(
      `SELECT phone_e164
       FROM whatsapp_threads
       WHERE conversation_id = $1
       ORDER BY updated_at DESC
       LIMIT 1`,
      [conversationId],
    );
    return result.rows[0]?.phone_e164 ?? null;
  }

  async claimWhatsAppInbound(
    messageSid: string,
    phoneE164: string,
    conversationId: string | null,
  ): Promise<boolean> {
    const result = await this.#pool.query<{ message_sid: string }>(
      `INSERT INTO whatsapp_inbound_messages (message_sid, phone_e164, conversation_id, status)
       VALUES ($1, $2, $3, 'processing')
       ON CONFLICT (message_sid) DO UPDATE
       SET phone_e164 = EXCLUDED.phone_e164,
           conversation_id = EXCLUDED.conversation_id,
           status = 'processing',
           created_at = NOW(),
           processed_at = NULL
       WHERE whatsapp_inbound_messages.status = 'processing'
         AND whatsapp_inbound_messages.created_at < NOW() - INTERVAL '5 minutes'
       RETURNING message_sid`,
      [messageSid, phoneE164, conversationId],
    );
    return result.rows.length > 0;
  }

  async completeWhatsAppInbound(messageSid: string): Promise<void> {
    await this.#pool.query(
      `UPDATE whatsapp_inbound_messages
       SET status = 'processed', processed_at = NOW()
       WHERE message_sid = $1`,
      [messageSid],
    );
  }

  async releaseWhatsAppInbound(messageSid: string): Promise<void> {
    await this.#pool.query(
      `DELETE FROM whatsapp_inbound_messages
       WHERE message_sid = $1 AND status = 'processing'`,
      [messageSid],
    );
  }

  async listConversationAwbs(): Promise<ReadonlySet<string>> {
    const result = await this.#pool.query<{ awb: string }>("SELECT DISTINCT awb FROM conversations");
    const awbs = new Set<string>();
    for (const row of result.rows) {
      const awb = row.awb.trim().toUpperCase();
      if (awb !== "") awbs.add(awb);
    }
    return awbs;
  }

  async listConversationsMissingFirstContact(limit = 500): Promise<readonly ConversationRecord[]> {
    const result = await this.#pool.query<ConversationDbRow>(
      `SELECT * FROM conversations
       WHERE first_contacted_at IS NULL
       ORDER BY created_at ASC
       LIMIT $1`,
      [limit],
    );
    return result.rows.map(mapConversation);
  }

  async createConversation(input: ConversationInsert): Promise<ConversationRecord> {
    const result = await this.#pool.query<ConversationDbRow>(
      `INSERT INTO conversations (
        id, public_token, awb, tms_key_enc, brand, customer_name, customer_phone,
        language, ndr_reason, ndr_attempted_at, payment_mode, payment_state,
        payment_link, payment_link_sent_at, payment_confirmed_at, payment_confirmation_source,
        payment_last_checked_at, payment_next_check_at, cod_amount,
        address_line1, address_city, address_pincode
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
      RETURNING *`,
      [
        input.id,
        input.publicToken,
        input.awb,
        input.tmsKeyEnc,
        input.brand,
        input.customerName,
        input.customerPhone,
        input.language,
        input.ndrReason,
        input.ndrAttemptedAt,
        input.paymentMode,
        normalizePaymentState(input.paymentState),
        input.paymentLink,
        input.paymentLinkSentAt,
        input.paymentConfirmedAt,
        input.paymentConfirmationSource,
        input.paymentLastCheckedAt,
        input.paymentNextCheckAt,
        input.codAmount,
        input.addressLine1,
        input.addressCity,
        input.addressPincode,
      ],
    );
    const row = result.rows[0];
    if (!row) throw new Error("Conversation insert returned no row");
    return mapConversation(row);
  }

  async createConversationIfAbsent(input: ConversationInsert): Promise<CreateConversationOutcome> {
    const awbKey = input.awb.trim().toUpperCase();
    if (awbKey === "") throw new Error("AWB is required for deduplicated conversation creation");
    const client = await this.#pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `awb-ingest:${awbKey}`,
      ]);
      const existing = await client.query<ConversationDbRow>(
        `SELECT * FROM conversations
         WHERE UPPER(BTRIM(awb)) = $1
         ORDER BY created_at ASC
         LIMIT 1`,
        [awbKey],
      );
      const existingRow = existing.rows[0];
      if (existingRow) {
        await client.query("COMMIT");
        return { conversation: mapConversation(existingRow), created: false };
      }
      const inserted = await client.query<ConversationDbRow>(
        `INSERT INTO conversations (
          id, public_token, awb, tms_key_enc, brand, customer_name, customer_phone,
          language, ndr_reason, ndr_attempted_at, payment_mode, payment_state,
          payment_link, payment_link_sent_at, payment_confirmed_at, payment_confirmation_source,
          payment_last_checked_at, payment_next_check_at, cod_amount,
          address_line1, address_city, address_pincode
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
        RETURNING *`,
        [
          input.id,
          input.publicToken,
          input.awb,
          input.tmsKeyEnc,
          input.brand,
          input.customerName,
          input.customerPhone,
          input.language,
          input.ndrReason,
          input.ndrAttemptedAt,
          input.paymentMode,
          normalizePaymentState(input.paymentState),
          input.paymentLink,
          input.paymentLinkSentAt,
          input.paymentConfirmedAt,
          input.paymentConfirmationSource,
          input.paymentLastCheckedAt,
          input.paymentNextCheckAt,
          input.codAmount,
          input.addressLine1,
          input.addressCity,
          input.addressPincode,
        ],
      );
      const row = inserted.rows[0];
      if (!row) throw new Error("Conversation insert returned no row");
      await client.query("COMMIT");
      return { conversation: mapConversation(row), created: true };
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        if (!(rollbackError instanceof Error)) throw rollbackError;
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async updateConversation(id: string, patch: ConversationPatch): Promise<ConversationRecord | null> {
    const fields: string[] = [];
    const values: unknown[] = [];
    const add = (column: string, value: unknown): void => {
      values.push(value);
      fields.push(`${column} = $${values.length}`);
    };
    if (patch.language !== undefined) add("language", patch.language);
    if (patch.paymentState !== undefined) add("payment_state", patch.paymentState);
    if (patch.paymentLink !== undefined) add("payment_link", patch.paymentLink);
    if (patch.paymentLinkSentAt !== undefined) add("payment_link_sent_at", patch.paymentLinkSentAt);
    if (patch.paymentConfirmedAt !== undefined) add("payment_confirmed_at", patch.paymentConfirmedAt);
    if (patch.paymentConfirmationSource !== undefined) {
      add("payment_confirmation_source", patch.paymentConfirmationSource);
    }
    if (patch.paymentLastCheckedAt !== undefined) {
      add("payment_last_checked_at", patch.paymentLastCheckedAt);
    }
    if (patch.paymentNextCheckAt !== undefined) {
      add("payment_next_check_at", patch.paymentNextCheckAt);
    }
    if (patch.status !== undefined) add("status", patch.status);
    if (patch.outcomeAction !== undefined) add("outcome_action", patch.outcomeAction);
    if (patch.pending !== undefined) add("pending", patch.pending);
    if (patch.needsOps !== undefined) add("needs_ops", patch.needsOps);
    if (patch.takeover !== undefined) add("takeover", patch.takeover);
    if (patch.reminderSentAt !== undefined) add("reminder_sent_at", patch.reminderSentAt);
    if (patch.reminderDueAt !== undefined) add("reminder_due_at", patch.reminderDueAt);
    if (patch.handoffDueAt !== undefined) add("handoff_due_at", patch.handoffDueAt);
    if (patch.voiceCalledAt !== undefined) add("voice_called_at", patch.voiceCalledAt);
    if (patch.outcomeVerifiedAt !== undefined) add("outcome_verified_at", patch.outcomeVerifiedAt);
    if (patch.firstContactedAt !== undefined) add("first_contacted_at", patch.firstContactedAt);
    if (patch.lastMessageAt !== undefined) add("last_message_at", patch.lastMessageAt);
    if (patch.lastUserAt !== undefined) add("last_user_at", patch.lastUserAt);
    if (fields.length === 0) return this.getConversation(id);
    fields.push("updated_at = NOW()");
    values.push(id);
    const result = await this.#pool.query<ConversationDbRow>(
      `UPDATE conversations SET ${fields.join(", ")} WHERE id = $${values.length} RETURNING *`,
      values,
    );
    const row = result.rows[0];
    return row ? mapConversation(row) : null;
  }

  async addMessage(
    conversationId: string,
    sender: MessageSender,
    body: string,
    kind = "chat",
    meta: Readonly<Record<string, unknown>> | null = null,
  ): Promise<MessageRecord> {
    const result = await this.#pool.query<MessageDbRow>(
      `INSERT INTO messages (conversation_id, sender, body, kind, meta)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [conversationId, sender, body, kind, meta],
    );
    const row = result.rows[0];
    if (!row) throw new Error("Message insert returned no row");
    return mapMessage(row);
  }

  async listMessages(conversationId: string, limit = 500): Promise<readonly MessageRecord[]> {
    const result = await this.#pool.query<MessageDbRow>(
      `SELECT * FROM (
        SELECT * FROM messages WHERE conversation_id = $1 ORDER BY id DESC LIMIT $2
      ) recent ORDER BY id ASC`,
      [conversationId, limit],
    );
    return result.rows.map(mapMessage);
  }

  async addTimeline(
    conversationId: string,
    eventType: string,
    detail: Readonly<Record<string, unknown>> | null = null,
  ): Promise<TimelineRecord> {
    const result = await this.#pool.query<TimelineDbRow>(
      `INSERT INTO timeline_events (conversation_id, event_type, detail)
       VALUES ($1, $2, $3) RETURNING *`,
      [conversationId, eventType, detail],
    );
    const row = result.rows[0];
    if (!row) throw new Error("Timeline insert returned no row");
    return {
      id: Number(row.id),
      conversationId: row.conversation_id,
      eventType: row.event_type,
      detail: parseRecord(row.detail),
      createdAt: row.created_at,
    };
  }

  async listTimeline(conversationId: string): Promise<readonly TimelineRecord[]> {
    const result = await this.#pool.query<TimelineDbRow>(
      "SELECT * FROM timeline_events WHERE conversation_id = $1 ORDER BY id ASC",
      [conversationId],
    );
    return result.rows.map((row) => ({
      id: Number(row.id),
      conversationId: row.conversation_id,
      eventType: row.event_type,
      detail: parseRecord(row.detail),
      createdAt: row.created_at,
    }));
  }

  async listDueReminderIds(now: Date, limit = 50): Promise<readonly string[]> {
    const result = await this.#pool.query<{ id: string }>(
      `SELECT id FROM conversations
       WHERE status = 'open'
         AND takeover = FALSE
         AND reminder_sent_at IS NULL
         AND reminder_due_at IS NOT NULL
         AND reminder_due_at <= $1
       ORDER BY reminder_due_at ASC
       LIMIT $2`,
      [now, limit],
    );
    return result.rows.map((row) => row.id);
  }

  async listDuePaymentRecheckIds(now: Date, limit = 50): Promise<readonly string[]> {
    const result = await this.#pool.query<{ id: string }>(
      `SELECT id FROM conversations
       WHERE status = 'payment_pending'
         AND takeover = FALSE
         AND payment_next_check_at IS NOT NULL
         AND payment_next_check_at <= $1
       ORDER BY payment_next_check_at ASC
       LIMIT $2`,
      [now, limit],
    );
    return result.rows.map((row) => row.id);
  }

  async listDueHandoffIds(now: Date, limit = 50): Promise<readonly string[]> {
    const result = await this.#pool.query<{ id: string }>(
      `SELECT id FROM conversations
       WHERE status = 'open'
         AND takeover = FALSE
         AND handoff_due_at IS NOT NULL
         AND handoff_due_at <= $1
       ORDER BY handoff_due_at ASC
       LIMIT $2`,
      [now, limit],
    );
    return result.rows.map((row) => row.id);
  }

  async getConversationCost(conversationId: string): Promise<{
    readonly totalInr: number;
    readonly entries: readonly { readonly kind: string; readonly amountInr: number; readonly detail: string | null }[];
  }> {
    const result = await this.#pool.query<{
      kind: string;
      amount_inr: string;
      detail: string | null;
    }>(
      "SELECT kind, amount_inr, detail FROM cost_entries WHERE conversation_id = $1 ORDER BY id ASC",
      [conversationId],
    );
    const entries = result.rows.map((row) => ({
      kind: row.kind,
      amountInr: Number(row.amount_inr),
      detail: row.detail,
    }));
    return { totalInr: entries.reduce((sum, entry) => sum + entry.amountInr, 0), entries };
  }

  async addCost(
    conversationId: string,
    kind: string,
    amountInr: number,
    detail: string | null = null,
  ): Promise<void> {
    if (amountInr <= 0) return;
    await this.#pool.query(
      "INSERT INTO cost_entries (conversation_id, kind, amount_inr, detail) VALUES ($1, $2, $3, $4)",
      [conversationId, kind, amountInr.toFixed(4), detail],
    );
  }

  async getBrandConfig(brand: string, displayName = brand): Promise<BrandConfig> {
    const existing = await this.#pool.query<BrandDbRow>(
      "SELECT * FROM brand_configs WHERE brand = $1",
      [brand],
    );
    const row = existing.rows[0];
    if (row) return mapBrand(row);
    const inserted = await this.#pool.query<BrandDbRow>(
      `INSERT INTO brand_configs (brand, display_name)
       VALUES ($1, $2)
       ON CONFLICT (brand) DO UPDATE SET display_name = brand_configs.display_name
       RETURNING *`,
      [brand, displayName],
    );
    const created = inserted.rows[0];
    if (!created) throw new Error("Brand config insert returned no row");
    return mapBrand(created);
  }

  async listBrandConfigs(): Promise<readonly BrandConfig[]> {
    const result = await this.#pool.query<BrandDbRow>(
      "SELECT * FROM brand_configs ORDER BY display_name ASC",
    );
    return result.rows.map(mapBrand);
  }

  async upsertBrandConfig(input: BrandConfig): Promise<BrandConfig> {
    const result = await this.#pool.query<BrandDbRow>(
      `INSERT INTO brand_configs (brand, display_name, tone, allowed_actions, languages, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, NOW())
       ON CONFLICT (brand) DO UPDATE SET
         display_name = EXCLUDED.display_name,
         tone = EXCLUDED.tone,
         allowed_actions = EXCLUDED.allowed_actions,
         languages = EXCLUDED.languages,
         updated_at = NOW()
       RETURNING *`,
      [
        input.brand,
        input.displayName,
        input.tone,
        JSON.stringify(input.allowedActions),
        JSON.stringify(input.languages),
      ],
    );
    const row = result.rows[0];
    if (!row) throw new Error("Brand config upsert returned no row");
    return mapBrand(row);
  }

  async listConversations(filter: ConversationFilter): Promise<ConversationListResult> {
    const where: string[] = [];
    const values: unknown[] = [];
    const add = (clause: string, value: unknown): void => {
      values.push(value);
      where.push(clause.replace("$?", `$${values.length}`));
    };
    if (filter.status !== undefined && filter.status !== "") {
      add("c.status = $?", filter.status);
    }
    if (filter.language !== undefined && filter.language !== "") {
      add("c.language = $?", filter.language);
    }
    if (filter.brand !== undefined && filter.brand !== "") {
      add("c.brand = $?", filter.brand);
    }
    if (filter.action !== undefined && filter.action !== "") {
      add("c.outcome_action = $?", filter.action);
    }
    if (filter.awaitingOps === true) {
      where.push("(c.status = 'needs_ops' OR c.needs_ops = TRUE)");
    }
    if (filter.takeover === true) where.push("c.takeover = TRUE");
    if (filter.q !== undefined && filter.q.trim() !== "") {
      add(
        "(c.customer_name ILIKE $? OR c.awb ILIKE $? OR c.brand ILIKE $? OR c.id ILIKE $?)",
        `%${filter.q.trim()}%`,
      );
      // Replace the four placeholders with the same parameter.
      const parameter = `$${values.length}`;
      where[where.length - 1] = `(c.customer_name ILIKE ${parameter} OR c.awb ILIKE ${parameter} OR c.brand ILIKE ${parameter} OR c.id ILIKE ${parameter})`;
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const countResult = await this.#pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM conversations c ${whereSql}`,
      values,
    );
    const total = Number(countResult.rows[0]?.total ?? 0);
    const limitParam = values.length + 1;
    const offsetParam = values.length + 2;
    const rows = await this.#pool.query<ConversationPreviewDbRow>(
      `SELECT c.*, lm.body AS preview_body, lm.sender AS preview_sender, lm.created_at AS preview_at
       FROM conversations c
       LEFT JOIN LATERAL (
         SELECT m.body, m.sender, m.created_at
         FROM messages m WHERE m.conversation_id = c.id
         ORDER BY m.id DESC LIMIT 1
       ) lm ON TRUE
       ${whereSql}
       ORDER BY c.updated_at DESC, c.created_at DESC
       LIMIT $${limitParam} OFFSET $${offsetParam}`,
      [...values, filter.limit, filter.offset],
    );
    const items = rows.rows.map((row) => ({
      ...mapConversation(row),
      previewBody: row.preview_body,
      previewSender: row.preview_sender,
      previewAt: row.preview_at,
    }));
    return { items, total };
  }

  async insertWriteIntent(input: WriteIntentInsert): Promise<WriteIntentRecord> {
    const result = await this.#pool.query<WriteIntentDbRow>(
      `INSERT INTO write_intents (
         id, conversation_id, action, awb, idempotency_key, payload
       ) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       RETURNING *`,
      [
        input.id,
        input.conversationId,
        input.action,
        input.awb,
        input.idempotencyKey,
        JSON.stringify(input.payload),
      ],
    );
    const row = result.rows[0];
    if (!row) throw new Error("Write intent insert returned no row");
    return mapIntent(row);
  }

  async getWriteIntentByKey(idempotencyKey: string): Promise<WriteIntentRecord | null> {
    const result = await this.#pool.query<WriteIntentDbRow>(
      "SELECT * FROM write_intents WHERE idempotency_key = $1",
      [idempotencyKey],
    );
    const row = result.rows[0];
    return row ? mapIntent(row) : null;
  }

  async claimWriteIntent(id: string, leaseMs: number): Promise<WriteIntentRecord | null> {
    const result = await this.#pool.query<WriteIntentDbRow>(
      `UPDATE write_intents
       SET state = 'in_progress',
            next_retry_at = NOW() + ($2::int * INTERVAL '1 millisecond'),
            updated_at = NOW()
       WHERE id = $1
         AND (
           state = 'pending'
           OR (state = 'unknown' AND (next_retry_at IS NULL OR next_retry_at <= NOW()))
           OR (state = 'failed' AND next_retry_at IS NOT NULL AND next_retry_at <= NOW())
           OR (
             state = 'in_progress'
             AND (
               (next_retry_at IS NOT NULL AND next_retry_at <= NOW())
               OR (next_retry_at IS NULL AND updated_at <= NOW() - ($2::int * INTERVAL '1 millisecond'))
             )
           )
         )
       RETURNING *`,
      [id, leaseMs],
    );
    const row = result.rows[0];
    return row ? mapIntent(row) : null;
  }

  async listDueWriteIntents(now: Date, limit = 20): Promise<readonly WriteIntentRecord[]> {
    const result = await this.#pool.query<WriteIntentDbRow>(
      `SELECT * FROM write_intents
       WHERE (state IN ('unknown', 'failed', 'in_progress')
              AND next_retry_at IS NOT NULL
              AND next_retry_at <= $1)
          OR (state = 'pending' AND updated_at <= $1 - INTERVAL '30 seconds')
          OR (state = 'in_progress'
              AND next_retry_at IS NULL
              AND updated_at <= $1 - INTERVAL '120 seconds')
       ORDER BY COALESCE(next_retry_at, updated_at) ASC
       LIMIT $2`,
      [now, limit],
    );
    return result.rows.map(mapIntent);
  }

  async getWriteIntent(id: string): Promise<WriteIntentRecord | null> {
    const result = await this.#pool.query<WriteIntentDbRow>(
      "SELECT * FROM write_intents WHERE id = $1",
      [id],
    );
    const row = result.rows[0];
    return row ? mapIntent(row) : null;
  }

  async updateWriteIntent(id: string, patch: WriteIntentPatch): Promise<WriteIntentRecord | null> {
    const fields: string[] = [];
    const values: unknown[] = [];
    const add = (column: string, value: unknown): void => {
      values.push(value);
      fields.push(`${column} = $${values.length}`);
    };
    if (patch.state !== undefined) add("state", patch.state);
    if (patch.attempts !== undefined) add("attempts", patch.attempts);
    if (patch.lastStatus !== undefined) add("last_status", patch.lastStatus);
    if (patch.errorCode !== undefined) add("error_code", patch.errorCode);
    if (patch.errorMessage !== undefined) add("error_message", patch.errorMessage);
    if (patch.response !== undefined) add("response", patch.response);
    if (patch.nextRetryAt !== undefined) add("next_retry_at", patch.nextRetryAt);
    if (patch.confirmedAt !== undefined) add("confirmed_at", patch.confirmedAt);
    if (fields.length === 0) return this.getWriteIntent(id);
    fields.push("updated_at = NOW()");
    values.push(id);
    const result = await this.#pool.query<WriteIntentDbRow>(
      `UPDATE write_intents SET ${fields.join(", ")} WHERE id = $${values.length} RETURNING *`,
      values,
    );
    const row = result.rows[0];
    return row ? mapIntent(row) : null;
  }

  async listWriteIntents(conversationId: string): Promise<readonly WriteIntentRecord[]> {
    const result = await this.#pool.query<WriteIntentDbRow>(
      "SELECT * FROM write_intents WHERE conversation_id = $1 ORDER BY created_at ASC",
      [conversationId],
    );
    return result.rows.map(mapIntent);
  }

  async getMetrics(): Promise<Readonly<Record<string, unknown>>> {
    const totals = await this.#pool.query<{
      total: string;
      contacted: string;
      rescued: string;
      rto: string;
      opted_out: string;
      closed: string;
      payment_pending: string;
      awaiting_ops: string;
      takeover: string;
      reminders: string;
      voice_calls: string;
      engaged: string;
      active: string;
    }>(
      `SELECT
        COUNT(*)::text AS total,
        COUNT(*) FILTER (WHERE first_contacted_at IS NOT NULL)::text AS contacted,
        COUNT(*) FILTER (WHERE status = 'rescued')::text AS rescued,
        COUNT(*) FILTER (WHERE status = 'rto')::text AS rto,
        COUNT(*) FILTER (WHERE status = 'opted_out')::text AS opted_out,
        COUNT(*) FILTER (WHERE status = 'closed')::text AS closed,
        COUNT(*) FILTER (WHERE status = 'payment_pending')::text AS payment_pending,
        COUNT(*) FILTER (WHERE status = 'needs_ops' OR needs_ops = TRUE)::text AS awaiting_ops,
        COUNT(*) FILTER (WHERE takeover = TRUE)::text AS takeover,
        COUNT(*) FILTER (WHERE reminder_sent_at IS NOT NULL)::text AS reminders,
        COUNT(*) FILTER (WHERE voice_called_at IS NOT NULL)::text AS voice_calls,
        COUNT(*) FILTER (WHERE last_user_at IS NOT NULL)::text AS engaged,
        COUNT(*) FILTER (
          WHERE first_contacted_at IS NOT NULL
            AND status NOT IN ('rescued', 'rto', 'opted_out', 'closed')
        )::text AS active
      FROM conversations`,
    );
    const row = totals.rows[0];
    const total = Number(row?.total ?? 0);
    const contacted = Number(row?.contacted ?? 0);
    const rescued = Number(row?.rescued ?? 0);
    const rto = Number(row?.rto ?? 0);
    const optedOut = Number(row?.opted_out ?? 0);
    const closed = Number(row?.closed ?? 0);
    const paymentPending = Number(row?.payment_pending ?? 0);
    const awaitingOps = Number(row?.awaiting_ops ?? 0);
    const takeover = Number(row?.takeover ?? 0);
    const reminders = Number(row?.reminders ?? 0);
    const voiceCalls = Number(row?.voice_calls ?? 0);
    const engaged = Number(row?.engaged ?? 0);
    const active = Number(row?.active ?? 0);

    const outcomes = await this.#pool.query<{ action: string; count: string }>(
      `SELECT outcome_action AS action, COUNT(*)::text AS count
       FROM conversations WHERE status = 'rescued' AND outcome_action IS NOT NULL
       GROUP BY outcome_action ORDER BY action`,
    );
    const outcomeMap: Record<string, number> = {};
    for (const outcome of outcomes.rows) outcomeMap[outcome.action] = Number(outcome.count);

    const costRows = await this.#pool.query<{
      total_cost: string;
      rescued_cost: string;
      all_cost: string;
    }>(
      `SELECT
        COALESCE(SUM(cost_entries.amount_inr), 0)::text AS total_cost,
        COALESCE(SUM(cost_entries.amount_inr) FILTER (WHERE c.status = 'rescued'), 0)::text AS rescued_cost,
        COALESCE(SUM(cost_entries.amount_inr), 0)::text AS all_cost
       FROM cost_entries JOIN conversations c ON c.id = cost_entries.conversation_id`,
    );
    const costTotal = Number(costRows.rows[0]?.all_cost ?? 0);
    const rescuedCost = Number(costRows.rows[0]?.rescued_cost ?? 0);

    const timing = await this.#pool.query<{
      median_ms: string | null;
      verified: string;
      median_first_contact_ms: string | null;
      reached_30m: string;
    }>(
      `SELECT
        percentile_cont(0.5) WITHIN GROUP (
          ORDER BY EXTRACT(EPOCH FROM GREATEST(
            outcome_verified_at - COALESCE(ndr_attempted_at, created_at),
            INTERVAL '0'
          )) * 1000
        ) FILTER (WHERE outcome_verified_at IS NOT NULL)::text AS median_ms,
        COUNT(outcome_verified_at)::text AS verified,
        percentile_cont(0.5) WITHIN GROUP (
          ORDER BY EXTRACT(EPOCH FROM GREATEST(
            first_contacted_at - COALESCE(ndr_attempted_at, created_at),
            INTERVAL '0'
          )) * 1000
        ) FILTER (WHERE first_contacted_at IS NOT NULL)::text AS median_first_contact_ms,
        COUNT(*) FILTER (
          WHERE first_contacted_at IS NOT NULL
            AND EXTRACT(EPOCH FROM GREATEST(
              first_contacted_at - COALESCE(ndr_attempted_at, created_at),
              INTERVAL '0'
            )) <= 1800
        )::text AS reached_30m
       FROM conversations`,
    );
    const reachedWithin30Min = Number(timing.rows[0]?.reached_30m ?? 0);
    const intentRows = await this.#pool.query<{ state: string; count: string }>(
      "SELECT state, COUNT(*)::text AS count FROM write_intents GROUP BY state",
    );
    const intents: Record<string, number> = {};
    for (const intent of intentRows.rows) intents[intent.state] = Number(intent.count);

    return {
      total,
      contacted,
      rescued,
      rto,
      optedOut,
      closed,
      paymentPending,
      awaitingOps,
      takeover,
      reminders,
      voiceCalls,
      engaged,
      active,
      reachedWithin30Min,
      rescueRate: contacted > 0 ? rescued / contacted : 0,
      rtoRate: contacted > 0 ? rto / contacted : 0,
      reachWithin30MinRate: total > 0 ? reachedWithin30Min / total : 0,
      medianTimeToVerifyMs:
        timing.rows[0]?.median_ms === null || timing.rows[0]?.median_ms === undefined
          ? null
          : Number(timing.rows[0].median_ms),
      medianTimeToFirstContactMs:
        timing.rows[0]?.median_first_contact_ms === null ||
        timing.rows[0]?.median_first_contact_ms === undefined
          ? null
          : Number(timing.rows[0].median_first_contact_ms),
      outcomes: outcomeMap,
      costTotalInr: costTotal,
      costPerRescuedInr: rescued > 0 ? costTotal / rescued : 0,
      rescuedCostInr: rescuedCost,
      intentStates: intents,
    };
  }
}
