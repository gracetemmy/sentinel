"use client";

import { useState, type FormEvent } from "react";
import { Bot, Check, Copy, Plug, TriangleAlert } from "lucide-react";
import { PolicyFields, draftFromPolicy, policyFromDraft, type PolicyDraft } from "@/components/app/PolicyForm";
import { Modal, cx, toast } from "@/components/ui";
import type { AgentSource, PolicyValidationError, SentinelState } from "@/lib/engine";
import { ApiError, sentinel } from "@/lib/store";

const DAY = 864e5;

export function CreateAgentModal({
  open,
  onClose,
  onCreated,
  state,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (agentId: string, apiKey: string | null) => void;
  state: SentinelState;
}) {
  return (
    <Modal open={open} onClose={onClose} title="New agent" wide>
      {open && <CreateAgentForm state={state} onCreated={onCreated} onCancel={onClose} />}
    </Modal>
  );
}

function CreateAgentForm({
  state,
  onCreated,
  onCancel,
}: {
  state: SentinelState;
  onCreated: (agentId: string, apiKey: string | null) => void;
  onCancel: () => void;
}) {
  const [source, setSource] = useState<AgentSource>("dashboard");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<PolicyDraft>(() =>
    draftFromPolicy({
      currency: "USD",
      budget: 2000,
      perActionLimit: 1000,
      approvalThreshold: 500,
      approvedSupplierIds: [],
      allowedActions: ["supplier.research"],
      expiresAt: new Date(Date.now() + 14 * DAY).toISOString(),
    }),
  );
  const [errors, setErrors] = useState<PolicyValidationError[]>([]);
  const nameErr = errors.find((e) => e.field === "name")?.message;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await sentinel.createAgent({ name, description, source, policy: policyFromDraft(draft) });
      toast(source === "external" ? `${name} registered. Copy its API key now.` : `${name} created.`);
      onCreated(r.agentId, r.apiKey);
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(err.fields);
        if (!err.fields.length) toast(err.message, "error");
      } else throw err;
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-6" noValidate>
      <fieldset>
        <legend className="label">Where does this agent run?</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {(
            [
              ["dashboard", Bot, "Inside SENTINEL", "You drive it from the Console. It has no API key and cannot call the API."],
              [
                "external",
                Plug,
                "Built by an external developer",
                "It runs on its own servers and calls the SENTINEL REST API with a secret API key issued now.",
              ],
            ] as const
          ).map(([v, Icon, title, body]) => (
            <label
              key={v}
              className={cx(
                "flex cursor-pointer gap-3 rounded-xl border p-3 text-sm transition-colors",
                source === v ? "border-accent/40 bg-accent/10" : "hairline hover:border-fg/20",
              )}
            >
              <input type="radio" name="source" className="sr-only" checked={source === v} onChange={() => setSource(v)} />
              <Icon className={cx("mt-0.5 h-5 w-5 shrink-0", source === v ? "text-cyan" : "text-subtle")} aria-hidden />
              <span>
                <span className="block font-medium">{title}</span>
                <span className="block text-xs text-muted">{body}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="na-name">
            Name
          </label>
          <input
            id="na-name"
            className="field"
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={!!nameErr}
            placeholder={source === "external" ? "e.g. Partner Invoice Bot" : "e.g. Office Supplies Agent"}
            autoFocus
          />
          {nameErr && <p className="mt-1 text-xs text-deny">{nameErr}</p>}
        </div>
        <div>
          <label className="label" htmlFor="na-desc">
            Description
          </label>
          <input id="na-desc" className="field" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What it does" />
        </div>
      </div>

      <div className="border-t hairline pt-6">
        <h3 className="mb-1 font-medium">Authority</h3>
        <p className="mb-5 text-sm text-muted">Start with least authority: grant only what the task needs.</p>
        <PolicyFields draft={draft} onChange={setDraft} suppliers={state.suppliers} errors={errors} idPrefix="na" />
      </div>

      <div className="flex justify-end gap-2 border-t hairline pt-5">
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "Saving…" : source === "external" ? "Register and issue API key" : "Create agent"}
        </button>
      </div>
    </form>
  );
}

/** Shows a freshly issued API key exactly once. */
export function ApiKeyReveal({ apiKey, onClose }: { apiKey: string | null; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Modal open={!!apiKey} onClose={onClose} title="Copy your API key">
      {apiKey && (
        <div className="space-y-4">
          <div className="flex gap-3 rounded-xl border border-hold/25 bg-hold/5 p-3 text-sm">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-hold" aria-hidden />
            <p>
              This is the only time the key is shown. SENTINEL stores only a hash of it. If you lose it, rotate the key from the
              agent&apos;s Integration tab.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-lg border hairline bg-ink-950 px-3 py-2.5 font-mono text-xs">{apiKey}</code>
            <button
              className="btn btn-ghost btn-sm shrink-0"
              onClick={() =>
                navigator.clipboard.writeText(apiKey).then(
                  () => {
                    setCopied(true);
                    toast("API key copied.");
                  },
                  () => toast("Could not copy. Select the key and copy it manually.", "error"),
                )
              }
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <p className="text-xs text-muted">
            The agent sends it as <code className="font-mono text-fg">Authorization: Bearer &lt;key&gt;</code>. SENTINEL derives
            the agent&apos;s identity from the key, so one agent can never act as another.
          </p>
          <div className="flex justify-end">
            <button className="btn btn-primary" onClick={onClose}>
              I&apos;ve stored it safely
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
