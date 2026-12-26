"use client";

import { useState, type FormEvent } from "react";
import { Check, Copy, KeyRound, Radio, RefreshCw, Send } from "lucide-react";
import { ActionList } from "@/components/app/ActionViews";
import { ApiKeyReveal } from "@/components/app/CreateAgent";
import { EmptyState, Modal, cx, relativeTime, toast } from "@/components/ui";
import { actionSpends, type Agent, type SentinelState } from "@/lib/engine";
import { sentinel } from "@/lib/store";

function CodeBlock({ code, label }: { code: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="code overflow-hidden rounded-xl">
      <div className="flex items-center justify-between border-b border-white/10 px-3 py-1.5 text-[11px] text-[#9fb6c8]">
        {label}
        <button
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-white/10 hover:text-white"
          onClick={() =>
            navigator.clipboard.writeText(code).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            })
          }
        >
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />} {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-[12px] leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function IntegrationPanel({ agent, state, now }: { agent: Agent; state: SentinelState; now: number }) {
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const integ = agent.integration!;
  const live = integ.lastSeenAt && now - new Date(integ.lastSeenAt).getTime() < 60 * 60 * 1000;
  const origin = typeof window !== "undefined" ? window.location.origin : "https://your-sentinel-host";
  const spendType = agent.policy.allowedActions.find((t) => actionSpends(t)) ?? "payment.initiate";
  const supplier = agent.policy.approvedSupplierIds[0] ?? state.suppliers[0]?.id ?? "sup_kestrel";
  const apiTraffic = state.actions.filter((r) => r.request.agentId === agent.id && r.request.channel === "api").slice(0, 8);

  async function rotate() {
    setBusy(true);
    try {
      const r = await sentinel.rotateKey(agent.id);
      setConfirmRotate(false);
      setRevealed(r.apiKey);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not rotate the key.", "error");
    } finally {
      setBusy(false);
    }
  }

  const curl = `curl -X POST ${origin}/api/v1/actions/authorize \\
  -H "Authorization: Bearer $SENTINEL_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"agent_id":"${agent.id}","action_type":"${spendType}","supplier_id":"${supplier}",
       "amount_minor":24000,"currency":"${agent.policy.currency}","idempotency_key":"inv-kf-4471"}'`;

  const sdk = `import { Sentinel } from "./sdk/sentinel.ts";

const sentinel = new Sentinel({
  baseUrl: "${origin}",
  apiKey: process.env.SENTINEL_API_KEY!,
});

// Ask before acting. SENTINEL decides; the agent obeys.
const result = await sentinel.authorize({
  actionType: "${spendType}",
  supplierId: "${supplier}",
  amountMinor: 24000,              // integer minor units
  currency: "${agent.policy.currency}",
  idempotencyKey: "inv-kf-4471",   // retries never execute twice
});

// result.decision: ALLOW | REQUIRE_APPROVAL | BLOCK, with result.reason_codes
if (result.decision === "REQUIRE_APPROVAL") {
  const final = await sentinel.waitForDecision(result.action_id); // polls until a human decides
  console.log(final.execution_status);
}`;

  return (
    <div className="space-y-6">
      <div className="grid gap-4 lg:grid-cols-[1.1fr_1fr]">
        <section className="panel p-5">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold">Connection</h3>
            <span
              className={cx(
                "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs",
                live ? "border-allow/30 bg-allow/10 text-allow" : "border-fg/10 text-muted",
              )}
            >
              <Radio className="h-3.5 w-3.5" aria-hidden />
              {live ? "Active in the last hour" : integ.lastSeenAt ? "Idle" : "Never connected"}
            </span>
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
            <div>
              <dt className="text-xs text-subtle">API key</dt>
              <dd className="mt-0.5 font-mono">{integ.keyPrefix}…</dd>
            </div>
            <div>
              <dt className="text-xs text-subtle">Issued</dt>
              <dd className="mt-0.5">{relativeTime(integ.keyCreatedAt, now)}</dd>
            </div>
            <div>
              <dt className="text-xs text-subtle">Last API call</dt>
              <dd className="mt-0.5">{integ.lastSeenAt ? relativeTime(integ.lastSeenAt, now) : "—"}</dd>
            </div>
            <div>
              <dt className="text-xs text-subtle">API requests</dt>
              <dd className="mt-0.5 font-mono">{integ.requestCount}</dd>
            </div>
          </dl>
          <div className="mt-5 flex flex-wrap gap-2 border-t hairline pt-4">
            <button className="btn btn-ghost btn-sm" onClick={() => setConfirmRotate(true)}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden /> Rotate API key
            </button>
          </div>
          <p className="mt-3 text-xs text-muted">
            The key is the agent&apos;s identity. SENTINEL stores only its hash, takes the agent ID from the key (never from the
            request body), and refuses Console requests for this agent.
          </p>
        </section>

        <TryIt agent={agent} state={state} origin={origin} spendType={spendType} />
      </div>

      <section className="space-y-3">
        <h3 className="font-semibold">Connect your agent</h3>
        <div className="grid gap-4 xl:grid-cols-2">
          <CodeBlock label="TypeScript SDK (web/sdk/sentinel.ts)" code={sdk} />
          <CodeBlock label="curl" code={curl} />
        </div>
        <div className="panel overflow-x-auto">
          <table className="w-full min-w-[520px] text-sm">
            <thead className="border-b hairline text-left text-xs text-subtle">
              <tr>
                <th className="px-4 py-2.5 font-medium">Endpoint</th>
                <th className="px-4 py-2.5 font-medium">Purpose</th>
              </tr>
            </thead>
            <tbody className="font-mono text-xs">
              {[
                ["GET /api/v1/agent", "Identity, policy and remaining budget"],
                ["GET /api/v1/suppliers", "Suppliers, flagged approved or not for this agent"],
                ["POST /api/v1/actions", "Ask permission to act; returns allow, hold or deny with every check"],
                ["GET /api/v1/actions/{id}", "Poll a held request until a human decides"],
              ].map(([e, p]) => (
                <tr key={e} className="border-b hairline last:border-0">
                  <td className="whitespace-nowrap px-4 py-2.5 text-cyan">{e}</td>
                  <td className="px-4 py-2.5 font-sans text-muted">{p}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h3 className="mb-3 font-semibold">Live API traffic</h3>
        {apiTraffic.length ? (
          <ActionList records={apiTraffic} state={state} showAgent={false} />
        ) : (
          <EmptyState
            showCompanion={false}
            title="No API calls yet"
            body="Requests from this agent's code appear here within a few seconds."
          />
        )}
      </section>

      <Modal open={confirmRotate} onClose={() => setConfirmRotate(false)} title="Rotate API key?">
        <p className="text-sm text-muted">
          A new key is issued and the current one stops working immediately. Update the agent&apos;s configuration with the new
          key.
        </p>
        <div className="mt-6 flex justify-end gap-2">
          <button className="btn btn-ghost" onClick={() => setConfirmRotate(false)}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={rotate} disabled={busy}>
            <KeyRound className="h-4 w-4" aria-hidden /> {busy ? "Rotating…" : "Rotate key"}
          </button>
        </div>
      </Modal>
      <ApiKeyReveal apiKey={revealed} onClose={() => setRevealed(null)} />
    </div>
  );
}

/** Calls the real public API from the browser, exactly as the agent's code would. */
function TryIt({ agent, state, origin, spendType }: { agent: Agent; state: SentinelState; origin: string; spendType: string }) {
  const [key, setKey] = useState("");
  const [supplierId, setSupplierId] = useState(agent.policy.approvedSupplierIds[0] ?? state.suppliers[0]?.id ?? "");
  const [amount, setAmount] = useState("240");
  const [out, setOut] = useState<{ status: number; body: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch(`${origin}/api/v1/actions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.trim()}`, "content-type": "application/json" },
        body: JSON.stringify({ type: spendType, supplierId, amount: Number(amount), description: "Test from the dashboard" }),
      });
      const json = await res.json();
      setOut({ status: res.status, body: JSON.stringify(json, null, 2) });
      void sentinel.refresh();
    } catch (err) {
      setOut({ status: 0, body: String(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={send} className="panel space-y-3 p-5">
      <div>
        <h3 className="font-semibold">Send a real API request</h3>
        <p className="text-xs text-muted">Paste this agent&apos;s API key. The request goes to the public API, exactly like the agent&apos;s own code.</p>
      </div>
      <input
        className="field font-mono text-xs"
        type="password"
        autoComplete="off"
        placeholder="sk_sentinel_…"
        value={key}
        onChange={(e) => setKey(e.target.value)}
        aria-label="API key"
      />
      <div className="grid grid-cols-[1fr_110px] gap-2">
        <select className="field text-xs" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} aria-label="Supplier">
          {state.suppliers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <input className="field font-mono text-xs" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount" />
      </div>
      <button className="btn btn-primary btn-sm" disabled={busy || key.trim().length < 20 || !Number.isFinite(Number(amount))}>
        <Send className="h-3.5 w-3.5" aria-hidden /> {busy ? "Sending…" : "POST /api/v1/actions"}
      </button>
      {out && (
        <pre className="max-h-56 overflow-auto code rounded-lg p-3 font-mono text-[11px]">
          <span className={out.status >= 200 && out.status < 300 ? "text-[#5fd3a0]" : "text-[#ff9aa6]"}>HTTP {out.status}</span>
          {"\n"}
          {out.body}
        </pre>
      )}
    </form>
  );
}
