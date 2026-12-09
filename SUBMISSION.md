# TrustGate Agent — Encode Club × Concordium "Trusted Agents" submission pack

Participant: Devin Rico Pariama (solo) — project "TrustGate Agent" (Checkpoint 1, 25 Nov 2026)
Deadline: 10 Dec 2026 06:59 WIB (9 Dec 23:59 UTC)

## Result description

TrustGate Agent is an AI agent with its own Concordium account that can only
execute an action after its human owner approves that exact action on-chain.
Each proposal is hashed (SHA-256); the owner approves the hash with a signed
on-chain statement (a RegisterData transaction `TG1:APPROVE:<hash>`). Before
paying, the agent verifies from chain state that (1) the owner account is
backed by a valid Concordium identity credential (identity provider index
and credential validity read via `getAccountInfo`) and (2) a finalized
approval statement for the exact action hash exists in the owner's on-chain
history. It then executes the payment (transfer with memo `TG1:EXEC:<hash>`)
and writes a permanent audit record of the outcome on-chain. An unapproved
action is refused, and the refusal is logged on-chain too.

Demonstrated end-to-end on Concordium testnet: an approved 25 CCD payment
to a service account was executed; a 900 CCD action without approval was
refused. The service account balance increased by exactly the approved
25 CCD. Unit tests: 5/5 passing (`npm test`).

## Public repository

https://github.com/Devinricho22/trustgate-agent

## Demo video

Local file: `~/workspace/concordium-work/trustgate/demo-video.mp4`
(terminal-capture style, silent with captions, under 3 minutes; shows the
live testnet run and the resulting CCDExplorer records)
YouTube (unlisted): not uploaded — no authenticated YouTube upload tooling
was available in the build environment; upload the file above if the form
requires a hosted link.

## CCDExplorer (testnet) links

Accounts:

- Owner (human, identity-backed): https://ccdexplorer.io/testnet/account/3Uaa57i3xBfKQAs4q52RGaZ1LuumsDnh1JYDCYimVzgmv3McKZ
- Agent: https://ccdexplorer.io/testnet/account/3f3wyTLEdPUxSpS89cTKJXASQjEbh6k9yfz8Z3bRAPZW2qPAzs
- Service (payee): https://ccdexplorer.io/testnet/account/46WyWeaNMtr6QQHQNnzXFHX5TsiEQyo7dcCQgczRDXCvdR1LE5

Key transactions:

- Owner account creation (credential deployment): https://ccdexplorer.io/testnet/transaction/0532db3168ddc29b3a1e7ed269cd4ff364e95dac3bca3a9ef17bdb44486a0057
- Agent account creation (credential deployment): https://ccdexplorer.io/testnet/transaction/4663868bd44a916732ed01cbc128aadcd76f59e00a54b6f9fd99cdcafecd8d2c
- Action A approval statement (RegisterData `TG1:APPROVE:<hash>`): https://ccdexplorer.io/testnet/transaction/a9c6279ee0757f97363d5d1551bd475335ec31d806c7fc69ffe97ccf2a5a4ffb
- Action A execution — 25 CCD agent → service, memo `TG1:EXEC:<hash>`: https://ccdexplorer.io/testnet/transaction/5f58959d685ddd98ffc855aa861e1b5422c5e1782ce7e4081a720825bac4c8dd
- Action A audit record (`result=EXECUTED`): https://ccdexplorer.io/testnet/transaction/8144f6aa12bd58342def3715f1eb9d208c30ec4cfd8102e92255dce5ff549137
- Action B audit record (`result=REFUSED`, no approval existed): https://ccdexplorer.io/testnet/transaction/a11c805a0df94e73ce8750fde5324fa6ac23c2e55353e80a7577666930da9c80

## Go-live plan

1. Move the owner key into the user's Concordium Wallet so approvals are
   signed in the wallet and the agent never holds the owner key; keep the
   agent on a capped budget account.
2. Strengthen the identity gate with Concordium Web3 ID attribute proofs
   (ZK proofs over identity attributes) for richer approver policies.
3. Harden the policy engine: amount ceilings, payee allowlists, delayed
   execution for large actions, multi-owner approvals — same on-chain
   evidence trail.
4. Mainnet pilot with a small CCD budget for agent-driven micro-payments
   (API/compute bookings), every spend traceable to a human approval
   statement on CCDExplorer.

## Honest notes

- Demo-grade, not production custody: in this testnet demo the owner and
  agent keys are held by the same local harness so the flow runs
  unattended; the protocol flow does not depend on that (see plan step 1).
- The identity is a Concordium *testnet* identity issued by the testnet
  identity provider with synthetic test attributes — no real person's
  identity or documents were used.
- No custom smart contract was deployed: the design deliberately uses
  protocol-native primitives (identity credentials, RegisterData,
  memo transfers) so the consent trail lives in ordinary account history.
