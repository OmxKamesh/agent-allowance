export const short = (a) => (a && a.length > 12 ? `${a.slice(0, 5)}…${a.slice(-4)}` : a);
export const explorerTx = (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
