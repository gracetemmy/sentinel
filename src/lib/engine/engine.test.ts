import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  anchorAgent,
  completeExecution,
  createAgent,
  createDemoState,
  createSeedState,
  decideApproval,
  evaluate,
  failExecution,
  markChainStatus,
  markVaultRevoked,
  verifyAuditChain,
  FirewallError,
  policyBands,
  returnToApprovalQueue,
  setAgentStatus,
  submitAction,
  updatePolicy,
  validatePolicy,
  type Ctx,
  type SentinelState,
} from "./index";

function makeCtx(start = new Date("2026-06-01T12:00:00Z")): Ctx & { advance: (ms: number) => void } {
  let n = 0;
  const ctx = {
    now: start,
    newId: () => `id-${++n}-0000-0000`,
    hash: (x: string) => createHash("sha256").update(x).digest("hex"),
    advance(ms: number) {
      ctx.now = new Date(ctx.now.getTime() + ms);
    },
  };
  return ctx;
}

let k = 0;
const issueKey = () => ({ key: `sk_test_${++k}`, keyPrefix: `sk_test_${k}`, keyCreatedAt: "2026-06-01T00:00:00Z" });

function seeded() {
  const ctx = makeCtx();
  const { state } = createSeedState(ctx, issueKey);
  const procurement = state.agents.find((a) => a.name === "Procurement Agent")!;
  const freight = state.agents.find((a) => a.name === "Freight Payments Agent")!;
  const settlement = state.agents.find((a) => a.name === "Sui Settlement Agent")!;
  return { ctx, state, procurement, freight, settlement };
}

const agentOf = (s: SentinelState, id: string) => s.agents.find((a) => a.id === id)!;
const buy = (agentId: string, supplierId: string, amount: number) =>
  ({ agentId, channel: "console" as const, type: "purchase.request" as const, supplierId, amount, description: "" });

describe("policy evaluation", () => {
  it("allows a compliant purchase and executes it (simulated)", () => {
    const { ctx, state, procurement } = seeded();
    const { state: s, record } = submitAction(state, buy(procurement.id, "sup_bluefield", 240), ctx);
    expect(record.status).toBe("executed");
    expect(record.execution?.simulated).toBe(true);
    expect(agentOf(s, procurement.id).spent).toBe(240);
  });

  it("holds every amount between the approval threshold and the single-action limit", () => {
    const { ctx, state, procurement } = seeded();
    for (const amount of [1000, 1001, 1500, 2499, 2500]) {
      const { record } = submitAction(state, buy(procurement.id, "sup_orbit", amount), ctx);
      expect(record.status, `amount ${amount}`).toBe("pending_approval");
    }
  });

  it("explains a budget denial, including amounts reserved by pending approvals", () => {
    const { ctx, state, procurement } = seeded();
    let s = updatePolicy(state, procurement.id, { ...procurement.policy, budget: 3000 }, ctx);
    s = submitAction(s, buy(procurement.id, "sup_orbit", 2200), ctx).state; // held, reserves 2200
    const { record } = submitAction(s, buy(procurement.id, "sup_orbit", 1500), ctx);
    expect(record.status).toBe("denied");
    const budget = record.evaluation.checks.find((c) => c.id === "budget")!;
    expect(budget.status).toBe("fail");
    expect(budget.detail).toMatch(/reserved by requests awaiting approval/);
    expect(policyBands(agentOf(s, procurement.id))).toMatchObject({ hardCap: 800, capBy: "budget" });
  });

  it("denies an unapproved supplier", () => {
    const { ctx, state, procurement } = seeded();
    const { record } = submitAction(state, buy(procurement.id, "sup_quickparts", 198), ctx);
    expect(record.evaluation.checks.find((c) => c.id === "supplier")?.status).toBe("fail");
  });

  it("denies above the single-action limit", () => {
    const { ctx, state, procurement } = seeded();
    const { record } = submitAction(state, buy(procurement.id, "sup_orbit", 3600), ctx);
    expect(record.evaluation.checks.find((c) => c.id === "per_action_limit")?.status).toBe("fail");
  });

  it("denies actions outside the agent's permissions", () => {
    const { ctx, state, procurement } = seeded();
    const { record } = submitAction(state, { ...buy(procurement.id, "sup_orbit", 50), type: "payment.initiate" }, ctx);
    expect(record.evaluation.checks.find((c) => c.id === "permission")?.status).toBe("fail");
  });

  it("denies unknown and suspended agents, and expired authority", () => {
    const { ctx, state, procurement, freight } = seeded();
    expect(submitAction(state, buy("agt_nope", "sup_orbit", 5), ctx).record.status).toBe("denied");
    const s = setAgentStatus(state, procurement.id, "suspended", ctx);
    expect(submitAction(s, buy(procurement.id, "sup_bluefield", 5), ctx).record.status).toBe("denied");
    ctx.advance(15 * 24 * 3600 * 1000);
    const r = submitAction(state, { ...buy(freight.id, "sup_kestrel", 100), type: "payment.initiate", channel: "api" }, ctx);
    expect(r.record.evaluation.checks.find((c) => c.id === "authority_window")?.status).toBe("fail");
  });

  it("rejects invalid amounts", () => {
    const { state, procurement, ctx } = seeded();
    const req = { ...buy(procurement.id, "sup_arcline", -5), id: "x", createdAt: "" };
    expect(evaluate(procurement, req, state.suppliers, ctx.now).decision).toBe("deny");
  });
});

