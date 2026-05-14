# DePIN AI Inference Network

A decentralized AI inference demo where users send encrypted prompts through a relay to GPU workers, with payments settled on-chain through Solidity smart contracts.

## Overview

The system is split into five parts:

- Frontend: React + Vite demo UI for chat, network status, and escrow tracking
- Relay: FastAPI WebSocket blind courier that forwards ciphertext only
- Worker: Python inference node that decrypts prompts, calls Ollama, and streams encrypted output
- Contracts: Hardhat project with `EscrowManager` and `WorkerRegistry`
- SDK: TypeScript client for discovery, encryption, relay transport, and payment proofs

## Architecture

```text
┌─────────────┐     ┌──────────────┐     ┌──────────────┐     ┌─────────┐
│  Frontend   │────▶│   Relay      │────▶│   Worker     │────▶│ Ollama  │
│  (React)    │◀────│  (FastAPI)   │◀────│  (Python)    │◀────│  LLM    │
└─────────────┘     └──────────────┘     └──────────────┘     └─────────┘
       │                                        │
       └──────────────▶  Hardhat / EVM  ◀───────┘
                    Escrow + worker registry
```

Flow: user prompt → X25519/AES-GCM encryption → relay forwards ciphertext → worker decrypts and runs Ollama → worker encrypts streamed tokens back to the client → incremental payment proofs are signed and settled on-chain.

## Requirements

- Node.js 18+
- Python 3.11+
- Ollama installed locally
- MetaMask if you want to use the browser demo against Polygon Amoy

## Quick Start

```bash
git clone https://github.com/<your-org>/DePIN_ai_inference.git
cd DePIN_ai_inference

# Install JavaScript dependencies
cd contracts && npm install
cd ../sdk && npm install
cd ../frontend && npm install

# Set up Python environments
cd ../relay
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt

cd ../worker
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt

# Configure env files
cd ..
cp .env.example .env
cp worker/.env.example worker/.env
cp relay/.env.example relay/.env
cp frontend/.env.example frontend/.env

# Optional: download a local model
ollama pull qwen2.5:3b

# Run the full demo
./scripts/start-demo.sh
```

Open http://localhost:5173 after the launcher finishes.

## Environment

Use the provided templates and fill in only the values you need:

- Root: `.env.example` for blockchain and deployment settings
- Relay: `relay/.env.example` for relay capacity and port overrides
- Worker: `worker/.env.example` for wallet, RPC, contract, and Ollama settings
- Frontend: `frontend/.env.example` for Vite runtime values

The demo launcher can generate local `.env` files for you, but the examples are the source of truth for committed configuration.

## Run Components Separately

```bash
# Terminal 1: local chain
cd contracts && npx hardhat node

# Terminal 2: deploy contracts
cd contracts && npx hardhat run scripts/deploy.ts --network localhost

# Terminal 3: relay
cd relay && ./.venv/bin/python relay.py

# Terminal 4: worker
cd worker && ./.venv/bin/python worker.py

# Terminal 5: frontend
cd frontend && npm run dev
```

## Useful Commands

```bash
cd contracts && npm test        # Solidity tests
cd contracts && npm run lint    # Prettier check
cd frontend && npm run lint     # ESLint + Prettier
cd frontend && npm run build    # Production build
cd sdk && npm run build         # TypeScript SDK build
ruff check relay/ worker/       # Python linting
```

## Project Structure

```text
.
├── contracts/    Hardhat project and Solidity contracts
├── demo/         Presentation notes and walkthrough
├── frontend/     React/Vite demo application
├── relay/        FastAPI relay server
├── sdk/          TypeScript client SDK
├── scripts/      Local demo launcher and helpers
└── worker/       Python worker node
```

## Security Notes

- Relay never sees plaintext prompts or responses
- Workers authenticate requests with payment proofs and escrow checks
- Streamed tokens are encrypted end-to-end with a session key
- On-chain settlement prevents replaying the same session proof
- `ReentrancyGuard` protects mutable contract paths

## Demo Scope

This repository is intentionally scoped as a working demo, not a production network:

- Discovery uses the relay and on-chain registry instead of a DHT
- Workers are expected to run on localhost or a trusted test setup
- There is a single relay with no failover layer
- Fraud proofs, slashing automation, and attestation are simplified
- The settlement token is native POL on Polygon Amoy by default

## Documentation

- Demo guide: [DEMO_GUIDE.md](demo/DEMO_GUIDE.md)
- Polish summary: [POLISH_SUMMARY.md](POLISH_SUMMARY.md)
- License: [LICENSE](LICENSE)

## Contributing

Issues and PRs are welcome. Please include clear reproduction steps for bugs and keep changes focused.
