# SENTINEL on Sui: integration status

This report maps the *Sui Ecosystem Integration Plan* (items 004–014) to what is built and running on Sui testnet.

**Result:** the plan's demonstration runs end to end on testnet. The Move contract refuses unauthorized spending on its own, including when a compromised backend calls it directly with the agent's own key.

Amounts are **scaled down 10×** because the testnet faucet gives about 1 SUI. The rules are exactly the plan's.

| | Plan | Demo |
|---|---|---|
| Vault budget | 5 SUI | 0.5 SUI (0.25 SUI deposited in the test run) |
| Maximum payment (hard) | 1 SUI | 0.1 SUI |
| Daily limit | 2 SUI | 0.2 SUI |
| Approval needed above | 0.5 SUI | 0.05 SUI |
| Recipients | Supplier A, Supplier B | Supplier A, Supplier B (real testnet addresses) |

## Deployed

| | |
|---|---|
| Package (testnet) | [`0xc73bb6f3143fd0bfcad897bfeaf65ab6307d0cc087420012bb501509ad2d3313`](https://suiscan.xyz/testnet/object/0xc73bb6f3143fd0bfcad897bfeaf65ab6307d0cc087420012bb501509ad2d3313), published in [`4sMe6XNU…eLYS`](https://suiscan.xyz/testnet/tx/4sMe6XNUbxbsZoMGUfaY4csmusJgWvtjaXRzkDE3eLYS) |
| Modules | `agent_registry`, `agent_vault` |
| Gas sponsor (SENTINEL) | `0x7705d4205c8d15d974325b585be94bcf685ab408406b91ee4094524c7ae7f4fd` |
| Supplier A / B / C | `0x2e6a…d5ab` / `0xeed3…09e0` / `0xb33e…ddae` (C is not approved) |
| Previous package (first version, retired) | `0xed3691bf…6232` |

## Plan items

| Item | Status | What exists |
|---|---|---|
| 004 Wallet setup | ✅ | Testnet owner wallet connected through Slush / Wallet Standard (dApp Kit); Sui CLI on testnet; the app reads network, package, sponsor and signer status (Settings) |
| 005 Move environment | ✅ | `move/sentinel` package, 40 Move tests, published on testnet |
| 006 Agent identity | ✅ | `AgentProfile`: agent id, owner, managed signer address, administrators, status. SENTINEL creates a separate key for each agent |
| 007 Budget vault | ✅ | One vault per agent, linked to its profile; funded by the owner; balance view; top-up; owner-only withdrawal |
| 008 On-chain spending policies | ✅ | Hard per-payment limit, daily limit (UTC day), total budget, approved recipients, agent status, expiry, insufficient balance, replay |
| 009 Human approval | ✅ | One-time `ActionApproval` from the owner or an administrator: bound to request, recipient, amount and payload hash, with an expiry (30 min in the app, at most 72 h). It is consumed on use, rejected if anything changed, and rejected if the approver's authority was removed |
| 010 Managed signing | ✅ (local provider) | `SignerProvider` interface. Keys are AES-256-GCM encrypted and bound to their agent. There is no arbitrary-signing path. A KMS/HSM provider is **not chosen yet**, as in the plan |
| 011 Real testnet payments | ✅ | Payments signed by the agent's own key, gas sponsored by SENTINEL. SENTINEL verifies the `PaymentExecuted` effects, not just the status. Failed transactions are recorded as failed, with the contract's reason |
| 012 Emergency controls | ✅ | Pause (owner or admin), resume (owner only), permanent revoke (owner only), all enforced on-chain and wired to the dashboard buttons. The owner can withdraw after revocation |
| 013 Audit and verification | ✅ | Events record each transaction digest, recipient, amount, approval transaction and approver, and on-chain status changes. All are hash-chained and verified against Sui effects |
| 014 Security testing and integration | ✅ | 40 Move tests, 72 engine tests, and a 21-check testnet run (below), all driven from the dashboard API |

## Security acceptance tests (plan section 9)

| Scenario | Move test | Testnet run |
|---|---|---|
| Registered agent makes a permitted payment | ✅ | ✅ 0.03 SUI paid by the agent's key |
| Unknown agent requests payment | ✅ abort 1 | ✅ another key → abort 1 |
| Payment exceeds the hard per-payment limit | ✅ abort 5, approval cannot lift it | ✅ SENTINEL blocks 0.2 SUI. The owner's approval for 0.2 SUI → abort 5. A direct call with the agent's key → abort 7 |
| Daily limit exceeded | ✅ abort 12; resets on the next UTC day | — |
| Unapproved recipient | ✅ abort 4 | ✅ direct call to Supplier C → abort 4 |
| Insufficient vault funds | ✅ abort 9 | — |
| Required approval missing | ✅ abort 7 | ✅ 0.06 SUI direct call → abort 7 |
| Approval expired | ✅ abort 17 | — |
| Approved details modified (amount, recipient, request) | ✅ abort 16 | — |
| Executed request replayed | ✅ abort 11 | — |
| Agent paused | ✅ abort 2, including approvals already given | ✅ SENTINEL blocks; direct call → abort 2 |
| Agent revoked | ✅ abort 13; cannot be resumed (102) | ✅ direct call → abort 13; resume → abort 102 |
| Unauthorized admin changes policy | ✅ abort 0 | — |
| Agent attempts vault withdrawal | ✅ abort 0 | ✅ agent key → abort 0 |
| Concurrent payments exceed budget | ✅ budget cannot be overspent (abort 6) | — |
| Direct contract call bypasses the dashboard | every Move test calls the contract directly | ✅ "compromised backend" checks above |

On Sui, transactions on one shared vault are ordered, so two payments cannot both spend the same remaining budget. SENTINEL's own reservation also stops this before anything reaches the chain.

## Testnet run (`scripts/sui-testnet-e2e.mjs`, 21/21)

The owner wallet in this run was the CLI test address `0x2bfd…f928`. Agent `agt_ae1889730106`, profile [`0x5bec…335e`](https://suiscan.xyz/testnet/object/0x5bec1cc012a0b1dfe0889040b9cab4b71f9c0bf08b4c0d730c95038ddb49335e), vault [`0xf316…508d`](https://suiscan.xyz/testnet/object/0xf31626c946d82b9daabb5707a0895b9a0ab2fb84632a607bdb7fb94094b2508d), managed signer `0xc0db…9fff`.

| Plan demo step | Transaction |
|---|---|
| 1–4 Create Alpha, register on Sui, fund vault, configure policy (one owner signature) | [`EzdrYP3F…yYBe`](https://suiscan.xyz/testnet/tx/EzdrYP3F2JyAE4Uohih4wf1bZ8JuJgtgsFgwoWCpyYBe) |
| 5 Automatic payment, 0.03 SUI (agent's key, sponsored gas) | [`5aBZVmUz…ATws`](https://suiscan.xyz/testnet/tx/5aBZVmUzHTWvhLZbaeh4RMRR7zX26yGDSxDDXXP8ATws) |
| 6 Human approval: owner's on-chain approval for 0.08 SUI | [`E5v3szcs…HtjQ`](https://suiscan.xyz/testnet/tx/E5v3szcs1Hqzvzv31SnuYt2mF2igMDZn4KsoyWWhtHjQ) |
| 6 …then the agent's key pays under it | [`29SGkP9e…yBiy`](https://suiscan.xyz/testnet/tx/29SGkP9evv2avQrmuVzFshNgghW5CH97aQK4yrzCFBiy) |
| 7 Hard-limit test, 0.2 SUI | refused (no transaction possible; see above) |
| 8 Pause on Sui | [`FYxJdeXV…HVRX`](https://suiscan.xyz/testnet/tx/FYxJdeXVYqgUzQehBgBhcsdZWKqb3VNLSmZfYEzxHVRX) |
| 8 Resume, then 0.02 SUI | [`2ec36ASm…Sg9u`](https://suiscan.xyz/testnet/tx/2ec36ASmV3p1vC651zdYqA3Dkb9Fx3198zHeHvQaSg9u), [`49arAAkB…FH8TJ`](https://suiscan.xyz/testnet/tx/49arAAkBzxTTEbpEogrQ3LhYVJ1UrDzjPm4eJXxFH8TJ) |
| Revoke (permanent) | [`8YaQmg3H…TYaH`](https://suiscan.xyz/testnet/tx/8YaQmg3HrXJwr6WbY66rjuiyWce56ZdThP8xQtyUTYaH) |
| Owner withdraws the remaining 0.12 SUI | [`BrUfJrGG…Vy3P`](https://suiscan.xyz/testnet/tx/BrUfJrGGqC5NMabBUmsmx5ntafg18mASFW6u1xUSVy3P) |
| 9 Verify history | Every step appears in the dashboard audit trail with its digest (32 events; the hash chain verifies) |

## Live demo with your own wallet

Use your Slush wallet on testnet. About 0.6 SUI is enough: 0.5 SUI goes into the vault, plus small fees for your own transactions. SENTINEL pays the agent's gas.

1. Sign in with the demo account. Open **Agents → Agent Alpha · Sui → Sui** tab, connect Slush, and click **Register on Sui and deposit 0.5 SUI**. Your wallet signs once.
2. **Console**, Agent Alpha · Sui, payment, Supplier A, **0.03** → allowed and paid on-chain. Open the action to see the Suiscan link.
3. **0.08** → held. On **Approvals**, enter the passcode (demo: `246810`), then **Approve on Sui** in Slush → paid.
4. **0.2** → blocked (over the hard limit).
5. **Pause** the agent, then **Pause on Sui** in Slush. A new 0.01 request is blocked. **Resume**, then **Resume on Sui**.
6. **Audit** shows every decision with its testnet digest.
7. Afterwards: **Sui tab → Withdraw** returns what is left in the vault to your wallet.

## Decisions and limitations

- **Signing provider.** Keys are encrypted locally behind the provider interface. A KMS/HSM provider still has to be selected (the plan leaves this open).
- **Gas.** SENTINEL's sponsor key pays agents' gas through Sui sponsored transactions, so gas is never mixed with the budget. It holds about 0.18 testnet SUI, enough for dozens of payments.
- **Administrators.** They are managed on-chain from the Sui tab (owner only). They can approve and pause; they cannot change policy, resume, revoke or withdraw. Multi-approver rules for high-risk actions are not built; the plan says to decide these first.
- **Action types.** Only SUI payments go through vaults. Token, NFT, staking and contract-call adapters are future work, as the plan sequences them.
- **Older agents.** Agents anchored with the first contract version keep working only for revoke. New agents use the new package.
- **Faucet.** Publishing needed about 1.1 SUI of gas, covered by a CLI faucet request. The faucet limits requests per day.