describe("agent identity and channels", () => {
  it("only accepts an external agent's requests through the API", () => {
    const { ctx, state, freight } = seeded();
    const viaConsole = submitAction(state, { ...buy(freight.id, "sup_kestrel", 100), type: "payment.initiate" }, ctx);
    expect(viaConsole.record.status).toBe("denied");
    expect(viaConsole.record.evaluation.checks[0]).toMatchObject({ id: "identity", status: "fail" });
    const viaApi = submitAction(state, { ...buy(freight.id, "sup_kestrel", 100), type: "payment.initiate", channel: "api" }, ctx);
    expect(viaApi.record.status).toBe("executed");
  });

  it("refuses API requests for dashboard agents", () => {
    const { ctx, state, procurement } = seeded();
    const { record } = submitAction(state, { ...buy(procurement.id, "sup_bluefield", 100), channel: "api" }, ctx);
    expect(record.status).toBe("denied");
  });

  it("requires an API key to register an external agent", () => {
    const { ctx, state, procurement } = seeded();
    expect(() =>
      createAgent(state, { name: "X", description: "", source: "external", policy: procurement.policy }, ctx),
    ).toThrow(FirewallError);
  });
});

describe("approval flow", () => {
  function held() {
    const base = seeded();
    const { state, record } = submitAction(base.state, buy(base.procurement.id, "sup_orbit", 1840), base.ctx);
    return { ...base, state, actionId: record.request.id };
  }

  it("executes on approval and moves reserved to spent", () => {
    const { ctx, state, actionId, procurement } = held();
    const { state: s, record } = decideApproval(state, actionId, "approved", { name: "Ada", note: "ok" }, ctx);
    expect(record.status).toBe("executed");
    expect(record.approval?.verifiedBy).toBe("passcode");
    expect(agentOf(s, procurement.id)).toMatchObject({ reserved: 0, spent: 1840 });
  });

  it("releases the reservation on rejection", () => {
    const { ctx, state, actionId, procurement } = held();
    const { state: s, record } = decideApproval(state, actionId, "rejected", { name: "Ada", note: "" }, ctx);
    expect(record.status).toBe("rejected");
    expect(agentOf(s, procurement.id)).toMatchObject({ reserved: 0, spent: 0 });
  });

  it("re-checks policy at approval time", () => {
    const { ctx, state, actionId, procurement } = held();
    const s1 = updatePolicy(state, procurement.id, { ...procurement.policy, approvedSupplierIds: ["sup_arcline"] }, ctx);
    const { record, state: s2 } = decideApproval(s1, actionId, "approved", { name: "Ada", note: "" }, ctx);
    expect(record.status).toBe("denied");
    expect(agentOf(s2, procurement.id)).toMatchObject({ reserved: 0, spent: 0 });
  });

  it("refuses to decide twice or without a reviewer", () => {
    const { ctx, state, actionId } = held();
    expect(() => decideApproval(state, actionId, "approved", { name: " ", note: "" }, ctx)).toThrow(FirewallError);
    const { state: s } = decideApproval(state, actionId, "rejected", { name: "Ada", note: "" }, ctx);
    expect(() => decideApproval(s, actionId, "approved", { name: "Ada", note: "" }, ctx)).toThrow(FirewallError);
  });
});

