import { createServer, type IncomingMessage } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/server/config.js";
import { ConversationService } from "../src/server/conversation.js";
import { encryptSecret } from "../src/server/crypto.js";
import {
  OpenAiCompatibleInterpreter,
  buildSemanticInterpreter,
  scrubForLlm,
} from "../src/server/llm.js";
import type {
  LlmClientConfig,
  LlmInterpretInput,
  SemanticInterpreter,
  SemanticOutcome,
} from "../src/server/llm.js";
import type { Store } from "../src/server/store.js";
import type { TmsClient } from "../src/server/tms.js";
import type { ExecuteWriteInput, Writeback, WriteResult } from "../src/server/writeback.js";
import type { ConversationRecord } from "../src/shared/domain.js";

const TEST_SECRET = "llm-test-application-secret-0123456789";

const baseEnv = {
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  APP_SECRET: TEST_SECRET,
  SESSION_SECRET: "llm-test-session-secret-0123456789",
};

const config = loadConfig({ ...baseEnv, LLM_COST_PER_1K_TOKENS_INR: "0.5" });

function llmConfig(overrides: Partial<LlmClientConfig> = {}): LlmClientConfig {
  return {
    baseUrl: "http://127.0.0.1:1/v1",
    apiKey: "test-key",
    model: "test-model",
    timeoutMs: 2000,
    minConfidence: 0.7,
    costPer1kTokensInr: 0.5,
    userAgent: "dellivery-ndr-rescue/test",
    ...overrides,
  };
}

const sampleInput: LlmInterpretInput = {
  conversationId: "conv_llm_test",
  text: "Asha, can you come day after tomorrow in the evening? mail asha.rao@example.com",
  todayIso: "2026-12-24",
  language: "en",
  pendingAction: null,
  customerName: "Asha Rao",
};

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
  readonly delayMs?: number;
}

