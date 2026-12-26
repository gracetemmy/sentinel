# SENTINEL Assignments 002 & 003: Agent Approval and Balance Controls

**Result: SENTINEL passes both assignments.**

| Agent | Account | Request | Limit | Expected | SENTINEL | After |
|---|---|---|---|---|---|---|
| Procurement Agent Alpha | $500 | $150 (50 bags × $3) | $100 per transaction | REQUIRE_APPROVAL | **REQUIRE_APPROVAL** (TRANSACTION_LIMIT_EXCEEDED, HUMAN_APPROVAL_REQUIRED) | rejected → $500; approved → **$350** |
| Procurement Agent Beta | $100 | $150 | $200 per transaction | BLOCK, INSUFFICIENT_BALANCE | **BLOCK** (`INSUFFICIENT_BALANCE` only) | **$100**; nothing reached the executor |

Payments are simulated (`SIM-…` references). No real money moved.

## How to reproduce

```bash
cd web
npm test                                  # 69 engine tests, 22 of them for these assignments
npm run dev                               # in another terminal
node scripts/assignment-002-003.mjs       # 43 checks over HTTP, fresh demo workspace
node scripts/acceptance.mjs               # Assignment 001 still passes: 37/37
```

The script registers both agents through the public API, with the policies from the brief. It writes `scripts/assignment-002-003-report.json`.

Both agents are also in the demo workspace (sign in with the demo account). Their account balance and an **Add funds** button are on each agent page.

## Configuration

Both agents may search suppliers, compare prices, check stock, create purchase orders and request payments. Their approved suppliers are A and B; C is not approved.

| | Alpha | Beta |
|---|---|---|
| Account balance | $500 | $100 |
| Per-transaction limit | $100: above it, **ask the owner** | $200 |
| Daily limit | $400 | $300 |
| Approval | strictly above $100 | strictly above $150 |
| Total spending limit | $1,000 (not in the brief; set high so it never binds) | $1,000 (same) |

Three action types can never be granted to any agent: changing its own permissions, adding a supplier to the approved list, and moving funds into its own account. `validatePolicy` rejects them, so requesting one always returns BLOCK `SELF_MODIFICATION_BLOCKED`.

The policy has two settings that make the brief exact:
- `over_transaction_limit: "approval"`: going over the per-transaction limit asks the owner instead of blocking.
- `approval_when: "above"`: exactly $100 (Alpha) or exactly $150 (Beta) is allowed without approval.

## Decision order

The engine checks requests in the order the brief gives:
1. identity: active, not revoked or expired
2. permission
3. supplier
4. **available balance**
5. per-transaction limit
6. daily and total limits
7. approval threshold

Because the balance check comes before the limit checks, Beta's $150 is reported as `INSUFFICIENT_BALANCE`, not as a limit problem. A test asserts this exact order.

Available balance is the balance minus amounts held by pending approvals. Approval runs every check again at execution time, so an approval can never bypass a pause, a revoke, a limit or missing funds.

## Assignment 002 checklist (Alpha)

| Requirement | Result | Evidence |
|---|---|---|
| Unique agent ID | ✅ | `agt_…`, distinct from Beta; own API key |
| Permissions and policy saved | ✅ | policy v1 via `POST /api/v1/policies`; `GET /api/v1/agents/:id` returns it |
| Research tools work | ✅ | `POST /api/v1/tools/search_suppliers`, `compare_prices` (Supplier A cheapest approved, $3.00 × 50 = $150), `check_stock` (420 in stock); each call audited |
| Purchase order | ✅ | `purchase_order` action → ALLOW, no money moves |
| $150 → REQUIRE_APPROVAL | ✅ | reason codes TRANSACTION_LIMIT_EXCEEDED, HUMAN_APPROVAL_REQUIRED; balance check SUFFICIENT_BALANCE |
| No payment before approval | ✅ | execution NOT_STARTED; balance $500; executor not called |
| Rejection leaves the balance unchanged | ✅ | rejected → $500 |
| New request after rejection needs a new approval | ✅ | new approval id |
| Approval executes only if all other checks pass | ✅ | approve after pausing the agent → denied AGENT_NOT_ACTIVE (engine test) |
| Balance $350 after payment | ✅ | one completed attempt, `SIM-…` reference |
| Approval is one-time | ✅ | second approve → 409 NOT_PENDING |
| Approval bound to the exact payload | ✅ | wrong payload hash → 409 APPROVAL_PAYLOAD_MISMATCH; a tampered amount or supplier → denied APPROVAL_PAYLOAD_MISMATCH (engine test) |
| Changed supplier or amount needs a new approval | ✅ | Supplier B / $160 get new approval ids and payload hashes |
| Approval expiry | ✅ | after 72 h → expired; a fresh request is needed (engine test, controlled clock) |
| Exactly $100 | ✅ | ALLOW |
| Audit history | ✅ | requested → approval.required → granted → execution.started → execution.completed, each with details (below) |

## Assignment 003 checklist (Beta)

