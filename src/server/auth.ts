import "server-only";
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { db, tx, type Q } from "./db";
import { createDemoState, createSeedState, migrateState, type KeyIssuer, type SentinelState } from "@/lib/engine";

export const SESSION_COOKIE = "sentinel_session";
const SESSION_DAYS = 7;
const DEMO_PASSCODE = "246810";

export interface User {
  id: string;
  email: string;
  name: string;
  picture: string | null;
  provider: "google" | "demo";
  hasPasscode: boolean;
}

interface UserRow {
  id: string;
  email: string;
  name: string;
  picture: string | null;
  provider: "google" | "demo";
  passcode_hash: string | null;
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const token = (bytes = 32) => randomBytes(bytes).toString("base64url");

function toUser(r: UserRow): User {
  return { id: r.id, email: r.email, name: r.name, picture: r.picture, provider: r.provider, hasPasscode: !!r.passcode_hash };
}

/* ---------------- Sessions ---------------- */

export async function createSession(res: NextResponse, userId: string) {
  const t = token();
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5);
  await (await db()).run("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)", [sha256(t), userId, expires.toISOString()]);
  res.cookies.set(SESSION_COOKIE, t, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production" && !process.env.SENTINEL_INSECURE_COOKIES,
    path: "/",
    expires,
  });
}

export async function destroySession(req: NextRequest, res: NextResponse) {
  const t = req.cookies.get(SESSION_COOKIE)?.value;
  if (t) await (await db()).run("DELETE FROM sessions WHERE token_hash = ?", [sha256(t)]);
  res.cookies.delete(SESSION_COOKIE);
}

