// The contract's rules, mirrored in JS so the demo behaves exactly like chain.
export const STROOPS = 10_000_000n;
export const ERR = {
  Paused: 'Paused', InvalidAmount: 'InvalidAmount', MerchantNotAllowed: 'MerchantNotAllowed',
  OverPerCallCap: 'OverPerCallCap', OverDailyBudget: 'OverDailyBudget', RequestNotFound: 'RequestNotFound',
};
export const ERR_TEXT = {
  Paused: 'agent is paused', InvalidAmount: 'invalid amount', MerchantNotAllowed: 'merchant not on allowlist',
  OverPerCallCap: 'over per-call cap', OverDailyBudget: 'over daily budget', RequestNotFound: 'request not found',
};

export const dayOf = (ts) => Math.floor(ts / 86400);
export const xlm = (stroops) => Number(BigInt(stroops)) / 1e7;
export const fmt = (stroops) => xlm(stroops).toLocaleString('en-IN', { maximumFractionDigits: 2 }) + ' XLM';

export function spentOn(state, day) {
  return state.events
    .filter((e) => (e.type === 'paid' || e.type === 'approved') && dayOf(e.ts) === day)
    .reduce((s, e) => s + BigInt(e.amount), 0n);
}

/** Same checks, same order, as AgentAllowance::pay. Returns a new state and an outcome. */
export function pay(state, { merchant, amount, memo, ts }) {
  amount = BigInt(amount);
  const p = state.policy;
  const fail = (reason) => ({ state: { ...state, events: [...state.events, { type: 'refused', merchant, amount, memo, reason, ts }] }, outcome: { status: 'refused', reason } });
  if (state.paused) return fail(ERR.Paused);
  if (amount <= 0n) return fail(ERR.InvalidAmount);
  if (!state.merchants.some((m) => m.address === merchant)) return fail(ERR.MerchantNotAllowed);
  if (amount > p.per_call_cap) return fail(ERR.OverPerCallCap);
  if (spentOn(state, dayOf(ts)) + amount > p.daily_limit) return fail(ERR.OverDailyBudget);
  if (amount > p.approval_threshold) {
    const id = state.nextId;
    return {
      state: { ...state, nextId: id + 1, pending: [...state.pending, { id, merchant, amount, memo, ts }], events: [...state.events, { type: 'request', id, merchant, amount, memo, ts }] },
      outcome: { status: 'pending', requestId: id },
    };
  }
  return {
    state: { ...state, balance: state.balance - amount, events: [...state.events, { type: 'paid', merchant, amount, memo, ts }] },
    outcome: { status: 'paid', amount },
  };
}

export function approve(state, id, ts) {
  const req = state.pending.find((r) => r.id === id);
  if (!req) return { state, error: ERR.RequestNotFound };
  if (spentOn(state, dayOf(ts)) + req.amount > state.policy.daily_limit) return { state, error: ERR.OverDailyBudget };
  return {
    state: { ...state, balance: state.balance - req.amount, pending: state.pending.filter((r) => r.id !== id), events: [...state.events, { type: 'approved', id, merchant: req.merchant, amount: req.amount, memo: req.memo, ts }] },
  };
}

export function reject(state, id, ts) {
  const req = state.pending.find((r) => r.id === id);
  if (!req) return { state, error: ERR.RequestNotFound };
  return { state: { ...state, pending: state.pending.filter((r) => r.id !== id), events: [...state.events, { type: 'rejected', id, merchant: req.merchant, amount: req.amount, ts }] } };
}

/** Totals per day for the last n days (oldest first). */
export function dailyTotals(state, nowTs, n = 7) {
  const today = dayOf(nowTs);
  return Array.from({ length: n }, (_, i) => {
    const day = today - (n - 1 - i);
    return { day, total: spentOn(state, day) };
  });
}

export function demoState(now = Math.floor(Date.now() / 1000)) {
  const M = [
    { address: 'GWEATHERAPIXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', name: 'Weather API' },
    { address: 'GMAPSTILESXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', name: 'Map tiles' },
    { address: 'GRESEARCHDBXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', name: 'Research database' },
  ];
  let s = {
    demo: true, paused: false, nextId: 1, pending: [], events: [], merchants: M,
    balance: 500n * STROOPS,
    policy: { daily_limit: 10n * STROOPS, per_call_cap: 5n * STROOPS, approval_threshold: 2n * STROOPS },
  };
  const script = [
    [6, 0, '0.4', 'forecast lookups'], [6, 1, '1.2', 'map tiles batch'], [5, 2, '1.8', 'paper search'],
    [4, 0, '0.6', 'forecast lookups'], [3, 1, '2.0', 'map tiles batch'], [3, 2, '1.5', 'paper search'],
    [2, 0, '0.9', 'forecast lookups'], [1, 2, '1.9', 'paper search'], [1, 1, '0.8', 'map tiles'],
    [0, 0, '0.3', 'forecast lookups'], [0, 2, '3.5', 'full-text report'], [0, 1, '1.1', 'map tiles'],
  ];
  for (const [d, mi, amt, memo] of script) {
    const ts = now - d * 86400 - 3600 * (3 + mi);
    s = pay(s, { merchant: M[mi].address, amount: BigInt(Math.round(Number(amt) * 1e7)), memo, ts }).state;
  }
  s = pay(s, { merchant: 'GUNKNOWNSHOPXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', amount: 5_000_000n, memo: 'unknown seller', ts: now - 1800 }).state;
  return s;
}
