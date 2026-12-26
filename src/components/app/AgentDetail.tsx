"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent, type ReactNode } from "react";
import {
  ArrowLeft,
  Bot,
  Copy,
  Link2,
  Pause,
  Play,
  Plug,
  Save,
  TerminalSquare,
  Undo2,
} from "lucide-react";
import { ActionDetailModal, ActionList } from "@/components/app/ActionViews";
import { DecisionChart, PolicySimulator, SpendChart } from "@/components/app/charts";
import { IntegrationPanel } from "@/components/app/IntegrationPanel";
import { PolicyFields, draftFromPolicy, policyFromDraft, type PolicyDraft } from "@/components/app/PolicyForm";
import { EmptyState, LoadingBlock, Meter, Modal, Pill, cx, toast } from "@/components/ui";
import { formatMoney, policyBands, type Agent, type PolicyValidationError, type SentinelState } from "@/lib/engine";
import { useNow } from "@/lib/clock";
import { ApiError, sentinel, useSentinelSnapshot } from "@/lib/store";

const SuiPanel = dynamic(() => import("./wallet/SuiPanel"), { ssr: false, loading: () => <LoadingBlock rows={2} /> });
const VaultStatus = dynamic(() => import("./wallet/VaultStatus"), { ssr: false });

type ChainAction = "pause" | "resume" | "revoke";

/** What the owner still needs to sign so the agent's on-chain status matches SENTINEL's. */
function pendingChainAction(agent: Agent): ChainAction | null {
  const c = agent.chain;
  if (!c) return null;
  const onChain = c.revokedDigest ? "revoked" : (c.status ?? "active");
  if (agent.status === "revoked") return onChain === "revoked" ? null : "revoke";
  if (!c.profileId) return null; // first contract version: only revoke exists on-chain
  if (agent.status === "suspended" && onChain === "active") return "pause";
  if (agent.status === "active" && onChain === "paused") return "resume";
  return null;
}

type Tab = "overview" | "policy" | "activity" | "integration" | "sui";

export function AgentDetailPage() {
  const params = useParams<{ id: string }>();
  const search = useSearchParams();
  const snap = useSentinelSnapshot();
  const now = useNow();
  const router = useRouter();
  const [tab, setTab] = useState<Tab>(() => (search.get("tab") as Tab) ?? "overview");

  if (!snap || !now) return <LoadingBlock rows={5} />;
  const { state } = snap;
  const agent = state.agents.find((a) => a.id === params.id);
  if (!agent) {
    return (
      <EmptyState
        title="Agent not found"
        body="It may have been removed, or the link is from another workspace."
        action={
          <Link href="/app/agents" className="btn btn-primary btn-sm">
            All agents
          </Link>
        }
      />
    );
  }

  const tabs: { id: Tab; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "policy", label: "Policy" },
    { id: "activity", label: "Activity" },
    { id: "integration", label: agent.source === "external" ? "Integration" : "Runtime" },
    { id: "sui", label: "Sui" },
  ];

  const select = (t: Tab) => {
    setTab(t);
    router.replace(`/app/agents/${agent.id}${t === "overview" ? "" : `?tab=${t}`}`, { scroll: false });
  };

  return (
    <div className="space-y-6">
      <Link href="/app/agents" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg">
        <ArrowLeft className="h-4 w-4" aria-hidden /> All agents
      </Link>
      <Header agent={agent} now={now} />
      <Stats agent={agent} state={state} />

      <div role="tablist" aria-label="Agent sections" className="flex gap-1 overflow-x-auto border-b hairline">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => select(t.id)}
            className={cx(
              "-mb-px whitespace-nowrap border-b-2 px-4 py-2.5 text-sm transition-colors",
              tab === t.id ? "border-cyan text-fg" : "border-transparent text-muted hover:text-fg",
            )}
          >
            {t.label}
            {t.id === "sui" && agent.chain && <span className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-cyan align-middle" aria-label="anchored" />}
          </button>
        ))}
      </div>

      <div role="tabpanel">
        {tab === "overview" && <Overview agent={agent} state={state} now={now} />}
        {tab === "policy" && <PolicyTab key={agent.id + JSON.stringify(agent.policy)} agent={agent} state={state} />}
        {tab === "activity" && <ActivityTab agent={agent} state={state} />}
        {tab === "integration" &&
          (agent.source === "external" ? <IntegrationPanel agent={agent} state={state} now={now} /> : <RuntimeTab agent={agent} />)}
        {tab === "sui" && <SuiPanel agent={agent} state={state} chain={snap.chain} onEditPolicy={() => select("policy")} />}
      </div>
    </div>
  );
}

