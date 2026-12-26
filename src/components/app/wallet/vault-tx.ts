"use client";

import { Transaction } from "@mysten/sui/transactions";
import { fromHex } from "@mysten/sui/utils";
import type { Agent, ChainLink, Supplier } from "@/lib/engine";
import { onChainThreshold, toMist } from "@/lib/sui-shared";
import type { WalletSignatureRequest } from "@/lib/store";

/**
 * One owner signature registers the agent on Sui and creates its funded vault:
 *   agent_registry::new  → AgentProfile (owner = connected wallet, signer = the agent's managed key)
 *   agent_vault::create  → the agent's vault, with limits copied from the policy, funded with its budget
 *   agent_registry::share
 */
export function buildRegisterAndCreateVault(packageId: string, signer: string, agent: Agent, suppliers: Supplier[]): Transaction {
  const p = agent.policy;
  const tx = new Transaction();
  const [profile] = tx.moveCall({
    target: `${packageId}::agent_registry::new`,
    arguments: [tx.pure.string(agent.id), tx.pure.address(signer), tx.object.clock()],
  });
  const [funding] = tx.splitCoins(tx.gas, [tx.pure.u64(toMist(p.budget))]);
  const addresses = suppliers.filter((s) => p.approvedSupplierIds.includes(s.id)).map((s) => s.suiAddress);
  tx.moveCall({
    target: `${packageId}::agent_vault::create`,
    arguments: [
      profile,
      tx.pure.u64(toMist(p.budget)),
      tx.pure.u64(toMist(p.perActionLimit)),
      tx.pure.u64(onChainThreshold(p)),
      // Daily limit; without one the vault uses the total budget, which never binds.
      tx.pure.u64(toMist(p.dailyLimit ?? p.budget)),
      tx.pure.u64(BigInt(new Date(p.expiresAt).getTime())),
      tx.pure.vector("address", addresses),
      funding,
      tx.object.clock(),
    ],
  });
  tx.moveCall({ target: `${packageId}::agent_registry::share`, arguments: [profile] });
  return tx;
}

/**
 * `agent_vault::approve`: the owner's (or an administrator's) wallet creates a
 * one-time ActionApproval for exactly this request, recipient and amount,
 * bound to the action's payload hash and expiring soon. SENTINEL then has the
 * agent's signer execute it.
 */
export function buildApprove(sig: WalletSignatureRequest): Transaction {
  if (!sig.profileId) throw new Error("This vault is from the first contract version and cannot take on-chain approvals.");
  const tx = new Transaction();
  tx.moveCall({
    target: `${sig.packageId}::agent_vault::approve`,
    arguments: [
      tx.object(sig.profileId),
      tx.object(sig.vaultId),
      tx.pure.string(sig.actionId),
      tx.pure.address(sig.supplier),
      tx.pure.u64(BigInt(sig.amountMist)),
      tx.pure.vector("u8", Array.from(fromHex(sig.payloadHash))),
      tx.pure.u64(BigInt(sig.expiresAtMs)),
      tx.object.clock(),
    ],
  });
  return tx;
}

export type ChainStatusAction = "pause" | "resume" | "revoke";

/** Pause (owner or administrator), resume or revoke (owner) the agent's on-chain identity. */
export function buildSetStatus(chain: ChainLink, action: ChainStatusAction): Transaction {
  const tx = new Transaction();
  if (!chain.profileId) {
    // First contract version: only vault-level revoke existed.
    if (action !== "revoke") throw new Error("This vault is from the first contract version and cannot be paused on-chain.");
    tx.moveCall({ target: `${chain.packageId}::agent_vault::revoke`, arguments: [tx.object(chain.vaultId)] });
    return tx;
  }
  tx.moveCall({ target: `${chain.packageId}::agent_registry::${action}`, arguments: [tx.object(chain.profileId)] });
  return tx;
}

/** Owner names a wallet that may approve payments and pause the agent (never change policy). */
export function buildAddAdmin(chain: ChainLink, admin: string): Transaction {
  const tx = new Transaction();
  tx.moveCall({ target: `${chain.packageId}::agent_registry::add_admin`, arguments: [tx.object(chain.profileId!), tx.pure.address(admin)] });
  return tx;
}

/** Owner withdraws unspent SUI from the vault back to the wallet. */
export function buildWithdraw(chain: ChainLink, amountMist: bigint, to: string): Transaction {
  const tx = new Transaction();
  const [coin] = tx.moveCall({ target: `${chain.packageId}::agent_vault::withdraw`, arguments: [tx.object(chain.vaultId), tx.pure.u64(amountMist)] });
  tx.transferObjects([coin], tx.pure.address(to));
  return tx;
}
