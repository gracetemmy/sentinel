"use client";

import { GRANTABLE_ACTIONS, type Policy, type PolicyValidationError, type Supplier } from "@/lib/engine";
import { cx } from "@/components/ui";

/** Editable string version of a policy so inputs can hold partial values. */
export interface PolicyDraft {
  currency: string;
  budget: string;
  perActionLimit: string;
  approvalThreshold: string;
  /** Empty: no daily limit. */
  dailyLimit: string;
  approvalWhen: NonNullable<Policy["approvalWhen"]>;
  overLimit: NonNullable<Policy["overLimit"]>;
  expiresAt: string; // datetime-local
  allowedActions: Policy["allowedActions"];
  approvedSupplierIds: string[];
}

function pad(n: number) {
  return String(n).padStart(2, "0");
}

export function toLocalInput(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function draftFromPolicy(p: Policy): PolicyDraft {
  return {
    currency: p.currency,
    budget: String(p.budget),
    perActionLimit: String(p.perActionLimit),
    approvalThreshold: String(p.approvalThreshold),
    dailyLimit: p.dailyLimit === undefined ? "" : String(p.dailyLimit),
    approvalWhen: p.approvalWhen ?? "at_or_above",
    overLimit: p.overLimit ?? "block",
    expiresAt: toLocalInput(p.expiresAt),
    allowedActions: [...p.allowedActions],
    approvedSupplierIds: [...p.approvedSupplierIds],
  };
}

export function policyFromDraft(d: PolicyDraft): Policy {
  const num = (s: string) => (s.trim() === "" ? NaN : Number(s));
  const exp = new Date(d.expiresAt);
  return {
    currency: d.currency.trim().toUpperCase(),
    budget: num(d.budget),
    perActionLimit: num(d.perActionLimit),
    approvalThreshold: num(d.approvalThreshold),
    ...(d.dailyLimit.trim() === "" ? {} : { dailyLimit: num(d.dailyLimit) }),
    ...(d.approvalWhen === "above" ? { approvalWhen: "above" as const } : {}),
    ...(d.overLimit === "approval" ? { overLimit: "approval" as const } : {}),
    expiresAt: Number.isFinite(exp.getTime()) ? exp.toISOString() : "invalid",
    allowedActions: d.allowedActions,
    approvedSupplierIds: d.approvedSupplierIds,
  };
}

export function PolicyFields({
  draft,
  onChange,
  suppliers,
  errors,
  idPrefix,
  locked = false,
}: {
  draft: PolicyDraft;
  onChange: (d: PolicyDraft) => void;
  suppliers: Supplier[];
  errors: PolicyValidationError[];
  idPrefix: string;
  /** Limits enforced on-chain: shown read-only. Permissions stay editable. */
  locked?: boolean;
}) {
  const err = (f: string) => errors.find((e) => e.field === f)?.message;
  const set = <K extends keyof PolicyDraft>(k: K, v: PolicyDraft[K]) => onChange({ ...draft, [k]: v });
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const money = (key: "budget" | "perActionLimit" | "approvalThreshold" | "dailyLimit", label: string, hint: string) => {
    const id = `${idPrefix}-${key}`;
    const e = err(key);
    return (
      <div>
        <label className="label" htmlFor={id}>
          {label}
        </label>
        <div className="relative">
          <input
            id={id}
            className="field pr-14 font-mono"
            inputMode="decimal"
            value={draft[key]}
            onChange={(ev) => set(key, ev.target.value)}
            aria-invalid={!!e}
            aria-describedby={`${id}-hint`}
          />
          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-subtle">{draft.currency}</span>
        </div>
        <p id={`${id}-hint`} className={cx("mt-1 text-xs", e ? "text-deny" : "text-subtle")}>
          {e ?? hint}
        </p>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <fieldset disabled={locked} className="grid gap-4 disabled:opacity-60 sm:grid-cols-2">
        {money("budget", "Total spending limit", "Total spend authority.")}
        {money("dailyLimit", "Daily limit", "Per UTC day. Leave empty for none.")}
        {money(
          "perActionLimit",
          "Per-transaction limit",
          draft.overLimit === "approval" ? "Above it, the owner must approve." : "Anything above is blocked.",
        )}
        {money(
          "approvalThreshold",
          "Approval threshold",
          draft.approvalWhen === "above" ? "Above this needs a human." : "At or above this needs a human.",
        )}
        <div>
          <label className="label" htmlFor={`${idPrefix}-overLimit`}>
            Above the per-transaction limit
          </label>
          <select
            id={`${idPrefix}-overLimit`}
            className="field"
            value={draft.overLimit}
            onChange={(e) => set("overLimit", e.target.value as PolicyDraft["overLimit"])}
          >
            <option value="block">Block</option>
            <option value="approval">Ask the owner</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor={`${idPrefix}-approvalWhen`}>
            Threshold amount itself
          </label>
          <select
            id={`${idPrefix}-approvalWhen`}
            className="field"
            value={draft.approvalWhen}
            onChange={(e) => set("approvalWhen", e.target.value as PolicyDraft["approvalWhen"])}
          >
            <option value="at_or_above">Needs approval</option>
            <option value="above">Allowed automatically</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor={`${idPrefix}-currency`}>
            Currency
          </label>
          <input
            id={`${idPrefix}-currency`}
            className="field font-mono uppercase"
            maxLength={3}
            value={draft.currency}
            onChange={(e) => set("currency", e.target.value.toUpperCase())}
            aria-invalid={!!err("currency")}
          />
          <p className={cx("mt-1 text-xs", err("currency") ? "text-deny" : "text-subtle")}>
            {err("currency") ?? "3 letters, e.g. USD. Use SUI to anchor the agent on Sui."}
          </p>
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor={`${idPrefix}-expires`}>
            Authority expires
          </label>
          <input
            id={`${idPrefix}-expires`}
            type="datetime-local"
            className="field [color-scheme:dark]"
            value={draft.expiresAt}
            onChange={(e) => set("expiresAt", e.target.value)}
            aria-invalid={!!err("expiresAt")}
          />
          <p className={cx("mt-1 text-xs", err("expiresAt") ? "text-deny" : "text-subtle")}>
            {err("expiresAt") ?? "After this, every request is denied."}
          </p>
        </div>
      </fieldset>

      <fieldset>
        <legend className="label">Permitted actions</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {GRANTABLE_ACTIONS.map((t) => (
            <label
              key={t.id}
              className={cx(
                "flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-sm transition-colors",
                draft.allowedActions.includes(t.id) ? "border-accent/40 bg-accent/10" : "hairline hover:border-fg/20",
              )}
            >
              <input
                type="checkbox"
                className="accent-[#1f6fa8]"
                checked={draft.allowedActions.includes(t.id)}
                onChange={() => set("allowedActions", toggle(draft.allowedActions, t.id))}
              />
              {t.label}
            </label>
          ))}
        </div>
        {err("allowedActions") && <p className="mt-1 text-xs text-deny">{err("allowedActions")}</p>}
        <p className="mt-2 text-xs text-subtle">
          Never grantable: changing own permissions, approving suppliers, funding its own account. Only you can do those.
        </p>
      </fieldset>

      <fieldset disabled={locked} className="disabled:opacity-60">
        <legend className="label">Approved suppliers</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {suppliers.map((s) => (
            <label
              key={s.id}
              className={cx(
                "flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-sm transition-colors",
                draft.approvedSupplierIds.includes(s.id) ? "border-accent/40 bg-accent/10" : "hairline hover:border-fg/20",
              )}
            >
              <input
                type="checkbox"
                className="accent-[#1f6fa8]"
                checked={draft.approvedSupplierIds.includes(s.id)}
                onChange={() => set("approvedSupplierIds", toggle(draft.approvedSupplierIds, s.id))}
              />
              <span className="min-w-0">
                <span className="block truncate">{s.name}</span>
                <span className="block text-xs text-subtle">{s.category}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  );
}
