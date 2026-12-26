import { addMoney, isExactAmount, subMoney, toMinor } from "./money";
import { canonicalPayload, evaluate, formatMoney, resolveTask, validatePolicy, type PolicyValidationError } from "./policy";
import {
  GRANTABLE_ACTIONS,
  actionLabel,
  actionSpends,
  type ActionRecord,
  type ActionRequest,
  type ActionRequestInput,
  type Agent,
  type AgentSource,
  type AuditDetails,
  type AuditEvent,
  type AuditKind,
  type ChainExecution,
  type ChainLink,
  type ExecutionStatus,
  type Integration,
  type Policy,
  type ReasonCode,
  type RequestChannel,
  type SentinelState,
  type Task,
} from "./types";

/**
 * The Action Firewall: every state change goes through these pure functions.
 * They take the current state and return a new one, never mutating input.
 * The API gateway calls them inside a database transaction (BEGIN IMMEDIATE),
 * so two concurrent requests can never both spend the same remaining budget.
 *
 * The AI proposes. SENTINEL authorizes. A controlled executor performs.
 * The audit trail records what actually happened.
 */

export interface Ctx {
  now: Date;
  newId: () => string;
  /** SHA-256 (hex) used for payload binding and the audit hash chain. */
  hash: (input: string) => string;
  /** Who caused the change (user name or agent id), recorded in the audit log. */
  actor?: string;
}

export class FirewallError extends Error {
  constructor(
    message: string,
    public readonly errors: PolicyValidationError[] = [],
    public readonly status = 400,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "FirewallError";
  }
}

/** How long a held action waits for a human before its approval request expires. */
export const APPROVAL_TTL_MS = 72 * 60 * 60 * 1000;

/* ------------------------------------------------------------------ */
/* Audit: append-only, hash-chained                                   */
/* ------------------------------------------------------------------ */

type Draft = Omit<AuditEvent, "seq" | "prevHash" | "hash">;

function ev(
  ctx: Ctx,
  kind: AuditKind,
  summary: string,
  refs: { agentId?: string; actionId?: string; policyVersion?: number; reasonCodes?: ReasonCode[] } = {},
): Draft {
  return { id: ctx.newId(), at: ctx.now.toISOString(), kind, summary, actor: ctx.actor, ...refs };
}

/** Exactly the fields covered by an event's hash, in a fixed order. */
export function auditHashInput(e: Omit<AuditEvent, "hash">): string {
  return JSON.stringify([
    e.seq,
    e.id,
    e.at,
    e.kind,
    e.agentId ?? null,
    e.actionId ?? null,
    e.actor ?? null,
    e.summary,
    e.policyVersion ?? null,
    e.reasonCodes ?? null,
    e.prevHash,
    // Appended only when present, so events written before details existed keep their hashes.
    ...(e.details ? [e.details] : []),
  ]);
}

const DECISION_LABEL = { allow: "ALLOW", require_approval: "REQUIRE_APPROVAL", deny: "BLOCK" } as const;

/** The structured fields the audit trail records for every action event. */
export function auditDetailsOf(r: ActionRecord, agent: Agent | undefined): AuditDetails {
  const cur = agent?.policy.currency ?? "USD";
  const spends = actionSpends(r.request.type);
  return {
    requestId: r.request.id,
    taskId: r.request.taskId ?? null,
    actionType: r.request.type,
    amountMinor: spends && typeof r.request.amount === "number" ? toMinor(r.request.amount, cur) : null,
    asset: cur,
    supplierId: r.request.supplierId ?? null,
    decision: DECISION_LABEL[r.evaluation.decision],
    approvalId: r.approvalRequest?.id ?? null,
    approver: r.approval?.decidedBy ?? null,
    executionStatus: executionStatusOf(r),
    transactionRef: r.execution?.reference ?? null,
    idempotencyKey: r.request.idempotencyKey ?? null,
    balanceAfterMinor: agent?.balance === undefined ? null : toMinor(agent.balance, cur),
  };
}

/**
 * Appends events to the chain. When the events belong to an action, pass the
 * action record as it is after the change and the agent as it is after the
 * change: each event about that action gets a snapshot of its details.
 */
function withAudit(state: SentinelState, drafts: Draft[], ctx: Ctx, record?: ActionRecord, agent?: Agent): AuditEvent[] {
  const out = [...state.audit];
  const details = record ? auditDetailsOf(record, agent ?? state.agents.find((a) => a.id === record.request.agentId)) : undefined;
  for (const raw of drafts) {
    const d = details && raw.actionId === record!.request.id ? { ...raw, details } : raw;
    const last = out.at(-1);
    const base = { ...d, seq: (last?.seq ?? 0) + 1, prevHash: last?.hash ?? "genesis" };
    out.push({ ...base, hash: ctx.hash(auditHashInput(base)) });
  }
  return out;
}