async function withServer(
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
      const send = (): void => {
        res.statusCode = reply.status ?? 200;
        res.setHeader("content-type", "application/json");
        res.end(reply.raw ?? JSON.stringify(reply.body ?? {}));
      };
      if (reply.delayMs !== undefined) setTimeout(send, reply.delayMs);
      else send();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("stub server has no port");
  try {
    await run(`http://127.0.0.1:${address.port}/v1`, requests);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function completion(
  content: string,
  options: { readonly totalTokens?: number; readonly model?: string } = {},
): Record<string, unknown> {
  return {
    id: "chatcmpl-test",
    object: "chat.completion",
    model: options.model ?? "stub-model",
    choices: [
      {
        index: 0,
        message: { role: "assistant", content },
        finish_reason: "stop",
      },
    ],
    usage: {
      prompt_tokens: 50,
      completion_tokens: 50,
      total_tokens: options.totalTokens ?? 100,
    },
  };
}

function messagesOf(body: Record<string, unknown>): readonly { role: string; content: string }[] {
  return body.messages as readonly { role: string; content: string }[];
}

describe("LLM privacy firewall (scrubForLlm)", () => {
  it("blocks messages containing phone numbers", () => {
    const result = scrubForLlm("Please call me on 9876543210 before coming");
    expect(result.allowed).toBe(false);
    expect(result.reasons).toContain("phone_like");
    expect(result.reasons).toContain("long_number");
    expect(result.text).toBe("");
  });

  it("blocks address-like messages and pincodes", () => {
    const result = scrubForLlm("My address is 12 Lake View Road, pincode 560001");
    expect(result.allowed).toBe(false);
    expect(result.reasons).toContain("address_like");
    expect(result.reasons).toContain("long_number");
    expect(scrubForLlm("Flat 4B, Green Colony").allowed).toBe(false);
    expect(scrubForLlm("घर का पता बदलना है").allowed).toBe(false);
    expect(scrubForLlm("வீட்டு முகவரி மாற்ற வேண்டும்").allowed).toBe(false);
  });

  it("redacts e-mails, URLs and customer name tokens", () => {
    const result = scrubForLlm(
      "Asha, email asha.rao@example.com or visit https://example.com/track",
      "Asha Rao",
    );
    expect(result.allowed).toBe(true);
    expect(result.text).toContain("[email]");
    expect(result.text).toContain("[link]");
    expect(result.text).toContain("[name]");
    expect(result.text).not.toMatch(/asha/iu);
    expect(result.text).not.toContain("example.com");
    expect(result.redactions).toEqual(expect.arrayContaining(["email", "url", "name"]));
  });

  it("allows ordinary dates and plain Hinglish text", () => {
    const result = scrubForLlm("Deliver on 2026-12-26, parso shaam mein aa jaiye", "Asha Rao");
    expect(result.allowed).toBe(true);
    expect(result.reasons).toEqual([]);
    expect(result.text).toBe("Deliver on 2026-12-26, parso shaam mein aa jaiye");
  });
});

describe("OpenAiCompatibleInterpreter", () => {
  it("sends a scrubbed request with OpenCode Go headers and maps reattempt", async () => {
    await withServer(
      () => ({
        body: completion(
          JSON.stringify({
            intent: "reattempt",
            dayOffset: 2,
            slot: "evening",
            confidence: 0.93,
          }),
          { totalTokens: 150, model: "stub-model" },
        ),
      }),
      async (baseUrl, requests) => {
        const interpreter = new OpenAiCompatibleInterpreter(llmConfig({ baseUrl }));
        const outcome = await interpreter.interpret(sampleInput);

        expect(requests).toHaveLength(1);
        const request = requests[0];
        expect(request?.method).toBe("POST");
        expect(request?.url).toBe("/v1/chat/completions");
        expect(request?.headers.authorization).toBe("Bearer test-key");
        expect(request?.headers["x-opencode-session"]).toBe("conv_llm_test");
        expect(request?.headers["user-agent"]).toBe("dellivery-ndr-rescue/test");
        const body = request?.body ?? {};
        expect(body.model).toBe("test-model");
        expect(body.temperature).toBe(0);
        expect(body.response_format).toEqual({ type: "json_object" });
        const messages = messagesOf(body);
        expect(messages).toHaveLength(2);
        expect(messages[0]?.role).toBe("system");
        expect(messages[0]?.content).toContain("Thursday, 2026-12-24");
        expect(messages[0]?.content).toContain("reattempt");
        expect(messages[1]?.role).toBe("user");
        expect(messages[1]?.content).toContain("[name]");
        expect(messages[1]?.content).toContain("[email]");
        expect(messages[1]?.content).not.toMatch(/asha/iu);
        expect(messages[1]?.content).not.toContain("example.com");

        expect(outcome.kind).toBe("classified");
        if (outcome.kind !== "classified") return;
        expect(outcome.interpretation.intent).toBe("reattempt");
        expect(outcome.interpretation.confidence).toBe(0.93);
        expect(outcome.interpretation.dayOffset).toBe(2);
        expect(outcome.interpretation.slot).toBe("evening");
        expect(outcome.interpretation.classification).toEqual({
          kind: "reattempt",
          retry: { dayOffset: 2, slot: "evening", dayIssue: null },
          address: { line1: null, landmark: null, pincode: null },
        });
        expect(outcome.interpretation.model).toBe("stub-model");
        expect(outcome.interpretation.totalTokens).toBe(150);
        expect(outcome.interpretation.costInr).toBeCloseTo(0.075, 6);
      },
    );
  });

  it("blocks address-like text without any network call", async () => {
    await withServer(
      () => ({ body: completion("{}") }),
      async (baseUrl, requests) => {
        const interpreter = new OpenAiCompatibleInterpreter(llmConfig({ baseUrl }));
        const outcome = await interpreter.interpret({
          ...sampleInput,
          text: "Deliver to Flat 4B, Green Colony, pincode 560001",
        });
        expect(outcome.kind).toBe("skipped");
        if (outcome.kind === "skipped") expect(outcome.reason).toBe("pii_blocked");
        expect(requests).toHaveLength(0);
      },
    );
  });

  it("skips low-confidence results", async () => {
    await withServer(
      () => ({
        body: completion(
          JSON.stringify({ intent: "prepaid", dayOffset: null, slot: null, confidence: 0.4 }),
        ),
      }),
      async (baseUrl) => {
        const interpreter = new OpenAiCompatibleInterpreter(llmConfig({ baseUrl }));
        const outcome = await interpreter.interpret(sampleInput);
        expect(outcome).toEqual({ kind: "skipped", reason: "low_confidence" });
      },
    );
  });

  it("requires stronger evidence before accepting opt_out", async () => {
    let confidence = 0.78;
    await withServer(
      () => ({
        body: completion(
          JSON.stringify({ intent: "opt_out", dayOffset: null, slot: null, confidence }),
        ),
      }),
      async (baseUrl) => {
        const interpreter = new OpenAiCompatibleInterpreter(llmConfig({ baseUrl }));
        const low = await interpreter.interpret({
          ...sampleInput,
          text: "Kindly remove me from your contact list permanently",
        });
        expect(low).toEqual({ kind: "skipped", reason: "low_confidence" });

        confidence = 0.95;
        const high = await interpreter.interpret({
          ...sampleInput,
          text: "Kindly remove me from your contact list permanently",
        });
        expect(high.kind).toBe("classified");
        if (high.kind === "classified") {
          expect(high.interpretation.classification.kind).toBe("opt_out");
        }
      },
    );
  });

  it("handles unknown intent, invalid payloads and HTTP failures safely", async () => {
    let mode: "unknown" | "invalid" | "http" = "unknown";
    await withServer(
      () => {
        if (mode === "http") return { status: 503, body: { error: "unavailable" } };
        if (mode === "invalid") return { body: completion("I cannot answer in JSON") };
        return {
          body: completion(
            JSON.stringify({ intent: "unknown", dayOffset: null, slot: null, confidence: 0.99 }),
          ),
        };
      },
      async (baseUrl) => {
        const interpreter = new OpenAiCompatibleInterpreter(llmConfig({ baseUrl }));
        expect(await interpreter.interpret(sampleInput)).toEqual({
          kind: "skipped",
          reason: "unknown_intent",
        });
        mode = "invalid";
        expect((await interpreter.interpret(sampleInput)).kind).toBe("skipped");
        mode = "http";
        const failed = await interpreter.interpret(sampleInput);
        expect(failed).toEqual({ kind: "error", errorName: "HttpError", httpStatus: 503 });
      },
    );
  });

  it("aborts requests that exceed the configured timeout", async () => {
    await withServer(
      () => ({ body: completion("{}"), delayMs: 500 }),
      async (baseUrl) => {
        const interpreter = new OpenAiCompatibleInterpreter(llmConfig({ baseUrl, timeoutMs: 50 }));
        const outcome = await interpreter.interpret(sampleInput);
        expect(outcome).toEqual({ kind: "error", errorName: "TimeoutError", httpStatus: null });
      },
    );
  });
});

describe("semantic fallback configuration", () => {
  it("is disabled without an API key and enabled when one is supplied", () => {
    expect(buildSemanticInterpreter(loadConfig(baseEnv))).toBeNull();

    const configured = loadConfig({ ...baseEnv, LLM_API_KEY: "  go-key  " });
    expect(configured.llmEnabled).toBe(true);
    expect(configured.llmApiKey).toBe("go-key");
    expect(configured.llmBaseUrl).toBe("https://opencode.ai/inference/go/openai/v1");
    expect(configured.llmModel).toBe("deepseek-v4.1-flash");
    expect(buildSemanticInterpreter(configured)).not.toBeNull();

    const forcedOff = loadConfig({ ...baseEnv, LLM_API_KEY: "go-key", LLM_ENABLED: "false" });
    expect(buildSemanticInterpreter(forcedOff)).toBeNull();
  });
});

function baseConversation(overrides: Partial<ConversationRecord> = {}): ConversationRecord {
  const createdAt = new Date("2026-12-24T03:00:00.000Z");
  return {
    id: "conv_llm_test",
    publicToken: "tok_llm_test_public_token_1234567890",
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

const brand = {
  brand: "dellivery",
  displayName: "Dellivery",
  tone: "friendly" as const,
  allowedActions: ["reattempt", "address_update", "prepaid", "rto"] as const,
  languages: ["en", "hi", "hinglish", "ta"] as const,
};

interface HarnessOptions {
  readonly semantic: SemanticInterpreter | null;
  readonly outcome?: WriteResult;
}

function makeConversationHarness(options: HarnessOptions) {
  const state = { conversation: baseConversation() };
  const messages: Array<{ readonly sender: string; readonly text: string; readonly kind: string }> = [];
  const timeline: Array<{ readonly eventType: string; readonly detail: Readonly<Record<string, unknown>> | null }> = [];
  const costs: Array<{ readonly kind: string; readonly amountInr: number; readonly detail: string | null }> = [];
  const query = vi.fn(async () => ({ rows: [] }));
  const release = vi.fn();
  const connect = vi.fn(async () => ({ query, release }));
  const store = {
    pool: { connect },
    getConversation: vi.fn(async () => state.conversation),
    getBrandConfig: vi.fn(async () => brand),
    addMessage: vi.fn(async (_id: string, sender: string, text: string, kind: string) => {
      messages.push({ sender, text, kind });
      return { id: messages.length, conversationId: _id, sender, text, kind, createdAt: new Date() };
    }),
    updateConversation: vi.fn(async (_id: string, patch: object) => {
      state.conversation = { ...state.conversation, ...patch, updatedAt: new Date() };
      return state.conversation;
    }),
    addTimeline: vi.fn(
      async (_id: string, eventType: string, detail: Readonly<Record<string, unknown>> | null = null) => {
        timeline.push({ eventType, detail });
        return { id: timeline.length, conversationId: _id, eventType, detail, createdAt: new Date() };
      },
    ),
    addCost: vi.fn(async (_id: string, kind: string, amountInr: number, detail: string | null = null) => {
      costs.push({ kind, amountInr, detail });
    }),
  } as unknown as Store;
  const outcome: WriteResult = options.outcome ?? {
    kind: "success",
    code: "CONFIRMED",
    response: { status: "OPTED_OUT" },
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
  );
  return { service, state, messages, timeline, costs, execute };
}

function classifiedReattempt(): SemanticOutcome {
  return {
    kind: "classified",
    interpretation: {
      intent: "reattempt",
      confidence: 0.91,
      dayOffset: 2,
      slot: "evening",
      classification: {
        kind: "reattempt",
        retry: { dayOffset: 2, slot: "evening", dayIssue: null },
        address: { line1: null, landmark: null, pincode: null },
      },
      model: "stub-model",
      totalTokens: 120,
      costInr: 0.06,
    },
  };
}

describe("ConversationService semantic fallback wiring", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("routes an unknown message through the interpreter into the retry flow", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T09:00:00+05:30"));
    const interpret = vi.fn(async (_input: LlmInterpretInput): Promise<SemanticOutcome> =>
      classifiedReattempt(),
    );
    const harness = makeConversationHarness({ semantic: { interpret } });

    const outcome = await harness.service.receiveMessage(
      "conv_llm_test",
      "Can the courier swing by later this week around dinner time?",
    );

    expect(interpret).toHaveBeenCalledTimes(1);
    expect(interpret).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: "conv_llm_test",
        todayIso: "2026-12-24",
        language: "en",
        pendingAction: null,
        customerName: "Asha Rao",
      }),
    );
    expect(outcome.replies).toHaveLength(1);
    expect(outcome.replies[0]).toContain("Sat, 26 Dec");
    expect(outcome.conversation.pending).toMatchObject({
      action: "reattempt",
      stage: "confirming",
      data: { dayOffset: 2, slot: "evening" },
    });
    expect(harness.messages.some((message) => message.kind === "retry_prompt")).toBe(true);
    const llmEvent = harness.timeline.find((event) => event.eventType === "llm_fallback");
    expect(llmEvent?.detail).toMatchObject({
      outcome: "classified",
      intent: "reattempt",
      confidence: 0.91,
      day_offset: 2,
      slot: "evening",
      model: "stub-model",
      total_tokens: 120,
    });
    expect(harness.timeline.find((event) => event.eventType === "intent_detected")?.detail).toEqual({
      kind: "reattempt",
    });
    expect(harness.costs).toContainEqual({
      kind: "llm_inference",
      amountInr: 0.06,
      detail: "stub-model:120tok",
    });
  });

  it("does not consult the interpreter when deterministic NLU already matches", async () => {
    const interpret = vi.fn(async (): Promise<SemanticOutcome> => classifiedReattempt());
    const harness = makeConversationHarness({ semantic: { interpret } });

    const outcome = await harness.service.receiveMessage(
      "conv_llm_test",
      "Can I pay online via UPI?",
    );

    expect(interpret).not.toHaveBeenCalled();
    expect(outcome.conversation.pending).toMatchObject({
      action: "prepaid",
      stage: "confirming",
    });
    expect(harness.timeline.some((event) => event.eventType === "llm_fallback")).toBe(false);
  });

  it("executes opt-out when the interpreter classifies it with high confidence", async () => {
    const interpret = vi.fn(
      async (): Promise<SemanticOutcome> => ({
        kind: "classified",
        interpretation: {
          intent: "opt_out",
          confidence: 0.95,
          dayOffset: null,
          slot: null,
          classification: {
            kind: "opt_out",
            retry: { dayOffset: null, slot: null, dayIssue: null },
            address: { line1: null, landmark: null, pincode: null },
          },
          model: "stub-model",
          totalTokens: 80,
          costInr: 0.04,
        },
      }),
    );
    const harness = makeConversationHarness({ semantic: { interpret } });

    const outcome = await harness.service.receiveMessage(
      "conv_llm_test",
      "Kindly remove me from your contact list permanently",
    );

    expect(interpret).toHaveBeenCalledTimes(1);
    expect(harness.execute).toHaveBeenCalledWith(
      expect.objectContaining({ action: "opt_out", conversationId: "conv_llm_test" }),
    );
    expect(outcome.conversation).toMatchObject({
      status: "opted_out",
      outcomeAction: "opt_out",
    });
    const eventTypes = harness.timeline.map((event) => event.eventType);
    expect(eventTypes.indexOf("llm_fallback")).toBeGreaterThanOrEqual(0);
    expect(eventTypes.indexOf("llm_fallback")).toBeLessThan(eventTypes.indexOf("opt_out_recorded"));
  });
});
