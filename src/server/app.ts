import { existsSync } from "node:fs";
import path from "node:path";
import Fastify, { LogController } from "fastify";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import { z, ZodError } from "zod";
import type { BrandAction, Language, OpsCapability, Tone } from "../shared/domain.js";
import { BRAND_ACTIONS, LANGUAGES, TONES, isTerminalOutcome } from "../shared/domain.js";
import type { OpsUser } from "./auth.js";
import {
  auditEvent,
  authenticateOps,
  clearOpsSession,
  getOpsSession,
  hasCapability,
  issueOpsSession,
} from "./auth.js";
import type { AppConfig } from "./config.js";
import type { ConversationService } from "./conversation.js";
import {
  AppError,
  ConflictError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from "./errors.js";
import type { Store } from "./store.js";
import type { TmsClient } from "./tms.js";
import {
  buildVoiceTwiml,
  verifyVoiceTwimlToken,
  VOICE_TWIML_PATH,
} from "./voice.js";
import {
  WHATSAPP_INBOUND_PATH,
  WHATSAPP_UNMATCHED_REPLY,
  buildWhatsAppSender,
  buildWhatsAppTwiml,
  buildWhatsAppWebhookUrl,
  parseWhatsAppInbound,
  verifyTwilioSignature,
} from "./whatsapp.js";
import type { WhatsAppSender } from "./whatsapp.js";
import type { OpsViewAudience } from "./views.js";
import { chatView, opsDetail, opsMetrics, opsSummary } from "./views.js";

export interface AppDeps {
  readonly config: AppConfig;
  readonly store: Store;
  readonly tms: TmsClient;
  readonly conversations: ConversationService;
  readonly whatsappSender?: WhatsAppSender | null;
  readonly logger?: boolean;
}

const credentialsSchema = z.object({
  awb: z.string().trim().min(3).max(64),
  tms_api_key: z.string().trim().min(4).max(256),
});

const messageSchema = z.object({
  text: z.string().min(1).max(4000),
});

const loginSchema = z.object({
  username: z.string().trim().min(1).max(80).optional(),
  password: z.string().min(1).max(256),
});

const customerLoginSchema = z.object({
  awb: z.string().trim().min(3).max(64),
  phone: z.string().trim().min(10).max(24),
});

const CUSTOMER_CHAT_COOKIE = "ndr_customer_chat";
const CUSTOMER_COOKIE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

function normalizeCustomerLoginPhone(value: string): string | null {
  const digits = value.replace(/\D/g, "");
  if (/^\d{10}$/.test(digits)) return digits;
  if (/^91\d{10}$/.test(digits)) return digits.slice(2);
  return null;
}

const paramsIdSchema = z.object({
  id: z.string().trim().min(1).max(120),
});

const paramsTokenSchema = z.object({
  token: z.string().trim().min(16).max(200),
});

const listQuerySchema = z.object({
  status: z.string().optional(),
  language: z.string().optional(),
  brand: z.string().optional(),
  action: z.string().optional(),
  awaiting_ops: z.enum(["true", "false"]).optional(),
  takeover: z.enum(["true", "false"]).optional(),
  q: z.string().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

const brandBodySchema = z.object({
  displayName: z.string().trim().min(1).max(80),
  tone: z.enum(TONES),
  allowedActions: z.array(z.enum(BRAND_ACTIONS)),
  languages: z.array(z.enum(LANGUAGES)).min(1),
});

const brandParamsSchema = z.object({
  brand: z.string().trim().min(1).max(80),
});

const flagSchema = z.object({
  flag: z.boolean(),
});

const opsMessageSchema = z.object({
  text: z.string().trim().min(1).max(4000),
});

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ValidationError("Invalid request body");
  return parsed.data;
}

function parseParams<T>(schema: z.ZodType<T>, params: unknown): T {
  const parsed = schema.safeParse(params);
  if (!parsed.success) throw new ValidationError("Invalid path parameter");
  return parsed.data;
}

const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const WHATSAPP_SANDBOX_JOIN = /^join\s+[a-z0-9][a-z0-9-]{0,63}$/i;

function isWhatsAppSandboxJoin(text: string): boolean {
  return WHATSAPP_SANDBOX_JOIN.test(text.trim());
}

function checkLoginThrottle(ip: string, nowMs: number): void {
  const existing = loginAttempts.get(ip);
  if (existing !== undefined && existing.resetAt <= nowMs) {
    loginAttempts.delete(ip);
    return;
  }
  if (existing !== undefined && existing.count >= 12) {
    throw new AppError("Too many login attempts. Try again later.", 429, "TOO_MANY_ATTEMPTS");
  }
  if (loginAttempts.size > 5000) {
    for (const [key, value] of loginAttempts) {
      if (value.resetAt <= nowMs) loginAttempts.delete(key);
    }
  }
}

function registerLoginFailure(ip: string, nowMs: number): void {
  const existing = loginAttempts.get(ip);
  if (existing === undefined || existing.resetAt <= nowMs) {
    loginAttempts.set(ip, { count: 1, resetAt: nowMs + 10 * 60 * 1000 });
  } else {
    existing.count += 1;
  }
}

function audienceForUser(user: OpsUser): OpsViewAudience {
  return {
    includeFinancials: hasCapability(user, "metrics:financial"),
    includeWritebackDiagnostics: hasCapability(user, "writeback:inspect"),
    includeChatLink: hasCapability(user, "conversation:share"),
  };
}

function stripQuery(url: unknown): string {
  if (typeof url !== "string") return "";
  const queryIndex = url.indexOf("?");
  return queryIndex === -1 ? url : url.slice(0, queryIndex);
}

function currentOpsUser(request: FastifyRequest): OpsUser {
  if (request.opsUser === null) throw new UnauthorizedError("Authentication required");
  return request.opsUser;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, store, conversations } = deps;
  const whatsappSender =
    deps.whatsappSender === undefined ? buildWhatsAppSender(config) : deps.whatsappSender;

  const deliverOpsReplyToWhatsApp = async (
    conversationId: string,
    text: string,
  ): Promise<void> => {
    if (!config.whatsappEnabled) return;
    const phone = await store.getWhatsAppThreadByConversation(conversationId);
    if (phone === null) return;
    if (whatsappSender === null) {
      await store.addTimeline(conversationId, "whatsapp_reply_failed", {
        code: "WHATSAPP_SENDER_NOT_CONFIGURED",
        http_status: null,
      });
      return;
    }
    try {
      const result = await whatsappSender.send({ toE164: phone, body: text });
      if (result.kind === "sent") {
        await store.addTimeline(conversationId, "whatsapp_reply_sent", {
          message_sid: result.messageSid,
          parts: result.parts,
        });
      } else {
        await store.addTimeline(conversationId, "whatsapp_reply_failed", {
          code: result.code,
          http_status: result.httpStatus,
        });
      }
    } catch {
      await store.addTimeline(conversationId, "whatsapp_reply_failed", {
        code: "WHATSAPP_SENDER_ERROR",
        http_status: null,
      });
    }
  };
  const app = Fastify({
    logger:
      deps.logger === false
        ? false
        : {
            level: config.logLevel,
            redact: [
              "req.headers.authorization",
              "req.headers.cookie",
              'res.headers["set-cookie"]',
            ],
          },
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 32 * 1024,
    trustProxy: false,
  });

  await app.register(cookie);
  app.decorateRequest("opsUser", null);

  const indexPath = path.join(config.webDistDir, "index.html");
  const hasWebBuild = existsSync(indexPath);
  if (hasWebBuild) {
    await app.register(fastifyStatic, {
      root: config.webDistDir,
      prefix: "/",
      wildcard: false,
      index: ["index.html"],
    });
  }

  app.addHook("onResponse", async (request, reply) => {
    request.log.info(
      {
        method: request.method,
        path: stripQuery(request.url),
        statusCode: reply.statusCode,
        responseTimeMs: Math.round(reply.elapsedTime * 100) / 100,
      },
      "request completed",
    );
  });

  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
    if (request.url.startsWith("/api/")) reply.header("Cache-Control", "no-store");
    return payload;
  });

  app.setErrorHandler((error: unknown, request, reply) => {
    if (error instanceof AppError) {
      void reply.code(error.statusCode).send({
        error: { code: error.code, message: error.message },
      });
      return;
    }
    if (error instanceof ZodError) {
      void reply.code(400).send({
        error: { code: "VALIDATION_ERROR", message: "Invalid request" },
      });
      return;
    }
    if (
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      (error as { statusCode?: unknown }).statusCode === 400
    ) {
      void reply.code(400).send({
        error: { code: "BAD_REQUEST", message: "Invalid request" },
      });
      return;
    }
    request.log.error(
      {
        err: error instanceof Error ? { name: error.name } : { name: "UnknownError" },
      },
      "Unhandled request error",
    );
    void reply.code(500).send({
      error: { code: "INTERNAL_ERROR", message: "Internal server error" },
    });
  });

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith("/api/")) {
      void reply.code(404).send({
        error: { code: "NOT_FOUND", message: "Endpoint not found" },
      });
      return;
    }
    if (request.method === "GET" && hasWebBuild) {
      const pathname = request.url.split("?")[0] ?? "/";
      if (path.extname(pathname) === "") {
        void reply.type("text/html; charset=utf-8").sendFile("index.html");
        return;
      }
    }
    void reply.code(404).send("Not found");
  });

  const requireCapability =
    (capability: OpsCapability) =>
    async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      const user = getOpsSession(config, request.cookies);
      if (user === null) {
        await reply.code(401).send({
          error: { code: "UNAUTHORIZED", message: "Authentication required" },
        });
        return;
      }
      request.opsUser = user;
      if (!hasCapability(user, capability)) {
        auditEvent(request, "authz.denied", capability, {
          method: request.method,
          path: request.url.split("?")[0] ?? request.url,
        });
        await reply.code(403).send({
          error: { code: "FORBIDDEN", message: "Your role does not permit this action" },
        });
      }
    };

  async function detailFor(
    id: string,
    user: OpsUser,
  ): Promise<Readonly<Record<string, unknown>>> {
    const conversation = await store.getConversation(id);
    if (conversation === null) throw new NotFoundError("Conversation not found");
    const [messages, timeline, intents, cost] = await Promise.all([
      store.listMessages(id),
      store.listTimeline(id),
      store.listWriteIntents(id),
      store.getConversationCost(id),
    ]);
    return opsDetail(
      { conversation, messages, timeline, intents, cost },
      audienceForUser(user),
    );
  }

  async function chatViewForToken(token: string): Promise<{
    readonly view: Readonly<Record<string, unknown>>;
    readonly conversationId: string;
  }> {
    const conversation = await store.getConversationByToken(token);
    if (conversation === null) throw new NotFoundError("Conversation not found");
    const [brand, messages] = await Promise.all([
      store.getBrandConfig(conversation.brand, conversation.brand),
      store.listMessages(conversation.id),
    ]);
    return {
      view: chatView({ conversation, brand, messages }),
      conversationId: conversation.id,
    };
  }

  // ---------- Public / health ----------
  app.get("/api/health", async () => {
    await store.pool.query("SELECT 1");
    return { ok: true, db: "ok", time: new Date().toISOString() };
  });

  await app.register(async (voiceApp) => {
    voiceApp.addContentTypeParser(
      "application/x-www-form-urlencoded",
      { parseAs: "string" },
      (_request, _body, done) => {
        done(null, {});
      },
    );
    voiceApp.route({
      method: ["GET", "POST"],
      url: VOICE_TWIML_PATH,
      handler: async (request, reply) => {
        const query = request.query as { readonly token?: unknown };
        const token = typeof query.token === "string" ? query.token : "";
        const payload = verifyVoiceTwimlToken(token, config.appSecret);
        if (payload === null) {
          return reply.code(403).type("text/plain; charset=utf-8").send("Invalid voice callback");
        }
        return reply
          .type("text/xml; charset=utf-8")
          .send(buildVoiceTwiml(payload.language, payload.text));
      },
    });
  });

  await app.register(async (whatsappApp) => {
    whatsappApp.addContentTypeParser(
      "application/x-www-form-urlencoded",
      { parseAs: "string" },
      (_request, body, done) => {
        done(null, body);
      },
    );
    whatsappApp.post(WHATSAPP_INBOUND_PATH, async (request, reply) => {
      const webhookUrl = buildWhatsAppWebhookUrl(config);
      if (webhookUrl === null) {
        return reply
          .code(503)
          .type("text/plain; charset=utf-8")
          .send("WhatsApp channel is not configured");
      }

      const rawBody = typeof request.body === "string" ? request.body : "";
      const params = new URLSearchParams(rawBody);
      const header = request.headers["x-twilio-signature"];
      const signature = Array.isArray(header) ? (header[0] ?? "") : (header ?? "");
      const queryIndex = request.url.indexOf("?");
      const signedUrl = `${webhookUrl}${queryIndex === -1 ? "" : request.url.slice(queryIndex)}`;
      const validSignature = verifyTwilioSignature({
        authToken: config.twilioAuthToken,
        signature,
        url: signedUrl,
        params,
      });
      if (!validSignature) {
        return reply
          .code(403)
          .type("text/plain; charset=utf-8")
          .send("Invalid WhatsApp webhook signature");
      }

      const parsed = parseWhatsAppInbound(params);
      if (parsed.kind === "ignored") {
        request.log.info(
          { reason: parsed.reason, hasMessageSid: parsed.messageSid !== null },
          "Ignored WhatsApp webhook",
        );
        return reply
          .code(200)
          .type("text/xml; charset=utf-8")
          .send(buildWhatsAppTwiml([]));
      }

      const conversation = await store.findActiveConversationByPhone(parsed.fromE164);
      const claimed = await store.claimWhatsAppInbound(
        parsed.messageSid,
        parsed.fromE164,
        conversation?.id ?? null,
      );
      if (!claimed) {
        return reply
          .code(200)
          .type("text/xml; charset=utf-8")
          .send(buildWhatsAppTwiml([]));
      }

      if (isWhatsAppSandboxJoin(parsed.body)) {
        await store.completeWhatsAppInbound(parsed.messageSid);
        return reply
          .code(200)
          .type("text/xml; charset=utf-8")
          .send(buildWhatsAppTwiml([]));
      }

      if (conversation === null) {
        await store.completeWhatsAppInbound(parsed.messageSid);
        return reply
          .code(200)
          .type("text/xml; charset=utf-8")
          .send(buildWhatsAppTwiml([WHATSAPP_UNMATCHED_REPLY]));
      }

      try {
        await store.bindWhatsAppThread(parsed.fromE164, conversation.id);
        const outcome = await conversations.receiveMessage(conversation.id, parsed.body, "whatsapp");
        await store.completeWhatsAppInbound(parsed.messageSid);
        return reply
          .code(200)
          .type("text/xml; charset=utf-8")
          .send(buildWhatsAppTwiml(outcome.replies));
      } catch (error) {
        await store.releaseWhatsAppInbound(parsed.messageSid).catch(() => undefined);
        throw error;
      }
    });
  });

  // ---------- Auth ----------
  app.post("/api/auth/login", async (request, reply) => {
    const nowMs = Date.now();
    checkLoginThrottle(request.ip, nowMs);
    const body = parseBody(loginSchema, request.body);
    const user = authenticateOps(config, body.username ?? "admin", body.password);
    if (user === null) {
      registerLoginFailure(request.ip, nowMs);
      request.log.warn(
        {
          audit: true,
          actor: "anonymous",
          action: "auth.login_failed",
          resource: "ops-console",
          username: (body.username ?? "admin").slice(0, 80),
        },
        "audit",
      );
      throw new UnauthorizedError("Invalid username or password");
    }
    loginAttempts.delete(request.ip);
    request.opsUser = user;
    issueOpsSession(config, reply, user);
    auditEvent(request, "auth.login_succeeded", "ops-console");
    return { ok: true, user };
  });

  app.get("/api/auth/me", async (request) => {
    const user = getOpsSession(config, request.cookies);
    return user === null ? { authenticated: false } : { authenticated: true, user };
  });

  app.post("/api/auth/logout", async (request, reply) => {
    const user = getOpsSession(config, request.cookies);
    if (user !== null) {
      request.opsUser = user;
      auditEvent(request, "auth.logout", "ops-console");
    }
    clearOpsSession(config, reply);
    return { ok: true };
  });

  app.get(
    "/api/ops/metrics",
    { preHandler: requireCapability("metrics:view") },
    async (request) => {
      const user = currentOpsUser(request);
      const metrics = await store.getMetrics();
      return {
        metrics: opsMetrics(metrics, hasCapability(user, "metrics:financial")),
        generatedAt: new Date().toISOString(),
      };
    },
  );

  app.get(
    "/api/conversations",
    { preHandler: requireCapability("conversation:read") },
    async (request) => {
      const parsed = listQuerySchema.safeParse(request.query);
      if (!parsed.success) throw new ValidationError("Invalid query parameters");
      const query = parsed.data;
      const result = await store.listConversations({
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.language === undefined ? {} : { language: query.language }),
        ...(query.brand === undefined ? {} : { brand: query.brand }),
        ...(query.action === undefined ? {} : { action: query.action }),
        ...(query.awaiting_ops === "true" ? { awaitingOps: true } : {}),
        ...(query.takeover === "true" ? { takeover: true } : {}),
        ...(query.q === undefined ? {} : { q: query.q }),
        limit: query.limit,
        offset: query.offset,
      });
      return {
        items: result.items.map(opsSummary),
        total: result.total,
        limit: query.limit,
        offset: query.offset,
      };
    },
  );

  app.get(
    "/api/conversations/:id",
    { preHandler: requireCapability("conversation:read") },
    async (request) => {
      const params = parseParams(paramsIdSchema, request.params);
      return detailFor(params.id, currentOpsUser(request));
    },
  );

  app.post(
    "/api/conversations/:id/takeover",
    { preHandler: requireCapability("conversation:reply") },
    async (request) => {
      const user = currentOpsUser(request);
      const params = parseParams(paramsIdSchema, request.params);
      const body = parseBody(opsMessageSchema, request.body);
      const conversation = await store.getConversation(params.id);
      if (conversation === null) throw new NotFoundError("Conversation not found");
      if (isTerminalOutcome(conversation.status)) {
        throw new ConflictError("Cannot take over a terminal conversation");
      }
      const now = new Date();
      await store.addMessage(conversation.id, "ops", body.text, "ops_message", {
        channel: "ops_console",
        actor: user.username,
        actor_name: user.displayName,
        actor_role: user.role,
      });
      await store.addCost(
        conversation.id,
        "outbound_message",
        config.outboundMessageCostInr,
        "ops_message",
      );
      await store.addTimeline(conversation.id, "ops_takeover", {
        manual_message: true,
        actor: user.username,
        actor_role: user.role,
      });
      await store.updateConversation(conversation.id, {
        takeover: true,
        needsOps: false,
        status: conversation.status === "needs_ops" ? "open" : conversation.status,
        reminderDueAt: null,
        handoffDueAt: null,
        lastMessageAt: now,
      });
      await deliverOpsReplyToWhatsApp(conversation.id, body.text);
      auditEvent(request, "conversation.takeover", `conversation:${conversation.id}`);
      return detailFor(conversation.id, user);
    },
  );

  app.post(
    "/api/conversations/:id/flag",
    { preHandler: requireCapability("conversation:flag") },
    async (request) => {
      const user = currentOpsUser(request);
      const params = parseParams(paramsIdSchema, request.params);
      const body = parseBody(flagSchema, request.body);
      const conversation = await store.getConversation(params.id);
      if (conversation === null) throw new NotFoundError("Conversation not found");
      if (isTerminalOutcome(conversation.status)) {
        throw new ConflictError("Cannot change the ops flag on a terminal conversation");
      }
      if (body.flag) {
        await store.updateConversation(conversation.id, {
          needsOps: true,
          status: "needs_ops",
          reminderDueAt: null,
          handoffDueAt: null,
        });
        await store.addTimeline(conversation.id, "flagged_for_ops", {
          actor: user.username,
          actor_role: user.role,
        });
      } else {
        await store.updateConversation(conversation.id, {
          needsOps: false,
          status: conversation.status === "needs_ops" ? "open" : conversation.status,
        });
        await store.addTimeline(conversation.id, "unflagged_for_ops", {
          actor: user.username,
          actor_role: user.role,
        });
      }
      auditEvent(request, body.flag ? "conversation.flagged" : "conversation.unflagged", `conversation:${conversation.id}`);
      return detailFor(conversation.id, user);
    },
  );

  app.post(
    "/api/conversations/:id/release",
    { preHandler: requireCapability("conversation:release") },
    async (request) => {
      const user = currentOpsUser(request);
      const params = parseParams(paramsIdSchema, request.params);
      const conversation = await store.getConversation(params.id);
      if (conversation === null) throw new NotFoundError("Conversation not found");
      if (isTerminalOutcome(conversation.status)) {
        throw new ConflictError("Cannot release a terminal conversation");
      }
      await store.updateConversation(conversation.id, {
        takeover: false,
        ...(conversation.status === "open" && conversation.reminderSentAt === null
          ? { reminderDueAt: new Date(Date.now() + config.reminderDelayMs) }
          : {}),
      });
      await store.addTimeline(conversation.id, "ops_released", {
        actor: user.username,
        actor_role: user.role,
      });
      auditEvent(request, "conversation.released", `conversation:${conversation.id}`);
      return detailFor(conversation.id, user);
    },
  );

  app.get(
    "/api/brands",
    { preHandler: requireCapability("brand:read") },
    async () => {
      const items = await store.listBrandConfigs();
      return { items };
    },
  );

  app.put(
    "/api/brands/:brand",
    { preHandler: requireCapability("brand:write") },
    async (request) => {
      const params = parseParams(brandParamsSchema, request.params);
      const body = parseBody(brandBodySchema, request.body);
      const brand = await store.upsertBrandConfig({
        brand: params.brand,
        displayName: body.displayName,
        tone: body.tone as Tone,
        allowedActions: [...new Set(body.allowedActions)] as BrandAction[],
        languages: [...new Set(body.languages)] as Language[],
      });
      auditEvent(request, "brand.updated", `brand:${params.brand}`, { brand: params.brand });
      return { brand };
    },
  );

  app.post(
    "/api/pilot/load",
    { preHandler: requireCapability("pilot:load") },
    async (request) => {
      const body = parseBody(credentialsSchema, request.body);
      const created = await conversations.createFromTms({
        awb: body.awb,
        apiKey: body.tms_api_key,
        source: "pilot",
      });
      if (!created.created) {
        throw new ConflictError("A conversation already exists for this AWB");
      }
      auditEvent(request, "pilot.loaded", `conversation:${created.conversation.id}`);
      return {
        conversation_id: created.conversation.id,
        chat_path: `/chat/${created.conversation.publicToken}`,
        greeting: created.greeting,
      };
    },
  );

  // ---------- Customer chat ----------
  async function customerChatFor(
    request: FastifyRequest,
  ): Promise<{ readonly view: Readonly<Record<string, unknown>>; readonly conversationId: string }> {
    const token = request.cookies[CUSTOMER_CHAT_COOKIE];
    if (typeof token !== "string" || token.length < 16) {
      throw new UnauthorizedError("Customer login required");
    }
    const conversation = await store.getConversationByToken(token);
    if (conversation === null) throw new UnauthorizedError("Customer login required");
    const [brand, messages] = await Promise.all([
      store.getBrandConfig(conversation.brand, conversation.brand),
      store.listMessages(conversation.id),
    ]);
    return {
      view: chatView({ conversation, brand, messages }),
      conversationId: conversation.id,
    };
  }

  app.post("/api/chat/login", async (request, reply) => {
    const nowMs = Date.now();
    checkLoginThrottle(request.ip, nowMs);
    const body = parseBody(customerLoginSchema, request.body);
    const phone = normalizeCustomerLoginPhone(body.phone);
    const conversation =
      phone === null ? null : await store.findConversationForCustomerLogin(body.awb, phone);
    if (conversation === null) {
      registerLoginFailure(request.ip, nowMs);
      throw new UnauthorizedError("Invalid AWB number or phone number");
    }
    loginAttempts.delete(request.ip);
    reply.setCookie(CUSTOMER_CHAT_COOKIE, conversation.publicToken, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: config.cookieSecure,
      maxAge: CUSTOMER_COOKIE_MAX_AGE_SECONDS,
    });
    return { ok: true, chat_path: "/chat" };
  });

  app.get("/api/chat/me", async (request) => {
    const chat = await customerChatFor(request);
    return chat.view;
  });

  app.post("/api/chat/me/messages", async (request) => {
    const body = parseBody(messageSchema, request.body);
    const chat = await customerChatFor(request);
    await conversations.receiveMessage(chat.conversationId, body.text, "web");
    const updated = await customerChatFor(request);
    return updated.view;
  });

  app.post("/api/chat/logout", async (_request, reply) => {
    reply.clearCookie(CUSTOMER_CHAT_COOKIE, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: config.cookieSecure,
    });
    return { ok: true };
  });

  app.get("/api/chat/:token", async (request) => {
    const params = parseParams(paramsTokenSchema, request.params);
    const chat = await chatViewForToken(params.token);
    return chat.view;
  });

  app.post("/api/chat/:token/messages", async (request) => {
    const params = parseParams(paramsTokenSchema, request.params);
    const body = parseBody(messageSchema, request.body);
    await conversations.receiveByToken(params.token, body.text);
    const chat = await chatViewForToken(params.token);
    return chat.view;
  });

  // ---------- Eval hooks (gated) ----------
  if (config.evalHooksEnabled) {
    app.post("/api/eval/conversations", async (request) => {
      const body = parseBody(credentialsSchema, request.body);
      const created = await conversations.createFromTms({
        awb: body.awb,
        apiKey: body.tms_api_key,
        source: "eval",
      });
      return {
        conversation_id: created.conversation.id,
        messages: [{ text: created.greeting }],
      };
    });

    app.post("/api/eval/conversations/:id/messages", async (request) => {
      const params = parseParams(paramsIdSchema, request.params);
      const body = parseBody(messageSchema, request.body);
      const outcome = await conversations.receiveMessage(params.id, body.text);
      return { messages: outcome.replies.map((text) => ({ text })) };
    });
  }

  return app;
}
