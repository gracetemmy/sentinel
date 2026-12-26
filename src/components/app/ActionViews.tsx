"use client";

import { useState } from "react";
import { ChevronRight, ExternalLink, Plug, TerminalSquare } from "lucide-react";
import { CheckTrace, DecisionBadge, Modal, Pill, StatusBadge, cx, relativeTime } from "@/components/ui";
import { actionLabel, actionSpends, executionStatusOf, formatMoney, type ActionRecord, type SentinelState } from "@/lib/engine";
import { explorerTx, shortAddr } from "@/lib/sui-shared";

export function ChannelPill({ channel }: { channel: "console" | "api" }) {
  return channel === "api" ? (
    <Pill tone="cyan">
      <Plug className="h-3 w-3" aria-hidden /> API
    </Pill>
  ) : (
    <Pill>
      <TerminalSquare className="h-3 w-3" aria-hidden /> Console
    </Pill>
  );
}

export function ActionList({
  records,
  state,
  showAgent = true,
  compact = false,
}: {
  records: ActionRecord[];
  state: SentinelState;
  showAgent?: boolean;
  /** Narrow contexts: show the agent under the request instead of in its own column. */
  compact?: boolean;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const open = state.actions.find((r) => r.request.id === openId) ?? null;

  return (
    <>
      <div className="panel overflow-hidden">
        <table className="w-full text-sm">
          <thead className="hidden border-b hairline text-left text-xs text-subtle md:table-header-group">
            <tr>
              <th className="px-4 py-3 font-medium">Request</th>
              {showAgent && !compact && <th className="px-4 py-3 font-medium">Agent</th>}
              <th className="px-4 py-3 text-right font-medium">Amount</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="px-4 py-3 font-medium">When</th>
              <th className="w-8 px-2 py-3" />
            </tr>
          </thead>
          <tbody>
            {records.map((r) => {
              const agent = state.agents.find((a) => a.id === r.request.agentId);
              const supplier = state.suppliers.find((s) => s.id === r.request.supplierId);
              return (
                <tr
                  key={r.request.id}
                  className="group grid cursor-pointer grid-cols-[1fr_auto] gap-x-3 gap-y-1 border-b hairline px-4 py-3 transition-colors last:border-0 hover:bg-fg/[0.025] md:table-row md:p-0"
                  onClick={() => setOpenId(r.request.id)}
                >
                  <td className="min-w-0 md:px-4 md:py-3">
                    <button
                      className="inline-flex items-center gap-2 text-left font-medium hover:text-cyan focus-visible:text-cyan"
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpenId(r.request.id);
                      }}
                    >
                      {actionLabel(r.request.type)}
                      {r.request.channel === "api" && <ChannelPill channel="api" />}
                    </button>
                    <div className="truncate text-xs text-muted">
                      {[compact && showAgent ? agent?.name : null, supplier?.name, r.request.description].filter(Boolean).join(" · ") || "—"}
                    </div>
                  </td>
                  {showAgent && !compact && (
                    <td className="order-3 text-xs text-muted md:order-none md:px-4 md:py-3 md:text-sm">{agent?.name ?? r.request.agentId}</td>
                  )}
                  <td className="whitespace-nowrap text-right font-mono md:px-4 md:py-3">
                    {actionSpends(r.request.type) && typeof r.request.amount === "number"
                      ? formatMoney(r.request.amount, agent?.policy.currency ?? "USD")
                      : "—"}
                  </td>
                  <td className="order-4 md:order-none md:px-4 md:py-3">
                    <StatusBadge status={r.status} />
                  </td>
                  <td className="order-5 whitespace-nowrap text-xs text-subtle md:order-none md:px-4 md:py-3">
                    <time dateTime={r.request.createdAt} title={new Date(r.request.createdAt).toLocaleString()}>
                      {relativeTime(r.request.createdAt)}
                    </time>
                  </td>
                  <td className="hidden px-2 text-subtle md:table-cell">
                    <ChevronRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <ActionDetailModal record={open} state={state} onClose={() => setOpenId(null)} />
    </>
  );
}

export function ActionDetailModal({
  record,
  state,
  onClose,
}: {
  record: ActionRecord | null;
  state: SentinelState;
  onClose: () => void;
}) {
  return (
    <Modal open={!!record} onClose={onClose} title="Action record" wide>
      {record && <ActionDetail record={record} state={state} />}
    </Modal>
  );
}

export function ActionDetail({ record, state }: { record: ActionRecord; state: SentinelState }) {
  const r = record.request;
  const agent = state.agents.find((a) => a.id === r.agentId);
  const supplier = state.suppliers.find((s) => s.id === r.supplierId);
  const events = state.audit.filter((e) => e.actionId === r.id);
  const currency = agent?.policy.currency ?? "USD";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge status={record.status} />
        <ChannelPill channel={r.channel} />
        <span className="font-mono text-xs text-subtle">{r.id}</span>
      </div>

      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
        <Field label="Agent" value={agent?.name ?? r.agentId} />
        <Field label="Action" value={actionLabel(r.type)} />
        <Field label="Supplier" value={supplier?.name ?? "—"} />
        <Field label="Amount" value={actionSpends(r.type) && typeof r.amount === "number" ? formatMoney(r.amount, currency) : "—"} mono />
        <Field label="Requested" value={new Date(r.createdAt).toLocaleString()} />
        <Field label="Description" value={r.description || "—"} />
      </dl>

      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 rounded-xl border hairline p-4 text-xs sm:grid-cols-3">
        <Field label="Decision" value={{ allow: "ALLOW", require_approval: "REQUIRE_APPROVAL", deny: "BLOCK" }[record.evaluation.decision]} mono />
        <Field label="Execution status" value={executionStatusOf(record)} mono />
        <Field label="Policy version" value={r.policyVersion ? `v${r.policyVersion}` : "none"} mono />
        <div className="col-span-2 sm:col-span-3">
          <dt className="text-xs text-subtle">Reason codes</dt>
          <dd className="mt-1 flex flex-wrap gap-1">
            {record.evaluation.reasonCodes.map((c) => (
              <span key={c} className="rounded border hairline bg-ink-900 px-1.5 py-0.5 font-mono text-[11px] text-muted">
                {c}
              </span>
            ))}
          </dd>
        </div>
        {r.idempotencyKey && <Field label="Idempotency key" value={r.idempotencyKey} mono />}
        <div className="col-span-2">
          <dt className="text-xs text-subtle">Payload hash (sha256)</dt>
          <dd className="mt-1 break-all font-mono text-[11px] text-muted">{r.payloadHash}</dd>
        </div>
      </dl>

      <section className="rounded-xl border hairline bg-ink-950/40 p-4">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-medium">Firewall evaluation</h3>
          <DecisionBadge decision={record.evaluation.decision} />
        </div>
        <CheckTrace checks={record.evaluation.checks} />
      </section>

      {record.approval && (
        <section className="rounded-xl border hairline bg-ink-950/40 p-4 text-sm">
          <h3 className="mb-2 font-medium">Human decision</h3>
          <p>
            <span className={record.approval.decision === "approved" ? "text-allow" : "text-deny"}>
              {record.approval.decision === "approved" ? "Approved" : "Rejected"}
            </span>{" "}
            by {record.approval.decidedBy} · {new Date(record.approval.decidedAt).toLocaleString()}
          </p>
          <p className="mt-1 text-xs text-subtle">
            Verified by {record.approval.verifiedBy === "passcode+wallet" ? "approval passcode and the vault owner's wallet signature" : "approval passcode"}
          </p>
          {record.approval.note && <p className="mt-1 text-muted">“{record.approval.note}”</p>}
          {record.approval.recheck && (
            <div className="mt-4 border-t hairline pt-4">
              <div className="mb-3 flex items-center justify-between">
                <span className="text-xs font-medium text-muted">Re-check at approval time</span>
                <DecisionBadge decision={record.approval.recheck.decision} />
              </div>
              <CheckTrace checks={record.approval.recheck.checks} compact />
            </div>
          )}
        </section>
      )}

      {record.execution && (
        <section className={cx("rounded-xl border p-4 text-sm", record.execution.chain ? "border-cyan/25 bg-cyan/5" : "border-allow/20 bg-allow/5")}>
          <h3 className="mb-1 font-medium">Execution</h3>
          {record.execution.chain ? (
            <>
              <p>
                Paid on Sui {record.execution.chain.network} by the{" "}
                {record.execution.chain.signer === "agent"
                  ? "agent's managed signer (gas paid by SENTINEL)"
                  : record.execution.chain.signer === "owner"
                    ? "vault owner's wallet"
                    : "SENTINEL operator"}
                {record.execution.chain.approvedBy ? `, under an on-chain approval from ${shortAddr(record.execution.chain.approvedBy)}` : ""}.
              </p>
              {record.execution.chain.approvalDigest && (
                <a
                  className="mt-1 inline-flex items-center gap-1 break-all font-mono text-xs text-cyan hover:underline"
                  href={explorerTx(record.execution.chain.network, record.execution.chain.approvalDigest)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Approval: {record.execution.chain.approvalDigest} <ExternalLink className="h-3 w-3 shrink-0" />
                </a>
              )}
              <a
                className="mt-1 inline-flex items-center gap-1 break-all font-mono text-xs text-cyan hover:underline"
                href={explorerTx(record.execution.chain.network, record.execution.chain.digest)}
                target="_blank"
                rel="noreferrer"
              >
                {record.execution.chain.digest} <ExternalLink className="h-3 w-3 shrink-0" />
              </a>
            </>
          ) : (
            <>
              <p>
                Reference <span className="font-mono">{record.execution.reference}</span> ·{" "}
                {new Date(record.execution.executedAt).toLocaleString()}
              </p>
              <p className="mt-1 text-xs text-muted">Simulated execution — no real order or payment was placed.</p>
            </>
          )}
        </section>
      )}

      {record.failure && (
        <section className="rounded-xl border border-deny/25 bg-deny/5 p-4 text-sm">
          <h3 className="mb-1 font-medium">Execution failed</h3>
          <p className="text-muted">{record.failure}</p>
        </section>
      )}

      <section>
        <h3 className="mb-3 text-sm font-medium">Audit events</h3>
        <ol className="space-y-2 border-l hairline pl-4">
          {events.map((e) => (
            <li key={e.id} className="relative text-sm">
              <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-accent/70" aria-hidden />
              <span className="font-mono text-xs text-subtle">#{e.seq}</span>{" "}
              <span className="text-xs text-subtle">{new Date(e.at).toLocaleString()}</span>
              <p className="text-muted">{e.summary}</p>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function Field({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-subtle">{label}</dt>
      <dd className={cx("mt-0.5 break-words", mono && "font-mono")}>{value}</dd>
    </div>
  );
}
