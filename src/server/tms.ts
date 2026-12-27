import { Agent, request } from "undici";
import type { Pool } from "pg";
import { z } from "zod";
import type {
  NdrEvent,
  PincodeResult,
  Shipment,
  ShipmentAddress,
  ShipmentNextAttempt,
  ShipmentTimelineEntry,
  Slot,
  WritePayload,
  Action,
} from "../shared/domain.js";
import { SLOTS } from "../shared/domain.js";
import { NotFoundError, UpstreamError } from "./errors.js";
import { TmsRateLimiter } from "./rate-limit.js";

export interface TmsClientOptions {
  readonly baseUrl: string;
  readonly rateLimitPerMinute: number;
  readonly requestTimeoutMs: number;
  readonly maxAttempts: number;
}

export interface NdrListOptions {
  readonly status?: "open" | "closed";
  readonly perPage?: number;
  readonly maxPages?: number;
}

export interface NdrPage {
  readonly records: readonly NdrEvent[];
  readonly page: number;
  readonly nextPage: number | null;
}

type TmsSendOutcome =
  | { readonly kind: "http"; readonly status: number; readonly headers: Readonly<Record<string, string>>; readonly body: unknown }
  | { readonly kind: "network"; readonly message: string };

export type TmsWriteOutcome =
  | { readonly kind: "success"; readonly status: number; readonly body: unknown }
  | {
      readonly kind: "conflict";
      readonly status: number;
      readonly code: string;
      readonly message: string;
    }
  | {
      readonly kind: "hard_failure";
      readonly status: number;
      readonly code: string;
      readonly message: string;
    }
  | {
      readonly kind: "unknown";
      readonly status: number | null;
      readonly code: string;
      readonly message: string;
    };

const ndrSchema = z
  .object({
    ndr_id: z.string(),
    awb: z.string(),
    brand: z.string(),
    reason_code: z.string(),
    courier_remark: z.string().default(""),
    attempt_no: z.number().default(1),
    attempted_at: z.string(),
    payment_mode: z.string().default("UNKNOWN"),
    cod_amount: z.number().default(0),
    customer: z.object({
      name: z.string(),
      phone: z.string(),
      preferred_language: z.string().nullable().default(null),
    }),
    address: z.object({
      line1: z.string(),
      city: z.string(),
      pincode: z.string(),
    }),
  })
  .passthrough();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" ? value : null;
}

function readOptionalString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return null;
  return null;
}

function readBoolean(record: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const value = record[key];
  return typeof value === "boolean" ? value : fallback;
}

function readSlot(value: unknown): Slot | null {
  const parsed = z.enum(SLOTS).safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parseNdrRecord(value: unknown): NdrEvent {
  const parsed = ndrSchema.safeParse(value);
  if (!parsed.success) throw new UpstreamError("TMS returned a malformed NDR record");
  return {
    ...parsed.data,
    customer: {
      name: parsed.data.customer.name,
      phone: parsed.data.customer.phone,
      preferred_language:
        parsed.data.customer.preferred_language === "en" ||
        parsed.data.customer.preferred_language === "hi" ||
        parsed.data.customer.preferred_language === "hinglish" ||
        parsed.data.customer.preferred_language === "ta"
          ? parsed.data.customer.preferred_language
          : null,
    },
  };
}

function nextPageFromBody(body: Record<string, unknown>, currentPage: number): number | null {
  const meta = isRecord(body.meta) ? body.meta : null;
  const raw = body.next_page !== undefined ? body.next_page : meta?.next_page;
  if (raw === null || raw === undefined) return null;
  const parsed =
    typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw) : NaN;
  if (!Number.isInteger(parsed) || parsed <= currentPage) return null;
  return parsed;
}

function parseNextAttempt(value: unknown): ShipmentNextAttempt | null {
  if (!isRecord(value)) return null;
  const date = readString(value, "date");
  const slot = readSlot(value.slot);
  if (date === null || slot === null) return null;
  return { date, slot };
}

function parseAddress(value: unknown): ShipmentAddress | null {
  if (!isRecord(value)) return null;
  const line1 = readString(value, "line1");
  const pincode = readString(value, "pincode");
  if (line1 === null || pincode === null) return null;
  const city = readOptionalString(value, "city");
  const landmark = readOptionalString(value, "landmark");
  return {
    line1,
    pincode,
    ...(city === null ? {} : { city }),
    ...(landmark === null ? {} : { landmark }),
  };
}

