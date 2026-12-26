import { createServer } from "node:http";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import type { Shipment, ShipmentNextAttempt, WritePayload } from "../src/shared/domain.js";
import type {
  Store,
  WriteIntentInsert,
  WriteIntentPatch,
  WriteIntentRecord,
} from "../src/server/store.js";
import { TmsClient, type TmsWriteOutcome } from "../src/server/tms.js";
import { Writeback, idempotencyKeyFor } from "../src/server/writeback.js";

const awb = "DLV717C100001";
const payload: WritePayload = {
  date: "2026-12-24",
  slot: "evening",
  note: "Call before arrival",
};

function applyPatch(record: WriteIntentRecord, patch: WriteIntentPatch): WriteIntentRecord {
  return {
    ...record,
    ...(patch.state === undefined ? {} : { state: patch.state }),
    ...(patch.attempts === undefined ? {} : { attempts: patch.attempts }),
    ...(patch.lastStatus === undefined ? {} : { lastStatus: patch.lastStatus }),
    ...(patch.errorCode === undefined ? {} : { errorCode: patch.errorCode }),
    ...(patch.errorMessage === undefined ? {} : { errorMessage: patch.errorMessage }),
    ...(patch.response === undefined ? {} : { response: patch.response }),
    ...(patch.nextRetryAt === undefined ? {} : { nextRetryAt: patch.nextRetryAt }),
    ...(patch.confirmedAt === undefined ? {} : { confirmedAt: patch.confirmedAt }),
    updatedAt: new Date(),
  };
}