/** Recomputes the chain. Any edited, reordered or removed event is reported. */
export function verifyAuditChain(audit: AuditEvent[], hash: (s: string) => string): { ok: true; length: number } | { ok: false; brokenAt: number } {
  let prev = "genesis";
  for (let i = 0; i < audit.length; i++) {
    const e = audit[i];
    const { hash: stored, ...rest } = e;
    if (e.prevHash !== prev || hash(auditHashInput(rest)) !== stored) return { ok: false, brokenAt: e.seq };
    prev = stored;
  }
  return { ok: true, length: audit.length };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function replaceAgent(agents: Agent[], agent: Agent): Agent[] {
  return agents.map((a) => (a.id === agent.id ? agent : a));
}

function replaceAction(actions: ActionRecord[], record: ActionRecord): ActionRecord[] {
  return actions.map((r) => (r.request.id === record.request.id ? record : r));
}

function requireAgent(state: SentinelState, agentId: string): Agent {
  const agent = state.agents.find((a) => a.id === agentId);
  if (!agent) throw new FirewallError("Agent not found.", [], 404, "UNKNOWN_AGENT");
  return agent;
}

function shortId(ctx: Ctx, prefix: string) {
  return `${prefix}_${ctx.newId().replace(/-/g, "").slice(0, 12)}`;
}

const amountOf = (r: ActionRequest) => (actionSpends(r.type) ? (r.amount ?? 0) : 0);

function reserve(agent: Agent, amount: number): Agent {
  return { ...agent, reserved: addMoney(agent.reserved, amount, agent.policy.currency) };
}
function release(agent: Agent, amount: number): Agent {
  return { ...agent, reserved: subMoney(agent.reserved, amount, agent.policy.currency) };
}
/** Executed: the reservation becomes spend, and the account (if any) is debited. */
function settle(agent: Agent, held: number, amount: number): Agent {
  const cur = agent.policy.currency;
  return {
    ...release(agent, held),
    spent: addMoney(agent.spent, amount, cur),
    ...(agent.balance === undefined ? {} : { balance: subMoney(agent.balance, amount, cur) }),
  };
}
/** What this action is holding against the budget (records from before schema 3 fall back to the amount). */
const heldBy = (r: ActionRecord) => r.reservedAmount ?? amountOf(r.request);

function payloadHashOf(r: Pick<ActionRequest, "agentId" | "type" | "supplierId" | "amount" | "taskId">, state: SentinelState, currency: string, ctx: Ctx) {
  return ctx.hash(canonicalPayload(r, state.suppliers, currency));
}

/** Execution status, kept separate from the authorization decision. */
export function executionStatusOf(r: ActionRecord): ExecutionStatus {
  if (r.status === "executed") return "COMPLETED";
  if (r.status === "failed") return "FAILED";
  if (r.status === "executing") return "PENDING";
  return "NOT_STARTED";
}

/** Placeholder limits for an agent registered before its policy is created. It cannot act (policyVersion 0). */
function placeholderPolicy(ctx: Ctx): Policy {
  return {
    currency: "USD",
    budget: 1,
    perActionLimit: 1,
    approvalThreshold: 1,
    approvedSupplierIds: [],
    allowedActions: ["supplier.research"],
    expiresAt: ctx.now.toISOString(),
  };
}

const copyPolicy = (p: Policy): Policy => ({ ...p, approvedSupplierIds: [...p.approvedSupplierIds], allowedActions: [...p.allowedActions] });

/* ------------------------------------------------------------------ */
/* Identity                                                            */
/* ------------------------------------------------------------------ */

export interface NewAgentInput {
  name: string;
  description: string;
  source: AgentSource;
  /** Omit to register the agent first and create its policy later (it cannot act until then). */
  policy?: Policy;
  /** The agent's task objective; defaults to its description. */
  objective?: string;
  /** Restrict the task to suppliers in these categories. */
  supplierCategories?: string[];
  /** Opens a simulated account with this balance (owner-authorized funding). */
  openingBalance?: number;
}

export function createAgent(
  state: SentinelState,
  input: NewAgentInput,
  ctx: Ctx,
  integration?: Pick<Integration, "keyPrefix" | "keyCreatedAt">,
): { state: SentinelState; agent: Agent } {
  const name = input.name.trim();
  const errors = input.policy ? validatePolicy(input.policy) : [];
  if (!name) errors.unshift({ field: "name", message: "Give the agent a name." });
  if (input.source === "external" && !integration) throw new FirewallError("External agents need an API key.");
  if (input.openingBalance !== undefined) {
    const cur = (input.policy ?? placeholderPolicy(ctx)).currency;
    if (!(input.openingBalance >= 0) || !isExactAmount(input.openingBalance, cur))
      errors.push({ field: "openingBalance", message: `Opening balance must be 0 or more, with at most the decimals ${cur} allows.` });
  }
  if (errors.length) throw new FirewallError("Agent could not be created.", errors);

  const id = shortId(ctx, "agt");
  const now = ctx.now.toISOString();
  const task: Task = {
    id: shortId(ctx, "tsk"),
    objective: (input.objective ?? input.description).trim().slice(0, 160) || "General work",
    actionTypes: GRANTABLE_ACTIONS.map((a) => a.id),
    ...(input.supplierCategories?.length ? { supplierCategories: [...input.supplierCategories] } : {}),
    status: "active",
  };
  const policy = input.policy ? copyPolicy(input.policy) : placeholderPolicy(ctx);
  const agent: Agent = {
    id,
    name,
    description: input.description.trim(),
    source: input.source,
    status: "active",
    createdAt: now,
    policy,
    policyVersion: input.policy ? 1 : 0,
    policyHistory: input.policy ? [{ version: 1, policy: copyPolicy(policy), createdAt: now, createdBy: ctx.actor }] : [],
    tasks: [task],
    spent: 0,
    reserved: 0,
    ...(input.openingBalance !== undefined ? { balance: input.openingBalance } : {}),
    ...(integration ? { integration: { ...integration, requestCount: 0 } } : {}),
  };
  const how = input.source === "external" ? "registered as an external agent and issued an API key" : "created in the dashboard";
  const drafts: Draft[] = [ev(ctx, "agent.created", `${agent.name} ${how}. Task: “${task.objective}”.`, { agentId: id })];
  if (input.openingBalance !== undefined) {
    drafts.push(
      ev(ctx, "account.funded", `Account opened for ${agent.name} with ${formatMoney(input.openingBalance, policy.currency)} (owner-authorized).`, {
        agentId: id,
      }),
    );
  }
  if (input.policy) {
    drafts.push(
      ev(ctx, "policy.created", `Policy v1 created for ${agent.name}: ${summarizePolicy(policy, state)}.`, { agentId: id, policyVersion: 1 }),
      ev(ctx, "policy.activated", `Policy v1 is now active for ${agent.name}.`, { agentId: id, policyVersion: 1 }),
    );
  }
  return { state: { ...state, agents: [...state.agents, agent], audit: withAudit(state, drafts, ctx) }, agent };
}

/** Pause (suspended), resume (active) or permanently revoke an agent. */
export function setAgentStatus(state: SentinelState, agentId: string, status: Agent["status"], ctx: Ctx): SentinelState {
  const agent = requireAgent(state, agentId);
  if (agent.status === status) return state;
  if (agent.status === "revoked") throw new FirewallError("This agent has been revoked. Revocation is permanent.", [], 409, "AGENT_REVOKED");
  const kind: AuditKind = status === "suspended" ? "agent.paused" : status === "revoked" ? "agent.revoked" : "agent.resumed";
  const text =
    status === "suspended"
      ? "paused — all actions will be blocked until it is resumed"
      : status === "revoked"
        ? "revoked — its authority is withdrawn permanently and every request will be blocked"
        : "resumed";
  const e = ev(ctx, kind, `${agent.name} ${text}.`, { agentId, policyVersion: agent.policyVersion });
  return { ...state, agents: replaceAgent(state.agents, { ...agent, status }), audit: withAudit(state, [e], ctx) };
}

export function rotateKey(state: SentinelState, agentId: string, key: Pick<Integration, "keyPrefix" | "keyCreatedAt">, ctx: Ctx): SentinelState {
  const agent = requireAgent(state, agentId);
  if (agent.source !== "external") throw new FirewallError("Only external agents use API keys.");
  if (agent.status === "revoked") throw new FirewallError("Revoked agents cannot get new keys.", [], 409, "AGENT_REVOKED");
  const integration: Integration = { ...agent.integration!, ...key };
  const e = ev(ctx, "agent.key_rotated", `API key for ${agent.name} rotated; the previous key stopped working.`, { agentId });
  return { ...state, agents: replaceAgent(state.agents, { ...agent, integration }), audit: withAudit(state, [e], ctx) };
}

/** Records that an external agent called the API (no audit event: the action itself is audited). */
export function touchIntegration(state: SentinelState, agentId: string, ctx: Ctx): SentinelState {
  const agent = requireAgent(state, agentId);
  if (!agent.integration) return state;
  const integration = { ...agent.integration, lastSeenAt: ctx.now.toISOString(), requestCount: agent.integration.requestCount + 1 };
  return { ...state, agents: replaceAgent(state.agents, { ...agent, integration }) };
}

/** Links an agent to its on-chain vault once the creation transaction has been verified. */
export function anchorAgent(state: SentinelState, agentId: string, chain: ChainLink, ctx: Ctx): SentinelState {
  const agent = requireAgent(state, agentId);
  if (agent.chain) throw new FirewallError("This agent is already anchored on Sui.");
  if (agent.policy.currency !== "SUI") throw new FirewallError("Set the policy currency to SUI before anchoring on Sui.");
  if (agent.spent > 0 || agent.reserved > 0) throw new FirewallError("Anchor agents before they spend, so on-chain and off-chain budgets match.");
  if (agent.policy.overLimit === "approval")
    throw new FirewallError("On Sui the per-payment limit is a hard limit that approval cannot lift. Set \"Above the per-transaction limit\" to Block first.");
  const e = ev(
    ctx,
    "agent.anchored",
    `${agent.name} anchored on Sui ${chain.network}: vault ${chain.vaultId.slice(0, 10)}… owned by ${chain.owner.slice(0, 10)}…, funded with ${chain.funded} SUI.`,
    { agentId, policyVersion: agent.policyVersion },
  );
  return { ...state, agents: replaceAgent(state.agents, { ...agent, chain }), audit: withAudit(state, [e], ctx) };
}

/**
 * Owner-authorized funding: adds funds to an agent's simulated account. The
 * caller (API) must have verified the owner. Agents can never call this.
 */
export function fundAgent(state: SentinelState, agentId: string, amount: number, ctx: Ctx): SentinelState {
  const agent = requireAgent(state, agentId);
  const cur = agent.policy.currency;
  if (agent.status === "revoked") throw new FirewallError("This agent has been revoked; its account cannot be funded.", [], 409, "AGENT_REVOKED");
  if (agent.chain) throw new FirewallError("This agent pays from its Sui vault. Top up the vault instead.", [], 409, "ON_CHAIN_ACCOUNT");
  if (!(amount > 0) || !isExactAmount(amount, cur))
    throw new FirewallError("Funding amount must be greater than 0.", [{ field: "amount", message: `A positive amount with at most the decimals ${cur} allows.` }]);
  const balance = addMoney(agent.balance ?? 0, amount, cur);
  const e = ev(ctx, "account.funded", `${formatMoney(amount, cur)} added to ${agent.name}'s account by the owner. Balance ${formatMoney(balance, cur)}.`, {
    agentId,
    policyVersion: agent.policyVersion,
  });
  return { ...state, agents: replaceAgent(state.agents, { ...agent, balance }), audit: withAudit(state, [e], ctx) };
}

/** Records that an agent's key was used against an owner-only endpoint. Nothing else changes. */
export function recordEscalationAttempt(state: SentinelState, agentId: string, attempted: string, ctx: Ctx): SentinelState {
  const agent = requireAgent(state, agentId);
  const e = ev(ctx, "agent.escalation_blocked", `${agent.name} tried to ${attempted} with its own API key. Refused: only the owner can do this.`, {
    agentId,
    policyVersion: agent.policyVersion,
    reasonCodes: ["SELF_MODIFICATION_BLOCKED"],
  });
  return { ...state, audit: withAudit(state, [e], ctx) };
}

/** Records that the owner locked the agent's Sui vault permanently (verified from the transaction). */
export function markVaultRevoked(state: SentinelState, agentId: string, digest: string, ctx: Ctx): SentinelState {
  const agent = requireAgent(state, agentId);
  if (!agent.chain) throw new FirewallError("This agent has no Sui vault.", [], 409);
  if (agent.chain.revokedDigest) return state;
  const e = ev(ctx, "agent.vault_revoked", `Vault ${agent.chain.vaultId.slice(0, 10)}… revoked on Sui ${agent.chain.network} by the owner's wallet (transaction ${digest}). It can never pay again.`, {
    agentId,
    policyVersion: agent.policyVersion,
  });
  const updated: Agent = { ...agent, chain: { ...agent.chain, revokedDigest: digest, status: "revoked", statusDigest: digest } };
  return { ...state, agents: replaceAgent(state.agents, updated), audit: withAudit(state, [e], ctx) };
}

/**
 * Records a pause or resume of the agent's on-chain identity, once the owner's
 * (or an administrator's) transaction has been verified. Revocation uses markVaultRevoked.
 */
export function markChainStatus(state: SentinelState, agentId: string, status: "active" | "paused", digest: string, ctx: Ctx): SentinelState {
  const agent = requireAgent(state, agentId);
  if (!agent.chain) throw new FirewallError("This agent has no Sui vault.", [], 409);
  if (agent.chain.status === "revoked") throw new FirewallError("This agent is revoked on Sui; that is permanent.", [], 409, "AGENT_REVOKED");
  if (agent.chain.statusDigest === digest) return state;
  const e = ev(
    ctx,
    "agent.chain_status",
    status === "paused"
      ? `${agent.name} paused on Sui ${agent.chain.network} (transaction ${digest}): the vault refuses every payment, including direct contract calls.`
      : `${agent.name} resumed on Sui ${agent.chain.network} (transaction ${digest}). Approvals that expired meanwhile stay expired.`,
    { agentId, policyVersion: agent.policyVersion },
  );
  const updated: Agent = { ...agent, chain: { ...agent.chain, status, statusDigest: digest } };
  return { ...state, agents: replaceAgent(state.agents, updated), audit: withAudit(state, [e], ctx) };
}

/* ------------------------------------------------------------------ */
/* Policy (versioned)                                                  */
/* ------------------------------------------------------------------ */

/** Creates the next policy version and activates it. Decisions record the version they applied. */
export function updatePolicy(state: SentinelState, agentId: string, policy: Policy, ctx: Ctx): SentinelState {
  const agent = requireAgent(state, agentId);
  if (agent.status === "revoked") throw new FirewallError("This agent has been revoked; its policy cannot change.", [], 409, "AGENT_REVOKED");
  const errors = validatePolicy(policy);
  if (errors.length) throw new FirewallError("Policy is invalid.", errors);
  if (agent.chain) {
    // On-chain limits live in the vault; the dashboard cannot silently diverge from them.
    const locked: (keyof Policy)[] = ["currency", "budget", "perActionLimit", "approvalThreshold", "approvalWhen", "overLimit", "dailyLimit", "expiresAt", "approvedSupplierIds"];
    if (locked.some((k) => JSON.stringify(agent.policy[k]) !== JSON.stringify(policy[k])))
      throw new FirewallError("This agent is anchored on Sui. Its limits, suppliers and expiry are enforced by the vault and cannot be changed here.");
  }
  if (agent.policyVersion > 0 && agent.policy.currency !== policy.currency && (agent.spent > 0 || agent.reserved > 0))
    throw new FirewallError("The currency cannot change after the agent has spent or reserved funds.", [{ field: "currency", message: "Currency is locked once spending has started." }]);

  const version = agent.policyVersion + 1;
  const first = agent.policyVersion === 0;
  const changes = first ? [summarizePolicy(policy, state)] : describePolicyChanges(agent.policy, policy, state);
  const next = copyPolicy(policy);
  const updated: Agent = {
    ...agent,
    policy: next,
    policyVersion: version,
    policyHistory: [...agent.policyHistory, { version, policy: copyPolicy(next), createdAt: ctx.now.toISOString(), createdBy: ctx.actor }],
  };
  const drafts = [
    ev(
      ctx,
      first ? "policy.created" : "policy.updated",
      `Policy v${version} ${first ? "created" : "saved"} for ${agent.name}${changes.length ? `: ${changes.join("; ")}` : ""}.`,
      { agentId, policyVersion: version },
    ),
    ev(ctx, "policy.activated", `Policy v${version} is now active for ${agent.name}.`, { agentId, policyVersion: version }),
  ];
  return { ...state, agents: replaceAgent(state.agents, updated), audit: withAudit(state, drafts, ctx) };
}

function summarizePolicy(p: Policy, state: SentinelState): string {
  const m = (n: number) => formatMoney(n, p.currency);
  const names = p.approvedSupplierIds.map((id) => state.suppliers.find((s) => s.id === id)?.name ?? id);
  return [
    `budget ${m(p.budget)}`,
    p.dailyLimit !== undefined ? `daily limit ${m(p.dailyLimit)}` : "no daily limit",
    `per-transaction limit ${m(p.perActionLimit)}${p.overLimit === "approval" ? " (owner approval above it)" : ""}`,
    `approval ${p.approvalWhen === "above" ? "above" : "at and above"} ${m(p.approvalThreshold)}`,
    `suppliers ${names.join(", ") || "none"}`,
    `expires ${new Date(p.expiresAt).toISOString().slice(0, 10)}`,
  ].join(", ");
}

function describePolicyChanges(a: Policy, b: Policy, state: SentinelState): string[] {
  const out: string[] = [];
  const m = (n: number) => formatMoney(n, b.currency);
  if (a.currency !== b.currency) out.push(`currency ${a.currency} → ${b.currency}`);
  if (a.budget !== b.budget) out.push(`budget ${m(a.budget)} → ${m(b.budget)}`);
  if (a.dailyLimit !== b.dailyLimit)
    out.push(`daily limit ${a.dailyLimit === undefined ? "none" : m(a.dailyLimit)} → ${b.dailyLimit === undefined ? "none" : m(b.dailyLimit)}`);
  if (a.perActionLimit !== b.perActionLimit) out.push(`single-action limit ${m(a.perActionLimit)} → ${m(b.perActionLimit)}`);
  if (a.approvalThreshold !== b.approvalThreshold) out.push(`approval threshold ${m(a.approvalThreshold)} → ${m(b.approvalThreshold)}`);
  if ((a.approvalWhen ?? "at_or_above") !== (b.approvalWhen ?? "at_or_above")) out.push(`approval ${b.approvalWhen === "above" ? "above" : "at and above"} the threshold`);
  if ((a.overLimit ?? "block") !== (b.overLimit ?? "block"))
    out.push(b.overLimit === "approval" ? "above the per-transaction limit: ask the owner" : "above the per-transaction limit: block");
  if (a.expiresAt !== b.expiresAt) out.push(`expiry → ${new Date(b.expiresAt).toUTCString()}`);
  const name = (id: string) => state.suppliers.find((s) => s.id === id)?.name ?? id;
  const added = b.approvedSupplierIds.filter((id) => !a.approvedSupplierIds.includes(id));
  const removed = a.approvedSupplierIds.filter((id) => !b.approvedSupplierIds.includes(id));
  if (added.length) out.push(`approved ${added.map(name).join(", ")}`);
  if (removed.length) out.push(`removed ${removed.map(name).join(", ")}`);
  const grant = b.allowedActions.filter((x) => !a.allowedActions.includes(x));
  const revoke = a.allowedActions.filter((x) => !b.allowedActions.includes(x));
  if (grant.length) out.push(`granted ${grant.map(actionLabel).join(", ")}`);
  if (revoke.length) out.push(`revoked ${revoke.map(actionLabel).join(", ")}`);
  return out;
}

/* ------------------------------------------------------------------ */
/* Execution gateway                                                   */
/* ------------------------------------------------------------------ */

/** The protected operation. The default is a deterministic mock; it is only ever called by the gateway below. */
export type Executor = (record: ActionRecord, ctx: Ctx) => { ok: true; reference: string } | { ok: false; error: string };

export const mockExecutor: Executor = (_record, ctx) => ({
  ok: true,
  reference: `SIM-${ctx.newId().replace(/-/g, "").slice(0, 10).toUpperCase()}`,
});

/** Is this record currently authorized to execute? The gateway never takes an agent's word for it. */
function authorization(record: ActionRecord, state: SentinelState, currency: string, ctx: Ctx): { ok: true } | { ok: false; code: ReasonCode | "NOT_AUTHORIZED"; why: string } {
  if (record.status !== "executing" || record.execution) return { ok: false, code: "NOT_AUTHORIZED", why: "Only authorized, not-yet-executed actions can run." };
  const recomputed = payloadHashOf(record.request, state, currency, ctx);
  if (recomputed !== record.request.payloadHash) return { ok: false, code: "APPROVAL_PAYLOAD_MISMATCH", why: "The stored request no longer matches the payload that was authorized." };
  if (record.approvalRequest) {
    if (record.approval?.decision !== "approved") return { ok: false, code: "NOT_AUTHORIZED", why: "This action needs a human approval it does not have." };
    if (record.approval.payloadHash !== record.approvalRequest.payloadHash || recomputed !== record.approval.payloadHash)
      return { ok: false, code: "APPROVAL_PAYLOAD_MISMATCH", why: "The approval was given for different details; it cannot authorize this payload." };
  } else if (record.evaluation.decision !== "allow") {
    return { ok: false, code: "NOT_AUTHORIZED", why: "The policy engine did not allow this action." };
  }
  return { ok: true };
}

/**
 * The execution gateway: the only path to the executor. Immediately before
 * executing it re-verifies the authorization (decision or bound approval,
 * payload hash) and re-runs the policy against current state, then records
 * the attempt and the outcome separately from the decision.
 */
export function executeAuthorized(
  state: SentinelState,
  actionId: string,
  ctx: Ctx,
  executor: Executor = mockExecutor,
): { state: SentinelState; record: ActionRecord } {
  const record = state.actions.find((r) => r.request.id === actionId);
  if (!record) throw new FirewallError("Action not found.", [], 404);
  const agent = requireAgent(state, record.request.agentId);
  const cur = agent.policy.currency;
  const refs = { agentId: agent.id, actionId, policyVersion: agent.policyVersion };
  const amount = amountOf(record.request);

  const auth = authorization(record, state, cur, ctx);
  if (!auth.ok) {
    if (auth.code === "NOT_AUTHORIZED") throw new FirewallError(auth.why, [], 403, "NOT_AUTHORIZED");
    const next: ActionRecord = { ...record, status: "denied", failure: auth.why };
    const e = ev(ctx, "action.blocked", `Blocked by the execution gateway: ${auth.why}`, { ...refs, reasonCodes: [auth.code] });
    return {
      state: { ...state, agents: replaceAgent(state.agents, release(agent, heldBy(record))), actions: replaceAction(state.actions, next), audit: withAudit(state, [e], ctx, next, release(agent, heldBy(record))) },
      record: next,
    };
  }

  const recheck = evaluate(agent, record.request, state.suppliers, ctx.now, { approvalRecheck: true, history: state.actions });
  if (recheck.decision !== "allow") {
    const next: ActionRecord = { ...record, status: "denied", failure: recheck.reason };
    const e = ev(ctx, "action.blocked", `Blocked by the execution gateway's final re-check. ${recheck.reason}`, { ...refs, reasonCodes: recheck.reasonCodes });
    return {
      state: { ...state, agents: replaceAgent(state.agents, release(agent, heldBy(record))), actions: replaceAction(state.actions, next), audit: withAudit(state, [e], ctx, next, release(agent, heldBy(record))) },
      record: next,
    };
  }

  const at = ctx.now.toISOString();
  const started = ev(ctx, "execution.started", `Execution started by the controlled executor.`, refs);
  const result = executor(record, ctx);
  if (!result.ok) {
    const next: ActionRecord = {
      ...record,
      status: "failed",
      failure: result.error.slice(0, 300),
      attempts: [...(record.attempts ?? []), { at, status: "started" }, { at, status: "failed", error: result.error.slice(0, 300) }],
    };
    const failed = ev(ctx, "execution.failed", `Execution failed; nothing was spent. ${result.error.slice(0, 200)}`, refs);
    return {
      state: { ...state, agents: replaceAgent(state.agents, release(agent, heldBy(record))), actions: replaceAction(state.actions, next), audit: withAudit(state, [started, failed], ctx, next, release(agent, heldBy(record))) },
      record: next,
    };
  }
  const next: ActionRecord = {
    ...record,
    status: "executed",
    execution: { status: "succeeded", reference: result.reference, executedAt: at, simulated: true },
    attempts: [...(record.attempts ?? []), { at, status: "started" }, { at, status: "completed", reference: result.reference }],
  };
  const done = ev(ctx, "execution.completed", `Executed (simulated) — reference ${result.reference}.`, refs);
  const spentAgent = settle(agent, heldBy(record), amount);
  return {
    state: { ...state, agents: replaceAgent(state.agents, spentAgent), actions: replaceAction(state.actions, next), audit: withAudit(state, [started, done], ctx, next, spentAgent) },
    record: next,
  };
}

/* ------------------------------------------------------------------ */
/* Action Firewall → Approval → Execution                              */
/* ------------------------------------------------------------------ */

export interface SubmitResult {
  state: SentinelState;
  record: ActionRecord;
  /** True when the idempotency key matched an earlier identical request: nothing new happened. */
  duplicate?: boolean;
}

/**
 * Intercepts an action request. Nothing executes unless the policy engine
 * allows it. Threshold-crossing actions are held (amount reserved) with an
 * approval request bound to the payload hash. Allowed actions go to the
 * execution gateway; for an agent anchored on Sui they wait in "executing"
 * for the operator's on-chain transaction.
 */
export function submitAction(
  state: SentinelState,
  input: ActionRequestInput & { channel: RequestChannel },
  ctx: Ctx,
  executor: Executor = mockExecutor,
): SubmitResult {
  const agent = state.agents.find((a) => a.id === input.agentId);
  const cur = agent?.policy.currency ?? "USD";
  const key = input.idempotencyKey?.trim();
  if (key !== undefined && (key.length < 1 || key.length > 128))
    throw new FirewallError("idempotency_key must be 1–128 characters.", [], 400, "INVALID_IDEMPOTENCY_KEY");

  const draft = {
    agentId: input.agentId,
    type: input.type,
    supplierId: input.supplierId,
    amount: input.amount,
    taskId: input.taskId ?? (agent ? resolveTask(agent)?.id : undefined),
  };
  const payloadHash = payloadHashOf(draft, state, cur, ctx);

  if (key) {
    const prior = state.actions.find((r) => r.request.agentId === input.agentId && r.request.idempotencyKey === key);
    if (prior) {
      if (prior.request.payloadHash !== payloadHash)
        throw new FirewallError("This idempotency key was already used for a different request.", [], 409, "IDEMPOTENCY_KEY_REUSED");
      const e = ev(ctx, "action.duplicate", `Duplicate request with idempotency key “${key}” — returned the original decision; nothing was executed again.`, {
        agentId: input.agentId,
        actionId: prior.request.id,
      });
      return { state: { ...state, audit: withAudit(state, [e], ctx, prior) }, record: prior, duplicate: true };
    }
  }

  const request: ActionRequest = {
    ...draft,
    description: (input.description ?? "").trim().slice(0, 200),
    channel: input.channel,
    id: shortId(ctx, "act"),
    createdAt: ctx.now.toISOString(),
    policyVersion: agent?.policyVersion ?? 0,
    payloadHash,
    ...(key ? { idempotencyKey: key } : {}),
  };
  const evaluation = evaluate(agent, request, state.suppliers, ctx.now, { history: state.actions });
  const who = agent?.name ?? `Unknown agent (${input.agentId})`;
  const via = request.channel === "api" ? " via API" : "";
  const refs = { agentId: agent?.id, actionId: request.id, policyVersion: request.policyVersion };
  const drafts: Draft[] = [ev(ctx, "action.requested", `${who} requested${via}: ${describeRequest(request, state, cur)}.`, refs)];
  let agents = state.agents;
  let record: ActionRecord;
  const amount = amountOf(request);

  if (evaluation.decision === "deny") {
    record = { request, evaluation, status: "denied" };
    drafts.push(ev(ctx, "action.blocked", `Blocked before execution. ${evaluation.reason}`, { ...refs, reasonCodes: evaluation.reasonCodes }));
  } else if (evaluation.decision === "require_approval") {
    const approvalRequest = {
      id: shortId(ctx, "apr"),
      payloadHash,
      requestedAt: ctx.now.toISOString(),
      expiresAt: new Date(ctx.now.getTime() + APPROVAL_TTL_MS).toISOString(),
      approverScope: "workspace_owner" as const,
    };
    record = { request, evaluation, status: "pending_approval", approvalRequest, reservedAmount: amount };
    if (agent) agents = replaceAgent(agents, reserve(agent, amount));
    drafts.push(
      ev(ctx, "approval.required", `Paused for human approval ${approvalRequest.id}, bound to payload ${payloadHash.slice(0, 12)}…. ${evaluation.reason}`, {
        ...refs,
        reasonCodes: evaluation.reasonCodes,
      }),
    );
  } else {
    record = { request, evaluation, status: "executing", reservedAmount: amount };
    if (agent) agents = replaceAgent(agents, reserve(agent, amount));
    const onChain = !!agent?.chain && amount > 0;
    drafts.push(
      ev(ctx, "action.allowed", onChain ? "Allowed: all policy checks passed. Sent to the Sui vault." : "Allowed: all policy checks passed.", {
        ...refs,
        reasonCodes: evaluation.reasonCodes,
      }),
    );
    if (onChain) drafts.push(ev(ctx, "execution.started", "Execution started: the SENTINEL operator is submitting the vault transaction.", refs));
  }

  const next: SentinelState = {
    ...state,
    agents,
    actions: [record, ...state.actions],
    audit: withAudit(state, drafts, ctx, record, agents.find((a) => a.id === input.agentId)),
  };
  if (record.status === "executing" && !(agent?.chain && amount > 0)) return executeAuthorized(next, request.id, ctx, executor);
  return { state: next, record };
}

export interface Reviewer {
  id?: string;
  name: string;
  note: string;
  /** The payload hash the approver was shown. If given, it must match the pending approval exactly. */
  payloadHash?: string;
}

/** Marks every pending approval past its expiry as expired and releases the reserved budget. */
export function expireApprovals(state: SentinelState, ctx: Ctx): SentinelState {
  const due = state.actions.filter((r) => r.status === "pending_approval" && r.approvalRequest && new Date(r.approvalRequest.expiresAt) <= ctx.now);
  let s = state;
  for (const r of due) {
    const agent = requireAgent(s, r.request.agentId);
    const next: ActionRecord = { ...r, status: "expired" };
    const e = ev(ctx, "approval.expired", `Approval ${r.approvalRequest!.id} expired without a decision; nothing ran and the reservation was released.`, {
      agentId: agent.id,
      actionId: r.request.id,
      reasonCodes: ["APPROVAL_EXPIRED"],
    });
    const released = release(agent, heldBy(r));
    s = { ...s, agents: replaceAgent(s.agents, released), actions: replaceAction(s.actions, next), audit: withAudit(s, [e], ctx, next, released) };
  }
  return s;
}

/**
 * Records a human decision on a held action. The caller (API) must already
 * have verified the reviewer's identity and passcode. The approval is bound
 * to the payload hash; it cannot authorize anything else. Approval does not
 * bypass the firewall: the gateway re-checks policy before executing. For
 * agents anchored on Sui an approved payment waits for the owner's wallet.
 */
export function decideApproval(
  state: SentinelState,
  actionOrApprovalId: string,
  decision: "approved" | "rejected",
  reviewer: Reviewer,
  ctx: Ctx,
  executor: Executor = mockExecutor,
): { state: SentinelState; record: ActionRecord } {
  const record = state.actions.find((r) => r.request.id === actionOrApprovalId || r.approvalRequest?.id === actionOrApprovalId);
  if (!record) throw new FirewallError("Approval not found.", [], 404);
  if (record.status !== "pending_approval") throw new FirewallError("This action is no longer awaiting approval.", [], 409, "NOT_PENDING");
  const decidedBy = reviewer.name.trim();
  if (!decidedBy) throw new FirewallError("A signed-in reviewer is required.", [], 401);
  const actionId = record.request.id;
  const agent = requireAgent(state, record.request.agentId);
  const cur = agent.policy.currency;
  const amount = amountOf(record.request);
  const refs = { agentId: agent.id, actionId, policyVersion: agent.policyVersion };
  const pending = record.approvalRequest;

  if (pending && new Date(pending.expiresAt) <= ctx.now) {
    const s = expireApprovals(state, ctx);
    return { state: s, record: s.actions.find((r) => r.request.id === actionId)! };
  }
  if (reviewer.payloadHash !== undefined && pending && reviewer.payloadHash !== pending.payloadHash)
    throw new FirewallError("The details you reviewed are not the ones awaiting approval. Reload and review again.", [], 409, "APPROVAL_PAYLOAD_MISMATCH");

  // The stored request must still be exactly the payload the approval was requested for.
  if (pending && payloadHashOf(record.request, state, cur, ctx) !== pending.payloadHash) {
    const next: ActionRecord = { ...record, status: "denied", failure: "The request changed after approval was requested." };
    const e = ev(ctx, "action.blocked", "Blocked: the request no longer matches the payload the approval was requested for. A new request and decision are required.", {
      ...refs,
      reasonCodes: ["APPROVAL_PAYLOAD_MISMATCH"],
    });
    return {
      state: { ...state, agents: replaceAgent(state.agents, release(agent, heldBy(record))), actions: replaceAction(state.actions, next), audit: withAudit(state, [e], ctx, next, release(agent, heldBy(record))) },
      record: next,
    };
  }

  const base = {
    decidedBy,
    decidedById: reviewer.id,
    verifiedBy: (agent.chain && amount > 0 ? "passcode+wallet" : "passcode") as "passcode" | "passcode+wallet",
    note: reviewer.note.trim().slice(0, 300),
    decidedAt: ctx.now.toISOString(),
    payloadHash: pending?.payloadHash,
  };
  const quoted = base.note ? `: “${base.note}”` : ".";

  if (decision === "rejected") {
    const next: ActionRecord = { ...record, status: "rejected", approval: { ...base, decision: "rejected" } };
    const e = ev(ctx, "approval.rejected", `Rejected by ${decidedBy}${quoted}`, refs);
    return {
      state: { ...state, agents: replaceAgent(state.agents, release(agent, heldBy(record))), actions: replaceAction(state.actions, next), audit: withAudit(state, [e], ctx, next, release(agent, heldBy(record))) },
      record: next,
    };
  }

  const recheck = evaluate(agent, record.request, state.suppliers, ctx.now, { approvalRecheck: true, history: state.actions });
  const granted = ev(ctx, "approval.granted", `Approved by ${decidedBy}${quoted} Bound to payload ${pending?.payloadHash.slice(0, 12) ?? "?"}….`, refs);
  if (recheck.decision !== "allow") {
    const next: ActionRecord = { ...record, status: "denied", approval: { ...base, decision: "approved", recheck } };
    const e = ev(ctx, "action.blocked", `Blocked on re-check after approval. ${recheck.reason}`, { ...refs, reasonCodes: recheck.reasonCodes });
    return {
      state: { ...state, agents: replaceAgent(state.agents, release(agent, heldBy(record))), actions: replaceAction(state.actions, next), audit: withAudit(state, [granted, e], ctx, next, release(agent, heldBy(record))) },
      record: next,
    };
  }

  const next: ActionRecord = { ...record, status: "executing", approval: { ...base, decision: "approved", recheck } };
  if (agent.chain && amount > 0) {
    const e = ev(ctx, "execution.started", "Waiting for the vault owner's wallet to sign the payment.", refs);
    return { state: { ...state, actions: replaceAction(state.actions, next), audit: withAudit(state, [granted, e], ctx, next) }, record: next };
  }
  const s = { ...state, actions: replaceAction(state.actions, next), audit: withAudit(state, [granted], ctx, next) };
  return executeAuthorized(s, actionId, ctx, executor);
}

/** Settles an "executing" action after its Sui transaction was confirmed from transaction effects. */
export function completeExecution(
  state: SentinelState,
  actionId: string,
  result: ChainExecution,
  ctx: Ctx,
): { state: SentinelState; record: ActionRecord } {
  const record = state.actions.find((r) => r.request.id === actionId);
  if (!record) throw new FirewallError("Action not found.", [], 404);
  const agent = requireAgent(state, record.request.agentId);
  const auth = authorization(record, state, agent.policy.currency, ctx);
  if (!auth.ok) throw new FirewallError(auth.why, [], 409, auth.code);
  const amount = amountOf(record.request);
  const at = ctx.now.toISOString();
  const next: ActionRecord = {
    ...record,
    status: "executed",
    execution: { status: "succeeded", reference: result.digest, executedAt: at, simulated: false, chain: result },
    attempts: [...(record.attempts ?? []), { at, status: "completed", reference: result.digest }],
  };
  const refs = { agentId: agent.id, actionId, policyVersion: agent.policyVersion };
  const signer =
    result.signer === "agent" ? "agent's managed signer (gas paid by SENTINEL)" : result.signer === "owner" ? "vault owner's wallet" : "SENTINEL operator";
  const drafts = [
    ...(result.approvalDigest
      ? [ev(ctx, "approval.granted", `Approval recorded on Sui ${result.network} by ${result.approvedBy ?? "the approver"} in transaction ${result.approvalDigest}: one-time, bound to this exact payment.`, refs)]
      : []),
    ev(ctx, "transaction.submitted", `Sui ${result.network} transaction ${result.digest} submitted by the ${signer}.`, refs),
    ev(ctx, "transaction.confirmed", `Transaction ${result.digest} confirmed successful from Sui transaction effects.`, refs),
    ev(ctx, "execution.completed", `Executed on Sui ${result.network} — transaction ${result.digest}.`, refs),
  ];
  const settled = settle(agent, heldBy(record), amount);
  return {
    state: {
      ...state,
      agents: replaceAgent(state.agents, settled),
      actions: replaceAction(state.actions, next),
      audit: withAudit(state, drafts, ctx, next, settled),
    },
    record: next,
  };
}

/** Marks an "executing" action as failed and releases its reservation. */
export function failExecution(state: SentinelState, actionId: string, error: string, ctx: Ctx): SentinelState {
  const record = state.actions.find((r) => r.request.id === actionId);
  if (!record || record.status !== "executing") return state;
  const agent = requireAgent(state, record.request.agentId);
  const next: ActionRecord = {
    ...record,
    status: "failed",
    failure: error.slice(0, 300),
    attempts: [...(record.attempts ?? []), { at: ctx.now.toISOString(), status: "failed", error: error.slice(0, 300) }],
  };
  const e = ev(ctx, "execution.failed", `On-chain execution failed; nothing was paid. ${error.slice(0, 200)}`, {
    agentId: agent.id,
    actionId,
    policyVersion: agent.policyVersion,
  });
  const released = release(agent, heldBy(record));
  return {
    ...state,
    agents: replaceAgent(state.agents, released),
    actions: replaceAction(state.actions, next),
    audit: withAudit(state, [e], ctx, next, released),
  };
}

/** The approver cancelled the wallet signature: the action goes back to the approval queue. */
export function returnToApprovalQueue(state: SentinelState, actionId: string, ctx: Ctx): SentinelState {
  const record = state.actions.find((r) => r.request.id === actionId);
  if (!record || record.status !== "executing" || !record.approval) return state;
  const next: ActionRecord = {
    request: record.request,
    evaluation: record.evaluation,
    status: "pending_approval",
    approvalRequest: record.approvalRequest,
    reservedAmount: record.reservedAmount,
  };
  const e = ev(ctx, "approval.required", "Wallet signature was not completed; the action is back in the approval queue.", {
    agentId: record.request.agentId,
    actionId,
  });
  return { ...state, actions: replaceAction(state.actions, next), audit: withAudit(state, [e], ctx, next) };
}

export function describeRequest(r: ActionRequestInput, state: Pick<SentinelState, "suppliers">, currency = "USD"): string {
  const supplier = state.suppliers.find((s) => s.id === r.supplierId)?.name;
  const parts = [actionLabel(r.type)];
  if (actionSpends(r.type) && typeof r.amount === "number") parts.push(formatMoney(r.amount, currency));
  if (supplier) parts.push(`from ${supplier}`);
  if (r.description) parts.push(`— ${r.description}`);
  return parts.join(" ");
}
