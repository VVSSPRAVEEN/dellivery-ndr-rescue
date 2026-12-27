import { z } from "zod";
import type { OpsRole } from "../shared/domain.js";

const booleanString = z
  .enum(["true", "false", "1", "0"])
  .transform((value) => value === "true" || value === "1");

const optionalHttpsOrigin = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z
    .string()
    .trim()
    .url()
    .refine(
      (value) => {
        const parsed = new URL(value);
        return (
          parsed.protocol === "https:" &&
          parsed.username === "" &&
          parsed.password === "" &&
          parsed.pathname === "/" &&
          parsed.search === "" &&
          parsed.hash === ""
        );
      },
      { message: "must be an HTTPS origin without path, query or credentials" },
    )
    .optional(),
);

const optionalIndianMobile = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z
    .string()
    .trim()
    .regex(/^\+91[6-9]\d{9}$/, {
      message: "must be an Indian mobile number in +91XXXXXXXXXX format",
    })
    .optional(),
);

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  APP_SECRET: z.string().min(16).default("dellivery-local-app-secret-change-me"),
  DATABASE_URL: z
    .string()
    .min(1)
    .default("postgres://ndr:ndr@localhost:55432/ndr_rescue"),
  TMS_BASE: z.string().url().default("https://d2fx6o52qv8n2b.cloudfront.net"),
  TMS_API_KEY: z.string().optional(),
  TMS_POLL_API_KEYS: z.string().optional(),
  TMS_NDR_POLL_ENABLED: booleanString.optional(),
  TMS_NDR_POLL_STATUS: z.enum(["open", "closed"]).default("open"),
  TMS_NDR_POLL_INTERVAL_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
  TMS_NDR_POLL_MAX_PAGES: z.coerce.number().int().min(1).max(1000).default(100),
  TMS_NDR_POLL_MAX_CONVERSATIONS: z.coerce.number().int().min(0).max(100_000).default(8),
  TMS_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(30).default(24),
  TMS_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(6000),
  TMS_WRITE_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(6).default(4),
  OPS_PASSWORD: z.string().min(1).default("dellivery-demo"),
  OPS_ADMIN_USERNAME: z.string().trim().min(1).max(80).default("admin"),
  OPS_ADMIN_NAME: z.string().trim().min(1).max(80).default("Ops Admin"),
  OPS_AGENT_USERNAME: z.string().trim().min(1).max(80).default("agent"),
  OPS_AGENT_PASSWORD: z.string().min(1).max(256).default("dellivery-agent"),
  OPS_AGENT_NAME: z.string().trim().min(1).max(80).default("Support Agent"),
  OPS_SUPERVISOR_USERNAME: z.string().trim().min(1).max(80).default("supervisor"),
  OPS_SUPERVISOR_PASSWORD: z.string().min(1).max(256).default("dellivery-supervisor"),
  OPS_SUPERVISOR_NAME: z.string().trim().min(1).max(80).default("Support Supervisor"),
  SESSION_SECRET: z.string().min(16).default("dellivery-local-session-secret-change-me"),
  COOKIE_SECURE: booleanString.default(false),
  OPS_SESSION_HOURS: z.coerce.number().int().min(1).max(72).default(12),
  ENABLE_EVAL_HOOKS: booleanString.optional(),
  REMINDER_DELAY_MS: z.coerce.number().int().min(0).max(86_400_000).default(1_800_000),
  HANDOFF_DELAY_MS: z.coerce.number().int().min(0).max(86_400_000).default(1_800_000),
  SCHEDULER_INTERVAL_MS: z.coerce.number().int().min(100).max(60_000).default(1000),
  RUN_SCHEDULER: booleanString.default(true),
  OUTBOUND_MESSAGE_COST_INR: z.coerce.number().min(0).max(100).default(0.12),
  LLM_COST_PER_1K_TOKENS_INR: z.coerce.number().min(0).max(1000).default(0),
  LLM_ENABLED: booleanString.optional(),
  LLM_BASE_URL: z.string().url().default("https://opencode.ai/inference/go/openai/v1"),
  LLM_API_KEY: z.string().optional(),
  LLM_MODEL: z
    .string()
    .trim()
    .max(120)
    .optional()
    .transform((value) => (value === undefined || value === "" ? "deepseek-v4.1-flash" : value)),
  LLM_FALLBACK_MODEL: z
    .string()
    .trim()
    .max(120)
    .optional()
    .transform((value) => (value === undefined || value === "" ? null : value)),
  LLM_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(4000),
  LLM_MIN_CONFIDENCE: z.coerce.number().min(0).max(1).default(0.7),
  LLM_USER_AGENT: z.string().trim().min(1).max(120).default("dellivery-ndr-rescue/1.0"),
  EXA_API_KEY: z.string().trim().optional(),
  REALITY_CHECK_ENABLED: booleanString.default(true),
  REALITY_LIVE_ENABLED: booleanString.optional(),
  REALITY_TIMEOUT_MS: z.coerce.number().int().min(500).max(15000).default(3500),
  REALITY_CACHE_TTL_MS: z.coerce.number().int().min(1000).max(86_400_000).default(900_000),
  VOICE_CALLS_ENABLED: booleanString.default(false),
  WHATSAPP_ENABLED: booleanString.optional(),
  TWILIO_ACCOUNT_SID: z.string().trim().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_FROM_NUMBER: z.string().trim().optional(),
  TWILIO_WHATSAPP_FROM: z.string().trim().optional(),
  TWILIO_WHATSAPP_TEMPLATE_SID: z.string().trim().optional(),
  DEMO_REDIRECT_PHONE: optionalIndianMobile,
  PUBLIC_BASE_URL: optionalHttpsOrigin,
  RENDER_EXTERNAL_URL: optionalHttpsOrigin,
  PAYMENT_RECHECK_DELAY_MS: z.coerce.number().int().min(1000).max(86_400_000).default(300_000),
  VOICE_FOLLOWUP_DELAY_MS: z.coerce.number().int().min(0).max(86_400_000).default(600_000),
  VOICE_QUIET_START_HOUR: z.coerce.number().int().min(0).max(23).default(21),
  VOICE_QUIET_END_HOUR: z.coerce.number().int().min(0).max(23).default(9),
  VOICE_CALL_COST_INR: z.coerce.number().min(0).max(1000).default(0),
});

