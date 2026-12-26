"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowUpRight, Bot, Link2, Plug, Plus } from "lucide-react";
import { Sparkline } from "@/components/app/charts";
import { ApiKeyReveal, CreateAgentModal } from "@/components/app/CreateAgent";
import { EmptyState, LoadingBlock, Meter, PageHeader, Pill, cx, relativeTime } from "@/components/ui";
import { formatMoney, policyBands } from "@/lib/engine";
import { useNow } from "@/lib/clock";
import { useSentinel } from "@/lib/store";

export default function AgentsPage() {
  const state = useSentinel();
  const now = useNow();
  const router = useRouter();
  const [createOpen, setCreateOpen] = useState(false);
  const [reveal, setReveal] = useState<{ key: string; agentId: string } | null>(null);

  if (!state || !now) {
    return (
      <div className="space-y-6">
        <PageHeader title="Agents" />
        <LoadingBlock rows={3} />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <PageHeader
        title="Agents"
        description="Every agent has its own identity and a policy that bounds its authority. Open one to explore its spending, decisions and limits."
        actions={
          <button className="btn btn-primary" onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" aria-hidden /> New agent
          </button>
        }
      />

      {state.agents.length === 0 ? (
        <EmptyState
          title="No agents yet"
          body="Create an agent that runs inside SENTINEL, or register one built by an external developer."
          action={
            <button className="btn btn-primary btn-sm" onClick={() => setCreateOpen(true)}>
              Create an agent
            </button>
          }
        />
      ) : (
        <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {state.agents.map((a) => {
            const m = (n: number) => formatMoney(n, a.policy.currency);
            const bands = policyBands(a, state.actions);
            const mine = state.actions.filter((r) => r.request.agentId === a.id);
            const pending = mine.filter((r) => r.status === "pending_approval").length;
            const denied = mine.filter((r) => r.status === "denied").length;
            const expired = new Date(a.policy.expiresAt).getTime() <= now;
            return (
              <li key={a.id}>
                <Link
                  href={`/app/agents/${a.id}`}
                  className="panel group flex h-full flex-col p-5 transition-[border-color,transform,background-color] hover:-translate-y-0.5 hover:border-accent/35 hover:bg-ink-800/80"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <span
                        className={cx(
                          "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border",
                          a.source === "external" ? "border-cyan/25 bg-cyan/10 text-cyan" : "border-accent/25 bg-accent/10 text-accent",
                        )}
                      >
                        {a.source === "external" ? <Plug className="h-5 w-5" aria-hidden /> : <Bot className="h-5 w-5" aria-hidden />}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate font-semibold">{a.name}</div>
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          <Pill tone={a.source === "external" ? "cyan" : "accent"}>{a.source === "external" ? "External · API" : "Runs in SENTINEL"}</Pill>
                          {a.chain && (
                            <Pill tone="cyan">
                              <Link2 className="h-3 w-3" aria-hidden /> On Sui
                            </Pill>
                          )}
                          {a.status === "suspended" && <Pill>Paused</Pill>}
                          {a.status === "revoked" && <Pill>Revoked</Pill>}
                          {expired && <Pill>Expired</Pill>}
                        </div>
                      </div>
                    </div>
                    <ArrowUpRight className="h-4 w-4 shrink-0 text-subtle transition-colors group-hover:text-cyan" aria-hidden />
                  </div>

                  <div className="mt-5 flex items-end justify-between gap-3">
                    <div>
                      <div className="font-mono text-xl font-semibold">{m(a.spent)}</div>
                      <div className="text-xs text-muted">of {m(a.policy.budget)} budget</div>
                    </div>
                    <Sparkline agent={a} state={state} now={now} />
                  </div>
                  <div className="mt-3">
                    <Meter value={a.spent} reserved={a.reserved} max={a.policy.budget} />
                  </div>

                  <dl className="mt-4 grid grid-cols-3 gap-2 border-t hairline pt-4 text-xs">
                    <div>
                      <dt className="text-subtle">Auto-allow</dt>
                      <dd className="mt-0.5 font-mono">&lt; {m(bands.approvalAt)}</dd>
                    </div>
                    <div>
                      <dt className="text-subtle">Pending</dt>
                      <dd className={cx("mt-0.5 font-mono", pending > 0 && "text-hold")}>{pending}</dd>
                    </div>
                    <div>
                      <dt className="text-subtle">Denied</dt>
                      <dd className="mt-0.5 font-mono">{denied}</dd>
                    </div>
                  </dl>
                  {a.integration && (
                    <p className="mt-3 text-[11px] text-subtle">
                      {a.integration.lastSeenAt ? `Last API call ${relativeTime(a.integration.lastSeenAt, now)}` : "Waiting for its first API call"}
                    </p>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      <CreateAgentModal
        open={createOpen}
        state={state}
        onClose={() => setCreateOpen(false)}
        onCreated={(agentId, apiKey) => {
          setCreateOpen(false);
          if (apiKey) setReveal({ key: apiKey, agentId });
          else router.push(`/app/agents/${agentId}`);
        }}
      />
      <ApiKeyReveal
        apiKey={reveal?.key ?? null}
        onClose={() => {
          const id = reveal?.agentId;
          setReveal(null);
          if (id) router.push(`/app/agents/${id}?tab=integration`);
        }}
      />
    </div>
  );
}
