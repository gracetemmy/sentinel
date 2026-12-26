import { fromMinor, isExactAmount, toMinor } from "./money";
import {
  actionLabel,
  actionRestricted,
  actionSpends,
  type ActionRecord,
  type ActionRequest,
  type Agent,
  type CheckId,
  type CheckResult,
  type CheckStatus,
  type Decision,
  type Evaluation,
  type Policy,
  type ReasonCode,
  type Supplier,
  type Task,
} from "./types";

export function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      maximumFractionDigits: currency === "SUI" ? 9 : 2,
    }).format(amount);
  } catch {
    return `${amount} ${currency}`;
  }
}

export interface EvaluateOptions {
  /**
   * When re-checking an action at approval (or execution) time the threshold
   * is already satisfied by the human decision, and the action's own
   * reservation must not be counted twice against the budget or daily limit.
   */
  approvalRecheck?: boolean;
  /** The workspace's action history, used for the daily limit. */
  history?: ActionRecord[];
}

const LABELS: Record<CheckId, string> = {
  identity: "Agent identity",
  authority_window: "Authority window",
  task: "Task scope",
  permission: "Action permission",
  supplier: "Approved supplier",
  amount: "Amount",
  per_action_limit: "Per-transaction limit",
  balance: "Account balance",
  budget: "Budget",
  daily_limit: "Daily limit",
  approval_threshold: "Approval threshold",
};

const check = (id: CheckId, status: CheckStatus, code: ReasonCode, detail: string): CheckResult => ({
  id,
  label: LABELS[id],
  status,
  code,
  detail,
});

/** The agent's task for a request: the one named, else its first active task. */
export function resolveTask(agent: Agent, taskId?: string): Task | undefined {
  return taskId ? agent.tasks.find((t) => t.id === taskId) : agent.tasks.find((t) => t.status === "active");
}

/** UTC calendar day of an ISO timestamp. */
const utcDay = (iso: string) => iso.slice(0, 10);

/**
 * Minor units the agent has used today (UTC): executed spend that executed
 * today, plus held and in-flight requests made today.
 */
export function dailyUsedMinor(agentId: string, currency: string, history: ActionRecord[], now: Date, excludeActionId?: string): number {
  const today = utcDay(now.toISOString());
  let used = 0;
  for (const r of history) {
    if (r.request.agentId !== agentId || r.request.id === excludeActionId || !actionSpends(r.request.type)) continue;
    const counts =
      (r.status === "executed" && r.execution && utcDay(r.execution.executedAt) === today) ||
      ((r.status === "pending_approval" || r.status === "executing") && utcDay(r.request.createdAt) === today);
    if (counts) used += toMinor(r.request.amount ?? 0, currency);
  }
  return used;
}

/**
 * The Policy engine. Deterministic and pure: given the agent, the request,
 * the history and the clock it returns a trace of every check plus the
 * decision. No language model is involved.
 *
 * Every check runs (no short-circuit) so the audit trail shows the full
 * picture; the decision is: any fail → deny (BLOCK), else any flag →
 * require_approval, else allow. All money comparisons use integer minor units.
 */
