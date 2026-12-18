# Agent Allowance

**A Stellar wallet that an AI agent can spend from, only within the limits its owner sets.**

AI agents are starting to pay for things on their own: API calls, data, compute, other agents' work. Handing an agent a normal wallet means handing it everything in it. Agent Allowance puts the rules in a Soroban smart contract instead, so a buggy or tricked agent physically cannot overspend.

Built for **Stellar Hacks: Full Orbit**.

## What it does

The owner funds the contract and sets a policy. The agent holds its own key and can call `pay`, nothing else.

| Rule | What happens |
|---|---|
| Seller allowlist | The agent can only pay sellers the owner allowed |
| Per-payment cap | Anything above the cap is refused |
| Daily budget | Spending resets every UTC day; going over is refused |
| Approval threshold | Payments above it are parked as a request; no money moves until the owner approves |
| Pause switch | The owner can freeze the agent instantly |
| Withdraw | The owner can take funds back at any time |

The agent side follows the **HTTP 402 "payment required"** pattern (x402 style): a seller answers 402 with a price quote, the agent pays through the contract, then retries with the transaction hash in an `x-payment-tx` header. The seller checks the hash on chain before serving.

## How it fits together

```
 seller API ──402 quote──▶  agent (Node, holds agent key)
     ▲                          │ pay(merchant, amount, memo)
     │ x-payment-tx             ▼
     └──── verifies tx ◀── AgentAllowance contract (Soroban) ──▶ XLM token (SAC)
                                ▲
              owner: approve / reject / set_policy / pause / withdraw
                                ▲
                     dashboard (React, phone + laptop)
```

- `contracts/allowance`: the Soroban contract (Rust, soroban-sdk 30)
- `agent/`: paying agent, a demo seller server, and the 402 flow (`@stellar/stellar-sdk` 17)
- `dashboard/`: React app. Demo mode runs the same rules locally; live mode reads any deployed contract on testnet (balance, policy, pending requests, activity from contract events), exports activity to Excel and PDF
- `scripts/`: one-command testnet deploy and end-to-end demo

## Run it

Requirements: Rust with `wasm32v1-none`, Stellar CLI v30+, Node 22.

```bash
# 1. Tests
cargo test                          # 12 contract tests
(cd agent && npm install && npm test)          # 5 agent tests
(cd dashboard && npm install && npm test)      # policy mirror tests

# 2. Deploy to testnet (creates and funds owner, agent, merchant keys)
./scripts/deploy.sh                 # writes deployment.json

# 3. End-to-end demo
./scripts/demo.sh
#   /weather 0.1 XLM        -> paid
#   /premium-report 3 XLM   -> waits for approval, owner approves
#   /huge-dataset 90 XLM    -> refused (over the per-payment cap)

# 4. Dashboard
(cd dashboard && npm run dev)       # paste the contract ID from deployment.json
```

## Contract interface

Owner: `init`, `deposit`, `approve`, `reject`, `set_policy`, `allow_merchant`, `set_agent`, `set_paused`, `withdraw`
Agent: `pay(merchant, amount, memo) -> Paid(amount) | PendingApproval(id)`
Read: `policy`, `owner_of`, `agent`, `is_paused`, `is_allowed`, `spent_today`, `remaining_today`, `request`, `balance`

Errors are typed (`MerchantNotAllowed`, `OverPerCallCap`, `OverDailyBudget`, `Paused`, ...), and every action emits an event so any front end or indexer can rebuild the history.

## Testnet deployment

Deployed on Stellar testnet on 17 December 2026 with `scripts/deploy.sh`, then exercised end to end with `scripts/demo.sh`.

| | |
|---|---|
| Contract ID | [`CBQXR7GBTMOL4CGU54KLVZMOFIJN3RFAWGF3S4CLUC35XIT26P3WQSV3`](https://stellar.expert/explorer/testnet/contract/CBQXR7GBTMOL4CGU54KLVZMOFIJN3RFAWGF3S4CLUC35XIT26P3WQSV3) |
| Native XLM token (SAC) | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |
| Owner | `GCTBFG7KFDZFO2OR5MS5RK6V5ZX3NHOCHWTA7DWHWZCW3AYDR3AFYNKL` |
| Agent | `GAY62SFD45NWU35C5L3JT3CH4Y6FUPQFH4Y3ED7SM5NAFI5OYG5ZJLWZ` |
| Merchant | `GDHDA6HVOROEWYLPCHW3FV4AW33MXNFZA5ZF6QVQAIDADRNM5ZBBUURT` |
| Policy | per-call cap 5 XLM, daily budget 10 XLM, owner approval above 2 XLM |

Setup transactions:

| Step | Transaction |
|---|---|
| Upload contract code | [`c69ab68ac3…`](https://stellar.expert/explorer/testnet/tx/c69ab68ac3cbc5a7a3baf1c8129b1deef98734400be0c1a32a2dff469ab15a7b) |
| Deploy contract | [`749db7c76a…`](https://stellar.expert/explorer/testnet/tx/749db7c76a211308c5a93dcdf3fd4a1701f3001c90fe10eaba0ee7efde4c22de) |
| `init` (owner, agent, token, policy) | [`340062ba1e…`](https://stellar.expert/explorer/testnet/tx/340062ba1e8f06a182369d687e17d92ed3e14e4f6c53a95974846f980a5f80de) |
| `deposit` 50 XLM | [`8a402305d8…`](https://stellar.expert/explorer/testnet/tx/8a402305d84d8da5d192c98321663929f38f6ea43f26b9f682c1ed5fa28cbe41) |
| `allow_merchant` | [`7a45c3cbdb…`](https://stellar.expert/explorer/testnet/tx/7a45c3cbdb409e64e992d3392be3d6df82bd56124dcac6643fc49d8467963e1f) |

Demo run (agent buying from the x402-style test seller):

| Request | Price | Result | Transaction |
|---|---|---|---|
| `/weather` | 0.1 XLM | 402, agent paid through the contract, data returned | [`903831ebdb…`](https://stellar.expert/explorer/testnet/tx/903831ebdb2f9c995646e1c4a49624ed767d27b92367a94c1a1f7d5302e96047) |
| `/weather` again | 0.1 XLM | paid, data returned | [`57dda204c8…`](https://stellar.expert/explorer/testnet/tx/57dda204c87fd3eeefff034c7f3b85e9bbc60803eb4ceaf0fbfa00095bb4c706) |
| `/premium-report` | 3 XLM | over the 2 XLM threshold, so request #1 waits for the owner | none |
| `/huge-dataset` | 90 XLM | refused on chain with `OverPerCallCap` | none |
| Owner approves request #1 | 3 XLM | `approved` event, 3 XLM moved from the contract to the merchant | [`a54d624f1f…`](https://stellar.expert/explorer/testnet/tx/a54d624f1fe15d035d78ba3a509ee0f010a13629451ad074650d737320fb1acb) |

After the run, `spent_today` reads `32000000` stroops (3.2 XLM), matching 0.1 + 0.1 + 3 XLM. Paste the contract ID into the dashboard's live mode to see the same history.

## Why Stellar

Fees are a fraction of a cent and settlement takes seconds, which is what small, frequent machine-to-machine payments need. Soroban's auth model lets the owner and the agent hold separate keys with separate powers on one contract.

## Licence

MIT
