"use client";

import { useState } from "react";
import { useDAppKit, useWalletConnection, useWallets } from "@mysten/dapp-kit-react";
import { ExternalLink, LogOut, Wallet } from "lucide-react";
import { Modal, cx, toast } from "@/components/ui";
import { shortAddr } from "@/lib/sui-shared";

/** Connect / disconnect a Sui wallet (Slush and any Wallet Standard wallet). */
export default function WalletButton({ compact = false }: { compact?: boolean }) {
  const dAppKit = useDAppKit();
  const wallets = useWallets();
  const conn = useWalletConnection();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  if (conn.isConnected) {
    return (
      <div className={cx("flex items-center gap-2", compact && "w-full")}>
        <span
          className="inline-flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-cyan/25 bg-cyan/5 px-2.5 py-1.5 text-xs"
          title={conn.account.address}
        >
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-allow" aria-hidden />
          <span className="truncate font-mono">{shortAddr(conn.account.address)}</span>
        </span>
        <button
          className="rounded-lg p-1.5 text-muted hover:bg-fg/5 hover:text-fg"
          onClick={() => dAppKit.disconnectWallet()}
          aria-label="Disconnect wallet"
          title="Disconnect wallet"
        >
          <LogOut className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  return (
    <>
      <button
        className={cx("btn btn-ghost btn-sm", compact && "w-full")}
        onClick={() => setOpen(true)}
        disabled={conn.isConnecting || conn.isReconnecting}
      >
        <Wallet className="h-3.5 w-3.5 text-cyan" aria-hidden />
        {conn.isConnecting || conn.isReconnecting ? "Connecting…" : "Connect Sui wallet"}
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title="Connect a Sui wallet">
        {wallets.length === 0 ? (
          <div className="space-y-3 text-sm text-muted">
            <p>No Sui wallet was found in this browser.</p>
            <p>
              Install <strong className="text-fg">Slush</strong> (or any Sui Wallet Standard wallet), switch it to{" "}
              <strong className="text-fg">Testnet</strong>, and get free test SUI from the faucet.
            </p>
            <div className="flex flex-wrap gap-2 pt-2">
              <a className="btn btn-primary btn-sm" href="https://slush.app" target="_blank" rel="noreferrer">
                Get Slush <ExternalLink className="h-3.5 w-3.5" />
              </a>
              <a className="btn btn-ghost btn-sm" href="https://faucet.sui.io" target="_blank" rel="noreferrer">
                Testnet faucet <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          </div>
        ) : (
          <ul className="space-y-2">
            {wallets.map((w) => (
              <li key={w.name}>
                <button
                  className="flex w-full items-center gap-3 rounded-xl border hairline px-4 py-3 text-left text-sm transition-colors hover:border-accent/40 hover:bg-accent/5 disabled:opacity-50"
                  disabled={!!busy}
                  onClick={async () => {
                    setBusy(w.name);
                    try {
                      await dAppKit.connectWallet({ wallet: w });
                      setOpen(false);
                      toast(`${w.name} connected.`);
                    } catch (e) {
                      toast(e instanceof Error ? e.message : "Could not connect the wallet.", "error");
                    } finally {
                      setBusy(null);
                    }
                  }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {w.icon && <img src={w.icon} alt="" width={28} height={28} className="h-7 w-7 rounded-md" />}
                  <span className="flex-1 font-medium">{w.name}</span>
                  {busy === w.name && <span className="text-xs text-muted">Approve in wallet…</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Modal>
    </>
  );
}
