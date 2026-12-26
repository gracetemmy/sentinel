#!/usr/bin/env node
/**
 * SENTINEL on Sui testnet, end to end: the integration plan's demonstration
 * (scaled down 10× for the faucet) plus bypass attempts.
 *
 *   SUI_BIN=/path/to/sui node scripts/sui-testnet-e2e.mjs [baseUrl]
 *
 * Needs: the dev server running with Sui configured (.env.local), and the
 * Sui CLI's active address on testnet with ~0.35 SUI. That address acts as
 * the owner wallet: it registers the agent, funds the vault, approves,
 * pauses, resumes, revokes and withdraws what is left.
 *
 * "Compromised backend" checks read the agent's managed key straight from
 * SENTINEL's database and call the contract directly, skipping SENTINEL's
 * policy engine, to show the Move contract still refuses. No secret is printed.
 *
 * Writes scripts/sui-testnet-e2e-report.json.
 */
import { execFileSync } from "node:child_process";
import { createDecipheriv, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createClient } from "@libsql/client";
import { fileURLToPath } from "node:url";
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { Transaction } from "@mysten/sui/transactions";

const BASE = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");
const SUI = process.env.SUI_BIN ?? "sui";
const PASSCODE = "246810";
const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);
const PKG = env.SUI_PACKAGE_ID;
const client = new SuiGrpcClient({ network: "testnet", baseUrl: "https://fullnode.testnet.sui.io:443" });

const results = [];
const txs = [];
const skipped = [];
function skip(name) {
  skipped.push(name);
  console.log(`  SKIP  ${name}  — needs TURSO_DATABASE_URL/TURSO_AUTH_TOKEN for the deployed database`);
}

function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "  PASS" : "  FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}
const note = (label, digest) => {
  txs.push({ label, digest, url: `https://suiscan.xyz/testnet/tx/${digest}` });
  return digest;
};

