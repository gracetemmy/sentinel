"use client";

import { useState, type FormEvent } from "react";
import { useDAppKit, useWalletConnection } from "@mysten/dapp-kit-react";
import { CheckCircle2, CircleDashed, ExternalLink, Landmark, ShieldCheck, UserPlus, Wallet, Wrench } from "lucide-react";
import { isValidSuiAddress, normalizeSuiAddress } from "@mysten/sui/utils";
import { Pill, cx, toast } from "@/components/ui";
import { formatMoney, type Agent, type SentinelState } from "@/lib/engine";
import { explorerObject, explorerTx, shortAddr, toMist, type ChainConfig } from "@/lib/sui-shared";
import { sentinel } from "@/lib/store";
import WalletButton from "./WalletButton";
import { buildAddAdmin, buildRegisterAndCreateVault, buildWithdraw } from "./vault-tx";

const ENFORCED = [
  "The agent has its own on-chain identity, and only its own managed key can spend from its vault",
  "Only suppliers on the vault's list can be paid",
  "Hard per-payment limit, daily limit, total budget, vault balance and expiry are checked on-chain",
  "Above the approval threshold, a one-time approval from the owner or an administrator is required, bound to the exact payment and expiring",
  "Paused or revoked agents cannot spend, even by calling the contract directly",
  "Each request can be paid once (replay protection)",
  "Only the owner can change limits or recipients and withdraw funds",
];

export default function SuiPanel({
  agent,
  state,
  chain,
  onEditPolicy,
}: {
  agent: Agent;
  state: SentinelState;
  chain: ChainConfig;
  onEditPolicy: () => void;
}) {
  if (agent.chain) return <Anchored agent={agent} />;
  if (!chain.enabled) return <NotConfigured chain={chain} />;
  return <AnchorFlow agent={agent} state={state} chain={chain} onEditPolicy={onEditPolicy} />;
}

