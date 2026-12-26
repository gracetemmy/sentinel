import "server-only";
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { Transaction } from "@mysten/sui/transactions";
import { fromBase64, normalizeSuiAddress, toHex } from "@mysten/sui/utils";
import type { Agent, ChainLink } from "@/lib/engine";
import { CHAIN_STATUS, onChainThreshold, toMist, type ChainConfig } from "@/lib/sui-shared";
import { signerProvider } from "./signer";

/**
 * SENTINEL's on-chain layer: Move package `sentinel` (`agent_registry`, `agent_vault`).
 *
 * - Each agent has an on-chain identity (AgentProfile) and one budget vault.
 * - Each agent signs with its own managed key (see signer.ts). SENTINEL's gas
 *   sponsor pays the gas, so agent keys never hold SUI and gas never mixes
 *   with the procurement budget.
 * - Owner/administrator actions (register, fund, approve, pause, resume,
 *   revoke) are signed by their own wallets in the browser; SENTINEL verifies
 *   each transaction's effects on-chain before recording it.
 *
 * Environment:
 *   SUI_NETWORK          testnet (default) | devnet | mainnet
 *   SUI_PACKAGE_ID       id printed by `sui client publish`
 *   SUI_OPERATOR_SECRET  suiprivkey… of SENTINEL's gas sponsor (needs gas)
 *   SENTINEL_SIGNER_KEY  base64 32-byte master key for managed agent keys
 */

type Network = "testnet" | "devnet" | "mainnet";
const URLS: Record<Network, string> = {
  testnet: "https://fullnode.testnet.sui.io:443",
  devnet: "https://fullnode.devnet.sui.io:443",
  mainnet: "https://fullnode.mainnet.sui.io:443",
};

const g = globalThis as unknown as { __suiClient?: SuiGrpcClient; __suiSponsor?: Ed25519Keypair | null };

function network(): Network {
  const n = process.env.SUI_NETWORK;
  return n === "devnet" || n === "mainnet" ? n : "testnet";
}

/** SENTINEL's gas sponsor. It can pay gas; the vault never accepts it as a spender. */
function sponsor(): Ed25519Keypair | null {
  if (g.__suiSponsor === undefined) {
    const secret = process.env.SUI_OPERATOR_SECRET;
    try {
      g.__suiSponsor = secret ? Ed25519Keypair.fromSecretKey(secret) : null;
    } catch {
      g.__suiSponsor = null;
    }
  }
  return g.__suiSponsor;
}

export function client(): SuiGrpcClient {
  if (!g.__suiClient) g.__suiClient = new SuiGrpcClient({ network: network(), baseUrl: URLS[network()] });
  return g.__suiClient;
}

