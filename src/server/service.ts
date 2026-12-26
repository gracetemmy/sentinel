import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import {
  actionSpends,
  completeExecution,
  decideApproval,
  executionStatusOf,
  expireApprovals,
  toMinor,
  failExecution,
  FirewallError,
  submitAction,
  type ActionRecord,
  type ActionRequestInput,
  type Ctx,
  type RequestChannel,
  type SentinelState,
} from "@/lib/engine";
import { checkPasscode, mutate, sha256 } from "./auth";
import { ONCHAIN_APPROVAL_TTL_MS, toMist } from "@/lib/sui-shared";
import { agentExecute } from "./sui";

export const ctxFor = (actor?: string): Ctx => ({ now: new Date(), newId: () => randomUUID(), hash: sha256, actor });

export function jsonError(message: string, status = 400, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ error: message, ...extra }, { status });
}

/** Maps thrown errors to JSON responses. */
export function handleError(e: unknown) {
  if (e instanceof FirewallError) return jsonError(e.message, e.status, { fields: e.errors, ...(e.code ? { code: e.code } : {}) });
  console.error(e);
  return jsonError(e instanceof Error ? e.message : "Unexpected error.", 500);
}

/**
 * Submits a request through the firewall inside one write transaction (so
 * concurrent requests cannot overspend). For agents anchored on Sui an
 * allowed payment is then signed by the agent's managed key (gas sponsored by
 * SENTINEL) against its vault, which re-enforces every limit on-chain; the
 * verified effects settle the record.
 */
export async function submitThroughFirewall(
  workspaceId: string,
  input: ActionRequestInput,
  channel: RequestChannel,
  actor: string,
): Promise<{ state: SentinelState; record: ActionRecord; duplicate: boolean }> {
  const first = await mutate(workspaceId, (s) => {
    const r = submitAction(expireApprovals(s, ctxFor("system")), { ...input, channel }, ctxFor(actor));
    return { state: r.state, result: { record: r.record, duplicate: !!r.duplicate } };
  });
  let state = first.state;
  let record = first.result.record;
  const duplicate = first.result.duplicate;

  if (!duplicate && record.status === "executing" && !record.approval) {
    const agent = state.agents.find((a) => a.id === record.request.agentId)!;
    const supplier = state.suppliers.find((s) => s.id === record.request.supplierId)!;
    try {
      const digest = await agentExecute(workspaceId, agent.id, agent.chain!, {
        requestRef: record.request.id,
        supplier: supplier.suiAddress,
        amountSui: record.request.amount ?? 0,
      });
      ({ state, result: record } = await mutate(workspaceId, (s) => {
        const r = completeExecution(s, record.request.id, { network: agent.chain!.network, digest, signer: "agent" }, ctxFor("managed signer"));
        return { state: r.state, result: r.record };
      }));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      ({ state, result: record } = await mutate(workspaceId, (s) => {
        const next = failExecution(s, record.request.id, msg, ctxFor("managed signer"));
        return { state: next, result: next.actions.find((a) => a.request.id === record.request.id)! };
      }));
    }
  }
  return { state, record, duplicate };
}

const DECISION = { allow: "ALLOW", require_approval: "REQUIRE_APPROVAL", deny: "BLOCK" } as const;

/** Public shape of an action for the v1 API: authorization and execution are reported separately. */
export function publicAction(r: ActionRecord, state: SentinelState, extra: { duplicate?: boolean } = {}) {
  const agent = state.agents.find((a) => a.id === r.request.agentId);
  const currency = agent?.policy.currency ?? "USD";
  const spends = actionSpends(r.request.type);
  return {
    action_id: r.request.id,
    decision: DECISION[r.evaluation.decision],
    reason_codes: r.evaluation.reasonCodes,
    reason: r.evaluation.reason,
    policy_version: r.request.policyVersion,
    status: r.status,
    execution_status: executionStatusOf(r),
    ...(extra.duplicate ? { idempotent_replay: true } : {}),
    approval_id: r.approvalRequest?.id ?? null,
    payload_hash: r.request.payloadHash,
    approval_expires_at: r.approvalRequest?.expiresAt ?? null,
    request: {
      agent_id: r.request.agentId,
      task_id: r.request.taskId ?? null,
      action_type: r.request.type,
      supplier_id: r.request.supplierId ?? null,
      amount_minor: spends && typeof r.request.amount === "number" ? toMinor(r.request.amount, currency) : null,
      amount: spends ? (r.request.amount ?? null) : null,
      currency,
      description: r.request.description,
      idempotency_key: r.request.idempotencyKey ?? null,
      created_at: r.request.createdAt,
    },
    checks: r.evaluation.checks.map((c) => ({ id: c.id, status: c.status, code: c.code, detail: c.detail })),
    approval: r.approval
      ? {
          decision: r.approval.decision,
          decided_by: r.approval.decidedBy,
          decided_at: r.approval.decidedAt,
          verified_by: r.approval.verifiedBy,
          payload_hash: r.approval.payloadHash ?? null,
          note: r.approval.note,
        }
      : null,
    execution: r.execution
      ? {
          reference: r.execution.reference,
          executed_at: r.execution.executedAt,
          simulated: r.execution.simulated,
          chain: r.execution.chain ?? null,
        }
      : null,
    attempts: r.attempts ?? [],
    failure: r.failure ?? null,
  };
}

/**
 * A human decision on a pending approval, used by the dashboard and by
 * POST /api/v1/approvals/:id/{approve,reject}. The approver is the signed-in
 * workspace owner and must prove their approval passcode. If payloadHash is
 * given, it must match the pending approval's bound payload exactly.
 */
export async function decideAsOwner(
  user: { id: string; name: string; workspaceId: string },
  actionOrApprovalId: string,
  decision: "approved" | "rejected",
  input: { passcode: string; note?: string; payloadHash?: string },
) {
  const pass = await checkPasscode(user.id, input.passcode);
  if (!pass.ok) return { error: jsonError(pass.error, pass.status, { code: "passcode" }) } as const;
  const { state, result } = await mutate(user.workspaceId, (s) => {
    const r = decideApproval(
      s,
      actionOrApprovalId,
      decision,
      { id: user.id, name: user.name, note: input.note ?? "", payloadHash: input.payloadHash },
      ctxFor(user.name),
    );
    return { state: r.state, result: r.record };
  });
  let signature = null;
  const agent = state.agents.find((a) => a.id === result.request.agentId);
  if (result.status === "executing" && agent?.chain) {
    const supplier = state.suppliers.find((s) => s.id === result.request.supplierId)!;
    signature = {
      actionId: result.request.id,
      packageId: agent.chain.packageId,
      profileId: agent.chain.profileId ?? null,
      vaultId: agent.chain.vaultId,
      owner: agent.chain.owner,
      network: agent.chain.network,
      supplier: supplier.suiAddress,
      amountMist: toMist(result.request.amount ?? 0).toString(),
      payloadHash: result.request.payloadHash,
      expiresAtMs: Date.now() + ONCHAIN_APPROVAL_TTL_MS,
    };
  }
  return { state, record: result, signature } as const;
}

/** Sweeps expired approvals if any are due (cheap no-op otherwise). */
export async function sweepExpired(workspaceId: string, state: SentinelState): Promise<SentinelState> {
  const now = new Date();
  if (!state.actions.some((r) => r.status === "pending_approval" && r.approvalRequest && new Date(r.approvalRequest.expiresAt) <= now)) return state;
  return (await mutate(workspaceId, (s) => ({ state: expireApprovals(s, ctxFor("system")), result: null }))).state;
}