describe("Sui-anchored agents", () => {
  const chain = {
    network: "testnet" as const,
    packageId: "0xpkg",
    vaultId: "0xvault",
    owner: "0xowner",
    operator: "0xop",
    createdDigest: "D1",
    funded: 5,
  };

  function anchored() {
    const base = seeded();
    const state = anchorAgent(base.state, base.settlement.id, chain, base.ctx);
    return { ...base, state };
  }

  it("requires SUI as the policy currency", () => {
    const { ctx, state, procurement } = seeded();
    expect(() => anchorAgent(state, procurement.id, chain, ctx)).toThrow(/SUI/);
  });

  it("hands allowed payments to the vault and settles them with the transaction digest", () => {
    const { ctx, state, settlement } = anchored();
    const r = submitAction(state, buy(settlement.id, "sup_arcline", 0.5), ctx);
    expect(r.record.status).toBe("executing");
    expect(agentOf(r.state, settlement.id).reserved).toBe(0.5);
    const done = completeExecution(r.state, r.record.request.id, { network: "testnet", digest: "TX1", signer: "operator" }, ctx);
    expect(done.record).toMatchObject({ status: "executed", execution: { simulated: false, reference: "TX1" } });
    expect(agentOf(done.state, settlement.id)).toMatchObject({ reserved: 0, spent: 0.5 });
  });

  it("releases the budget when on-chain execution fails", () => {
    const { ctx, state, settlement } = anchored();
    const r = submitAction(state, buy(settlement.id, "sup_arcline", 0.5), ctx);
    const s = failExecution(r.state, r.record.request.id, "MoveAbort", ctx);
    expect(s.actions[0].status).toBe("failed");
    expect(agentOf(s, settlement.id)).toMatchObject({ reserved: 0, spent: 0 });
  });

  it("needs the owner's wallet after approval, and can return to the queue", () => {
    const { ctx, state, settlement } = anchored();
    const held = submitAction(state, buy(settlement.id, "sup_arcline", 1.5), ctx);
    const id = held.record.request.id;
    const approved = decideApproval(held.state, id, "approved", { name: "Ada", note: "" }, ctx);
    expect(approved.record).toMatchObject({ status: "executing", approval: { verifiedBy: "passcode+wallet" } });
    expect(agentOf(approved.state, settlement.id).reserved).toBe(1.5);
    const back = returnToApprovalQueue(approved.state, id, ctx);
    expect(back.actions[0].status).toBe("pending_approval");
    const done = completeExecution(approved.state, id, { network: "testnet", digest: "TX2", signer: "owner" }, ctx);
    expect(agentOf(done.state, settlement.id)).toMatchObject({ reserved: 0, spent: 1.5 });
  });

  it("locks vault-enforced limits from off-chain edits", () => {
    const { ctx, state, settlement } = anchored();
    expect(() => updatePolicy(state, settlement.id, { ...settlement.policy, budget: 50 }, ctx)).toThrow(/anchored/);
    expect(() => updatePolicy(state, settlement.id, { ...settlement.policy, approvalWhen: "above" }, ctx)).toThrow(/anchored/);
  });

  it("refuses to anchor when approval could lift the per-transaction limit (a hard limit on-chain)", () => {
    const { ctx, state, settlement } = seeded();
    const soft = updatePolicy(state, settlement.id, { ...settlement.policy, overLimit: "approval" }, ctx);
    expect(() => anchorAgent(soft, settlement.id, chain, ctx)).toThrow(/hard limit/);
  });

  it("records an approved on-chain payment with the approval transaction and approver", () => {
    const { ctx, state, settlement } = anchored();
    const held = submitAction(state, buy(settlement.id, "sup_arcline", 1.5), ctx);
    const id = held.record.request.id;
    const approved = decideApproval(held.state, id, "approved", { name: "Ada", note: "" }, ctx);
    const done = completeExecution(approved.state, id, { network: "testnet", digest: "TX3", signer: "agent", approvalDigest: "APR1", approvedBy: "0xowner" }, ctx);
    expect(done.record.execution?.chain).toMatchObject({ signer: "agent", approvalDigest: "APR1", approvedBy: "0xowner" });
    expect(done.state.audit.some((e) => e.kind === "approval.granted" && /APR1/.test(e.summary))).toBe(true);
    expect(verifyAuditChain(done.state.audit, (x: string) => createHash("sha256").update(x).digest("hex")).ok).toBe(true);
  });

  it("tracks pause, resume and revoke on-chain; revocation is final", () => {
    const { ctx, state, settlement } = anchored();
    const paused = markChainStatus(state, settlement.id, "paused", "P1", ctx);
    expect(agentOf(paused, settlement.id).chain).toMatchObject({ status: "paused", statusDigest: "P1" });
    expect(paused.audit.at(-1)?.kind).toBe("agent.chain_status");
    const resumed = markChainStatus(paused, settlement.id, "active", "R1", ctx);
    expect(agentOf(resumed, settlement.id).chain?.status).toBe("active");
    const revoked = markVaultRevoked(resumed, settlement.id, "X1", ctx);
    expect(agentOf(revoked, settlement.id).chain).toMatchObject({ status: "revoked", revokedDigest: "X1" });
    expect(() => markChainStatus(revoked, settlement.id, "active", "R2", ctx)).toThrow(/permanent/);
  });
});

