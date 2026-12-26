"use client";

import { useState } from "react";
import { Download } from "lucide-react";
import { ActionDetailModal } from "@/components/app/ActionViews";
import { EmptyState, LoadingBlock, PageHeader, cx } from "@/components/ui";
import type { AuditKind } from "@/lib/engine";
import { useSentinel } from "@/lib/store";

const GROUPS: { id: string; label: string; kinds: AuditKind[] }[] = [
  { id: "all", label: "All events", kinds: [] },
  { id: "decisions", label: "Decisions", kinds: ["action.requested", "action.allowed", "action.blocked", "action.duplicate"] },
  { id: "approvals", label: "Approvals", kinds: ["approval.required", "approval.granted", "approval.rejected", "approval.expired"] },
  {
    id: "execution",
    label: "Execution",
    kinds: ["execution.started", "execution.completed", "execution.failed", "transaction.submitted", "transaction.confirmed"],
  },
  {
    id: "config",
    label: "Agents & policy",
    kinds: [
      "agent.created",
      "agent.paused",
      "agent.resumed",
      "agent.revoked",
      "policy.created",
      "policy.updated",
      "policy.activated",
      "agent.key_rotated",
      "agent.anchored",
      "agent.vault_revoked",
      "agent.chain_status",
      "agent.escalation_blocked",
      "account.funded",
    ],
  },
];

const TONE: Partial<Record<AuditKind, string>> = {
  "action.allowed": "bg-allow",
  "execution.completed": "bg-allow",
  "transaction.confirmed": "bg-allow",
  "approval.granted": "bg-allow",
  "approval.required": "bg-hold",
  "approval.expired": "bg-hold",
  "agent.paused": "bg-hold",
  "action.blocked": "bg-deny",
  "approval.rejected": "bg-deny",
  "agent.revoked": "bg-deny",
  "execution.failed": "bg-deny",
  "agent.anchored": "bg-cyan",
  "agent.vault_revoked": "bg-deny",
  "agent.chain_status": "bg-hold",
  "agent.escalation_blocked": "bg-deny",
  "account.funded": "bg-allow",
  "transaction.submitted": "bg-cyan",
};

export default function AuditPage() {
  const state = useSentinel();
  const [group, setGroup] = useState("all");
  const [agentId, setAgentId] = useState("all");
  const [openAction, setOpenAction] = useState<string | null>(null);

  if (!state) {
    return (
      <div className="space-y-6">
        <PageHeader title="Audit log" />
        <LoadingBlock rows={6} />
      </div>
    );
  }

  const g = GROUPS.find((x) => x.id === group)!;
  const events = [...state.audit]
    .reverse()
    .filter((e) => (g.kinds.length === 0 || g.kinds.includes(e.kind)) && (agentId === "all" || e.agentId === agentId));
  const agentName = (id?: string) => state.agents.find((a) => a.id === id)?.name ?? "—";

  function exportJson() {
    const blob = new Blob([JSON.stringify(state!.audit, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sentinel-audit-${new Date().toISOString().slice(0, 19).replace(/:/g, "")}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Audit log"
        description="An ordered, append-only record of requests, checks, decisions, approvals and outcomes."
        actions={
          <button className="btn btn-ghost" onClick={exportJson} disabled={state.audit.length === 0}>
            <Download className="h-4 w-4" aria-hidden /> Export JSON
          </button>
        }
      />

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div role="group" aria-label="Filter events" className="flex flex-wrap gap-1.5">
          {GROUPS.map((x) => (
            <button
              key={x.id}
              onClick={() => setGroup(x.id)}
              aria-pressed={group === x.id}
              className={cx(
                "rounded-full border px-3 py-1 text-xs transition-colors",
                group === x.id ? "border-accent/50 bg-accent/15 text-fg" : "border-fg/10 text-muted hover:text-fg",
              )}
            >
              {x.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="audit-agent" className="text-xs text-muted">
            Agent
          </label>
          <select id="audit-agent" className="field w-auto py-1.5 text-xs" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            <option value="all">All agents</option>
            {state.agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {events.length === 0 ? (
        <EmptyState showCompanion={false} title="No events" body="No audit events match this filter." />
      ) : (
        <div className="panel overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="border-b hairline text-left text-xs text-subtle">
              <tr>
                <th className="w-16 px-4 py-3 font-medium">#</th>
                <th className="w-44 px-4 py-3 font-medium">Time</th>
                <th className="w-40 px-4 py-3 font-medium">Event</th>
                <th className="w-44 px-4 py-3 font-medium">Agent</th>
                <th className="w-36 px-4 py-3 font-medium">Actor</th>
                <th className="px-4 py-3 font-medium">Details</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.id} className="border-b hairline align-top last:border-0">
                  <td className="px-4 py-3 font-mono text-xs text-subtle">{e.seq}</td>
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-muted">{new Date(e.at).toLocaleString()}</td>
                  <td className="px-4 py-3">
                    <span className="inline-flex items-center gap-2 font-mono text-xs">
                      <span className={cx("h-1.5 w-1.5 rounded-full", TONE[e.kind] ?? "bg-accent")} aria-hidden />
                      {e.kind}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-muted">{agentName(e.agentId)}</td>
                  <td className="px-4 py-3 text-xs text-muted">{e.actor ?? "SENTINEL"}</td>
                  <td className="px-4 py-3">
                    <span className="text-fg/90">{e.summary}</span>
                    {e.actionId && (
                      <button className="ml-2 text-xs text-cyan hover:underline" onClick={() => setOpenAction(e.actionId!)}>
                        View action
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ActionDetailModal
        record={state.actions.find((r) => r.request.id === openAction) ?? null}
        state={state}
        onClose={() => setOpenAction(null)}
      />
    </div>
  );
}
