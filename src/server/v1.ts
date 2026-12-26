import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import {
  ACTION_TYPES,
  dailyUsedMinor,
  FirewallError,
  recordEscalationAttempt,
  fromMinor,
  policyBands,
  toMinor,
  touchIntegration,
  type ActionType,
  type Agent,
  type SentinelState,
} from "@/lib/engine";
import { getSessionUser, mutate, readState, resolveApiKey } from "./auth";
import { ctxFor, handleError, jsonError, publicAction, submitThroughFirewall, sweepExpired } from "./service";

/** Resolves the calling agent from its API key. The agent id is never taken from the request body. */
export async function authenticateAgent(req: NextRequest) {
  const key = await resolveApiKey(req);
  if (!key) return { error: jsonError("Missing or invalid API key. Send `Authorization: Bearer sk_sentinel_…`.", 401, { code: "UNAUTHENTICATED" }) } as const;
  const { state } = await readState(key.workspaceId);
  const agent = state.agents.find((a) => a.id === key.agentId);
  if (!agent) return { error: jsonError("This API key's agent no longer exists.", 401, { code: "UNKNOWN_AGENT" }) } as const;
  return { workspaceId: key.workspaceId, agent, state } as const;
}

/**
 * Owner endpoints: the signed-in human (session cookie) who owns the workspace.
 * An agent key presented here is refused, and the attempt is written to the
 * audit trail: agents cannot change their own policy, suppliers or funds.
 */
export async function authenticateOwner(req: NextRequest, attempted = "use an owner-only endpoint") {
  const user = await getSessionUser(req);
  if (!user) {
    const key = await resolveApiKey(req);
    if (key) {
      await mutate(key.workspaceId, (s) => ({ state: recordEscalationAttempt(s, key.agentId, attempted, ctxFor(key.agentId)), result: null }));
      return { error: jsonError("Agents cannot perform owner actions. This attempt was recorded.", 403, { code: "SELF_MODIFICATION_BLOCKED" }) } as const;
    }
    return { error: jsonError("Sign in as the workspace owner (session cookie) to use this endpoint.", 401, { code: "UNAUTHENTICATED" }) } as const;
  }
  const state = await sweepExpired(user.workspaceId, (await readState(user.workspaceId)).state);
  return { user, state } as const;
}

export function publicAgent(auth: { agent: Agent; state?: SentinelState }) {
  const a = auth.agent;
  const cur = a.policy.currency;
  const history = auth.state?.actions ?? [];
  const bands = policyBands(a, history);
  const minor = (n: number | undefined) => (n === undefined ? null : toMinor(n, cur));
  return {
    id: a.id,
    name: a.name,
    source: a.source,
    status: a.status,
    policy_version: a.policyVersion,
    policy:
      a.policyVersion > 0
        ? {
            currency: cur,
            total_budget_minor: minor(a.policy.budget),
            daily_limit_minor: minor(a.policy.dailyLimit),
            max_purchase_minor: minor(a.policy.perActionLimit),
            over_transaction_limit: a.policy.overLimit ?? "block",
            approval_threshold_minor: minor(a.policy.approvalThreshold),
            approval_when: a.policy.approvalWhen ?? "at_or_above",
            approved_supplier_ids: a.policy.approvedSupplierIds,
            allowed_actions: a.policy.allowedActions,
            expires_at: a.policy.expiresAt,
          }
        : null,
    tasks: a.tasks.map((t) => ({ id: t.id, objective: t.objective, status: t.status, action_types: t.actionTypes, supplier_categories: t.supplierCategories ?? null })),
    balance:
      a.balance === undefined
        ? null
        : { balance_minor: toMinor(a.balance, cur), available_minor: toMinor(bands.available ?? 0, cur), currency: cur },
    budget: {
      spent_minor: toMinor(a.spent, cur),
      reserved_minor: toMinor(a.reserved, cur),
      remaining_minor: toMinor(bands.remaining, cur),
      daily_used_minor: a.policy.dailyLimit === undefined ? null : dailyUsedMinor(a.id, cur, history, new Date()),
      daily_remaining_minor: bands.dailyRemaining === undefined ? null : toMinor(bands.dailyRemaining, cur),
    },
    chain: a.chain ? { network: a.chain.network, vault_id: a.chain.vaultId, owner: a.chain.owner } : null,
    created_at: a.createdAt,
  };
}

const TYPE_ALIASES: Record<string, ActionType> = {
  purchase: "purchase.request",
  payment: "payment.initiate",
  research: "supplier.research",
  search_suppliers: "supplier.research",
  compare_prices: "price.compare",
  check_stock: "stock.check",
  purchase_order: "purchase_order.create",
  change_permissions: "permissions.change",
  add_supplier: "supplier.approve",
  transfer_funds: "account.fund",
};

/**
 * POST /api/v1/actions/authorize (and the legacy POST /api/v1/actions).
 * Authenticates the agent by its key, evaluates the request and returns the
 * decision. `legacy` accepts a decimal `amount` instead of `amount_minor`.
 */
