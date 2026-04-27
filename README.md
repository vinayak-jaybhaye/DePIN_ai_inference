# DePIN AI Inference Network

A decentralized peer-to-peer network for AI inference where users send prompts through relay nodes to GPU workers, with payments handled via cryptographic off-chain payment channels settled on an EVM smart contract.

## Architecture

```
┌─────────────┐     ┌──────────────┐     ┌──────────────┐     ┌─────────┐
│   Frontend   │────▶│  Relay Node  │────▶│  GPU Worker   │────▶│ Ollama  │
│   (React)    │◀────│  (FastAPI)   │◀────│   (Python)    │◀────│  (LLM)  │
└─────────────┘     └──────────────┘     └──────────────┘     └─────────┘
       │                                        │
       │              ┌──────────────┐          │
       └─────────────▶│  Hardhat/EVM │◀─────────┘
                      │  Smart Contracts      │
                      │ (Escrow + Registry)   │
                      └──────────────┘
```

**Data flow:** User prompt → SDK encrypts (X25519 + AES-256-GCM) → relay forwards encrypted bytes → worker decrypts → Ollama generates → tokens stream back → payment proofs signed per batch → final settlement on-chain.

## Quick Start

```bash
# 1. Clone & install
cd depin-inference
cd contracts && npm install
cd ../sdk && npm install
cd ../frontend && npm install

# 2. Install Python deps
cd ../relay && pip install -r requirements.txt
cd ../worker && pip install -r requirements.txt

# 3. Pull AI model
ollama pull tinyllama

# 4. Launch everything
./scripts/start-demo.sh

# 5. Open http://localhost:5173
```

## How It Works

**Smart Contracts** — Two Solidity contracts on EVM: `EscrowManager` locks user ETH and settles payment proofs; `WorkerRegistry` tracks staked GPU workers with their models and pricing.

**Relay Node** — A FastAPI WebSocket server that acts as a blind courier. It tunnels encrypted bytes between clients and workers without reading content. Workers connect outbound, eliminating NAT traversal issues.

**GPU Worker** — Connects to the relay, receives encrypted inference requests, verifies EIP-191 payment signatures, checks on-chain escrow balances, decrypts prompts using X25519 ECDH, and streams tokens from Ollama back through the relay.

**Client SDK** — TypeScript library that discovers workers, encrypts prompts, manages WebSocket connections, and signs incremental payment proofs. Every 10 tokens, a new signed proof is sent to the worker.

**Frontend** — React three-panel UI showing network status, streaming chat, and live payment tracking with on-chain settlement.

## Component Overview

| Component | Language | Port | Purpose |
|-----------|----------|------|---------|
| Contracts | Solidity | — | Escrow + worker registry on-chain |
| Relay | Python | 8001 | WebSocket message relay |
| Worker | Python | 8002 | AI inference + payment verification |
| SDK | TypeScript | — | Client library for encryption + payments |
| Frontend | React/TS | 5173 | Demo web interface |
| Hardhat | TypeScript | 8545 | Local EVM node |

## Security Model

| Attack | Mitigation |
|--------|------------|
| **Replay payment** | `sessionId` marked as settled in contract mapping; cannot reuse |
| **Forged payment proof** | ECDSA signature verification recovers signer; must match user |
| **Worker impersonation** | Workers stake ETH on-chain; verified before selection |
| **Prompt eavesdropping** | X25519 ECDH + AES-256-GCM encryption; relay sees only ciphertext |
| **Reentrancy** | OpenZeppelin `ReentrancyGuard` on all state-changing functions |
| **Overpayment** | Contract checks `amount <= userEscrow[user]` before transfer |
| **Worker DoS** | Load shedding: max concurrent sessions enforced at worker level |

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Blockchain | Solidity 0.8.27, Hardhat, ethers.js v6 |
| Relay | Python 3.11+, FastAPI, WebSockets |
| Worker | Python 3.11+, Ollama, web3.py, cryptography |
| SDK | TypeScript, Node.js crypto, ethers.js v6 |
| Frontend | React 19, Vite 6, Tailwind CSS |
| AI Runtime | Ollama (tinyllama / llama3.2) |

## College Project Scope

This is a working demonstration. Honest notes on simplifications:

1. **Discovery** — Uses relay HTTP endpoint instead of libp2p DHT
2. **NAT traversal** — All on localhost; no real CGNAT bypass
3. **Reputation** — No DHT score; only on-chain stake check
4. **Disputes** — No fraud proof system; just slashing placeholder
5. **Model verification** — Trusts worker's declared model name
6. **Relay redundancy** — Single relay; no failover
7. **Token standard** — Native ETH; not ERC-20
8. **Session timeout** — No automatic escrow expiry

## Project Structure

```
depin-inference/
├── contracts/           # Solidity smart contracts + Hardhat
├── relay/               # Python relay node (FastAPI)
├── worker/              # Python GPU worker node
├── sdk/                 # TypeScript client SDK
├── frontend/            # React demo UI (Vite + Tailwind)
├── scripts/             # Deploy, fund, and demo scripts
├── demo/                # Demo presentation guide
└── deployed-addresses.json  # Contract addresses (auto-generated)
```

## License

MIT — Built for college mini project demonstration.