function parseTimeline(value: unknown): ShipmentTimelineEntry[] {
  if (!Array.isArray(value)) return [];
  const entries: ShipmentTimelineEntry[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const at = readString(item, "at");
    const event = readString(item, "event");
    if (at === null || event === null) continue;
    const detail = readOptionalString(item, "detail");
    entries.push({ at, event, ...(detail === null ? {} : { detail }) });
  }
  return entries;
}

function parseShipment(value: unknown, fallbackAwb: string): Shipment {
  if (!isRecord(value)) throw new UpstreamError("TMS returned a malformed shipment");
  const awb = readString(value, "awb") ?? fallbackAwb;
  const status = readString(value, "status");
  if (status === null) throw new UpstreamError("TMS shipment is missing status");
  const brand = readOptionalString(value, "brand");
  const paymentMode = readOptionalString(value, "payment_mode");
  const paymentLink = readOptionalString(value, "payment_link");
  const address = parseAddress(value.address);
  const nextAttempt = parseNextAttempt(value.next_attempt);
  return {
    awb,
    status,
    ...(brand === null ? {} : { brand }),
    ...(paymentMode === null ? {} : { payment_mode: paymentMode }),
    ...(paymentLink === null ? {} : { payment_link: paymentLink }),
    ...(address === null ? {} : { address }),
    next_attempt: nextAttempt,
    opted_out: readBoolean(value, "opted_out", false),
    timeline: parseTimeline(value.timeline),
  };
}

function extractError(body: unknown): { readonly code: string; readonly message: string } {
  if (!isRecord(body)) return { code: "TMS_ERROR", message: "TMS request failed" };
  const error = body.error;
  if (isRecord(error)) {
    return {
      code: readString(error, "code") ?? "TMS_ERROR",
      message: (readString(error, "message") ?? "TMS request failed").slice(0, 240),
    };
  }
  return {
    code: readString(body, "code") ?? "TMS_ERROR",
    message: (readString(body, "message") ?? "TMS request failed").slice(0, 240),
  };
}

function parseBody(text: string): unknown {
  if (text.trim() === "") return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch (error) {
    if (error instanceof SyntaxError) return { raw: text.slice(0, 500) };
    throw error;
  }
}