export async function handleAuthorize(req: NextRequest, legacy: boolean) {
  const auth = await authenticateAgent(req);
  if ("error" in auth) return auth.error;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonError("Body must be JSON.");
  }
  const agent = auth.agent;
  const cur = agent.policy.currency;
  if (body.agent_id !== undefined && body.agent_id !== agent.id)
    return jsonError("agent_id does not match the agent this API key belongs to.", 403, { code: "AGENT_MISMATCH" });

  const rawType = String(body.action_type ?? body.type ?? "");
  const type = (TYPE_ALIASES[rawType] ?? rawType) as ActionType;
  if (!ACTION_TYPES.some((t) => t.id === type))
    return jsonError(`Unknown action_type. Use one of: ${[...Object.keys(TYPE_ALIASES), ...ACTION_TYPES.map((t) => t.id)].join(", ")}.`, 400, {
      code: "INVALID_ACTION_TYPE",
    });

  let amount: number | undefined;
  if (body.amount_minor !== undefined) {
    if (!Number.isSafeInteger(body.amount_minor)) return jsonError("amount_minor must be an integer in the currency's smallest unit.", 400, { code: "INVALID_AMOUNT" });
    amount = fromMinor(body.amount_minor as number, cur);
  } else if (body.amount !== undefined) {
    if (!legacy) return jsonError("Send amount_minor (integer minor units), not a decimal amount.", 400, { code: "INVALID_AMOUNT" });
    if (typeof body.amount !== "number") return jsonError("`amount` must be a number.", 400, { code: "INVALID_AMOUNT" });
    amount = body.amount;
  }
  if (body.currency !== undefined && body.currency !== cur)
    return jsonError(`This agent's policy is in ${cur}; the request says ${String(body.currency)}.`, 400, { code: "CURRENCY_MISMATCH" });

  const idempotencyKey = typeof body.idempotency_key === "string" ? body.idempotency_key : undefined;
  if (!legacy && !idempotencyKey) return jsonError("idempotency_key is required.", 400, { code: "MISSING_IDEMPOTENCY_KEY" });

  try {
    await mutate(auth.workspaceId, (s) => ({ state: touchIntegration(s, agent.id, ctxFor()), result: null }));
    const { state, record, duplicate } = await submitThroughFirewall(
      auth.workspaceId,
      {
        agentId: agent.id,
        type,
        supplierId: typeof (body.supplier_id ?? body.supplierId) === "string" ? String(body.supplier_id ?? body.supplierId).slice(0, 60) : undefined,
        amount,
        description: typeof body.description === "string" ? body.description.slice(0, 200) : "",
        taskId: typeof body.task_id === "string" ? body.task_id.slice(0, 60) : undefined,
        idempotencyKey,
      },
      "api",
      agent.id,
    );
    const out: Record<string, unknown> = publicAction(record, state, { duplicate });
    // The gateway never accepts an agent's claim that it was approved.
    if (typeof body.approval_id === "string") {
      const claimed = state.actions.find((r) => r.approvalRequest?.id === body.approval_id && r.request.agentId === agent.id);
      out.approval_claim = {
        approval_id: body.approval_id,
        accepted: false,
        code: !claimed ? "UNKNOWN_APPROVAL" : claimed.approvalRequest!.payloadHash !== record.request.payloadHash ? "APPROVAL_PAYLOAD_MISMATCH" : "APPROVAL_NOT_TRANSFERABLE",
        detail: "Approvals authorize one exact stored action and are executed by SENTINEL when granted; they cannot be presented to authorize another request.",
      };
    }
    return NextResponse.json(out, { status: duplicate ? 200 : 201 });
  } catch (e) {
    return handleError(e);
  }
}

/**
 * Reads an assignment-style policy body (integer minor units) into a Policy.
 * Accepts: { currency, total_budget_minor, daily_limit_minor?, max_purchase_minor?,
 *   approval_threshold_minor, approved_supplier_ids, allowed_actions?, expires_at? | expires_in_days? }
 */
export function parsePolicyBody(b: Record<string, unknown>, now = new Date()): import("@/lib/engine").Policy {
  const currency = typeof b.currency === "string" ? b.currency.toUpperCase().slice(0, 8) : "USD";
  const minorField = (k: string, required: boolean): number | undefined => {
    const v = b[k];
    if (v === undefined || v === null) {
      if (required) throw new FirewallError(`${k} is required.`, [{ field: k, message: "Required." }], 400, "INVALID_POLICY");
      return undefined;
    }
    if (!Number.isSafeInteger(v) || (v as number) < 0)
      throw new FirewallError(`${k} must be a non-negative integer in minor units.`, [{ field: k, message: "Integer minor units." }], 400, "INVALID_POLICY");
    return fromMinor(v as number, currency);
  };
  const budget = minorField("total_budget_minor", true)!;
  const actions = Array.isArray(b.allowed_actions)
    ? (b.allowed_actions as unknown[]).map((a) => TYPE_ALIASES[String(a)] ?? (String(a) as ActionType))
    : (["supplier.research", "purchase.request"] as ActionType[]);
  let expiresAt: string;
  if (typeof b.expires_at === "string") expiresAt = b.expires_at;
  else {
    const days = typeof b.expires_in_days === "number" ? b.expires_in_days : 7;
    expiresAt = new Date(now.getTime() + days * 86_400_000).toISOString();
  }
  return {
    currency,
    budget,
    dailyLimit: minorField("daily_limit_minor", false),
    perActionLimit: minorField("max_purchase_minor", false) ?? budget,
    ...(b.over_transaction_limit === "approval" ? { overLimit: "approval" as const } : {}),
    approvalThreshold: minorField("approval_threshold_minor", true)!,
    ...(b.approval_when === "above" ? { approvalWhen: "above" as const } : {}),
    approvedSupplierIds: Array.isArray(b.approved_supplier_ids) ? (b.approved_supplier_ids as unknown[]).map(String) : [],
    allowedActions: actions,
    expiresAt,
  };
}

export async function readJson(req: NextRequest): Promise<Record<string, unknown> | null> {
  try {
    const v = await req.json();
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
