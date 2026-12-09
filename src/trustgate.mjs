/**
 * TrustGate Agent — identity-gated agent actions on Concordium (testnet demo).
 *
 * Idea: an AI agent holds its own Concordium account and an operating budget,
 * but it may only execute an action after the human owner has approved that
 * exact action on-chain. The approval is a wallet-signed on-chain statement
 * (a RegisterData transaction) bound to the hash of the proposed action.
 * Before executing,
 * the agent verifies two things directly from chain state:
 *
 *   1. HUMAN-BACKING — the approver account carries a Concordium credential
 *      issued by an identity provider (its `ipIdentity`), and the credential
 *      policy is still valid. Every Concordium account is created from a
 *      verified identity object, so this check is anchored in the protocol's
 *      identity layer rather than in an off-chain allowlist.
 *   2. APPROVAL — a finalized RegisterData transaction from the owner whose
 *      payload is `TG1:APPROVE:<actionHash>` exists in the owner's on-chain
 *      history: a signed, public approval statement for exactly this action.
 *
 * Only then does the agent pay, and it writes an audit record of the outcome
 * (executed or refused) on-chain with a RegisterData transaction.
 *
 * This file is both the agent implementation and a runnable end-to-end demo
 * (`node src/trustgate.mjs`). Keys are read from a JSON file (see
 * keys.example.json); on testnet all accounts below belong to one test
 * identity created through the Concordium testnet identity provider, which
 * issues test identities without real-world ID documents.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';
import {
  AccountAddress,
  CcdAmount,
  DataBlob,
  Transaction,
  TransactionExpiry,
  buildBasicAccountSigner,
} from '@concordium/web-sdk';

export const TESTNET_NODE = { host: 'grpc.testnet.concordium.com', port: 20000 };
export const WALLET_PROXY = 'https://wallet-proxy.testnet.concordium.com';
export const MEMO_PREFIX = 'TG1';

/** Canonical JSON for an action proposal (stable key order). */
export function canonicalAction(action) {
  const ordered = {};
  for (const k of Object.keys(action).sort()) ordered[k] = action[k];
  return JSON.stringify(ordered);
}

/** The hash that uniquely binds an approval to one proposed action. */
export function actionHash(action) {
  return createHash('sha256').update(canonicalAction(action), 'utf8').digest('hex');
}

export function approvalMemo(hash) {
  return `${MEMO_PREFIX}:APPROVE:${hash}`;
}

export function executionMemo(hash) {
  return `${MEMO_PREFIX}:EXEC:${hash}`;
}

/**
 * Pure policy decision, kept separate from chain I/O so it is unit-testable.
 * Returns { decision: 'EXECUTE' | 'REFUSE', reasons: string[] }.
 */
export function decide({ humanVerified, approvalFound }) {
  const reasons = [];
  if (!humanVerified) reasons.push('approver account is not backed by a valid identity credential');
  if (!approvalFound) reasons.push('no finalized on-chain approval for this action hash');
  return { decision: reasons.length === 0 ? 'EXECUTE' : 'REFUSE', reasons };
}

/** Create a gRPC client for the public Concordium testnet node. */
export function testnetClient() {
  return new ConcordiumGRPCNodeClient(TESTNET_NODE.host, TESTNET_NODE.port, credentials.createSsl());
}

/**
 * Check on-chain that `address` is backed by an identity credential:
 * credential 0 must exist, name an identity provider, and be unexpired.
 * Returns { verified, ipIdentity, validTo, createdAt }.
 */
export async function verifyHumanBacking(client, address) {
  const info = await client.getAccountInfo(AccountAddress.fromBase58(address));
  const cred = info.accountCredentials[0]?.value?.contents;
  if (!cred) return { verified: false, reason: 'account has no credential' };
  const now = new Date();
  const yyyymm = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const validTo = cred.policy.validTo.toString();
  return {
    verified: cred.ipIdentity !== undefined && validTo >= yyyymm,
    ipIdentity: cred.ipIdentity,
    validTo,
    createdAt: cred.policy.createdAt.toString(),
  };
}

/**
 * Independently scan the owner account's on-chain transaction history
 * (via the public wallet-proxy, the same index wallets use) for a finalized
 * RegisterData approval statement `TG1:APPROVE:<hash>` sent by the owner.
 * Polls briefly to absorb index lag after finalization.
 * Returns the matching transaction record or null.
 */
export async function findApproval(ownerAddress, hash, { attempts = 12, delayMs = 5000 } = {}) {
  const wantHex = Buffer.from(approvalMemo(hash), 'utf8').toString('hex');
  const url = `${WALLET_PROXY}/v0/accTransactions/${ownerAddress}?limit=100&order=descending`;
  for (let i = 0; i < attempts; i++) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`wallet-proxy history failed: HTTP ${res.status}`);
    const { transactions } = await res.json();
    for (const tx of transactions) {
      const d = tx.details ?? {};
      if (d.type !== 'registerData' || d.outcome !== 'success') continue;
      if (d.registeredData?.toLowerCase() === wantHex) return tx;
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, delayMs));
  }
  return null;
}

async function sendAndWaitFinalized(client, builder, signer, label) {
  const finalized = await Transaction.signAndFinalize(builder, signer);
  const hash = await client.sendTransaction(finalized);
  process.stdout.write(`    ${label} tx ${hash.toString()} submitted, waiting for finalization`);
  for (let i = 0; i < 60; i++) {
    const st = await client.getBlockItemStatus(hash);
    if (st.status === 'finalized') {
      const ok = st.outcome.summary?.type !== undefined;
      process.stdout.write(`\n    ${label} finalized in block ${st.outcome.blockHash.toString().slice(0, 16)}…\n`);
      return { hash: hash.toString(), blockHash: st.outcome.blockHash.toString(), ok };
    }
    process.stdout.write('.');
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`${label} transaction not finalized in time`);
}

