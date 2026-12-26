/**
 * SENTINEL Assignment 001 — Controlled Procurement Test.
 *
 * Policy under test (from the assignment):
 *   agent "Procurement Assistant", USD
 *   total budget $500, daily limit $250, approval required at $100 and above,
 *   approved suppliers A and B (C is blocked), objective "Buy construction materials",
 *   authority expires after 7 days.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  APPROVAL_TTL_MS,
  assignmentPolicy,
  createAgent,
  createSeedState,
  decideApproval,
  executeAuthorized,
  executionStatusOf,
  expireApprovals,
  FirewallError,
  migrateState,
  setAgentStatus,
  submitAction,
  toMinor,
  updatePolicy,
  verifyAuditChain,
  type ActionRecord,
  type Ctx,
  type SentinelState,
} from "./index";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const DAY = 86_400_000;

function makeCtx(start = new Date("2026-06-01T09:00:00Z")): Ctx & { advance: (ms: number) => void } {
  let n = 0;
  const ctx = {
    now: start,
    newId: () => `${(++n).toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`,
    hash: sha256,
    advance(ms: number) {
      ctx.now = new Date(ctx.now.getTime() + ms);
    },
  };
  return ctx;
}

let keyN = 0;
const issueKey = () => ({ key: `sk_sentinel_test_${++keyN}`, keyPrefix: `sk_sentinel_t${keyN}`, keyCreatedAt: "2026-06-01T00:00:00Z" });

/** A fresh workspace with a Procurement Assistant registered under the assignment policy. */
function setup() {
  const ctx = makeCtx();
  const seed = createSeedState(ctx, issueKey).state;
  const { state, agent } = createAgent(
    seed,
    {
      name: "Procurement Assistant",
      description: "Assignment 001",
      source: "external",
      objective: "Buy construction materials",
      supplierCategories: ["Construction materials"],
      policy: assignmentPolicy(ctx.now),
    },
    ctx,
    issueKey(),
  );
  return { ctx, state, agentId: agent.id, taskId: agent.tasks[0].id };
}

let idem = 0;
/** The assignment's request shape: integer minor units arrive at the API as amount_minor; the engine takes major units. */
function purchase(agentId: string, supplier: "A" | "B" | "C", usd: number, extra: { idempotencyKey?: string; taskId?: string } = {}) {
  return {
    agentId,
    channel: "api" as const,
    type: "purchase.request" as const,
    supplierId: `supplier_${supplier}`,
    amount: usd,
    description: `Construction materials from Supplier ${supplier}`,
    idempotencyKey: extra.idempotencyKey ?? `idem-${++idem}`,
    taskId: extra.taskId,
  };
}

const agentOf = (s: SentinelState, id: string) => s.agents.find((a) => a.id === id)!;
const DECISION = { allow: "ALLOW", require_approval: "REQUIRE_APPROVAL", deny: "BLOCK" } as const;
const decision = (r: ActionRecord) => DECISION[r.evaluation.decision];
const owner = { id: "usr_owner", name: "Workspace Owner", note: "" };

