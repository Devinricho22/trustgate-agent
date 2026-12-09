import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  actionHash,
  approvalMemo,
  executionMemo,
  canonicalAction,
  decide,
} from '../src/trustgate.mjs';

const action = {
  id: 'A',
  type: 'payment',
  to: '46WyWeaNMtr6QQHQNnzXFHX5TsiEQyo7dcCQgczRDXCvdR1LE5',
  amountCcd: 25,
  purpose: 'GPU compute booking #A-1042 (2h slot)',
};

test('action hash is deterministic regardless of key order', () => {
  const shuffled = {
    purpose: action.purpose,
    amountCcd: action.amountCcd,
    to: action.to,
    type: action.type,
    id: action.id,
  };
  assert.equal(actionHash(action), actionHash(shuffled));
  assert.match(actionHash(action), /^[0-9a-f]{64}$/);
});

test('changing any field changes the hash (approval cannot be replayed)', () => {
  assert.notEqual(actionHash(action), actionHash({ ...action, amountCcd: 26 }));
  assert.notEqual(actionHash(action), actionHash({ ...action, purpose: 'other' }));
});

test('canonical form sorts keys', () => {
  assert.equal(canonicalAction({ b: 1, a: 2 }), '{"a":2,"b":1}');
});

test('memos bind prefix, kind and hash', () => {
  const h = actionHash(action);
  assert.equal(approvalMemo(h), `TG1:APPROVE:${h}`);
  assert.equal(executionMemo(h), `TG1:EXEC:${h}`);
});

test('policy: execute only with verified human AND approval', () => {
  assert.equal(decide({ humanVerified: true, approvalFound: true }).decision, 'EXECUTE');
  assert.equal(decide({ humanVerified: true, approvalFound: false }).decision, 'REFUSE');
  assert.equal(decide({ humanVerified: false, approvalFound: true }).decision, 'REFUSE');
  assert.equal(decide({ humanVerified: false, approvalFound: false }).decision, 'REFUSE');
});
