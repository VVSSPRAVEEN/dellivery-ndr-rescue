import os from "node:os";
import path from "node:path";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/server/app.js";
import { loadConfig, type AppConfig } from "../src/server/config.js";
import type { ConversationService } from "../src/server/conversation.js";
import type {
  ConversationPatch,
  ConversationPreview,
  ConversationRecord,
  MessageRecord,
  MessageSender,
  Store,
  TimelineRecord,
  WriteIntentRecord,
} from "../src/server/store.js";
import type { TmsClient } from "../src/server/tms.js";
import type { BrandConfig, WritePayload } from "../src/shared/domain.js";
import type { OpsUser } from "../src/server/auth.js";

const ADMIN_PASSWORD = "test-admin-password";
const AGENT_PASSWORD = "test-agent-password";
const SUPERVISOR_PASSWORD = "test-supervisor-password";

const createdAt = new Date("2026-12-23T05:00:00.000Z");

const apps: FastifyInstance[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function testConfig(): AppConfig {
  return {
    ...loadConfig({
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      ENABLE_EVAL_HOOKS: "false",
      RUN_SCHEDULER: "false",
      APP_SECRET: "test-application-secret-0123456789",
      SESSION_SECRET: "test-session-secret-0123456789",
      OPS_PASSWORD: ADMIN_PASSWORD,
      OPS_AGENT_PASSWORD: AGENT_PASSWORD,
      OPS_SUPERVISOR_PASSWORD: SUPERVISOR_PASSWORD,
    }),
    webDistDir: path.join(os.tmpdir(), "ndr-rbac-no-static-build"),
  };
}

interface TestState {
  conversation: ConversationRecord;
  messages: MessageRecord[];
  timeline: TimelineRecord[];
  intents: WriteIntentRecord[];
  cost: {
    totalInr: number;
    entries: { kind: string; amountInr: number; detail: string | null }[];
  };
  brands: BrandConfig[];
}

function initialState(): TestState {
  const baseConversation: ConversationRecord = {
    id: "conv_test_1",
    publicToken: "tok_test_public_token_1234567890",
    awb: "DLV717C100001",
    tmsKeyEnc: "encrypted-tms-key",
    brand: "dellivery",
    customerName: "Asha Rao",
    customerPhone: "9876543210",
    language: "en",
    ndrReason: "ADDRESS_ISSUE",
    ndrAttemptedAt: createdAt,
    paymentMode: "COD",
    paymentState: "cod",
    paymentLink: null,
    paymentLinkSentAt: null,
    paymentConfirmedAt: null,
    paymentConfirmationSource: null,
    paymentLastCheckedAt: null,
    paymentNextCheckAt: null,
    codAmount: 499,
    addressLine1: "12 Lake View Road",
    addressCity: "Bengaluru",
    addressPincode: "560001",
    status: "needs_ops",
    outcomeAction: null,
    pending: null,
    needsOps: true,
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
  };
  const payload: WritePayload = { date: "2026-12-24", slot: "evening", note: "Call before arrival" };
  const intent: WriteIntentRecord = {
    id: "wi_test_1",
    conversationId: baseConversation.id,
    action: "reattempt",
    awb: baseConversation.awb,
    idempotencyKey: "idem-private-key-123",
    payload,
    state: "confirmed",
    attempts: 1,
    lastStatus: 200,
    errorCode: null,
    errorMessage: null,
    response: { next_attempt: { date: "2026-12-24", slot: "evening" } },
    nextRetryAt: null,
    confirmedAt: createdAt,
    createdAt,
    updatedAt: createdAt,
  };
  return {
    conversation: baseConversation,
    messages: [
      {
        id: 1,
        conversationId: baseConversation.id,
        sender: "agent",
        body: "Hi Asha, can we retry your delivery?",
        kind: "greeting",
        meta: null,
        createdAt,
      },
    ],
    timeline: [
      {
        id: 1,
        conversationId: baseConversation.id,
        eventType: "conversation_created",
        detail: { source: "pilot" },
        createdAt,
      },
      {
        id: 2,
        conversationId: baseConversation.id,
        eventType: "flagged_for_ops",
        detail: { actor: "agent", actor_role: "agent" },
        createdAt,
      },
    ],
    intents: [intent],
    cost: {
      totalInr: 0.36,
      entries: [{ kind: "outbound_message", amountInr: 0.36, detail: "greeting" }],
    },
    brands: [
      {
        brand: "dellivery",
        displayName: "Dellivery",
        tone: "friendly",
        allowedActions: ["reattempt", "address_update"],
        languages: ["en", "hi"],
      },
    ],
  };
}

function fakeStore(state: TestState) {
  let messageId = state.messages.length + 1;
  let timelineId = state.timeline.length + 1;

  const getConversation = vi.fn(async (id: string) =>
    id === state.conversation.id ? state.conversation : null,
  );
  const listMessages = vi.fn(async (id: string) =>
    id === state.conversation.id ? [...state.messages] : [],
  );
  const listTimeline = vi.fn(async (id: string) =>
    id === state.conversation.id ? [...state.timeline] : [],
  );
  const listWriteIntents = vi.fn(async (id: string) =>
    id === state.conversation.id ? [...state.intents] : [],
  );
  const getConversationCost = vi.fn(async (id: string) =>
    id === state.conversation.id
      ? { totalInr: state.cost.totalInr, entries: [...state.cost.entries] }
      : { totalInr: 0, entries: [] },
  );
  const addMessage = vi.fn(
    async (conversationId: string, sender: MessageSender, body: string, kind: string) => {
      const message: MessageRecord = {
        id: messageId++,
        conversationId,
        sender,
        body,
        kind,
        meta: null,
        createdAt: new Date(),
      };
      state.messages.push(message);
      return message;
    },
  );
  const addTimeline = vi.fn(
    async (
      conversationId: string,
      eventType: string,
      detail: Readonly<Record<string, unknown>> | null = null,
    ) => {
      const event: TimelineRecord = {
        id: timelineId++,
        conversationId,
        eventType,
        detail,
        createdAt: new Date(),
      };
      state.timeline.push(event);
      return event;
    },
  );
  const addCost = vi.fn(async (_conversationId: string, kind: string, amountInr: number) => {
    state.cost.totalInr += amountInr;
    state.cost.entries.push({ kind, amountInr, detail: null });
  });
  const updateConversation = vi.fn(async (_id: string, patch: ConversationPatch) => {
    state.conversation = { ...state.conversation, ...patch, updatedAt: new Date() };
    return state.conversation;
  });
  const listConversations = vi.fn(async () => ({
    items: [
      {
        ...state.conversation,
        previewBody: "Customer asked for an evening retry",
        previewSender: "customer",
        previewAt: createdAt,
      } satisfies ConversationPreview,
    ],
    total: 1,
  }));
  const getMetrics = vi.fn(async () => ({
    total: 12,
    contacted: 10,
    rescued: 5,
    rto: 2,
    optedOut: 1,
    closed: 1,
    awaitingOps: 2,
    takeover: 1,
    reminders: 3,
    voiceCalls: 1,
    engaged: 8,
    active: 4,
    reachedWithin30Min: 7,
    rescueRate: 0.5,
    rtoRate: 0.2,
    reachWithin30MinRate: 7 / 12,
    medianTimeToVerifyMs: 120_000,
    medianTimeToFirstContactMs: 45_000,
    outcomes: { reattempt: 3, address_update: 1, prepaid: 1 },
    costTotalInr: 1.2,
    costPerRescuedInr: 0.24,
    rescuedCostInr: 0.6,
    intentStates: { confirmed: 6, pending: 0 },
  }));
  const listBrandConfigs = vi.fn(async () => [...state.brands]);
  const getBrandConfig = vi.fn(async (brand: string, fallback: string) =>
    state.brands.find((item) => item.brand === brand) ?? {
      brand: fallback,
      displayName: fallback,
      tone: "friendly" as const,
      allowedActions: ["reattempt" as const],
      languages: ["en" as const],
    },
  );
  const upsertBrandConfig = vi.fn(async (input: BrandConfig) => {
    state.brands = [...state.brands.filter((item) => item.brand !== input.brand), input];
    return input;
  });
  const poolQuery = vi.fn(async () => ({ rows: [{ "?column?": 1 }], rowCount: 1 }));

  const store: Store = {
    pool: { query: poolQuery },
    getConversation,
    listMessages,
    listTimeline,
    listWriteIntents,
    getConversationCost,
    addMessage,
    addTimeline,
    addCost,
    updateConversation,
    listConversations,
    getMetrics,
    listBrandConfigs,
    getBrandConfig,
    upsertBrandConfig,
  } as unknown as Store;

  return {
    store,
    spies: {
      addTimeline,
      addMessage,
      updateConversation,
      upsertBrandConfig,
      poolQuery,
    },
  };
}

function fakeConversations() {
  const createFromTms = vi.fn(async (input: { awb: string; apiKey: string; source: string }) => ({
    conversation: {
      ...initialState().conversation,
      id: "conv_loaded_1",
      awb: input.awb,
      publicToken: "tok_loaded_public_token_1234567890",
    },
    greeting: "Hi Asha, can we retry your delivery?",
    created: true,
  }));
  const receiveByToken = vi.fn(async () => ({
    replies: [],
    conversationId: "conv_test_1",
  }));
  const receiveMessage = vi.fn(async () => ({
    replies: [],
    conversationId: "conv_test_1",
  }));
  return {
    service: {
      createFromTms,
      receiveByToken,
      receiveMessage,
    } as unknown as ConversationService,
    createFromTms,
  };
}

async function makeApp() {
  const state = initialState();
  const { store, spies } = fakeStore(state);
  const conversations = fakeConversations();
  const app = await buildApp({
    config: testConfig(),
    store,
    tms: {} as TmsClient,
    conversations: conversations.service,
    logger: false,
  });
  apps.push(app);
  return { app, state, spies, conversations };
}

function cookieFrom(response: LightMyRequestResponse): string {
  const rawHeader = response.headers["set-cookie"];
  const header = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (typeof header !== "string") throw new Error("Expected a session cookie");
  const pair = header.split(";")[0];
  if (pair === undefined || pair === "") throw new Error("Expected a non-empty session cookie");
  return pair;
}

async function login(
  app: FastifyInstance,
  username: string,
  password: string,
): Promise<{ cookie: string; user: OpsUser }> {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username, password },
  });
  expect(response.statusCode).toBe(200);
  const body = response.json<{ user: OpsUser }>();
  return { cookie: cookieFrom(response), user: body.user };
}