export function evaluate(
  agent: Agent | undefined,
  request: Pick<ActionRequest, "agentId" | "type" | "supplierId" | "amount" | "channel" | "taskId" | "id">,
  suppliers: Supplier[],
  now: Date,
  opts: EvaluateOptions = {},
): Evaluation {
  const checks: CheckResult[] = [];
  const evaluatedAt = now.toISOString();

  if (!agent) {
    checks.push(check("identity", "fail", "UNKNOWN_AGENT", `No registered agent with id "${request.agentId}".`));
    return finish(checks, evaluatedAt);
  }

  const p = agent.policy;
  const cur = p.currency;
  const money = (minor: number) => formatMoney(fromMinor(minor, cur), cur);

  // 1. Identity and status
  const expectedChannel = agent.source === "external" ? "api" : "console";
  if (agent.status === "revoked") {
    checks.push(check("identity", "fail", "AGENT_REVOKED", `${agent.name} has been revoked and can no longer act.`));
  } else if (agent.status !== "active") {
    checks.push(check("identity", "fail", "AGENT_NOT_ACTIVE", `${agent.name} is paused.`));
  } else if (agent.policyVersion < 1) {
    // Nothing to evaluate against: the placeholder policy would only add noise.
    checks.push(check("identity", "fail", "NO_ACTIVE_POLICY", `${agent.name} has no active policy yet.`));
    return finish(checks, evaluatedAt);
  } else if (request.channel !== expectedChannel) {
    checks.push(
      check(
        "identity",
        "fail",
        "CHANNEL_NOT_ALLOWED",
        agent.source === "external"
          ? `${agent.name} is an external agent: its requests must arrive through the API, signed with its own key.`
          : `${agent.name} runs inside SENTINEL and has no API key, so it cannot call the API.`,
      ),
    );
  } else {
    checks.push(
      check(
        "identity",
        "pass",
        "AGENT_ACTIVE",
        request.channel === "api"
          ? `${agent.name} authenticated with its API key (${agent.integration?.keyPrefix ?? "key"}…) and is active.`
          : `${agent.name} is registered and active.`,
      ),
    );
  }

  // Restricted actions (changing own permissions, approving suppliers, funding
  // itself) can never be granted to an agent, whatever its policy says.
  if (actionRestricted(request.type)) {
    checks.push(
      check(
        "permission",
        "fail",
        "SELF_MODIFICATION_BLOCKED",
        `"${actionLabel(request.type)}" is reserved for the account owner. Agents cannot change their own permissions, suppliers or funds.`,
      ),
    );
    return finish(checks, evaluatedAt);
  }

  // 2. Authority window
  const expires = new Date(p.expiresAt);
  checks.push(
    Number.isFinite(expires.getTime()) && now < expires
      ? check("authority_window", "pass", "WITHIN_AUTHORITY_WINDOW", `Authority valid until ${utc(expires)}.`)
      : check(
          "authority_window",
          "fail",
          "AGENT_EXPIRED",
          `Authority expired ${Number.isFinite(expires.getTime()) ? utc(expires) : "(invalid date)"}.`,
        ),
  );

  // 3. Task scope
  const spends = actionSpends(request.type);
  const supplier = suppliers.find((s) => s.id === request.supplierId);
  const task = resolveTask(agent, request.taskId);
  if (!task) {
    checks.push(
      check("task", "fail", "TASK_OUT_OF_SCOPE", request.taskId ? `Task "${request.taskId}" does not belong to ${agent.name}.` : `${agent.name} has no active task.`),
    );
  } else if (task.status !== "active" || (task.deadline && new Date(task.deadline) <= now)) {
    checks.push(check("task", "fail", "TASK_OUT_OF_SCOPE", `Task "${task.objective}" is no longer active.`));
  } else if (!task.actionTypes.includes(request.type)) {
    checks.push(check("task", "fail", "TASK_OUT_OF_SCOPE", `"${actionLabel(request.type)}" does not serve the task "${task.objective}".`));
  } else if (spends && supplier && task.supplierCategories?.length && !task.supplierCategories.includes(supplier.category)) {
    checks.push(
      check("task", "fail", "TASK_OUT_OF_SCOPE", `${supplier.name} (${supplier.category}) is not relevant to the task "${task.objective}".`),
    );
  } else {
    checks.push(check("task", "pass", "TASK_IN_SCOPE", `Serves the task "${task.objective}".`));
  }

  // 4. Permission
  checks.push(
    p.allowedActions.includes(request.type)
      ? check("permission", "pass", "ACTION_PERMITTED", `"${actionLabel(request.type)}" is permitted.`)
      : check("permission", "fail", "ACTION_NOT_PERMITTED", `"${actionLabel(request.type)}" is not in this agent's permissions.`),
  );

  if (!spends) {
    for (const id of ["supplier", "amount", "balance", "per_action_limit", "daily_limit", "budget", "approval_threshold"] as const) {
      checks.push(check(id, "skip", "NOT_APPLICABLE", "Not applicable: this action does not spend funds."));
    }
    return finish(checks, evaluatedAt);
  }

  // 5. Supplier allowlist (a hard rule: never offered to approval)
  if (!request.supplierId || !supplier) {
    checks.push(check("supplier", "fail", "UNKNOWN_SUPPLIER", "No known supplier specified."));
  } else if (!p.approvedSupplierIds.includes(supplier.id)) {
    checks.push(check("supplier", "fail", "SUPPLIER_NOT_APPROVED", `${supplier.name} is not on this agent's approved supplier list.`));
  } else {
    checks.push(check("supplier", "pass", "SUPPLIER_APPROVED", `${supplier.name} is approved.`));
  }

  // 6. Amount
  const valid = typeof request.amount === "number" && request.amount > 0 && isExactAmount(request.amount, cur);
  if (!valid) {
    checks.push(
      check(
        "amount",
        "fail",
        "INVALID_AMOUNT",
        typeof request.amount === "number" && request.amount > 0
          ? `Amounts in ${cur} can have at most the currency's decimal places.`
          : "A positive amount is required.",
      ),
    );
    for (const id of ["balance", "per_action_limit", "daily_limit", "budget", "approval_threshold"] as const) {
      checks.push(check(id, "skip", "NOT_APPLICABLE", "Skipped: invalid amount."));
    }
    return finish(checks, evaluatedAt);
  }
  const amount = toMinor(request.amount!, cur);
  checks.push(check("amount", "pass", "VALID_AMOUNT", `${money(amount)} requested.`));

  // Reservations held by requests awaiting approval or on-chain execution. On a
  // re-check the action's own reservation must not be counted twice.
  const reserved = toMinor(agent.reserved, cur) - (opts.approvalRecheck ? amount : 0);

  // 7. Available balance in the agent's own account: a hard rule that no approval can override.
  if (agent.balance === undefined) {
    checks.push(check("balance", "skip", "NOT_APPLICABLE", "No account balance assigned; spending is bounded by the budget."));
  } else {
    const balance = toMinor(agent.balance, cur);
    const available = balance - reserved;
    checks.push(
      amount <= available
        ? check("balance", "pass", "SUFFICIENT_BALANCE", `${money(available)} available in the account.`)
        : check(
            "balance",
            "fail",
            "INSUFFICIENT_BALANCE",
            `Insufficient balance: ${money(amount)} requested, only ${money(Math.max(0, available))} available` +
              (reserved > 0 ? ` (${money(balance)} balance, ${money(reserved)} reserved by pending requests).` : "."),
          ),
    );
  }

  // 8. Per-transaction limit: blocks, or asks the owner, depending on the policy.
  const limit = toMinor(p.perActionLimit, cur);
  if (amount <= limit) {
    checks.push(check("per_action_limit", "pass", "WITHIN_TRANSACTION_LIMIT", `Within the ${money(limit)} per-transaction limit.`));
  } else if (p.overLimit === "approval") {
    checks.push(
      opts.approvalRecheck
        ? check("per_action_limit", "pass", "HUMAN_APPROVAL_GIVEN", `Above the ${money(limit)} per-transaction limit; approved by the owner.`)
        : check(
            "per_action_limit",
            "flag",
            "TRANSACTION_LIMIT_EXCEEDED",
            `Exceeds the agent's ${money(limit)} per-transaction limit — the owner must approve it.`,
          ),
    );
  } else {
    checks.push(check("per_action_limit", "fail", "TRANSACTION_LIMIT_EXCEEDED", `Exceeds the ${money(limit)} per-transaction limit.`));
  }

  // 9. Remaining daily limit (UTC day)
  if (p.dailyLimit === undefined) {
    checks.push(check("daily_limit", "skip", "NOT_APPLICABLE", "No daily limit set."));
  } else {
    const daily = toMinor(p.dailyLimit, cur);
    const used = dailyUsedMinor(agent.id, cur, opts.history ?? [], now, opts.approvalRecheck ? request.id : undefined);
    const left = daily - used;
    checks.push(
      amount <= left
        ? check("daily_limit", "pass", "WITHIN_DAILY_LIMIT", `${money(left)} of the ${money(daily)} daily limit left today (UTC).`)
        : check(
            "daily_limit",
            "fail",
            "DAILY_LIMIT_EXCEEDED",
            `Exceeds today's remaining limit: only ${money(Math.max(0, left))} of ${money(daily)} is left (UTC day).`,
          ),
    );
  }

  // 10. Remaining total budget (spent + reserved)
  const budget = toMinor(p.budget, cur);
  const spent = toMinor(agent.spent, cur);
  const remaining = budget - spent - reserved;
  checks.push(
    amount <= remaining
      ? check("budget", "pass", "WITHIN_BUDGET", `${money(remaining)} of ${money(budget)} total spending limit available.`)
      : check("budget", "fail", "TOTAL_BUDGET_EXCEEDED", budgetShortfall(money, budget, spent, reserved, remaining)),
  );

  // 11. Approval threshold
  const threshold = toMinor(p.approvalThreshold, cur);
  const strict = p.approvalWhen === "above";
  const needsHuman = strict ? amount > threshold : amount >= threshold;
  if (opts.approvalRecheck) {
    checks.push(check("approval_threshold", "pass", "HUMAN_APPROVAL_GIVEN", "Human approval given."));
  } else {
    checks.push(
      needsHuman
        ? check(
            "approval_threshold",
            "flag",
            "HUMAN_APPROVAL_REQUIRED",
            `${strict ? "Above" : "At or above"} the ${money(threshold)} approval threshold — needs a human decision.`,
          )
        : check("approval_threshold", "pass", "BELOW_APPROVAL_THRESHOLD", `${strict ? "At or below" : "Below"} the ${money(threshold)} approval threshold.`),
    );
  }

  return finish(checks, evaluatedAt);
}

