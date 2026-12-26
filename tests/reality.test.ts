import { createServer, type IncomingMessage } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/server/config.js";
import { ConversationService } from "../src/server/conversation.js";
import { encryptSecret } from "../src/server/crypto.js";
import type {
  MessageClassification,
  SemanticInterpreter,
  SemanticOutcome,
} from "../src/server/llm.js";
import {
  ExaRealityChecker,
  buildRealityChecker,
  type ExaRealityCheckerConfig,
  type RealityCheckInput,
  type RealityChecker,
  type RealityVerdict,
} from "../src/server/reality.js";
import type { Store } from "../src/server/store.js";
import {
  renderConfirmRetry,
  renderRetryReality,
  renderRetrySuccess,
} from "../src/server/templates.js";
import type { TmsClient } from "../src/server/tms.js";
import type { AddressParse, DisruptionHint, RetryParse } from "../src/server/understanding.js";
import type { ExecuteWriteInput, Writeback, WriteResult } from "../src/server/writeback.js";
import type {
  BrandConfig,
  ConversationRecord,
  Language,
  PendingAction,
} from "../src/shared/domain.js";

const TEST_SECRET = "reality-test-application-secret-0123456789";

const baseEnv = {
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  APP_SECRET: TEST_SECRET,
  SESSION_SECRET: "reality-test-session-secret-0123456789",
};

const config = loadConfig({ ...baseEnv, LLM_COST_PER_1K_TOKENS_INR: "0.5" });

const EMPTY_RETRY_PARSE: RetryParse = { dayOffset: null, slot: null, dayIssue: null };
const EMPTY_ADDRESS_PARSE: AddressParse = {
  line1: null,
  landmark: null,
  pincode: null,
  city: null,
};

const WHEN = { dayOffset: 2, dateIso: "2026-12-26", slot: "evening" } as const;

const CLEAR_VERDICT: RealityVerdict = {
  status: "clear",
  source: "exa",
  kind: null,
  dateIso: "2026-12-26",
  city: "Bengaluru",
  label: null,
};

const UNKNOWN_VERDICT: RealityVerdict = {
  status: "unknown",
  source: "none",
  kind: null,
  dateIso: "2026-12-26",
  city: "Bengaluru",
  label: null,
};

const DISRUPTED_VERDICT: RealityVerdict = {
  status: "disrupted",
  source: "exa",
  kind: "weather",
  dateIso: "2026-12-26",
  city: "Bengaluru",
  label: "Cyclone alert",
};

function checkerConfig(overrides: Partial<ExaRealityCheckerConfig> = {}): ExaRealityCheckerConfig {
  return {
    apiKey: "exa-test-key",
    liveEnabled: true,
    checkEnabled: true,
    timeoutMs: 1000,
    cacheTtlMs: 60_000,
    baseUrl: "http://127.0.0.1:1",
    ...overrides,
  };
}

interface CapturedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingMessage["headers"];
  readonly body: Record<string, unknown>;
}

interface StubReply {
  readonly status?: number;
  readonly body?: unknown;
  readonly raw?: string;
}

