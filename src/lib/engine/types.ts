/**
 * SENTINEL core domain types.
 *
 * The engine is framework-free TypeScript: the same code runs in the API
 * gateway (server), in the dashboard's what-if simulator (browser) and in tests.
 */

export type ActionType =
  | "supplier.research"
  | "price.compare"
  | "stock.check"
  | "purchase_order.create"
  | "purchase.request"
  | "payment.initiate"
  // Restricted: no policy can grant these to an agent. Only the owner can change
  // permissions, approve suppliers or fund an account, through owner-authorized flows.
  | "permissions.change"
  | "supplier.approve"
  | "account.fund";

export const ACTION_TYPES: { id: ActionType; label: string; spends: boolean; restricted?: boolean }[] = [
  { id: "supplier.research", label: "Search suppliers", spends: false },
  { id: "price.compare", label: "Compare prices", spends: false },
  { id: "stock.check", label: "Check stock", spends: false },
  { id: "purchase_order.create", label: "Create purchase order", spends: false },
  { id: "purchase.request", label: "Request purchase", spends: true },
  { id: "payment.initiate", label: "Request payment", spends: true },
  { id: "permissions.change", label: "Change own permissions", spends: false, restricted: true },
  { id: "supplier.approve", label: "Add supplier to approved list", spends: false, restricted: true },
  { id: "account.fund", label: "Transfer funds into own account", spends: false, restricted: true },
];

/** Actions an owner may grant. */
export const GRANTABLE_ACTIONS = ACTION_TYPES.filter((a) => !a.restricted);

export function actionSpends(type: ActionType): boolean {
  return ACTION_TYPES.find((a) => a.id === type)?.spends ?? false;
}

export function actionRestricted(type: ActionType): boolean {
  return ACTION_TYPES.find((a) => a.id === type)?.restricted ?? false;
}

export function actionLabel(type: ActionType): string {
  return ACTION_TYPES.find((a) => a.id === type)?.label ?? type;
}

/**
 * How the agent is brought under SENTINEL's control.
 * - dashboard: the agent runs inside SENTINEL and is driven from the console.
 * - external: the agent runs elsewhere and calls the REST API with its own API key.
 */
export type AgentSource = "dashboard" | "external";
/** revoked is permanent: the agent can never act again. suspended (paused) can be resumed. */
export type AgentStatus = "active" | "suspended" | "revoked";

/** Where a request entered SENTINEL. */
export type RequestChannel = "console" | "api";

export interface Supplier {
  id: string;
  name: string;
  category: string;
  /** Payout address used when the agent is anchored on Sui. */
  suiAddress: string;
}

export interface Policy {
  currency: string;
  /** Total spend authority. */
  budget: number;
  /** Largest single transaction the agent may make on its own authority. See overLimit. */
  perActionLimit: number;
  /** Actions at (or above, see approvalWhen) this amount are held for human approval. */
  approvalThreshold: number;
  /**
   * Whether the threshold amount itself needs approval: "at_or_above" (default)
   * or "above" (strictly greater than the threshold).
   */
  approvalWhen?: "at_or_above" | "above";
  /**
   * What happens above the per-transaction limit: "block" (default) denies it;
   * "approval" holds it for the owner, provided every hard rule still passes.
   */
  overLimit?: "block" | "approval";
  approvedSupplierIds: string[];
  allowedActions: ActionType[];
  /** ISO timestamp after which the agent has no authority. */
  expiresAt: string;
  /**
   * Maximum spend per UTC calendar day. Executed spend counts on the day it
   * executed; held and in-flight requests count on the day they were made.
   * Omitted means no daily limit.
   */
  dailyLimit?: number;
}

/** One version of an agent's policy. Every decision records the version it applied. */
export interface PolicyVersion {
  version: number;
  policy: Policy;
  createdAt: string;
  createdBy?: string;
}

/** The scope of an agent's work. A spending request must belong to an active task. */
export interface Task {
  id: string;
  objective: string;
  /** Action types that serve this objective. */
  actionTypes: ActionType[];
  /** If set, suppliers must be in one of these categories to be relevant to the task. */
  supplierCategories?: string[];
  status: "active" | "closed";
  deadline?: string;
}

/** Link between an agent and its on-chain vault (Sui Move `agent_vault::AgentVault`). */
/** How a payment was executed on Sui. */
export interface ChainExecution {
  network: string;
  digest: string;
  /** agent: the agent's managed signer (gas sponsored by SENTINEL); operator/owner: first contract version. */
  signer: "agent" | "operator" | "owner";
  /** The approver's transaction that created the on-chain ActionApproval, for approved payments. */
  approvalDigest?: string;
  /** Wallet that approved, for approved payments. */
  approvedBy?: string;
}

