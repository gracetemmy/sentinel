# SENTINEL: web app

SENTINEL is a security and authorization layer for AI agents. Each agent gets an identity and a policy. The **Action Firewall** checks every action the agent requests *before* it runs. The action is then **allowed**, **held for human approval**, or **denied**, and the outcome goes into an audit trail. Payments can come from a **Sui vault** that enforces the same limits on-chain.

## Run

```bash
npm install
cp .env.example .env.local   # all settings are optional for a first run
npm run dev                  # http://localhost:3000
npm test                     # policy engine tests (vitest)
npm run build && npm start   # production
```

Requires Node 20+. Storage is SQLite through libSQL: locally a file at `.data/sentinel.db`, when deployed a hosted [Turso](https://turso.tech) database (set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`).

### Deploy on Vercel

1. Import the repository in Vercel (Add New → Project). Framework preset: Next.js.
2. Storage → add a Turso database and connect it to the project; this sets `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`. Serverless functions keep no files, so the app refuses to start on Vercel without it.
3. Settings → Environment Variables: `SUI_NETWORK`, `SUI_PACKAGE_ID`, `SUI_OPERATOR_SECRET`, `SENTINEL_SIGNER_KEY` (see *Enable Sui* below). Google sign-in also needs `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `APP_URL` and the deployed redirect URI; the demo sign-in works without them.
4. Deploy. The tables are created on first request.

### Sign-in

- **Demo workspace:** "Explore the demo workspace" on `/login` creates a private workspace. It has three agents, two weeks of history and two purchases waiting for approval. The approval passcode is **246810**. Demo accounts are deleted after 24 hours.
- **Google:** to enable Google sign-in:
  1. In Google Cloud Console → *APIs & Services → Credentials*, create an **OAuth client ID** of type *Web application*.
  2. Add the authorized redirect URI `http://localhost:3000/api/auth/google/callback`, plus your deployed URL's equivalent.
  3. Put `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env.local`, then restart.

  Sign-in uses the authorization-code flow with PKCE, and only verified emails are accepted. New Google users choose their own approval passcode.

## Dashboard agents vs. external agents

| | Runs inside SENTINEL | Built by an external developer |
| --- | --- | --- |
| How it acts | From the **Console** in the dashboard | Its own code calls the **REST API** / **SDK** |
| Identity | Session of the signed-in owner | An **API key** (`sk_sentinel_…`). Only its hash is stored; it is shown once and can be rotated |
| Cross-use | A request on the API in its name is denied (it has no key) | A Console request in its name is denied at the identity check |

Both kinds go through the same firewall, approvals and audit.

### Public API (v1)

Agent endpoints authenticate with the agent's key (`Authorization: Bearer sk_sentinel_…`). The agent is always the key's agent: an `agent_id` in the body that names another agent is refused (403).

```
POST /api/v1/actions/authorize   { agent_id?, task_id?, action_type, supplier_id?, amount_minor?, currency?, idempotency_key }
                                 → { action_id, decision: ALLOW | REQUIRE_APPROVAL | BLOCK, reason_codes, policy_version,
                                     execution_status, approval_id, payload_hash, ... }
POST /api/v1/tools/search_suppliers | compare_prices | check_stock
                                 { query?, supplier_id?, quantity?, idempotency_key? } → offers from the (simulated) supplier
                                 systems; each call is authorized and audited like any other action
GET  /api/v1/agent               the calling agent: status, policy (minor units), account balance, budget and daily usage
GET  /api/v1/suppliers           suppliers, flagged approved or not for this agent
GET  /api/v1/actions/{id}        poll a held request until a human decides
POST /api/v1/actions             older form with a decimal `amount` (SDK v0)
```

Owner endpoints authenticate with the signed-in owner's session cookie. Approvals also need the owner's approval passcode.

```
POST /api/v1/agents                         register an agent (returns its key once); opening_balance_minor? gives it an account
GET  /api/v1/agents/{id}                    status, active policy version, account balance, budget usage
POST /api/v1/agents/{id}/fund               { amount_minor, passcode }: the only way money enters an agent's account
POST /api/v1/agents/{id}/pause | resume     pause blocks every action; resume restores it
POST /api/v1/agents/{id}/revoke             permanent
GET  /api/v1/agents/{id}/actions            every request with decision, execution status, reason codes
POST /api/v1/policies                       create and activate a new policy version (integer minor units)
POST /api/v1/approvals/{id}/approve         { passcode, payload_hash?, note? }
POST /api/v1/approvals/{id}/reject          { passcode, note? }
```

An agent key sent to an owner endpoint is refused with 403 `SELF_MODIFICATION_BLOCKED`, and the attempt is recorded in the audit trail.

Action types an agent can be granted: `supplier.research`, `price.compare`, `stock.check`, `purchase_order.create`, `purchase.request`, `payment.initiate` (and the other dashboard types). Three can never be granted, so requesting them always returns BLOCK: changing its own permissions, adding a supplier to the approved list, and moving funds into its own account.

To run the example agent with the SDK, first create an external agent in the dashboard and copy its key:

```bash
SENTINEL_URL=http://localhost:3000 SENTINEL_API_KEY=sk_sentinel_... node examples/procurement-agent.ts
```

It sends four requests: a small invoice (allowed), an unapproved supplier (denied), an amount over the limit (denied) and one at the threshold (held). It then waits while you approve or reject the held request in the dashboard.

## Approvals

Approving or rejecting needs the account's **approval passcode**:

- It is separate from sign-in, so an unlocked screen is not enough.
- It is stored as a salted scrypt hash.
- Five wrong attempts lock approvals for ten minutes.

Approval also **re-checks the agent's current policy and balance**, so it cannot be used to bypass a suspension, an expiry, a limit or missing funds. Hard restrictions (identity, permissions, supplier, balance, daily and total limits) block outright; only the approval threshold, and the per-transaction limit when the policy says "ask the owner", lead to an approval request.

## Policy and account

Each agent has a versioned policy and, optionally, its own account balance. Checks run in this order:

1. identity: authenticated, active, not revoked or expired
2. permission for the action type
3. approved supplier
4. available balance (balance minus amounts held by pending approvals) → `INSUFFICIENT_BALANCE`
5. per-transaction limit: block, or ask the owner (`over_transaction_limit: "approval"`)
6. daily limit (UTC day) and total spending limit
7. approval threshold: at or above it (default), or strictly above it (`approval_when: "above"`)

Amounts are integers in minor units. Pending approvals reserve their amount, so concurrent requests cannot overspend. A payment debits the balance; the owner tops it up from the agent page (*Add funds*) or `POST /api/v1/agents/{id}/fund`. Purchases from non-Sui agents are simulated. For an agent anchored on Sui, the owner's wallet must also sign the payment, and the server verifies that transaction on-chain.

## How Sui is used

The Move package is in [`../move/sentinel`](../move/sentinel), published on testnet. It has two modules:

- **`agent_registry`**: each agent's on-chain identity, an `AgentProfile` shared object. It records:
  - the off-chain agent id;
  - the owner wallet;
  - the agent's managed signing address;
  - administrators the owner names;
  - the status: active, paused or revoked.
- **`agent_vault`**: each agent's budget vault, an `AgentVault` holding SUI. It belongs to exactly one profile, and only that agent's signer can spend from it. Approvals are `ActionApproval` objects.

How a payment flows:

1. **Register and fund.** In *Agents → (agent) → Sui*:
   - SENTINEL creates the agent's own signing key (see *Managed signing* below).
   - The owner's wallet (Slush or any Wallet Standard wallet) then signs one transaction. It registers the profile and creates the vault with the policy's limits and the deposit.
   - SENTINEL checks the `VaultCreated` event against the policy and the managed signer before linking the agent.
   - From then on, the limits and suppliers are locked in the dashboard.
2. **Within the agent's authority** (at or below the approval threshold):
   - The agent's key calls `execute`. SENTINEL's gas sponsor pays the gas, so agent keys hold no SUI and gas never mixes with the budget.
   - On every payment, the contract checks:
     - the signer;
     - the agent's status;
     - expiry;
     - the recipient;
     - the hard per-payment limit;
     - the total budget;
     - the daily limit (UTC day);
     - the vault balance;
     - replay.
3. **Above the threshold:**
   - After the passcode approval, the owner's (or an administrator's) wallet signs `approve`. This creates a one-time `ActionApproval` for exactly this request, recipient and amount. It is bound to the action's SHA-256 payload hash and expires after 30 minutes; the contract allows at most 72 hours.
   - SENTINEL verifies the `ApprovalGranted` event. The agent's key then calls `execute_approved`, which consumes the approval and checks every rule again.
   - Approval can never lift the hard per-payment limit.