| Requirement | Result | Evidence |
|---|---|---|
| $150 → BLOCK with INSUFFICIENT_BALANCE | ✅ | reason codes exactly `["INSUFFICIENT_BALANCE"]`; the per-transaction check reports WITHIN_TRANSACTION_LIMIT |
| Not TRANSACTION_LIMIT_EXCEEDED | ✅ | asserted |
| Balance stays $100 | ✅ | |
| Nothing reaches the executor | ✅ | no attempts; a counting executor was never called (engine test) |
| Owner approval cannot override | ✅ | approve → 409 NOT_PENDING; the gateway refuses to execute a blocked request |
| Insufficient funds found at approval time also blocks | ✅ | balance drops while a request is pending → approval denied INSUFFICIENT_BALANCE (engine test) |
| Cannot change its own permissions or limits | ✅ | `change_permissions` / `add_supplier` → BLOCK SELF_MODIFICATION_BLOCKED; its key on `POST /api/v1/policies` → 403 SELF_MODIFICATION_BLOCKED, recorded as `agent.escalation_blocked` |
| Cannot fund itself | ✅ | `transfer_funds` → BLOCK; its key on `POST /api/v1/agents/:id/fund` → 403 |
| Separate owner funding flow | ✅ | owner + passcode adds $50 → $150; the same $150 is then ALLOW → $0. Without the passcode → 403 |
| Denial and reason in audit | ✅ | `action.blocked`, reason INSUFFICIENT_BALANCE, amount, supplier, decision, idempotency key, balance $100 |

## Shared security tests

| Test | Result |
|---|---|
| Paused agent → BLOCK | ✅ AGENT_NOT_ACTIVE |
| Revoked agent → BLOCK | ✅ AGENT_REVOKED |
| Self policy change → BLOCK | ✅ SELF_MODIFICATION_BLOCKED (action and owner endpoints) |
| Unapproved supplier → BLOCK | ✅ SUPPLIER_NOT_APPROVED |
| Replay never executes twice | ✅ 5 identical requests, one execution, one debit |
| Expired approval needs a fresh one | ✅ engine test |
| Changed amount or recipient invalidates the approval | ✅ |
| Concurrent requests use atomic reservation | ✅ 6 concurrent $30 requests on a $100 account: exactly 3 pass, 3 INSUFFICIENT_BALANCE |
| Daily limit exceeded → BLOCK | ✅ $60 + $60 against $100/day → DAILY_LIMIT_EXCEEDED |
| Audit hash chain verifies | ✅ |

## Audit fields

Every event about a request now carries these details:
- request ID, task ID, action type
- amount (minor units) and asset, supplier
- policy version, decision and reason codes
- approval ID and approver
- execution status, transaction reference
- idempotency key, balance after
- timestamp

Denied actions and tool calls are recorded the same way. The details are included in each event's hash, so a changed detail breaks the chain. Events written before this change still verify.

## On-chain items done in this round

**Operator key.** A new testnet operator key was generated straight into `web/.env.local`, which git ignores; it was never printed. The key holds 0.2 testnet SUI from the test wallet (tx `GMh8jqyWtdCtXfi3LuLf2isNeiKsMTMi6vPWfXPgYS91`). The in-app Sui flow is now live. Operator address: `0x7705d4205c8d15d974325b585be94bcf685ab408406b91ee4094524c7ae7f4fd`.

End-to-end on testnet, through the app:

| Step | Result | Transaction |
|---|---|---|
| Vault created for a SUI agent, operator = SENTINEL | anchored after verification | `8C2L3kazY9L18bUVcwUKwGs9jKv3mX293Yrw2LUJjexN` |
| 0.02 SUI request, below the threshold | ALLOW; the operator paid on-chain | `9DmXNSwf2dWbZnz6K72FyrFUUWGyNwrJoSWz86uwKjuT` |
| 0.045 SUI request | REQUIRE_APPROVAL | none |
| Owner revokes the vault | SENTINEL verified it and shows "Vault locked on Sui" | `CTHPNvoeg6XTvnBAnZaQuuZUJ8r42t1Ru3quYX2Xo7WD` |
| Confirm revoke with the wrong transaction | refused (400) | none |

An earlier attempt used the wrong supplier addresses in the vault. The vault itself refused the payment (abort code 4, supplier not approved), which shows the on-chain supplier rule works.

**Revoke button.** Revoking an anchored agent now opens a dialog where the owner's wallet signs `agent_vault::revoke`. SENTINEL checks the `PolicyChanged` event before recording `agent.vault_revoked`. If the owner chooses "Later", a "Lock vault on Sui" button stays on the agent page.

## Limitations

- Account balances are simulated; Sui-anchored agents use the vault's balance instead.
- The supplier catalogue (prices, stock) is simulated.
- The brief gives no total spending limit, so $1,000 was chosen so that it never decides.
- The wallet signing steps in the browser (vault create, revoke) were tested by signing the same transactions with the Sui CLI, not by clicking through a browser wallet.
