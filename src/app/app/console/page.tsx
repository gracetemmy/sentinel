"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { ArrowRight, Bot, Search, Send, ShieldQuestion } from "lucide-react";
import { ActionDetail } from "@/components/app/ActionViews";
import { EmptyState, LoadingBlock, PageHeader, Pill, cx, toast } from "@/components/ui";
import {
  ACTION_TYPES,
  DEMO_CATALOG,
  actionSpends,
  formatMoney,
  type ActionRecord,
  type ActionType,
  type CatalogNeed,
} from "@/lib/engine";
import { ApiError, sentinel, useSentinel } from "@/lib/store";

type Mode = "scenario" | "custom";

export default function ConsolePage() {
  const state = useSentinel();
  const [mode, setMode] = useState<Mode>("scenario");
  const [agentId, setAgentId] = useState<string>("");
  const [needId, setNeedId] = useState(DEMO_CATALOG[0].id);
  const [research, setResearch] = useState<{ needId: string; agentId: string; allowed: boolean } | null>(null);
  const [lastId, setLastId] = useState<string | null>(null);

  if (!state) {
    return (
      <div className="space-y-6">
        <PageHeader title="Demo console" />
        <LoadingBlock rows={4} />
      </div>
    );
  }

  const agents = state.agents.filter((a) => a.source === "dashboard");
  const externalCount = state.agents.length - agents.length;
  const selectedAgentId = agentId || agents[0]?.id || "";
  const agent = agents.find((a) => a.id === selectedAgentId);
  const last = state.actions.find((a) => a.request.id === lastId) ?? null;
  const need = DEMO_CATALOG.find((n) => n.id === needId)!;
  const researched: CatalogNeed | null =
    research && research.allowed && research.agentId === selectedAgentId ? DEMO_CATALOG.find((n) => n.id === research.needId) ?? null : null;

  const send = (input: Parameters<typeof sentinel.submitAction>[0]) => submitAndReport(input, setLastId);

  async function runResearch() {
    if (!agent) return;
    const record = await send({ agentId: agent.id, type: "supplier.research", description: need.title });
    if (record) setResearch({ needId: need.id, agentId: agent.id, allowed: record.status === "executed" });
  }

  function requestPurchase(supplierId: string, amount: number) {
    if (!agent || !researched) return;
    void send({ agentId: agent.id, type: "purchase.request", supplierId, amount, description: researched.title });
  }

  if (agents.length === 0) {
    return (
      <div className="space-y-6">
        <PageHeader title="Demo console" />
        <EmptyState
          title="No dashboard agents to act as"
          body="The Console drives agents that run inside SENTINEL. External agents send requests through the API with their own key."
          action={
            <Link href="/app/agents" className="btn btn-primary btn-sm">
              Go to agents
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <PageHeader
        title="Demo console"
        description="Drive an agent that runs inside SENTINEL and send its requests through the Action Firewall. Purchases are simulated; payments from a Sui-anchored agent are real on-chain transfers."
      />

      <div className="grid gap-6 xl:grid-cols-[1.05fr_1fr]">
        <div className="space-y-5">
          {/* Agent picker */}
          <div className="panel p-5">
            <label className="label" htmlFor="console-agent">
              Acting as
            </label>
            <select
              id="console-agent"
              className="field"
              value={selectedAgentId}
              onChange={(e) => {
                setAgentId(e.target.value);
                setResearch(null);
              }}
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                  {a.chain ? " · on Sui" : ""}
                </option>
              ))}
            </select>
            {externalCount > 0 && (
              <p className="mt-2 text-xs text-subtle">
                {externalCount} external agent{externalCount > 1 ? "s are" : " is"} not listed: they act through the API with
                their own key, and the firewall denies Console requests in their name.
              </p>
            )}
            {agent && (
              <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                <Bot className="h-3.5 w-3.5 text-cyan" aria-hidden />
                <span className="font-mono">{agent.id}</span>
                {agent.status === "suspended" && <Pill>Paused</Pill>}
                {agent.status === "revoked" && <Pill>Revoked</Pill>}
                <span className="mx-1 text-subtle">·</span>
                Permitted: {agent.policy.allowedActions.map((t) => ACTION_TYPES.find((x) => x.id === t)?.label).join(", ")}
              </div>
            )}
          </div>

          {/* Mode tabs */}
          <div role="tablist" aria-label="Request mode" className="inline-flex rounded-xl border hairline bg-ink-900/60 p-1">
            {(
              [
                ["scenario", "Procurement scenario"],
                ["custom", "Custom request"],
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                role="tab"
                aria-selected={mode === m}
                onClick={() => setMode(m)}
                className={cx(
                  "rounded-lg px-4 py-1.5 text-sm transition-colors",
                  mode === m ? "bg-accent/15 text-fg shadow-[inset_0_0_0_1px_rgb(31_111_168/0.3)]" : "text-muted hover:text-fg",
                )}
              >
                {label}
              </button>
            ))}
          </div>

          {mode === "scenario" ? (
            <div className="space-y-5">
              <div className="panel p-5">
                <h2 className="flex items-center gap-2 font-medium">
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent/15 font-mono text-xs text-accent">1</span>
                  Research suppliers
                </h2>
                <p className="mt-1 text-sm text-muted">Research is itself an action, so it passes through the firewall too.</p>
                <div className="mt-4 flex flex-col gap-2 sm:flex-row">
                  <label htmlFor="console-need" className="sr-only">
                    What to buy
                  </label>
                  <select id="console-need" className="field" value={needId} onChange={(e) => setNeedId(e.target.value)}>
                    {DEMO_CATALOG.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.title}
                      </option>
                    ))}
                  </select>
                  <button className="btn btn-primary shrink-0" onClick={runResearch}>
                    <Search className="h-4 w-4" aria-hidden /> Research
                  </button>
                </div>
                {research && research.agentId === selectedAgentId && !research.allowed && (
                  <p className="mt-3 text-sm text-deny">Research was denied for this agent — see the decision panel.</p>
                )}
              </div>

              <div className={cx("panel p-5 transition-opacity", !researched && "opacity-60")}>
                <h2 className="flex items-center gap-2 font-medium">
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent/15 font-mono text-xs text-accent">2</span>
                  Request a purchase
                </h2>
                {!researched ? (
                  <p className="mt-1 text-sm text-muted">Run research first to see supplier quotes.</p>
                ) : (
                  <>
                    <p className="mt-1 text-sm text-muted">Quotes found for “{researched.title}”. Pick one to request.</p>
                    <ul className="mt-4 space-y-2">
                      {researched.quotes.map((q) => {
                        const s = state.suppliers.find((x) => x.id === q.supplierId)!;
                        return (
                          <li
                            key={q.supplierId}
                            className="flex flex-col gap-3 rounded-xl border hairline bg-ink-950/40 p-3 sm:flex-row sm:items-center sm:justify-between"
                          >
                            <div className="min-w-0">
                              <div className="font-medium">{s.name}</div>
                              <div className="text-xs text-muted">
                                {s.category} · {q.note}
                              </div>
                            </div>
                            <div className="flex items-center gap-3">
                              <span className="font-mono">{formatMoney(q.amount, agent?.policy.currency ?? "USD")}</span>
                              <button className="btn btn-ghost btn-sm" onClick={() => requestPurchase(q.supplierId, q.amount)}>
                                Request <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </div>
            </div>
          ) : (
            agent && <CustomRequest agentId={agent.id} onSubmitted={setLastId} />
          )}
        </div>

        {/* Decision panel */}
        <div className="xl:sticky xl:top-8 xl:self-start">
          <div className="glass rounded-2xl p-5 sm:p-6" aria-live="polite">
            <h2 className="mb-4 flex items-center gap-2 font-semibold">
              <ShieldQuestion className="h-5 w-5 text-cyan" aria-hidden /> Firewall decision
            </h2>
            {!last ? (
              <EmptyState
                showCompanion
                title="Waiting for a request"
                body="Send a request on the left and the full evaluation — every check, the decision and the audit events — appears here."
              />
            ) : (
              <>
                <ActionDetail record={last} state={state} />
                {last.status === "pending_approval" && (
                  <Link href="/app/approvals" className="btn btn-primary mt-6 w-full">
                    Go to the approval queue <ArrowRight className="h-4 w-4" />
                  </Link>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const STATUS_TOAST: Record<ActionRecord["status"], [string, "success" | "info" | "error"]> = {
  executed: ["Allowed and executed.", "success"],
  executing: ["Allowed. Paying from the Sui vault…", "info"],
  pending_approval: ["Held for human approval.", "info"],
  denied: ["Denied before execution.", "error"],
  rejected: ["Rejected.", "error"],
  failed: ["Allowed, but the on-chain payment failed. Nothing was spent.", "error"],
  expired: ["The approval window closed.", "error"],
};

async function submitAndReport(
  input: Parameters<typeof sentinel.submitAction>[0],
  onId: (id: string) => void,
): Promise<ActionRecord | null> {
  try {
    const { actionId } = await sentinel.submitAction(input);
    onId(actionId);
    const record = sentinel.record(actionId);
    if (record) toast(...STATUS_TOAST[record.status]);
    return record;
  } catch (e) {
    toast(e instanceof ApiError ? e.message : "The request could not be sent.", "error");
    return null;
  }
}

function CustomRequest({ agentId, onSubmitted }: { agentId: string; onSubmitted: (id: string) => void }) {
  const state = useSentinel()!;
  const [type, setType] = useState<ActionType>("purchase.request");
  const [supplierId, setSupplierId] = useState(state.suppliers[0]?.id ?? "");
  const [amount, setAmount] = useState("250");
  const [description, setDescription] = useState("");
  const spends = actionSpends(type);
  const amountNum = Number(amount);
  const amountInvalid = spends && (amount.trim() === "" || !Number.isFinite(amountNum));

  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (amountInvalid) return;
    setBusy(true);
    await submitAndReport(
      { agentId, type, supplierId: spends ? supplierId : undefined, amount: spends ? amountNum : undefined, description },
      onSubmitted,
    );
    setBusy(false);
  }

  return (
    <form onSubmit={submit} className="panel space-y-4 p-5" noValidate>
      <p className="text-sm text-muted">
        Send any request — including ones the policy should block. The firewall decides; the form does not pre-filter.
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="cr-type">
            Action
          </label>
          <select id="cr-type" className="field" value={type} onChange={(e) => setType(e.target.value as ActionType)}>
            {ACTION_TYPES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
        {spends && (
          <div>
            <label className="label" htmlFor="cr-supplier">
              Supplier
            </label>
            <select id="cr-supplier" className="field" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              {state.suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {spends && (
          <div>
            <label className="label" htmlFor="cr-amount">
              Amount
            </label>
            <input
              id="cr-amount"
              className="field font-mono"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              aria-invalid={amountInvalid}
              aria-describedby={amountInvalid ? "cr-amount-err" : undefined}
            />
            {amountInvalid && (
              <p id="cr-amount-err" className="mt-1 text-xs text-deny">
                Enter a number.
              </p>
            )}
          </div>
        )}
        <div className={spends ? "" : "sm:col-span-1"}>
          <label className="label" htmlFor="cr-desc">
            Description
          </label>
          <input
            id="cr-desc"
            className="field"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="e.g. Invoice #4471"
          />
        </div>
      </div>
      <button type="submit" className="btn btn-primary" disabled={amountInvalid || busy}>
        <Send className="h-4 w-4" aria-hidden /> {busy ? "Checking…" : "Send through firewall"}
      </button>
    </form>
  );
}
