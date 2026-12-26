"use client";

import type { ReactNode } from "react";
import { DAppKitProvider } from "@mysten/dapp-kit-react";
import { dAppKit } from "./dapp-kit";

/** Client-only: wallets are discovered through the browser's Wallet Standard API. */
export default function WalletProvider({ children }: { children: ReactNode }) {
  return <DAppKitProvider dAppKit={dAppKit}>{children}</DAppKitProvider>;
}
