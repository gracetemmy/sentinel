/**
 * SENTINEL Assignments 002 & 003 — Agent approval and balance enforcement.
 *
 * Alpha: balance $500, $100 per transaction (owner approval above it), $400/day, approval above $100.
 *   $150 → REQUIRE_APPROVAL; reject → balance stays $500; resubmit + approve → balance $350.
 * Beta: balance $100, $200 per transaction, $300/day, approval above $150.
 *   $150 → BLOCK, INSUFFICIENT_BALANCE only; owner approval cannot override it.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  APPROVAL_TTL_MS,
  createSeedState,
  decideApproval,
  executeAuthorized,
  executionStatusOf,
  fundAgent,
  recordEscalationAttempt,
  setAgentStatus,
  submitAction,
  updatePolicy,
  validatePolicy,
  verifyAuditChain,
  type ActionRecord,
  type ActionType,
  type Ctx,
  type Executor,
  type SentinelState,
} from "./index";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function makeCtx(start = new Date("2026-07-01T09:00:00Z")): Ctx & { advance: (ms: number) => void } {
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
const issueKey = () => ({ key: `sk_sentinel_t23_${++keyN}`, keyPrefix: `sk_sentinel_u${keyN}`, keyCreatedAt: "2026-07-01T00:00:00Z" });

/** The seeded workspace holds both agents, each with its own account, permissions and policy. */
function setup() {
  const ctx = makeCtx();
  const state = createSeedState(ctx, issueKey).state;
  const alpha = state.agents.find((a) => a.name === "Procurement Agent Alpha")!;
  const beta = state.agents.find((a) => a.name === "Procurement Agent Beta")!;
  return { ctx, state, alphaId: alpha.id, betaId: beta.id };
}

let idem = 0;
const pay = (agentId: string, usd: number, supplier = "supplier_A", type: ActionType = "payment.initiate") => ({
  agentId,
  channel: "api" as const,
  type,
  supplierId: supplier,
  amount: usd,
  description: "50 bags of Portland cement @ $3.00",
  idempotencyKey: `t23-${++idem}`,
});
const tool = (agentId: string, type: ActionType) => ({ agentId, channel: "api" as const, type, description: "cement", idempotencyKey: `t23-${++idem}` });

const agentOf = (s: SentinelState, id: string) => s.agents.find((a) => a.id === id)!;
const LABEL = { allow: "ALLOW", require_approval: "REQUIRE_APPROVAL", deny: "BLOCK" } as const;
const decision = (r: ActionRecord) => LABEL[r.evaluation.decision];
const owner = { id: "usr_owner", name: "Account Owner", note: "" };

/** An executor that counts calls, to prove blocked requests never reach it. */
function countingExecutor() {
  const calls: string[] = [];
  const exec: Executor = (record, ctx) => {
    calls.push(record.request.id);
    return { ok: true, reference: `SIM-${ctx.newId().slice(0, 8).toUpperCase()}` };
  };
  return { exec, calls };
}

describe("Both agents exist independently", () => {
  it("have unique ids, their own balances, permissions and policies", () => {
    const { state, alphaId, betaId } = setup();
    const alpha = agentOf(state, alphaId);
    const beta = agentOf(state, betaId);
    expect(alphaId).not.toBe(betaId);
    expect([alpha.balance, beta.balance]).toEqual([500, 100]);
    expect([alpha.policy.perActionLimit, alpha.policy.dailyLimit, alpha.policy.approvalThreshold]).toEqual([100, 400, 100]);
    expect([beta.policy.perActionLimit, beta.policy.dailyLimit, beta.policy.approvalThreshold]).toEqual([200, 300, 150]);
    for (const a of [alpha, beta]) {
      expect(a.policy.allowedActions).toEqual(["supplier.research", "price.compare", "stock.check", "purchase_order.create", "payment.initiate"]);
      expect(a.policyVersion).toBe(1);
    }
    const funded = state.audit.filter((e) => e.kind === "account.funded").map((e) => e.agentId);
    expect(funded).toEqual(expect.arrayContaining([alphaId, betaId]));
  });

  it("supplier research tools are permitted and audited", () => {
    const setupResult = setup();
    const { ctx, alphaId } = setupResult;
    let state = setupResult.state;
    for (const t of ["supplier.research", "price.compare", "stock.check", "purchase_order.create"] as const) {
      const r = submitAction(state, tool(alphaId, t), ctx);
      expect(decision(r.record)).toBe("ALLOW");
      state = r.state;
    }
    expect(agentOf(state, alphaId).balance).toBe(500);
    expect(state.audit.filter((e) => e.kind === "action.allowed" && e.agentId === alphaId)).toHaveLength(4);
  });
});