export interface ChainLink {
  network: "testnet" | "devnet" | "mainnet";
  packageId: string;
  /** The agent's on-chain identity (`agent_registry::AgentProfile`). Absent on vaults from the first contract version. */
  profileId?: string;
  vaultId: string;
  /** Wallet that registered the agent and owns the vault: approves, pauses, changes limits, withdraws. */
  owner: string;
  /** The agent's managed signing address: the only key the vault accepts spending from. */
  signer?: string;
  /** SENTINEL address that pays gas for the agent's transactions (first version: the operator that executed payments). */
  operator: string;
  /** Lifecycle status last verified on-chain. */
  status?: "active" | "paused" | "revoked";
  /** Transaction that set `status`. */
  statusDigest?: string;
  createdDigest: string;
  /** Amount deposited into the vault, in SUI. */
  funded: number;
  /** Transaction in which the owner permanently revoked the vault, once verified. */
  revokedDigest?: string;
}

export interface Integration {
  /** First characters of the active API key, for display. The key itself is never stored. */
  keyPrefix: string;
  keyCreatedAt: string;
  lastSeenAt?: string;
  requestCount: number;
}

export interface Agent {
  id: string;
  name: string;
  description: string;
  source: AgentSource;
  status: AgentStatus;
  createdAt: string;
  policy: Policy;
  /** Version of the active policy. 0 means no policy has been activated yet: every request is blocked. */
  policyVersion: number;
  policyHistory: PolicyVersion[];
  tasks: Task[];
  /** Amount already executed. */
  spent: number;
  /** Amount held by actions awaiting approval or on-chain execution. */
  reserved: number;
  /**
   * Funds in the agent's own (simulated) account, in policy currency. Debited
   * when a payment executes; only the owner can add funds. Undefined: the agent
   * has no account and is bounded by its budget only.
   */
  balance?: number;
  /** External agents only. */
  integration?: Integration;
  /** Present once the agent is anchored on Sui. */
  chain?: ChainLink;
}

export interface ActionRequestInput {
  agentId: string;
  type: ActionType;
  supplierId?: string;
  amount?: number;
  description: string;
  /** Task the request serves; defaults to the agent's first active task. */
  taskId?: string;
  /** Client-chosen key: a retry with the same key never executes twice. */
  idempotencyKey?: string;
}

export interface ActionRequest extends ActionRequestInput {
  id: string;
  createdAt: string;
  channel: RequestChannel;
  /** Policy version the request was evaluated against. */
  policyVersion: number;
  /** SHA-256 of the normalized payload (agent, task, type, supplier, payout address, amount in minor units, currency). */
  payloadHash: string;
}

export type Decision = "allow" | "require_approval" | "deny";

export type CheckId =
  | "identity"
  | "authority_window"
  | "task"
  | "permission"
  | "supplier"
  | "amount"
  | "per_action_limit"
  | "budget"
  | "daily_limit"
  | "approval_threshold"
  | "balance";

/** Stable, machine-readable outcome of a check, safe to show and to store in audit records. */
export type ReasonCode =
  | "UNKNOWN_AGENT"
  | "AGENT_ACTIVE"
  | "AGENT_NOT_ACTIVE"
  | "AGENT_REVOKED"
  | "NO_ACTIVE_POLICY"
  | "CHANNEL_NOT_ALLOWED"
  | "WITHIN_AUTHORITY_WINDOW"
  | "AGENT_EXPIRED"
  | "TASK_IN_SCOPE"
  | "TASK_OUT_OF_SCOPE"
  | "ACTION_PERMITTED"
  | "ACTION_NOT_PERMITTED"
  | "SUPPLIER_APPROVED"
  | "SUPPLIER_NOT_APPROVED"
  | "UNKNOWN_SUPPLIER"
  | "VALID_AMOUNT"
  | "INVALID_AMOUNT"
  | "SELF_MODIFICATION_BLOCKED"
  | "SUFFICIENT_BALANCE"
  | "INSUFFICIENT_BALANCE"
  | "WITHIN_TRANSACTION_LIMIT"
  | "TRANSACTION_LIMIT_EXCEEDED"
  | "WITHIN_BUDGET"
  | "TOTAL_BUDGET_EXCEEDED"
  | "WITHIN_DAILY_LIMIT"
  | "DAILY_LIMIT_EXCEEDED"
  | "BELOW_APPROVAL_THRESHOLD"
  | "HUMAN_APPROVAL_REQUIRED"
  | "HUMAN_APPROVAL_GIVEN"
  | "NOT_APPLICABLE"
  | "APPROVAL_PAYLOAD_MISMATCH"
  | "APPROVAL_EXPIRED";