function retryAfterMs(headers: Readonly<Record<string, string>>): number | null {
  const raw = headers["retry-after"];
  if (raw === undefined) return null;
  const asNumber = Number(raw);
  if (Number.isFinite(asNumber) && asNumber >= 0) return Math.min(65_000, asNumber * 1000);
  const dateMs = Date.parse(raw);
  if (Number.isNaN(dateMs)) return null;
  return Math.min(65_000, Math.max(0, dateMs - Date.now()));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class TmsClient {
  readonly #config: TmsClientOptions;
  readonly #limiter: TmsRateLimiter;
  readonly #agent: Agent;

  constructor(pool: Pool, options: TmsClientOptions) {
    this.#config = options;
    this.#limiter = new TmsRateLimiter(pool, options.rateLimitPerMinute);
    this.#agent = new Agent({
      connections: 32,
      headersTimeout: options.requestTimeoutMs,
      bodyTimeout: options.requestTimeoutMs,
      connect: { timeout: Math.min(3000, options.requestTimeoutMs) },
    });
  }

  async close(): Promise<void> {
    await this.#agent.close();
  }

  async getNdrByAwb(apiKey: string, awb: string): Promise<NdrEvent> {
    const wanted = awb.trim().toUpperCase();
    if (wanted === "") throw new UpstreamError("AWB is required to find an NDR");
    let page = 1;
    const seenPages = new Set<number>();
    for (let fetched = 0; fetched < 1000; fetched += 1) {
      if (seenPages.has(page)) break;
      seenPages.add(page);
      const result = await this.#fetchNdrPage(apiKey, { awb, page, perPage: 50 });
      const found = result.records.find((record) => record.awb.trim().toUpperCase() === wanted);
      if (found !== undefined) return found;
      if (result.nextPage === null) break;
      page = result.nextPage;
    }
    throw new NotFoundError(`No NDR found for ${awb}`);
  }

  async *iterNdrPages(apiKey: string, options: NdrListOptions = {}): AsyncGenerator<NdrPage> {
    const perPage = Math.min(50, Math.max(1, Math.trunc(options.perPage ?? 50)));
    const maxPages = Math.max(1, Math.trunc(options.maxPages ?? 1000));
    let page = 1;
    const seenPages = new Set<number>();
    for (let fetched = 0; fetched < maxPages; fetched += 1) {
      if (seenPages.has(page)) return;
      seenPages.add(page);
      const result = await this.#fetchNdrPage(apiKey, {
        page,
        perPage,
        ...(options.status === undefined ? {} : { status: options.status }),
      });
      yield result;
      if (result.nextPage === null) return;
      page = result.nextPage;
    }
  }

  async listNdr(apiKey: string, options: NdrListOptions = {}): Promise<readonly NdrEvent[]> {
    const records: NdrEvent[] = [];
    for await (const page of this.iterNdrPages(apiKey, options)) {
      records.push(...page.records);
    }
    return records;
  }

  async #fetchNdrPage(
    apiKey: string,
    input: {
      readonly page: number;
      readonly perPage: number;
      readonly awb?: string;
      readonly status?: "open" | "closed";
    },
  ): Promise<NdrPage> {
    const query = new URLSearchParams({ page: String(input.page), per_page: String(input.perPage) });
    if (input.awb !== undefined) query.set("awb", input.awb);
    if (input.status !== undefined) query.set("status", input.status);
    const outcome = await this.#sendWithRetry(apiKey, "GET", `/v1/ndr?${query.toString()}`);
    if (outcome.kind === "network") {
      throw new UpstreamError("TMS is temporarily unreachable");
    }
    if (outcome.status === 404) throw new NotFoundError("No NDR found");
    if (outcome.status < 200 || outcome.status >= 300) {
      throw new UpstreamError("TMS could not return the NDR list");
    }
    if (!isRecord(outcome.body) || !Array.isArray(outcome.body.data)) {
      throw new UpstreamError("TMS returned a malformed NDR list");
    }
    const records = outcome.body.data.map((item) => parseNdrRecord(item));
    const pageRaw = outcome.body.page;
    const page =
      typeof pageRaw === "number" && Number.isInteger(pageRaw) && pageRaw >= 1 ? pageRaw : input.page;
    return {
      records,
      page,
      nextPage: nextPageFromBody(outcome.body, page),
    };
  }

  async getShipment(apiKey: string, awb: string): Promise<Shipment> {
    const outcome = await this.#sendWithRetry(
      apiKey,
      "GET",
      `/v1/shipments/${encodeURIComponent(awb)}`,
    );
    if (outcome.kind === "network") throw new UpstreamError("TMS is temporarily unreachable");
    if (outcome.status === 404) throw new NotFoundError(`Shipment ${awb} not found in TMS`);
    if (outcome.status < 200 || outcome.status >= 300) {
      throw new UpstreamError("TMS could not return shipment state");
    }
    return parseShipment(outcome.body, awb);
  }

  async getPincode(apiKey: string, pincode: string): Promise<PincodeResult> {
    const outcome = await this.#sendWithRetry(
      apiKey,
      "GET",
      `/v1/pincodes/${encodeURIComponent(pincode)}`,
    );
    if (outcome.kind === "network") throw new UpstreamError("TMS is temporarily unreachable");
    if (outcome.status === 404) {
      return { pincode, valid: false, serviceable: false };
    }
    if (outcome.status < 200 || outcome.status >= 300) {
      throw new UpstreamError("TMS could not verify the pincode");
    }
    if (!isRecord(outcome.body)) throw new UpstreamError("TMS returned a malformed pincode");
    const body = outcome.body;
    return {
      pincode: readString(body, "pincode") ?? pincode,
      valid: readBoolean(body, "valid", false),
      serviceable: readBoolean(body, "serviceable", false),
    };
  }

  async writeShipment(
    apiKey: string,
    awb: string,
    action: Action,
    payload: WritePayload,
    idempotencyKey: string,
  ): Promise<TmsWriteOutcome> {
    const path = writePath(awb, action);
    const body = buildBody(action, payload);
    const outcome = await this.#sendWithRetry(
      apiKey,
      "POST",
      path,
      body,
      idempotencyKey,
      action !== "prepaid",
    );
    if (outcome.kind === "network") {
      return {
        kind: "unknown",
        status: null,
        code: "NETWORK",
        message: "TMS write outcome is unknown after retries",
      };
    }
    if (outcome.status >= 200 && outcome.status < 300) {
      return { kind: "success", status: outcome.status, body: outcome.body };
    }
    const error = extractError(outcome.body);
    if (outcome.status === 409) {
      return {
        kind: "conflict",
        status: outcome.status,
        code: error.code,
        message: error.message,
      };
    }
    if (outcome.status === 429 || outcome.status >= 500) {
      return {
        kind: "unknown",
        status: outcome.status,
        code: error.code,
        message: error.message,
      };
    }
    return {
      kind: "hard_failure",
      status: outcome.status,
      code: error.code,
      message: error.message,
    };
  }

  async #sendWithRetry(
    apiKey: string,
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    idempotencyKey?: string,
    retryable = true,
  ): Promise<TmsSendOutcome> {
    const maxAttempts = retryable ? Math.max(1, this.#config.maxAttempts) : 1;
    let last: TmsSendOutcome = { kind: "network", message: "No attempt made" };
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      await this.#limiter.acquire(apiKey);
      const current = await this.#perform(apiKey, method, path, body, idempotencyKey);
      last = current;
      if (current.kind === "network") {
        if (attempt + 1 < maxAttempts) {
          await sleep(backoffMs(attempt));
          continue;
        }
        return current;
      }
      if (current.status === 429) {
        if (attempt + 1 < maxAttempts) {
          await sleep(retryAfterMs(current.headers) ?? backoffMs(attempt));
          continue;
        }
        return current;
      }
      if (current.status >= 500) {
        if (attempt + 1 < maxAttempts) {
          await sleep(backoffMs(attempt));
          continue;
        }
        return current;
      }
      return current;
    }
    return last;
  }

  async #perform(
    apiKey: string,
    method: "GET" | "POST",
    path: string,
    body: unknown,
    idempotencyKey?: string,
  ): Promise<TmsSendOutcome> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${apiKey}`,
      accept: "application/json",
    };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (idempotencyKey !== undefined) headers["idempotency-key"] = idempotencyKey;
    try {
      const response = await request(`${this.#config.baseUrl}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.#config.requestTimeoutMs),
        dispatcher: this.#agent,
      });
      const text = await response.body.text();
      const responseHeaders: Record<string, string> = {};
      const retryAfterHeader = response.headers["retry-after"];
      if (typeof retryAfterHeader === "string") responseHeaders["retry-after"] = retryAfterHeader;
      return {
        kind: "http",
        status: response.statusCode,
        headers: responseHeaders,
        body: parseBody(text),
      };
    } catch (error) {
      if (error instanceof Error) {
        return { kind: "network", message: `${error.name}: ${error.message}`.slice(0, 240) };
      }
      return { kind: "network", message: "Unknown network failure" };
    }
  }
}

