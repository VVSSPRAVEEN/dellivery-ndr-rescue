import type {
  Action,
  PaymentState,
  Shipment,
  ShipmentNextAttempt,
  Slot,
  WritePayload,
} from "../shared/domain.js";
import { normalizePaymentState } from "../shared/domain.js";
import { hashKey, randomToken } from "./crypto.js";
import type { Store, WriteIntentRecord } from "./store.js";
import type { TmsClient } from "./tms.js";

type BodyRecord = Readonly<Record<string, unknown>>;

export type WriteResult =
  | {
      readonly kind: "success";
      readonly code: "CONFIRMED";
      readonly response: BodyRecord;
      readonly paymentLink: string | null;
      readonly nextAttempt: ShipmentNextAttempt | null;
      readonly verifiedBy: "response" | "reconcile" | "already-applied" | "idempotent-replay";
    }
  | {
      readonly kind: "failed";
      readonly code: string;
      readonly status: number | null;
      readonly message: string;
    }
  | {
      readonly kind: "conflict";
      readonly code: string;
      readonly message: string;
      readonly existingNextAttempt: ShipmentNextAttempt | null;
    }
  | {
      readonly kind: "unknown";
      readonly code: string;
      readonly status: number | null;
      readonly message: string;
    }
  | {
      readonly kind: "precheck_unavailable";
      readonly code: string;
      readonly message: string;
    }
  | {
      readonly kind: "payment_pending";
      readonly code: "PAYMENT_PENDING";
      readonly message: string;
      readonly paymentLink: string | null;
      readonly verifiedBy: "response" | "reconcile";
      readonly paymentState: Extract<PaymentState, "prepaid_pending">;
    };

export interface ExecuteWriteInput {
  readonly conversationId: string;
  readonly awb: string;
  readonly apiKey: string;
  readonly action: Action;
  readonly payload: WritePayload;
}

export interface WritebackService {
  execute(input: ExecuteWriteInput): Promise<WriteResult>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): BodyRecord {
  return isRecord(value) ? value : {};
}

function stringValue(record: BodyRecord, key: string): string | null {
  const value = record[key];
  return typeof value === "string" ? value : null;
}

function booleanValue(record: BodyRecord, key: string): boolean | null {
  const value = record[key];
  return typeof value === "boolean" ? value : null;
}

