"use client";

import { useState } from "react";
import { useDAppKit, useWalletConnection } from "@mysten/dapp-kit-react";
import { PenLine, TriangleAlert } from "lucide-react";
import { Modal, toast } from "@/components/ui";
import { shortAddr } from "@/lib/sui-shared";
import { sentinel, type WalletSignatureRequest } from "@/lib/store";
import WalletButton from "./WalletButton";
import { buildApprove } from "./vault-tx";

/**
 * Second factor for payments from a Sui vault: after the passcode check, the
 * owner's wallet creates a one-time on-chain approval for exactly this
 * payment (recipient, amount, payload hash, short expiry). SENTINEL verifies
 * it, then the agent's managed signer executes the payment, and the vault
 * checks every rule again.
 */
export default function WalletSign({ request, onClose }: { request: WalletSignatureRequest | null; onClose: () => void }) {
  const dAppKit = useDAppKit();
  const conn = useWalletConnection();
  const [busy, setBusy] = useState<string | null>(null);
  const legacy = !!request && !request.profileId;

  async function sign() {
    if (!request) return;
    setBusy("Approve in your wallet…");
    try {
      const res = await dAppKit.signAndExecuteTransaction({ transaction: buildApprove(request), network: request.network as "testnet" });
      if (res.FailedTransaction) throw new Error(`The vault refused the approval: ${JSON.stringify(res.FailedTransaction.status.error ?? "").slice(0, 160)}`);
      setBusy("Verifying the approval and paying…");
      await dAppKit.getClient(request.network as "testnet").waitForTransaction({ digest: res.Transaction.digest });
      const out = await sentinel.confirmOnChainApproval(request.actionId, res.Transaction.digest);
      if (out.status === "executed") toast("Approved on Sui and paid from the vault.");
      else toast("Approved on Sui, but the vault refused the payment. The action shows the reason.", "error");
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Signing failed.", "error");
    } finally {
      setBusy(null);
    }
  }

  async function cancel() {
    if (request) await sentinel.cancelSignature(request.actionId).catch(() => {});
    toast("Not signed. The request is back in the approval queue.", "info");
    onClose();
  }

  return (
    <Modal open={!!request} onClose={busy ? () => {} : cancel} title="Approve on Sui with your wallet">
      {request && (
        <div className="space-y-4 text-sm">
          <p className="text-muted">
            Your passcode was accepted and the policy re-check passed. This agent is anchored on Sui, so your wallet now signs a one-time
            approval for exactly <strong className="font-mono text-fg">{Number(request.amountMist) / 1e9} SUI</strong> to{" "}
            <span className="font-mono text-fg">{shortAddr(request.supplier)}</span>, valid for 30 minutes. The agent&apos;s own key then pays
            it, and the vault refuses if any detail changed.
          </p>
          <p className="text-xs text-subtle">
            Owner: <span className="font-mono">{shortAddr(request.owner)}</span> · administrators can approve too · {request.network}
          </p>
          {legacy && (
            <p className="flex gap-2 rounded-lg border border-hold/25 bg-hold/5 p-3 text-xs text-hold">
              <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden />
              This vault was made with SENTINEL&apos;s first contract version, which cannot take on-chain approvals. Create a new agent and anchor it.
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2 border-t hairline pt-4">
            <button className="btn btn-ghost" onClick={cancel} disabled={!!busy}>
              Not now
            </button>
            {conn.isConnected ? (
              <button className="btn btn-primary" onClick={sign} disabled={!!busy || legacy}>
                <PenLine className="h-4 w-4" aria-hidden /> {busy ?? "Approve on Sui"}
              </button>
            ) : (
              <WalletButton />
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