function Anchored({ agent }: { agent: Agent }) {
  const c = agent.chain!;
  return (
    <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
      <section className="panel p-5">
        <div className="flex items-center gap-2">
          <Landmark className="h-5 w-5 text-cyan" aria-hidden />
          <h3 className="font-semibold">Anchored on Sui {c.network}</h3>
          <Pill>{c.revokedDigest ? "Revoked on-chain" : c.status === "paused" ? "Paused on-chain" : "Active on-chain"}</Pill>
        </div>
        {!c.profileId && (
          <p className="mt-2 text-xs text-hold">Made with SENTINEL&apos;s first contract version: no on-chain identity, approvals or pause. Create a new agent to use them.</p>
        )}
        <dl className="mt-4 space-y-3 text-sm">
          {[
            ...(c.profileId ? [["Agent identity (AgentProfile)", c.profileId, explorerObject(c.network, c.profileId)]] : []),
            ["Budget vault", c.vaultId, explorerObject(c.network, c.vaultId)],
            ["Owner wallet", c.owner, explorerObject(c.network, c.owner)],
            ...(c.signer ? [["Agent's managed signer", c.signer, explorerObject(c.network, c.signer)]] : []),
            [c.profileId ? "SENTINEL gas sponsor" : "SENTINEL operator", c.operator, explorerObject(c.network, c.operator)],
            ["Registered in transaction", c.createdDigest, explorerTx(c.network, c.createdDigest)],
            ...(c.statusDigest && c.statusDigest !== c.createdDigest ? [["Last status change", c.statusDigest, explorerTx(c.network, c.statusDigest)]] : []),
          ].map(([label, value, href]) => (
            <div key={label}>
              <dt className="text-xs text-subtle">{label}</dt>
              <dd>
                <a className="inline-flex items-center gap-1 break-all font-mono text-xs text-cyan hover:underline" href={href} target="_blank" rel="noreferrer">
                  {value} <ExternalLink className="h-3 w-3 shrink-0" />
                </a>
              </dd>
            </div>
          ))}
          <div>
            <dt className="text-xs text-subtle">Deposited</dt>
            <dd className="font-mono">{formatMoney(c.funded, "SUI")}</dd>
          </div>
        </dl>
        {c.profileId && <OwnerTools agent={agent} />}
      </section>
      <section className="panel p-5">
        <h3 className="flex items-center gap-2 font-semibold">
          <ShieldCheck className="h-5 w-5 text-allow" aria-hidden /> Enforced on-chain
        </h3>
        <p className="mt-1 text-xs text-muted">Even if SENTINEL&apos;s servers were compromised, the vault itself refuses anything outside these rules.</p>
        <ul className="mt-3 space-y-2 text-sm">
          {ENFORCED.map((x) => (
            <li key={x} className="flex gap-2">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-allow" aria-hidden /> {x}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/** Owner-only actions signed by the owner's wallet: name an administrator, withdraw unspent SUI. */
function OwnerTools({ agent }: { agent: Agent }) {
  const c = agent.chain!;
  const dAppKit = useDAppKit();
  const conn = useWalletConnection();
  const [admin, setAdmin] = useState("");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const isOwner = conn.isConnected && conn.account.address.toLowerCase() === c.owner.toLowerCase();

  async function run(label: string, build: () => import("@mysten/sui/transactions").Transaction, done: string) {
    setBusy(label);
    try {
      const res = await dAppKit.signAndExecuteTransaction({ transaction: build(), network: c.network as "testnet" });
      if (res.FailedTransaction) throw new Error(`Sui refused it: ${JSON.stringify(res.FailedTransaction.status.error ?? "").slice(0, 160)}`);
      toast(`${done} Transaction ${res.Transaction.digest.slice(0, 10)}…`);
      return true;
    } catch (e) {
      toast(e instanceof Error ? e.message : "Signing failed.", "error");
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function addAdmin(e: FormEvent) {
    e.preventDefault();
    if (!isValidSuiAddress(normalizeSuiAddress(admin.trim()))) return toast("Enter a valid Sui address.", "error");
    if (await run("Adding…", () => buildAddAdmin(c, normalizeSuiAddress(admin.trim())), "Administrator added: they can approve payments and pause this agent.")) setAdmin("");
  }

  async function withdraw(e: FormEvent) {
    e.preventDefault();
    const n = Number(amount);
    if (!(n > 0)) return toast("Enter an amount in SUI.", "error");
    if (await run("Withdrawing…", () => buildWithdraw(c, toMist(n), c.owner), `${n} SUI withdrawn to your wallet.`)) setAmount("");
  }

  return (
    <div className="mt-5 space-y-3 border-t hairline pt-4 text-sm">
      <div className="text-xs font-medium text-muted">Owner controls (signed by your wallet)</div>
      {!isOwner ? (
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-subtle">Connect the owner wallet {shortAddr(c.owner)} to use these.</span>
          {!conn.isConnected && <WalletButton />}
        </div>
      ) : (
        <>
          <form className="flex gap-2" onSubmit={addAdmin}>
            <input className="field font-mono text-xs" placeholder="0x… administrator address" value={admin} onChange={(e) => setAdmin(e.target.value)} aria-label="Administrator address" />
            <button className="btn btn-ghost btn-sm shrink-0" disabled={!!busy}>
              <UserPlus className="h-3.5 w-3.5" aria-hidden /> Add admin
            </button>
          </form>
          <form className="flex gap-2" onSubmit={withdraw}>
            <input className="field font-mono text-xs" inputMode="decimal" placeholder="SUI to withdraw" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="SUI to withdraw" />
            <button className="btn btn-ghost btn-sm shrink-0" disabled={!!busy}>
              <Wallet className="h-3.5 w-3.5" aria-hidden /> {busy === "Withdrawing…" ? busy : "Withdraw"}
            </button>
          </form>
          <p className="text-[11px] text-subtle">Administrators can approve payments and pause the agent. They cannot change limits, resume, revoke or withdraw.</p>
        </>
      )}
    </div>
  );
}

function NotConfigured({ chain }: { chain: ChainConfig }) {
  return (
    <section className="panel space-y-4 p-6">
      <div className="flex items-start gap-3">
        <Wrench className="mt-0.5 h-5 w-5 text-hold" aria-hidden />
        <div>
          <h3 className="font-semibold">Sui is not configured on this server yet</h3>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            The vault contract is in <code className="font-mono text-fg">move/sentinel</code>. Publish it to {chain.network} and set{" "}
            {chain.missing.map((m, i) => (
              <span key={m}>
                {i > 0 && " and "}
                <code className="font-mono text-fg">{m}</code>
              </span>
            ))}{" "}
            in <code className="font-mono text-fg">web/.env.local</code>, then restart. The steps are in the README.
          </p>
        </div>
      </div>
      <ul className="space-y-2 text-sm text-muted">
        {ENFORCED.map((x) => (
          <li key={x} className="flex gap-2">
            <CircleDashed className="mt-0.5 h-4 w-4 shrink-0 text-subtle" aria-hidden /> {x}
          </li>
        ))}
      </ul>
    </section>
  );
}

function AnchorFlow({
  agent,
  state,
  chain,
  onEditPolicy,
}: {
  agent: Agent;
  state: SentinelState;
  chain: ChainConfig;
  onEditPolicy: () => void;
}) {
  const dAppKit = useDAppKit();
  const conn = useWalletConnection();
  const [busy, setBusy] = useState<string | null>(null);
  const checks = [
    { ok: agent.policy.currency === "SUI", label: "Policy currency is SUI", fix: "Change it on the Policy tab" },
    { ok: agent.spent === 0 && agent.reserved === 0, label: "Agent has not spent yet", fix: "Create a fresh agent for on-chain payments" },
    { ok: agent.policy.approvedSupplierIds.length > 0, label: "At least one approved supplier", fix: "Add one on the Policy tab" },
    {
      ok: agent.policy.overLimit !== "approval",
      label: "Per-transaction limit is a hard limit",
      fix: "Set \"Above the per-transaction limit\" to Block on the Policy tab",
    },
    { ok: conn.isConnected, label: "Sui wallet connected", fix: "" },
  ];
  const ready = checks.every((c) => c.ok);

  async function anchor() {
    setBusy("Creating the agent's managed signer…");
    try {
      const { address: signer } = await sentinel.provisionSigner(agent.id);
      setBusy("Approve the transaction in your wallet…");
      const tx = buildRegisterAndCreateVault(chain.packageId!, signer, agent, state.suppliers);
      const res = await dAppKit.signAndExecuteTransaction({ transaction: tx, network: chain.network });
      if (res.FailedTransaction) throw new Error(`Transaction failed: ${JSON.stringify(res.FailedTransaction.status.error ?? "").slice(0, 160)}`);
      setBusy("Verifying the vault on-chain…");
      await dAppKit.getClient(chain.network).waitForTransaction({ digest: res.Transaction.digest });
      await sentinel.anchor(agent.id, res.Transaction.digest);
      toast(`${agent.name} is now anchored on Sui.`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Anchoring failed.", "error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
      <section className="panel p-5">
        <h3 className="flex items-center gap-2 font-semibold">
          <Landmark className="h-5 w-5 text-cyan" aria-hidden /> Anchor this agent on Sui
        </h3>
        <p className="mt-1 text-sm text-muted">
          One signature from your wallet registers the agent on Sui with its own managed signing key, and creates its vault with
          the agent&apos;s budget of <strong className="text-fg">{formatMoney(agent.policy.budget, agent.policy.currency)}</strong>. Payments
          within its authority are then signed by the agent&apos;s key (SENTINEL pays the gas). Larger ones need your approval on-chain.
        </p>
        <ul className="mt-4 space-y-2 text-sm">
          {checks.map((c) => (
            <li key={c.label} className="flex items-start gap-2">
              {c.ok ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-allow" aria-hidden />
              ) : (
                <CircleDashed className="mt-0.5 h-4 w-4 shrink-0 text-subtle" aria-hidden />
              )}
              <span className={cx(!c.ok && "text-muted")}>
                {c.label}
                {!c.ok && c.fix && (
                  <>
                    {" — "}
                    {c.fix.includes("Policy") ? (
                      <button className="text-cyan hover:underline" onClick={onEditPolicy}>
                        {c.fix}
                      </button>
                    ) : (
                      <span className="text-subtle">{c.fix}</span>
                    )}
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
        <div className="mt-5 flex flex-wrap items-center gap-3 border-t hairline pt-4">
          {!conn.isConnected && <WalletButton />}
          <button className="btn btn-primary" disabled={!ready || !!busy} onClick={anchor}>
            <Landmark className="h-4 w-4" aria-hidden />
            {busy ?? `Register on Sui and deposit ${agent.policy.budget} SUI`}
          </button>
        </div>
        {conn.isConnected && (
          <p className="mt-3 text-xs text-subtle">
            Owner will be {shortAddr(conn.account.address)} on {chain.network}. Need test SUI?{" "}
            <a className="text-cyan hover:underline" href="https://faucet.sui.io" target="_blank" rel="noreferrer">
              faucet.sui.io
            </a>
          </p>
        )}
      </section>
      <section className="panel p-5">
        <h3 className="flex items-center gap-2 font-semibold">
          <ShieldCheck className="h-5 w-5 text-allow" aria-hidden /> What the vault enforces
        </h3>
        <ul className="mt-3 space-y-2 text-sm text-muted">
          {ENFORCED.map((x) => (
            <li key={x} className="flex gap-2">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-allow/70" aria-hidden /> {x}
            </li>
          ))}
        </ul>
        <p className="mt-4 text-xs text-subtle">
          Package <span className="font-mono">{shortAddr(chain.packageId!)}</span> · gas sponsor{" "}
          <span className="font-mono">{shortAddr(chain.sponsor!)}</span> · signer keys: {chain.signerProvider}
        </p>
      </section>
    </div>
  );
}