function clean(value: string | undefined | null): string {
  return (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function normaliseSlot(value: unknown): Slot | null {
  return value === "morning" || value === "afternoon" || value === "evening" ? value : null;
}

function readNextAttempt(value: unknown): ShipmentNextAttempt | null {
  if (!isRecord(value)) return null;
  const date = stringValue(value, "date");
  const slot = normaliseSlot(value.slot);
  return date !== null && slot !== null ? { date, slot } : null;
}

function nextAttemptMatches(
  actual: ShipmentNextAttempt | null,
  payload: WritePayload,
): boolean {
  return (
    actual !== null &&
    actual.date === payload.date &&
    actual.slot === payload.slot
  );
}

function addressMatches(state: BodyRecord, payload: WritePayload): boolean {
  if (!isRecord(state.address)) return false;
  const actual = state.address;
  return (
    clean(stringValue(actual, "line1")) === clean(payload.line1) &&
    clean(stringValue(actual, "landmark")) === clean(payload.landmark) &&
    clean(stringValue(actual, "pincode")) === clean(payload.pincode)
  );
}

function paymentLinkOf(record: BodyRecord): string | null {
  const link = stringValue(record, "payment_link");
  if (link === null || link.trim() === "") return null;
  try {
    const parsed = new URL(link);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? link : null;
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

function isRtoStatus(status: string | null): boolean {
  return status !== null && /RTO/i.test(status);
}

function shipmentPaymentState(mode: string | null | undefined): PaymentState {
  return normalizePaymentState(mode ?? null);
}

function verifyState(
  action: Action,
  payload: WritePayload,
  state: BodyRecord,
): {
  readonly ok: boolean;
  readonly paymentLink: string | null;
  readonly nextAttempt: ShipmentNextAttempt | null;
} {
  const paymentLink = paymentLinkOf(state);
  const nextAttempt = readNextAttempt(state.next_attempt);
  switch (action) {
    case "reattempt": {
      const status = stringValue(state, "status");
      const statusOk = status === "REATTEMPT_SCHEDULED";
      const scheduleOk =
        nextAttempt === null
          ? statusOk
          : nextAttempt.date === payload.date && nextAttempt.slot === payload.slot;
      return { ok: statusOk && scheduleOk, paymentLink, nextAttempt };
    }
    case "address_update":
      return { ok: addressMatches(state, payload), paymentLink, nextAttempt };
    case "prepaid": {
      const mode = shipmentPaymentState(stringValue(state, "payment_mode"));
      return { ok: mode === "prepaid", paymentLink, nextAttempt };
    }
    case "rto": {
      const timeline = Array.isArray(state.timeline) ? state.timeline : [];
      const timelineRto = timeline.some(
        (entry) => isRecord(entry) && /RTO/i.test(stringValue(entry, "event") ?? ""),
      );
      return {
        ok: isRtoStatus(stringValue(state, "status")) || timelineRto,
        paymentLink,
        nextAttempt,
      };
    }
    case "opt_out":
      return {
        ok: booleanValue(state, "opted_out") === true,
        paymentLink,
        nextAttempt,
      };
  }
}

function classifyPrecheck(
  action: Action,
  payload: WritePayload,
  shipment: Shipment,
): "already" | "conflict" | "proceed" {
  if (action === "reattempt" && shipment.next_attempt !== null && shipment.next_attempt !== undefined) {
    return nextAttemptMatches(shipment.next_attempt, payload) ? "already" : "conflict";
  }
  if (action === "address_update") {
    const state: Record<string, unknown> = {
      ...(shipment.address === undefined ? {} : { address: shipment.address }),
    };
    if (addressMatches(state, payload)) return "already";
    if (shipment.next_attempt !== null && shipment.next_attempt !== undefined) return "conflict";
    return "proceed";
  }
  if (action === "prepaid" && shipmentPaymentState(shipment.payment_mode) === "prepaid") {
    return "already";
  }
  if (action === "rto" && isRtoStatus(shipment.status)) return "already";
  if (action === "opt_out" && shipment.opted_out === true) return "already";
  return "proceed";
}

function shipmentAsState(shipment: Shipment): BodyRecord {
  return {
    awb: shipment.awb,
    status: shipment.status,
    ...(shipment.payment_mode === undefined ? {} : { payment_mode: shipment.payment_mode }),
    ...(shipment.payment_link === undefined ? {} : { payment_link: shipment.payment_link }),
    ...(shipment.address === undefined ? {} : { address: shipment.address }),
    next_attempt: shipment.next_attempt ?? null,
    ...(shipment.opted_out === undefined ? {} : { opted_out: shipment.opted_out }),
    ...(shipment.timeline === undefined ? {} : { timeline: shipment.timeline }),
  };
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function idempotencyKeyFor(awb: string, action: Action, payload: WritePayload): string {
  const material = canonicalJson({ awb: awb.toUpperCase(), action, payload });
  return `ndr1-${hashKey(material).slice(0, 48)}`;
}

function successFromRecord(
  response: BodyRecord,
  verifiedBy: Extract<WriteResult, { kind: "success" }>["verifiedBy"],
): Extract<WriteResult, { kind: "success" }> {
  return {
    kind: "success",
    code: "CONFIRMED",
    response,
    paymentLink: paymentLinkOf(response),
    nextAttempt: readNextAttempt(response.next_attempt),
    verifiedBy,
  };
}

function successFromIntent(intent: WriteIntentRecord): WriteResult {
  const response = intent.response ?? {};
  const next = readNextAttempt(response.next_attempt);
  return {
    kind: "success",
    code: "CONFIRMED",
    response,
    paymentLink: paymentLinkOf(response),
    nextAttempt: next,
    verifiedBy: "idempotent-replay",
  };
}

function pendingFromIntent(intent: WriteIntentRecord): WriteResult {
  const response = intent.response ?? {};
  return {
    kind: "payment_pending",
    code: "PAYMENT_PENDING",
    message: "Prepaid conversion is awaiting payment confirmation",
    paymentLink: paymentLinkOf(response),
    verifiedBy: "reconcile",
    paymentState: "prepaid_pending",
  };
}

function conflictFromIntent(intent: WriteIntentRecord): WriteResult {
  const response = intent.response ?? {};
  return {
    kind: "conflict",
    code: intent.errorCode ?? "WRITE_CONFLICT",
    message: intent.errorMessage ?? "This change conflicts with the current shipment state",
    existingNextAttempt: readNextAttempt(response.existing_next_attempt),
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "23505"
  );
}

function retryDelayMs(attempts: number): number {
  const baseMs = 30_000;
  const maxMs = 15 * 60_000;
  const exponent = Math.max(0, Math.min(attempts - 1, 5));
  return Math.min(maxMs, baseMs * 2 ** exponent);
}

function nextRetryAt(attempts: number): Date {
  return new Date(Date.now() + retryDelayMs(attempts));
}

const CLAIM_LEASE_MS = 10 * 60_000;

export class Writeback implements WritebackService {
  readonly #store: Store;
  readonly #tms: TmsClient;

  constructor(store: Store, tms: TmsClient) {
    this.#store = store;
    this.#tms = tms;
  }

  async execute(input: ExecuteWriteInput): Promise<WriteResult> {
    const { conversationId, awb, apiKey, action, payload } = input;
    const key = idempotencyKeyFor(awb, action, payload);
    let intent = await this.#store.getWriteIntentByKey(key);
    let created = false;
    if (intent === null) {
      try {
        intent = await this.#store.insertWriteIntent({
          id: `wi_${randomToken(10)}`,
          conversationId,
          action,
          awb,
          idempotencyKey: key,
          payload,
        });
        created = true;
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        intent = await this.#store.getWriteIntentByKey(key);
      }
    }
    if (intent === null) throw new Error("Could not create write intent");

    if (intent.state === "confirmed") return successFromIntent(intent);
    if (intent.state === "conflict") return conflictFromIntent(intent);
    if (intent.state === "payment_pending") return pendingFromIntent(intent);
    if (intent.state === "failed" && intent.nextRetryAt === null) {
      return {
        kind: "failed",
        code: intent.errorCode ?? "WRITE_FAILED",
        status: intent.lastStatus,
        message: intent.errorMessage ?? "The write could not be applied",
      };
    }
    if (
      (intent.state === "unknown" || intent.state === "failed") &&
      intent.nextRetryAt !== null &&
      intent.nextRetryAt.getTime() > Date.now()
    ) {
      return {
        kind: "unknown",
        code: "WRITE_RETRY_SCHEDULED",
        status: intent.lastStatus,
        message: "A write retry or reconciliation is already scheduled",
      };
    }
    if (action === "prepaid" && !created && intent.state !== "pending") {
      if (
        intent.state === "in_progress" &&
        intent.nextRetryAt !== null &&
        intent.nextRetryAt.getTime() > Date.now()
      ) {
        return {
          kind: "unknown",
          code: "WRITE_IN_PROGRESS",
          status: intent.lastStatus,
          message: "A write for this change is already in progress",
        };
      }
      return this.#reconcilePrepaidExisting(input, intent);
    }

    const claimed = await this.#store.claimWriteIntent(intent.id, CLAIM_LEASE_MS);
    if (claimed === null) {
      const latest = await this.#store.getWriteIntent(intent.id);
      if (latest?.state === "confirmed") return successFromIntent(latest);
      if (latest?.state === "conflict") return conflictFromIntent(latest);
      if (
        latest?.state === "payment_pending" ||
        latest?.state === "unknown" ||
        (latest?.state === "failed" && latest.nextRetryAt !== null)
      ) {
        return {
          kind: "unknown",
          code: "WRITE_RETRY_SCHEDULED",
          status: latest.lastStatus,
          message: "A write retry or reconciliation is already scheduled",
        };
      }
      return {
        kind: "unknown",
        code: "WRITE_IN_PROGRESS",
        status: latest?.lastStatus ?? null,
        message: "A write for this change is already in progress",
      };
    }
    intent = claimed;

    let shipment: Shipment;
    try {
      shipment = await this.#tms.getShipment(apiKey, awb);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Shipment state unavailable";
      const attempts = intent.attempts + 1;
      await this.#store.updateWriteIntent(intent.id, {
        state: "failed",
        attempts,
        errorCode: "PRECHECK_UNAVAILABLE",
        errorMessage: message.slice(0, 200),
        lastStatus: null,
        nextRetryAt: nextRetryAt(attempts),
      });
      return {
        kind: "precheck_unavailable",
        code: "PRECHECK_UNAVAILABLE",
        message: "Could not read the current shipment state before writing",
      };
    }

    if (action === "address_update") {
      if (payload.pincode === undefined || payload.pincode === "") {
        await this.#store.updateWriteIntent(intent.id, {
          state: "failed",
          errorCode: "PINCODE_REQUIRED",
          errorMessage: "Address update requires a pincode",
          nextRetryAt: null,
        });
        return {
          kind: "failed",
          code: "PINCODE_REQUIRED",
          status: null,
          message: "Address update requires a pincode",
        };
      }
      try {
        const pincode = await this.#tms.getPincode(apiKey, payload.pincode);
        if (!pincode.valid || !pincode.serviceable) {
          await this.#store.updateWriteIntent(intent.id, {
            state: "failed",
            errorCode: "NOT_SERVICEABLE",
            errorMessage: "Pincode is not serviceable",
            nextRetryAt: null,
          });
          return {
            kind: "failed",
            code: "NOT_SERVICEABLE",
            status: null,
            message: "Pincode is not serviceable",
          };
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Pincode check unavailable";
        const attempts = intent.attempts + 1;
        await this.#store.updateWriteIntent(intent.id, {
          state: "failed",
          attempts,
          errorCode: "PRECHECK_UNAVAILABLE",
          errorMessage: message.slice(0, 200),
          nextRetryAt: nextRetryAt(attempts),
        });
        return {
          kind: "precheck_unavailable",
          code: "PRECHECK_UNAVAILABLE",
          message: "Could not verify the pincode before writing",
        };
      }
    }

    const precheck = classifyPrecheck(action, payload, shipment);
    if (precheck === "already") {
      const state = shipmentAsState(shipment);
      const verify = verifyState(action, payload, state);
      if (verify.ok) {
        await this.#store.updateWriteIntent(intent.id, {
          state: "confirmed",
          errorCode: null,
          errorMessage: null,
          response: state,
          nextRetryAt: null,
          confirmedAt: new Date(),
        });
        return successFromRecord(state, "already-applied");
      }
    }
    if (precheck === "conflict") {
      const existing = shipment.next_attempt ?? null;
      const code =
        action === "reattempt" ? "REATTEMPT_ALREADY_SCHEDULED" : "ADDRESS_CHANGE_CONFLICT";
      const message =
        action === "reattempt"
          ? "A different re-attempt is already scheduled for this shipment"
          : "An address change conflicts with an existing scheduled re-attempt";
      await this.#store.updateWriteIntent(intent.id, {
        state: "conflict",
        errorCode: code,
        errorMessage: message,
        response: { existing_next_attempt: existing },
        nextRetryAt: null,
      });
      return { kind: "conflict", code, message, existingNextAttempt: existing };
    }
    if (action === "prepaid") {
      const paymentState = shipmentPaymentState(shipment.payment_mode);
      if (paymentState === "prepaid_pending") {
        return this.#recordPaymentPending(intent, shipmentAsState(shipment), "reconcile");
      }
      if (paymentState !== "cod") {
        const message = "Prepaid conversion requires an exact COD shipment state";
        const state = shipmentAsState(shipment);
        await this.#store.updateWriteIntent(intent.id, {
          state: "failed",
          errorCode: "PAYMENT_MODE_NOT_COD",
          errorMessage: message,
          response: state,
          nextRetryAt: null,
        });
        return { kind: "failed", code: "PAYMENT_MODE_NOT_COD", status: null, message };
      }
    }

    const attempts = intent.attempts + 1;
    await this.#store.updateWriteIntent(intent.id, {
      state: "in_progress",
      attempts,
      errorCode: null,
      errorMessage: null,
      nextRetryAt: new Date(Date.now() + CLAIM_LEASE_MS),
    });

    const outcome = await this.#tms.writeShipment(apiKey, awb, action, payload, key);

    if (outcome.kind === "hard_failure") {
      await this.#store.updateWriteIntent(intent.id, {
        state: "failed",
        lastStatus: outcome.status,
        errorCode: outcome.code,
        errorMessage: outcome.message.slice(0, 200),
        nextRetryAt: null,
      });
      return {
        kind: "failed",
        code: outcome.code,
        status: outcome.status,
        message: outcome.message,
      };
    }

    if (outcome.kind === "conflict") {
      const state = await this.#readState(input);
      if (state !== null) {
        const reconciled = await this.#reconcileFromState(input, intent, state);
        if (reconciled !== null) return reconciled;
      }
      const code = outcome.code.trim() === "" ? "WRITE_CONFLICT" : outcome.code;
      const message =
        outcome.message.trim() === ""
          ? "TMS rejected the change because the shipment state changed"
          : outcome.message;
      const existing = state === null ? null : readNextAttempt(state.next_attempt);
      await this.#store.updateWriteIntent(intent.id, {
        state: "conflict",
        lastStatus: outcome.status,
        errorCode: code,
        errorMessage: message.slice(0, 200),
        response: { existing_next_attempt: existing },
        nextRetryAt: null,
      });
      return { kind: "conflict", code, message, existingNextAttempt: existing };
    }

    if (outcome.kind === "unknown") {
      const reconciled = await this.#reconcile(input, intent);
      if (reconciled !== null) return reconciled;
      await this.#store.updateWriteIntent(intent.id, {
        state: "unknown",
        lastStatus: outcome.status,
        errorCode: outcome.code,
        errorMessage: outcome.message.slice(0, 200),
        nextRetryAt: nextRetryAt(attempts),
      });
      return {
        kind: "unknown",
        code: outcome.code,
        status: outcome.status,
        message: outcome.message,
      };
    }

    const body = asRecord(outcome.body);
    const verified = verifyState(action, payload, body);
    if (verified.ok) {
      await this.#store.updateWriteIntent(intent.id, {
        state: "confirmed",
        lastStatus: outcome.status,
        errorCode: null,
        errorMessage: null,
        response: body,
        nextRetryAt: null,
        confirmedAt: new Date(),
      });
      return successFromRecord(body, "response");
    }

    const reconciled = await this.#reconcile(input, intent);
    if (reconciled !== null) return reconciled;

    await this.#store.updateWriteIntent(intent.id, {
      state: "unknown",
      lastStatus: outcome.status,
      errorCode: "UNVERIFIED_RESPONSE",
      errorMessage: "TMS returned 2xx but the requested state could not be verified",
      nextRetryAt: nextRetryAt(attempts),
    });
    return {
      kind: "unknown",
      code: "UNVERIFIED_RESPONSE",
      status: outcome.status,
      message: "TMS returned 2xx but the requested state could not be verified",
    };
  }

  async #readState(input: ExecuteWriteInput): Promise<BodyRecord | null> {
    try {
      const shipment = await this.#tms.getShipment(input.apiKey, input.awb);
      return shipmentAsState(shipment);
    } catch (error) {
      if (error instanceof Error) return null;
      throw error;
    }
  }

  async #reconcileFromState(
    input: ExecuteWriteInput,
    intent: WriteIntentRecord,
    state: BodyRecord,
  ): Promise<WriteResult | null> {
    if (input.action === "prepaid") {
      const paymentState = shipmentPaymentState(stringValue(state, "payment_mode"));
      if (paymentState === "prepaid_pending") {
        return this.#recordPaymentPending(intent, state, "reconcile");
      }
      if (paymentState !== "prepaid") return null;
    }
    const verified = verifyState(input.action, input.payload, state);
    if (!verified.ok) return null;
    await this.#store.updateWriteIntent(intent.id, {
      state: "confirmed",
      errorCode: null,
      errorMessage: null,
      response: state,
      nextRetryAt: null,
      confirmedAt: new Date(),
    });
    return successFromRecord(state, "reconcile");
  }

  async #recordPaymentPending(
    intent: WriteIntentRecord,
    state: BodyRecord,
    verifiedBy: "response" | "reconcile",
  ): Promise<WriteResult> {
    await this.#store.updateWriteIntent(intent.id, {
      state: "payment_pending",
      errorCode: "PAYMENT_PENDING",
      errorMessage: "Prepaid conversion is awaiting payment confirmation",
      response: state,
      nextRetryAt: null,
    });
    return {
      kind: "payment_pending",
      code: "PAYMENT_PENDING",
      message: "Prepaid conversion is awaiting payment confirmation",
      paymentLink: paymentLinkOf(state),
      verifiedBy,
      paymentState: "prepaid_pending",
    };
  }

  async #reconcilePrepaidExisting(
    input: ExecuteWriteInput,
    intent: WriteIntentRecord,
  ): Promise<WriteResult> {
    let shipment: Shipment;
    try {
      shipment = await this.#tms.getShipment(input.apiKey, input.awb);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Shipment state unavailable";
      const attempts = intent.attempts + 1;
      await this.#store.updateWriteIntent(intent.id, {
        state: intent.state === "failed" ? "failed" : "unknown",
        attempts,
        errorCode: "PAYMENT_RECONCILE_UNAVAILABLE",
        errorMessage: message.slice(0, 200),
        lastStatus: null,
        nextRetryAt: nextRetryAt(attempts),
      });
      return {
        kind: "precheck_unavailable",
        code: "PAYMENT_RECONCILE_UNAVAILABLE",
        message: "Could not read the shipment state while reconciling prepaid conversion",
      };
    }

    const state = shipmentAsState(shipment);
    const paymentState = shipmentPaymentState(shipment.payment_mode);
    if (paymentState === "prepaid") {
      await this.#store.updateWriteIntent(intent.id, {
        state: "confirmed",
        errorCode: null,
        errorMessage: null,
        response: state,
        nextRetryAt: null,
        confirmedAt: new Date(),
      });
      return successFromRecord(state, "reconcile");
    }
    if (paymentState === "prepaid_pending") {
      return this.#recordPaymentPending(intent, state, "reconcile");
    }
    const message =
      paymentState === "cod"
        ? "Shipment remains COD; prepaid conversion was not applied and will not be re-sent automatically"
        : "Shipment payment mode is not eligible for prepaid conversion";
    const code = paymentState === "cod" ? "PAYMENT_NOT_CONFIRMED" : "PAYMENT_MODE_NOT_COD";
    await this.#store.updateWriteIntent(intent.id, {
      state: "failed",
      errorCode: code,
      errorMessage: message,
      response: state,
      nextRetryAt: null,
    });
    return { kind: "failed", code, status: intent.lastStatus, message };
  }

  async #reconcile(
    input: ExecuteWriteInput,
    intent: WriteIntentRecord,
  ): Promise<WriteResult | null> {
    const state = await this.#readState(input);
    if (state === null) return null;
    return this.#reconcileFromState(input, intent, state);
  }
}
