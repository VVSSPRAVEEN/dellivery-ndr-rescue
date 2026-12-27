import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { ConversationService } from "./conversation.js";
import { createPool, migrate, waitForDatabase } from "./db.js";
import { loadEnvFileIfPresent } from "./env.js";
import { buildSemanticInterpreter } from "./llm.js";
import { NdrPoller } from "./ndr-poller.js";
import { buildRealityChecker } from "./reality.js";
import { Scheduler } from "./scheduler.js";
import { Store } from "./store.js";
import { TmsClient } from "./tms.js";
import { buildVoiceCaller } from "./voice.js";
import { buildWhatsAppSender } from "./whatsapp.js";
import { Writeback } from "./writeback.js";

async function main(): Promise<void> {
  loadEnvFileIfPresent();
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  await waitForDatabase(pool);
  await migrate(pool, config.rootDir);

  const store = new Store(pool);
  const tms = new TmsClient(pool, {
    baseUrl: config.tmsBase,
    rateLimitPerMinute: config.tmsRateLimitPerMinute,
    requestTimeoutMs: config.tmsRequestTimeoutMs,
    maxAttempts: config.tmsWriteMaxAttempts,
  });
  const writeback = new Writeback(store, tms);
  const semantic = buildSemanticInterpreter(config);
  const voice = buildVoiceCaller(config);
  const reality = buildRealityChecker(config);
  const whatsapp = buildWhatsAppSender(config);
  const conversations = new ConversationService(
    store,
    tms,
    writeback,
    config,
    semantic,
    voice,
    reality,
    whatsapp,
  );
  const scheduler = new Scheduler(store, conversations, config.schedulerIntervalMs);
  const app = await buildApp({ config, store, tms, conversations, whatsappSender: whatsapp });
  try {
    const recovered = await conversations.recoverIncompleteGreetings();
    if (recovered > 0) {
      app.log.warn({ recovered }, "Recovered incomplete greeting conversations");
    }
  } catch (error) {
    app.log.warn(
      {
        err:
          error instanceof Error
            ? { name: error.name, message: error.message }
            : { name: "UnknownError" },
      },
      "Failed to recover incomplete greeting conversations",
    );
  }
  if (semantic !== null) {
    app.log.info(
      {
        llmModel: config.llmModel,
        llmFallbackModel: config.llmFallbackModel,
        llmBaseUrl: config.llmBaseUrl,
      },
      "LLM semantic interpreter enabled",
    );
  } else {
    app.log.warn("LLM semantic interpreter is not configured; customer messages will fail closed");
  }
  if (config.realityCheckEnabled) {
    app.log.info(
      {
        realityLiveEnabled: config.realityLiveEnabled,
        exaConfigured: config.exaApiKey !== null,
        realityTimeoutMs: config.realityTimeoutMs,
        realityCacheTtlMs: config.realityCacheTtlMs,
      },
      "Delivery reality checks enabled",
    );
  } else {
    app.log.warn("Delivery reality checks are disabled by configuration");
  }
  if (voice !== null) {
    app.log.info(
      {
        voiceFollowupDelayMs: config.voiceFollowupDelayMs,
        voiceQuietStartHour: config.voiceQuietStartHour,
        voiceQuietEndHour: config.voiceQuietEndHour,
      },
      "Twilio voice follow-up enabled",
    );
  }

  const poller =
    config.tmsNdrPollEnabled && config.tmsPollApiKeys.length > 0
      ? new NdrPoller({
          tms,
          store,
          conversations,
          apiKeys: config.tmsPollApiKeys,
          intervalMs: config.tmsNdrPollIntervalMs,
          maxPagesPerPoll: config.tmsNdrPollMaxPages,
          maxConversations: config.tmsNdrPollMaxConversations,
          status: config.tmsNdrPollStatus,
          onRun: (result) => {
            if (result.polled > 0 || result.feedErrors > 0 || result.failed > 0) {
              app.log.info({ ...result }, "TMS NDR poll completed");
            }
          },
          onError: (error, context) => {
            app.log.warn({ errorName: error.name, context }, "TMS NDR poll error");
          },
        })
      : null;

  if (config.runScheduler) scheduler.start();
  if (poller !== null) {
    poller.start({ immediate: true });
    app.log.info(
      {
        apiKeyCount: poller.apiKeyCount,
        status: config.tmsNdrPollStatus,
        intervalMs: config.tmsNdrPollIntervalMs,
        maxPagesPerPoll: config.tmsNdrPollMaxPages,
      },
      "TMS NDR poller started",
    );
  }

  let closing = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return;
    closing = true;
    poller?.stop();
    scheduler.stop();
    app.log.info({ signal }, "Shutting down");
    try {
      await app.close();
    } finally {
      try {
        await tms.close();
      } finally {
        await pool.end();
      }
    }
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });

  try {
    await app.listen({ port: config.port, host: "0.0.0.0" });
  } catch (error) {
    poller?.stop();
    scheduler.stop();
    app.log.error(
      { err: error instanceof Error ? { name: error.name, message: error.message } : { name: "UnknownError" } },
      "Failed to start server",
    );
    await tms.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  const name = error instanceof Error ? error.name : "UnknownError";
  const message = error instanceof Error ? error.message : "";
  process.stderr.write(`Fatal startup error: ${name}: ${message}\n`);
  process.exitCode = 1;
});