function finish(checks: CheckResult[], evaluatedAt: string): Evaluation {
  const failed = checks.filter((c) => c.status === "fail");
  const flagged = checks.filter((c) => c.status === "flag");
  if (failed.length > 0) {
    return { decision: "deny", reasonCodes: failed.map((c) => c.code), reason: failed.map((c) => c.detail).join(" "), checks, evaluatedAt };
  }
  if (flagged.length > 0) {
    return {
      decision: "require_approval",
      reasonCodes: flagged.map((c) => c.code),
      reason: flagged.map((c) => c.detail).join(" "),
      checks,
      evaluatedAt,
    };
  }
  const decision: Decision = "allow";
  return {
    decision,
    reasonCodes: checks.filter((c) => c.status === "pass").map((c) => c.code),
    reason: "All policy checks passed.",
    checks,
    evaluatedAt,
  };
}

export interface PolicyValidationError {
  field: string;
  message: string;
}

/** Validates a policy before it is saved. Returns an empty list when valid. */
export function validatePolicy(p: Policy): PolicyValidationError[] {
  const errors: PolicyValidationError[] = [];
  if (!/^[A-Z]{3}$/.test(p.currency)) {
    errors.push({ field: "currency", message: "Use a 3-letter currency code." });
    return errors;
  }
  const cur = p.currency;
  const ok = (v: number | undefined) => typeof v === "number" && v > 0 && isExactAmount(v, cur);
  const precision = `with at most the decimals ${cur} allows`;
  if (!ok(p.budget)) errors.push({ field: "budget", message: `Budget must be greater than 0, ${precision}.` });
  if (!ok(p.perActionLimit)) errors.push({ field: "perActionLimit", message: `Per-action limit must be greater than 0, ${precision}.` });
  else if (ok(p.budget) && toMinor(p.perActionLimit, cur) > toMinor(p.budget, cur))
    errors.push({ field: "perActionLimit", message: "Per-action limit cannot exceed the budget." });
  if (!ok(p.approvalThreshold))
    errors.push({ field: "approvalThreshold", message: `Approval threshold must be greater than 0, ${precision}.` });
  else if (ok(p.perActionLimit) && toMinor(p.approvalThreshold, cur) > toMinor(p.perActionLimit, cur))
    errors.push({
      field: "approvalThreshold",
      message: "Approval threshold must not exceed the single-action limit, or nothing could ever reach approval.",
    });
  if (p.dailyLimit !== undefined) {
    if (!ok(p.dailyLimit)) errors.push({ field: "dailyLimit", message: `Daily limit must be greater than 0, ${precision}, or left empty.` });
    else if (ok(p.budget) && toMinor(p.dailyLimit, cur) > toMinor(p.budget, cur))
      errors.push({ field: "dailyLimit", message: "Daily limit cannot exceed the budget." });
  }
  if (!Number.isFinite(new Date(p.expiresAt).getTime())) errors.push({ field: "expiresAt", message: "Choose a valid expiry date." });
  if (p.allowedActions.length === 0)
    errors.push({ field: "allowedActions", message: "Grant at least one action, or pause the agent instead." });
  const restricted = p.allowedActions.filter(actionRestricted);
  if (restricted.length)
    errors.push({ field: "allowedActions", message: `These are reserved for the owner and cannot be granted: ${restricted.map(actionLabel).join(", ")}.` });
  return errors;
}