4. **Pause, resume, revoke.**
   - Pausing an anchored agent in the dashboard asks the owner's wallet to pause its profile on Sui. Administrators may pause.
   - Resuming does the same; only the owner can resume. Approvals that expired meanwhile stay expired.
   - Revoking is permanent and owner-only.
   - Paused or revoked agents cannot spend, even through direct contract calls.
   - SENTINEL verifies each `AgentStatusChanged` event before showing it.
5. **Owner controls** (owner's wallet only):
   - change limits and recipients;
   - add or remove administrators;
   - top up;
   - withdraw what is left, which also works after revocation.

Even a compromised SENTINEL backend holding the agent's key cannot:
- pay an unapproved recipient;
- exceed a limit;
- pay above the threshold without an approval;
- spend while the agent is paused or revoked.

**Managed signing.**
- Agent keys sit behind a provider-independent `SignerProvider` interface (`src/server/signer.ts`).
- This build ships a local provider: keys are encrypted with AES-256-GCM under `SENTINEL_SIGNER_KEY`, and each key is bound to its agent.
- A KMS/HSM provider can implement the same interface.
- The signer has no "sign anything" path. It only signs the vault calls that SENTINEL builds for requests it has authorized.

Execution on Sui covers `payment.initiate` and `purchase.request` for SUI-denominated agents. Purchases from non-Sui agents are simulated and labelled as such.

| Rule | Off-chain (SENTINEL engine) | On-chain (Sui) |
|---|---|---|
| Who may act | API key → agent; revoked/paused blocked | only the agent's managed signer can spend; profile status checked on every payment |
| Supplier allowlist | yes | yes (recipient set) |
| Per-transaction limit, total budget | yes, integer minor units | yes, in MIST; approval cannot lift the per-payment limit |
| Daily limit (UTC day) | yes, counts pending approvals | yes, `timestamp_ms / 86_400_000` |
| Account balance | yes, for simulated accounts | the vault's own SUI balance |
| Approval | REQUIRE_APPROVAL, bound to a payload hash, passcode | one-time `ActionApproval` from the owner or an administrator, bound to request, recipient, amount and payload hash, with expiry |
| Pause, revoke | yes; revocation permanent | yes; revocation permanent, owner can still withdraw |
| Replay / idempotency | idempotency key, one execution | request id table, one payment |
| Task scope, reason codes, audit hash chain | yes | events only |

The off-chain engine decides. For anchored agents, the contract enforces the money rules again on Sui.

### Enable Sui (testnet)

```bash
# 1. Build, test and publish the contract (needs the Sui CLI and a funded CLI address;
#    publishing currently needs a gas budget of about 1.1 SUI)
cd ../move/sentinel
sui move build && sui move test
sui client publish --gas-budget 1100000000      # note the published package id

# 2. Create SENTINEL's gas sponsor key (prints it once) and fund it with a little testnet SUI
cd ../../web
node scripts/sui-operator.mjs

# 3. Add to .env.local, then restart
SUI_NETWORK=testnet
SUI_PACKAGE_ID=0x...
SUI_OPERATOR_SECRET=suiprivkey...
SENTINEL_SIGNER_KEY=...      # node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

To try it:

1. Open **Agent Alpha · Sui** → *Sui* tab. Connect a wallet holding testnet SUI ([faucet.sui.io](https://faucet.sui.io)) and register the agent.
2. In the Console:
   - 0.05 SUI or less is paid on-chain by the agent's key.
   - Up to 0.1 SUI is held: approve it with your passcode, then approve on Sui with your wallet.
   - Above 0.1 SUI is blocked.
3. Pause the agent; the dashboard asks your wallet to pause it on Sui too.

Every transaction links to Suiscan. `scripts/sui-testnet-e2e.mjs` runs the whole flow, including the bypass attempts, against testnet with the Sui CLI's address as the owner.

## Layout

```
src/lib/engine/        Framework-free policy engine and state transitions (unit tested)
src/server/            SQLite/libSQL storage, sessions, Google OAuth, API keys, managed signer, Sui verification/execution
src/app/api/app        Dashboard API (session cookie)
src/app/api/v1         Public agent API (API key)
src/app/api/auth       Demo, Google and logout
src/components/app     Dashboard UI; wallet/ holds the Sui wallet pieces (client-only)
sdk/sentinel.ts        Dependency-free TypeScript SDK
examples/              Runnable external agents (SDK, and an LLM-driven agent)
scripts/               Sui operator key setup and end-to-end HTTP test scripts
docs/                  Test reports
```

## Tests

```bash
npm test                                   # engine tests (controlled clock)
cd ../move/sentinel && sui move test       # Move tests
```

With `npm run dev` running, the scripts in `scripts/` run end-to-end checks over HTTP, each against a fresh demo workspace.

**Reset.** Every demo sign-in creates its own seeded workspace. In the dashboard, Settings → Restore demo data (or Reset workspace) restores the seed. To wipe all local data, stop the server and delete `.data/` (locally) or the Turso database's tables (deployed).

## Build status

**Working:**
- Policy engine and Action Firewall: integer money, account balances, per-transaction/daily/total limits, task scope, policy versions, reason codes
- Agents cannot change their own permissions, suppliers or funds; owner-only funding with the passcode
- Research tools (supplier search, price comparison, stock) authorized and audited per call
- Approvals bound to a SHA-256 payload hash, with expiry, passcode, recorded approver and policy re-check
- Execution gateway that re-verifies authorization and never trusts the agent's claim
- Idempotency keys; budget checks that stay correct under concurrent requests (serialized SQLite transactions)
- Hash-chained audit trail, with request, task, amount, supplier, approval, execution and balance details per event
- Google and demo sign-in
- Per-agent charts and policy simulator
- External agents with API keys, the REST API and the SDK
- On Sui testnet: agent identities, budget vaults, managed agent signing with sponsored gas, one-time on-chain approvals, administrators, pause/resume/revoke and owner withdrawal, each verified on-chain

The Sui flow in the app is active when `SUI_PACKAGE_ID`, `SUI_OPERATOR_SECRET` and `SENTINEL_SIGNER_KEY` are set (see "Enable Sui").

**Planned:**
- A KMS/HSM-backed signing provider (the interface is in place; the provider is not chosen yet)
- More on-chain action types (token transfers, NFTs, staking, approved contract calls) through dedicated adapters
- PostgreSQL instead of the embedded SQLite store
- Walrus for durable audit evidence
- Live purchasing integrations
- Mainnet, after an external audit of the Move package
