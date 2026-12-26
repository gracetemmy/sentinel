/**
 * A minimal external agent that pays invoices through SENTINEL.
 *
 *   SENTINEL_URL=http://localhost:3000 SENTINEL_API_KEY=sk_sentinel_... node examples/procurement-agent.ts
 *
 * (Node 22.18+ runs TypeScript directly.) Create the agent in the dashboard
 * as "Built by an external developer" to get its key.
 */
import { Sentinel, type ActionResult } from "../sdk/sentinel.ts";

const baseUrl = process.env.SENTINEL_URL ?? "http://localhost:3000";
const apiKey = process.env.SENTINEL_API_KEY;
if (!apiKey) {
  console.error("Set SENTINEL_API_KEY to the key shown when you created the agent.");
  process.exit(1);
}

const sentinel = new Sentinel({ baseUrl, apiKey });

function show(label: string, a: ActionResult) {
  console.log(`\n${label}: ${a.decision} (execution ${a.execution_status}) [${a.reason_codes.join(", ")}]`);
  for (const c of a.checks) console.log(`  ${c.status === "pass" ? "✓" : c.status === "flag" ? "!" : c.status === "skip" ? "·" : "✗"} ${c.id.padEnd(16)} ${c.detail}`);
  if (a.execution?.chain) console.log(`  paid on Sui ${a.execution.chain.network}: ${a.execution.chain.digest}`);
}

const me = await sentinel.me();
if (!me.policy) {
  console.error(`${me.name} has no active policy yet. Set one in the dashboard or with POST /api/v1/policies.`);
  process.exit(1);
}
const cur = me.policy.currency;
const unit = cur === "SUI" ? 1e9 : cur === "JPY" || cur === "KRW" ? 1 : 100; // minor units per whole unit
console.log(`Acting as ${me.name} (${me.id}), policy v${me.policy_version}. Budget left: ${me.budget.remaining_minor / unit} ${cur}`);

const suppliers = await sentinel.suppliers();
const approved = suppliers.find((s) => s.approved);
const unapproved = suppliers.find((s) => !s.approved);
const actionType = me.policy.allowed_actions.find((t) => t !== "supplier.research") ?? "payment.initiate";
const threshold = me.policy.approval_threshold_minor;
const maxPurchase = me.policy.max_purchase_minor;

// 1. A small invoice: should be allowed automatically.
show("Small invoice", await sentinel.authorize({ actionType, supplierId: approved?.id, amountMinor: Math.max(unit, Math.floor(threshold / 4)), currency: cur, description: "Invoice INV-1001" }));

// 2. A supplier the agent is not approved for: blocked before anything runs.
if (unapproved) show("Unapproved supplier", await sentinel.authorize({ actionType, supplierId: unapproved.id, amountMinor: 10 * unit, currency: cur, description: "Invoice INV-1002" }));

// 3. Above the single-purchase limit: blocked.
show("Over the limit", await sentinel.authorize({ actionType, supplierId: approved?.id, amountMinor: maxPurchase + 1, currency: cur, description: "Invoice INV-1003" }));

// 4. At the approval threshold: held until a human decides in the dashboard.
const held = await sentinel.authorize({ actionType, supplierId: approved?.id, amountMinor: threshold, currency: cur, description: "Invoice INV-1004" });
show("Large invoice", held);
if (held.decision === "REQUIRE_APPROVAL") {
  console.log(`\nApproval ${held.approval_id} is bound to payload ${held.payload_hash.slice(0, 16)}…`);
  console.log("Waiting for a human to approve or reject in the SENTINEL dashboard (Approvals)…");
  show("Final", await sentinel.waitForDecision(held.action_id));
}