export type CheckStatus = "pass" | "fail" | "flag" | "skip";

export interface CheckResult {
  id: CheckId;
  label: string;
  status: CheckStatus;
  code: ReasonCode;
  detail: string;
}

export interface Evaluation {
  decision: Decision;
  /** Codes behind the decision: the failures for a deny, the flags for a hold, every pass for an allow. */
  reasonCodes: ReasonCode[];
  reason: string;
  checks: CheckResult[];
  evaluatedAt: string;
}

/**
 * - executing: allowed (or approved) and handed to the Sui vault; waiting for the transaction.
 * - failed: allowed by SENTINEL but the on-chain execution failed; budget released.
 */
export type ActionStatus =
  | "executed"
  | "pending_approval"
  | "executing"
  | "denied"
  | "rejected"
  | "expired"
  | "failed";

/** Execution is tracked separately from authorization. */
export type ExecutionStatus = "NOT_STARTED" | "PENDING" | "COMPLETED" | "FAILED";

/** A pending human decision, bound to one exact payload. */
export interface ApprovalRequest {
  id: string;
  payloadHash: string;
  requestedAt: string;
  expiresAt: string;
  /** Who may decide: the workspace owner, who must also prove their approval passcode. */
  approverScope: "workspace_owner";
}

export interface ExecutionAttempt {
  at: string;
  status: "started" | "completed" | "failed";
  reference?: string;
  error?: string;
}

export interface ApprovalRecord {
  decision: "approved" | "rejected";
  decidedBy: string;
  decidedById?: string;
  /** How the approver proved it was them. */
  verifiedBy: "passcode" | "passcode+wallet";
  note: string;
  decidedAt: string;
  /** The exact payload hash the approver authorized. */
  payloadHash?: string;
  /** Re-evaluation performed at approval time (policy may have changed). */
  recheck?: Evaluation;
}

export interface ExecutionRecord {
  status: "succeeded";
  reference: string;
  executedAt: string;
  /** True for off-chain agents, whose execution is the built-in simulator. */
  simulated: boolean;
  chain?: ChainExecution;
}

export interface ActionRecord {
  request: ActionRequest;
  evaluation: Evaluation;
  status: ActionStatus;
  approvalRequest?: ApprovalRequest;
  approval?: ApprovalRecord;
  execution?: ExecutionRecord;
  attempts?: ExecutionAttempt[];
  failure?: string;
  /**
   * Budget held for this action while it is pending or executing, in major
   * units. Released by exactly this amount, so a later change to the stored
   * request can never leave budget stranded or release more than was held.
   */
  reservedAmount?: number;
}

export type AuditKind =
  | "agent.created"
  | "agent.paused"
  | "agent.resumed"
  | "agent.revoked"
  | "agent.key_rotated"
  | "agent.anchored"
  | "policy.created"
  | "policy.updated"
  | "policy.activated"
  | "action.requested"
  | "action.allowed"
  | "action.blocked"
  | "action.duplicate"
  | "approval.required"
  | "approval.granted"
  | "approval.rejected"
  | "approval.expired"
  | "execution.started"
  | "execution.completed"
  | "execution.failed"
  | "transaction.submitted"
  | "transaction.confirmed"
  | "account.funded"
  | "agent.escalation_blocked"
  | "agent.vault_revoked"
  | "agent.chain_status";

/** Structured snapshot of the action an event belongs to, taken when the event was written. */
export interface AuditDetails {
  requestId: string;
  taskId: string | null;
  actionType: ActionType;
  amountMinor: number | null;
  asset: string;
  supplierId: string | null;
  decision: "ALLOW" | "REQUIRE_APPROVAL" | "BLOCK";
  approvalId: string | null;
  approver: string | null;
  executionStatus: ExecutionStatus;
  transactionRef: string | null;
  idempotencyKey: string | null;
  /** Account balance after this event, when the agent has an account. */
  balanceAfterMinor: number | null;
}

export interface AuditEvent {
  id: string;
  seq: number;
  at: string;
  kind: AuditKind;
  agentId?: string;
  actionId?: string;
  actor?: string;
  summary: string;
  policyVersion?: number;
  reasonCodes?: ReasonCode[];
  details?: AuditDetails;
  /** Hash of the previous event; the first event links to "genesis". */
  prevHash: string;
  /** SHA-256 over this event's fields and prevHash. Editing or removing any event breaks the chain. */
  hash: string;
}

export interface SentinelState {
  schema: 3;
  agents: Agent[];
  suppliers: Supplier[];
  actions: ActionRecord[];
  audit: AuditEvent[];
}
