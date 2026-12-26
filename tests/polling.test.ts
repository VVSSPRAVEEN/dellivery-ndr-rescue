import { createServer } from "node:http";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import type { NdrEvent } from "../src/shared/domain.js";
import type { ConversationService } from "../src/server/conversation.js";
import { NdrPoller, type NdrPollRunResult } from "../src/server/ndr-poller.js";
import type { Store } from "../src/server/store.js";
import { TmsClient } from "../src/server/tms.js";

function ndr(index: number, overrides: Partial<NdrEvent> = {}): NdrEvent {
  return {
    ndr_id: `NDR${index}`,
    awb: `DLV000${index}`,
    brand: "Bewakoof",
    reason_code: "CUSTOMER_NOT_REACHABLE",
    courier_remark: "Phone switched off",
    attempt_no: 1,
    attempted_at: "2026-12-23T10:00:00.000Z",
    payment_mode: "COD",
    cod_amount: 499,
    customer: { name: "Test Customer", phone: "9800000000", preferred_language: "en" },
    address: { line1: "1 Test Road", city: "Mumbai", pincode: "400001" },
    ...overrides,
  };
}

function limiterPool(): Pool {
  return {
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
}

describe("TMS NDR pagination", () => {
  it("iterates pages via next_page and finds an AWB beyond page 1", async () => {
    const requests: URL[] = [];
    const pages = [
      [ndr(1), ndr(2)],
      [ndr(3, { reason_code: "ADDRESS_ISSUE" })],
    ];
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      requests.push(url);
      const page = Number(url.searchParams.get("page") ?? "1");
      const data = pages[page - 1] ?? [];
      const nextPage = page < pages.length ? page + 1 : null;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          data,
          page,
          per_page: Number(url.searchParams.get("per_page") ?? "50"),
          total: 3,
          next_page: nextPage,
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("Unexpected test server address");
    }
    const tms = new TmsClient(limiterPool(), {
      baseUrl: `http://127.0.0.1:${address.port}`,
      rateLimitPerMinute: 30,
      requestTimeoutMs: 2000,
      maxAttempts: 1,
    });
    try {
      const all = await tms.listNdr("test-key", { status: "open", maxPages: 5 });
      expect(all.map((item) => item.awb)).toEqual(["DLV0001", "DLV0002", "DLV0003"]);
      expect(requests.map((url) => url.searchParams.get("page"))).toEqual(["1", "2"]);
      expect(requests.every((url) => url.searchParams.get("status") === "open")).toBe(true);
      expect(requests.every((url) => url.searchParams.get("per_page") === "50")).toBe(true);

      requests.length = 0;
      const found = await tms.getNdrByAwb("test-key", "DLV0003");
      expect(found.awb).toBe("DLV0003");
      expect(requests.map((url) => url.searchParams.get("page"))).toEqual(["1", "2"]);
      expect(requests.every((url) => url.searchParams.get("awb") === "DLV0003")).toBe(true);
    } finally {
      await tms.close();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error === undefined ? resolve() : reject(error)));
      });
    }
  });
});

describe("NDR feed poller", () => {
  it("creates only unseen AWBs and is idempotent across poll runs", async () => {
    const known = new Set<string>(["DLVEXISTING"]);
    const createdAwbs: string[] = [];
    let feedClosed = false;
    const tms = {
      async *iterNdrPages() {
        if (feedClosed) throw new Error("Feed unavailable");
        yield {
          records: [
            ndr(1, { awb: "DLVEXISTING" }),
            ndr(2, { awb: "DLVNEW1" }),
          ],
          page: 1,
          nextPage: 2,
        };
        yield {
          records: [
            ndr(3, { awb: "DLVNEW1" }),
            ndr(4, { awb: "DLVNEW2", reason_code: "COD_NOT_READY" }),
          ],
          page: 2,
          nextPage: null,
        };
      },
    } as unknown as TmsClient;
    const store = {
      listConversationAwbs: async () => new Set(known),
    } as unknown as Store;
    const conversations = {
      createFromNdr: vi.fn(async (input: { readonly ndr: NdrEvent }) => {
        createdAwbs.push(input.ndr.awb);
        known.add(input.ndr.awb.toUpperCase());
        return { conversation: {}, greeting: "", created: true };
      }),
    } as unknown as ConversationService;
    const runs: NdrPollRunResult[] = [];
    const errors: string[] = [];
    const poller = new NdrPoller({
      tms,
      store,
      conversations,
      apiKeys: ["test-key"],
      intervalMs: 60_000,
      maxPagesPerPoll: 5,
      onRun: (result) => runs.push(result),
      onError: (_error, context) => errors.push(context),
    });

    const first = await poller.runOnce();
    expect(first).toEqual({ polled: 4, created: 2, skipped: 2, failed: 0, feedErrors: 0 });
    expect(createdAwbs).toEqual(["DLVNEW1", "DLVNEW2"]);
    expect(runs).toEqual([first]);
    expect(errors).toEqual([]);

    const second = await poller.runOnce();
    expect(second).toEqual({ polled: 4, created: 0, skipped: 4, failed: 0, feedErrors: 0 });
    expect(conversations.createFromNdr).toHaveBeenCalledTimes(2);

    feedClosed = true;
    const third = await poller.runOnce();
    expect(third).toEqual({ polled: 0, created: 0, skipped: 0, failed: 0, feedErrors: 1 });
    expect(errors).toEqual(["feed"]);
  });
});