async function nextNonce(client, address) {
  const n = await client.getNextAccountNonce(AccountAddress.fromBase58(address));
  return n.nonce;
}

function expiry1h() {
  return TransactionExpiry.fromDate(new Date(Date.now() + 3600_000));
}

/** Owner-side helper: sign an approval statement for `hash` on-chain. */
export async function approveAction(client, keys, hash) {
  const signer = buildBasicAccountSigner(keys.owner.signingKey);
  const nonce = await nextNonce(client, keys.owner.address);
  const tx = Transaction.registerData({
    data: new DataBlob(Buffer.from(approvalMemo(hash), 'utf8')),
  }).addMetadata({ sender: AccountAddress.fromBase58(keys.owner.address), nonce, expiry: expiry1h() }).build();
  return sendAndWaitFinalized(client, tx, signer, 'approval');
}

/** Agent-side: execute the payment the owner approved. */
export async function executePayment(client, keys, action, hash) {
  const signer = buildBasicAccountSigner(keys.agent.signingKey);
  const nonce = await nextNonce(client, keys.agent.address);
  const tx = Transaction.transfer(
    {
      toAddress: AccountAddress.fromBase58(action.to),
      amount: CcdAmount.fromCcd(action.amountCcd),
    },
    new DataBlob(Buffer.from(executionMemo(hash), 'utf8')),
  ).addMetadata({ sender: AccountAddress.fromBase58(keys.agent.address), nonce, expiry: expiry1h() }).build();
  return sendAndWaitFinalized(client, tx, signer, 'execution');
}

/** Agent-side: write a permanent audit record on-chain. */
export async function logAuditRecord(client, keys, record) {
  const signer = buildBasicAccountSigner(keys.agent.signingKey);
  const nonce = await nextNonce(client, keys.agent.address);
  const tx = Transaction.registerData({
    data: new DataBlob(Buffer.from(record, 'utf8')),
  }).addMetadata({ sender: AccountAddress.fromBase58(keys.agent.address), nonce, expiry: expiry1h() }).build();
  return sendAndWaitFinalized(client, tx, signer, 'audit-log');
}

/** The full gated flow for one proposed action. */
export async function runAction(client, keys, action, { ownerApproves }) {
  const hash = actionHash(action);
  console.log(`\n--- Action ${action.id}: pay ${action.amountCcd} CCD -> ${action.to}`);
  console.log(`    purpose: ${action.purpose}`);
  console.log(`    actionHash (sha256): ${hash}`);

  const human = await verifyHumanBacking(client, keys.owner.address);
  console.log(
    `    [verify] owner credential: identity provider #${human.ipIdentity}, validTo ${human.validTo} -> ` +
      (human.verified ? 'HUMAN-BACKED' : 'NOT VERIFIED'),
  );

  if (ownerApproves) {
    console.log('    [approve] owner signs approval statement on-chain (RegisterData)…');
    await approveAction(client, keys, hash);
  }

  const approval = await findApproval(keys.owner.address, hash);
  console.log(
    `    [check] agent scans owner's on-chain history: approval ${approval ? `FOUND (tx ${approval.transactionHash})` : 'NOT FOUND'}`,
  );

  const { decision, reasons } = decide({ humanVerified: human.verified, approvalFound: !!approval });
  if (decision === 'REFUSE') {
    console.log(`    [decision] REFUSED — ${reasons.join('; ')}`);
    const rec = await logAuditRecord(client, keys, `TGATE1|action=${hash}|result=REFUSED|reason=no_valid_approval`);
    return { hash, decision, auditTx: rec.hash };
  }

  console.log('    [decision] APPROVED — executing payment…');
  const exec = await executePayment(client, keys, action, hash);
  const rec = await logAuditRecord(
    client,
    keys,
    `TGATE1|action=${hash}|approvalTx=${approval.transactionHash}|result=EXECUTED`,
  );
  return { hash, decision, execTx: exec.hash, auditTx: rec.hash };
}

async function main() {
  const keysPath = process.env.TRUSTGATE_KEYS ?? new URL('../keys.json', import.meta.url).pathname;
  const keys = JSON.parse(readFileSync(keysPath, 'utf8'));
  const client = testnetClient();

  console.log('=== TrustGate Agent — Concordium testnet demo ===');
  console.log(`Owner (human) : ${keys.owner.address}`);
  console.log(`Agent         : ${keys.agent.address}`);
  console.log(`Service       : ${keys.service.address}`);

  const results = [];
  results.push(
    await runAction(
      client,
      keys,
      {
        id: 'A',
        type: 'payment',
        to: keys.service.address,
        amountCcd: 25,
        purpose: 'GPU compute booking #A-1042 (2h slot)',
      },
      { ownerApproves: true },
    ),
  );
  results.push(
    await runAction(
      client,
      keys,
      {
        id: 'B',
        type: 'payment',
        to: keys.service.address,
        amountCcd: 900,
        purpose: 'Bulk dataset purchase #B-2077',
      },
      { ownerApproves: false },
    ),
  );

  console.log('\n=== Summary ===');
  for (const r of results) console.log(JSON.stringify(r));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error('DEMO FAILED:', e);
    process.exit(1);
  });
}