async function withExaServer(
  respond: (request: CapturedRequest) => StubReply,
  run: (baseUrl: string, requests: readonly CapturedRequest[]) => Promise<void>,
): Promise<void> {
  const requests: CapturedRequest[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      raw += chunk;
    });
    req.on("end", () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        body = {};
      }
      const captured: CapturedRequest = {
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body,
      };
      requests.push(captured);
      const reply = respond(captured);
      res.statusCode = reply.status ?? 200;
      res.setHeader("content-type", "application/json");
      res.end(reply.raw ?? JSON.stringify(reply.body ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("stub server has no port");
  try {
    await run(`http://127.0.0.1:${address.port}`, requests);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ExaRealityChecker static calendar and configuration", () => {
  it("returns static holiday and festival verdicts before calling Exa", async () => {
    const fetchImpl = vi.fn();
    const checker = new ExaRealityChecker(
      checkerConfig({ fetchImpl: fetchImpl as unknown as typeof fetch }),
    );

    await expect(checker.check({ dateIso: "2026-12-25", city: "Bengaluru" })).resolves.toEqual({
      status: "disrupted",
      source: "calendar",
      kind: "holiday",
      dateIso: "2026-12-25",
      city: "Bengaluru",
      label: "Christmas",
    });
    await expect(checker.check({ dateIso: "2026-11-08", city: "Mumbai" })).resolves.toEqual({
      status: "disrupted",
      source: "calendar",
      kind: "festival",
      dateIso: "2026-11-08",
      city: "Mumbai",
      label: "Diwali",
    });
    await expect(checker.check({ dateIso: "2027-10-29", city: "Delhi" })).resolves.toEqual({
      status: "disrupted",
      source: "calendar",
      kind: "festival",
      dateIso: "2027-10-29",
      city: "Delhi",
      label: "Diwali",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("returns clear without live search when checks or live search are disabled", async () => {
    const fetchImpl = vi.fn();
    const fetch = fetchImpl as unknown as typeof fetch;

    const disabled = new ExaRealityChecker(
      checkerConfig({ checkEnabled: false, fetchImpl: fetch }),
    );
    await expect(disabled.check({ dateIso: "2026-12-25", city: "Mumbai" })).resolves.toEqual({
      status: "clear",
      source: "none",
      kind: null,
      dateIso: "2026-12-25",
      city: "Mumbai",
      label: null,
    });

    const calendarOnly = new ExaRealityChecker(
      checkerConfig({ liveEnabled: false, fetchImpl: fetch }),
    );
    await expect(calendarOnly.check({ dateIso: "2026-12-25", city: "Mumbai" })).resolves.toEqual({
      status: "disrupted",
      source: "calendar",
      kind: "holiday",
      dateIso: "2026-12-25",
      city: "Mumbai",
      label: "Christmas",
    });
    await expect(calendarOnly.check({ dateIso: "2026-12-26", city: "Mumbai" })).resolves.toEqual({
      status: "clear",
      source: "calendar",
      kind: null,
      dateIso: "2026-12-26",
      city: "Mumbai",
      label: null,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("returns unknown for invalid dates or live checks without an API key or city", async () => {
    const fetchImpl = vi.fn();
    const fetch = fetchImpl as unknown as typeof fetch;

    const checker = new ExaRealityChecker(checkerConfig({ fetchImpl: fetch }));
    await expect(checker.check({ dateIso: "2026-02-30", city: "Mumbai" })).resolves.toEqual({
      status: "unknown",
      source: "none",
      kind: null,
      dateIso: "2026-02-30",
      city: "Mumbai",
      label: null,
    });

    const noKey = new ExaRealityChecker(checkerConfig({ apiKey: null, fetchImpl: fetch }));
    await expect(noKey.check({ dateIso: "2026-12-26", city: "Mumbai" })).resolves.toEqual({
      status: "unknown",
      source: "none",
      kind: null,
      dateIso: "2026-12-26",
      city: "Mumbai",
      label: null,
    });

    await expect(checker.check({ dateIso: "2026-12-26", city: null })).resolves.toEqual({
      status: "unknown",
      source: "none",
      kind: null,
      dateIso: "2026-12-26",
      city: null,
      label: null,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("ExaRealityChecker live search", () => {
  it("queries Exa with API key, alias city, date, and hint-preferred kind", async () => {
    const now = new Date("2026-12-24T03:30:00.000Z");
    await withExaServer(
      () => ({
        body: {
          results: [
            {
              title: "Pune cyclone alert on 26 December 2026",
              highlights: ["Cyclone warning issued in Pune on 26 December 2026"],
            },
            {
              title: "Bangalore bandh on 27 December 2026",
              highlights: ["Strike called in Bangalore for December 27, 2026"],
            },
            {
              title: "Cyclone alert and bandh in Bangalore on 26 December 2026",
              highlights: [
                "Weather officials warn of a cyclone and transport unions call a bandh in Bangalore on 26 December 2026.",
              ],
            },
          ],
        },
      }),
      async (baseUrl, requests) => {
        const checker = new ExaRealityChecker(
          checkerConfig({ baseUrl, now: () => now }),
        );
        const hints: readonly DisruptionHint[] = [
          { kind: "weather", dateIso: "2026-12-26", city: null },
        ];

        const verdict = await checker.check({
          dateIso: "2026-12-26",
          city: "Bengaluru",
          hints,
        });

        expect(verdict).toEqual({
          status: "disrupted",
          source: "exa",
          kind: "weather",
          dateIso: "2026-12-26",
          city: "Bengaluru",
          label: "Cyclone alert and bandh in Bangalore on 26 December 2026",
        });
        expect(requests).toHaveLength(1);
        const request = requests[0];
        expect(request?.method).toBe("POST");
        expect(request?.url).toBe("/search");
        expect(request?.headers["x-api-key"]).toBe("exa-test-key");
        expect(request?.headers.accept).toBe("application/json");
        expect(request?.headers["content-type"]).toBe("application/json");
        expect(request?.body.type).toBe("auto");
        expect(request?.body.numResults).toBe(5);
        expect(request?.body.contents).toEqual({ highlights: true });
        expect(request?.body.startPublishedDate).toBe("2026-12-03T03:30:00.000Z");
        expect(request?.body.query).toBe(
          "Bengaluru India 2026-12-26 26 December 2026 cyclone heavy rain flood weather alert delivery disruption news",
        );
      },
    );
  });

  it("matches city aliases and multiple date formats and returns clear without evidence", async () => {
    await withExaServer(
      (request) => {
        const query = typeof request.body.query === "string" ? request.body.query : "";
        if (query.startsWith("Chennai ")) {
          return {
            body: {
              results: [
                {
                  title: "Madras strike on 26/12/2026",
                  highlights: ["Bandh called in Madras on 26/12/2026"],
                },
              ],
            },
          };
        }
        if (query.startsWith("Delhi ")) {
          return {
            body: {
              results: [
                {
                  title: "New Delhi festival on December 27, 2026",
                  text: "Celebrations across New Delhi on Dec 27, 2026",
                },
              ],
            },
          };
        }
        return {
          body: {
            results: [
              {
                title: "Mumbai rainfall on 27 Dec 2026",
                text: "Heavy rain in Mumbai on 27 December 2026",
              },
            ],
          },
        };
      },
      async (baseUrl, requests) => {
        const checker = new ExaRealityChecker(checkerConfig({ baseUrl }));

        await expect(
          checker.check({ dateIso: "2026-12-26", city: "Chennai" }),
        ).resolves.toEqual({
          status: "disrupted",
          source: "exa",
          kind: "strike",
          dateIso: "2026-12-26",
          city: "Chennai",
          label: "Madras strike on 26/12/2026",
        });
        await expect(
          checker.check({ dateIso: "2026-12-27", city: "Delhi" }),
        ).resolves.toEqual({
          status: "disrupted",
          source: "exa",
          kind: "festival",
          dateIso: "2026-12-27",
          city: "Delhi",
          label: "New Delhi festival on December 27, 2026",
        });
        await expect(
          checker.check({ dateIso: "2026-12-28", city: "Mumbai" }),
        ).resolves.toEqual({
          status: "clear",
          source: "exa",
          kind: null,
          dateIso: "2026-12-28",
          city: "Mumbai",
          label: null,
        });
        expect(requests).toHaveLength(3);
      },
    );
  });

  it("uses a hint city when the conversation has no address city", async () => {
    await withExaServer(
      () => ({
        body: {
          results: [
            {
              title: "Kolkata bandh on 26 December 2026",
              highlights: ["A 24-hour bandh has been called in Kolkata on 26 December 2026."],
            },
          ],
        },
      }),
      async (baseUrl, requests) => {
        const checker = new ExaRealityChecker(checkerConfig({ baseUrl }));
        const hints: readonly DisruptionHint[] = [
          { kind: "strike", dateIso: null, city: "Kolkata" },
        ];

        const verdict = await checker.check({ dateIso: "2026-12-26", city: null, hints });

        expect(verdict).toEqual({
          status: "disrupted",
          source: "exa",
          kind: "strike",
          dateIso: "2026-12-26",
          city: "Kolkata",
          label: "Kolkata bandh on 26 December 2026",
        });
        expect(requests[0]?.body.query).toBe(
          "Kolkata India 2026-12-26 26 December 2026 strike bandh hartal delivery disruption news",
        );
      },
    );
  });

  it("caches non-unknown verdicts for the TTL and refetches after expiry", async () => {
    let nowMs = Date.parse("2026-12-24T03:30:00.000Z");
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const checker = new ExaRealityChecker(
      checkerConfig({
        fetchImpl: fetchImpl as unknown as typeof fetch,
        now: () => new Date(nowMs),
        cacheTtlMs: 60_000,
      }),
    );

    const first = await checker.check({ dateIso: "2026-12-26", city: "Mumbai" });
    const second = await checker.check({ dateIso: "2026-12-26", city: "  mumbai  " });

    expect(first).toEqual({
      status: "clear",
      source: "exa",
      kind: null,
      dateIso: "2026-12-26",
      city: "Mumbai",
      label: null,
    });
    expect(second).toBe(first);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    nowMs += 60_000;
    const third = await checker.check({ dateIso: "2026-12-26", city: "Mumbai" });
    expect(third).toEqual(first);
    expect(third).not.toBe(first);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("fails open on timeout, network errors, HTTP errors, and invalid payloads without caching", async () => {
    let signal: AbortSignal | null | undefined;
    const timeoutFetch = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          signal = init?.signal;
          signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const timeoutChecker = new ExaRealityChecker(
      checkerConfig({ fetchImpl: timeoutFetch as unknown as typeof fetch, timeoutMs: 25 }),
    );
    await expect(
      timeoutChecker.check({ dateIso: "2026-12-26", city: "Mumbai" }),
    ).resolves.toEqual({
      status: "unknown",
      source: "none",
      kind: null,
      dateIso: "2026-12-26",
      city: "Mumbai",
      label: null,
    });
    expect(signal?.aborted).toBe(true);
    expect(timeoutFetch).toHaveBeenCalledTimes(1);

    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("network down"))
      .mockResolvedValueOnce(new Response("server error", { status: 503 }))
      .mockResolvedValueOnce(new Response("not json", { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ results: "not-an-array" }), { status: 200 }),
      );
    const checker = new ExaRealityChecker(
      checkerConfig({ fetchImpl: fetchImpl as unknown as typeof fetch }),
    );
    const expected = {
      status: "unknown",
      source: "none",
      kind: null,
      dateIso: "2026-12-26",
      city: "Mumbai",
      label: null,
    } as const;

    await expect(checker.check({ dateIso: "2026-12-26", city: "Mumbai" })).resolves.toEqual(
      expected,
    );
    await expect(checker.check({ dateIso: "2026-12-26", city: "Mumbai" })).resolves.toEqual(
      expected,
    );
    await expect(checker.check({ dateIso: "2026-12-26", city: "Mumbai" })).resolves.toEqual(
      expected,
    );
    await expect(checker.check({ dateIso: "2026-12-26", city: "Mumbai" })).resolves.toEqual(
      expected,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });
});

describe("buildRealityChecker", () => {
  it("wires environment configuration and defaults", async () => {
    const defaultChecker = buildRealityChecker(loadConfig(baseEnv));
    await expect(
      defaultChecker.check({ dateIso: "2026-12-26", city: "Mumbai" }),
    ).resolves.toEqual({
      status: "clear",
      source: "calendar",
      kind: null,
      dateIso: "2026-12-26",
      city: "Mumbai",
      label: null,
    });

    const disabledChecker = buildRealityChecker(
      loadConfig({ ...baseEnv, REALITY_CHECK_ENABLED: "false" }),
    );
    await expect(
      disabledChecker.check({ dateIso: "2026-12-25", city: "Mumbai" }),
    ).resolves.toEqual({
      status: "clear",
      source: "none",
      kind: null,
      dateIso: "2026-12-25",
      city: "Mumbai",
      label: null,
    });

    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchImpl);
    const enabledChecker = buildRealityChecker(
      loadConfig({
        ...baseEnv,
        EXA_API_KEY: "  exa-key  ",
        REALITY_TIMEOUT_MS: "1200",
        REALITY_CACHE_TTL_MS: "2000",
      }),
    );
    await expect(
      enabledChecker.check({ dateIso: "2026-12-26", city: "Mumbai" }),
    ).resolves.toEqual({
      status: "clear",
      source: "exa",
      kind: null,
      dateIso: "2026-12-26",
      city: "Mumbai",
      label: null,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const call = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(call[0]).toBe("https://api.exa.ai/search");
    expect(call[1].method).toBe("POST");
    expect(call[1].headers).toEqual(expect.objectContaining({ "x-api-key": "exa-key" }));

    const noKeyChecker = buildRealityChecker(
      loadConfig({ ...baseEnv, REALITY_LIVE_ENABLED: "true" }),
    );
    await expect(
      noKeyChecker.check({ dateIso: "2026-12-26", city: "Mumbai" }),
    ).resolves.toEqual({
      status: "unknown",
      source: "none",
      kind: null,
      dateIso: "2026-12-26",
      city: "Mumbai",
      label: null,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

function baseConversation(overrides: Partial<ConversationRecord> = {}): ConversationRecord {
  const createdAt = new Date("2026-12-24T03:00:00.000Z");
  return {
    id: "conv_reality_test",
    publicToken: "tok_reality_test_public_token_1234567890",
    awb: "DLV717C100001",
    tmsKeyEnc: encryptSecret("eval-key", TEST_SECRET),
    brand: "dellivery",
    customerName: "Asha Rao",
    customerPhone: "9876543210",
    language: "en",
    ndrReason: "CUSTOMER_NOT_REACHABLE",
    ndrAttemptedAt: createdAt,
    paymentMode: "COD",
    codAmount: 499,
    addressLine1: "12 Lake View Road",
    addressCity: "Bengaluru",
    addressPincode: "560001",
    status: "open",
    outcomeAction: null,
    pending: null,
    needsOps: false,
    takeover: false,
    reminderSentAt: null,
    reminderDueAt: null,
    handoffDueAt: null,
    voiceCalledAt: null,
    outcomeVerifiedAt: null,
    firstContactedAt: createdAt,
    lastMessageAt: createdAt,
    lastUserAt: createdAt,
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

const brand: BrandConfig = {
  brand: "dellivery",
  displayName: "Dellivery",
  tone: "friendly",
  allowedActions: ["reattempt", "address_update", "prepaid", "rto"],
  languages: ["en", "hi", "hinglish", "ta"],
};

const retryPending: PendingAction = {
  action: "reattempt",
  stage: "confirming",
  data: {
    dayOffset: 2,
    slot: "evening",
    line1: null,
    landmark: null,
    pincode: null,
    city: null,
  },
};

const collectedRetryPending: PendingAction = {
  action: "reattempt",
  stage: "collecting",
  data: {
    dayOffset: null,
    slot: "evening",
    line1: null,
    landmark: null,
    pincode: null,
    city: null,
  },
};

interface HarnessOptions {
  readonly semantic: SemanticInterpreter;
  readonly reality?: RealityChecker | null;
  readonly pending?: PendingAction | null;
  readonly conversationOverrides?: Partial<ConversationRecord>;
}

function makeConversationHarness(options: HarnessOptions) {
  const state = {
    conversation: baseConversation({
      pending: options.pending ?? null,
      ...options.conversationOverrides,
    }),
  };
  const messages: Array<{ readonly sender: string; readonly text: string; readonly kind: string }> =
    [];
  const timeline: Array<{
    readonly eventType: string;
    readonly detail: Readonly<Record<string, unknown>> | null;
  }> = [];
  const costs: Array<{
    readonly kind: string;
    readonly amountInr: number;
    readonly detail: string | null;
  }> = [];
  const query = vi.fn(async () => ({ rows: [] }));
  const release = vi.fn();
  const connect = vi.fn(async () => ({ query, release }));
  const store = {
    pool: { connect },
    getConversation: vi.fn(async () => state.conversation),
    getBrandConfig: vi.fn(async () => brand),
    listMessages: vi.fn(async () =>
      messages.map((message, index) => ({
        id: index + 1,
        conversationId: "conv_reality_test",
        sender: message.sender,
        body: message.text,
        kind: message.kind,
        createdAt: new Date(),
      })),
    ),
    addMessage: vi.fn(async (_id: string, sender: string, text: string, kind: string) => {
      messages.push({ sender, text, kind });
      return { id: messages.length, conversationId: _id, sender, text, kind, createdAt: new Date() };
    }),
    updateConversation: vi.fn(async (_id: string, patch: object) => {
      state.conversation = { ...state.conversation, ...patch, updatedAt: new Date() };
      return state.conversation;
    }),
    addTimeline: vi.fn(
      async (
        _id: string,
        eventType: string,
        detail: Readonly<Record<string, unknown>> | null = null,
      ) => {
        timeline.push({ eventType, detail });
        return { id: timeline.length, conversationId: _id, eventType, detail, createdAt: new Date() };
      },
    ),
    addCost: vi.fn(
      async (_id: string, kind: string, amountInr: number, detail: string | null = null) => {
        costs.push({ kind, amountInr, detail });
      },
    ),
  } as unknown as Store;
  const outcome: WriteResult = {
    kind: "success",
    code: "CONFIRMED",
    response: { status: "REATTEMPT_SCHEDULED" },
    paymentLink: null,
    nextAttempt: null,
    verifiedBy: "sync",
  };
  const execute = vi.fn(async (_input: ExecuteWriteInput): Promise<WriteResult> => outcome);
  const writeback = { execute } as unknown as Writeback;
  const service = new ConversationService(
    store,
    {} as unknown as TmsClient,
    writeback,
    config,
    options.semantic,
    null,
    options.reality ?? null,
  );
  return { service, state, messages, timeline, costs, execute };
}

function semanticOutcome(
  kind: MessageClassification["kind"],
  overrides: {
    readonly retry?: RetryParse;
    readonly address?: AddressParse;
    readonly disruptions?: readonly DisruptionHint[];
    readonly language?: Language;
  } = {},
): SemanticOutcome {
  return {
    kind: "classified",
    interpretation: {
      intent: kind,
      confidence: 0.93,
      language: overrides.language ?? "en",
      dayOffset: overrides.retry?.dayOffset ?? null,
      slot: overrides.retry?.slot ?? null,
      classification: {
        kind,
        retry: overrides.retry ?? EMPTY_RETRY_PARSE,
        address: overrides.address ?? EMPTY_ADDRESS_PARSE,
      },
      disruptions: overrides.disruptions ?? [],
      model: "stub-model",
      totalTokens: 100,
      costInr: 0.05,
    },
  };
}

const RETAKE_RETRY: RetryParse = { dayOffset: 2, slot: "evening", dayIssue: null };

function fixedReality(verdict: RealityVerdict) {
  return {
    check: vi.fn(async (_input: RealityCheckInput): Promise<RealityVerdict> => verdict),
  };
}

describe("ConversationService reality checks before retry writes", () => {
  it("blocks a disrupted retry confirmation and preserves the chosen slot", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T09:00:00+05:30"));
    const reality = fixedReality(DISRUPTED_VERDICT);
    const harness = makeConversationHarness({
      semantic: { interpret: async () => semanticOutcome("affirmative") },
      reality,
      pending: retryPending,
    });

    const outcome = await harness.service.receiveMessage(
      "conv_reality_test",
      "Yes, please reschedule it",
    );

    expect(reality.check).toHaveBeenCalledWith({
      dateIso: "2026-12-26",
      city: "Bengaluru",
      hints: [],
    });
    expect(harness.execute).not.toHaveBeenCalled();
    expect(outcome.replies).toEqual([renderRetryReality("en", WHEN, DISRUPTED_VERDICT)]);
    expect(outcome.conversation).toMatchObject({
      status: "open",
      needsOps: false,
      pending: collectedRetryPending,
    });
    expect(harness.timeline.map((event) => event.eventType)).toEqual([
      "llm_interpretation",
      "intent_detected",
      "delivery_reality_checked",
    ]);
    expect(harness.timeline[2]?.detail).toEqual({
      status: "disrupted",
      source: "exa",
      kind: "weather",
      date_iso: "2026-12-26",
      city: "Bengaluru",
    });
    expect(harness.messages.at(-1)).toMatchObject({
      sender: "agent",
      kind: "retry_reality",
      text: expect.stringContaining("Cyclone alert"),
    });
  });

  it("allows a clear retry and keeps the reality event when TMS succeeds", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T09:00:00+05:30"));
    const reality = fixedReality(CLEAR_VERDICT);
    const harness = makeConversationHarness({
      semantic: { interpret: async () => semanticOutcome("affirmative") },
      reality,
      pending: retryPending,
    });

    const outcome = await harness.service.receiveMessage(
      "conv_reality_test",
      "Yes, please reschedule it",
    );

    expect(reality.check).toHaveBeenCalledTimes(1);
    expect(harness.execute).toHaveBeenCalledWith({
      conversationId: "conv_reality_test",
      awb: "DLV717C100001",
      apiKey: "eval-key",
      action: "reattempt",
      payload: {
        date: "2026-12-26",
        slot: "evening",
        note: "Customer confirmed via NDR chat",
      },
    });
    expect(outcome.replies).toEqual([renderRetrySuccess("en", WHEN)]);
    expect(outcome.conversation).toMatchObject({
      status: "rescued",
      outcomeAction: "reattempt",
      needsOps: false,
      pending: null,
    });
    expect(outcome.conversation.outcomeVerifiedAt).toEqual(
      new Date("2026-12-24T09:00:00+05:30"),
    );
    expect(harness.timeline.map((event) => event.eventType)).toEqual([
      "llm_interpretation",
      "intent_detected",
      "delivery_reality_checked",
      "write_confirmed",
    ]);
    expect(harness.timeline[2]?.detail).toEqual({
      status: "clear",
      source: "exa",
      kind: null,
      date_iso: "2026-12-26",
      city: "Bengaluru",
    });
    expect(harness.timeline[3]?.detail).toEqual({
      action: "reattempt",
      verified_by: "sync",
    });
    expect(harness.messages.at(-1)).toMatchObject({
      sender: "agent",
      kind: "write_success",
      text: renderRetrySuccess("en", WHEN),
    });
  });

  const failOpenCases: ReadonlyArray<{
    readonly label: string;
    readonly makeReality: () => RealityChecker;
  }> = [
    {
      label: "an unknown verdict",
      makeReality: () => fixedReality(UNKNOWN_VERDICT),
    },
    {
      label: "a thrown error",
      makeReality: () => ({
        check: vi.fn(async (): Promise<RealityVerdict> => {
          throw new Error("Exa unavailable");
        }),
      }),
    },
  ];

  it.each(failOpenCases)("fails open on $label and still writes the retry", async ({ makeReality }) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T09:00:00+05:30"));
    const reality = makeReality();
    const harness = makeConversationHarness({
      semantic: { interpret: async () => semanticOutcome("affirmative") },
      reality,
      pending: retryPending,
    });

    const outcome = await harness.service.receiveMessage(
      "conv_reality_test",
      "Yes, please reschedule it",
    );

    expect(reality.check).toHaveBeenCalledTimes(1);
    expect(harness.execute).toHaveBeenCalledTimes(1);
    expect(outcome.conversation).toMatchObject({
      status: "rescued",
      outcomeAction: "reattempt",
      pending: null,
    });
    expect(outcome.replies).toEqual([renderRetrySuccess("en", WHEN)]);
    expect(harness.timeline.map((event) => event.eventType)).toEqual([
      "llm_interpretation",
      "intent_detected",
      "delivery_reality_checked",
      "write_confirmed",
    ]);
    expect(harness.timeline[2]?.detail).toEqual({
      status: "unknown",
      source: "none",
      kind: null,
      date_iso: "2026-12-26",
      city: "Bengaluru",
    });
  });

  it("checks at confirmation and rechecks at execution, blocking if it becomes disrupted", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T09:00:00+05:30"));
    const reality = {
      check: vi
        .fn(async (_input: RealityCheckInput): Promise<RealityVerdict> => CLEAR_VERDICT)
        .mockResolvedValueOnce(CLEAR_VERDICT)
        .mockResolvedValueOnce(DISRUPTED_VERDICT),
    };
    const interpret = vi
      .fn()
      .mockResolvedValueOnce(semanticOutcome("unknown"))
      .mockResolvedValueOnce(semanticOutcome("affirmative"));
    const harness = makeConversationHarness({
      semantic: { interpret },
      reality,
      pending: retryPending,
    });

    const first = await harness.service.receiveMessage(
      "conv_reality_test",
      "Can you deliver day after tomorrow evening?",
    );

    expect(harness.execute).not.toHaveBeenCalled();
    expect(first.replies).toEqual([renderConfirmRetry("en", WHEN)]);
    expect(first.conversation).toMatchObject({
      status: "open",
      pending: retryPending,
    });
    expect(harness.timeline.map((event) => event.eventType)).toEqual([
      "llm_interpretation",
      "intent_detected",
      "delivery_reality_checked",
    ]);
    expect(harness.timeline[2]?.detail).toEqual({
      status: "clear",
      source: "exa",
      kind: null,
      date_iso: "2026-12-26",
      city: "Bengaluru",
    });
    expect(harness.messages.at(-1)).toMatchObject({
      sender: "agent",
      kind: "retry_confirm",
      text: renderConfirmRetry("en", WHEN),
    });

    const second = await harness.service.receiveMessage("conv_reality_test", "Yes, go ahead");

    expect(reality.check).toHaveBeenCalledTimes(2);
    expect(reality.check).toHaveBeenNthCalledWith(1, {
      dateIso: "2026-12-26",
      city: "Bengaluru",
      hints: [],
    });
    expect(reality.check).toHaveBeenNthCalledWith(2, {
      dateIso: "2026-12-26",
      city: "Bengaluru",
      hints: [],
    });
    expect(harness.execute).not.toHaveBeenCalled();
    expect(second.replies).toEqual([renderRetryReality("en", WHEN, DISRUPTED_VERDICT)]);
    expect(second.conversation).toMatchObject({
      status: "open",
      needsOps: false,
      pending: collectedRetryPending,
    });
    expect(harness.timeline.map((event) => event.eventType)).toEqual([
      "llm_interpretation",
      "intent_detected",
      "delivery_reality_checked",
      "llm_interpretation",
      "intent_detected",
      "delivery_reality_checked",
    ]);
    expect(harness.timeline[5]?.detail).toEqual({
      status: "disrupted",
      source: "exa",
      kind: "weather",
      date_iso: "2026-12-26",
      city: "Bengaluru",
    });
    expect(
      harness.messages
        .filter((message) => message.sender === "agent")
        .map((message) => message.kind),
    ).toEqual(["retry_confirm", "retry_reality"]);
  });

  it("skips the reality checker when none is configured", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T09:00:00+05:30"));
    const harness = makeConversationHarness({
      semantic: { interpret: async () => semanticOutcome("affirmative") },
      pending: retryPending,
    });

    const outcome = await harness.service.receiveMessage(
      "conv_reality_test",
      "Yes, please reschedule it",
    );

    expect(harness.execute).toHaveBeenCalledTimes(1);
    expect(outcome.replies).toEqual([renderRetrySuccess("en", WHEN)]);
    expect(outcome.conversation.status).toBe("rescued");
    expect(harness.timeline.map((event) => event.eventType)).toEqual([
      "llm_interpretation",
      "intent_detected",
      "write_confirmed",
    ]);
  });

  it("passes the conversation city and interpreter disruption hints to the checker", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T09:00:00+05:30"));
    const hints: readonly DisruptionHint[] = [
      { kind: "strike", dateIso: "2026-12-26", city: null },
      { kind: "holiday", dateIso: null, city: "Mumbai" },
    ];
    const reality = fixedReality(CLEAR_VERDICT);
    const interpret = vi.fn(async () =>
      semanticOutcome("reattempt", { retry: RETAKE_RETRY, disruptions: hints }),
    );
    const harness = makeConversationHarness({
      semantic: { interpret },
      reality,
    });

    const outcome = await harness.service.receiveMessage(
      "conv_reality_test",
      "There is a strike in Bengaluru, can you deliver day after tomorrow evening?",
    );

    expect(reality.check).toHaveBeenCalledWith({
      dateIso: "2026-12-26",
      city: "Bengaluru",
      hints,
    });
    expect(outcome.conversation).toMatchObject({
      status: "open",
      pending: retryPending,
    });
    expect(outcome.replies).toEqual([renderConfirmRetry("en", WHEN)]);
    expect(harness.timeline.map((event) => event.eventType)).toEqual([
      "llm_interpretation",
      "intent_detected",
      "delivery_reality_checked",
    ]);
    expect(harness.timeline[2]?.detail).toEqual({
      status: "clear",
      source: "exa",
      kind: null,
      date_iso: "2026-12-26",
      city: "Bengaluru",
    });
  });
});
