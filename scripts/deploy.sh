#!/usr/bin/env bash
# Deploys Agent Allowance to Stellar TESTNET and writes deployment.json.
# Needs: stellar CLI v30+, Rust with the wasm32v1-none target. Testnet only: these keys hold free test XLM.
set -euo pipefail
cd "$(dirname "$0")/.."
NET=testnet

for who in owner agent merchant; do
  if ! stellar keys address "$who" >/dev/null 2>&1; then
    stellar keys generate "$who" --network "$NET" --fund
  else
    stellar keys fund "$who" --network "$NET" >/dev/null 2>&1 || true
  fi
done
OWNER=$(stellar keys address owner)
AGENT=$(stellar keys address agent)
MERCHANT=$(stellar keys address merchant)

stellar contract build
WASM=target/wasm32v1-none/release/agent_allowance.wasm

# The native XLM token as a Stellar Asset Contract (deploy it if it isn't yet).
XLM=$(stellar contract id asset --asset native --network "$NET")
stellar contract asset deploy --asset native --source owner --network "$NET" >/dev/null 2>&1 || true

CONTRACT=$(stellar contract deploy --wasm "$WASM" --source owner --network "$NET" --alias agent_allowance)
echo "Contract: $CONTRACT"

# Limits: 10 XLM a day, 5 XLM most per payment, anything over 2 XLM waits for the owner.
stellar contract invoke --id "$CONTRACT" --source owner --network "$NET" -- init \
  --owner "$OWNER" --agent "$AGENT" --token "$XLM" \
  --policy '{"daily_limit":"100000000","per_call_cap":"50000000","approval_threshold":"20000000"}'
stellar contract invoke --id "$CONTRACT" --source owner --network "$NET" -- deposit --from "$OWNER" --amount 500000000
stellar contract invoke --id "$CONTRACT" --source owner --network "$NET" -- allow_merchant --merchant "$MERCHANT" --allowed true

cat > deployment.json <<JSON
{
  "network": "$NET",
  "contractId": "$CONTRACT",
  "xlmToken": "$XLM",
  "owner": "$OWNER",
  "agent": "$AGENT",
  "merchant": "$MERCHANT",
  "explorer": "https://stellar.expert/explorer/testnet/contract/$CONTRACT"
}
JSON
echo "Done. See deployment.json, then run scripts/demo.sh"
