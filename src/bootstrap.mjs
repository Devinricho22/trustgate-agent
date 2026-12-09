/**
 * Bootstrap (testnet only): create a Concordium test identity and the three
 * demo accounts (owner / agent / service), then fund them from the faucet.
 *
 * How it works:
 *  1. Generate a random wallet seed (stored in ./secrets/seed.hex, mode 0600).
 *  2. Build a V1 identity request with the official SDK and send it to the
 *     Concordium testnet identity provider (identity provider #0,
 *     https://id-service.testnet.concordium.com). Testnet identities are
 *     issued by a proof-of-concept verifier that accepts synthetic test
 *     attributes at face value — no real-world ID documents are involved.
 *  3. Poll the provider until the signed identity object is ready.
 *  4. Deploy three credentials of that identity as three accounts
 *     (credential deployment transactions are free) and request the one-time
 *     testnet faucet drop (20,000 CCD) for each account.
 *  5. Write ./secrets/keys.json with addresses + signing keys for the demo.
 *
 * This is exactly the procedure that produced the accounts referenced in
 * SUBMISSION.md. It is idempotent: existing artifacts are reused.
 */

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';
import {
  AccountAddress,
  ConcordiumHdWallet,
  TransactionExpiry,
  createCredentialPayload,
  createIdentityRequest,
  getAccountAddress,
  serializeCredentialDeploymentPayload,
  signCredentialTransaction,
} from '@concordium/web-sdk';

const SEC = new URL('../secrets/', import.meta.url).pathname;
mkdirSync(SEC, { recursive: true, mode: 0o700 });
const IP_BASE = 'https://id-service.testnet.concordium.com/api/v1/identity';
const FAUCET = 'https://wallet-proxy.testnet.concordium.com/v0/testnetGTUDrop';

const client = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());

async function chainParams() {
  const globalContext = await client.getCryptographicParameters();
  let ipInfo;
  for await (const ip of client.getIdentityProviders()) if (ip.ipIdentity === 0) ipInfo = ip;
  const arsInfos = {};
  let arCount = 0;
  for await (const ar of client.getAnonymityRevokers()) { arsInfos[ar.arIdentity] = ar; arCount++; }
  return { globalContext, ipInfo, arsInfos, arCount };
}

// --- seed -----------------------------------------------------------------
const seedPath = SEC + 'seed.hex';
if (!existsSync(seedPath)) writeFileSync(seedPath, randomBytes(64).toString('hex'), { mode: 0o600 });
const seed = readFileSync(seedPath, 'utf8').trim();
const wallet = ConcordiumHdWallet.fromHex(seed, 'Testnet');

// --- identity -------------------------------------------------------------
const tokenPath = SEC + 'identity-token.json';
if (!existsSync(tokenPath)) {
  const { globalContext, ipInfo, arsInfos, arCount } = await chainParams();
  const request = createIdentityRequest({
    seed, net: 'Testnet', identityIndex: 0, ipInfo, globalContext, arsInfos,
    arThreshold: arCount >= 2 ? 2 : 1,
  });
  const params = new URLSearchParams({
    scope: 'identity', response_type: 'code',
    redirect_uri: 'http://localhost:8181/callback',
    state: JSON.stringify({ idObjectRequest: request }),
  });
  const start = await fetch(`${IP_BASE}?${params}`, { redirect: 'manual' });
  const verifyUrl = start.headers.get('location');
  if (start.status !== 302 || !verifyUrl) throw new Error(`issuance start failed: HTTP ${start.status}`);

  // The testnet verifier serves an attribute form; submit synthetic test data.
  const formHtml = await (await fetch(verifyUrl)).text();
  const hidden = (n) => formHtml.match(new RegExp(`name="${n}"[^>]*value="([^"]*)"`, 's'))?.[1];
  const submit = await fetch('https://id-verifier.testnet.concordium.com/api/submit', {
    method: 'POST', redirect: 'manual',
    body: new URLSearchParams({
      id_cred_pub: hidden('id_cred_pub'), endpoint_version: 'v1',
      id_cred_pub_signature: hidden('id_cred_pub_signature'),
      firstName: 'Test', lastName: 'Identity', sex: '0', dob: '19900101',
      countryOfResidence: 'ID', nationality: 'ID', idDocType: '1',
      idDocNo: 'TEST0001', idDocIssuer: 'ID', idDocIssuedAt: '20200101',
      idDocExpiresAt: '20300101', nationalIdNo: '', taxIdNo: '', expiry: '2030-01',
    }),
  });
  const createUrl = submit.headers.get('location');
  const cb = await fetch(createUrl, { redirect: 'manual' });
  const codeUri = decodeURIComponent(cb.headers.get('location').match(/code_uri=([^&]+)/)[1]);
  for (let i = 0; i < 20; i++) {
    const j = await (await fetch(codeUri)).json();
    if (j.status === 'done') { writeFileSync(tokenPath, JSON.stringify(j.token), { mode: 0o600 }); break; }
    if (j.status === 'error') throw new Error(`identity issuance error: ${j.detail}`);
    await new Promise((r) => setTimeout(r, 3000));
  }
}
const idObject = JSON.parse(readFileSync(tokenPath, 'utf8')).identityObject.value;
console.log('identity ready (validTo %s)', idObject.attributeList.validTo);

// --- accounts ---------------------------------------------------------------
const accountsPath = SEC + 'accounts.json';
const accounts = existsSync(accountsPath) ? JSON.parse(readFileSync(accountsPath, 'utf8')) : {};
const { globalContext, ipInfo, arsInfos } = await chainParams();
for (const [name, credNumber] of [['owner', 0], ['agent', 1], ['service', 2]]) {
  if (!accounts[name]) {
    const expiry = TransactionExpiry.fromDate(new Date(Date.now() + 3600_000));
    const payload = createCredentialPayload({
      seedAsHex: seed, net: 'Testnet', identityIndex: 0, ipInfo, globalContext,
      arsInfos, idObject, revealedAttributes: [], credNumber,
    }, expiry);
    const signingKey = wallet.getAccountSigningKey(0, 0, credNumber).toString('hex');
    const signature = await signCredentialTransaction(payload, signingKey);
    const serialized = serializeCredentialDeploymentPayload([signature], payload);
    const hash = await client.sendCredentialDeploymentTransaction(serialized, expiry);
    const address = getAccountAddress(payload.unsignedCdi.credId).address;
    accounts[name] = { address, credId: payload.unsignedCdi.credId, txHash: hash.toString(), credNumber };
    writeFileSync(accountsPath, JSON.stringify(accounts, null, 2), { mode: 0o600 });
    console.log('%s account %s (deployment tx %s)', name, address, hash);
  }
  // one faucet drop per account; the proxy rejects repeats, which is fine
  const drop = await fetch(`${FAUCET}/${accounts[name].address}`, { method: 'PUT' });
  console.log('%s faucet: HTTP %s', name, drop.status);
}

// --- keys.json for the demo -------------------------------------------------
const keys = {
  owner: { address: accounts.owner.address, signingKey: wallet.getAccountSigningKey(0, 0, 0).toString('hex') },
  agent: { address: accounts.agent.address, signingKey: wallet.getAccountSigningKey(0, 0, 1).toString('hex') },
  service: { address: accounts.service.address },
};
writeFileSync(SEC + 'keys.json', JSON.stringify(keys, null, 2), { mode: 0o600 });
console.log('keys.json written to secrets/');
