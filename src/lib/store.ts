"use client";

import { useSyncExternalStore } from "react";
import type { ActionType, AgentSource, Policy, PolicyValidationError, SentinelState } from "./engine";
import type { ChainConfig } from "./sui-shared";

/**
 * Client view of the signed-in workspace. All changes go to the server,
 * which runs them through the firewall and returns the new state. The
 * store polls so requests from external agents appear without a reload.
 */

export interface Me {
  id: string;
  name: string;
  email: string | null;
  picture: string | null;
  provider: "google" | "demo";
  hasPasscode: boolean;
  demoPasscode: string | null;
}

export interface Snapshot {
  state: SentinelState;
  me: Me;
  chain: ChainConfig;
  rev: number;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public fields: PolicyValidationError[] = [],
    public code?: string,
  ) {
    super(message);
  }
}

let snap: Snapshot | null = null;
let loading: Promise<void> | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

async function signOutExpired() {
  await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
  // Full reload on purpose: drops all client state from the expired session.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.href = "/login?error=session_expired";
}

async function load() {
  const res = await fetch("/api/app", { cache: "no-store" });
  if (res.status === 401) return signOutExpired();
  if (!res.ok) return;
  const next = (await res.json()) as Snapshot;
  if (!snap || next.rev !== snap.rev || next.me.hasPasscode !== snap.me.hasPasscode) {
    snap = next;
    emit();
  }
}

function subscribe(l: () => void) {
  listeners.add(l);
  if (!snap && !loading) loading = load().finally(() => (loading = null));
  if (!timer) {
    timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 4000);
  }
  return () => {
    listeners.delete(l);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

/** Returns null until the first load completes (and during server render). */
export function useSentinelSnapshot(): Snapshot | null {
  return useSyncExternalStore(subscribe, () => snap, () => null);
}

export function useSentinel(): SentinelState | null {
  return useSentinelSnapshot()?.state ?? null;
}

async function call<T = Record<string, unknown>>(op: string, payload: Record<string, unknown> = {}): Promise<T> {
  const res = await fetch("/api/app", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ op, ...payload }),
  });
  if (res.status === 401) {
    await signOutExpired();
    throw new ApiError("Your session ended. Please sign in again.", 401);
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(
      (data.error as string) ?? "Something went wrong.",
      res.status,
      (data.fields as PolicyValidationError[]) ?? [],
      data.code as string | undefined,
    );
  }
  if (data.state && snap) {
    snap = { ...snap, state: data.state as SentinelState, rev: snap.rev + 1 };
    emit();
    void load(); // pick up the authoritative revision
  }
  return data as T;
}

/** What the approver's wallet signs to create the on-chain ActionApproval. */
export interface WalletSignatureRequest {
  actionId: string;
  packageId: string;
  /** Null for vaults from the first contract version, which cannot take approvals. */
  profileId: string | null;
  vaultId: string;
  owner: string;
  network: string;
  supplier: string;
  amountMist: string;
  /** SHA-256 of the full action, hex: the approval is bound to it on-chain. */
  payloadHash: string;
  expiresAtMs: number;
}

export const sentinel = {
  refresh: load,
  /** Latest known copy of an action, from the current snapshot. */
  record: (actionId: string) => snap?.state.actions.find((a) => a.request.id === actionId) ?? null,
  createAgent: (input: { name: string; description: string; source: AgentSource; policy: Policy }) =>
    call<{ agentId: string; apiKey: string | null }>("createAgent", input),
  updatePolicy: (agentId: string, policy: Policy) => call("updatePolicy", { agentId, policy }),
  setAgentStatus: (agentId: string, status: "active" | "suspended" | "revoked") => call("setStatus", { agentId, status }),
  rotateKey: (agentId: string) => call<{ apiKey: string }>("rotateKey", { agentId }),
  submitAction: (input: { agentId: string; type: ActionType; supplierId?: string; amount?: number; description: string }) =>
    call<{ actionId: string }>("submit", input),
  decide: (actionId: string, decision: "approved" | "rejected", note: string, passcode: string, payloadHash?: string) =>
    call<{ status: string; signature: WalletSignatureRequest | null }>("decide", { actionId, decision, note, passcode, payloadHash }),
  /** After the approver's wallet created the on-chain approval: SENTINEL verifies it, then the agent's signer pays. */
  confirmOnChainApproval: (actionId: string, digest: string) => call<{ status: string }>("confirmOnChainApproval", { actionId, digest }),
  /** Creates (once) the agent's managed Sui signer and returns its address. */
  provisionSigner: (agentId: string) => call<{ address: string }>("provisionSigner", { agentId }),
  cancelSignature: (actionId: string) => call("cancelSignature", { actionId }),
  anchor: (agentId: string, digest: string) => call("anchor", { agentId, digest }),
  fund: (agentId: string, amount: number, passcode: string) => call("fund", { agentId, amount, passcode }),
  /** Records a pause, resume or revoke of the agent on Sui, after SENTINEL verified the transaction. */
  confirmChainStatus: (agentId: string, status: "active" | "paused" | "revoked", digest: string) =>
    call("confirmChainStatus", { agentId, status, digest }),
  setPasscode: (next: string, current?: string) =>
    call("setPasscode", { next, current }).then(async (r) => {
      await load();
      if (snap) {
        snap = { ...snap, me: { ...snap.me, hasPasscode: true } };
        emit();
      }
      return r;
    }),
  reset: () => call("reset"),
};
