import test from 'node:test';
import assert from 'node:assert/strict';
import { buy, errorName, readOutcome } from '../lib.mjs';

const res = (status, body) => ({ status, json: async () => body });
const quote = { price: 1000, payTo: 'GMERCHANTXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', memo: '/weather' };

test('pays a 402 and retries with the tx hash', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts?.headers?.['x-payment-tx']); return calls.length === 1 ? res(402, quote) : res(200, { ok: 1 }); };
  const wallet = { pay: async (to, amt) => { assert.equal(to, quote.payTo); assert.equal(amt, 1000); return { status: 'paid', amount: 1000n, hash: 'abc' }; } };
  const r = await buy('http://m/weather', { wallet, fetchFn });
  assert.equal(r.status, 'bought');
  assert.deepEqual(calls, [undefined, 'abc']);
});

test('stops when the allowance refuses', async () => {
  const wallet = { pay: async () => ({ status: 'refused', reason: 'OverPerCallCap' }) };
  const r = await buy('http://m/huge', { wallet, fetchFn: async () => res(402, quote) });
  assert.deepEqual(r, { status: 'refused', reason: 'OverPerCallCap' });
});

test('reports a parked payment and does not retry', async () => {
  let n = 0;
  const wallet = { pay: async () => ({ status: 'pending', requestId: 3 }) };
  const r = await buy('http://m/premium', { wallet, fetchFn: async () => { n++; return res(402, quote); } });
  assert.deepEqual(r, { status: 'pending', requestId: 3 });
  assert.equal(n, 1);
});

test('free resources need no payment', async () => {
  const wallet = { pay: async () => assert.fail('should not pay') };
  const r = await buy('http://m/free', { wallet, fetchFn: async () => res(200, { hi: 1 }) });
  assert.equal(r.status, 'free');
});

test('decodes contract errors and outcomes', () => {
  assert.equal(errorName(new Error('HostError: Error(Contract, #6)')), 'OverPerCallCap');
  assert.equal(errorName('Error(Contract, #5)'), 'MerchantNotAllowed');
  assert.deepEqual(readOutcome({ tag: 'Paid', values: [5n] }), { status: 'paid', amount: 5n });
  assert.deepEqual(readOutcome({ tag: 'PendingApproval', values: [2] }), { status: 'pending', requestId: 2 });
});