describe("console RBAC", () => {
  it("authenticates named accounts, keeps legacy admin login, and exposes role capabilities", async () => {
    const { app } = await makeApp();

    const anonymous = await app.inject({ method: "GET", url: "/api/auth/me" });
    expect(anonymous.statusCode).toBe(200);
    expect(anonymous.json()).toEqual({ authenticated: false });

    const legacyAdmin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { password: ADMIN_PASSWORD },
    });
    expect(legacyAdmin.statusCode).toBe(200);
    expect(legacyAdmin.json<{ user: OpsUser }>().user.role).toBe("admin");

    const wrong = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "agent", password: "wrong-password" },
    });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json()).toEqual({
      error: { code: "UNAUTHORIZED", message: "Invalid username or password" },
    });

    const agent = await login(app, "AGENT", AGENT_PASSWORD);
    expect(agent.user).toMatchObject({
      username: "agent",
      role: "agent",
      displayName: "Support Agent",
    });
    expect(agent.user.capabilities).toEqual(
      expect.arrayContaining([
        "conversation:read",
        "conversation:reply",
        "conversation:flag",
        "conversation:release",
        "metrics:view",
        "brand:read",
      ]),
    );
    expect(agent.user.capabilities).not.toContain("metrics:financial");
    expect(agent.user.capabilities).not.toContain("writeback:inspect");
    expect(agent.user.capabilities).not.toContain("conversation:share");
    expect(agent.user.capabilities).not.toContain("brand:write");
    expect(agent.user.capabilities).not.toContain("pilot:load");

    const me = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: agent.cookie },
    });
    expect(me.json()).toMatchObject({ authenticated: true, user: agent.user });

    const supervisor = await login(app, "supervisor", SUPERVISOR_PASSWORD);
    expect(supervisor.user.role).toBe("supervisor");
    expect(supervisor.user.capabilities).toEqual(
      expect.arrayContaining(["metrics:financial", "writeback:inspect"]),
    );
    expect(supervisor.user.capabilities).not.toContain("conversation:share");
    expect(supervisor.user.capabilities).not.toContain("brand:write");
    expect(supervisor.user.capabilities).not.toContain("pilot:load");

    const admin = await login(app, "admin", ADMIN_PASSWORD);
    expect(admin.user.role).toBe("admin");
    expect(admin.user.capabilities).toEqual(
      expect.arrayContaining([
        "conversation:share",
        "brand:write",
        "pilot:load",
        "metrics:financial",
        "writeback:inspect",
      ]),
    );
  });

  it("rejects unauthenticated requests and tampered session cookies", async () => {
    const { app } = await makeApp();

    const protectedRequests = [
      { method: "GET" as const, url: "/api/ops/metrics" },
      { method: "GET" as const, url: "/api/conversations" },
      { method: "GET" as const, url: "/api/conversations/conv_test_1" },
      { method: "POST" as const, url: "/api/conversations/conv_test_1/takeover", payload: { text: "Hello" } },
      { method: "POST" as const, url: "/api/conversations/conv_test_1/flag", payload: { flag: true } },
      { method: "POST" as const, url: "/api/conversations/conv_test_1/release", payload: {} },
      { method: "GET" as const, url: "/api/brands" },
      {
        method: "PUT" as const,
        url: "/api/brands/dellivery",
        payload: { displayName: "Dellivery", tone: "friendly", allowedActions: ["reattempt"], languages: ["en"] },
      },
      { method: "POST" as const, url: "/api/pilot/load", payload: { awb: "DLV717C100001", tms_api_key: "tms_test" } },
    ];

    for (const request of protectedRequests) {
      const response = await app.inject(request);
      expect(response.statusCode, `${request.method} ${request.url}`).toBe(401);
      expect(response.json()).toMatchObject({ error: { code: "UNAUTHORIZED" } });
    }

    const agent = await login(app, "agent", AGENT_PASSWORD);
    const tampered = await app.inject({
      method: "GET",
      url: "/api/ops/metrics",
      headers: { cookie: `${agent.cookie}tampered` },
    });
    expect(tampered.statusCode).toBe(401);
  });

  it("minimizes agent responses server-side and reveals financial/write-back details only to permitted roles", async () => {
    const { app } = await makeApp();
    const agent = await login(app, "agent", AGENT_PASSWORD);
    const supervisor = await login(app, "supervisor", SUPERVISOR_PASSWORD);
    const admin = await login(app, "admin", ADMIN_PASSWORD);

    const agentMetricsResponse = await app.inject({
      method: "GET",
      url: "/api/ops/metrics",
      headers: { cookie: agent.cookie },
    });
    expect(agentMetricsResponse.statusCode).toBe(200);
    const agentMetrics = agentMetricsResponse.json<{ metrics: Record<string, unknown> }>().metrics;
    expect(agentMetrics).toMatchObject({
      financialsVisible: false,
      engaged: 8,
      active: 4,
      intentStates: { confirmed: 6, pending: 0 },
    });
    expect(agentMetrics).not.toHaveProperty("costTotalInr");
    expect(agentMetrics).not.toHaveProperty("costPerRescuedInr");
    expect(agentMetrics).not.toHaveProperty("rescuedCostInr");

    const supervisorMetrics = (
      await app.inject({ method: "GET", url: "/api/ops/metrics", headers: { cookie: supervisor.cookie } })
    ).json<{ metrics: Record<string, unknown> }>().metrics;
    expect(supervisorMetrics).toMatchObject({
      financialsVisible: true,
      costTotalInr: 1.2,
      costPerRescuedInr: 0.24,
      rescuedCostInr: 0.6,
    });

    const agentDetail = (
      await app.inject({
        method: "GET",
        url: "/api/conversations/conv_test_1",
        headers: { cookie: agent.cookie },
      })
    ).json<Record<string, unknown>>();
    expect(agentDetail).not.toHaveProperty("cost");
    expect(agentDetail).not.toHaveProperty("chatPath");
    expect(agentDetail.customerPhone).toBe("9876543210");
    expect(agentDetail.customerPhoneMasked).toBeTruthy();
    const agentIntents = agentDetail.writeIntents as Record<string, unknown>[];
    expect(agentIntents).toHaveLength(1);
    expect(agentIntents[0]).not.toHaveProperty("idempotencyKey");
    expect(agentIntents[0]).not.toHaveProperty("payload");
    expect(agentIntents[0]).toMatchObject({ state: "confirmed", nextAttempt: { date: "2026-12-24", slot: "evening" } });

    const supervisorDetail = (
      await app.inject({
        method: "GET",
        url: "/api/conversations/conv_test_1",
        headers: { cookie: supervisor.cookie },
      })
    ).json<Record<string, unknown>>();
    expect(supervisorDetail).toHaveProperty("cost");
    expect(supervisorDetail).not.toHaveProperty("chatPath");
    const supervisorIntents = supervisorDetail.writeIntents as Record<string, unknown>[];
    expect(supervisorIntents[0]).toMatchObject({
      idempotencyKey: "idem-private-key-123",
      payload: { date: "2026-12-24", slot: "evening", note: "Call before arrival" },
    });

    const adminDetail = (
      await app.inject({
        method: "GET",
        url: "/api/conversations/conv_test_1",
        headers: { cookie: admin.cookie },
      })
    ).json<Record<string, unknown>>();
    expect(adminDetail.chatPath).toBe("/chat/tok_test_public_token_1234567890");
    expect(adminDetail).toHaveProperty("cost");
    const adminIntents = adminDetail.writeIntents as Record<string, unknown>[];
    expect(adminIntents[0]).toHaveProperty("idempotencyKey", "idem-private-key-123");
    expect(adminIntents[0]).toHaveProperty("payload");
  });

  it("enforces admin-only brand edits and pilot loading while allowing agents to operate conversations", async () => {
    const { app, spies, state, conversations } = await makeApp();
    const agent = await login(app, "agent", AGENT_PASSWORD);
    const supervisor = await login(app, "supervisor", SUPERVISOR_PASSWORD);
    const admin = await login(app, "admin", ADMIN_PASSWORD);

    const agentBrands = await app.inject({
      method: "GET",
      url: "/api/brands",
      headers: { cookie: agent.cookie },
    });
    expect(agentBrands.statusCode).toBe(200);
    expect(agentBrands.json<{ items: BrandConfig[] }>().items).toHaveLength(1);

    const brandBody = {
      displayName: "Dellivery Retail",
      tone: "friendly",
      allowedActions: ["reattempt", "address_update"],
      languages: ["en", "hi"],
    };
    for (const cookie of [agent.cookie, supervisor.cookie]) {
      const brandWrite = await app.inject({
        method: "PUT",
        url: "/api/brands/dellivery",
        headers: { cookie },
        payload: brandBody,
      });
      expect(brandWrite.statusCode).toBe(403);
      expect(brandWrite.json()).toMatchObject({ error: { code: "FORBIDDEN" } });

      const pilotLoad = await app.inject({
        method: "POST",
        url: "/api/pilot/load",
        headers: { cookie },
        payload: { awb: "DLV717C100001", tms_api_key: "tms_test" },
      });
      expect(pilotLoad.statusCode).toBe(403);
    }

    const adminBrandWrite = await app.inject({
      method: "PUT",
      url: "/api/brands/dellivery",
      headers: { cookie: admin.cookie },
      payload: brandBody,
    });
    expect(adminBrandWrite.statusCode).toBe(200);
    expect(spies.upsertBrandConfig).toHaveBeenCalledWith(expect.objectContaining({ brand: "dellivery" }));

    const adminPilotLoad = await app.inject({
      method: "POST",
      url: "/api/pilot/load",
      headers: { cookie: admin.cookie },
      payload: { awb: "DLV717C100001", tms_api_key: "tms_test" },
    });
    expect(adminPilotLoad.statusCode).toBe(200);
    expect(adminPilotLoad.json()).toMatchObject({
      conversation_id: "conv_loaded_1",
      chat_path: "/chat/tok_loaded_public_token_1234567890",
    });
    expect(conversations.createFromTms).toHaveBeenCalledWith({
      awb: "DLV717C100001",
      apiKey: "tms_test",
      source: "pilot",
    });

    const takeover = await app.inject({
      method: "POST",
      url: "/api/conversations/conv_test_1/takeover",
      headers: { cookie: agent.cookie },
      payload: { text: "Calling you now to confirm the address." },
    });
    expect(takeover.statusCode).toBe(200);
    expect(spies.addMessage).toHaveBeenCalledWith(
      "conv_test_1",
      "ops",
      "Calling you now to confirm the address.",
      "ops_message",
      {
        channel: "ops_console",
        actor: "agent",
        actor_name: "Support Agent",
        actor_role: "agent",
      },
    );
    expect(spies.addTimeline).toHaveBeenCalledWith("conv_test_1", "ops_takeover", {
      manual_message: true,
      actor: "agent",
      actor_role: "agent",
    });
    expect(spies.updateConversation).toHaveBeenCalledWith(
      "conv_test_1",
      expect.objectContaining({ takeover: true, needsOps: false, status: "open" }),
    );

    const flagged = await app.inject({
      method: "POST",
      url: "/api/conversations/conv_test_1/flag",
      headers: { cookie: supervisor.cookie },
      payload: { flag: true },
    });
    expect(flagged.statusCode).toBe(200);
    expect(spies.addTimeline).toHaveBeenCalledWith("conv_test_1", "flagged_for_ops", {
      actor: "supervisor",
      actor_role: "supervisor",
    });

    const released = await app.inject({
      method: "POST",
      url: "/api/conversations/conv_test_1/release",
      headers: { cookie: agent.cookie },
      payload: {},
    });
    expect(released.statusCode).toBe(200);
    expect(spies.addTimeline).toHaveBeenCalledWith("conv_test_1", "ops_released", {
      actor: "agent",
      actor_role: "agent",
    });

    const finalDetail = await app.inject({
      method: "GET",
      url: "/api/conversations/conv_test_1",
      headers: { cookie: agent.cookie },
    });
    expect(finalDetail.statusCode).toBe(200);
    expect(state.messages.some((message) => message.sender === "ops")).toBe(true);
    expect(state.timeline.some((event) => event.eventType === "ops_takeover")).toBe(true);
  });
});
