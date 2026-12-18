import { useMemo, useState } from 'react';
import { demoState, pay, approve, reject, spentOn, dayOf, dailyTotals, fmt, xlm, ERR_TEXT, STROOPS } from './policy.mjs';
import { short, explorerTx } from './format.mjs';
import { exportExcel, exportPdf } from './exporters.mjs';

const nowTs = () => Math.floor(Date.now() / 1000);
const time = (ts) => new Date(ts * 1000).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const LABEL = { paid: 'Paid', request: 'Waiting for you', approved: 'Approved', rejected: 'Rejected', refused: 'Blocked' };

export default function App() {
  const [state, setState] = useState(() => demoState());
  const [contractId, setContractId] = useState('');
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState('');
  const now = nowTs();
  const names = useMemo(() => Object.fromEntries(state.merchants.map((m) => [m.address, m.name])), [state.merchants]);
  const nameOf = (a) => names[a] ?? short(a);
  const spent = spentOn(state, dayOf(now));
  const left = state.policy.daily_limit - spent > 0n ? state.policy.daily_limit - spent : 0n;
  const pct = Math.min(100, Number((spent * 100n) / (state.policy.daily_limit || 1n)));
  const days = dailyTotals(state, now, 7);
  const maxDay = days.reduce((m, d) => (d.total > m ? d.total : m), state.policy.daily_limit);

  async function goLive(e) {
    e.preventDefault();
    if (!/^C[A-Z2-7]{55}$/.test(contractId.trim())) return setNotice('A contract ID starts with C and is 56 characters long.');
    setLoading(true); setNotice('');
    try { const { loadLive } = await import('./live.mjs'); setState(await loadLive(contractId.trim())); }
    catch (err) { setNotice(`Could not read that contract on testnet: ${err.message ?? err}`); }
    finally { setLoading(false); }
  }

  function simulate() {
    const pick = [
      { mi: 0, amt: 0.5, memo: 'forecast lookups' }, { mi: 1, amt: 1.6, memo: 'map tiles batch' },
      { mi: 2, amt: 2.8, memo: 'full-text report' }, { mi: 2, amt: 6, memo: 'bulk dataset' },
    ][Math.floor(Math.random() * 4)];
    const amount = BigInt(Math.round(pick.amt * 1e7));
    const r = pay(state, { merchant: state.merchants[pick.mi].address, amount, memo: pick.memo, ts: nowTs() });
    setState(r.state);
    const who = state.merchants[pick.mi].name;
    setNotice(r.outcome.status === 'paid' ? `Agent paid ${fmt(amount)} to ${who}.`
      : r.outcome.status === 'pending' ? `Agent asked to pay ${fmt(amount)} to ${who}. It waits for your approval.`
      : `Contract blocked ${fmt(amount)} to ${who}: ${ERR_TEXT[r.outcome.reason]}.`);
  }

  function decide(id, ok) {
    if (!state.demo) return setNotice(`On testnet the owner signs this: stellar contract invoke --id ${state.contractId} --source owner --network testnet -- ${ok ? 'approve' : 'reject'} --id ${id}`);
    const r = (ok ? approve : reject)(state, id, nowTs());
    if (r.error) return setNotice(`Can't approve: ${ERR_TEXT[r.error]}.`);
    setState(r.state); setNotice(ok ? `Request #${id} approved and paid.` : `Request #${id} rejected.`);
  }

  function togglePause() {
    if (!state.demo) return setNotice(`On testnet the owner signs this: stellar contract invoke --id ${state.contractId} --source owner --network testnet -- set_paused --paused ${!state.paused}`);
    setState({ ...state, paused: !state.paused });
  }

  return (
    <div className="page">
      <header className="top">
        <div>
          <h1>Agent Allowance</h1>
          <p className="sub">An AI agent spends from this Stellar wallet only within the limits you set.</p>
        </div>
        <span className={`badge ${state.demo ? 'demo' : 'live'}`}>{state.demo ? 'Demo data' : 'Live · testnet'}</span>
      </header>

      <form className="live" onSubmit={goLive}>
        <input value={contractId} onChange={(e) => setContractId(e.target.value)} placeholder="Paste a testnet contract ID (C…) to see a live wallet" aria-label="Contract ID" />
        <button disabled={loading}>{loading ? 'Reading…' : 'Load live'}</button>
        {!state.demo && <button type="button" className="ghost" onClick={() => setState(demoState())}>Back to demo</button>}
      </form>

      {notice && <div className="notice" role="status">{notice}</div>}

      <section className="cards">
        <div className="card"><span>Wallet balance</span><b>{fmt(state.balance)}</b></div>
        <div className="card">
          <span>Spent today</span><b>{fmt(spent)} <small>of {fmt(state.policy.daily_limit)}</small></b>
          <div className="bar"><i style={{ width: `${pct}%` }} className={pct > 85 ? 'hot' : ''} /></div>
          <small>{fmt(left)} left today</small>
        </div>
        <div className="card"><span>Most per payment</span><b>{fmt(state.policy.per_call_cap)}</b><small>Above {fmt(state.policy.approval_threshold)} waits for you</small></div>
        <div className="card">
          <span>Agent status</span><b className={state.paused ? 'bad' : 'good'}>{state.paused ? 'Paused' : 'Allowed to spend'}</b>
          <button className="ghost small" onClick={togglePause}>{state.paused ? 'Resume agent' : 'Pause agent'}</button>
        </div>
      </section>

      <div className="grid">
        <section className="panel">
          <h2>Waiting for your approval <em>{state.pending.length}</em></h2>
          {state.pending.length === 0 && <p className="muted">Nothing waiting. Large payments land here before any money moves.</p>}
          {state.pending.map((r) => (
            <div className="req" key={r.id}>
              <div><b>{fmt(r.amount)}</b> to {nameOf(r.merchant)}<small>{r.memo || `Request #${r.id}`} · {time(r.ts)}</small></div>
              <div className="actions">
                <button onClick={() => decide(r.id, true)}>Approve</button>
                <button className="ghost" onClick={() => decide(r.id, false)}>Reject</button>
              </div>
            </div>
          ))}
          {state.demo && <button className="wide" onClick={simulate}>Simulate an agent payment</button>}
        </section>

        <section className="panel">
          <h2>Last 7 days</h2>
          <div className="chart" role="img" aria-label="Spending per day for the last seven days">
            {days.map((d) => (
              <div className="col" key={d.day} title={`${fmt(d.total)}`}>
                <div className="stack"><i style={{ height: `${Math.max(2, (xlm(d.total) / xlm(maxDay)) * 100)}%` }} /></div>
                <small>{new Date(d.day * 86400000).toLocaleDateString('en-IN', { weekday: 'short' })}</small>
              </div>
            ))}
            <div className="limit" style={{ bottom: `calc(${(xlm(state.policy.daily_limit) / xlm(maxDay)) * 100}% * 0.82 + 22px)` }}><span>daily budget</span></div>
          </div>
        </section>

        <section className="panel">
          <h2>Allowed sellers</h2>
          {state.merchants.length === 0 && <p className="muted">No sellers allowed yet, so the agent can't pay anyone.</p>}
          {state.merchants.map((m) => (
            <div className="row" key={m.address}><span>{m.name}</span><code>{short(m.address)}</code></div>
          ))}
        </section>

        <section className="panel activity">
          <div className="head">
            <h2>Activity</h2>
            <div className="actions">
              <button className="ghost small" onClick={() => exportExcel(state, nameOf)}>Excel</button>
              <button className="ghost small" onClick={() => exportPdf(state, nameOf)}>PDF</button>
            </div>
          </div>
          <ul>
            {state.events.slice().reverse().slice(0, 40).map((e, i) => (
              <li key={i} className={e.type}>
                <span className="tag">{LABEL[e.type] ?? e.type}</span>
                <span className="what"><b>{fmt(e.amount ?? 0n)}</b> · {nameOf(e.merchant)}{e.reason ? ` · ${ERR_TEXT[e.reason]}` : e.memo ? ` · ${e.memo}` : ''}</span>
                <span className="when">{e.tx ? <a href={explorerTx(e.tx)} target="_blank" rel="noreferrer">{time(e.ts)}</a> : time(e.ts)}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <footer className="foot">Every limit is enforced by the Soroban contract, not by this page. Demo data runs the same rules locally.</footer>
    </div>
  );
}