export function chainConfig(): ChainConfig {
  const pkg = process.env.SUI_PACKAGE_ID;
  const sp = sponsor();
  const signers = signerProvider();
  const missing: string[] = [];
  if (!pkg) missing.push("SUI_PACKAGE_ID");
  if (!sp) missing.push("SUI_OPERATOR_SECRET");
  if (!signers.ready()) missing.push("SENTINEL_SIGNER_KEY");
  return {
    enabled: missing.length === 0,
    network: network(),
    packageId: pkg ?? null,
    sponsor: sp ? sp.toSuiAddress() : null,
    signerProvider: signers.name,
    missing,
  };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const addr = (a: unknown) => (typeof a === "string" && a ? normalizeSuiAddress(a) : "");
const num = (v: unknown) => (typeof v === "string" || typeof v === "number" || typeof v === "bigint" ? BigInt(v) : -1n);
/** vector<u8> as it appears in event JSON (bytes, base64 or hex) → lower-case hex. */
function bytesHex(v: unknown): string {
  if (Array.isArray(v)) return toHex(Uint8Array.from(v as number[]));
  if (typeof v === "string") {
    if (/^(0x)?[0-9a-f]+$/i.test(v) && v.replace(/^0x/, "").length === 64) return v.replace(/^0x/, "").toLowerCase();
    try {
      return toHex(fromBase64(v));
    } catch {
      return "";
    }
  }
  return "";
}

const VAULT_ABORTS: Record<number, string> = {
  0: "only the owner can do this",
  1: "only the agent's own signer can spend from this vault",
  2: "the agent is paused",
  3: "the vault's authority has expired",
  4: "the recipient is not an approved supplier",
  5: "the amount is above the hard per-payment limit",
  6: "the total budget would be exceeded",
  7: "the amount needs an approval",
  8: "the amount must be above zero",
  9: "the vault does not hold enough SUI",
  10: "the limits are invalid",
  11: "this request was already paid",
  12: "the daily limit would be exceeded",
  13: "the agent is revoked",
  14: "this vault belongs to a different agent",
  15: "the approver is not the owner or an administrator",
  16: "the payment does not match its approval",
  17: "the approval has expired",
  18: "the approval is invalid",
  100: "only the owner can do this",
  101: "only the owner or an administrator can do this",
  102: "the agent is revoked",
  103: "the agent's signer cannot be an administrator",
  104: "this agent already has a vault",
  105: "invalid agent signer",
};

/** Turns a Move abort into a plain-language reason, keeping the code. */
export function explainAbort(message: string): string {
  const m = /abort code:?\s*(\d+)/i.exec(message);
  if (!m) return message.slice(0, 240);
  const code = Number(m[1]);
  const where = /agent_registry/.test(message) ? "agent registry" : "vault";
  return `The Sui ${where} refused it: ${VAULT_ABORTS[code] ?? "rule violated"} (abort code ${code}).`;
}

async function fetchEvents(digest: string) {
  const res = await client().getTransaction({ digest, include: { events: true, effects: true } });
  const t = res.Transaction ?? res.FailedTransaction;
  if (!t) throw new Error("Transaction not found.");
  if (!t.status.success) throw new Error("The transaction failed on-chain.");
  return t.events ?? [];
}

function eventOf(events: { eventType: string; json?: unknown }[], packageId: string, name: string, match: (j: Record<string, unknown>) => boolean = () => true) {
  const type = `${normalizeSuiAddress(packageId)}::${name}`;
  const e = events.find((x) => x.eventType === type && x.json && match(x.json as Record<string, unknown>));
  return e?.json as Record<string, unknown> | undefined;
}

function requireIdentity(chain: ChainLink): asserts chain is ChainLink & { profileId: string; signer: string } {
  if (!chain.profileId || !chain.signer)
    throw new Error("This vault was made with SENTINEL's first contract version. Create a new agent to use on-chain identity and approvals.");
}

/* ------------------------------------------------------------------ */
/* Identity and vault                                                  */
/* ------------------------------------------------------------------ */

/** Creates (once) and returns the agent's managed signing address. */
export async function provisionAgentSigner(workspaceId: string, agentId: string): Promise<string> {
  return signerProvider().provision(workspaceId, agentId);
}

/**
 * Verifies the owner's registration + vault transaction: the agent's
 * AgentProfile names SENTINEL's managed signer for this agent, and the vault's
 * limits match the agent's policy exactly.
 */
export async function verifyVaultCreation(digest: string, agent: Agent, workspaceId: string): Promise<ChainLink> {
  const cfg = chainConfig();
  if (!cfg.enabled) throw new Error("Sui is not configured on this server.");
  const expectedSigner = await signerProvider().address(workspaceId, agent.id);
  if (!expectedSigner) throw new Error("This agent has no managed signer yet.");
  const events = await fetchEvents(digest);
  const created = eventOf(events, cfg.packageId!, "agent_vault::VaultCreated");
  if (!created) throw new Error("No VaultCreated event from the SENTINEL package in this transaction.");
  if (created.agent_ref !== agent.id) throw new Error("The vault was created for a different agent.");
  if (addr(created.signer) !== addr(expectedSigner)) throw new Error("The agent's on-chain signer is not the key SENTINEL manages for it.");
  const registered = eventOf(events, cfg.packageId!, "agent_registry::AgentRegistered", (j) => addr(j.profile_id) === addr(created.profile_id));
  if (registered && addr(registered.owner) !== addr(created.owner)) throw new Error("The agent was registered by a different wallet.");
  const p = agent.policy;
  const expect: [string, bigint][] = [
    ["budget", toMist(p.budget)],
    ["per_action_limit", toMist(p.perActionLimit)],
    ["approval_threshold", onChainThreshold(p)],
    ["daily_limit", toMist(p.dailyLimit ?? p.budget)],
    ["expires_at_ms", BigInt(new Date(p.expiresAt).getTime())],
  ];
  for (const [k, v] of expect) if (num(created[k]) !== v) throw new Error(`On-chain ${k} does not match the agent's policy.`);
  return {
    network: cfg.network,
    packageId: cfg.packageId!,
    profileId: addr(created.profile_id),
    vaultId: addr(created.vault_id),
    owner: addr(created.owner),
    signer: addr(expectedSigner),
    operator: addr(cfg.sponsor),
    status: "active",
    statusDigest: digest,
    createdDigest: digest,
    funded: Number(num(created.funded)) / 1e9,
  };
}

/** Verifies a pause / resume / revoke of the agent's on-chain identity. */
export async function verifyStatusChange(chain: ChainLink, digest: string, status: keyof typeof CHAIN_STATUS): Promise<string> {
  const events = await fetchEvents(digest);
  if (!chain.profileId) {
    // First contract version: revocation lived on the vault.
    const ok = status === "revoked" && eventOf(events, chain.packageId, "agent_vault::PolicyChanged", (j) => addr(j.vault_id) === addr(chain.vaultId) && j.revoked === true);
    if (!ok) throw new Error("This transaction did not revoke the agent's vault.");
    return chain.owner;
  }
  const changed = eventOf(
    events,
    chain.packageId,
    "agent_registry::AgentStatusChanged",
    (j) => addr(j.profile_id) === addr(chain.profileId) && Number(j.status) === CHAIN_STATUS[status],
  );
  if (!changed) throw new Error(`This transaction did not ${status === "active" ? "resume" : status === "paused" ? "pause" : "revoke"} the agent on Sui.`);
  return addr(changed.by);
}

/* ------------------------------------------------------------------ */
/* Payments                                                            */
/* ------------------------------------------------------------------ */

/**
 * Verifies the approver's transaction created an ActionApproval for exactly
 * this request: same vault, request id, recipient, amount and payload hash.
 * The contract itself has checked that the approver is the owner or an
 * administrator and that the hard limits allow it.
 */
export async function verifyApprovalGrant(
  chain: ChainLink,
  digest: string,
  expected: { requestRef: string; supplier: string; amountSui: number; payloadHash: string },
): Promise<{ approvalId: string; approver: string }> {
  requireIdentity(chain);
  const events = await fetchEvents(digest);
  const j = eventOf(events, chain.packageId, "agent_vault::ApprovalGranted", (x) => addr(x.vault_id) === addr(chain.vaultId));
  if (!j) throw new Error("No ApprovalGranted event for this agent's vault in this transaction.");
  if (j.request_ref !== expected.requestRef) throw new Error("The approval is for a different request.");
  if (addr(j.supplier) !== addr(expected.supplier)) throw new Error("The approval names a different recipient.");
  if (num(j.amount) !== toMist(expected.amountSui)) throw new Error("The approval is for a different amount.");
  if (bytesHex(j.payload_hash) !== expected.payloadHash.toLowerCase()) throw new Error("The approval is bound to different payment details.");
  return { approvalId: addr(j.approval_id), approver: addr(j.approver) };
}

/**
 * The agent's managed signer pays from its vault, with gas sponsored by
 * SENTINEL. Used only for requests SENTINEL has authorized (the caller holds
 * the record in `executing`). With `approvalId`, consumes the on-chain approval.
 * Verifies the PaymentExecuted event before returning the digest.
 */
export async function agentExecute(
  workspaceId: string,
  agentId: string,
  chain: ChainLink,
  payment: { requestRef: string; supplier: string; amountSui: number; approvalId?: string },
): Promise<string> {
  requireIdentity(chain);
  const sp = sponsor();
  if (!sp) throw new Error("SENTINEL's gas sponsor (SUI_OPERATOR_SECRET) is not configured.");
  const managed = await signerProvider().address(workspaceId, agentId);
  if (!managed || addr(managed) !== addr(chain.signer)) throw new Error("The agent's managed signer does not match its on-chain identity.");

  const tx = new Transaction();
  tx.setSender(chain.signer);
  tx.setGasOwner(sp.toSuiAddress());
  const common = [tx.pure.string(payment.requestRef), tx.pure.address(payment.supplier), tx.pure.u64(toMist(payment.amountSui)), tx.object.clock()];
  if (payment.approvalId) {
    tx.moveCall({
      target: `${chain.packageId}::agent_vault::execute_approved`,
      arguments: [tx.object(chain.profileId), tx.object(chain.vaultId), tx.object(payment.approvalId), ...common],
    });
  } else {
    tx.moveCall({ target: `${chain.packageId}::agent_vault::execute`, arguments: [tx.object(chain.profileId), tx.object(chain.vaultId), ...common] });
  }

  let bytes: Uint8Array;
  try {
    bytes = await tx.build({ client: client() });
  } catch (e) {
    // Building simulates the transaction: a Move abort here means the vault refused it.
    throw new Error(explainAbort(e instanceof Error ? e.message : String(e)));
  }
  const agentSignature = await signerProvider().signTransaction(workspaceId, agentId, bytes);
  const { signature: sponsorSignature } = await sp.signTransaction(bytes);
  const res = await client().executeTransaction({ transaction: bytes, signatures: [agentSignature, sponsorSignature], include: { effects: true, events: true } });
  if (res.FailedTransaction) throw new Error(explainAbort(JSON.stringify(res.FailedTransaction.status.error ?? "unknown error")));
  const digest = res.Transaction!.digest;
  await client().waitForTransaction({ digest });

  // Trust the effects, not the status alone.
  const paid = eventOf(await fetchEvents(digest), chain.packageId, "agent_vault::PaymentExecuted", (j) => j.request_ref === payment.requestRef);
  if (!paid || addr(paid.vault_id) !== addr(chain.vaultId) || addr(paid.supplier) !== addr(payment.supplier) || num(paid.amount) !== toMist(payment.amountSui))
    throw new Error(`Transaction ${digest} did not show the expected payment.`);
  return digest;
}
