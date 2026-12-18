// Read-only access to a deployed AgentAllowance contract on testnet. Nothing here signs or sends.
import { contract, rpc, scValToNative } from '@stellar/stellar-sdk';
import { short } from './format.mjs';
export const TESTNET = { rpcUrl: 'https://soroban-testnet.stellar.org', networkPassphrase: 'Test SDF Network ; September 2015' };

const val = (tx) => {
  const r = tx.result;
  return r && typeof r.isOk === 'function' ? (r.isOk() ? r.unwrap() : null) : r;
};

export async function loadLive(contractId, net = TESTNET) {
  const client = await contract.Client.from({ contractId, rpcUrl: net.rpcUrl, networkPassphrase: net.networkPassphrase });
  const [policy, paused, balance, owner, agent] = await Promise.all([
    client.policy(), client.is_paused(), client.balance(), client.owner_of(), client.agent(),
  ]).then((all) => all.map(val));
  const server = new rpc.Server(net.rpcUrl);
  const latest = await server.getLatestLedger();
  const { events: raw = [] } = await server.getEvents({
    startLedger: Math.max(1, latest.sequence - 17000), // about a day back; testnet keeps ~7 days
    filters: [{ type: 'contract', contractIds: [contractId] }],
    limit: 200,
  });
  const events = [];
  const pending = new Map();
  const merchants = new Map();
  for (const e of raw) {
    const topic = e.topic.map((t) => scValToNative(t));
    const data = scValToNative(e.value);
    const ts = Math.floor(new Date(e.ledgerClosedAt).getTime() / 1000);
    const kind = String(topic[0]);
    const tx = e.txHash;
    const who = topic[1] != null ? String(topic[1]) : '';
    if (kind === 'paid') events.push({ type: 'paid', merchant: who, amount: BigInt(data[0]), memo: String(data[1] ?? ''), ts, tx });
    else if (kind === 'request') {
      const req = { id: Number(data[0]), merchant: who, amount: BigInt(data[1]), memo: '', ts };
      pending.set(req.id, req);
      events.push({ type: 'request', ...req, tx });
    } else if (kind === 'approved' || kind === 'rejected') {
      const id = Number(data[0]);
      pending.delete(id);
      events.push({ type: kind, id, merchant: who, amount: BigInt(data[1]), memo: '', ts, tx });
    } else if (kind === 'merchant') {
      if (data) merchants.set(who, { address: who, name: short(who) });
      else merchants.delete(who);
    }
  }
  return {
    demo: false, contractId, owner: String(owner), agent: String(agent), paused: Boolean(paused),
    balance: BigInt(balance ?? 0), events, pending: [...pending.values()], merchants: [...merchants.values()],
    policy: { daily_limit: BigInt(policy.daily_limit), per_call_cap: BigInt(policy.per_call_cap), approval_threshold: BigInt(policy.approval_threshold) },
  };
}

