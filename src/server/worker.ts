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
              process.stdout.write(
                `NDR poll: polled=${result.polled} created=${result.created} skipped=${result.skipped} failed=${result.failed} feedErrors=${result.feedErrors}\n`,
              );
            }
          },
        })
      : null;
  scheduler.start({ unref: false });
  poller?.start({ immediate: true, unref: false });
  process.stdout.write("NDR Rescue scheduler worker started\n");
  if (semantic !== null) {
    process.stdout.write(
      `LLM semantic interpreter enabled (model=${config.llmModel}${config.llmFallbackModel === null ? "" : `, fallback=${config.llmFallbackModel}`}, base=${config.llmBaseUrl})\n`,
    );
  } else {
    process.stderr.write(
      "LLM semantic interpreter is not configured; customer messages will fail closed\n",
    );
  }
  if (config.realityCheckEnabled) {
    process.stdout.write(
      `Delivery reality checks enabled (live=${String(config.realityLiveEnabled)}, exa=${config.exaApiKey === null ? "missing" : "configured"}, timeoutMs=${config.realityTimeoutMs})\n`,
    );
  } else {
    process.stderr.write("Delivery reality checks are disabled by configuration\n");
  }
  if (voice !== null) {
    process.stdout.write(
      `Twilio voice follow-up enabled (followupDelayMs=${config.voiceFollowupDelayMs}, quietHours=${config.voiceQuietStartHour}:00-${config.voiceQuietEndHour}:00 IST)\n`,
    );
  }

  let closing = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return;
    closing = true;
    poller?.stop();
    scheduler.stop();
    process.stdout.write(`Scheduler stopping (${signal})\n`);
    try {
      await tms.close();
    } finally {
      await pool.end();
    }
  };
  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
}

main().catch((error: unknown) => {
  const name = error instanceof Error ? error.name : "UnknownError";
  const message = error instanceof Error ? error.message : "";
  process.stderr.write(`Fatal scheduler error: ${name}: ${message}\n`);
  process.exitCode = 1;
});
