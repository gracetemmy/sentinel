"use client";

import Link from "next/link";
import { ArrowRight, Clock3, Link2, ShieldCheck, ShieldX, Workflow } from "lucide-react";
import { ActionList } from "@/components/app/ActionViews";
import { EmptyState, LoadingBlock, Meter, PageHeader, Pill } from "@/components/ui";
import { formatMoney } from "@/lib/engine";
import { useSentinel } from "@/lib/store";
import { useNow } from "@/lib/clock";

export default function OverviewPage() {
  const state = useSentinel();
  const now = useNow();

  if (!state) {
    return (
      <div className="space-y-6">
        <PageHeader title="Overview" />
        <LoadingBlock rows={4} />
      </div>
    );
  }

  const count = (s: string) => state.actions.filter((a) => a.status === s).length;
  const stats = [
    { label: "Requests intercepted", value: state.actions.length, Icon: Workflow, tone: "text-accent" },
    { label: "Executed", value: count("executed") + count("executing"), Icon: ShieldCheck, tone: "text-allow" },
    { label: "Awaiting approval", value: count("pending_approval"), Icon: Clock3, tone: "text-hold" },
    { label: "Blocked or rejected", value: count("denied") + count("rejected") + count("failed"), Icon: ShieldX, tone: "text-deny" },
  ];
  const pending = count("pending_approval");

  return (
    <div className="space-y-8">
      <PageHeader
        title="Overview"
        description="Every action your agents attempt, and what SENTINEL decided before it ran."
        actions={
          <Link href="/app/console" className="btn btn-primary">
            Open console <ArrowRight className="h-4 w-4" />
          </Link>
        }
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className="panel p-4 sm:p-5">
            <div className="flex items-center justify-between">
              <span className="text-xs text-muted">{s.label}</span>
              <s.Icon className={`h-4 w-4 ${s.tone}`} aria-hidden />
            </div>
            <div className="mt-3 font-mono text-3xl font-semibold tracking-tight">{s.value}</div>
          </div>
        ))}
      </div>

      {pending > 0 && (
        <Link
          href="/app/approvals"
          className="flex items-center justify-between gap-4 rounded-xl border border-hold/25 bg-hold/5 px-5 py-4 text-sm transition-colors hover:bg-hold/10"
        >
          <span className="flex items-center gap-3">
            <Clock3 className="h-5 w-5 text-hold" aria-hidden />
            {pending} action{pending === 1 ? " is" : "s are"} waiting for a human decision.
          </span>
          <span className="flex items-center gap-1 font-medium text-hold">
            Review <ArrowRight className="h-4 w-4" />
          </span>
        </Link>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.8fr)]">
        <section className="min-w-0">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-semibold">Agent authority</h2>
            <Link href="/app/agents" className="text-xs text-cyan hover:underline">
              Manage
            </Link>
          </div>
          <div className="space-y-3">
            {state.agents.map((a) => {
              const m = (n: number) => formatMoney(n, a.policy.currency);
              const expired = new Date(a.policy.expiresAt).getTime() <= now;
              return (
                <Link key={a.id} href={`/app/agents/${a.id}`} className="panel block p-4 transition-colors hover:border-accent/25">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-medium">{a.name}</div>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        <Pill tone={a.source === "external" ? "cyan" : "accent"}>{a.source === "external" ? "External · API" : "In SENTINEL"}</Pill>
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
                    <div className="shrink-0 whitespace-nowrap text-right font-mono text-xs text-muted">
                      {m(a.spent)}
                      <div className="text-subtle">of {m(a.policy.budget)}</div>
                    </div>
                  </div>
                  <div className="mt-3">
                    <Meter value={a.spent} reserved={a.reserved} max={a.policy.budget} />
                  </div>
                  {a.reserved > 0 && <div className="mt-1.5 text-[11px] text-hold">{m(a.reserved)} reserved by pending approvals</div>}
                </Link>
              );
            })}
          </div>
        </section>

        <section className="min-w-0">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-semibold">Recent activity</h2>
            <Link href="/app/activity" className="text-xs text-cyan hover:underline">
              View all
            </Link>
          </div>
          {state.actions.length === 0 ? (
            <EmptyState
              title="No actions yet"
              body="When an agent requests an action, it shows up here with the decision SENTINEL made."
              action={
                <Link href="/app/console" className="btn btn-primary btn-sm">
                  Send a first request
                </Link>
              }
            />
          ) : (
            <ActionList records={state.actions.slice(0, 6)} state={state} compact />
          )}
        </section>
      </div>
    </div>
  );
}