export async function getSessionUser(req: NextRequest): Promise<(User & { workspaceId: string }) | null> {
  const t = req.cookies.get(SESSION_COOKIE)?.value;
  if (!t) return null;
  const row = await (await db()).get<UserRow & { workspace_id: string }>(
    `SELECT u.*, w.id AS workspace_id FROM sessions s
     JOIN users u ON u.id = s.user_id
     JOIN workspaces w ON w.owner_id = u.id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
    [sha256(t), new Date().toISOString()],
  );
  return row ? { ...toUser(row), workspaceId: row.workspace_id } : null;
}

/* ---------------- Users & workspaces ---------------- */

function issueKeyFor(): KeyIssuer {
  return () => {
    const key = `sk_sentinel_${token(24)}`;
    return { key, keyPrefix: key.slice(0, 18), keyCreatedAt: new Date().toISOString() };
  };
}

async function storeKeys(q: Q, workspaceId: string, keys: { agentId: string; key: string }[]) {
  for (const k of keys)
    await q.run("INSERT INTO api_keys (key_hash, workspace_id, agent_id, created_at) VALUES (?, ?, ?, ?)", [sha256(k.key), workspaceId, k.agentId, new Date().toISOString()]);
}

async function createWorkspace(q: Q, ownerId: string, demo: boolean): Promise<string> {
  const id = `ws_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const ctx = { now: new Date(), newId: () => randomUUID(), hash: sha256 };
  const seed = demo ? createDemoState(ctx, issueKeyFor()) : createSeedState(ctx, issueKeyFor());
  await q.run("INSERT INTO workspaces (id, owner_id, state_json, rev, updated_at) VALUES (?, ?, ?, 0, ?)", [
    id,
    ownerId,
    JSON.stringify(seed.state),
    new Date().toISOString(),
  ]);
  await storeKeys(q, id, seed.keys);
  return id;
}

/** Resets a workspace to its starting data. Returns nothing: keys are re-issued. */
export async function resetWorkspace(user: User & { workspaceId: string }) {
  await tx(async (d) => {
    await d.run("DELETE FROM api_keys WHERE workspace_id = ?", [user.workspaceId]);
    const ctx = { now: new Date(), newId: () => randomUUID(), hash: sha256 };
    const seed = user.provider === "demo" ? createDemoState(ctx, issueKeyFor()) : createSeedState(ctx, issueKeyFor());
    await d.run("UPDATE workspaces SET state_json = ?, rev = rev + 1, updated_at = ? WHERE id = ?", [
      JSON.stringify(seed.state),
      new Date().toISOString(),
      user.workspaceId,
    ]);
    await storeKeys(d, user.workspaceId, seed.keys);
  });
}

export async function upsertGoogleUser(profile: { email: string; name: string; picture?: string }): Promise<string> {
  return tx(async (d) => {
    const existing = await d.get<{ id: string }>("SELECT id FROM users WHERE email = ?", [profile.email]);
    if (existing) {
      await d.run("UPDATE users SET name = ?, picture = ? WHERE id = ?", [profile.name, profile.picture ?? null, existing.id]);
      return existing.id;
    }
    const id = `usr_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    await d.run("INSERT INTO users (id, email, name, picture, provider, created_at) VALUES (?, ?, ?, ?, 'google', ?)", [
      id,
      profile.email,
      profile.name,
      profile.picture ?? null,
      new Date().toISOString(),
    ]);
    await createWorkspace(d, id, false);
    return id;
  });
}

/**
 * Every demo visitor gets a private, freshly seeded workspace, so judges
 * never see each other's changes. Demo users older than a day are removed.
 */
export async function createDemoUser(): Promise<string> {
  return tx(async (d) => {
    // Explicit deletes rather than ON DELETE CASCADE: foreign-key enforcement is per connection in SQLite.
    const stale = "SELECT id FROM users WHERE provider = 'demo' AND created_at < ?";
    const cutoff = new Date(Date.now() - 864e5).toISOString();
    await d.run(`DELETE FROM api_keys WHERE workspace_id IN (SELECT id FROM workspaces WHERE owner_id IN (${stale}))`, [cutoff]);
    await d.run(`DELETE FROM workspaces WHERE owner_id IN (${stale})`, [cutoff]);
    await d.run(`DELETE FROM sessions WHERE user_id IN (${stale})`, [cutoff]);
    await d.run("DELETE FROM users WHERE provider = 'demo' AND created_at < ?", [cutoff]);
    await d.run("DELETE FROM sessions WHERE expires_at < ?", [new Date().toISOString()]);
    const id = `usr_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    await d.run("INSERT INTO users (id, email, name, picture, provider, passcode_hash, created_at) VALUES (?, ?, ?, NULL, 'demo', ?, ?)", [
      id,
      `${id}@demo.sentinel.local`,
      "Demo Reviewer",
      hashPasscode(DEMO_PASSCODE),
      new Date().toISOString(),
    ]);
    await createWorkspace(d, id, true);
    return id;
  });
}

export const DEMO_APPROVAL_PASSCODE = DEMO_PASSCODE;

/* ---------------- Approval passcode ---------------- */

function hashPasscode(p: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(p, salt, 32);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

function verifyHash(p: string, stored: string): boolean {
  const [, saltHex, hashHex] = stored.split("$");
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(p, Buffer.from(saltHex, "hex"), expected.length);
  return timingSafeEqual(actual, expected);
}

export function validatePasscodeFormat(p: string): string | null {
  if (typeof p !== "string" || p.length < 6) return "Use at least 6 characters.";
  if (p.length > 64) return "Use at most 64 characters.";
  return null;
}

export async function setPasscode(userId: string, current: string | undefined, next: string): Promise<string | null> {
  const err = validatePasscodeFormat(next);
  if (err) return err;
  const q = await db();
  const row = (await q.get<{ passcode_hash: string | null }>("SELECT passcode_hash FROM users WHERE id = ?", [userId]))!;
  if (row.passcode_hash && !(current && verifyHash(current, row.passcode_hash))) return "Your current passcode is incorrect.";
  await q.run("UPDATE users SET passcode_hash = ? WHERE id = ?", [hashPasscode(next), userId]);
  return null;
}

const failures = new Map<string, { count: number; until: number }>();
const MAX_FAILURES = 5;
const LOCK_MS = 10 * 60 * 1000;

/** Verifies the approval passcode with a lockout after repeated failures. */
export async function checkPasscode(userId: string, passcode: string): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const f = failures.get(userId);
  if (f && f.count >= MAX_FAILURES && f.until > Date.now()) {
    const mins = Math.ceil((f.until - Date.now()) / 60000);
    return { ok: false, status: 429, error: `Too many incorrect passcodes. Try again in ${mins} minute${mins === 1 ? "" : "s"}.` };
  }
  const row = await (await db()).get<{ passcode_hash: string | null }>("SELECT passcode_hash FROM users WHERE id = ?", [userId]);
  if (!row?.passcode_hash) return { ok: false, status: 412, error: "Set an approval passcode first." };
  if (typeof passcode === "string" && passcode.length > 0 && passcode.length <= 64 && verifyHash(passcode, row.passcode_hash)) {
    failures.delete(userId);
    return { ok: true };
  }
  const count = (f && f.until > Date.now() ? f.count : 0) + 1;
  failures.set(userId, { count, until: Date.now() + LOCK_MS });
  const left = MAX_FAILURES - count;
  return {
    ok: false,
    status: 403,
    error: left > 0 ? `Incorrect passcode. ${left} attempt${left === 1 ? "" : "s"} left.` : "Incorrect passcode. Approvals are locked for 10 minutes.",
  };
}

/* ---------------- Workspace state ---------------- */

export async function readState(workspaceId: string): Promise<{ state: SentinelState; rev: number }> {
  const row = await (await db()).get<{ state_json: string; rev: number }>("SELECT state_json, rev FROM workspaces WHERE id = ?", [workspaceId]);
  if (!row) throw new Error("Workspace not found");
  return { state: migrateState(JSON.parse(row.state_json), sha256), rev: Number(row.rev) };
}

/** Applies a firewall transition atomically and persists the result. */
export async function mutate<T>(
  workspaceId: string,
  fn: (s: SentinelState) => { state: SentinelState; result: T },
): Promise<{ state: SentinelState; result: T }> {
  return tx(async (d) => {
    const row = await d.get<{ state_json: string }>("SELECT state_json FROM workspaces WHERE id = ?", [workspaceId]);
    if (!row) throw new Error("Workspace not found");
    const out = fn(migrateState(JSON.parse(row.state_json), sha256));
    await d.run("UPDATE workspaces SET state_json = ?, rev = rev + 1, updated_at = ? WHERE id = ?", [
      JSON.stringify(out.state),
      new Date().toISOString(),
      workspaceId,
    ]);
    return out;
  });
}

/* ---------------- API keys ---------------- */

export async function issueApiKey(workspaceId: string, agentId: string, replaceExisting: boolean) {
  const k = issueKeyFor()();
  await tx(async (d) => {
    if (replaceExisting) await d.run("DELETE FROM api_keys WHERE workspace_id = ? AND agent_id = ?", [workspaceId, agentId]);
    await storeKeys(d, workspaceId, [{ agentId, key: k.key }]);
  });
  return k;
}

/** Creates a key whose agent id is not yet known (agent creation happens in the same transaction). */
export const newApiKey = () => issueKeyFor()();
export const storeApiKey = async (workspaceId: string, agentId: string, key: string) => storeKeys(await db(), workspaceId, [{ agentId, key }]);

export async function resolveApiKey(req: NextRequest): Promise<{ workspaceId: string; agentId: string } | null> {
  const h = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(sk_sentinel_[A-Za-z0-9_-]{20,})$/.exec(h.trim());
  if (!m) return null;
  const row = await (await db()).get<{ workspace_id: string; agent_id: string }>("SELECT workspace_id, agent_id FROM api_keys WHERE key_hash = ?", [sha256(m[1])]);
  return row ? { workspaceId: row.workspace_id, agentId: row.agent_id } : null;
}

export const randomToken = token;
