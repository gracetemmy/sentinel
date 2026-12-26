/** Sui helpers shared by the server and the browser. */

export interface ChainConfig {
  enabled: boolean;
  network: "testnet" | "devnet" | "mainnet";
  packageId: string | null;
  /** SENTINEL address that pays gas for agents' transactions. */
  sponsor: string | null;
  /** Managed signing provider for agent keys. */
  signerProvider: string;
  missing: string[];
}

/** SUI → MIST (1 SUI = 10^9 MIST), exact for up to 9 decimal places. */
export function toMist(sui: number): bigint {
  const [whole, frac = ""] = sui.toFixed(9).split(".");
  return BigInt(whole) * 1_000_000_000n + BigInt(frac.padEnd(9, "0").slice(0, 9));
}

export function explorerTx(network: string, digest: string) {
  return `https://suiscan.xyz/${network}/tx/${digest}`;
}

export function explorerObject(network: string, id: string) {
  return `https://suiscan.xyz/${network}/object/${id}`;
}

export function shortAddr(a: string) {
  return a.length > 14 ? `${a.slice(0, 8)}…${a.slice(-4)}` : a;
}

/**
 * The vault asks for approval strictly above its threshold. A policy that needs
 * approval at or above the threshold maps to one MIST below it (exact in integers).
 */
export function onChainThreshold(p: { approvalThreshold: number; approvalWhen?: "at_or_above" | "above" }): bigint {
  const t = toMist(p.approvalThreshold);
  return p.approvalWhen === "above" || t === 0n ? t : t - 1n;
}

/** How long an on-chain approval stays valid: it is used right after the wallet signs it. */
export const ONCHAIN_APPROVAL_TTL_MS = 30 * 60 * 1000;

/** Lifecycle status codes of `agent_registry::AgentProfile`. */
export const CHAIN_STATUS = { active: 0, paused: 1, revoked: 2 } as const;