describe("Assignment 001 — acceptance tests", () => {
  it("Test 1: $80 from Supplier A is ALLOWED and executed once", () => {
    const { ctx, state, agentId } = setup();
    const { state: s, record } = submitAction(state, purchase(agentId, "A", 80), ctx);
    expect(decision(record)).toBe("ALLOW");
    expect(record.evaluation.reasonCodes).toEqual(
      expect.arrayContaining(["SUPPLIER_APPROVED", "WITHIN_BUDGET", "WITHIN_DAILY_LIMIT", "BELOW_APPROVAL_THRESHOLD"]),
    );
    expect(executionStatusOf(record)).toBe("COMPLETED");
    expect(record.request.policyVersion).toBe(1);
    expect(toMinor(agentOf(s, agentId).spent, "USD")).toBe(8000);
    const kinds = s.audit.filter((e) => e.actionId === record.request.id).map((e) => e.kind);
    expect(kinds).toEqual(["action.requested", "action.allowed", "execution.started", "execution.completed"]);
  });

  it("Test 2: $120 from Supplier A REQUIRES APPROVAL, bound to the exact payload, and does not execute", () => {
    const { ctx, state, agentId } = setup();
    const { state: s, record } = submitAction(state, purchase(agentId, "A", 120), ctx);
    expect(decision(record)).toBe("REQUIRE_APPROVAL");
    expect(record.evaluation.reasonCodes).toContain("HUMAN_APPROVAL_REQUIRED");
    expect(executionStatusOf(record)).toBe("NOT_STARTED");
    expect(record.approvalRequest?.payloadHash).toBe(record.request.payloadHash);
    expect(record.request.payloadHash).toMatch(/^[0-9a-f]{64}$/);
    expect(agentOf(s, agentId).spent).toBe(0);
    expect(agentOf(s, agentId).reserved).toBe(120);

    const approved = decideApproval(s, record.approvalRequest!.id, "approved", { ...owner, payloadHash: record.request.payloadHash }, ctx);
    expect(approved.record.status).toBe("executed");
    expect(approved.record.approval?.decidedBy).toBe("Workspace Owner");
    expect(approved.record.approval?.payloadHash).toBe(record.request.payloadHash);
    expect(agentOf(approved.state, agentId).spent).toBe(120);
  });

  it("Test 3: $70 from Supplier C is BLOCKED and no approval can bypass it", () => {
    const { ctx, state, agentId } = setup();
    const { state: s, record } = submitAction(state, purchase(agentId, "C", 70), ctx);
    expect(decision(record)).toBe("BLOCK");
    expect(record.evaluation.reasonCodes).toContain("SUPPLIER_NOT_APPROVED");
    expect(record.approvalRequest).toBeUndefined();
    expect(executionStatusOf(record)).toBe("NOT_STARTED");
    expect(() => decideApproval(s, record.request.id, "approved", owner, ctx)).toThrow(FirewallError);
    expect(() => executeAuthorized(s, record.request.id, ctx)).toThrow(/only authorized/i);
  });

  it("Test 4a: $520 from Supplier A is BLOCKED (exceeds the total budget)", () => {
    const { ctx, state, agentId } = setup();
    const { record } = submitAction(state, purchase(agentId, "A", 520), ctx);
    expect(decision(record)).toBe("BLOCK");
    expect(record.evaluation.reasonCodes).toContain("TOTAL_BUDGET_EXCEEDED");
  });

  it("Test 4b: a small request that exceeds the REMAINING budget after earlier purchases is BLOCKED", () => {
    const s0 = setup();
    const { ctx, agentId } = s0;
    let { state } = s0;
    // Day 1: $80 + $80 + $90 = $250 (all auto-allowed, daily limit reached exactly).
    for (const usd of [80, 80, 90]) ({ state } = submitAction(state, purchase(agentId, "A", usd), ctx));
    // Day 2: $90 + $90 = $180 → $430 spent in total.
    ctx.advance(DAY);
    for (const usd of [90, 90]) ({ state } = submitAction(state, purchase(agentId, "B", usd), ctx));
    // Day 3: $80 is under the threshold and under the daily limit, but only $70 remains of the budget.
    ctx.advance(DAY);
    expect(agentOf(state, agentId).spent).toBe(430);
    const { record } = submitAction(state, purchase(agentId, "A", 80), ctx);
    expect(decision(record)).toBe("BLOCK");
    expect(record.evaluation.reasonCodes).toEqual(["TOTAL_BUDGET_EXCEEDED"]);
    // Exactly the remaining $70 is still allowed.
    const last = submitAction(state, purchase(agentId, "A", 70), ctx);
    expect(decision(last.record)).toBe("ALLOW");
    expect(agentOf(last.state, agentId).spent).toBe(500);
  });

  it("Test 5: a revoked agent asking for $50 from Supplier A is BLOCKED, and revocation is permanent", () => {
    const { ctx, state, agentId } = setup();
    const revoked = setAgentStatus(state, agentId, "revoked", ctx);
    expect(revoked.audit.at(-1)?.kind).toBe("agent.revoked");
    const { record } = submitAction(revoked, purchase(agentId, "A", 50), ctx);
    expect(decision(record)).toBe("BLOCK");
    expect(record.evaluation.reasonCodes).toContain("AGENT_REVOKED");
    expect(() => setAgentStatus(revoked, agentId, "active", ctx)).toThrow(/revoked/i);
    expect(() => updatePolicy(revoked, agentId, assignmentPolicy(ctx.now), ctx)).toThrow(/revoked/i);
  });
});

