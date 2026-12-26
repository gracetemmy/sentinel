import { APPROVAL_TTL_MS, auditHashInput } from "./firewall";
import { canonicalPayload } from "./policy";
import { DEMO_SUPPLIERS } from "./seed";
import { GRANTABLE_ACTIONS, type AuditEvent, type AuditKind, type SentinelState } from "./types";

const RENAMED: Record<string, AuditKind> = {
  "agent.suspended": "agent.paused",
  "action.held": "approval.required",
  "action.denied": "action.blocked",
  "action.executed": "execution.completed",
  "action.failed": "execution.failed",
};

/**
 * Upgrades a stored workspace to the current schema. Schema 2 → 3 adds
 * policy versions, tasks, payload hashes, approval requests and the audit
 * hash chain (which starts at the migration: earlier events were not chained).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function migrateState(raw: any, hash: (s: string) => string, now = new Date()): SentinelState {
  if (raw?.schema === 3) return raw as SentinelState;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const s: any = structuredClone(raw);
  const suppliers = [...s.suppliers];
  for (const sup of DEMO_SUPPLIERS) if (!suppliers.some((x) => x.id === sup.id)) suppliers.push(sup);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const agents = s.agents.map((a: any) => ({
    ...a,
    policyVersion: a.policyVersion ?? 1,
    policyHistory: a.policyHistory ?? [{ version: 1, policy: a.policy, createdAt: a.createdAt }],
    tasks: a.tasks ?? [
      { id: `tsk_${a.id.slice(4)}`, objective: a.description || "General work", actionTypes: [...GRANTABLE_ACTIONS], status: "active" },
    ],
  }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const actions = s.actions.map((r: any) => {
    const agent = agents.find((a: { id: string }) => a.id === r.request.agentId);
    const cur = agent?.policy.currency ?? "USD";
    const request = { ...r.request, taskId: r.request.taskId ?? agent?.tasks[0].id, policyVersion: r.request.policyVersion ?? 1 };
    request.payloadHash = request.payloadHash ?? hash(canonicalPayload(request, suppliers, cur));
    const evaluation = {
      ...r.evaluation,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      checks: r.evaluation.checks.map((c: any) => ({ code: "NOT_APPLICABLE", ...c })),
      reasonCodes: r.evaluation.reasonCodes ?? [],
    };
    const out = { ...r, request, evaluation };
    if ((r.status === "pending_approval" || (r.status === "executing" && r.approval)) && !r.approvalRequest) {
      out.approvalRequest = {
        id: `apr_${request.id.slice(4)}`,
        payloadHash: request.payloadHash,
        requestedAt: request.createdAt,
        expiresAt: new Date(now.getTime() + APPROVAL_TTL_MS).toISOString(),
        approverScope: "workspace_owner",
      };
      if (r.approval) out.approval = { ...r.approval, payloadHash: request.payloadHash };
    }
    return out;
  });

  const audit: AuditEvent[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const e of s.audit as any[]) {
    const base = { ...e, kind: RENAMED[e.kind] ?? e.kind, seq: audit.length + 1, prevHash: audit.at(-1)?.hash ?? "genesis" };
    delete base.hash;
    audit.push({ ...base, hash: hash(auditHashInput(base)) });
  }

  return { schema: 3, agents, suppliers, actions, audit };
}
