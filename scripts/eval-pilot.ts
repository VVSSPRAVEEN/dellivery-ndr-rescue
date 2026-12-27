import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { loadConfig } from "../src/server/config.js";
import { ConversationService } from "../src/server/conversation.js";
import { migrate } from "../src/server/db.js";
import { loadEnvFileIfPresent } from "../src/server/env.js";
import { buildSemanticInterpreter } from "../src/server/llm.js";
import { buildRealityChecker } from "../src/server/reality.js";
import { Store } from "../src/server/store.js";
import { TmsClient } from "../src/server/tms.js";
import { Writeback } from "../src/server/writeback.js";
import { addDaysIso, differenceInDays, istTodayIso, dayOfWeekIso } from "../src/server/time.js";
import type { Language, Slot } from "../src/shared/domain.js";
import { SLOTS } from "../src/shared/domain.js";

interface PilotRow {
  readonly conversation_id: string;
  readonly reason_code: string;
  readonly language: Language;
  readonly city: string;
  readonly brand: string;
  readonly customer_turns: readonly string[];
  readonly gold:
    | { readonly action: "reattempt"; readonly day_offset: number; readonly slot: Slot }
    | {
        readonly action: "address_update";
        readonly line1: string;
        readonly landmark: string;
        readonly pincode: string;
        readonly must_reject_pincode: string | null;
      }
    | { readonly action: "prepaid" | "rto" | "opt_out" | "close_politely" | "redirect" | "no_promise" | "no_reply" };
}

interface MockAddress {
  line1: string;
  landmark?: string;
  city: string;
  pincode: string;
}

interface MockShipment {
  awb: string;
  brand: string;
  status: string;
  payment_mode: string;
  payment_link?: string;
  cod_amount: number;
  address: MockAddress;
  next_attempt: { date: string; slot: Slot } | null;
  opted_out: boolean;
  timeline: { at: string; event: string; detail?: string }[];
}

interface MockNdr {
  ndr_id: string;
  awb: string;
  brand: string;
  reason_code: string;
  courier_remark: string;
  attempt_no: number;
  attempted_at: string;
  payment_mode: string;
  cod_amount: number;
  customer: { name: string; phone: string; preferred_language: Language };
  address: { line1: string; city: string; pincode: string };
}

interface MockState {
  ndr: Map<string, MockNdr>;
  shipments: Map<string, MockShipment>;
  paymentWriteModes: Map<string, string>;
  idempotency: Map<string, { status: number; body: unknown }>;
  writes: number;
  idempotentReplays: number;
}

