"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { KeyRound, Landmark, LogOut, RotateCcw, UserRound } from "lucide-react";
import { PasscodeForm } from "@/components/app/PasscodeSetup";
import { LoadingBlock, Modal, PageHeader, Pill, toast } from "@/components/ui";
import { shortAddr } from "@/lib/sui-shared";
import { sentinel, useSentinelSnapshot } from "@/lib/store";

const WalletButton = dynamic(() => import("@/components/app/wallet/WalletButton"), { ssr: false });

export default function SettingsPage() {
  const snap = useSentinelSnapshot();
  const [confirmReset, setConfirmReset] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!snap) {
    return (
      <div className="space-y-6">
        <PageHeader title="Settings" />
        <LoadingBlock rows={3} />
      </div>
    );
  }
  const { me, chain } = snap;

  async function reset() {
    setBusy(true);
    try {
      await sentinel.reset();
      setConfirmReset(false);
      toast(me.provider === "demo" ? "Demo workspace restored to its starting data." : "Workspace reset to the starter agents.");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not reset.", "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Settings" description="Your account, approval passcode, wallet and workspace." />

      <section className="panel flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-4">
          {me.picture ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={me.picture} alt="" className="h-12 w-12 rounded-full" referrerPolicy="no-referrer" />
          ) : (
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-accent/15 text-accent">
              <UserRound className="h-6 w-6" aria-hidden />
            </span>
          )}
          <div>
            <div className="font-semibold">{me.name}</div>
            <div className="text-sm text-muted">{me.email ?? "Demo account · deleted after 24 hours"}</div>
            <div className="mt-1">
              <Pill tone={me.provider === "google" ? "accent" : "cyan"}>{me.provider === "google" ? "Signed in with Google" : "Demo workspace"}</Pill>
            </div>
          </div>
        </div>
        <form action="/api/auth/logout" method="post">
          <button className="btn btn-ghost btn-sm">
            <LogOut className="h-3.5 w-3.5" aria-hidden /> Sign out
          </button>
        </form>
      </section>

      <section className="panel p-5">
        <h2 className="flex items-center gap-2 font-semibold">
          <KeyRound className="h-4 w-4 text-cyan" aria-hidden /> Approval passcode
        </h2>
        <p className="mb-4 mt-1 text-sm text-muted">
          Required for every approve or reject decision. Stored only as a salted scrypt hash; five wrong attempts lock
          approvals for ten minutes.
          {me.demoPasscode && (
            <>
              {" "}
              The demo passcode is <span className="font-mono text-fg">{me.demoPasscode}</span>.
            </>
          )}
        </p>
        <PasscodeForm hasPasscode={me.hasPasscode} />
      </section>

      <section className="panel p-5">
        <h2 className="flex items-center gap-2 font-semibold">
          <Landmark className="h-4 w-4 text-cyan" aria-hidden /> Sui
        </h2>
        <div className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
          <div>
            <div className="text-xs text-subtle">Network</div>
            <div>{chain.network}</div>
          </div>
          <div>
            <div className="text-xs text-subtle">Vault package</div>
            <div className="font-mono">{chain.packageId ? shortAddr(chain.packageId) : <span className="text-hold">not published</span>}</div>
          </div>
          <div>
            <div className="text-xs text-subtle">SENTINEL gas sponsor</div>
            <div className="font-mono">{chain.sponsor ? shortAddr(chain.sponsor) : <span className="text-hold">not configured</span>}</div>
          </div>
        </div>
        <p className="mt-3 text-sm text-muted">
          Connect the wallet that will own your agents on Sui. It registers each agent, funds its vault, and signs approvals,
          pauses and revocations. Agents sign with their own managed keys ({chain.signerProvider}); SENTINEL pays their gas.
        </p>
        <div className="mt-4">
          <WalletButton />
        </div>
      </section>

      <section className="panel border-deny/20 p-5">
        <h2 className="flex items-center gap-2 font-semibold">
          <RotateCcw className="h-4 w-4 text-deny" aria-hidden /> {me.provider === "demo" ? "Restore demo data" : "Reset workspace"}
        </h2>
        <p className="mb-4 mt-1 text-sm text-muted">
          {me.provider === "demo"
            ? "Put the demo agents, history and pending approvals back to their starting point."
            : "Delete every request and audit event, replace your agents with the three starter agents, and revoke all API keys. Sui vaults are not affected: withdraw from them with your wallet."}
        </p>
        <button className="btn btn-danger btn-sm" onClick={() => setConfirmReset(true)}>
          {me.provider === "demo" ? "Restore demo data" : "Reset workspace"}
        </button>
      </section>

      <Modal open={confirmReset} onClose={() => setConfirmReset(false)} title="Are you sure?">
        <p className="text-sm text-muted">This cannot be undone.</p>
        <div className="mt-6 flex justify-end gap-2">
          <button className="btn btn-ghost" onClick={() => setConfirmReset(false)}>
            Cancel
          </button>
          <button className="btn btn-danger" onClick={reset} disabled={busy}>
            {busy ? "Working…" : "Yes, continue"}
          </button>
        </div>
      </Modal>
    </div>
  );
}
