#!/usr/bin/env bash
# Runs the end-to-end demo on testnet: a seller asks for payment (HTTP 402), the agent pays
# through the contract, a large payment waits, the owner approves it.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f deployment.json ] || { echo "Run scripts/deploy.sh first."; exit 1; }
CONTRACT=$(node -p "require('./deployment.json').contractId")
MERCHANT=$(node -p "require('./deployment.json').merchant")

(cd agent && npm install --silent)
(cd agent && MERCHANT_ADDRESS="$MERCHANT" node merchant-server.mjs) & SELLER=$!
trap 'kill $SELLER 2>/dev/null || true' EXIT
sleep 2

(cd agent && AGENT_SECRET="$(stellar keys secret agent)" CONTRACT_ID="$CONTRACT" node agent.mjs)

echo; echo "Owner approves request 1 (the 3 XLM report):"
stellar contract invoke --id "$CONTRACT" --source owner --network testnet -- approve --id 1
stellar contract invoke --id "$CONTRACT" --source owner --network testnet --send=no -- spent_today
echo; echo "Contract on the explorer: https://stellar.expert/explorer/testnet/contract/$CONTRACT"
echo "Open the dashboard and paste $CONTRACT to see it live."
