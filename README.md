# TrustGate Agent

**An AI agent that can only spend after its human owner approves the exact action on-chain — with the approval anchored in Concordium's protocol-level identity layer.**

Built for the Encode Club × Concordium **Trusted Agents** hackathon. Solo project by Devin Rico Pariama.

## The problem

Autonomous agents are starting to hold wallets and pay for services on their
owners' behalf. That creates a simple, dangerous gap: once an agent has a key,
nothing on-chain distinguishes *"the human approved this payment"* from *"the
agent (or whoever compromised it) decided this alone"*. Off-chain allowlists
and app-level toggles don't survive a compromised agent process, and they
leave no public evidence of consent.

## How TrustGate works

TrustGate gives the agent its own Concordium account and operating budget,
but the agent's policy engine refuses to execute any action unless two facts
are verified **from chain state**:

1. **Human-backing check.** The agent reads the owner account's credential
   from the chain (`getAccountInfo`). Every Concordium account is deployed
   from an identity object issued by an identity provider, so the agent can
   confirm the approver is an identity-backed account (credential
   `ipIdentity` present) whose credential policy has not expired.
2. **Approval check.** An action proposal is hashed (SHA-256 over its
   canonical JSON). The owner approves *that exact hash* by signing an
   on-chain statement — a `RegisterData` transaction carrying
   `TG1:APPROVE:<actionHash>`. The agent independently scans the owner's
   finalized on-chain history for that statement. No statement, no execution:
   editing the amount, payee or purpose changes the hash and invalidates
   any earlier approval, so approvals cannot be replayed or retargeted.

After deciding, the agent writes a permanent audit record on-chain
(another `RegisterData` transaction on the agent account):
`TGATE1|action=<hash>|approvalTx=<hash>|result=EXECUTED`, or
`TGATE1|action=<hash>|result=REFUSED|reason=no_valid_approval`.
Anyone can replay the whole consent trail in a block explorer.

## Demo (Concordium testnet, all transactions finalized)

| Step | Evidence |
|---|---|
| Owner account created from a testnet identity (credential deployment) | [tx 0532db31…](https://ccdexplorer.io/testnet/transaction/0532db3168ddc29b3a1e7ed269cd4ff364e95dac3bca3a9ef17bdb44486a0057) |
| Agent account created (credential deployment) | [tx 4663868b…](https://ccdexplorer.io/testnet/transaction/4663868bd44a916732ed01cbc128aadcd76f59e00a54b6f9fd99cdcafecd8d2c) |
| Action A — owner approval statement for the action hash | [tx a9c6279e…](https://ccdexplorer.io/testnet/transaction/a9c6279ee0757f97363d5d1551bd475335ec31d806c7fc69ffe97ccf2a5a4ffb) |
| Action A — agent executes: 25 CCD to the service, memo `TG1:EXEC:<hash>` | [tx 5f58959d…](https://ccdexplorer.io/testnet/transaction/5f58959d685ddd98ffc855aa861e1b5422c5e1782ce7e4081a720825bac4c8dd) |
| Action A — audit record `result=EXECUTED` | [tx 8144f6aa…](https://ccdexplorer.io/testnet/transaction/8144f6aa12bd58342def3715f1eb9d208c30ec4cfd8102e92255dce5ff549137) |
| Action B — audit record `result=REFUSED` (no approval existed) | [tx a11c805a…](https://ccdexplorer.io/testnet/transaction/a11c805a0df94e73ce8750fde5324fa6ac23c2e55353e80a7577666930da9c80) |

Accounts (testnet):

- Owner (human): `3Uaa57i3xBfKQAs4q52RGaZ1LuumsDnh1JYDCYimVzgmv3McKZ`
- Agent: `3f3wyTLEdPUxSpS89cTKJXASQjEbh6k9yfz8Z3bRAPZW2qPAzs`
- Service (payee): `46WyWeaNMtr6QQHQNnzXFHX5TsiEQyo7dcCQgczRDXCvdR1LE5`

The demo run proposes two actions: **A** (pay 25 CCD for a GPU booking) is
approved by the owner and executed; **B** (pay 900 CCD for a dataset) never
receives an approval and is refused. The service account's balance increases
by exactly 25 CCD — from the approved action only.

## Architecture

```
                ┌────────────────────┐
  proposal ───► │  TrustGate Agent   │  policy: decide()
                │  (agent account)   │  EXECUTE only if
                └───────┬────────────┘  humanVerified ∧ approvalFound
          reads chain   │   pays + writes audit record
        ┌───────────────┼──────────────────┐
        ▼               ▼                  ▼
  getAccountInfo   wallet-proxy      account transactions
  (credential /    history scan      (transfer w/ memo,
   ipIdentity)     (RegisterData      RegisterData audit)
                    approvals)
                        ▲
                        │ RegisterData "TG1:APPROVE:<hash>"
                ┌───────┴────────────┐
                │  Owner (human)     │  Concordium ID-backed account
                └────────────────────┘
```

- `src/trustgate.mjs` — the agent: human-backing verification, approval
  scan, policy decision, payment execution, audit logging, plus the
  runnable two-action demo.
- `src/bootstrap.mjs` — testnet bootstrap used for this submission: creates
  a test identity with the Concordium testnet identity provider (test
  identities are issued with synthetic attributes, no real documents),
  deploys the three accounts as credential deployments of that identity,
  and funds them from the official testnet faucet.
- `test/trustgate.test.mjs` — offline unit tests (hash binding, memo
  format, policy matrix). `npm test` → 5/5 passing.

## Run it

Prerequisites: Node.js 20+.

```bash
npm install
npm test                      # offline unit tests
```

Live testnet demo (needs funded testnet accounts; create your own with
`node src/bootstrap.mjs`, which stores keys in `secrets/keys.json`):

```bash
TRUSTGATE_KEYS=./secrets/keys.json node src/trustgate.mjs
```

`keys.example.json` shows the expected key file format. Keys are never
committed (`secrets/` and `keys.json` are gitignored).

## Honest scope

This is a hackathon-grade, working testnet demonstration — not a production
custody system. In this demo the owner and agent signing keys are held by
the same local harness so the flow can run unattended; the *protocol* does
not depend on that (see go-live plan). The identity used is a testnet
identity with synthetic attributes, which is exactly what the Concordium
testnet identity provider is for; no real person's identity was used.

## Go-live plan

1. **Keys in the owner's wallet.** The owner key moves to the user's
   Concordium Wallet (browser/mobile); approvals are signed there, and the
   agent never sees the owner key. The agent key gets a capped budget
   account, refilled manually.
2. **Richer identity policy.** Use Concordium's attribute proofs
   (Web3 ID / ZK proofs of identity attributes) so the gate can require
   e.g. "approver is over 18, resident in X, credential from provider Y"
   without revealing the underlying attributes.
3. **Policy engine hardening.** Per-action-type rules (amount ceilings,
   payee allowlists, time-delayed execution for large actions, multi-owner
   approvals), with the same on-chain evidence trail.
4. **Mainnet pilot.** Deploy with a small CCD budget for agent-driven
   micro-payments (API/compute bookings), where every spend is traceable
   to a human approval statement on CCDExplorer.
