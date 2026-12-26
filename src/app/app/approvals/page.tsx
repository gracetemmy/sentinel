"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Check, KeyRound, Link2, PenLine, ShieldAlert, Undo2, X } from "lucide-react";
import { ActionList } from "@/components/app/ActionViews";
import { PasscodeForm } from "@/components/app/PasscodeSetup";
import { CheckTrace, EmptyState, LoadingBlock, PageHeader, Pill, relativeTime, toast } from "@/components/ui";
import { actionLabel, formatMoney, type ActionRecord, type SentinelState } from "@/lib/engine";
import { ONCHAIN_APPROVAL_TTL_MS, toMist } from "@/lib/sui-shared";
import { ApiError, sentinel, useSentinelSnapshot, type WalletSignatureRequest } from "@/lib/store";

const WalletSign = dynamic(() => import("@/components/app/wallet/WalletSign"), { ssr: false });

function signatureFor(record: ActionRecord, state: SentinelState): WalletSignatureRequest | null {
  const agent = state.agents.find((a) => a.id === record.request.agentId);
  const supplier = state.suppliers.find((s) => s.id === record.request.supplierId);
  if (!agent?.chain || !supplier) return null;
  return {
    actionId: record.request.id,
    packageId: agent.chain.packageId,
    profileId: agent.chain.profileId ?? null,
    vaultId: agent.chain.vaultId,
    owner: agent.chain.owner,
    network: agent.chain.network,
    supplier: supplier.suiAddress,
    amountMist: toMist(record.request.amount ?? 0).toString(),
    payloadHash: record.request.payloadHash,
    expiresAtMs: Date.now() + ONCHAIN_APPROVAL_TTL_MS,
  };
}