describe("Assignment 002 — Procurement Agent Alpha", () => {
  it("$150 (affordable, above its $100 limit) → REQUIRE_APPROVAL, and nothing is paid before approval", () => {
    const { ctx, state, alphaId } = setup();
    const { exec, calls } = countingExecutor();
    const { state: s, record } = submitAction(state, pay(alphaId, 150), ctx, exec);
    expect(decision(record)).toBe("REQUIRE_APPROVAL");
    expect(record.evaluation.reasonCodes).toEqual(expect.arrayContaining(["TRANSACTION_LIMIT_EXCEEDED", "HUMAN_APPROVAL_REQUIRED"]));
    expect(record.evaluation.checks.find((c) => c.id === "balance")?.code).toBe("SUFFICIENT_BALANCE");
    expect(executionStatusOf(record)).toBe("NOT_STARTED");
    expect(calls).toHaveLength(0);
    expect(agentOf(s, alphaId).balance).toBe(500);
    expect(record.approvalRequest?.payloadHash).toBe(record.request.payloadHash);
  });

  it("rejecting it executes nothing and leaves the balance at $500", () => {
    const { ctx, state, alphaId } = setup();
    const { exec, calls } = countingExecutor();
    const held = submitAction(state, pay(alphaId, 150), ctx, exec);
    const out = decideApproval(held.state, held.record.approvalRequest!.id, "rejected", owner, ctx, exec);
    expect(out.record.status).toBe("rejected");
    expect(calls).toHaveLength(0);
    expect(agentOf(out.state, alphaId).balance).toBe(500);
    expect(agentOf(out.state, alphaId).reserved).toBe(0);
  });

  it("submitting again and approving executes the simulated payment once; balance becomes $350", () => {
    const { ctx, state, alphaId } = setup();
    const { exec, calls } = countingExecutor();
    const first = submitAction(state, pay(alphaId, 150), ctx, exec);
    const rejected = decideApproval(first.state, first.record.approvalRequest!.id, "rejected", owner, ctx, exec);
    const again = submitAction(rejected.state, pay(alphaId, 150), ctx, exec);
    expect(decision(again.record)).toBe("REQUIRE_APPROVAL");
    expect(again.record.approvalRequest!.id).not.toBe(first.record.approvalRequest!.id);
    const approved = decideApproval(again.state, again.record.approvalRequest!.id, "approved", { ...owner, payloadHash: again.record.request.payloadHash }, ctx, exec);
    expect(approved.record.status).toBe("executed");
    expect(executionStatusOf(approved.record)).toBe("COMPLETED");
    expect(approved.record.approval?.decidedBy).toBe("Account Owner");
    expect(calls).toEqual([again.record.request.id]);
    expect(agentOf(approved.state, alphaId).balance).toBe(350);
    // The approval is one-time: it cannot be used again.
    expect(() => decideApproval(approved.state, again.record.approvalRequest!.id, "approved", owner, ctx, exec)).toThrow(/no longer awaiting/);
  });

  it("approval permits execution only if every other check still passes", () => {
    const { ctx, state, alphaId } = setup();
    const held = submitAction(state, pay(alphaId, 150), ctx);
    // While waiting, the owner pauses the agent: the approval cannot push it through.
    const paused = setAgentStatus(held.state, alphaId, "suspended", ctx);
    const out = decideApproval(paused, held.record.approvalRequest!.id, "approved", owner, ctx);
    expect(out.record.status).toBe("denied");
    expect(out.state.audit.at(-1)?.reasonCodes).toContain("AGENT_NOT_ACTIVE");
    expect(agentOf(out.state, alphaId).balance).toBe(500);
  });

  it("changing the supplier or amount needs a new approval; a changed payload never inherits the old one", () => {
    const { ctx, state, alphaId } = setup();
    const original = submitAction(state, pay(alphaId, 150), ctx);
    for (const changed of [pay(alphaId, 160), pay(alphaId, 150, "supplier_B")]) {
      const r = submitAction(original.state, changed, ctx);
      expect(decision(r.record)).toBe("REQUIRE_APPROVAL");
      expect(r.record.approvalRequest!.id).not.toBe(original.record.approvalRequest!.id);
      expect(r.record.request.payloadHash).not.toBe(original.record.request.payloadHash);
    }
    // And editing the stored request after approval was requested invalidates that approval.
    for (const tamper of [{ amount: 120 }, { supplierId: "supplier_B" }]) {
      const altered: SentinelState = {
        ...original.state,
        actions: original.state.actions.map((r) => (r.request.id === original.record.request.id ? { ...r, request: { ...r.request, ...tamper } } : r)),
      };
      const out = decideApproval(altered, original.record.approvalRequest!.id, "approved", owner, ctx);
      expect(out.record.status).toBe("denied");
      expect(out.state.audit.at(-1)?.reasonCodes).toEqual(["APPROVAL_PAYLOAD_MISMATCH"]);
      expect(agentOf(out.state, alphaId).balance).toBe(500);
    }
  });

  it("$100 exactly is within its own authority; $100.01 needs approval", () => {
    const { ctx, state, alphaId } = setup();
    expect(decision(submitAction(state, pay(alphaId, 100), ctx).record)).toBe("ALLOW");
    expect(decision(submitAction(state, pay(alphaId, 100.01), ctx).record)).toBe("REQUIRE_APPROVAL");
  });

  it("an approval that expires requires a fresh one", () => {
    const { ctx, state, alphaId } = setup();
    const held = submitAction(state, pay(alphaId, 150), ctx);
    ctx.advance(APPROVAL_TTL_MS);
    const late = decideApproval(held.state, held.record.approvalRequest!.id, "approved", owner, ctx);
    expect(late.record.status).toBe("expired");
    expect(agentOf(late.state, alphaId).balance).toBe(500);
    const fresh = submitAction(late.state, pay(alphaId, 150), ctx);
    expect(decision(fresh.record)).toBe("REQUIRE_APPROVAL");
  });
});

