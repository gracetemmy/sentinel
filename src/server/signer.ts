import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { db } from "./db";

/**
 * Managed agent signing.
 *
 * Every agent anchored on Sui has its own signing key, held by SENTINEL and
 * never by the AI model: the agent only ever sends requests to SENTINEL's
 * API. The Move contract accepts spending only from that key, and only
 * within the vault's rules.
 *
 * `SignerProvider` is the provider-independent interface. This build ships
 * `LocalEncryptedSigner`: keys are generated server-side and stored
 * encrypted (AES-256-GCM) with a master key from SENTINEL_SIGNER_KEY.
 * A KMS/HSM-backed provider can implement the same interface later.
 *
 * Deliberately, no caller can ask for an arbitrary transaction to be signed:
 * `sui.ts` builds the only two vault calls an agent may make, for requests
 * that SENTINEL has already authorized, and passes those bytes here.
 */
export interface SignerProvider {
  readonly name: string;
  /** True when the provider is configured and can sign. */
  ready(): boolean;
  /** Creates the agent's key if it has none; returns its Sui address. Idempotent. */
  provision(workspaceId: string, agentId: string): Promise<string>;
  /** The agent's Sui address, if provisioned. */
  address(workspaceId: string, agentId: string): Promise<string | null>;
  /** Signs transaction bytes built by SENTINEL's execution layer for this agent. */
  signTransaction(workspaceId: string, agentId: string, bytes: Uint8Array): Promise<string>;
}

// Table agent_signers is created with the rest of the schema in db.ts.

class LocalEncryptedSigner implements SignerProvider {
  readonly name = "local-encrypted";

  #masterKey(): Buffer | null {
    const raw = process.env.SENTINEL_SIGNER_KEY;
    if (!raw) return null;
    const key = Buffer.from(raw, "base64");
    return key.length === 32 ? key : null;
  }

  ready() {
    return this.#masterKey() !== null;
  }

  async #row(workspaceId: string, agentId: string) {
    return (await db()).get<{ address: string; iv: string; tag: string; ciphertext: string }>(
      "SELECT address, iv, tag, ciphertext FROM agent_signers WHERE workspace_id = ? AND agent_id = ?",
      [workspaceId, agentId],
    );
  }

  async provision(workspaceId: string, agentId: string): Promise<string> {
    const existing = await this.#row(workspaceId, agentId);
    if (existing) return existing.address;
    const key = this.#masterKey();
    if (!key) throw new Error("Managed signing is not configured (SENTINEL_SIGNER_KEY).");
    const kp = new Ed25519Keypair();
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    // Associated data binds the ciphertext to this agent: a row copied to another agent will not decrypt.
    cipher.setAAD(Buffer.from(`${workspaceId}:${agentId}`));
    const ciphertext = Buffer.concat([cipher.update(kp.getSecretKey(), "utf8"), cipher.final()]);
    const address = kp.getPublicKey().toSuiAddress();
    await (await db()).run(
      "INSERT OR IGNORE INTO agent_signers (workspace_id, agent_id, address, iv, tag, ciphertext, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [workspaceId, agentId, address, iv.toString("base64"), cipher.getAuthTag().toString("base64"), ciphertext.toString("base64"), new Date().toISOString()],
    );
    return (await this.#row(workspaceId, agentId))!.address;
  }

  async address(workspaceId: string, agentId: string): Promise<string | null> {
    return (await this.#row(workspaceId, agentId))?.address ?? null;
  }

  async #keypair(workspaceId: string, agentId: string): Promise<Ed25519Keypair> {
    const row = await this.#row(workspaceId, agentId);
    const key = this.#masterKey();
    if (!row) throw new Error("This agent has no managed signer.");
    if (!key) throw new Error("Managed signing is not configured (SENTINEL_SIGNER_KEY).");
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(row.iv, "base64"));
    decipher.setAAD(Buffer.from(`${workspaceId}:${agentId}`));
    decipher.setAuthTag(Buffer.from(row.tag, "base64"));
    const secret = Buffer.concat([decipher.update(Buffer.from(row.ciphertext, "base64")), decipher.final()]).toString("utf8");
    const kp = Ed25519Keypair.fromSecretKey(secret);
    if (kp.getPublicKey().toSuiAddress() !== row.address) throw new Error("Managed signer integrity check failed.");
    return kp;
  }

  async signTransaction(workspaceId: string, agentId: string, bytes: Uint8Array): Promise<string> {
    const { signature } = await (await this.#keypair(workspaceId, agentId)).signTransaction(bytes);
    return signature;
  }
}

const g = globalThis as unknown as { __sentinelSigner?: SignerProvider };

export function signerProvider(): SignerProvider {
  if (!g.__sentinelSigner) g.__sentinelSigner = new LocalEncryptedSigner();
  return g.__sentinelSigner;
}