export interface OpsAccountConfig {
  readonly username: string;
  readonly password: string;
  readonly role: OpsRole;
  readonly displayName: string;
}

export interface AppConfig {
  readonly nodeEnv: "development" | "test" | "production";
  readonly port: number;
  readonly logLevel: "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";
  readonly appSecret: string;
  readonly databaseUrl: string;
  readonly tmsBase: string;
  readonly tmsRateLimitPerMinute: number;
  readonly tmsRequestTimeoutMs: number;
  readonly tmsWriteMaxAttempts: number;
  readonly tmsPollApiKeys: readonly string[];
  readonly tmsNdrPollEnabled: boolean;
  readonly tmsNdrPollStatus: "open" | "closed";
  readonly tmsNdrPollIntervalMs: number;
  readonly tmsNdrPollMaxPages: number;
  readonly tmsNdrPollMaxConversations: number;
  readonly opsAccounts: readonly OpsAccountConfig[];
  readonly sessionSecret: string;
  readonly cookieSecure: boolean;
  readonly opsSessionHours: number;
  readonly evalHooksEnabled: boolean;
  readonly reminderDelayMs: number;
  readonly handoffDelayMs: number;
  readonly paymentRecheckDelayMs: number;
  readonly schedulerIntervalMs: number;
  readonly runScheduler: boolean;
  readonly outboundMessageCostInr: number;
  readonly llmCostPer1kTokensInr: number;
  readonly llmEnabled: boolean;
  readonly llmBaseUrl: string;
  readonly llmApiKey: string | null;
  readonly llmModel: string;
  readonly llmFallbackModel: string | null;
  readonly llmTimeoutMs: number;
  readonly llmMinConfidence: number;
  readonly llmUserAgent: string;
  readonly exaApiKey: string | null;
  readonly realityCheckEnabled: boolean;
  readonly realityLiveEnabled: boolean;
  readonly realityTimeoutMs: number;
  readonly realityCacheTtlMs: number;
  readonly voiceCallsEnabled: boolean;
  readonly whatsappEnabled: boolean;
  readonly twilioAccountSid: string;
  readonly twilioAuthToken: string;
  readonly twilioFromNumber: string;
  readonly twilioWhatsAppFrom: string;
  readonly twilioWhatsAppTemplateSid: string | null;
  readonly demoRedirectPhone: string | null;
  readonly publicBaseUrl: string;
  readonly voiceFollowupDelayMs: number;
  readonly voiceQuietStartHour: number;
  readonly voiceQuietEndHour: number;
  readonly voiceCallCostInr: number;
  readonly rootDir: string;
  readonly webDistDir: string;
}

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
    throw new ConfigError(`Invalid configuration: ${fields}`);
  }
  const value = parsed.data;
  const rootDir = process.cwd();
  const evalDefault = value.NODE_ENV !== "production";
  const opsAccounts: readonly OpsAccountConfig[] = [
    {
      username: value.OPS_AGENT_USERNAME.toLowerCase(),
      password: value.OPS_AGENT_PASSWORD,
      role: "agent",
      displayName: value.OPS_AGENT_NAME,
    },
    {
      username: value.OPS_SUPERVISOR_USERNAME.toLowerCase(),
      password: value.OPS_SUPERVISOR_PASSWORD,
      role: "supervisor",
      displayName: value.OPS_SUPERVISOR_NAME,
    },
    {
      username: value.OPS_ADMIN_USERNAME.toLowerCase(),
      password: value.OPS_PASSWORD,
      role: "admin",
      displayName: value.OPS_ADMIN_NAME,
    },
  ];
  const usernames = new Set<string>();
  for (const account of opsAccounts) {
    if (usernames.has(account.username)) {
      throw new ConfigError("Invalid configuration: console usernames must be unique");
    }
    usernames.add(account.username);
  }
  const pollApiKeys: string[] = [];
  for (const group of [value.TMS_API_KEY ?? "", value.TMS_POLL_API_KEYS ?? ""]) {
    for (const part of group.split(",")) {
      const key = part.trim();
      if (key !== "" && !pollApiKeys.includes(key)) pollApiKeys.push(key);
    }
  }
  const llmApiKey = (value.LLM_API_KEY ?? "").trim();
  const exaApiKey = (value.EXA_API_KEY ?? "").trim();
  const publicBaseUrl = (value.PUBLIC_BASE_URL ?? value.RENDER_EXTERNAL_URL ?? "").replace(
    /\/+$/,
    "",
  );
  return {
    nodeEnv: value.NODE_ENV,
    port: value.PORT,
    logLevel: value.LOG_LEVEL,
    appSecret: value.APP_SECRET,
    databaseUrl: value.DATABASE_URL,
    tmsBase: value.TMS_BASE.replace(/\/+$/, ""),
    tmsRateLimitPerMinute: value.TMS_RATE_LIMIT_PER_MINUTE,
    tmsRequestTimeoutMs: value.TMS_REQUEST_TIMEOUT_MS,
    tmsWriteMaxAttempts: value.TMS_WRITE_MAX_ATTEMPTS,
    tmsPollApiKeys: pollApiKeys,
    tmsNdrPollEnabled: value.TMS_NDR_POLL_ENABLED ?? pollApiKeys.length > 0,
    tmsNdrPollStatus: value.TMS_NDR_POLL_STATUS,
    tmsNdrPollIntervalMs: value.TMS_NDR_POLL_INTERVAL_MS,
    tmsNdrPollMaxPages: value.TMS_NDR_POLL_MAX_PAGES,
    tmsNdrPollMaxConversations: value.TMS_NDR_POLL_MAX_CONVERSATIONS,
    opsAccounts,
    sessionSecret: value.SESSION_SECRET,
    cookieSecure: value.COOKIE_SECURE,
    opsSessionHours: value.OPS_SESSION_HOURS,
    evalHooksEnabled: value.ENABLE_EVAL_HOOKS ?? evalDefault,
    reminderDelayMs: value.REMINDER_DELAY_MS,
    handoffDelayMs: value.HANDOFF_DELAY_MS,
    paymentRecheckDelayMs: value.PAYMENT_RECHECK_DELAY_MS,
    schedulerIntervalMs: value.SCHEDULER_INTERVAL_MS,
    runScheduler: value.RUN_SCHEDULER,
    outboundMessageCostInr: value.OUTBOUND_MESSAGE_COST_INR,
    llmCostPer1kTokensInr: value.LLM_COST_PER_1K_TOKENS_INR,
    llmEnabled: value.LLM_ENABLED ?? llmApiKey !== "",
    llmBaseUrl: value.LLM_BASE_URL.replace(/\/+$/, ""),
    llmApiKey: llmApiKey === "" ? null : llmApiKey,
    llmModel: value.LLM_MODEL,
    llmFallbackModel:
      value.LLM_FALLBACK_MODEL === null || value.LLM_FALLBACK_MODEL === value.LLM_MODEL
        ? null
        : value.LLM_FALLBACK_MODEL,
    llmTimeoutMs: value.LLM_TIMEOUT_MS,
    llmMinConfidence: value.LLM_MIN_CONFIDENCE,
    llmUserAgent: value.LLM_USER_AGENT,
    exaApiKey: exaApiKey === "" ? null : exaApiKey,
    realityCheckEnabled: value.REALITY_CHECK_ENABLED,
    realityLiveEnabled: value.REALITY_LIVE_ENABLED ?? exaApiKey !== "",
    realityTimeoutMs: value.REALITY_TIMEOUT_MS,
    realityCacheTtlMs: value.REALITY_CACHE_TTL_MS,
    voiceCallsEnabled: value.VOICE_CALLS_ENABLED,
    whatsappEnabled:
      value.WHATSAPP_ENABLED ?? (value.TWILIO_WHATSAPP_FROM ?? "").trim() !== "",
    twilioAccountSid: value.TWILIO_ACCOUNT_SID ?? "",
    twilioAuthToken: value.TWILIO_AUTH_TOKEN ?? "",
    twilioFromNumber: value.TWILIO_FROM_NUMBER ?? "",
    twilioWhatsAppFrom: value.TWILIO_WHATSAPP_FROM ?? "",
    twilioWhatsAppTemplateSid:
      (value.TWILIO_WHATSAPP_TEMPLATE_SID ?? "").trim() === ""
        ? null
        : (value.TWILIO_WHATSAPP_TEMPLATE_SID ?? "").trim(),
    demoRedirectPhone: value.DEMO_REDIRECT_PHONE ?? null,
    publicBaseUrl,
    voiceFollowupDelayMs: value.VOICE_FOLLOWUP_DELAY_MS,
    voiceQuietStartHour: value.VOICE_QUIET_START_HOUR,
    voiceQuietEndHour: value.VOICE_QUIET_END_HOUR,
    voiceCallCostInr: value.VOICE_CALL_COST_INR,
    rootDir,
    webDistDir: `${rootDir}/dist/web`,
  };
}