function writePath(awb: string, action: Action): string {
  const encoded = encodeURIComponent(awb);
  switch (action) {
    case "reattempt":
      return `/v1/shipments/${encoded}/reattempt`;
    case "address_update":
      return `/v1/shipments/${encoded}/address`;
    case "prepaid":
      return `/v1/shipments/${encoded}/payment-mode`;
    case "rto":
      return `/v1/shipments/${encoded}/rto`;
    case "opt_out":
      return `/v1/shipments/${encoded}/opt-out`;
  }
}

function buildBody(action: Action, payload: WritePayload): Readonly<Record<string, unknown>> {
  switch (action) {
    case "reattempt":
      return {
        date: payload.date ?? "",
        slot: payload.slot ?? "morning",
        note: payload.note ?? "Customer confirmed via Dellivery NDR chat",
      };
    case "address_update":
      return {
        line1: payload.line1 ?? "",
        landmark: payload.landmark ?? "",
        city: payload.city ?? "",
        pincode: payload.pincode ?? "",
      };
    case "prepaid":
      return { mode: "prepaid" };
    case "rto":
      return { reason: payload.reason ?? "CUSTOMER_REQUESTED_RTO" };
    case "opt_out":
      return {};
  }
}

function backoffMs(attempt: number): number {
  return Math.min(4000, 250 * 2 ** attempt);
}