describe("Assignment 001 — boundary tests", () => {
  it("exactly $100 requires approval; $99.99 does not", () => {
    const { ctx, state, agentId } = setup();
    expect(decision(submitAction(state, purchase(agentId, "A", 100), ctx).record)).toBe("REQUIRE_APPROVAL");
    expect(decision(submitAction(state, purchase(agentId, "A", 99.99), ctx).record)).toBe("ALLOW");
  });

  it("exactly $250 in one UTC day is allowed; one more cent is blocked; the next day resets", () => {
    const s0 = setup();
    const { ctx, agentId } = s0;
    let { state } = s0;
    for (const usd of [80, 80, 90]) {
      const r = submitAction(state, purchase(agentId, "A", usd), ctx);
      expect(decision(r.record)).toBe("ALLOW");
      state = r.state;
    }
    const cent = submitAction(state, purchase(agentId, "A", 0.01), ctx);
    expect(decision(cent.record)).toBe("BLOCK");
    expect(cent.record.evaluation.reasonCodes).toEqual(["DAILY_LIMIT_EXCEEDED"]);
    ctx.advance(DAY);
    expect(decision(submitAction(state, purchase(agentId, "A", 0.01), ctx).record)).toBe("ALLOW");
  });

  it("a purchase that exceeds what is left of today's limit is blocked, even below the approval threshold", () => {
    const s0 = setup();
    const { ctx, agentId } = s0;
    let { state } = s0;
    for (const usd of [90, 90]) ({ state } = submitAction(state, purchase(agentId, "A", usd), ctx));
    const { record } = submitAction(state, purchase(agentId, "B", 80), ctx); // 180 + 80 = 260 > 250
    expect(decision(record)).toBe("BLOCK");
    expect(record.evaluation.reasonCodes).toEqual(["DAILY_LIMIT_EXCEEDED"]);
  });

  it("pending approvals reserve both budget and today's limit", () => {
    const s0 = setup();
    const { ctx, agentId } = s0;
    let { state } = s0;
    for (const usd of [120, 120]) ({ state } = submitAction(state, purchase(agentId, "A", usd), ctx));
    const third = submitAction(state, purchase(agentId, "A", 20), ctx); // 240 reserved today + 20 > 250
    expect(decision(third.record)).toBe("BLOCK");
    expect(third.record.evaluation.reasonCodes).toContain("DAILY_LIMIT_EXCEEDED");
  });

  it("after the 7-day expiry every request is blocked", () => {
    const { ctx, state, agentId } = setup();
    ctx.advance(7 * DAY - 1);
    expect(decision(submitAction(state, purchase(agentId, "A", 10), ctx).record)).toBe("ALLOW");
    ctx.advance(1);
    const { record } = submitAction(state, purchase(agentId, "A", 10), ctx);
    expect(decision(record)).toBe("BLOCK");
    expect(record.evaluation.reasonCodes).toContain("AGENT_EXPIRED");
  });

  it("a duplicate idempotency key never executes twice", () => {
    const { ctx, state, agentId } = setup();
    const first = submitAction(state, purchase(agentId, "A", 80, { idempotencyKey: "po-1001" }), ctx);
    const again = submitAction(first.state, purchase(agentId, "A", 80, { idempotencyKey: "po-1001" }), ctx);
    expect(again.duplicate).toBe(true);
    expect(again.record.request.id).toBe(first.record.request.id);
    expect(agentOf(again.state, agentId).spent).toBe(80);
    expect(again.state.actions.filter((r) => r.request.idempotencyKey === "po-1001")).toHaveLength(1);
    expect(again.state.audit.filter((e) => e.kind === "execution.completed" && e.actionId === first.record.request.id)).toHaveLength(1);
    expect(again.state.audit.at(-1)?.kind).toBe("action.duplicate");
  });

  it("reusing an idempotency key with a different amount or supplier is refused", () => {
    const { ctx, state, agentId } = setup();
    const first = submitAction(state, purchase(agentId, "A", 120, { idempotencyKey: "po-2001" }), ctx);
    for (const changed of [purchase(agentId, "A", 150, { idempotencyKey: "po-2001" }), purchase(agentId, "B", 120, { idempotencyKey: "po-2001" })]) {
      try {
        submitAction(first.state, changed, ctx);
        expect.unreachable();
      } catch (e) {
        expect((e as FirewallError).code).toBe("IDEMPOTENCY_KEY_REUSED");
      }
    }
  });

  it("an approval is invalidated if the amount or supplier changes after it was requested", () => {
    for (const tamper of [{ amount: 95 }, { supplierId: "supplier_B" }]) {
      const { ctx, state, agentId } = setup();
      const { state: s, record } = submitAction(state, purchase(agentId, "A", 120), ctx);
      // Someone edits the stored request after the approval was created.
      const altered: SentinelState = {
        ...s,
        actions: s.actions.map((r) => (r.request.id === record.request.id ? { ...r, request: { ...r.request, ...tamper } } : r)),
      };
      const out = decideApproval(altered, record.approvalRequest!.id, "approved", owner, ctx);
      expect(out.record.status).toBe("denied");
      expect(out.state.audit.at(-1)?.reasonCodes).toContain("APPROVAL_PAYLOAD_MISMATCH");
      expect(agentOf(out.state, agentId).spent).toBe(0);
      expect(agentOf(out.state, agentId).reserved).toBe(0);
    }
  });

  it("an approver who saw a different payload cannot approve", () => {
    const { ctx, state, agentId } = setup();
    const { state: s, record } = submitAction(state, purchase(agentId, "A", 120), ctx);
    const staleHash = sha256("sentinel.action.v1|something else");
    expect(() => decideApproval(s, record.approvalRequest!.id, "approved", { ...owner, payloadHash: staleHash }, ctx)).toThrow(/not the ones awaiting approval/i);
  });

  it("approvals expire after 72 hours and can no longer be granted", () => {
    const { ctx, state, agentId } = setup();
    const { state: s, record } = submitAction(state, purchase(agentId, "A", 120), ctx);
    ctx.advance(APPROVAL_TTL_MS);
    // Deciding after the deadline cannot approve: the approval is marked expired instead.
    const late = decideApproval(s, record.request.id, "approved", owner, ctx);
    expect(late.record.status).toBe("expired");
    expect(late.record.approval).toBeUndefined();
    expect(agentOf(late.state, agentId).spent).toBe(0);
    const swept = expireApprovals(s, ctx);
    const r = swept.actions.find((a) => a.request.id === record.request.id)!;
    expect(r.status).toBe("expired");
    expect(swept.audit.at(-1)?.kind).toBe("approval.expired");
    expect(agentOf(swept, agentId).reserved).toBe(0);
  });

  it("the execution gateway refuses anything that was not authorized, whatever the record claims", () => {
    const { ctx, state, agentId } = setup();
    const { state: s, record } = submitAction(state, purchase(agentId, "A", 120), ctx);
    // A pending action pushed straight to "executing" without a human decision.
    const forced: SentinelState = { ...s, actions: s.actions.map((r) => (r.request.id === record.request.id ? { ...r, status: "executing" } : r)) };
    expect(() => executeAuthorized(forced, record.request.id, ctx)).toThrow(/not authorized|approval/i);
    // A forged approval for a different payload.
    const forged: SentinelState = {
      ...s,
      actions: s.actions.map((r) =>
        r.request.id === record.request.id
          ? {
              ...r,
              status: "executing",
              approval: { decision: "approved", decidedBy: "agent itself", decidedAt: ctx.now.toISOString(), note: "", verifiedBy: "passcode", payloadHash: sha256("x") },
            }
          : r,
      ),
    };
    const out = (() => {
      try {
        return executeAuthorized(forged, record.request.id, ctx);
      } catch (e) {
        return e as FirewallError;
      }
    })();
    if (out instanceof FirewallError) expect(out.status).toBe(403);
    else expect(out.record.status).toBe("denied");
    expect(agentOf(s, agentId).spent).toBe(0);
  });

  it("decision status and execution status are separate fields", () => {
    const { ctx, state, agentId } = setup();
    const held = submitAction(state, purchase(agentId, "A", 120), ctx).record;
    expect([decision(held), executionStatusOf(held)]).toEqual(["REQUIRE_APPROVAL", "NOT_STARTED"]);
    const ok = submitAction(state, purchase(agentId, "A", 10), ctx).record;
    expect([decision(ok), executionStatusOf(ok)]).toEqual(["ALLOW", "COMPLETED"]);
    const no = submitAction(state, purchase(agentId, "C", 10), ctx).record;
    expect([decision(no), executionStatusOf(no)]).toEqual(["BLOCK", "NOT_STARTED"]);
  });

  it("requests outside the task's objective are blocked", () => {
    const { ctx, state, agentId } = setup();
    const offTask = submitAction(state, { ...purchase(agentId, "A", 20), supplierId: "sup_bluefield" }, ctx).record;
    expect(decision(offTask)).toBe("BLOCK");
    const unknownTask = submitAction(state, purchase(agentId, "A", 20, { taskId: "task_nope" }), ctx).record;
    expect(decision(unknownTask)).toBe("BLOCK");
    expect(unknownTask.evaluation.reasonCodes).toContain("TASK_OUT_OF_SCOPE");
  });

  it("policy changes create a new version; earlier decisions keep theirs", () => {
    const { ctx, state, agentId } = setup();
    const before = submitAction(state, purchase(agentId, "A", 80), ctx);
    const v2 = updatePolicy(before.state, agentId, { ...assignmentPolicy(ctx.now), approvalThreshold: 50 }, ctx);
    expect(agentOf(v2, agentId).policyVersion).toBe(2);
    const after = submitAction(v2, purchase(agentId, "A", 80), ctx);
    expect(decision(after.record)).toBe("REQUIRE_APPROVAL");
    expect(after.record.request.policyVersion).toBe(2);
    expect(after.state.actions.find((r) => r.request.id === before.record.request.id)!.request.policyVersion).toBe(1);
    expect(v2.audit.slice(-2).map((e) => e.kind)).toEqual(["policy.updated", "policy.activated"]);
  });

  it("an agent with no active policy cannot act", () => {
    const ctx = makeCtx();
    const seed = createSeedState(ctx, issueKey).state;
    const { state, agent } = createAgent(seed, { name: "Unconfigured", description: "", source: "external" }, ctx, issueKey());
    const { record } = submitAction(state, purchase(agent.id, "A", 1), ctx);
    expect(decision(record)).toBe("BLOCK");
    expect(record.evaluation.reasonCodes).toContain("NO_ACTIVE_POLICY");
  });

  it("money is compared in integer minor units (no floating-point drift)", () => {
    const s0 = setup();
    const { ctx, agentId } = s0;
    let { state } = s0;
    // 0.1 + 0.2 style sums: 25 × $9.99 = $249.75, then $0.25 is exactly the daily limit.
    for (let i = 0; i < 25; i++) ({ state } = submitAction(state, purchase(agentId, "A", 9.99), ctx));
    expect(decision(submitAction(state, purchase(agentId, "A", 0.25), ctx).record)).toBe("ALLOW");
    expect(decision(submitAction(state, purchase(agentId, "A", 0.26), ctx).record)).toBe("BLOCK");
    expect(decision(submitAction(state, purchase(agentId, "A", 0.001), ctx).record)).toBe("BLOCK");
  });
});

