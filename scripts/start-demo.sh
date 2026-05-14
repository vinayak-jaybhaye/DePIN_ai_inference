#!/bin/bash
# DePIN AI Inference Network — Demo Launcher
# Start relay, worker, and frontend

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
PIDS=()
VENV_DIR="$PROJECT_DIR/.venv"

cleanup() {
  echo ""
  echo "[DEMO] Shutting down…"
  for pid in "${PIDS[@]}"; do
    kill "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null
  echo "[DEMO] All processes stopped."
  exit 0
}

trap cleanup SIGINT SIGTERM

echo "═══════════════════════════════════════════════════════════"
echo "  DePIN AI Inference Network — Demo"
echo "═══════════════════════════════════════════════════════════"

# 0. Setup Python venv 
if [ ! -d "$VENV_DIR" ]; then
  echo "[0] Creating Python virtual environment…"
  python3 -m venv "$VENV_DIR"
  source "$VENV_DIR/bin/activate"
  pip install -q fastapi uvicorn websockets python-dotenv web3 eth-account httpx cryptography
else
  source "$VENV_DIR/bin/activate"
fi
PYTHON="$VENV_DIR/bin/python3"

# 1. Check Ollama 
echo ""
echo "[1/6] Checking Ollama…"
if command -v ollama &>/dev/null; then
  if ollama list 2>/dev/null | grep -qE "qwen2|tinyllama|llama"; then
    echo "  ✓ Ollama running with model available"
  else
    echo "  ⚠ Ollama installed but no model found."
    echo "  Run: ollama pull qwen2.5:3b"
  fi
else
  echo "  ⚠ Ollama not found. Install from https://ollama.ai"
  echo "  Worker will start but inference requests will fail."
fi

# 2. Start Hardhat local node 
echo ""
echo "[2/6] Starting Hardhat local node…"
cd "$PROJECT_DIR/contracts"
# Ensure we always start from a clean in-memory chain.
pkill -f "[h]ardhat node" 2>/dev/null || true
if command -v lsof >/dev/null 2>&1; then
  PORT_PIDS=$(lsof -ti:8545 2>/dev/null || true)
  if [ -n "$PORT_PIDS" ]; then
    echo "  • Clearing existing process(es) on :8545"
    kill $PORT_PIDS 2>/dev/null || true
    sleep 1
    kill -9 $PORT_PIDS 2>/dev/null || true
  fi
fi
npx hardhat node &>/dev/null &
PIDS+=($!)
sleep 3
echo "  ✓ Hardhat node on http://127.0.0.1:8545"

# 3. Deploy contracts 
echo ""
echo "[3/6] Deploying contracts…"
cd "$PROJECT_DIR/contracts"
DEPLOY_OUTPUT=$(npx hardhat run scripts/deploy.ts --network localhost 2>&1)
echo "$DEPLOY_OUTPUT" | tail -5

# Extract addresses from deployed-addresses.json
ESCROW=""
REGISTRY=""
if [ -f "$PROJECT_DIR/deployed-addresses.json" ]; then
  ESCROW=$(cat "$PROJECT_DIR/deployed-addresses.json" | grep -o '"EscrowManager": "[^"]*"' | cut -d'"' -f4)
  REGISTRY=$(cat "$PROJECT_DIR/deployed-addresses.json" | grep -o '"WorkerRegistry": "[^"]*"' | cut -d'"' -f4)
  echo "  ✓ EscrowManager: $ESCROW"
  echo "  ✓ WorkerRegistry: $REGISTRY"

  # Update frontend .env
  cat > "$PROJECT_DIR/frontend/.env" << EOF
VITE_RELAY_URL=http://localhost:8001
VITE_RPC_URL=http://127.0.0.1:8545
VITE_CHAIN_ID=31337
VITE_CHAIN_NAME=Hardhat Local
VITE_NATIVE_TOKEN_NAME=ETH
VITE_NATIVE_TOKEN_SYMBOL=ETH
VITE_BLOCK_EXPLORER_URL=
VITE_RELAY_FEE_ADDRESS=0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC
VITE_ESCROW_CONTRACT=$ESCROW
VITE_REGISTRY_CONTRACT=$REGISTRY
EOF
fi

# 4. Start relay 
echo ""
echo "[4/6] Starting relay node…"
cd "$PROJECT_DIR/relay"
$PYTHON relay.py &
PIDS+=($!)
sleep 2
echo "  ✓ Relay on http://localhost:8001"

# 5. Start worker
echo ""
echo "[5/6] Starting worker node…"
cd "$PROJECT_DIR/worker"

# Auto-generate worker env if not exists
if [ ! -f .env ]; then
  cp .env.example .env
  # Use Hardhat account #2 private key
  sed -i "s/WORKER_PRIVATE_KEY=/WORKER_PRIVATE_KEY=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d/" .env
  sed -i "s/RELAY_FEE_ADDRESS=.*/RELAY_FEE_ADDRESS=0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC/" .env
  sed -i "s|RPC_URL=.*|RPC_URL=http://127.0.0.1:8545|" .env
  sed -i "s/CHAIN_ID=.*/CHAIN_ID=31337/" .env
  [ -n "$ESCROW" ] && sed -i "s/ESCROW_CONTRACT=/ESCROW_CONTRACT=$ESCROW/" .env
  [ -n "$REGISTRY" ] && sed -i "s/REGISTRY_CONTRACT=/REGISTRY_CONTRACT=$REGISTRY/" .env
fi

$PYTHON worker.py &
PIDS+=($!)
sleep 2
echo "  ✓ Worker started"

# 6. Start frontend
echo ""
echo "[6/6] Starting frontend…"
cd "$PROJECT_DIR/frontend"
npm run dev &
PIDS+=($!)
sleep 2

echo ""
echo "═══════════════════════════════════════════════════════════"
echo "  Demo running!"
echo ""
echo "  Frontend:  http://localhost:5173"
echo "  Relay:     http://localhost:8001/status"
echo "  Worker:    http://localhost:8002/status"
echo "  RPC:       http://127.0.0.1:8545"
echo ""
echo "  Press Ctrl+C to stop all processes"
echo "═══════════════════════════════════════════════════════════"
echo ""
echo "PIDs: ${PIDS[*]}"

# Wait forever
wait