export default function ApprovalsPage() {
  const snap = useSentinelSnapshot();
  const [signing, setSigning] = useState<WalletSignatureRequest | null>(null);

  if (!snap) {
    return (
      <div className="space-y-6">
        <PageHeader title="Approvals" />
        <LoadingBlock rows={2} />
      </div>
    );
  }
  const { state, me } = snap;
  const pending = state.actions.filter((a) => a.status === "pending_approval");
  const awaitingSignature = state.actions.filter((a) => a.status === "executing" && a.approval);
  const decided = state.actions.filter((a) => a.approval && a.status !== "executing").slice(0, 8);

  return (
    <div className="space-y-8">
      <PageHeader
        title="Approvals"
        description="Requests at or above an agent's approval threshold wait here. Every decision needs your approval passcode, and approving re-checks the agent's current policy before anything runs."
      />

      {!me.hasPasscode && (
        <section className="panel border-hold/30 p-5">
          <div className="mb-4 flex items-start gap-3">
            <KeyRound className="mt-0.5 h-5 w-5 text-hold" aria-hidden />
            <div>
              <h2 className="font-semibold">Set your approval passcode first</h2>
              <p className="text-sm text-muted">
                Approving or rejecting needs this passcode, separate from your Google sign-in. Someone who walks up to an
                unlocked screen still cannot approve spending.
              </p>
            </div>
          </div>
          <PasscodeForm hasPasscode={false} />
        </section>
      )}

      {awaitingSignature.length > 0 && (
        <section>
          <h2 className="mb-3 flex items-center gap-2 font-semibold">
            <PenLine className="h-4 w-4 text-cyan" aria-hidden /> Approved, waiting for a wallet signature
          </h2>
          <ul className="space-y-2">
            {awaitingSignature.map((r) => {
              const agent = state.agents.find((a) => a.id === r.request.agentId);
              return (
                <li key={r.request.id} className="panel flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="text-sm">
                    <div className="font-medium">
                      {agent?.name} · {formatMoney(r.request.amount ?? 0, agent?.policy.currency ?? "SUI")}
                    </div>
                    <div className="text-xs text-muted">Approved by {r.approval?.decidedBy}. The vault owner still needs to sign.</div>
                  </div>
                  <div className="flex gap-2">
                    <button className="btn btn-ghost btn-sm" onClick={() => sentinel.cancelSignature(r.request.id)}>
                      <Undo2 className="h-3.5 w-3.5" aria-hidden /> Back to queue
                    </button>
                    <button className="btn btn-primary btn-sm" onClick={() => setSigning(signatureFor(r, state))}>
                      <PenLine className="h-3.5 w-3.5" aria-hidden /> Sign now
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {pending.length === 0 ? (
        <EmptyState
          title="Nothing waiting for you"
          body="When an agent requests something at or above its approval threshold, it appears here."
          action={
            <Link href="/app/console" className="btn btn-ghost btn-sm">
              Open the Console
            </Link>
          }
        />
      ) : (
        <ul className="space-y-4">
          {pending.map((r) => (
            <PendingCard key={r.request.id} record={r} state={state} canDecide={me.hasPasscode} onNeedsSignature={setSigning} />
          ))}
        </ul>
      )}

      {decided.length > 0 && (
        <section>
          <h2 className="mb-3 font-semibold">Recently decided</h2>
          <ActionList records={decided} state={state} />
        </section>
      )}

      <WalletSign request={signing} onClose={() => setSigning(null)} />
    </div>
  );
}

function PendingCard({
  record,
  state,
  canDecide,
  onNeedsSignature,
}: {
  record: ActionRecord;
  state: SentinelState;
  canDecide: boolean;
  onNeedsSignature: (s: WalletSignatureRequest) => void;
}) {
  const [note, setNote] = useState("");
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"approved" | "rejected" | null>(null);
  const r = record.request;
  const agent = state.agents.find((a) => a.id === r.agentId);
  const supplier = state.suppliers.find((s) => s.id === r.supplierId);
  const currency = agent?.policy.currency ?? "USD";

  async function decide(decision: "approved" | "rejected", e?: FormEvent) {
    e?.preventDefault();
    if (!passcode) return setError("Enter your approval passcode.");
    setBusy(decision);
    try {
      const res = await sentinel.decide(r.id, decision, note, passcode, record.approvalRequest?.payloadHash);
      setError(null);
      if (res.signature) onNeedsSignature(res.signature);
      else if (res.status === "executed") toast("Approved. The policy re-check passed and the action executed.");
      else if (res.status === "rejected") toast("Rejected. Nothing ran and the reserved budget was released.", "info");
      else toast("Approved, but the policy re-check failed, so the action was denied.", "error");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong.");
      if (err instanceof ApiError && err.code === "passcode") setPasscode("");
    } finally {
      setBusy(null);
    }
  }

  return (
    <li className="panel overflow-hidden">
      <div className="grid gap-0 md:grid-cols-[1.25fr_1fr]">
        <form className="p-5" onSubmit={(e) => decide("approved", e)}>
          <div className="flex flex-wrap items-center gap-2">
            {agent && (
              <Link href={`/app/agents/${agent.id}`} className="hover:opacity-80">
                <Pill tone="accent">{agent.name}</Pill>
              </Link>
            )}
            {agent?.chain && (
              <Pill tone="cyan">
                <Link2 className="h-3 w-3" aria-hidden /> Paid from Sui vault
              </Pill>
            )}
            {r.channel === "api" && <Pill tone="cyan">via API</Pill>}
            <span className="text-xs text-subtle">{relativeTime(r.createdAt)}</span>
          </div>
          <h3 className="mt-3 text-lg font-semibold">
            {actionLabel(r.type)} · <span className="font-mono">{formatMoney(r.amount ?? 0, currency)}</span>
          </h3>
          <p className="text-sm text-muted">
            {supplier?.name}
            {r.description && ` — ${r.description}`}
          </p>
          <p className="mt-3 rounded-lg border border-hold/20 bg-hold/5 px-3 py-2 text-sm text-hold">{record.evaluation.reason}</p>
          {record.approvalRequest && (
            <dl className="mt-3 grid gap-x-4 gap-y-1 text-[11px] text-subtle sm:grid-cols-[auto_1fr]">
              <dt>Approval</dt>
              <dd className="font-mono text-muted">{record.approvalRequest.id}</dd>
              <dt>Bound to payload</dt>
              <dd className="truncate font-mono text-muted" title={record.approvalRequest.payloadHash}>
                sha256 {record.approvalRequest.payloadHash.slice(0, 16)}…
              </dd>
              <dt>Expires</dt>
              <dd className="text-muted">{new Date(record.approvalRequest.expiresAt).toLocaleString()}</dd>
            </dl>
          )}

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={`note-${r.id}`} className="label">
                Note (optional)
              </label>
              <input id={`note-${r.id}`} className="field" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason for your decision" />
            </div>
            <div>
              <label htmlFor={`pass-${r.id}`} className="label">
                Approval passcode
              </label>
              <input
                id={`pass-${r.id}`}
                type="password"
                autoComplete="off"
                className="field"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                disabled={!canDecide}
                aria-invalid={!!error}
              />
            </div>
          </div>
          {error && (
            <p className="mt-2 flex items-center gap-1.5 text-sm text-deny" role="alert">
              <ShieldAlert className="h-4 w-4" aria-hidden /> {error}
            </p>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="submit" className="btn btn-primary" disabled={!canDecide || !!busy}>
              <Check className="h-4 w-4" aria-hidden /> {busy === "approved" ? "Checking…" : agent?.chain ? "Approve, then sign" : "Approve"}
            </button>
            <button type="button" className="btn btn-danger" onClick={() => decide("rejected")} disabled={!canDecide || !!busy}>
              <X className="h-4 w-4" aria-hidden /> {busy === "rejected" ? "Checking…" : "Reject"}
            </button>
          </div>
        </form>
        <div className="border-t hairline bg-ink-950/30 p-5 md:border-l md:border-t-0">
          <div className="mb-3 text-xs font-medium text-muted">Checks at request time</div>
          <CheckTrace checks={record.evaluation.checks} compact />
        </div>
      </div>
    </li>
  );
}
