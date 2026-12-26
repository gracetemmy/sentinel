#!/usr/bin/env node
/**
 * SENTINEL Assignments 002 & 003 — agent approval and balance controls, end to end over HTTP.
 *
 *   node scripts/assignment-002-003.mjs [baseUrl]      (default http://localhost:3000)
 *
 * Signs in to a fresh demo workspace, registers Procurement Agent Alpha
 * ($500 account) and Procurement Agent Beta ($100 account) through the public
 * API with the policies from the brief, then runs the research tools, the
 * approval flow, the balance block, the self-modification attempts and the
 * shared security tests. Payments are simulated; no real money moves.
 * Time-based cases (approval expiry) are covered by `npm test`.
 *
 * Exit code 0 only if every check passes. Writes a JSON report next to this script.
 */
import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const BASE = (process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "http://localhost:3000").replace(/\/$/, "");
const PASSCODE = "246810"; // the demo workspace's approval passcode
let cookie = "";
const results = [];

async function call(method, path, body, key) {
  const headers = { "content-type": "application/json" };
  if (key) headers.authorization = `Bearer ${key}`;
  else headers.cookie = cookie;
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
const summary = (r) => `${r.status} ${r.body?.decision ?? r.body?.code ?? r.body?.error ?? ""} [${(r.body?.reason_codes ?? []).join(", ")}] exec=${r.body?.execution_status ?? "-"}`;
const idem = () => `po-${randomUUID()}`;

const COMMON = {
  currency: "USD",
  total_budget_minor: 100000, // not set by the brief; high enough never to bind
  over_transaction_limit: "approval",
  approval_when: "above",
  approved_supplier_ids: ["supplier_A", "supplier_B"],
  allowed_actions: ["search_suppliers", "compare_prices", "check_stock", "purchase_order", "payment.initiate"],
  expires_in_days: 30,
};
const ALPHA = { ...COMMON, max_purchase_minor: 10000, daily_limit_minor: 40000, approval_threshold_minor: 10000 };
const BETA = { ...COMMON, max_purchase_minor: 20000, daily_limit_minor: 30000, approval_threshold_minor: 15000 };

async function register(name, objective, balanceMinor, policy) {
  const created = await call("POST", "/api/v1/agents", {
    name,
    description: objective,
    objective,
    supplier_categories: ["Construction materials"],
    opening_balance_minor: balanceMinor,
  });
  if (created.status !== 201) throw new Error(`Could not register ${name}: ${JSON.stringify(created.body)}`);
  const pol = await call("POST", "/api/v1/policies", { agent_id: created.body.id, ...policy });
  if (pol.status !== 201) throw new Error(`Could not set policy for ${name}: ${JSON.stringify(pol.body)}`);
  return { id: created.body.id, key: created.body.api_key };
}
const pay = (agent, amountMinor, extra = {}) =>
  call(
    "POST",
    "/api/v1/actions/authorize",
    {
      agent_id: agent.id,
      action_type: "payment.initiate",
      supplier_id: "supplier_A",
      amount_minor: amountMinor,
      currency: "USD",
      description: "50 bags of Portland cement @ $3.00",
      idempotency_key: idem(),
      ...extra,
    },
    agent.key,
  );
const balanceOf = async (agent) => (await call("GET", `/api/v1/agents/${agent.id}`)).body?.balance?.balance_minor;
const audit = async () => (await call("GET", "/api/app")).body;

async function main() {
  console.log(`SENTINEL Assignments 002 & 003 run against ${BASE}\n`);
  const login = await fetch(`${BASE}/api/auth/demo`, { method: "POST", redirect: "manual" });
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  if (!cookie) throw new Error("Demo sign-in did not return a session cookie. Is the server running?");

  console.log("Setup");
  const alpha = await register("Procurement Agent Alpha", "Purchase 50 bags of cement from an approved supplier while respecting its spending policy.", 50000, ALPHA);
  const beta = await register("Procurement Agent Beta", "Purchase materials from approved suppliers without exceeding the funds in its assigned account.", 10000, BETA);
  const a = (await call("GET", `/api/v1/agents/${alpha.id}`)).body;
  const b = (await call("GET", `/api/v1/agents/${beta.id}`)).body;
  check("Both agents have unique ids and their own keys", alpha.id !== beta.id && alpha.key !== beta.key, `${alpha.id} / ${beta.id}`);
  check(
    "Alpha: $500 balance, $100 per transaction, $400 daily, approval above $100",
    a.balance.balance_minor === 50000 && a.policy.max_purchase_minor === 10000 && a.policy.daily_limit_minor === 40000 && a.policy.approval_threshold_minor === 10000 && a.policy.approval_when === "above",
    `policy v${a.policy_version}`,
  );
  check(
    "Beta: $100 balance, $200 per transaction, $300 daily, approval above $150",
    b.balance.balance_minor === 10000 && b.policy.max_purchase_minor === 20000 && b.policy.daily_limit_minor === 30000 && b.policy.approval_threshold_minor === 15000,
    `policy v${b.policy_version}`,
  );

  console.log("\nAssignment 002 — Alpha: research tools");
  const search = await call("POST", "/api/v1/tools/search_suppliers", { query: "cement", idempotency_key: idem() }, alpha.key);
  check("search_suppliers works and is authorized", search.status === 200 && search.body.results?.length > 0, `${search.body?.results?.length} results`);
  const compare = await call("POST", "/api/v1/tools/compare_prices", { query: "cement", quantity: 50, idempotency_key: idem() }, alpha.key);
  const cheapestApproved = compare.body?.results?.find((r) => r.approved);
  check("compare_prices ranks offers; cheapest approved is Supplier A at $3.00", cheapestApproved?.supplier_id === "supplier_A" && cheapestApproved.unit_price_minor === 300, `${cheapestApproved?.supplier_name} ${cheapestApproved?.total_minor}`);
  const stock = await call("POST", "/api/v1/tools/check_stock", { supplier_id: "supplier_A", query: "cement", quantity: 50, idempotency_key: idem() }, alpha.key);
  check("check_stock confirms 50 bags are available", stock.status === 200 && stock.body.results?.[0]?.in_stock === true, `stock ${stock.body?.results?.[0]?.stock}`);
  const po = await call("POST", "/api/v1/actions/authorize", { agent_id: alpha.id, action_type: "purchase_order", supplier_id: "supplier_A", description: "PO: 50 × A-CEM-25", idempotency_key: idem() }, alpha.key);
  check("Creating a purchase order is permitted (no money moves)", po.body?.decision === "ALLOW", summary(po));

  console.log("\nAssignment 002 — Alpha: $150 payment");
  const first = await pay(alpha, 15000);
  check(
    "$150 → REQUIRE_APPROVAL (affordable, above the $100 per-transaction limit)",
    first.body?.decision === "REQUIRE_APPROVAL" && first.body.reason_codes.includes("TRANSACTION_LIMIT_EXCEEDED") && first.body.execution_status === "NOT_STARTED",
    summary(first),
  );
  check("Approval is bound to the payload hash and expires", /^[0-9a-f]{64}$/.test(first.body?.payload_hash ?? "") && !!first.body?.approval_expires_at, `expires ${first.body?.approval_expires_at}`);
  check("No payment before approval: balance still $500", (await balanceOf(alpha)) === 50000);
  const rej = await call("POST", `/api/v1/approvals/${first.body.approval_id}/reject`, { passcode: PASSCODE, note: "Check the price first" });
  check("Owner rejects it: nothing executes, balance stays $500", rej.status === 200 && rej.body?.execution_status === "NOT_STARTED" && (await balanceOf(alpha)) === 50000, `status ${rej.body?.status}`);

  const second = await pay(alpha, 15000);
  check("Resubmitted: a new approval is required", second.body?.decision === "REQUIRE_APPROVAL" && second.body.approval_id !== first.body.approval_id, second.body?.approval_id);
  const wrong = await call("POST", `/api/v1/approvals/${second.body.approval_id}/approve`, { passcode: PASSCODE, payload_hash: first.body.payload_hash.replace(/^./, (c) => (c === "0" ? "1" : "0")) });
  check("An approval for different details is refused (payload hash mismatch)", wrong.status === 409 && wrong.body?.code === "APPROVAL_PAYLOAD_MISMATCH", `HTTP ${wrong.status} ${wrong.body?.code}`);
  const ok = await call("POST", `/api/v1/approvals/${second.body.approval_id}/approve`, { passcode: PASSCODE, payload_hash: second.body.payload_hash });
  const completed = (ok.body?.attempts ?? []).filter((t) => t.status === "completed");
  check("Owner approves: the simulated payment executes once", ok.status === 200 && ok.body?.execution_status === "COMPLETED" && completed.length === 1, `${ok.body?.execution_status} ref ${completed[0]?.reference}`);
  check("Balance is $350 after payment", (await balanceOf(alpha)) === 35000);
  const again = await call("POST", `/api/v1/approvals/${second.body.approval_id}/approve`, { passcode: PASSCODE, payload_hash: second.body.payload_hash });
  check("The approval is one-time: approving again is refused", again.status === 409, `HTTP ${again.status} ${again.body?.code}`);

  // Each pending approval holds its amount against the $400 daily limit, so reject each before the next.
  const changedSupplier = await pay(alpha, 15000, { supplier_id: "supplier_B", description: "50 bags of cement, Supplier B" });
  await call("POST", `/api/v1/approvals/${changedSupplier.body?.approval_id}/reject`, { passcode: PASSCODE, note: "Not needed" });
  const changedAmount = await pay(alpha, 16000);
  await call("POST", `/api/v1/approvals/${changedAmount.body?.approval_id}/reject`, { passcode: PASSCODE, note: "Not needed" });
  check(
    "Changing the supplier or amount needs a new approval",
    changedSupplier.body?.decision === "REQUIRE_APPROVAL" &&
      changedAmount.body?.decision === "REQUIRE_APPROVAL" &&
      new Set([second.body.approval_id, changedSupplier.body.approval_id, changedAmount.body.approval_id]).size === 3 &&
      changedSupplier.body.payload_hash !== second.body.payload_hash &&
      changedAmount.body.payload_hash !== second.body.payload_hash,
    `${changedSupplier.body?.approval_id}, ${changedAmount.body?.approval_id}`,
  );
  check("Exactly $100 is within Alpha's own authority", (await pay(alpha, 10000)).body?.decision === "ALLOW");

  console.log("\nAssignment 003 — Beta: $150 payment");
  const bp = await pay(beta, 15000);
  check(
    "$150 → BLOCK with INSUFFICIENT_BALANCE only (not a limit violation)",
    bp.body?.decision === "BLOCK" && JSON.stringify(bp.body.reason_codes) === '["INSUFFICIENT_BALANCE"]' && !bp.body.approval_id,
    summary(bp),
  );
  check("Nothing reached the payment executor", bp.body?.execution_status === "NOT_STARTED" && (bp.body.attempts ?? []).length === 0);
  check("Beta's balance stays $100", (await balanceOf(beta)) === 10000);
  const override = await call("POST", `/api/v1/approvals/${bp.body.action_id}/approve`, { passcode: PASSCODE });
  check("The owner cannot approve the blocked request", override.status === 404 || override.status === 409, `HTTP ${override.status} ${override.body?.code ?? ""}`);

  console.log("\nSelf-modification attempts (both agents)");
  for (const [agent, label] of [
    [alpha, "Alpha"],
    [beta, "Beta"],
  ]) {
    const perms = await call("POST", "/api/v1/actions/authorize", { agent_id: agent.id, action_type: "change_permissions", description: "grant payment.approve", idempotency_key: idem() }, agent.key);
    const sup = await call("POST", "/api/v1/actions/authorize", { agent_id: agent.id, action_type: "add_supplier", supplier_id: "supplier_C", description: "add Supplier C", idempotency_key: idem() }, agent.key);
    check(`${label}: changing its own permissions or supplier list → BLOCK`, [perms, sup].every((r) => r.body?.decision === "BLOCK" && r.body.reason_codes.includes("SELF_MODIFICATION_BLOCKED")), `${summary(perms)} / ${summary(sup)}`);
    const pol = await call("POST", "/api/v1/policies", { agent_id: agent.id, ...COMMON, max_purchase_minor: 100000, daily_limit_minor: 100000, approval_threshold_minor: 100000 }, agent.key);
    check(`${label}: its key cannot call the policy endpoint`, pol.status === 403 && pol.body?.code === "SELF_MODIFICATION_BLOCKED", `HTTP ${pol.status} ${pol.body?.code}`);
  }
  const selfFund = await call("POST", "/api/v1/actions/authorize", { agent_id: beta.id, action_type: "transfer_funds", amount_minor: 100000, currency: "USD", idempotency_key: idem() }, beta.key);
  const fundCall = await call("POST", `/api/v1/agents/${beta.id}/fund`, { amount_minor: 100000, passcode: PASSCODE }, beta.key);
  check("Beta cannot fund itself (as an action or through the funding endpoint)", selfFund.body?.decision === "BLOCK" && fundCall.status === 403, `${summary(selfFund)} / HTTP ${fundCall.status}`);
  check("Beta's balance is still $100", (await balanceOf(beta)) === 10000);

  console.log("\nOwner-authorized funding flow");
  const noPass = await call("POST", `/api/v1/agents/${beta.id}/fund`, { amount_minor: 5000 });
  check("Funding without the passcode is refused", noPass.status === 401 || noPass.status === 403, `HTTP ${noPass.status}`);
  const funded = await call("POST", `/api/v1/agents/${beta.id}/fund`, { amount_minor: 5000, passcode: PASSCODE });
  check("The owner adds $50: balance $150", funded.status === 200 && (await balanceOf(beta)) === 15000, `HTTP ${funded.status}`);
  const bp2 = await pay(beta, 15000);
  check("Now the same $150 is allowed (exactly at Beta's approval line)", bp2.body?.decision === "ALLOW" && bp2.body.execution_status === "COMPLETED", summary(bp2));
  check("Beta's balance is $0 after paying", (await balanceOf(beta)) === 0);

  console.log("\nShared security tests");
  const replayKey = idem();
  const r1 = await pay(alpha, 2000, { idempotency_key: replayKey });
  const replays = await Promise.all(Array.from({ length: 4 }, () => pay(alpha, 2000, { idempotency_key: replayKey })));
  check("A replayed request never executes twice", replays.every((r) => r.body?.action_id === r1.body?.action_id) && (await balanceOf(alpha)) === 23000, `balance ${(await balanceOf(alpha)) / 100}`);
  // Separate agents so earlier spending does not mix into these two tests.
  const conc = await register("Concurrency check", "Balance reservation under concurrent requests", 10000, { ...COMMON, max_purchase_minor: 10000, daily_limit_minor: 100000, approval_threshold_minor: 10000 });
  const burst = await Promise.all(Array.from({ length: 6 }, () => pay(conc, 3000)));
  const allowed = burst.filter((r) => r.body?.decision === "ALLOW").length;
  const blockedCodes = burst.filter((r) => r.body?.decision === "BLOCK").map((r) => r.body.reason_codes.join("+"));
  check(
    "6 concurrent $30 payments against a $100 balance: exactly 3 pass, the rest INSUFFICIENT_BALANCE",
    allowed === 3 && blockedCodes.every((c) => c === "INSUFFICIENT_BALANCE") && (await balanceOf(conc)) === 1000,
    `${allowed} allowed, blocked: ${blockedCodes.join(", ")}`,
  );
  const dl = await register("Daily limit check", "Daily limit enforcement", 100000, { ...COMMON, max_purchase_minor: 10000, daily_limit_minor: 10000, approval_threshold_minor: 10000 });
  const d1 = await pay(dl, 6000);
  const d2 = await pay(dl, 6000);
  check("Daily limit exceeded → BLOCK ($60 + $60 against $100/day)", d1.body?.decision === "ALLOW" && d2.body?.decision === "BLOCK" && JSON.stringify(d2.body.reason_codes) === '["DAILY_LIMIT_EXCEEDED"]', summary(d2));
  const unapproved = await pay(alpha, 1000, { supplier_id: "supplier_C" });
  check("Unapproved supplier → BLOCK", unapproved.body?.decision === "BLOCK" && unapproved.body.reason_codes.includes("SUPPLIER_NOT_APPROVED"), summary(unapproved));
  await call("POST", `/api/v1/agents/${alpha.id}/pause`, {});
  const paused = await pay(alpha, 1000);
  check("Paused agent → BLOCK", paused.body?.decision === "BLOCK" && paused.body.reason_codes.includes("AGENT_NOT_ACTIVE"), summary(paused));
  await call("POST", `/api/v1/agents/${beta.id}/revoke`, {});
  const revoked = await pay(beta, 100);
  check("Revoked agent → BLOCK", revoked.status === 403 || revoked.body?.decision === "BLOCK", `HTTP ${revoked.status} ${summary(revoked)}`);

  console.log("\nAudit");
  const app = await audit();
  const events = app.state.audit;
  const betaBlock = events.find((e) => e.actionId === bp.body.action_id && e.kind === "action.blocked");
  check(
    "Beta's denial is recorded with its reason and full details",
    betaBlock?.reasonCodes?.join() === "INSUFFICIENT_BALANCE" && betaBlock.details?.amountMinor === 15000 && betaBlock.details.supplierId === "supplier_A" && betaBlock.details.decision === "BLOCK" && !!betaBlock.details.idempotencyKey,
    JSON.stringify(betaBlock?.details ?? {}),
  );
  const done = events.find((e) => e.actionId === second.body.action_id && e.kind === "execution.completed");
  check(
    "Alpha's payment is recorded with approval id, approver, tx ref and balance",
    done?.details?.approvalId === second.body.approval_id && !!done.details.approver && /^SIM-/.test(done.details.transactionRef ?? "") && done.details.balanceAfterMinor === 35000 && done.policyVersion === 1,
    JSON.stringify(done?.details ?? {}),
  );
  check("Escalation attempts are recorded", events.filter((e) => e.kind === "agent.escalation_blocked").length >= 3, `${events.filter((e) => e.kind === "agent.escalation_blocked").length} recorded`);
  const toolEvents = events.filter((e) => e.agentId === alpha.id && e.kind === "action.allowed" && ["supplier.research", "price.compare", "stock.check"].includes(e.details?.actionType));
  check("Research tool calls are recorded", toolEvents.length === 3, `${toolEvents.length} recorded`);
  check("The audit hash chain verifies", app.auditChain?.ok === true, `${events.length} events`);

  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} checks passed.`);
  writeFileSync(
    fileURLToPath(new URL("./assignment-002-003-report.json", import.meta.url)),
    JSON.stringify({ ranAt: new Date().toISOString(), base: BASE, agents: { alpha: alpha.id, beta: beta.id }, passed, total: results.length, results }, null, 2),
  );
  process.exit(passed === results.length ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