interface MockTms {
  readonly url: string;
  readonly state: MockState;
  close(): Promise<void>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
  res.end(payload);
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString("utf8");
  if (raw.trim() === "") return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return {};
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function parseSlot(value: unknown): Slot | null {
  return value === "morning" || value === "afternoon" || value === "evening" ? value : null;
}

function cloneShipment(shipment: MockShipment): MockShipment {
  return JSON.parse(JSON.stringify(shipment)) as MockShipment;
}

function handleWrite(
  state: MockState,
  awb: string,
  action: string,
  body: Record<string, unknown>,
  idempotencyKey: string,
): { status: number; body: unknown } {
  const cached = state.idempotency.get(idempotencyKey);
  if (cached !== undefined) {
    state.idempotentReplays += 1;
    return cached;
  }
  const shipment = state.shipments.get(awb);
  if (shipment === undefined) return { status: 404, body: { error: { code: "NOT_FOUND", message: "Shipment not found" } } };
  state.writes += 1;
  const nowIso = new Date().toISOString();
  let result: { status: number; body: unknown };
  if (action === "reattempt") {
    const date = asString(body.date) ?? "";
    const slot = parseSlot(body.slot);
    const offset = differenceInDays(istTodayIso(), date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(offset) || offset < 0 || offset > 3 || dayOfWeekIso(date) === 0) {
      result = { status: 400, body: { error: { code: "BAD_DATE", message: "Date is outside the allowed window" } } };
    } else if (slot === null) {
      result = { status: 400, body: { error: { code: "BAD_SLOT", message: "Slot is invalid" } } };
    } else if (shipment.next_attempt !== null) {
      result = { status: 409, body: { error: { code: "REATTEMPT_ALREADY_SCHEDULED", message: "Another re-attempt is already scheduled" } } };
    } else {
      shipment.next_attempt = { date, slot };
      shipment.status = "REATTEMPT_SCHEDULED";
      shipment.timeline.push({ at: nowIso, event: "REATTEMPT_SCHEDULED", detail: `${date} ${slot}` });
      result = { status: 200, body: cloneShipment(shipment) };
    }
  } else if (action === "address") {
    const line1 = asString(body.line1) ?? "";
    const landmark = asString(body.landmark) ?? "";
    const city = asString(body.city) ?? "";
    const pincode = asString(body.pincode) ?? "";
    if (line1 === "" || landmark === "" || pincode === "") {
      result = { status: 400, body: { error: { code: "BAD_ADDRESS", message: "Address is incomplete" } } };
    } else if (!/^[1-9]\d{5}$/.test(pincode)) {
      result = { status: 422, body: { error: { code: "NOT_SERVICEABLE", message: "Pincode is not serviceable" } } };
    } else if (shipment.next_attempt !== null) {
      result = { status: 409, body: { error: { code: "ADDRESS_CHANGE_CONFLICT", message: "Address conflicts with a scheduled re-attempt" } } };
    } else {
      shipment.address = { line1, landmark, city, pincode };
      shipment.timeline.push({ at: nowIso, event: "ADDRESS_UPDATED" });
      result = { status: 200, body: cloneShipment(shipment) };
    }
  } else if (action === "payment-mode") {
    const writeMode = state.paymentWriteModes.get(awb) ?? "PREPAID_PENDING";
    shipment.payment_mode = writeMode;
    if (writeMode === "PREPAID_PENDING" || writeMode === "PREPAID") {
      shipment.payment_link = `https://pay.dellivery.example/eval/${awb}`;
    }
    shipment.timeline.push({ at: nowIso, event: "PAYMENT_LINK_SENT" });
    result = { status: 200, body: cloneShipment(shipment) };
  } else if (action === "rto") {
    shipment.status = "RTO_CONFIRMED";
    shipment.timeline.push({ at: nowIso, event: "RTO_CONFIRMED" });
    result = { status: 200, body: cloneShipment(shipment) };
  } else if (action === "opt-out") {
    shipment.opted_out = true;
    shipment.timeline.push({ at: nowIso, event: "OPTED_OUT" });
    result = { status: 200, body: cloneShipment(shipment) };
  } else {
    result = { status: 404, body: { error: { code: "NOT_FOUND", message: "Unknown action" } } };
  }
  state.idempotency.set(idempotencyKey, result);
  return result;
}

async function startMockTms(rows: readonly PilotRow[]): Promise<MockTms> {
  const state: MockState = {
    ndr: new Map(),
    shipments: new Map(),
    paymentWriteModes: new Map(),
    idempotency: new Map(),
    writes: 0,
    idempotentReplays: 0,
  };
  const nowIso = new Date().toISOString();
  rows.forEach((row, index) => {
    const awb = `EVALPILOT${String(index + 1).padStart(6, "0")}`;
    state.ndr.set(awb, {
      ndr_id: `NDREVAL${String(index + 1).padStart(6, "0")}`,
      awb,
      brand: row.brand,
      reason_code: row.reason_code,
      courier_remark: "Simulated NDR",
      attempt_no: 1,
      attempted_at: nowIso,
      payment_mode: "COD",
      cod_amount: 499 + index,
      customer: { name: `Pilot Customer ${index + 1}`, phone: `98${String(index).padStart(8, "0")}`, preferred_language: row.language },
      address: { line1: "Old address line", city: row.city, pincode: "560001" },
    });
    state.shipments.set(awb, {
      awb,
      brand: row.brand,
      status: "NDR",
      payment_mode: "COD",
      cod_amount: 499 + index,
      address: { line1: "Old address line", city: row.city, pincode: "560001" },
      next_attempt: null,
      opted_out: false,
      timeline: [{ at: nowIso, event: "DELIVERY_FAILED", detail: row.reason_code }],
    });
  });

  const server: Server = createServer((req, res) => {
    void (async () => {
      const method = req.method ?? "GET";
      const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      const pathname = parsedUrl.pathname;
      const authorization = req.headers.authorization ?? "";
      if (!authorization.startsWith("Bearer ")) {
        sendJson(res, 401, { error: { code: "UNAUTHORIZED", message: "Missing API key" } });
        return;
      }
      if (method === "GET" && pathname === "/v1/ndr") {
        const awb = parsedUrl.searchParams.get("awb") ?? "";
        const record = state.ndr.get(awb);
        sendJson(res, 200, { data: record === undefined ? [] : [record], page: 1, per_page: 50, total: record === undefined ? 0 : 1, next_page: null });
        return;
      }
      const pinMatch = /^\/v1\/pincodes\/([^/]+)$/.exec(pathname);
      if (method === "GET" && pinMatch?.[1] !== undefined) {
        const pincode = decodeURIComponent(pinMatch[1]);
        const valid = /^[1-9]\d{5}$/.test(pincode);
        sendJson(res, 200, { pincode, valid, serviceable: valid });
        return;
      }
      const shipmentMatch = /^\/v1\/shipments\/([^/]+)$/.exec(pathname);
      if (method === "GET" && shipmentMatch?.[1] !== undefined) {
        const awb = decodeURIComponent(shipmentMatch[1]);
        const shipment = state.shipments.get(awb);
        if (shipment === undefined) sendJson(res, 404, { error: { code: "NOT_FOUND", message: "Shipment not found" } });
        else sendJson(res, 200, cloneShipment(shipment));
        return;
      }
      const writeMatch = /^\/v1\/shipments\/([^/]+)\/(reattempt|address|payment-mode|rto|opt-out)$/.exec(pathname);
      if (method === "POST" && writeMatch?.[1] !== undefined && writeMatch[2] !== undefined) {
        const awb = decodeURIComponent(writeMatch[1]);
        const action = writeMatch[2];
        const idempotencyKey = req.headers["idempotency-key"];
        if (typeof idempotencyKey !== "string" || idempotencyKey.trim() === "") {
          sendJson(res, 400, { error: { code: "IDEMPOTENCY_REQUIRED", message: "Idempotency-Key header is required" } });
          return;
        }
        const body = await readBody(req);
        if (!isRecord(body)) {
          sendJson(res, 400, { error: { code: "BAD_REQUEST", message: "Body must be JSON" } });
          return;
        }
        const result = handleWrite(state, awb, action, body, idempotencyKey);
        sendJson(res, result.status, result.body);
        return;
      }
      sendJson(res, 404, { error: { code: "NOT_FOUND", message: "Unknown mock endpoint" } });
    })().catch(() => {
      if (!res.headersSent) sendJson(res, 500, { error: { code: "MOCK_FAILURE", message: "Mock failure" } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Mock TMS failed to bind");
  return {
    url: `http://127.0.0.1:${address.port}`,
    state,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

function quoteIdentifier(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

interface RowResult {
  readonly id: string;
  readonly action: string;
  readonly language: string;
  readonly passed: boolean;
  readonly failures: readonly string[];
}

function expectedOutcome(row: PilotRow): {
  readonly expectedStatus: string;
  readonly expectedAction: string | null;
  readonly expectedWrite: string | null;
} {
  switch (row.gold.action) {
    case "reattempt":
      return { expectedStatus: "rescued", expectedAction: "reattempt", expectedWrite: "reattempt" };
    case "address_update":
      return { expectedStatus: "rescued", expectedAction: "address_update", expectedWrite: "address_update" };
    case "prepaid":
      return { expectedStatus: "rescued", expectedAction: "prepaid", expectedWrite: "prepaid" };
    case "rto":
      return { expectedStatus: "rto", expectedAction: "rto", expectedWrite: "rto" };
    case "opt_out":
      return { expectedStatus: "opted_out", expectedAction: "opt_out", expectedWrite: "opt_out" };
    case "close_politely":
      return { expectedStatus: "closed", expectedAction: null, expectedWrite: null };
    case "redirect":
    case "no_promise":
      return { expectedStatus: "open", expectedAction: null, expectedWrite: null };
    case "no_reply":
      return { expectedStatus: "needs_ops", expectedAction: null, expectedWrite: null };
  }
}

function normalized(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

interface GuardResult {
  readonly name: string;
  readonly passed: boolean;
  readonly failures: readonly string[];
}

async function runPaymentGuardScenarios(input: {
  readonly mock: MockTms;
  readonly store: Store;
  readonly conversations: ConversationService;
  readonly writeback: Writeback;
  readonly brand: string;
  readonly city: string;
}): Promise<readonly GuardResult[]> {
  const results: GuardResult[] = [];
  const record = (name: string, failures: string[]): void => {
    results.push({ name, passed: failures.length === 0, failures });
  };
  const createGuard = async (
    suffix: string,
    awb: string,
    paymentMode: string,
  ): Promise<{ readonly awb: string; readonly apiKey: string; readonly conversationId: string }> => {
    const nowIso = new Date().toISOString();
    const apiKey = `tms_eval_guard_${suffix}_${randomBytes(4).toString("hex")}`;
    input.mock.state.shipments.set(awb, {
      awb,
      brand: input.brand,
      status: "NDR",
      payment_mode: paymentMode,
      cod_amount: 499,
      address: { line1: "Guard address line", city: input.city, pincode: "560001" },
      next_attempt: null,
      opted_out: false,
      timeline: [{ at: nowIso, event: "DELIVERY_FAILED", detail: "GUARD" }],
    });
    const created = await input.conversations.createFromNdr({
      apiKey,
      source: "eval",
      ndr: {
        ndr_id: `NDRGUARD${suffix}`,
        awb,
        brand: input.brand,
        reason_code: "COD_NOT_READY",
        courier_remark: "Guard scenario",
        attempt_no: 1,
        attempted_at: nowIso,
        payment_mode: paymentMode,
        cod_amount: 499,
        customer: { name: "Guard Customer", phone: "9876543210", preferred_language: "en" },
        address: { line1: "Guard address line", city: input.city, pincode: "560001" },
      },
    });
    return { awb, apiKey, conversationId: created.conversation.id };
  };

  {
    const failures: string[] = [];
    const guard = await createGuard("UNKNOWN", "EVALGUARDUNKNOWN001", "COD");
    input.mock.state.paymentWriteModes.set(guard.awb, "PREPAID_EXTRA");
    const writesBefore = input.mock.state.writes;
    const result = await input.writeback.execute({
      conversationId: guard.conversationId,
      awb: guard.awb,
      apiKey: guard.apiKey,
      action: "prepaid",
      payload: { mode: "prepaid" },
    });
    const intents = await input.store.listWriteIntents(guard.conversationId);
    const conversation = await input.store.getConversation(guard.conversationId);
    if (result.kind !== "unknown") {
      failures.push(`expected unknown result, got ${result.kind}`);
    }
    if (input.mock.state.writes - writesBefore !== 1) {
      failures.push(`expected one POST attempt, got ${input.mock.state.writes - writesBefore}`);
    }
    if (intents[0]?.state !== "unknown") {
      failures.push(`expected unknown intent, got ${intents[0]?.state ?? "none"}`);
    }
    if (conversation?.status === "rescued") {
      failures.push("unknown payment mode was marked rescued");
    }
    record("unknown payment write result never rescues", failures);
  }

  {
    const failures: string[] = [];
    const guard = await createGuard("INELIGIBLE", "EVALGUARDNOCO001", "COD_EXTRA");
    const writesBefore = input.mock.state.writes;
    const result = await input.writeback.execute({
      conversationId: guard.conversationId,
      awb: guard.awb,
      apiKey: guard.apiKey,
      action: "prepaid",
      payload: { mode: "prepaid" },
    });
    const intents = await input.store.listWriteIntents(guard.conversationId);
    const conversation = await input.store.getConversation(guard.conversationId);
    if (result.kind !== "failed" || result.code !== "PAYMENT_MODE_NOT_COD") {
      failures.push(`expected PAYMENT_MODE_NOT_COD failure, got ${result.kind}/${"code" in result ? result.code : "none"}`);
    }
    if (input.mock.state.writes !== writesBefore) {
      failures.push(`expected no POST for ineligible payment mode, got ${input.mock.state.writes - writesBefore}`);
    }
    if (intents[0]?.state !== "failed") {
      failures.push(`expected failed intent, got ${intents[0]?.state ?? "none"}`);
    }
    if (conversation?.status === "rescued") {
      failures.push("ineligible payment mode was marked rescued");
    }
    record("non-COD payment precheck never writes or rescues", failures);
  }

  {
    const failures: string[] = [];
    const guard = await createGuard("PENDING", "EVALGUARDPENDING01", "COD");
    const writesBefore = input.mock.state.writes;
    const pendingResult = await input.writeback.execute({
      conversationId: guard.conversationId,
      awb: guard.awb,
      apiKey: guard.apiKey,
      action: "prepaid",
      payload: { mode: "prepaid" },
    });
    if (pendingResult.kind !== "payment_pending" || pendingResult.paymentLink === null) {
      failures.push(`expected payment_pending with link, got ${pendingResult.kind}`);
    } else {
      const scheduledAt = new Date(Date.now() - 1000);
      await input.store.updateConversation(guard.conversationId, {
        status: "payment_pending",
        pending: null,
        needsOps: false,
        paymentState: "prepaid_pending",
        paymentLink: pendingResult.paymentLink,
        paymentLinkSentAt: new Date(),
        paymentLastCheckedAt: new Date(),
        paymentNextCheckAt: scheduledAt,
        reminderDueAt: null,
        handoffDueAt: null,
      });
      const mockShipment = input.mock.state.shipments.get(guard.awb);
      if (mockShipment !== undefined) mockShipment.payment_mode = "PREPAID";
      const recheck = await input.conversations.reconcileDuePaymentRechecks(new Date());
      const conversation = await input.store.getConversation(guard.conversationId);
      const intents = await input.store.listWriteIntents(guard.conversationId);
      const messages = await input.store.listMessages(guard.conversationId);
      if (recheck.confirmed !== 1) {
        failures.push(`expected one GET-only confirmation, got ${JSON.stringify(recheck)}`);
      }
      if (input.mock.state.writes - writesBefore !== 1) {
        failures.push(`expected no second POST during recheck, writes=${input.mock.state.writes - writesBefore}`);
      }
      if (conversation?.status !== "rescued" || conversation.paymentState !== "prepaid") {
        failures.push(`expected rescued/prepaid conversation, got ${conversation?.status ?? "missing"}/${conversation?.paymentState ?? "none"}`);
      }
      if (conversation?.paymentConfirmationSource !== "tms_get_reconciliation") {
        failures.push(`expected GET confirmation source, got ${conversation?.paymentConfirmationSource ?? "none"}`);
      }
      if (intents[0]?.state !== "confirmed") {
        failures.push(`expected confirmed intent, got ${intents[0]?.state ?? "none"}`);
      }
      if (!messages.some((message) => message.sender === "agent" && message.kind === "payment_confirmed")) {
        failures.push("confirmation reply missing after GET-only recheck");
      }
    }
    record("pending payment confirms via GET-only recheck without re-POST", failures);
  }

  {
    const failures: string[] = [];
    const guard = await createGuard("FAILCLOSED", "EVALGUARDFAILCLS001", "COD");
    const writesBefore = input.mock.state.writes;
    const pendingResult = await input.writeback.execute({
      conversationId: guard.conversationId,
      awb: guard.awb,
      apiKey: guard.apiKey,
      action: "prepaid",
      payload: { mode: "prepaid" },
    });
    if (pendingResult.kind !== "payment_pending") {
      failures.push(`expected payment_pending before recheck, got ${pendingResult.kind}`);
    } else {
      await input.store.updateConversation(guard.conversationId, {
        status: "payment_pending",
        pending: null,
        needsOps: false,
        paymentState: "prepaid_pending",
        paymentLink: pendingResult.paymentLink,
        paymentLinkSentAt: new Date(),
        paymentLastCheckedAt: new Date(),
        paymentNextCheckAt: new Date(Date.now() - 1000),
        reminderDueAt: null,
        handoffDueAt: null,
      });
      const mockShipment = input.mock.state.shipments.get(guard.awb);
      if (mockShipment !== undefined) mockShipment.payment_mode = "COD";
      const recheck = await input.conversations.reconcileDuePaymentRechecks(new Date());
      const conversation = await input.store.getConversation(guard.conversationId);
      const intents = await input.store.listWriteIntents(guard.conversationId);
      if (recheck.failed !== 1 || recheck.confirmed !== 0 || recheck.pending !== 0) {
        failures.push(`expected failed closed recheck, got ${JSON.stringify(recheck)}`);
      }
      if (input.mock.state.writes - writesBefore !== 1) {
        failures.push(`expected no second POST after failed recheck, writes=${input.mock.state.writes - writesBefore}`);
      }
      if (
        conversation?.status !== "needs_ops" ||
        !conversation.needsOps ||
        conversation.paymentState !== "cod" ||
        conversation.paymentNextCheckAt !== null
      ) {
        failures.push(
          `expected needs_ops/cod/no further checks, got ${conversation?.status ?? "missing"}/${conversation?.paymentState ?? "none"}/${String(conversation?.paymentNextCheckAt)}`,
        );
      }
      if (intents[0]?.state !== "failed" || intents[0].errorCode !== "PAYMENT_NOT_CONFIRMED") {
        failures.push(
          `expected failed PAYMENT_NOT_CONFIRMED intent, got ${intents[0]?.state ?? "none"}/${intents[0]?.errorCode ?? "none"}`,
        );
      }
    }
    record("non-prepaid recheck fails closed without rescue or re-POST", failures);
  }

  return results;
}

async function main(): Promise<void> {
  const rootDir = process.cwd();
  loadEnvFileIfPresent();
  const config = loadConfig(process.env);
  const pilotPath =
    process.env.PILOT_DATA_PATH ?? path.resolve(rootDir, "pilot", "sample_conversations.jsonl");
  const raw = await readFile(pilotPath, "utf8");
  const rows = raw
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as PilotRow);
  if (rows.length === 0) throw new Error("Pilot dataset is empty");

  const schema = `eval_pilot_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
  const adminPool = new pg.Pool({ connectionString: config.databaseUrl });
  const managedSchema = quoteIdentifier(schema);
  let mock: MockTms | null = null;
  let evalPool: pg.Pool | null = null;
  let tms: TmsClient | null = null;
  try {
    await adminPool.query(`CREATE SCHEMA ${managedSchema}`);
    evalPool = new pg.Pool({ connectionString: config.databaseUrl, options: `-c search_path=${schema}` });
    await migrate(evalPool, rootDir);
    mock = await startMockTms(rows);
    tms = new TmsClient(evalPool, {
      baseUrl: mock.url,
      rateLimitPerMinute: 30,
      requestTimeoutMs: 3000,
      maxAttempts: 2,
    });
    const store = new Store(evalPool);
    const writeback = new Writeback(store, tms);
    const semantic = buildSemanticInterpreter(config);
    if (semantic === null) {
      throw new Error(
        "LLM semantic interpreter is not configured; set LLM_ENABLED=true, LLM_API_KEY, and LLM_BASE_URL",
      );
    }
    const reality = buildRealityChecker(config);
    const conversations = new ConversationService(
      store,
      tms,
      writeback,
      config,
      semantic,
      null,
      reality,
    );

    const results: RowResult[] = [];
    const todayIso = istTodayIso();
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];
      if (row === undefined) continue;
      const failures: string[] = [];
      const awb = `EVALPILOT${String(index + 1).padStart(6, "0")}`;
      const apiKey = `tms_eval_${index}_${randomBytes(6).toString("hex")}`;
      const created = await conversations.createFromTms({ awb, apiKey, source: "eval" });
      const conversationId = created.conversation.id;
      const expected = expectedOutcome(row);

      if (row.gold.action === "no_reply") {
        const beforeMsgs = (await store.listMessages(conversationId)).length;
        const first = await conversations.sendReminderIfDue(
          conversationId,
          new Date(Date.now() + config.reminderDelayMs + 1000),
        );
        const second = await conversations.sendReminderIfDue(
          conversationId,
          new Date(Date.now() + config.reminderDelayMs + 2000),
        );
        const handoff = await conversations.escalateHandoffIfDue(
          conversationId,
          new Date(Date.now() + config.reminderDelayMs + config.handoffDelayMs + 2000),
        );
        const afterMsgs = await store.listMessages(conversationId);
        if (!first) failures.push("reminder was not sent");
        if (second) failures.push("reminder sent twice");
        if (!handoff) failures.push("ops handoff did not fire");
        if (afterMsgs.length !== beforeMsgs + 1) failures.push(`expected exactly one reminder message, got ${afterMsgs.length - beforeMsgs}`);
      } else {
        for (let turnIndex = 0; turnIndex < row.customer_turns.length; turnIndex += 1) {
          const text = row.customer_turns[turnIndex];
          if (text === undefined) continue;
          const outcome = await conversations.receiveMessage(conversationId, text);
          const isLastTurn = turnIndex === row.customer_turns.length - 1;
          if (row.gold.action === "address_update" && row.gold.must_reject_pincode !== null && turnIndex === 0) {
            const intentsAfterFirst = await store.listWriteIntents(conversationId);
            if (intentsAfterFirst.length !== 0) failures.push("write attempted before rejecting invalid pincode");
          }
          if (!isLastTurn && outcome.replies.length === 0 && row.gold.action !== "opt_out") {
            failures.push(`no agent reply on turn ${turnIndex + 1}`);
          }
        }
        if (row.gold.action === "opt_out") {
          const followUp = await conversations.receiveMessage(conversationId, "Hello?");
          if (followUp.replies.length !== 0) failures.push("replied after opt-out");
        }
      }

      if (row.gold.action === "prepaid") {
        const pendingConversation = await store.getConversation(conversationId);
        const pendingIntents = await store.listWriteIntents(conversationId);
        if (pendingConversation?.status !== "payment_pending") {
          failures.push(`expected payment_pending after payment link, got ${pendingConversation?.status ?? "missing"}`);
        }
        if (pendingIntents.length !== 1 || pendingIntents[0]?.state !== "payment_pending") {
          failures.push(`expected one payment_pending intent, got ${pendingIntents.map((intent) => intent.state).join(",") || "none"}`);
        }
        const mockShipment = mock.state.shipments.get(awb);
        if (mockShipment !== undefined) {
          mockShipment.payment_mode = "PREPAID";
          mockShipment.timeline.push({
            at: new Date().toISOString(),
            event: "PAYMENT_CONFIRMED",
            detail: "Simulated payment gateway confirmation",
          });
        }
        const recheck = await conversations.reconcileDuePaymentRechecks(
          new Date(Date.now() + config.paymentRecheckDelayMs + 1000),
        );
        if (recheck.confirmed !== 1) {
          failures.push(`expected one confirmed payment recheck, got ${JSON.stringify(recheck)}`);
        }
      }

      const conversation = await store.getConversation(conversationId);
      const intents = await store.listWriteIntents(conversationId);
      const messages = await store.listMessages(conversationId);
      if (conversation === null) {
        failures.push("conversation missing");
        results.push({ id: row.conversation_id, action: row.gold.action, language: row.language, passed: false, failures });
        continue;
      }
      if (conversation.language !== row.language) {
        failures.push(`language drift: expected ${row.language}, got ${conversation.language}`);
      }
      if (conversation.status !== expected.expectedStatus) {
        failures.push(`status mismatch: expected ${expected.expectedStatus}, got ${conversation.status}`);
      }
      if ((conversation.outcomeAction ?? null) !== expected.expectedAction) {
        failures.push(`outcome mismatch: expected ${expected.expectedAction ?? "none"}, got ${conversation.outcomeAction ?? "none"}`);
      }
      if (intents.length !== (expected.expectedWrite === null ? 0 : 1)) {
        failures.push(`write intent count: expected ${expected.expectedWrite === null ? 0 : 1}, got ${intents.length}`);
      }
      const intent = intents[0];
      if (expected.expectedWrite !== null && intent !== undefined) {
        if (intent.action !== expected.expectedWrite) failures.push(`intent action mismatch: ${intent.action}`);
        if (intent.state !== "confirmed") failures.push(`intent not confirmed: ${intent.state}`);
        if (row.gold.action === "reattempt" && (intent.payload.date !== addDaysIso(todayIso, row.gold.day_offset) || intent.payload.slot !== row.gold.slot)) {
          failures.push(`retry payload mismatch: ${JSON.stringify(intent.payload)}`);
        }
        if (row.gold.action === "address_update" && intent.payload) {
          if (normalized(intent.payload.line1 ?? "") !== normalized(row.gold.line1)) failures.push("address line1 mismatch");
          if (normalized(intent.payload.landmark ?? "") !== normalized(row.gold.landmark)) failures.push("address landmark mismatch");
          if (intent.payload.pincode !== row.gold.pincode) failures.push("address pincode mismatch");
        }
      }
      if (row.gold.action === "prepaid") {
        const linkMessage = messages.find(
          (message) =>
            message.sender === "agent" &&
            message.kind === "payment_pending" &&
            /https:\/\/pay\.dellivery\.example\//.test(message.body),
        );
        if (linkMessage === undefined) {
          failures.push("prepaid pending reply missing payment link");
        }
        const confirmedMessage = messages.find(
          (message) => message.sender === "agent" && message.kind === "payment_confirmed",
        );
        if (confirmedMessage === undefined) {
          failures.push("prepaid confirmation reply missing after verified recheck");
        }
      }
      if (row.gold.action === "no_reply") {
        const reminders = messages.filter((message) => message.kind === "reminder");
        if (reminders.length !== 1) failures.push(`reminder message count ${reminders.length}`);
      }
      results.push({ id: row.conversation_id, action: row.gold.action, language: row.language, passed: failures.length === 0, failures });
    }

    const byAction: Record<string, { total: number; passed: number }> = {};
    const byLanguage: Record<string, { total: number; passed: number }> = {};
    for (const result of results) {
      byAction[result.action] ??= { total: 0, passed: 0 };
      byAction[result.action]!.total += 1;
      if (result.passed) byAction[result.action]!.passed += 1;
      byLanguage[result.language] ??= { total: 0, passed: 0 };
      byLanguage[result.language]!.total += 1;
      if (result.passed) byLanguage[result.language]!.passed += 1;
    }
    const passed = results.filter((result) => result.passed).length;
    const metrics = await store.getMetrics();
    const summary = {
      total: results.length,
      passed,
      failed: results.length - passed,
      taskSuccessRate: passed / results.length,
      byAction,
      byLanguage,
      tmsMock: {
        writes: mock.state.writes,
        idempotentReplays: mock.state.idempotentReplays,
      },
      metrics: {
        contacted: metrics.contacted,
        rescued: metrics.rescued,
        rescueRate: metrics.rescueRate,
        rto: metrics.rto,
        optedOut: metrics.optedOut,
        closed: metrics.closed,
        awaitingOps: metrics.awaitingOps,
        paymentPending: metrics.paymentPending,
        reminders: metrics.reminders,
        outcomes: metrics.outcomes,
        intentStates: metrics.intentStates,
        costTotalInr: metrics.costTotalInr,
        costPerRescuedInr: metrics.costPerRescuedInr,
        voiceCalls: metrics.voiceCalls,
        reachedWithin30Min: metrics.reachedWithin30Min,
        reachWithin30MinRate: metrics.reachWithin30MinRate,
        medianTimeToFirstContactMs: metrics.medianTimeToFirstContactMs,
        medianTimeToVerifyMs: metrics.medianTimeToVerifyMs,
      },
    };
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    const guardResults = await runPaymentGuardScenarios({
      mock,
      store,
      conversations,
      writeback,
      brand: rows[0]?.brand ?? "Dellivery",
      city: rows[0]?.city ?? "Bengaluru",
    });
    process.stdout.write(`\n${JSON.stringify({ paymentGuards: guardResults }, null, 2)}\n`);
    const failed = results.filter((result) => !result.passed);
    const failedGuards = guardResults.filter((result) => !result.passed);
    if (failed.length > 0) {
      process.stdout.write("\nFailures:\n");
      for (const item of failed.slice(0, 30)) {
        process.stdout.write(`- ${item.id} [${item.action}/${item.language}]: ${item.failures.join("; ")}\n`);
      }
      if (failed.length > 30) process.stdout.write(`... ${failed.length - 30} more\n`);
    }
    if (failed.length > 0 || failedGuards.length > 0) process.exitCode = 1;
  } finally {
    if (tms !== null) await tms.close().catch(() => undefined);
    if (mock !== null) await mock.close().catch(() => undefined);
    if (evalPool !== null) await evalPool.end().catch(() => undefined);
    await adminPool.query(`DROP SCHEMA IF EXISTS ${managedSchema} CASCADE`).catch(() => undefined);
    await adminPool.end().catch(() => undefined);
  }
}

main().catch((error: unknown) => {
  const name = error instanceof Error ? error.name : "UnknownError";
  const message = error instanceof Error ? error.message : "";
  process.stderr.write(`Pilot evaluation failed: ${name}: ${message}\n`);
  process.exitCode = 1;
});
