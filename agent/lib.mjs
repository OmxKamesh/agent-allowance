// Agent side of Agent Allowance: an AI agent that buys paid API calls
// (HTTP 402 "payment required") and pays only through its on-chain allowance.
import { contract, rpc, scValToNative } from '@stellar/stellar-sdk';

export const ERRORS = {
  1: 'AlreadyInitialized', 2: 'NotInitialized', 3: 'Paused', 4: 'InvalidAmount',
  5: 'MerchantNotAllowed', 6: 'OverPerCallCap', 7: 'OverDailyBudget',
  8: 'RequestNotFound', 9: 'InvalidPolicy',
};

export const TESTNET = {
  rpcUrl: 'https://soroban-testnet.stellar.org',
  passphrase: 'Test SDF Network ; September 2015',
};

/** Pull the contract error name out of whatever the SDK threw or returned. */
export function errorName(e) {
  const text = typeof e === 'string' ? e : (e?.message ?? JSON.stringify(e));
  const m = text.match(/Error\(Contract, #(\d+)\)/) || text.match(/#(\d+)/);
  return m ? (ERRORS[Number(m[1])] ?? `ContractError${m[1]}`) : text.slice(0, 200);
}

/** Normalise the contract's PayOutcome enum. */
export function readOutcome(v) {
  const tag = v?.tag ?? (Array.isArray(v) ? v[0] : undefined);
  const val = v?.values?.[0] ?? (Array.isArray(v) ? v[1] : undefined);
  if (tag === 'Paid') return { status: 'paid', amount: BigInt(val) };
  if (tag === 'PendingApproval') return { status: 'pending', requestId: Number(val) };
  throw new Error('Unknown outcome ' + JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x)));
}

/** A wallet backed by the deployed Agent Allowance contract (agent key signs). */
export async function makeWallet({ contractId, keypair, rpcUrl = TESTNET.rpcUrl, passphrase = TESTNET.passphrase }) {
  const signer = contract.basicNodeSigner(keypair, passphrase);
  const client = await contract.Client.from({
    contractId, rpcUrl, networkPassphrase: passphrase,
    publicKey: keypair.publicKey(), signTransaction: signer.signTransaction,
  });
  return {
    async pay(merchant, amount, memo) {
      try {
        const tx = await client.pay({ merchant, amount: BigInt(amount), memo });
        const sent = await tx.signAndSend();
        let value = sent.result;
        if (value && typeof value.isErr === 'function') {
          if (value.isErr()) return { status: 'refused', reason: errorName(value.unwrapErr()?.message ?? value.unwrapErr()) };
          value = value.unwrap();
        }
        const hash = sent.sendTransactionResponse?.hash ?? sent.getTransactionResponse?.txHash;
        return { ...readOutcome(value), hash };
      } catch (e) {
        return { status: 'refused', reason: errorName(e) };
      }
    },
  };
}

/**
 * Buy one paid resource. The merchant answers 402 with a price quote; the
 * agent pays through its allowance and retries with the transaction hash.
 */
export async function buy(url, { wallet, fetchFn = fetch, log = () => {} }) {
  const first = await fetchFn(url);
  if (first.status !== 402) return { status: 'free', body: await first.json() };
  const quote = await first.json(); // { price, payTo, memo }
  log(`402 from ${url}: ${quote.price} stroops to ${quote.payTo.slice(0, 6)}…`);
  const r = await wallet.pay(quote.payTo, quote.price, quote.memo ?? url);
  if (r.status === 'refused') {
    log(`allowance refused: ${r.reason}`);
    return { status: 'refused', reason: r.reason };
  }
  if (r.status === 'pending') {
    log(`over the approval threshold: request #${r.requestId} waits for the owner`);
    return { status: 'pending', requestId: r.requestId };
  }
  log(`paid ${r.amount} stroops, tx ${r.hash}`);
  const second = await fetchFn(url, { headers: { 'x-payment-tx': r.hash } });
  if (second.status !== 200) return { status: 'unpaid', code: second.status, hash: r.hash };
  return { status: 'bought', hash: r.hash, body: await second.json() };
}

/**
 * Merchant check: the transaction succeeded on chain and the allowance
 * contract returned Paid for at least the quoted price. (A production
 * merchant would also read the `paid` event to confirm it was the payee.)
 */
export async function verifyPayment(hash, { price, rpcUrl = TESTNET.rpcUrl }) {
  const server = new rpc.Server(rpcUrl);
  for (let i = 0; i < 10; i++) {
    const tx = await server.getTransaction(hash);
    if (tx.status === 'SUCCESS') {
      const out = readOutcome(decodeEnum(tx.returnValue));
      return out.status === 'paid' && out.amount >= BigInt(price);
    }
    if (tx.status === 'FAILED') return false;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

function decodeEnum(v) {
  const n = scValToNative(v);
  // Soroban enums decode as [tag, value]
  return Array.isArray(n) ? { tag: n[0], values: n.slice(1) } : n;
}