function Header({ agent, now }: { agent: Agent; now: number }) {
  const expired = new Date(agent.policy.expiresAt).getTime() <= now;
  const [busy, setBusy] = useState(false);
  const [chainAction, setChainAction] = useState<ChainAction | null>(null);
  const pending = pendingChainAction(agent);
  const chainStatus = agent.chain ? (agent.chain.revokedDigest ? "revoked" : (agent.chain.status ?? "active")) : null;

  async function toggle() {
    setBusy(true);
    const next = agent.status === "active" ? "suspended" : "active";
    try {
      await sentinel.setAgentStatus(agent.id, next);
      toast(next === "suspended" ? `${agent.name} paused. Every request will be blocked.` : `${agent.name} resumed.`, next === "suspended" ? "info" : "success");
      // Anchored agents: ask the owner's wallet to match the status on Sui, so the vault itself enforces it.
      if (agent.chain?.profileId) {
        if (next === "suspended" && chainStatus === "active") setChainAction("pause");
        if (next === "active" && chainStatus === "paused") setChainAction("resume");
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not change status.", "error");
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    if (!window.confirm(`Revoke ${agent.name}? Revocation is permanent: the agent can never act again and its key stops working for actions.`)) return;
    setBusy(true);
    try {
      await sentinel.setAgentStatus(agent.id, "revoked");
      toast(`${agent.name} revoked.`, "info");
      // An anchored agent's vault holds funds on Sui: revoke it there too with the owner's wallet.
      if (agent.chain && chainStatus !== "revoked") setChainAction("revoke");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not change status.", "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="flex min-w-0 gap-4">
        <span
          className={cx(
            "flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border",
            agent.source === "external" ? "border-cyan/25 bg-cyan/10 text-cyan" : "border-accent/25 bg-accent/10 text-accent",
          )}
        >
          {agent.source === "external" ? <Plug className="h-6 w-6" aria-hidden /> : <Bot className="h-6 w-6" aria-hidden />}
        </span>
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">{agent.name}</h1>
          {agent.description && <p className="mt-1 max-w-2xl text-sm text-muted">{agent.description}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
            <Pill tone={agent.source === "external" ? "cyan" : "accent"}>
              {agent.source === "external" ? "External · calls the API" : "Runs inside SENTINEL"}
            </Pill>
            <Pill>{agent.status === "active" ? "Active" : agent.status === "revoked" ? "Revoked" : "Paused"}</Pill>
            <Pill>Policy v{agent.policyVersion}</Pill>
            {agent.chain && (
              <Pill tone="cyan">
                <Link2 className="h-3 w-3" aria-hidden /> Vault on Sui {agent.chain.network}
                {chainStatus !== "active" && ` · ${chainStatus} on-chain`}
              </Pill>
            )}
            {expired && <Pill>Authority expired</Pill>}
            <button
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-subtle hover:bg-fg/5 hover:text-fg"
              onClick={() =>
                navigator.clipboard?.writeText(agent.id).then(
                  () => toast("Agent ID copied."),
                  () => toast("Could not copy.", "error"),
                )
              }
              aria-label={`Copy agent ID ${agent.id}`}
            >
              {agent.id} <Copy className="h-3 w-3" aria-hidden />
            </button>
          </div>
        </div>
      </div>
      {agent.chain && <VaultStatus agent={agent} action={chainAction} onClose={() => setChainAction(null)} />}
      {agent.status === "revoked" ? (
        <div className="flex flex-wrap items-center gap-2">
          <Pill>Revoked permanently</Pill>
          {chainStatus === "revoked" && <Pill tone="cyan">Revoked on Sui</Pill>}
          {pending === "revoke" && (
            <button className="btn btn-danger btn-sm" onClick={() => setChainAction("revoke")}>
              Revoke on Sui
            </button>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {(pending === "pause" || pending === "resume") && (
            <button className="btn btn-ghost btn-sm" onClick={() => setChainAction(pending)}>
              {pending === "pause" ? "Pause on Sui too" : "Resume on Sui too"}
            </button>
          )}
          <button className="btn btn-ghost btn-sm" onClick={toggle} disabled={busy}>
            {agent.status === "active" ? <Pause className="h-3.5 w-3.5" aria-hidden /> : <Play className="h-3.5 w-3.5" aria-hidden />}
            {agent.status === "active" ? "Pause" : "Resume"}
          </button>
          <button className="btn btn-danger btn-sm" onClick={revoke} disabled={busy}>
            Revoke
          </button>
        </div>
      )}
    </div>
  );
}

function Stats({ agent, state }: { agent: Agent; state: SentinelState }) {
  const m = (n: number) => formatMoney(n, agent.policy.currency);
  const bands = policyBands(agent, state.actions);
  const mine = state.actions.filter((r) => r.request.agentId === agent.id);
  const allowed = mine.filter((r) => r.evaluation.decision === "allow").length;
  const [funding, setFunding] = useState(false);
  const tiles: { label: string; value: ReactNode; sub?: ReactNode }[] = [
    ...(agent.balance !== undefined
      ? [
          {
            label: "Account balance",
            value: m(agent.balance),
            sub: (
              <span className="flex items-center justify-between gap-2">
                <span>{m(bands.available ?? 0)} available</span>
                {agent.status !== "revoked" && (
                  <button className="font-medium text-accent hover:underline" onClick={() => setFunding(true)}>
                    Add funds
                  </button>
                )}
              </span>
            ),
          },
        ]
      : []),
    { label: "Spent", value: m(agent.spent), sub: `${Math.round((agent.spent / agent.policy.budget) * 100)}% of budget` },
    { label: "Reserved", value: <span className={agent.reserved > 0 ? "text-hold" : undefined}>{m(agent.reserved)}</span>, sub: "held by pending approvals" },
    {
      label: "Can still spend",
      value: m(bands.remaining),
      sub:
        bands.capBy === "budget" ? (
          <span className="text-hold">below the per-transaction limit</span>
        ) : agent.policy.overLimit === "approval" ? (
          `${m(agent.policy.perActionLimit)} per transaction, more with your approval`
        ) : (
          `max ${m(agent.policy.perActionLimit)} per transaction`
        ),
    },
    ...(bands.dailyRemaining !== undefined && agent.policy.dailyLimit !== undefined
      ? [
          {
            label: "Left today (UTC)",
            value: m(bands.dailyRemaining),
            sub: `of ${m(agent.policy.dailyLimit)} daily limit`,
          },
        ]
      : []),
    { label: "Requests", value: mine.length, sub: mine.length ? `${Math.round((allowed / mine.length) * 100)}% allowed automatically` : "none yet" },
  ];
  return (
    <div>
      <FundDialog agent={agent} open={funding} onClose={() => setFunding(false)} />
      <div className={cx("grid grid-cols-2 gap-3", tiles.length > 5 ? "lg:grid-cols-3 xl:grid-cols-6" : tiles.length > 4 ? "lg:grid-cols-5" : "lg:grid-cols-4")}>
        {tiles.map((t) => (
          <div key={t.label} className="panel p-4">
            <div className="text-xs text-muted">{t.label}</div>
            <div className="mt-2 font-mono text-xl font-semibold">{t.value}</div>
            {t.sub && <div className="mt-1 text-[11px] text-subtle">{t.sub}</div>}
          </div>
        ))}
      </div>
      <div className="mt-3">
        <Meter value={agent.spent} reserved={agent.reserved} max={agent.policy.budget} />
      </div>
    </div>
  );
}

/** Owner-authorized funding of an agent's simulated account. Needs the approval passcode. */
function FundDialog({ agent, open, onClose }: { agent: Agent; open: boolean; onClose: () => void }) {
  const [amount, setAmount] = useState("");
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const n = Number(amount);
    if (!(n > 0)) return setError("Enter an amount greater than 0.");
    if (!passcode) return setError("Enter your approval passcode.");
    setBusy(true);
    try {
      await sentinel.fund(agent.id, n, passcode);
      toast(`${formatMoney(n, agent.policy.currency)} added to ${agent.name}'s account.`);
      setAmount("");
      setPasscode("");
      setError(null);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add funds.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={busy ? () => {} : onClose} title={`Add funds to ${agent.name}`}>
      <form className="space-y-4 text-sm" onSubmit={submit} noValidate>
        <p className="text-muted">Only you can fund an agent. The agent itself can never move money into its own account.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="fund-amount">
              Amount ({agent.policy.currency})
            </label>
            <input id="fund-amount" className="field font-mono" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="fund-pass">
              Approval passcode
            </label>
            <input
              id="fund-pass"
              type="password"
              autoComplete="off"
              className="field"
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
            />
          </div>
        </div>
        {error && (
          <p className="text-deny" role="alert">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Adding…" : "Add funds"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function Overview({ agent, state, now }: { agent: Agent; state: SentinelState; now: number }) {
  const [open, setOpen] = useState<string | null>(null);
  const recent = state.actions.filter((r) => r.request.agentId === agent.id).slice(0, 5);
  return (
    <div className="space-y-6">
      <PolicySimulator key={agent.id} agent={agent} state={state} now={now} />
      <div className="grid gap-6 xl:grid-cols-2">
        <SpendChart agent={agent} state={state} now={now} onSelect={setOpen} />
        <DecisionChart agent={agent} state={state} now={now} />
      </div>
      <section>
        <h3 className="mb-3 font-semibold">Latest requests</h3>
        {recent.length ? (
          <ActionList records={recent} state={state} showAgent={false} />
        ) : (
          <EmptyState showCompanion={false} title="No requests yet" body="Requests this agent makes will appear here." />
        )}
      </section>
      <ActionDetailModal record={state.actions.find((r) => r.request.id === open) ?? null} state={state} onClose={() => setOpen(null)} />
    </div>
  );
}

function PolicyTab({ agent, state }: { agent: Agent; state: SentinelState }) {
  const [draft, setDraft] = useState<PolicyDraft>(() => draftFromPolicy(agent.policy));
  const [errors, setErrors] = useState<PolicyValidationError[]>([]);
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftFromPolicy(agent.policy));

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await sentinel.updatePolicy(agent.id, policyFromDraft(draft));
      setErrors([]);
      toast("Policy saved. New requests are checked against it immediately.");
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(err.fields);
        toast(err.fields.length ? "Policy not saved. Fix the highlighted fields." : err.message, "error");
      } else throw err;
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="panel p-5 sm:p-6" noValidate>
      <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="font-semibold">Policy</h3>
          <p className="text-sm text-muted">
            {agent.chain
              ? "Limits, suppliers and expiry are enforced by the Sui vault and locked here. Permissions can still be narrowed."
              : "Changes apply to new requests and to approvals decided after saving."}
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!dirty || busy}
            onClick={() => {
              setDraft(draftFromPolicy(agent.policy));
              setErrors([]);
            }}
          >
            <Undo2 className="h-3.5 w-3.5" aria-hidden /> Discard
          </button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={!dirty || busy}>
            <Save className="h-3.5 w-3.5" aria-hidden /> {busy ? "Saving…" : "Save policy"}
          </button>
        </div>
      </div>
      <PolicyFields
        draft={draft}
        onChange={setDraft}
        suppliers={state.suppliers}
        errors={errors}
        idPrefix={`pol-${agent.id}`}
        locked={!!agent.chain}
      />
    </form>
  );
}

function ActivityTab({ agent, state }: { agent: Agent; state: SentinelState }) {
  const records = state.actions.filter((r) => r.request.agentId === agent.id);
  return records.length ? (
    <ActionList records={records} state={state} showAgent={false} />
  ) : (
    <EmptyState showCompanion={false} title="No requests yet" body="Requests this agent makes will appear here." />
  );
}

function RuntimeTab({ agent }: { agent: Agent }) {
  return (
    <div className="panel space-y-4 p-6">
      <div className="flex items-start gap-3">
        <TerminalSquare className="mt-0.5 h-5 w-5 text-accent" aria-hidden />
        <div>
          <h3 className="font-semibold">This agent runs inside SENTINEL</h3>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            It has no API key, so nothing outside SENTINEL can act as it: a request on the API claiming to be {agent.name} is
            denied at the identity check. You drive it from the Console, and every request it makes passes through the same
            firewall as external agents.
          </p>
        </div>
      </div>
      <Link href="/app/console" className="btn btn-primary btn-sm">
        <TerminalSquare className="h-3.5 w-3.5" aria-hidden /> Open the Console
      </Link>
    </div>
  );
}
