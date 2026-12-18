// A tiny paid API. Each route has a price in stroops (1 XLM = 10,000,000).
// No payment header -> 402 with a quote. Header with a tx hash -> verified on chain.
import http from 'node:http';
import { verifyPayment } from './lib.mjs';

const { MERCHANT_ADDRESS, PORT = 8402 } = process.env;
if (!MERCHANT_ADDRESS) { console.error('Set MERCHANT_ADDRESS (G...)'); process.exit(1); }
const PRICES = { '/weather': 1_000_000, '/premium-report': 30_000_000, '/huge-dataset': 900_000_000 };
const used = new Set();

http.createServer(async (req, res) => {
  const price = PRICES[req.url];
  const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (!price) return send(404, { error: 'no such route' });
  const hash = req.headers['x-payment-tx'];
  if (!hash) return send(402, { price, payTo: MERCHANT_ADDRESS, memo: req.url, asset: 'XLM' });
  if (used.has(hash)) return send(402, { error: 'payment already used', price, payTo: MERCHANT_ADDRESS });
  const ok = await verifyPayment(hash, { price }).catch(() => false);
  if (!ok) return send(402, { error: 'payment not found', price, payTo: MERCHANT_ADDRESS });
  used.add(hash);
  send(200, { route: req.url, data: `paid content for ${req.url}`, tx: hash });
}).listen(PORT, () => console.log(`merchant on :${PORT}, paying to ${MERCHANT_ADDRESS}`));
