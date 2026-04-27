# DePIN AI Inference Network — Demo Guide

## Step-by-Step Presentation Guide

### Prerequisites Checklist

| Tool | Version | Check Command |
|------|---------|---------------|
| Node.js | 18+ | `node --version` |
| Python | 3.11+ | `python3 --version` |
| Ollama | latest | `ollama --version` |
| MetaMask | (optional) | Browser extension |

### Setup (One-Time)

```bash
# 1. Install Node dependencies
cd depin-inference/contracts && npm install
cd ../sdk && npm install
cd ../frontend && npm install

# 2. Install Python dependencies
cd ../relay && pip install -r requirements.txt
cd ../worker && pip install -r requirements.txt

# 3. Pull a small AI model
ollama pull tinyllama
```

### Running the Demo

```bash
# Option 1: One-command launcher
./scripts/start-demo.sh

# Option 2: Start components manually (separate terminals)
# Terminal 1: Hardhat node
cd contracts && npx hardhat node

# Terminal 2: Deploy contracts
cd contracts && npx hardhat run scripts/deploy.ts --network localhost

# Terminal 3: Relay
cd relay && python relay.py

# Terminal 4: Worker
cd worker && python worker.py

# Terminal 5: Frontend
cd frontend && npm run dev
```

### Demo Flow

#### 1. Open the App
Navigate to **http://localhost:5173** — you'll see the three-panel interface.

**Talking point:** *"This is our decentralized inference network dashboard. On the left is the network status, center is the chat, right is the payment tracker."*

#### 2. Deposit Escrow
Click **"Deposit 0.01 ETH"** in the left panel.

**Talking point:** *"Users pre-fund an on-chain escrow smart contract. This ETH is locked until either the user withdraws it or a worker settles a completed session."*

#### 3. Send a Prompt
Type something like *"Explain what blockchain is in 3 sentences"* and press Send.

**Talking point:** *"The prompt is encrypted using X25519 ECDH key exchange with AES-256-GCM, then sent through our relay node to the GPU worker. The relay cannot read the content — it just forwards encrypted bytes."*

#### 4. Watch Tokens Stream
Observe the AI response appearing token by token in the chat.

**Talking point:** *"The GPU worker runs the model via Ollama and streams tokens back through the relay. Watch the right panel — the payment tracker updates in real-time."*

#### 5. Observe Payment Channel
Watch the right panel:
- **Session Cost** increases with each token
- **Proofs signed** increments every 10 tokens
- Payment channel steps progress

**Talking point:** *"Every 10 tokens, the SDK signs a new EIP-191 payment proof. This is an off-chain micro-payment — no gas fees until settlement. The worker holds the latest proof as a guarantee."*

#### 6. Settle On-Chain
After generation completes, click **"⛓ Settle On-Chain"**.

**Talking point:** *"The worker submits the final payment proof to our EscrowManager smart contract. The contract verifies the user's ECDSA signature, deducts from escrow, and splits payment: 99% to worker, 1% to relay."*

### Architecture Talking Points

1. **No single point of failure** — workers connect outbound to relays; no port forwarding needed
2. **End-to-end encryption** — relay is a blind courier, cannot read prompts or responses
3. **Economic security** — workers stake ETH to register; users lock funds in escrow
4. **Off-chain scaling** — payment channel signs proofs per-token-batch, settles once on-chain
5. **Censorship resistance** — any GPU owner can be a worker; any relay can route traffic