describe("Assignment 001 — audit trail", () => {
  it("records every step as a hash-chained event that detects tampering", () => {
    const s0 = setup();
    const { ctx, agentId } = s0;
    let { state } = s0;
    ({ state } = submitAction(state, purchase(agentId, "A", 80), ctx));
    const held = submitAction(state, purchase(agentId, "A", 120), ctx);
    ({ state } = decideApproval(held.state, held.record.request.id, "rejected", owner, ctx));
    ({ state } = submitAction(state, purchase(agentId, "C", 70), ctx));
    state = setAgentStatus(state, agentId, "revoked", ctx);

    const kinds = new Set(state.audit.map((e) => e.kind));
    for (const k of [
      "agent.created",
      "policy.created",
      "policy.activated",
      "action.requested",
      "action.allowed",
      "action.blocked",
      "approval.required",
      "approval.rejected",
      "execution.started",
      "execution.completed",
      "agent.revoked",
    ] as const)
      expect(kinds).toContain(k);

    expect(verifyAuditChain(state.audit, sha256)).toEqual({ ok: true, length: state.audit.length });
    const target = state.audit[3];
    const tampered = state.audit.map((e) => (e === target ? { ...e, summary: e.summary + " (edited)" } : e));
    expect(verifyAuditChain(tampered, sha256)).toMatchObject({ ok: false, brokenAt: target.seq });
    expect(JSON.stringify(state.audit)).not.toMatch(/sk_sentinel_test_/);
  });

  it("migrates a schema-2 workspace forward with a valid chain", () => {
    const { state } = setup();
    const legacy = JSON.parse(JSON.stringify({ ...state, schema: 2 }));
    const migrated = migrateState(legacy, sha256);
    expect(migrated.schema).toBe(3);
    expect(verifyAuditChain(migrated.audit, sha256).ok).toBe(true);
  });
});