function intentRecord(overrides: Partial<WriteIntentRecord> = {}): WriteIntentRecord {
  const now = new Date("2026-12-23T10:00:00.000Z");
  return {
    id: "wi_existing_1",
    conversationId: "conv_existing_1",
    action: "reattempt",
    awb,
    idempotencyKey: idempotencyKeyFor(awb, "reattempt", payload),
    payload,
    state: "unknown",
    attempts: 1,
    lastStatus: null,
    errorCode: "NETWORK_TIMEOUT",
    errorMessage: "TMS did not respond",
    response: null,
    nextRetryAt: new Date("2026-12-23T11:00:00.000Z"),
    confirmedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeFakeStore(initial: WriteIntentRecord | null = null): {
  readonly store: Store;
  readonly updates: WriteIntentPatch[];
  readonly current: () => WriteIntentRecord | null;
} {
  const now = new Date("2026-12-23T10:00:00.000Z");
  let current: WriteIntentRecord | null = initial;
  const updates: WriteIntentPatch[] = [];
  const store = {
    async getWriteIntentByKey(_key: string): Promise<WriteIntentRecord | null> {
      void _key;
      return current;
    },
    async insertWriteIntent(input: WriteIntentInsert): Promise<WriteIntentRecord> {
      current = {
        id: input.id,
        conversationId: input.conversationId,
        action: input.action,
        awb: input.awb,
        idempotencyKey: input.idempotencyKey,
        payload: input.payload,
        state: "pending",
        attempts: 0,
        lastStatus: null,
        errorCode: null,
        errorMessage: null,
        response: null,
        nextRetryAt: null,
        confirmedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      return current;
    },
    async updateWriteIntent(
      _id: string,
      patch: WriteIntentPatch,
    ): Promise<WriteIntentRecord | null> {
      void _id;
      updates.push(patch);
      if (current === null) return null;
      current = applyPatch(current, patch);
      return current;
    },
    async getWriteIntent(_id: string): Promise<WriteIntentRecord | null> {
      void _id;
      return current;
    },
    async claimWriteIntent(_id: string, leaseMs: number): Promise<WriteIntentRecord | null> {
      void _id;
      if (current === null) return null;
      if (current.state === "confirmed" || current.state === "conflict") return null;
      const now = Date.now();
      const leaseActive = current.nextRetryAt !== null && current.nextRetryAt.getTime() > now;
      if (current.state === "in_progress" && leaseActive) return null;
      if (current.state === "unknown" && leaseActive) return null;
      current = {
        ...current,
        state: "in_progress",
        nextRetryAt: new Date(now + leaseMs),
        updatedAt: new Date(now),
      };
      return current;
    },
  } as unknown as Store;
  return { store, updates, current: () => current };
}

function shipment(nextAttempt: ShipmentNextAttempt | null): Shipment {
  return {
    awb,
    status: nextAttempt === null ? "NDR_PENDING" : "REATTEMPT_SCHEDULED",
    next_attempt: nextAttempt,
    opted_out: false,
  };
}

const conflictOutcome: TmsWriteOutcome = {
  kind: "conflict",
  status: 409,
  code: "REATTEMPT_ALREADY_SCHEDULED",
  message: "Another re-attempt is already scheduled",
};

function fakeTms(
  shipmentResults: readonly Shipment[],
  outcome: TmsWriteOutcome,
): TmsClient {
  const getShipment = vi.fn();
  for (const result of shipmentResults) getShipment.mockResolvedValueOnce(result);
  return {
    getShipment,
    getPincode: vi.fn(),
    writeShipment: vi.fn(async () => outcome),
  } as unknown as TmsClient;
}

describe("write-intent lease contention", () => {
  it("does not contact TMS while an unknown intent is waiting for its retry", async () => {
    const { store, updates } = makeFakeStore(
      intentRecord({ nextRetryAt: new Date(Date.now() + 60_000) }),
    );
    const tms = fakeTms([], conflictOutcome);
    const writeback = new Writeback(store, tms);

    const result = await writeback.execute({
      conversationId: "conv_existing_1",
      awb,
      apiKey: "tms-key",
      action: "reattempt",
      payload,
    });

    expect(result).toMatchObject({ kind: "unknown", code: "WRITE_RETRY_SCHEDULED" });
    expect(tms.getShipment).not.toHaveBeenCalled();
    expect(tms.writeShipment).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });

  it("reports an active in-progress lease without duplicating the write", async () => {
    const { store, updates } = makeFakeStore(
      intentRecord({
        state: "in_progress",
        nextRetryAt: new Date(Date.now() + 60_000),
      }),
    );
    const tms = fakeTms([], conflictOutcome);
    const writeback = new Writeback(store, tms);

    const result = await writeback.execute({
      conversationId: "conv_existing_1",
      awb,
      apiKey: "tms-key",
      action: "reattempt",
      payload,
    });

    expect(result).toMatchObject({ kind: "unknown", code: "WRITE_IN_PROGRESS" });
    expect(tms.getShipment).not.toHaveBeenCalled();
    expect(tms.writeShipment).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });

  it("replays a confirmed intent without contacting TMS again", async () => {
    const confirmedAt = new Date("2026-12-23T09:55:00.000Z");
    const matching = { date: payload.date ?? "", slot: payload.slot ?? "evening" };
    const { store, updates } = makeFakeStore(
      intentRecord({
        state: "confirmed",
        response: { next_attempt: matching, status: "REATTEMPT_SCHEDULED" },
        nextRetryAt: null,
        confirmedAt,
      }),
    );
    const tms = fakeTms([], conflictOutcome);
    const writeback = new Writeback(store, tms);

    const result = await writeback.execute({
      conversationId: "conv_existing_1",
      awb,
      apiKey: "tms-key",
      action: "reattempt",
      payload,
    });

    expect(result).toMatchObject({
      kind: "success",
      code: "CONFIRMED",
      verifiedBy: "idempotent-replay",
      nextAttempt: matching,
    });
    expect(tms.getShipment).not.toHaveBeenCalled();
    expect(tms.writeShipment).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });

  it("backs off precheck-unavailable retries and increments attempts", async () => {
    const { store, updates, current } = makeFakeStore();
    const getShipment = vi.fn(async () => {
      throw new Error("TMS read timed out");
    });
    const tms = {
      getShipment,
      getPincode: vi.fn(),
      writeShipment: vi.fn(),
    } as unknown as TmsClient;
    const writeback = new Writeback(store, tms);

    const result = await writeback.execute({
      conversationId: "conv_precheck_unavailable",
      awb,
      apiKey: "tms-key",
      action: "reattempt",
      payload,
    });

    expect(result).toMatchObject({ kind: "precheck_unavailable", code: "PRECHECK_UNAVAILABLE" });
    expect(current()).toMatchObject({ state: "failed", attempts: 1, errorCode: "PRECHECK_UNAVAILABLE" });
    expect(updates.at(-1)?.nextRetryAt).toBeInstanceOf(Date);
    expect((updates.at(-1)?.nextRetryAt as Date).getTime()).toBeGreaterThan(Date.now());
    expect(tms.writeShipment).not.toHaveBeenCalled();
  });
});

describe("write-back 409 conflict hardening", () => {
  it("confirms a raced write when reconciliation shows the requested state", async () => {
    const { store, updates, current } = makeFakeStore();
    const matching = { date: payload.date ?? "", slot: "evening" as const };
    const tms = fakeTms(
      [shipment(null), shipment(matching)],
      conflictOutcome,
    );
    const writeback = new Writeback(store, tms);

    const result = await writeback.execute({
      conversationId: "conv_race_success",
      awb,
      apiKey: "tms-key",
      action: "reattempt",
      payload,
    });

    expect(result).toMatchObject({ kind: "success", verifiedBy: "reconcile" });
    expect(current()?.state).toBe("confirmed");
    expect(updates.at(-1)).toMatchObject({ state: "confirmed", errorCode: null });
    expect(tms.writeShipment).toHaveBeenCalledTimes(1);
  });

  it("records a conflict instead of a failed write when another schedule won", async () => {
    const { store, updates, current } = makeFakeStore();
    const otherAttempt: ShipmentNextAttempt = { date: "2026-12-25", slot: "morning" };
    const tms = fakeTms([shipment(null), shipment(otherAttempt)], conflictOutcome);
    const writeback = new Writeback(store, tms);

    const result = await writeback.execute({
      conversationId: "conv_race_conflict",
      awb,
      apiKey: "tms-key",
      action: "reattempt",
      payload,
    });

    expect(result).toEqual({
      kind: "conflict",
      code: "REATTEMPT_ALREADY_SCHEDULED",
      message: "Another re-attempt is already scheduled",
      existingNextAttempt: otherAttempt,
    });
    expect(current()?.state).toBe("conflict");
    expect(updates.at(-1)).toMatchObject({
      state: "conflict",
      lastStatus: 409,
      errorCode: "REATTEMPT_ALREADY_SCHEDULED",
      response: { existing_next_attempt: otherAttempt },
    });
  });

  it("maps an HTTP 409 TMS response to conflict without retrying the write", async () => {
    let requests = 0;
    const server = createServer((request, response) => {
      request.resume();
      requests += 1;
      response.writeHead(409, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          error: {
            code: "REATTEMPT_ALREADY_SCHEDULED",
            message: "Another re-attempt is already scheduled",
          },
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("Unexpected test server address");
    }
    const limiterPool = {
      connect: async () => ({
        query: async (sql: string) => {
          if (sql.includes("COUNT(*)")) {
            return { rows: [{ request_count: 0, oldest_at: null }] };
          }
          return { rows: [] };
        },
        release: () => undefined,
      }),
    } as unknown as Pool;
    const tms = new TmsClient(limiterPool, {
      baseUrl: `http://127.0.0.1:${address.port}`,
      rateLimitPerMinute: 30,
      requestTimeoutMs: 2000,
      maxAttempts: 3,
    });
    try {
      const outcome = await tms.writeShipment(
        "test-key",
        awb,
        "reattempt",
        payload,
        "idem-test-key",
      );
      expect(outcome).toEqual(conflictOutcome);
      expect(requests).toBe(1);
    } finally {
      await tms.close();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error !== undefined) reject(error);
          else resolve();
        });
      });
    }
  });
});