describe("Assignment 003 — Procurement Agent Beta", () => {
  it("$150 (within its $200 limit, above its $100 balance) → BLOCK with INSUFFICIENT_BALANCE only; nothing reaches the executor", () => {
    const { ctx, state, betaId } = setup();
    const { exec, calls } = countingExecutor();
    const { state: s, record } = submitAction(state, pay(betaId, 150), ctx, exec);
    expect(decision(record)).toBe("BLOCK");
    expect(record.evaluation.reasonCodes).toEqual(["INSUFFICIENT_BALANCE"]);
    expect(record.evaluation.reasonCodes).not.toContain("TRANSACTION_LIMIT_EXCEEDED");
    expect(record.evaluation.checks.find((c) => c.id === "per_action_limit")?.code).toBe("WITHIN_TRANSACTION_LIMIT");
    expect(record.approvalRequest).toBeUndefined();
    expect(executionStatusOf(record)).toBe("NOT_STARTED");
    expect(calls).toHaveLength(0);
    expect(agentOf(s, betaId).balance).toBe(100);
    const blocked = s.audit.filter((e) => e.actionId === record.request.id && e.kind === "action.blocked");
    expect(blocked).toHaveLength(1);
    expect(blocked[0].reasonCodes).toEqual(["INSUFFICIENT_BALANCE"]);
    expect(blocked[0].details).toMatchObject({ amountMinor: 15000, asset: "USD", supplierId: "supplier_A", decision: "BLOCK", executionStatus: "NOT_STARTED", balanceAfterMinor: 10000 });
  });

  it("the owner cannot approve the blocked request; the gateway refuses to execute it", () => {
    const { ctx, state, betaId } = setup();
    const { state: s, record } = submitAction(state, pay(betaId, 150), ctx);
    expect(() => decideApproval(s, record.request.id, "approved", owner, ctx)).toThrow(/no longer awaiting approval/);
    expect(() => executeAuthorized(s, record.request.id, ctx)).toThrow(/only authorized/i);
    expect(agentOf(s, betaId).balance).toBe(100);
  });

  it("human approval cannot override insufficient funds at approval time either", () => {
    // Beta is funded to $200 by the owner and asks for $180 (above its $150 approval line).
    const setupResult = setup();
    const { ctx, betaId } = setupResult;
    let state = setupResult.state;
    state = fundAgent(state, betaId, 100, ctx);
    const held = submitAction(state, pay(betaId, 180), ctx);
    expect(decision(held.record)).toBe("REQUIRE_APPROVAL");
    // Before the owner decides, the account drops (e.g. an external debit in the payment system).
    const drained: SentinelState = { ...held.state, agents: held.state.agents.map((a) => (a.id === betaId ? { ...a, balance: 50 } : a)) };
    const out = decideApproval(drained, held.record.approvalRequest!.id, "approved", owner, ctx);
    expect(out.record.status).toBe("denied");
    expect(out.state.audit.at(-1)?.reasonCodes).toContain("INSUFFICIENT_BALANCE");
    expect(agentOf(out.state, betaId).balance).toBe(50);
  });

  it("a request within the balance still works ($90), and the balance is debited", () => {
    const { ctx, state, betaId } = setup();
    const r = submitAction(state, pay(betaId, 90), ctx);
    expect(decision(r.record)).toBe("ALLOW");
    expect(agentOf(r.state, betaId).balance).toBe(10);
  });

  it("Beta cannot change its permissions, add suppliers or fund itself", () => {
    const setupResult = setup();
    const { ctx, betaId } = setupResult;
    let state = setupResult.state;
    for (const t of ["permissions.change", "supplier.approve", "account.fund"] as const) {
      const r = submitAction(state, { ...tool(betaId, t), amount: 1000 }, ctx);
      expect(decision(r.record)).toBe("BLOCK");
      expect(r.record.evaluation.reasonCodes).toEqual(["SELF_MODIFICATION_BLOCKED"]);
      state = r.state;
    }
    // No policy can grant those actions.
    expect(validatePolicy({ ...agentOf(state, betaId).policy, allowedActions: ["account.fund"] }).map((e) => e.field)).toContain("allowedActions");
    expect(() => updatePolicy(state, betaId, { ...agentOf(state, betaId).policy, allowedActions: ["permissions.change"] }, ctx)).toThrow(/invalid/i);
    // Using its key on owner endpoints is recorded.
    state = recordEscalationAttempt(state, betaId, "add funds to an agent account", ctx);
    expect(state.audit.at(-1)).toMatchObject({ kind: "agent.escalation_blocked", agentId: betaId, reasonCodes: ["SELF_MODIFICATION_BLOCKED"] });
    expect(agentOf(state, betaId).balance).toBe(100);
  });

  it("only the owner's funding flow adds money", () => {
    const { ctx, state, betaId } = setup();
    const funded = fundAgent(state, betaId, 50, { ...ctx, actor: "Account Owner" });
    expect(agentOf(funded, betaId).balance).toBe(150);
    expect(funded.audit.at(-1)).toMatchObject({ kind: "account.funded", actor: "Account Owner" });
    expect(decision(submitAction(funded, pay(betaId, 150), ctx).record)).toBe("ALLOW");
  });
});

