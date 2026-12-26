"use client";

import { useState } from "react";
import { useDAppKit, useWalletConnection } from "@mysten/dapp-kit-react";
import { Lock, Pause, Play, TriangleAlert } from "lucide-react";
import { Modal, toast } from "@/components/ui";
import type { Agent } from "@/lib/engine";
import { shortAddr } from "@/lib/sui-shared";
import { sentinel } from "@/lib/store";
import WalletButton from "./WalletButton";
import { buildSetStatus, type ChainStatusAction } from "./vault-tx";

const COPY: Record<ChainStatusAction, { title: string; body: string; button: string; done: string; status: "paused" | "active" | "revoked" }> = {
  pause: {
    title: "Also pause the agent on Sui",
    body: "The agent is paused in SENTINEL. Pausing it on Sui too makes its vault refuse every payment, including direct contract calls and approvals already given, until you resume it.",
    button: "Pause on Sui",
    done: "Paused on Sui. The vault refuses every payment.",
    status: "paused",
  },
  resume: {
    title: "Also resume the agent on Sui",
    body: "The agent is active again in SENTINEL. Resume it on Sui so its vault accepts payments again. Approvals that expired while it was paused stay expired.",
    button: "Resume on Sui",
    done: "Resumed on Sui.",
    status: "active",
  },
  revoke: {
    title: "Also revoke the agent on Sui",
    body: "The agent is revoked in SENTINEL. Revoking it on Sui is permanent: its vault will never pay again, whoever asks. You can still withdraw what is left.",
    button: "Revoke on Sui",
    done: "Revoked on Sui. The vault can never pay again.",
    status: "revoked",
  },
};

/**
 * Pause, resume or revoke the agent's on-chain identity with the owner's
 * wallet (an administrator's wallet can pause). SENTINEL verifies the
 * transaction before recording it.
 */
export default function VaultStatus({ agent, action, onClose }: { agent: Agent; action: ChainStatusAction | null; onClose: () => void }) {
  const dAppKit = useDAppKit();
  const conn = useWalletConnection();
  const [busy, setBusy] = useState<string | null>(null);
  const chain = agent.chain;
  const copy = action ? COPY[action] : null;
  // Administrators may pause; resume and revoke need the owner.
  const wrongWallet = conn.isConnected && !!chain && action !== "pause" && conn.account.address.toLowerCase() !== chain.owner.toLowerCase();

  async function sign() {
    if (!chain || !action || !copy) return;
    setBusy("Confirm in your wallet…");
    try {
      const res = await dAppKit.signAndExecuteTransaction({ transaction: buildSetStatus(chain, action), network: chain.network as "testnet" });
      if (res.FailedTransaction) throw new Error(`Sui refused it: ${JSON.stringify(res.FailedTransaction.status.error ?? "").slice(0, 160)}`);
      setBusy("Verifying on-chain…");
      await dAppKit.getClient(chain.network as "testnet").waitForTransaction({ digest: res.Transaction.digest });
      await sentinel.confirmChainStatus(agent.id, copy.status, res.Transaction.digest);
      toast(copy.done);
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Signing failed.", "error");
    } finally {
      setBusy(null);
    }
  }

  const Icon = action === "resume" ? Play : action === "pause" ? Pause : Lock;
  return (
    <Modal open={!!action && !!chain} onClose={busy ? () => {} : onClose} title={copy?.title ?? ""}>
      {chain && copy && (
        <div className="space-y-4 text-sm">
          <p className="text-muted">{copy.body}</p>
          <p className="text-xs text-subtle">
            Agent identity <span className="font-mono">{shortAddr(chain.profileId ?? chain.vaultId)}</span> · owner{" "}
            <span className="font-mono">{shortAddr(chain.owner)}</span> · {chain.network}
          </p>
          {!conn.isConnected ? (
            <div className="flex items-center justify-between gap-3 rounded-lg border hairline p-3">
              <span className="text-muted">Connect the owner&apos;s wallet{action === "pause" ? " or an administrator's" : ""}.</span>
              <WalletButton />
            </div>
          ) : wrongWallet ? (
            <p className="flex items-center gap-2 rounded-lg border border-hold/30 bg-hold/5 p-3 text-hold">
              <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden /> Only the owner can do this. Switch to {shortAddr(chain.owner)}.
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <button className="btn btn-ghost" onClick={onClose} disabled={!!busy}>
              Later
            </button>
            <button className={action === "resume" ? "btn btn-primary" : "btn btn-danger"} onClick={sign} disabled={!conn.isConnected || wrongWallet || !!busy}>
              <Icon className="h-4 w-4" aria-hidden /> {busy ?? copy.button}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