describe("validation, audit and demo data", () => {
  it("rejects an approval threshold above the single-action limit", () => {
    const { procurement } = seeded();
    const errors = validatePolicy({ ...procurement.policy, approvalThreshold: 3000 });
    expect(errors.map((e) => e.field)).toContain("approvalThreshold");
  });

  it("records ordered, unique audit sequence numbers", () => {
    const { ctx, state, procurement } = seeded();
    const { state: s } = submitAction(state, buy(procurement.id, "sup_bluefield", 240), ctx);
    expect(s.audit.map((e) => e.kind).slice(-3)).toEqual(["action.allowed", "execution.started", "execution.completed"]);
    const seqs = s.audit.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  it("generates two weeks of consistent demo history", () => {
    const ctx = makeCtx(new Date("2026-12-18T12:00:00Z"));
    const { state, keys } = createDemoState(ctx, issueKey);
    expect(keys).toHaveLength(4);
    expect(state.actions.length).toBeGreaterThan(30);
    const statuses = new Set(state.actions.map((a) => a.status));
    for (const s of ["executed", "denied", "pending_approval", "rejected"]) expect(statuses.has(s as never)).toBe(true);
    for (const a of state.agents) {
      const spent = state.actions
        .filter((r) => r.request.agentId === a.id && r.status === "executed")
        .reduce((n, r) => n + (r.request.type === "supplier.research" ? 0 : (r.request.amount ?? 0)), 0);
      expect(a.spent).toBeCloseTo(spent);
      expect(a.spent + a.reserved).toBeLessThanOrEqual(a.policy.budget);
    }
  });
});
