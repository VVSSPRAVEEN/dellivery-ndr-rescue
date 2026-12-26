import type { Pool, PoolClient } from "pg";
import { hashKey } from "./crypto.js";

const WINDOW_SECONDS = 61;
const WINDOW_MS = WINDOW_SECONDS * 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface RateRow {
  readonly request_count: number;
  readonly oldest_at: Date | null;
}

/**
 * A DB-backed sliding-window limiter shared by every app process using the
 * same database. It deliberately stays below the TMS hard limit and never
 * holds a transaction open while sleeping.
 */
export class TmsRateLimiter {
  readonly #pool: Pool;
  readonly #limitPerMinute: number;
  readonly #hash: (value: string) => string;

  constructor(pool: Pool, limitPerMinute: number, hash: (value: string) => string = hashKey) {
    this.#pool = pool;
    this.#limitPerMinute = limitPerMinute;
    this.#hash = hash;
  }

  async acquire(apiKey: string, signal?: AbortSignal): Promise<void> {
    const keyHash = this.#hash(apiKey);
    for (let guard = 0; guard < 10_000; guard += 1) {
      const waitMs = await this.#reserveOrGetWait(keyHash);
      if (waitMs <= 0) return;
      await sleepAbortable(waitMs, signal);
    }
    throw new Error("Rate limiter did not release a slot");
  }

  async #reserveOrGetWait(keyHash: string): Promise<number> {
    const client = await this.#pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [keyHash]);
      await client.query(
        "DELETE FROM tms_rate_events WHERE key_hash = $1 AND at < NOW() - ($2 * INTERVAL '1 second')",
        [keyHash, WINDOW_SECONDS],
      );
      const stats = await client.query<RateRow>(
        `SELECT
           COUNT(*)::int AS request_count,
           MIN(at) AS oldest_at
         FROM tms_rate_events
         WHERE key_hash = $1 AND at >= NOW() - ($2 * INTERVAL '1 second')`,
        [keyHash, WINDOW_SECONDS],
      );
      const row = stats.rows[0];
      const count = row?.request_count ?? 0;
      if (count < this.#limitPerMinute) {
        await client.query("INSERT INTO tms_rate_events (key_hash, at) VALUES ($1, NOW())", [
          keyHash,
        ]);
        await client.query("COMMIT");
        return 0;
      }
      const oldest = row?.oldest_at;
      const waitMs =
        oldest === null || oldest === undefined
          ? 1000
          : Math.max(100, oldest.getTime() + WINDOW_MS + 150 - Date.now());
      await client.query("COMMIT");
      return Math.min(waitMs, WINDOW_MS);
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }
  }
}

async function rollbackQuietly(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    // The connection is about to be released; the original error is more useful.
  }
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted === true) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(cleanup, ms);
    function cleanup(): void {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cleanup);
      resolve();
    }
    signal?.addEventListener("abort", cleanup, { once: true });
  });
}
