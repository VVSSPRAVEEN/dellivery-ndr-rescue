import { readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import type { Pool, QueryResultRow } from "pg";

export type Db = Pool;

export function createPool(databaseUrl: string): Db {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 10,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30_000,
    application_name: "dellivery-ndr-rescue",
  });
  pool.on("error", (error) => {
    process.stderr.write(`Postgres pool error: ${error.name}\n`);
  });
  return pool;
}

export async function waitForDatabase(pool: Db, attempts = 30): Promise<void> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await pool.query("SELECT 1");
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Database unavailable");
}

const DEFAULT_BRANDS: ReadonlyArray<{
  readonly brand: string;
  readonly displayName: string;
  readonly tone: "friendly" | "formal" | "playful";
}> = [
  { brand: "Bewakoof", displayName: "Bewakoof", tone: "playful" },
  { brand: "boAt", displayName: "boAt", tone: "playful" },
  { brand: "Plum", displayName: "Plum", tone: "friendly" },
  { brand: "Mamaearth", displayName: "Mamaearth", tone: "friendly" },
  { brand: "Snitch", displayName: "Snitch", tone: "formal" },
  { brand: "Wakefit", displayName: "Wakefit", tone: "friendly" },
  { brand: "Sugar Cosmetics", displayName: "Sugar Cosmetics", tone: "friendly" },
  { brand: "Lenskart Lite", displayName: "Lenskart Lite", tone: "formal" },
  { brand: "Bombay Shaving Co", displayName: "Bombay Shaving Co", tone: "formal" },
];

const DEFAULT_ALLOWED_ACTIONS = JSON.stringify(["reattempt", "address_update", "prepaid", "rto"]);
const DEFAULT_LANGUAGES = JSON.stringify(["en", "hi", "hinglish", "ta"]);

export async function migrate(pool: Db, rootDir: string): Promise<void> {
  const schemaPath = path.join(rootDir, "db", "schema.sql");
  const schema = await readFile(schemaPath, "utf8");
  await pool.query(schema);
  await pool.query(
    `UPDATE write_intents
     SET next_retry_at = NOW()
     WHERE state = 'failed'
       AND error_code = 'PRECHECK_UNAVAILABLE'
       AND next_retry_at IS NULL`,
  );
  for (const entry of DEFAULT_BRANDS) {
    await pool.query(
      `INSERT INTO brand_configs (brand, display_name, tone, allowed_actions, languages)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb)
       ON CONFLICT (brand) DO NOTHING`,
      [
        entry.brand,
        entry.displayName,
        entry.tone,
        DEFAULT_ALLOWED_ACTIONS,
        DEFAULT_LANGUAGES,
      ],
    );
  }
}

export async function withTransaction<T>(
  pool: Db,
  work: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function isQueryResultRow(value: unknown): value is QueryResultRow {
  return typeof value === "object" && value !== null;
}
