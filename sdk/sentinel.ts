/**
 * SENTINEL TypeScript SDK: a thin, dependency-free client for the public
 * agent API (/api/v1). Works in Node 18+, Deno, Bun and browsers.
 *
 * The API key is the agent's identity. Never ship it to a browser you do
 * not control: run agents server-side.
 */

export type ActionType = "supplier.research" | "purchase.request" | "payment.initiate";
export type ActionStatus = "executed" | "executing" | "pending_approval" | "denied" | "rejected" | "failed" | "expired";
export type Decision = "ALLOW" | "REQUIRE_APPROVAL" | "BLOCK";
export type ExecutionStatus = "NOT_STARTED" | "PENDING" | "COMPLETED" | "FAILED";

export interface Check {
  id: string;
  status: "pass" | "fail" | "flag" | "skip";
  /** Machine-readable reason code, e.g. SUPPLIER_NOT_APPROVED. */
  code: string;
  detail: string;
}

/** SENTINEL's answer. The authorization decision and the execution status are separate. */
export interface ActionResult {
  action_id: string;
  decision: Decision;
  reason_codes: string[];
  reason: string;
  policy_version: number;
  status: ActionStatus;
  execution_status: ExecutionStatus;
  /** True when an earlier request with the same idempotency key was returned instead of acting again. */
  idempotent_replay?: boolean;
  approval_id: string | null;
  /** sha256 of the canonical payload a pending approval is bound to. */
  payload_hash: string;
  approval_expires_at: string | null;
  request: {
    agent_id: string;
    task_id: string | null;
    action_type: ActionType;
    supplier_id: string | null;
    amount_minor: number | null;
    amount: number | null;
    currency: string;
    description: string;
    idempotency_key: string | null;
    created_at: string;
  };
  checks: Check[];
  approval: { decision: "approved" | "rejected"; decided_by: string; decided_at: string; note: string; payload_hash: string | null } | null;
  execution: {
    reference: string;
    executed_at: string;
    simulated: boolean;
    chain: { network: string; digest: string; signer: "operator" | "owner" } | null;
  } | null;
  failure: string | null;
}

export interface AgentInfo {
  id: string;
  name: string;
  status: "active" | "suspended" | "revoked";
  policy_version: number;
  policy: {
    currency: string;
    total_budget_minor: number;
    daily_limit_minor: number | null;
    max_purchase_minor: number;
    approval_threshold_minor: number;
    approved_supplier_ids: string[];
    allowed_actions: ActionType[];
    expires_at: string;
  } | null;
  budget: {
    spent_minor: number;
    reserved_minor: number;
    remaining_minor: number;
    daily_used_minor: number | null;
    daily_remaining_minor: number | null;
  };
  chain: { network: string; vault_id: string } | null;
}

export interface SupplierInfo {
  id: string;
  name: string;
  category: string;
  approved: boolean;
}

export class SentinelError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "SentinelError";
  }
}

/** Statuses after which a request will not change again. */
export const FINAL: ReadonlySet<ActionStatus> = new Set(["executed", "denied", "rejected", "failed", "expired"]);

export class Sentinel {
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(opts: { baseUrl: string; apiKey: string }) {
    if (!opts.apiKey?.startsWith("sk_sentinel_")) throw new Error("apiKey must be a SENTINEL key (sk_sentinel_…).");
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.apiKey = opts.apiKey;
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${this.baseUrl}/api/v1${path}`, {
      ...init,
      headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json", ...init?.headers },
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    if (!res.ok) throw new SentinelError(body.error ?? `HTTP ${res.status}`, res.status, body.code);
    return body as T;
  }

  /** This agent's identity, policy and remaining budget. */
  me(): Promise<AgentInfo> {
    return this.request("/agent");
  }

  /** Suppliers in the workspace, flagged approved or not for this agent. */
  async suppliers(): Promise<SupplierInfo[]> {
    return (await this.request<{ suppliers: SupplierInfo[] }>("/suppliers")).suppliers;
  }

  /**
   * Ask permission to act (POST /api/v1/actions/authorize). The firewall decides
   * before anything runs; a BLOCK is a normal result, not an exception.
   * Amounts are integer minor units (cents for USD). Reuse the same
   * idempotencyKey when retrying: SENTINEL never executes a key twice.
   */
  authorize(input: {
    actionType: "purchase" | "payment" | "research" | ActionType;
    supplierId?: string;
    amountMinor?: number;
    currency?: string;
    taskId?: string;
    description?: string;
    idempotencyKey?: string;
  }): Promise<ActionResult> {
    return this.request("/actions/authorize", {
      method: "POST",
      body: JSON.stringify({
        action_type: input.actionType,
        supplier_id: input.supplierId,
        amount_minor: input.amountMinor,
        currency: input.currency,
        task_id: input.taskId,
        description: input.description,
        idempotency_key: input.idempotencyKey ?? crypto.randomUUID(),
      }),
    });
  }

  /** Older form with a decimal amount (POST /api/v1/actions). Prefer authorize(). */
  requestAction(input: { type: ActionType; supplierId?: string; amount?: number; description?: string; idempotencyKey?: string }): Promise<ActionResult> {
    return this.request("/actions", {
      method: "POST",
      body: JSON.stringify({ type: input.type, supplierId: input.supplierId, amount: input.amount, description: input.description, idempotency_key: input.idempotencyKey }),
    });
  }

  getAction(id: string): Promise<ActionResult> {
    return this.request(`/actions/${encodeURIComponent(id)}`);
  }

  /** Poll a held request until a human approves or rejects it (and any on-chain payment settles). */
  async waitForDecision(id: string, opts: { intervalMs?: number; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<ActionResult> {
    const interval = opts.intervalMs ?? 3000;
    const deadline = Date.now() + (opts.timeoutMs ?? 30 * 60_000);
    for (;;) {
      const action = await this.getAction(id);
      if (FINAL.has(action.status)) return action;
      if (Date.now() > deadline) throw new SentinelError(`Still ${action.status} after timeout.`, 408);
      if (opts.signal?.aborted) throw new SentinelError("Aborted.", 499);
      await new Promise((r) => setTimeout(r, interval));
    }
  }
}
