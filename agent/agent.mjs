// Demo agent: buys a few paid API calls and shows the allowance at work.
// Usage: AGENT_SECRET=S... CONTRACT_ID=C... MERCHANT_URL=http://localhost:8402 node agent.mjs
import { Keypair } from '@stellar/stellar-sdk';
import { buy, makeWallet } from './lib.mjs';

const { AGENT_SECRET, CONTRACT_ID, MERCHANT_URL = 'http://localhost:8402' } = process.env;
if (!AGENT_SECRET || !CONTRACT_ID) {
  console.error('Set AGENT_SECRET and CONTRACT_ID (see deployment.json after scripts/deploy.sh).');
  process.exit(1);
}
const wallet = await makeWallet({ contractId: CONTRACT_ID, keypair: Keypair.fromSecret(AGENT_SECRET) });
const log = (m) => console.log('  ' + m);
for (const path of ['/weather', '/weather', '/premium-report', '/huge-dataset']) {
  console.log(`\nAgent wants ${path}`);
  const r = await buy(MERCHANT_URL + path, { wallet, log });
  console.log('  ->', r.status, r.body ? JSON.stringify(r.body) : '');
}