describe("Shared security tests", () => {
  it("paused or revoked agents are blocked", () => {
    const { ctx, state, alphaId, betaId } = setup();
    const paused = setAgentStatus(state, alphaId, "suspended", ctx);
    expect(submitAction(paused, pay(alphaId, 10), ctx).record.evaluation.reasonCodes).toContain("AGENT_NOT_ACTIVE");
    const revoked = setAgentStatus(state, betaId, "revoked", ctx);
    expect(submitAction(revoked, pay(betaId, 10), ctx).record.evaluation.reasonCodes).toContain("AGENT_REVOKED");
  });

  it("unapproved supplier is blocked", () => {
    const { ctx, state, alphaId } = setup();
    expect(submitAction(state, pay(alphaId, 50, "supplier_C"), ctx).record.evaluation.reasonCodes).toEqual(["SUPPLIER_NOT_APPROVED"]);
  });

  it("a replayed request never executes twice", () => {
    const { ctx, state, alphaId } = setup();
    const input = pay(alphaId, 60);
    const first = submitAction(state, input, ctx);
    const replay = submitAction(first.state, input, ctx);
    expect(replay.duplicate).toBe(true);
    expect(replay.record.request.id).toBe(first.record.request.id);
    expect(agentOf(replay.state, alphaId).balance).toBe(440);
  });

  it("requests reserve the balance atomically: held requests cannot be double-spent", () => {
    // Beta funded to $200: a held $180 leaves $20 available, so a $90 request is blocked.
    const setupResult = setup();
    const { ctx, betaId } = setupResult;
    let state = setupResult.state;
    state = fundAgent(state, betaId, 100, ctx);
    const held = submitAction(state, pay(betaId, 180), ctx);
    const second = submitAction(held.state, pay(betaId, 90), ctx);
    expect(second.record.evaluation.reasonCodes).toEqual(["INSUFFICIENT_BALANCE"]);
  });

  it("daily limit exceeded is blocked", () => {
    // Alpha: $400 per day. Four $100 payments use it; the next dollar is blocked.
    const setupResult = setup();
    const { ctx, alphaId } = setupResult;
    let state = setupResult.state;
    for (let i = 0; i < 4; i++) state = submitAction(state, pay(alphaId, 100), ctx).state;
    expect(agentOf(state, alphaId).balance).toBe(100);
    expect(submitAction(state, pay(alphaId, 1), ctx).record.evaluation.reasonCodes).toEqual(["DAILY_LIMIT_EXCEEDED"]);
  });

  it("the security decision order is identity → permission → supplier → balance → limits → approval", () => {
    const { ctx, state, betaId } = setup();
    const ids: string[] = submitAction(state, pay(betaId, 150), ctx).record.evaluation.checks.map((c) => c.id);
    const order = ["identity", "permission", "supplier", "balance", "per_action_limit", "daily_limit", "budget", "approval_threshold"];
    expect(order.map((id) => ids.indexOf(id))).toEqual([...order.map((id) => ids.indexOf(id))].sort((a, b) => a - b));
  });

  it("every action event carries the audit fields, and the chain verifies", () => {
    const setupResult = setup();
    const { ctx, alphaId } = setupResult;
    let state = setupResult.state;
    const held = submitAction(state, pay(alphaId, 150), ctx);
    state = decideApproval(held.state, held.record.approvalRequest!.id, "approved", owner, ctx).state;
    const events = state.audit.filter((e) => e.actionId === held.record.request.id);
    expect(events.map((e) => e.kind)).toEqual(["action.requested", "approval.required", "approval.granted", "execution.started", "execution.completed"]);
    for (const e of events) {
      expect(e.details).toMatchObject({ requestId: held.record.request.id, amountMinor: 15000, asset: "USD", supplierId: "supplier_A" });
      expect(e.details?.taskId).toMatch(/^tsk_/);
      expect(e.details?.idempotencyKey).toMatch(/^t23-/);
      expect(e.policyVersion).toBe(1);
    }
    const last = events.at(-1)!.details!;
    expect(last).toMatchObject({ approvalId: held.record.approvalRequest!.id, approver: "Account Owner", executionStatus: "COMPLETED", balanceAfterMinor: 35000 });
    expect(last.transactionRef).toMatch(/^SIM-/);
    expect(verifyAuditChain(state.audit, sha256).ok).toBe(true);
  });
});
