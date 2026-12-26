import "server-only";
import { createClient, type Client, type InArgs } from "@libsql/client";
import { mkdirSync } from "node:fs";
import path from "node:path";

/**
 * SQLite-compatible storage through libSQL.
 *
 * - Hosted (Vercel): set TURSO_DATABASE_URL (and TURSO_AUTH_TOKEN). Serverless
 *   functions keep no files between requests, so a hosted database is required.
 * - Local: an embedded SQLite file at SENTINEL_DB_PATH, default .data/sentinel.db.
 *
 * The same SQL runs in both. The schema is small and relational, so it also
 * maps directly onto PostgreSQL later.
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  picture TEXT,
  provider TEXT NOT NULL,          -- 'google' | 'demo'
  passcode_hash TEXT,              -- scrypt hash of the approval passcode
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  state_json TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS api_keys (
  key_hash TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS api_keys_agent ON api_keys(workspace_id, agent_id);
CREATE TABLE IF NOT EXISTS agent_signers (
  workspace_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  address TEXT NOT NULL,
  iv TEXT NOT NULL,
  tag TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, agent_id)
);
`;

/** The few query shapes the app uses; the same for a client or a transaction. */
export interface Q {
  get<T>(sql: string, args?: InArgs): Promise<T | undefined>;
  all<T>(sql: string, args?: InArgs): Promise<T[]>;
  run(sql: string, args?: InArgs): Promise<void>;
}

type Exec = { execute(stmt: { sql: string; args: InArgs }): Promise<{ rows: unknown[] }> };

const wrap = (e: Exec): Q => ({
  async get<T>(sql: string, args: InArgs = []) {
    return (await e.execute({ sql, args })).rows[0] as T | undefined;
  },
  async all<T>(sql: string, args: InArgs = []) {
    return (await e.execute({ sql, args })).rows as T[];
  },
  async run(sql: string, args: InArgs = []) {
    await e.execute({ sql, args });
  },
});

const g = globalThis as unknown as { __sentinelDb?: Promise<Client> };

async function open(): Promise<Client> {
  const remote = process.env.TURSO_DATABASE_URL;
  let client: Client;
  if (remote) {
    client = createClient({ url: remote, authToken: process.env.TURSO_AUTH_TOKEN });
  } else {
    if (process.env.VERCEL) throw new Error("Storage is not configured: set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN.");
    const file = process.env.SENTINEL_DB_PATH ?? path.join(process.cwd(), ".data", "sentinel.db");
    mkdirSync(path.dirname(file), { recursive: true });
    client = createClient({ url: `file:${file.replace(/\\/g, "/")}` });
    await client.execute("PRAGMA journal_mode = WAL");
    await client.execute("PRAGMA busy_timeout = 5000");
  }
  await client.executeMultiple(SCHEMA);
  return client;
}

async function client(): Promise<Client> {
  if (!g.__sentinelDb) {
    g.__sentinelDb = open();
    g.__sentinelDb.catch(() => (g.__sentinelDb = undefined));
  }
  return g.__sentinelDb;
}

export async function db(): Promise<Q> {
  return wrap(await client());
}

/** Runs fn inside a write transaction; rolls back if it throws. */
export async function tx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  const t = await (await client()).transaction("write");
  try {
    const out = await fn(wrap(t));
    await t.commit();
    return out;
  } catch (e) {
    await t.rollback().catch(() => {});
    throw e;
  } finally {
    t.close();
  }
}