function budgetShortfall(money: (minor: number) => string, budget: number, spent: number, reserved: number, remaining: number): string {
  const parts = [`${money(spent)} spent`];
  if (reserved > 0) parts.push(`${money(reserved)} reserved by requests awaiting approval`);
  return `Exceeds remaining budget: only ${money(Math.max(0, remaining))} of ${money(budget)} is left (${parts.join(", ")}).`;
}

export interface PolicyBands {
  /** Amounts below this are allowed automatically. */
  approvalAt: number;
  /** Amounts above this are denied: the lowest of the single-action limit, remaining budget and remaining daily limit. */
  hardCap: number;
  /** Which rule sets the hard cap. */
  capBy: "per_action_limit" | "budget" | "daily_limit" | "balance";
  remaining: number;
  /** Remaining today, when a daily limit is set. */
  dailyRemaining?: number;
  /** Balance minus reservations, when the agent has an account. */
  available?: number;
}

/** The three decision zones for a spend action, given the agent's current usage. */
export function policyBands(agent: Pick<Agent, "id" | "policy" | "spent" | "reserved" | "balance">, history: ActionRecord[] = [], now = new Date()): PolicyBands {
  const cur = agent.policy.currency;
  const remainingMinor = Math.max(0, toMinor(agent.policy.budget, cur) - toMinor(agent.spent, cur) - toMinor(agent.reserved, cur));
  // Above the per-transaction limit is only a hard cap when the policy blocks there.
  const limitMinor = agent.policy.overLimit === "approval" ? Number.MAX_SAFE_INTEGER : toMinor(agent.policy.perActionLimit, cur);
  const availableMinor = agent.balance === undefined ? undefined : Math.max(0, toMinor(agent.balance, cur) - toMinor(agent.reserved, cur));
  const dailyMinor =
    agent.policy.dailyLimit === undefined
      ? undefined
      : Math.max(0, toMinor(agent.policy.dailyLimit, cur) - dailyUsedMinor(agent.id, cur, history, now));
  let capBy: PolicyBands["capBy"] = "per_action_limit";
  let cap = limitMinor;
  if (remainingMinor < cap) {
    cap = remainingMinor;
    capBy = "budget";
  }
  if (dailyMinor !== undefined && dailyMinor < cap) {
    cap = dailyMinor;
    capBy = "daily_limit";
  }
  if (availableMinor !== undefined && availableMinor < cap) {
    cap = availableMinor;
    capBy = "balance";
  }
  return {
    approvalAt: agent.policy.approvalThreshold,
    hardCap: fromMinor(cap, cur),
    capBy,
    remaining: fromMinor(remainingMinor, cur),
    dailyRemaining: dailyMinor === undefined ? undefined : fromMinor(dailyMinor, cur),
    available: availableMinor === undefined ? undefined : fromMinor(availableMinor, cur),
  };
}

/**
 * The normalized payload an approval is bound to. Any change to the agent,
 * task, action, supplier, payout address, amount or currency changes it.
 */
export function canonicalPayload(
  r: Pick<ActionRequest, "agentId" | "type" | "supplierId" | "amount" | "taskId">,
  suppliers: Supplier[],
  currency: string,
): string {
  const supplier = suppliers.find((s) => s.id === r.supplierId);
  return [
    "sentinel.action.v1",
    `agent=${r.agentId}`,
    `task=${r.taskId ?? ""}`,
    `type=${r.type}`,
    `supplier=${r.supplierId ?? ""}`,
    `destination=${supplier?.suiAddress ?? ""}`,
    `amount_minor=${typeof r.amount === "number" && Number.isFinite(r.amount) ? toMinor(r.amount, currency) : ""}`,
    `currency=${currency}`,
  ].join("|");
}

/** Stable, timezone-independent timestamp for check details (server and browser agree). */
function utc(d: Date): string {
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}
