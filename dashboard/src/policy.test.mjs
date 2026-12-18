import test from 'node:test';
import assert from 'node:assert/strict';
import { pay, approve, reject, demoState, spentOn, dayOf, STROOPS } from './policy.mjs';

const now = 1_800_000_000;
const base = () => ({
  paused: false, nextId: 1, pending: [], events: [], balance: 100n * STROOPS,
  merchants: [{ address: 'GM', name: 'm' }],
  policy: { daily_limit: 1000n, per_call_cap: 400n, approval_threshold: 200n },
});

test('mirrors contract rules', () => {
  let s = base();
  let r = pay(s, { merchant: 'GM', amount: 150n, ts: now }); assert.equal(r.outcome.status, 'paid'); s = r.state;
  assert.equal(pay(s, { merchant: 'GX', amount: 1n, ts: now }).outcome.reason, 'MerchantNotAllowed');
  assert.equal(pay(s, { merchant: 'GM', amount: 401n, ts: now }).outcome.reason, 'OverPerCallCap');
  r = pay(s, { merchant: 'GM', amount: 300n, ts: now }); assert.equal(r.outcome.requestId, 1); s = r.state;
  s = approve(s, 1, now).state; assert.equal(spentOn(s, dayOf(now)), 450n);
  r = pay(s, { merchant: 'GM', amount: 300n, ts: now }); s = r.state;
  s = reject(s, 2, now).state; assert.equal(s.pending.length, 0);
  assert.equal(pay({ ...s, paused: true }, { merchant: 'GM', amount: 1n, ts: now }).outcome.reason, 'Paused');
  for (let i = 0; i < 2; i++) s = pay(s, { merchant: 'GM', amount: 200n, ts: now }).state;
  assert.equal(pay(s, { merchant: 'GM', amount: 200n, ts: now }).outcome.reason, 'OverDailyBudget');
  assert.equal(pay(s, { merchant: 'GM', amount: 200n, ts: now + 86400 }).outcome.status, 'paid');
});

test('demo state has history, a pending request and a refusal', () => {
  const s = demoState(now);
  assert.ok(s.events.filter((e) => e.type === 'paid').length >= 8);
  assert.equal(s.pending.length, 1);
  assert.ok(s.events.some((e) => e.type === 'refused'));
});