let cookie = "";
async function app(op, body = {}) {
  const res = await fetch(`${BASE}/api/app`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ op, ...body }) });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${op}: HTTP ${res.status} ${json?.error ?? ""}`);
  return json;
}
const sui = (args) => JSON.parse(execFileSync(SUI, ["client", ...args, "--json"], { encoding: "utf8", maxBuffer: 1 << 26 }));
function ownerTx(label, ptbArgs) {
  const out = sui(["ptb", ...ptbArgs, "--gas-budget", "50000000"]);
  const ok = out.effects?.status?.status === "success";
  if (!ok) throw new Error(`${label} failed: ${JSON.stringify(out.effects?.status ?? out).slice(0, 300)}`);
  return note(label, out.digest);
}
/** Like ownerTx, but expects the contract to abort; returns the abort text. */
function ownerTxAborts(ptbArgs) {
  try {
    // The CLI prints "Dry run completed, execution status: failure due to MoveAbort(..., <code>)" before the JSON.
    const raw = execFileSync(SUI, ["client", "ptb", ...ptbArgs, "--gas-budget", "50000000", "--dry-run", "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return /status: success/.test(raw.split("\n")[0]) ? null : raw.split("\n")[0];
  } catch (e) {
    return String(e.stderr || e.stdout || e.message);
  }
}
const abortCode = (text) => Number(/abort code:?\s*(\d+)/i.exec(text ?? "")?.[1] ?? /MoveAbort\(.*\},\s*(\d+)\)/.exec(text ?? "")?.[1] ?? NaN);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const state = async () => (await fetch(`${BASE}/api/app`, { headers: { cookie } }).then((r) => r.json())).state;

/** The agent's managed key, read the way a compromised SENTINEL backend could. */
async function stolenAgentKey(agentId) {
  // The same database the server uses: Turso when TURSO_DATABASE_URL is set, else the local file.
  const url = process.env.TURSO_DATABASE_URL ?? `file:${fileURLToPath(new URL("../.data/sentinel.db", import.meta.url)).replace(/\\/g, "/")}`;
  const db = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN });
  const row = (await db.execute({ sql: "SELECT workspace_id, iv, tag, ciphertext FROM agent_signers WHERE agent_id = ?", args: [agentId] })).rows[0];
  db.close();
  const d = createDecipheriv("aes-256-gcm", Buffer.from(env.SENTINEL_SIGNER_KEY, "base64"), Buffer.from(row.iv, "base64"));
  d.setAAD(Buffer.from(`${row.workspace_id}:${agentId}`));
  d.setAuthTag(Buffer.from(row.tag, "base64"));
  return Ed25519Keypair.fromSecretKey(Buffer.concat([d.update(Buffer.from(row.ciphertext, "base64")), d.final()]).toString("utf8"));
}
/** Calls `execute` directly with the agent's own key, skipping SENTINEL. Returns the abort code (-1 if it would succeed). */
async function bypass(chain, agentKey, supplier, amountMist) {
  const sponsor = Ed25519Keypair.fromSecretKey(env.SUI_OPERATOR_SECRET);
  const tx = new Transaction();
  tx.setSender(agentKey.toSuiAddress());
  tx.setGasOwner(sponsor.toSuiAddress());
  tx.moveCall({
    target: `${PKG}::agent_vault::execute`,
    arguments: [tx.object(chain.profileId), tx.object(chain.vaultId), tx.pure.string(`bypass-${randomUUID()}`), tx.pure.address(supplier), tx.pure.u64(amountMist), tx.object.clock()],
  });
  try {
    await tx.build({ client });
    return -1;
  } catch (e) {
    return abortCode(String(e.message));
  }
}

const FUND = Number(process.env.FUND_MIST ?? 250000000);

async function main() {
  console.log(`SENTINEL Sui testnet end-to-end against ${BASE}\nPackage ${PKG}\n`);
  const login = await fetch(`${BASE}/api/auth/demo`, { method: "POST", redirect: "manual" });
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  if (process.env.SESSION_OUT) writeFileSync(process.env.SESSION_OUT, cookie.split("=").slice(1).join("="));
  const owner = execFileSync(SUI, ["client", "active-address"], { encoding: "utf8" }).trim();
  let s = await state();
  const alpha = s.agents.find((a) => a.name === "Agent Alpha · Sui");
  const [A, B, C] = ["supplier_A", "supplier_B", "supplier_C"].map((id) => s.suppliers.find((x) => x.id === id).suiAddress);

  console.log("1–4. Create Alpha, register on Sui, fund vault, configure policy");
  check("Alpha exists in SENTINEL with the scaled policy", alpha?.policy.perActionLimit === 0.1 && alpha.policy.dailyLimit === 0.2 && alpha.policy.approvalThreshold === 0.05, alpha?.id);
  const { address: signer } = await app("provisionSigner", { agentId: alpha.id });
  check("SENTINEL provisions Alpha's own managed signing key", /^0x[0-9a-f]{64}$/.test(signer) && signer !== owner, signer);
  const expires = new Date(alpha.policy.expiresAt).getTime();
  const created = ownerTx("Register Alpha on Sui + create and fund its vault", [
    "--move-call", `${PKG}::agent_registry::new`, `"${alpha.id}"`, `@${signer}`, "@0x6", "--assign", "profile",
    "--split-coins", "gas", `[${FUND}]`, "--assign", "funding",
    "--move-call", `${PKG}::agent_vault::create`, "profile", "500000000", "100000000", "50000000", "200000000", String(expires), `vector[@${A},@${B}]`, "funding", "@0x6",
    "--move-call", `${PKG}::agent_registry::share`, "profile",
  ]);
  await sleep(2500);
  s = (await app("anchor", { agentId: alpha.id, digest: created })).state;
  const chain = s.agents.find((a) => a.id === alpha.id).chain;
  check("SENTINEL verified the registration and vault on-chain", !!chain?.profileId && chain.signer === signer && chain.owner === owner, `profile ${chain?.profileId?.slice(0, 12)}… vault ${chain?.vaultId?.slice(0, 12)}…`);

  console.log("\n5. Automatic payment");
  const pay = async (amount, supplierId = "supplier_A") => {
    const out = await app("submit", { agentId: alpha.id, type: "payment.initiate", supplierId, amount, description: `${amount} SUI test payment`, idempotencyKey: randomUUID() });
    return out.state.actions.find((r) => r.request.id === out.actionId);
  };
  const auto = await pay(0.03);
  if (auto.execution?.chain) note("0.03 SUI automatic payment (agent signer, sponsored gas)", auto.execution.chain.digest);
  check("0.03 SUI to Supplier A → ALLOW, paid on-chain by Alpha's own key", auto.status === "executed" && auto.execution?.chain?.signer === "agent", auto.execution?.chain?.digest ?? auto.execution?.error);

  console.log("\n6. Human approval");
  const held = await pay(0.08);
  check("0.08 SUI → REQUIRE_APPROVAL, nothing paid", held.status === "pending_approval", held.evaluation.reasonCodes.join(","));
  const decided = await app("decide", { actionId: held.request.id, decision: "approved", passcode: PASSCODE, note: "Demo approval", payloadHash: held.request.payloadHash });
  const sig = decided.signature;
  check("Passcode approval hands over a request bound to the payload hash", sig?.payloadHash === held.request.payloadHash && !!sig.profileId);
  const hashBytes = `vector[${Buffer.from(sig.payloadHash, "hex").join(",")}]`;
  const approveArgs = (amountMist, ref = held.request.id) => [
    "--move-call", `${PKG}::agent_vault::approve`, `@${chain.profileId}`, `@${chain.vaultId}`, `"${ref}"`, `@${A}`, String(amountMist), hashBytes, String(sig.expiresAtMs), "@0x6",
  ];
  const approvalTx = ownerTx("Owner's on-chain approval for 0.08 SUI", approveArgs(80000000));
  await sleep(2500);
  const confirmed = await app("confirmOnChainApproval", { actionId: held.request.id, digest: approvalTx });
  const paid = confirmed.state.actions.find((r) => r.request.id === held.request.id);
  if (paid.execution?.chain) note("0.08 SUI approved payment (agent signer consumes approval)", paid.execution.chain.digest);
  check("Approved on-chain, then paid by Alpha's key under that approval", confirmed.status === "executed" && paid.execution?.chain?.approvalDigest === approvalTx, paid.execution?.chain?.digest ?? confirmed.error);

  console.log("\n7. Hard-limit test");
  const big = await pay(0.2);
  check("0.2 SUI in SENTINEL → BLOCK (over the 0.1 SUI hard limit)", big.status === "denied" && big.evaluation.reasonCodes.includes("TRANSACTION_LIMIT_EXCEEDED"), big.evaluation.reasonCodes.join(","));
  const overApproval = ownerTxAborts(approveArgs(200000000, "over-limit"));
  check("Even the owner's approval for 0.2 SUI is refused by the contract", abortCode(overApproval) === 5, `abort ${abortCode(overApproval)} (EOverActionLimit)`);
  // The agent's key lives in the server's database: locally the file, deployed the Turso database.
  const key = process.env.TURSO_DATABASE_URL || /localhost|127\.0\.0\.1/.test(BASE) ? await stolenAgentKey(alpha.id) : null;
  const bigBypass = key ? await bypass(chain, key, A, 200000000n) : null;
  if (!key) skip("Compromised backend, agent's own key, 0.2 SUI direct call → contract refuses");
  else check("Compromised backend, agent's own key, 0.2 SUI direct call → contract refuses", bigBypass === 7, `abort ${bigBypass} (ENeedsApproval; and no approval above the hard limit can exist)`);
  if (!key) skip("Compromised backend, 0.06 SUI without approval → contract refuses");
  else check("Compromised backend, 0.06 SUI without approval → contract refuses", (await bypass(chain, key, A, 60000000n)) === 7, "abort 7 (ENeedsApproval)");
  if (!key) skip("Compromised backend, pay unapproved Supplier C → contract refuses");
  else check("Compromised backend, pay unapproved Supplier C → contract refuses", (await bypass(chain, key, C, 10000000n)) === 4, "abort 4 (ESupplierNotApproved)");
  const strangerTry = ownerTxAborts(["--move-call", `${PKG}::agent_vault::execute`, `@${chain.profileId}`, `@${chain.vaultId}`, `"stranger"`, `@${A}`, "10000000", "@0x6"]);
  check("Any other key (here the owner's) cannot spend as the agent", abortCode(strangerTry) === 1, `abort ${abortCode(strangerTry)} (ENotAgentSigner)`);

  console.log("\n8. Pause test");
  await app("setStatus", { agentId: alpha.id, status: "suspended" });
  const pauseTx = ownerTx("Owner pauses Alpha on Sui", ["--move-call", `${PKG}::agent_registry::pause`, `@${chain.profileId}`]);
  await sleep(2500);
  await app("confirmChainStatus", { agentId: alpha.id, status: "paused", digest: pauseTx });
  const whilePaused = await pay(0.01);
  check("Paused: SENTINEL blocks the request", whilePaused.status === "denied" && whilePaused.evaluation.reasonCodes.includes("AGENT_NOT_ACTIVE"));
  if (!key) skip("Paused: a direct contract call with the agent's key is refused on-chain");
  else check("Paused: a direct contract call with the agent's key is refused on-chain", (await bypass(chain, key, A, 10000000n)) === 2, "abort 2 (EPaused)");
  await app("setStatus", { agentId: alpha.id, status: "active" });
  const resumeTx = ownerTx("Owner resumes Alpha on Sui", ["--move-call", `${PKG}::agent_registry::resume`, `@${chain.profileId}`]);
  await sleep(2500);
  await app("confirmChainStatus", { agentId: alpha.id, status: "active", digest: resumeTx });
  const afterResume = await pay(0.02);
  if (afterResume.execution?.chain) note("0.02 SUI after resume", afterResume.execution.chain.digest);
  check("Resumed: payments work again", afterResume.status === "executed", afterResume.execution?.chain?.digest);

  console.log("\n9. History, then revoke and recover funds");
  s = await state();
  const events = s.audit.filter((e) => e.agentId === alpha.id);
  check("Audit shows decisions with real testnet digests", events.filter((e) => e.kind === "transaction.confirmed").length === 3, `${events.length} events`);
  await app("setStatus", { agentId: alpha.id, status: "revoked" });
  const revokeTx = ownerTx("Owner revokes Alpha on Sui (permanent)", ["--move-call", `${PKG}::agent_registry::revoke`, `@${chain.profileId}`]);
  await sleep(2500);
  await app("confirmChainStatus", { agentId: alpha.id, status: "revoked", digest: revokeTx });
  if (!key) skip("Revoked: a direct call with the agent's key is refused on-chain");
  else check("Revoked: a direct call with the agent's key is refused on-chain", (await bypass(chain, key, A, 10000000n)) === 13, "abort 13 (ERevoked)");
  const resumeAfterRevoke = ownerTxAborts(["--move-call", `${PKG}::agent_registry::resume`, `@${chain.profileId}`]);
  check("Revocation cannot be undone, even by the owner", abortCode(resumeAfterRevoke) === 102, `abort ${abortCode(resumeAfterRevoke)} (ERevoked)`);
  const agentWithdraw = !key ? null : await (async () => {
    const tx = new Transaction();
    tx.setSender(key.toSuiAddress());
    tx.setGasOwner(Ed25519Keypair.fromSecretKey(env.SUI_OPERATOR_SECRET).toSuiAddress());
    const [coin] = tx.moveCall({ target: `${PKG}::agent_vault::withdraw`, arguments: [tx.object(chain.vaultId), tx.pure.u64(1000)] });
    tx.transferObjects([coin], tx.pure.address(key.toSuiAddress()));
    try {
      await tx.build({ client });
      return -1;
    } catch (e) {
      return abortCode(String(e.message));
    }
  })();
  if (!key) skip("The agent's key cannot withdraw from the vault");
  else check("The agent's key cannot withdraw from the vault", agentWithdraw === 0, `abort ${agentWithdraw} (ENotOwner)`);
  const left = FUND - 30000000 - 80000000 - 20000000;
  ownerTx("Owner withdraws what is left after revocation", [
    "--move-call", `${PKG}::agent_vault::withdraw`, `@${chain.vaultId}`, String(left), "--assign", "back", "--transfer-objects", "[back]", `@${owner}`,
  ]);
  check(`Owner recovered the remaining ${left / 1e9} SUI`, true, `${left / 1e9} SUI`);

  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} checks passed${skipped.length ? `, ${skipped.length} skipped` : ""}.\n\nTransactions:`);
  for (const t of txs) console.log(`  ${t.label}: ${t.url}`);
  writeFileSync(
    fileURLToPath(new URL("./sui-testnet-e2e-report.json", import.meta.url)),
    JSON.stringify({ ranAt: new Date().toISOString(), package: PKG, agent: alpha.id, profile: chain.profileId, vault: chain.vaultId, signer, owner, passed, total: results.length, skipped, results, transactions: txs }, null, 2),
  );
  process.exit(passed === results.length ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
