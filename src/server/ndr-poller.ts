import type { TmsClient } from "./tms.js";
import type { ConversationService } from "./conversation.js";
import type { Store } from "./store.js";

export interface NdrPollRunResult {
  readonly polled: number;
  readonly created: number;
  readonly skipped: number;
  readonly failed: number;
  readonly feedErrors: number;
}

export interface NdrPollerOptions {
  readonly tms: TmsClient;
  readonly store: Store;
  readonly conversations: ConversationService;
  readonly apiKeys: readonly string[];
  readonly intervalMs: number;
  readonly maxPagesPerPoll: number;
  readonly maxConversations?: number;
  readonly status?: "open" | "closed";
  readonly onRun?: (result: NdrPollRunResult) => void;
  readonly onError?: (error: Error, context: "feed" | "event") => void;
}

const EMPTY_RESULT: NdrPollRunResult = {
  polled: 0,
  created: 0,
  skipped: 0,
  failed: 0,
  feedErrors: 0,
};

/**
 * Polls the paginated TMS NDR feed and creates one rescue conversation per
 * unseen AWB. The TMS webhook is documented as lossy, so polling is the
 * reliable ingestion path. Each run is single-flight: a slow rate-limited
 * sweep is never overlapped by the next interval tick.
 */
export class NdrPoller {
  readonly #tms: TmsClient;
  readonly #store: Store;
  readonly #conversations: ConversationService;
  readonly #apiKeys: readonly string[];
  readonly #intervalMs: number;
  readonly #maxPagesPerPoll: number;
  readonly #maxConversations: number | null;
  readonly #status: "open" | "closed";
  readonly #onRun: ((result: NdrPollRunResult) => void) | null;
  readonly #onError: ((error: Error, context: "feed" | "event") => void) | null;
  #timer: NodeJS.Timeout | null = null;
  #running = false;

  constructor(options: NdrPollerOptions) {
    this.#tms = options.tms;
    this.#store = options.store;
    this.#conversations = options.conversations;
    const uniqueKeys = new Set<string>();
    for (const raw of options.apiKeys) {
      const key = raw.trim();
      if (key !== "") uniqueKeys.add(key);
    }
    this.#apiKeys = [...uniqueKeys];
    this.#intervalMs = Math.max(1000, options.intervalMs);
    this.#maxPagesPerPoll = Math.max(1, options.maxPagesPerPoll);
    this.#maxConversations =
      options.maxConversations === undefined || options.maxConversations <= 0
        ? null
        : Math.floor(options.maxConversations);
    this.#status = options.status ?? "open";
    this.#onRun = options.onRun ?? null;
    this.#onError = options.onError ?? null;
  }

  get apiKeyCount(): number {
    return this.#apiKeys.length;
  }

  start(options: { readonly immediate?: boolean; readonly unref?: boolean } = {}): void {
    if (this.#timer !== null || this.#apiKeys.length === 0) return;
    if (options.immediate === true) this.#trigger();
    this.#timer = setInterval(() => this.#trigger(), this.#intervalMs);
    if (options.unref !== false && typeof this.#timer.unref === "function") this.#timer.unref();
  }

  stop(): void {
    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }

  #trigger(): void {
    void this.runOnce().catch((error: unknown) => {
      const normalized = error instanceof Error ? error : new Error("Unknown NDR polling error");
      this.#reportError(normalized, "feed");
    });
  }

  async runOnce(): Promise<NdrPollRunResult> {
    if (this.#running || this.#apiKeys.length === 0) return EMPTY_RESULT;
    this.#running = true;
    let polled = 0;
    let created = 0;
    let skipped = 0;
    let failed = 0;
    let feedErrors = 0;
    try {
      const known = new Set<string>(await this.#store.listConversationAwbs());
      if (this.#maxConversations !== null && known.size >= this.#maxConversations) {
        skipped = known.size;
      } else {
      for (const apiKey of this.#apiKeys) {
        try {
          for await (const page of this.#tms.iterNdrPages(apiKey, {
            status: this.#status,
            perPage: 50,
            maxPages: this.#maxPagesPerPoll,
          })) {
            for (const ndr of page.records) {
              polled += 1;
              const awbKey = ndr.awb.trim().toUpperCase();
              if (awbKey === "" || known.has(awbKey)) {
                skipped += 1;
                continue;
              }
              try {
                const result = await this.#conversations.createFromNdr({ apiKey, ndr, source: "poll" });
                known.add(awbKey);
                if (result.created) created += 1;
                else skipped += 1;
              } catch (error) {
                failed += 1;
                this.#reportError(
                  error instanceof Error ? error : new Error("Unknown NDR ingestion error"),
                  "event",
                );
              }
            }
          }
        } catch (error) {
          feedErrors += 1;
          this.#reportError(error instanceof Error ? error : new Error("Unknown NDR feed error"), "feed");
        }
      }
      }
    } finally {
      this.#running = false;
    }
    const result: NdrPollRunResult = { polled, created, skipped, failed, feedErrors };
    this.#onRun?.(result);
    return result;
  }

  #reportError(error: Error, context: "feed" | "event"): void {
    if (this.#onError !== null) {
      this.#onError(error, context);
      return;
    }
    process.stderr.write(`NDR poll ${context} error: ${error.name}\n`);
  }
}
