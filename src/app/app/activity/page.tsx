"use client";

import Link from "next/link";
import { useState } from "react";
import { ActionList } from "@/components/app/ActionViews";
import { EmptyState, LoadingBlock, PageHeader, cx } from "@/components/ui";
import type { ActionStatus } from "@/lib/engine";
import { useSentinel } from "@/lib/store";

const FILTERS: { id: "all" | ActionStatus; label: string }[] = [
  { id: "all", label: "All" },
  { id: "executed", label: "Executed" },
  { id: "pending_approval", label: "Awaiting approval" },
  { id: "denied", label: "Blocked" },
  { id: "rejected", label: "Rejected" },
  { id: "executing", label: "Executing on Sui" },
  { id: "failed", label: "Failed" },
];

export default function ActivityPage() {
  const state = useSentinel();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("all");
  const [agentId, setAgentId] = useState("all");

  if (!state) {
    return (
      <div className="space-y-6">
        <PageHeader title="Activity" />
        <LoadingBlock rows={5} />
      </div>
    );
  }

  const records = state.actions.filter(
    (r) => (filter === "all" || r.status === filter) && (agentId === "all" || r.request.agentId === agentId),
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Activity" description="Every request agents made and the decision SENTINEL applied. Select a row for the full trace." />

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div role="group" aria-label="Filter by status" className="flex flex-wrap gap-1.5">
          {FILTERS.map((f) => {
            const n = f.id === "all" ? state.actions.length : state.actions.filter((r) => r.status === f.id).length;
            return (
              <button
                key={f.id}
                onClick={() => setFilter(f.id)}
                aria-pressed={filter === f.id}
                className={cx(
                  "rounded-full border px-3 py-1 text-xs transition-colors",
                  filter === f.id ? "border-accent/50 bg-accent/15 text-fg" : "border-fg/10 text-muted hover:text-fg",
                )}
              >
                {f.label} <span className="ml-1 font-mono text-subtle">{n}</span>
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="act-agent" className="text-xs text-muted">
            Agent
          </label>
          <select id="act-agent" className="field w-auto py-1.5 text-xs" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            <option value="all">All agents</option>
            {state.agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {state.actions.length === 0 ? (
        <EmptyState
          title="No activity yet"
          body="Send a request from the Console, or from an external agent through the API, to see the firewall at work."
          action={
            <Link href="/app/console" className="btn btn-primary btn-sm">
              Open the Console
            </Link>
          }
        />
      ) : records.length === 0 ? (
        <EmptyState showCompanion={false} title="No matching requests" body="Try a different filter." />
      ) : (
        <ActionList records={records} state={state} />
      )}
    </div>
  );
}
