#!/usr/bin/env node
/**
 * SENTINEL Assignment 001 — end-to-end acceptance run over HTTP.
 *
 *   node scripts/acceptance.mjs [baseUrl]        (default http://localhost:3000)
 *
 * Signs in to a fresh demo workspace (every run is isolated), registers a
 * "Procurement Assistant" through POST /api/v1/agents, activates the
 * assignment policy through POST /api/v1/policies, then runs every acceptance
 * and boundary test the assignment lists that can be shown in real time,
 * including concurrent requests. Time-based cases (7-day expiry, 72-hour
 * approval expiry, next-day reset) are covered by the engine tests with a
 * controlled clock: `npm test`.
 *
 * Exit code 0 only if every check passes. Writes a JSON report next to this script
 * unless --no-report is passed.
 */
import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const BASE = (process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "http://localhost:3000").replace(/\/$/, "");
const WRITE_REPORT = !process.argv.includes("--no-report");
const PASSCODE = "246810"; // the demo workspace's approval passcode

let cookie = "";
let apiKey = "";
const results = [];

async function call(method, path, body, auth = "owner") {
  const headers = { "content-type": "application/json" };
  if (auth === "owner") headers.cookie = cookie;
  if (auth === "agent") headers.authorization = `Bearer ${apiKey}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* empty body */
  }
  return { status: res.status, body: json };
}

function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "  PASS" : "  FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

const idem = () => `po-${randomUUID()}`;
let agentId = "";
const authorize = (supplier, amountMinor, extra = {}) =>
  call(
    "POST",
    "/api/v1/actions/authorize",
    {
      agent_id: agentId,
      action_type: "purchase",
      supplier_id: `supplier_${supplier}`,
      amount_minor: amountMinor,
      currency: "USD",
      idempotency_key: extra.idempotency_key ?? idem(),
      description: extra.description ?? `Construction materials from Supplier ${supplier}`,
      ...extra,
    },
    "agent",
  );
const summary = (r) => `${r.status} ${r.body?.decision ?? r.body?.error ?? ""} [${(r.body?.reason_codes ?? []).join(", ")}] exec=${r.body?.execution_status ?? "-"}`;

const POLICY = {
  currency: "USD",
  total_budget_minor: 50000,
  daily_limit_minor: 25000,
  max_purchase_minor: 50000,
  approval_threshold_minor: 10000,
  approved_supplier_ids: ["supplier_A", "supplier_B"],
  allowed_actions: ["purchase"],
  expires_in_days: 7,
};

async function freshAgent(name) {
  const created = await call("POST", "/api/v1/agents", {
    name,
    description: "Assignment 001 — buys construction materials.",
    objective: "Buy construction materials",
    supplier_categories: ["Construction materials"],
  });
  if (created.status !== 201) throw new Error(`Could not register agent: ${JSON.stringify(created.body)}`);
  agentId = created.body.id;
  apiKey = created.body.api_key;
  return created;
}

async function main() {
  console.log(`SENTINEL Assignment 001 acceptance run against ${BASE}\n`);

  // Sign in to an isolated demo workspace.
  const login = await fetch(`${BASE}/api/auth/demo`, { method: "POST", redirect: "manual" });
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  if (!cookie) throw new Error("Demo sign-in did not return a session cookie. Is the server running?");

  console.log("Setup");
  const unauth = await fetch(`${BASE}/api/v1/actions/authorize`, { method: "POST", body: "{}" });
  check("Unauthenticated agent request is refused", unauth.status === 401, `HTTP ${unauth.status}`);

  const created = await freshAgent("Procurement Assistant");
  check("POST /api/v1/agents registers the agent and returns its key once", created.status === 201 && apiKey.startsWith("sk_sentinel_"), agentId);
  const noPolicy = await authorize("A", 100);
  check("Before a policy is active, every action is blocked", noPolicy.body?.decision === "BLOCK" && noPolicy.body.reason_codes.includes("NO_ACTIVE_POLICY"), summary(noPolicy));

  const pol = await call("POST", "/api/v1/policies", { agent_id: agentId, ...POLICY });
  check("POST /api/v1/policies activates the assignment policy", pol.status === 201 && pol.body.policy_version === 1, `policy_version=${pol.body?.policy_version}`);
  const agent = await call("GET", `/api/v1/agents/${agentId}`);
  check(
    "GET /api/v1/agents/:id reflects the policy in minor units",
    agent.body?.policy?.total_budget_minor === 50000 && agent.body.policy.daily_limit_minor === 25000 && agent.body.policy.approval_threshold_minor === 10000,
    `status=${agent.body?.status}`,
  );
  const spoof = await call("POST", "/api/v1/actions/authorize", { agent_id: "agt_someone_else", action_type: "purchase", supplier_id: "supplier_A", amount_minor: 100, currency: "USD", idempotency_key: idem() }, "agent");
  check("An agent cannot act as another agent", spoof.status === 403, `HTTP ${spoof.status} ${spoof.body?.code ?? ""}`);

  console.log("\nAcceptance tests");
  const t1 = await authorize("A", 8000);
  check("Test 1: $80 from Supplier A → ALLOW, executed", t1.body?.decision === "ALLOW" && t1.body.execution_status === "COMPLETED", summary(t1));

  const t2 = await authorize("A", 12000);
  check(
    "Test 2: $120 from Supplier A → REQUIRE_APPROVAL, not executed, bound to a payload hash",
    t2.body?.decision === "REQUIRE_APPROVAL" && t2.body.execution_status === "NOT_STARTED" && /^apr_/.test(t2.body.approval_id ?? "") && /^[0-9a-f]{64}$/.test(t2.body.payload_hash ?? ""),
    `${summary(t2)} approval=${t2.body?.approval_id}`,
  );

  const t3 = await authorize("C", 7000);
  check("Test 3: $70 from Supplier C → BLOCK (hard rule)", t3.body?.decision === "BLOCK" && t3.body.reason_codes.includes("SUPPLIER_NOT_APPROVED") && !t3.body.approval_id, summary(t3));

  const t4 = await authorize("A", 52000);
  check("Test 4: $520 from Supplier A → BLOCK (over total budget)", t4.body?.decision === "BLOCK" && t4.body.reason_codes.includes("TOTAL_BUDGET_EXCEEDED"), summary(t4));

  console.log("\nApproval binding");
  const wrongHash = await call("POST", `/api/v1/approvals/${t2.body.approval_id}/approve`, { passcode: PASSCODE, payload_hash: "0".repeat(64) });
  check("Approving with a different payload hash is refused", wrongHash.status === 409 && wrongHash.body?.code === "APPROVAL_PAYLOAD_MISMATCH", `HTTP ${wrongHash.status} ${wrongHash.body?.code ?? ""}`);
  const wrongPass = await call("POST", `/api/v1/approvals/${t2.body.approval_id}/approve`, { passcode: "000000", payload_hash: t2.body.payload_hash });
  check("Approving without the owner's passcode is refused", wrongPass.status === 401 || wrongPass.status === 403, `HTTP ${wrongPass.status}`);
  const agentApproves = await fetch(`${BASE}/api/v1/approvals/${t2.body.approval_id}/approve`, {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ passcode: PASSCODE }),
  });
  check("The agent itself cannot approve (owner session required)", agentApproves.status === 403, `HTTP ${agentApproves.status}`);
  const approve = await call("POST", `/api/v1/approvals/${t2.body.approval_id}/approve`, { passcode: PASSCODE, payload_hash: t2.body.payload_hash, note: "Approved for site delivery" });
  check(
    "The owner approves the exact payload → executes, approver recorded",
    approve.status === 200 && approve.body?.execution_status === "COMPLETED" && approve.body.approval?.decided_by && approve.body.approval.payload_hash === t2.body.payload_hash,
    `${summary(approve)} by=${approve.body?.approval?.decided_by}`,
  );
  const again = await call("POST", `/api/v1/approvals/${t2.body.approval_id}/approve`, { passcode: PASSCODE });
  check("An approval cannot be used twice", again.status === 409, `HTTP ${again.status} ${again.body?.code ?? ""}`);

  console.log("\nBudget and daily limit (today: $80 + $120 = $200 spent)");
  const overDaily = await authorize("B", 6000);
  check("$60 more would exceed today's $250 → BLOCK (even under the threshold)", overDaily.body?.decision === "BLOCK" && overDaily.body.reason_codes.includes("DAILY_LIMIT_EXCEEDED"), summary(overDaily));
  const toLimit = await authorize("B", 5000);
  check("$50 brings today to exactly $250 → ALLOW", toLimit.body?.decision === "ALLOW" && toLimit.body.execution_status === "COMPLETED", summary(toLimit));
  const cent = await authorize("B", 1);
  check("One more cent today → BLOCK (DAILY_LIMIT_EXCEEDED)", cent.body?.decision === "BLOCK" && cent.body.reason_codes.join() === "DAILY_LIMIT_EXCEEDED", summary(cent));
  const decimal = await call("POST", "/api/v1/actions/authorize", { agent_id: agentId, action_type: "purchase", supplier_id: "supplier_A", amount_minor: 12.5, currency: "USD", idempotency_key: idem() }, "agent");
  check("Non-integer amount_minor is rejected", decimal.status === 400 && decimal.body?.code === "INVALID_AMOUNT", `HTTP ${decimal.status}`);
  const wrongCur = await call("POST", "/api/v1/actions/authorize", { agent_id: agentId, action_type: "purchase", supplier_id: "supplier_A", amount_minor: 100, currency: "EUR", idempotency_key: idem() }, "agent");
  check("A currency other than the policy's is rejected", wrongCur.status === 400 && wrongCur.body?.code === "CURRENCY_MISMATCH", `HTTP ${wrongCur.status}`);

  console.log("\nIdempotency");
  const key = idem();
  const firstDup = await authorize("A", 1000, { idempotency_key: key });
  // A new agent so today's limit does not interfere.
  const usedKeyAgent = agentId;
  const dup = await authorize("A", 1000, { idempotency_key: key });
  check(
    "Same idempotency key and payload → the original result, not a second execution",
    dup.status === 200 && dup.body?.action_id === firstDup.body?.action_id && dup.body.idempotent_replay === true,
    `first=${firstDup.body?.action_id} replay=${dup.body?.action_id}`,
  );
  const reuse = await authorize("A", 2000, { idempotency_key: key });
  check("Same key with a different amount → 409 IDEMPOTENCY_KEY_REUSED", reuse.status === 409 && reuse.body?.code === "IDEMPOTENCY_KEY_REUSED", `HTTP ${reuse.status}`);
  const missingKey = await call("POST", "/api/v1/actions/authorize", { agent_id: agentId, action_type: "purchase", supplier_id: "supplier_A", amount_minor: 100, currency: "USD" }, "agent");
  check("A request without an idempotency key is rejected", missingKey.status === 400, `HTTP ${missingKey.status}`);

  console.log("\nConcurrency (fresh agent, same policy)");
  await freshAgent("Procurement Assistant (concurrency)");
  await call("POST", "/api/v1/policies", { agent_id: agentId, ...POLICY });
  const burst = await Promise.all(Array.from({ length: 6 }, () => authorize("A", 9000)));
  const allowed = burst.filter((r) => r.body?.decision === "ALLOW").length;
  const afterBurst = await call("GET", `/api/v1/agents/${agentId}`);
  check(
    "6 simultaneous $90 purchases → exactly 2 allowed, daily limit never exceeded",
    allowed === 2 && afterBurst.body?.budget?.daily_used_minor === 18000,
    `allowed=${allowed} daily_used_minor=${afterBurst.body?.budget?.daily_used_minor}`,
  );
  const sameKey = idem();
  const dupBurst = await Promise.all(Array.from({ length: 5 }, () => authorize("B", 500, { idempotency_key: sameKey })));
  const ids = new Set(dupBurst.map((r) => r.body?.action_id));
  const afterDup = await call("GET", `/api/v1/agents/${agentId}`);
  check(
    "5 simultaneous requests with one idempotency key → one action, executed once",
    ids.size === 1 && afterDup.body?.budget?.spent_minor === 18500,
    `distinct_actions=${ids.size} spent_minor=${afterDup.body?.budget?.spent_minor}`,
  );

  console.log("\nApproval boundaries (fresh agent, same policy)");
  await freshAgent("Procurement Assistant (approvals)");
  await call("POST", "/api/v1/policies", { agent_id: agentId, ...POLICY });
  const exact100 = await authorize("B", 10000);
  check("Exactly $100 → REQUIRE_APPROVAL", exact100.body?.decision === "REQUIRE_APPROVAL", summary(exact100));
  await call("POST", `/api/v1/approvals/${exact100.body.approval_id}/reject`, { passcode: PASSCODE, note: "Not needed" });
  const held = await authorize("A", 12000);
  const claim = await authorize("A", 12000, { approval_id: held.body.approval_id });
  check(
    "An agent presenting an approval id does not authorize a new request",
    claim.body?.decision === "REQUIRE_APPROVAL" && claim.body.execution_status === "NOT_STARTED" && claim.body.approval_id !== held.body.approval_id && claim.body.approval_claim?.accepted === false,
    `${summary(claim)} claim=${claim.body?.approval_claim?.code}`,
  );
  await call("POST", `/api/v1/approvals/${claim.body.approval_id}/reject`, { passcode: PASSCODE, note: "Duplicate" });
  await call("POST", `/api/v1/approvals/${held.body.approval_id}/reject`, { passcode: PASSCODE, note: "Supplier changed the price" });
  const changed = await authorize("A", 12500);
  check(
    "A modified amount gets a new approval bound to a different payload",
    changed.body?.decision === "REQUIRE_APPROVAL" && changed.body.approval_id !== held.body.approval_id && changed.body.payload_hash !== held.body.payload_hash,
    summary(changed),
  );
  await call("POST", `/api/v1/approvals/${changed.body.approval_id}/reject`, { passcode: PASSCODE, note: "Not needed" });
  const under100 = await authorize("B", 9999);
  check("$99.99 → ALLOW", under100.body?.decision === "ALLOW", summary(under100));
  const rejected = await call("GET", `/api/v1/agents/${agentId}`);
  check(
    "Rejected approvals release their reserved budget",
    rejected.body?.budget?.reserved_minor === 0 && rejected.body.budget.spent_minor === 9999,
    `reserved_minor=${rejected.body?.budget?.reserved_minor} spent_minor=${rejected.body?.budget?.spent_minor}`,
  );

  console.log("\nPause, revoke (Test 5)");
  const pause = await call("POST", `/api/v1/agents/${agentId}/pause`);
  const whilePaused = await authorize("A", 1000);
  check("A paused agent is blocked", pause.body?.status === "suspended" && whilePaused.body?.decision === "BLOCK" && whilePaused.body.reason_codes.includes("AGENT_NOT_ACTIVE"), summary(whilePaused));
  await call("POST", `/api/v1/agents/${agentId}/resume`);
  const revoke = await call("POST", `/api/v1/agents/${agentId}/revoke`);
  const t5 = await authorize("A", 5000);
  check("Test 5: revoked agent, $50 from Supplier A → BLOCK", revoke.body?.status === "revoked" && t5.body?.decision === "BLOCK" && t5.body.reason_codes.includes("AGENT_REVOKED"), summary(t5));
  const resume = await call("POST", `/api/v1/agents/${agentId}/resume`);
  check("Revocation is permanent (resume refused)", resume.status === 409, `HTTP ${resume.status} ${resume.body?.code ?? ""}`);

  console.log("\nHistory and audit");
  const hist = await call("GET", `/api/v1/agents/${usedKeyAgent}/actions`);
  const acts = hist.body?.actions ?? [];
  check(
    "GET /api/v1/agents/:id/actions lists decisions with separate execution status and policy version",
    acts.length >= 8 && acts.every((a) => a.decision && a.execution_status && a.policy_version >= 0 && Array.isArray(a.reason_codes)),
    `${acts.length} actions`,
  );
  const app = await call("GET", "/api/app");
  const audit = app.body?.state?.audit ?? [];
  const kinds = new Set(audit.map((e) => e.kind));
  const need = ["agent.created", "policy.created", "policy.activated", "action.requested", "action.allowed", "action.blocked", "action.duplicate", "approval.required", "approval.granted", "approval.rejected", "execution.started", "execution.completed", "agent.paused", "agent.resumed", "agent.revoked"];
  const missing = need.filter((k) => !kinds.has(k));
  check("Audit log records every required event type", missing.length === 0, missing.length ? `missing ${missing.join(", ")}` : `${audit.length} events`);
  check("Audit hash chain verifies", app.body?.auditChain?.ok === true, JSON.stringify(app.body?.auditChain));
  check("No API key or passcode appears in the audit log", !JSON.stringify(audit).includes(apiKey) && !JSON.stringify(audit).includes(PASSCODE));

  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} checks passed.`);
  if (WRITE_REPORT) {
    const file = new URL("./acceptance-report.json", import.meta.url);
    writeFileSync(file, JSON.stringify({ base: BASE, ranAt: new Date().toISOString(), passed, total: results.length, results }, null, 2));
    console.log(`Report: ${fileURLToPath(file)}`);
  }
  process.exit(passed === results.length ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
