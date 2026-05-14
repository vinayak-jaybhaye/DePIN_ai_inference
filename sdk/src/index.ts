/**
 * DePIN SDK — Main Client
 *
 * Orchestrates discovery → encryption → relay connection →
 * streaming inference → incremental payments → settlement.
 */
import { ethers } from "ethers";
import {
  decryptFromWorker,
  encryptForWorker,
  generateSessionKeypair,
} from "./crypto";
import { PaymentChannel, PaymentProof } from "./payment";
import { RelayClient } from "./relay-client";
import { Discovery, WorkerAd } from "./discovery";

// Contract ABIs
const ESCROW_ABI = [
  "function deposit() payable",
  "function withdraw(uint256 amount)",
  "function settle(address user, address worker, address relay, uint256 amount, bytes32 sessionId, bytes userSignature)",
  "function getEscrow(address user) view returns (uint256)",
  "function verifyPaymentProof(address user, address worker, address relay, uint256 amount, bytes32 sessionId, bytes sig) view returns (bool)",
  "event Deposited(address indexed user, uint256 amount, uint256 newBalance)",
  "event Settled(bytes32 indexed sessionId, address indexed user, address indexed worker, address relay, uint256 amount)",
  "event Withdrawn(address indexed user, uint256 amount, uint256 remaining)",
];

const REGISTRY_ABI = [
  "function registerWorker(string model, uint256 pricePerToken, string relayEndpoint) payable",
  "function getWorkers() view returns (address[], tuple(uint256 stake, string modelName, uint256 pricePerToken, string relayEndpoint, bool active, uint256 registeredAt)[])",
  "function isStaked(address) view returns (bool)",
];

const DEFAULT_CHAIN_ID = 80002; // Polygon Amoy
const DEFAULT_RELAY_FEE_ADDRESS = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";

// Types
export interface DePINClientConfig {
  relayUrl: string;
  escrowContract: string;
  registryContract: string;
  rpcUrl: string;
  privateKey: string;
  chainId?: number;
  relayFeeAddress?: string;
}

export interface InferenceStats {
  sessionId: string;
  totalTokens: number;
  totalCostWei: bigint;
  workerAddress: string;
  proofsGenerated: number;
  durationMs: number;
}

export interface InferenceOptions {
  model?: string;
  maxPrice?: bigint;
  onToken?: (token: string) => void;
  onDone?: (stats: InferenceStats) => void;
}

// Client
export class DePINClient {
  private wallet: ethers.Wallet;
  private provider: ethers.Provider;
  private escrow: ethers.Contract;
  private registry: ethers.Contract;
  private discovery: Discovery;
  private relayUrl: string;
  private chainId: bigint;
  private relayFeeAddress: string;

  constructor(config: DePINClientConfig) {
    this.provider = new ethers.JsonRpcProvider(config.rpcUrl);
    this.wallet = new ethers.Wallet(config.privateKey, this.provider);
    this.relayUrl = config.relayUrl.replace(/\/$/, "");
    this.chainId = BigInt(config.chainId ?? DEFAULT_CHAIN_ID);
    this.relayFeeAddress = ethers.getAddress(
      config.relayFeeAddress ?? DEFAULT_RELAY_FEE_ADDRESS
    );

    this.escrow = new ethers.Contract(
      config.escrowContract,
      ESCROW_ABI,
      this.wallet
    );

    this.registry = new ethers.Contract(
      config.registryContract,
      REGISTRY_ABI,
      this.wallet
    );

    this.discovery = new Discovery(
      this.relayUrl,
      config.registryContract,
      this.provider
    );
  }

  /** Get the user's wallet address. */
  get address(): string {
    return this.wallet.address;
  }

  // Escrow

  /** Deposit native gas token into escrow. Returns tx hash. */
  async depositEscrow(amountNative: string): Promise<string> {
    const tx = await this.escrow.deposit({
      value: ethers.parseEther(amountNative),
    });
    const receipt = await tx.wait();
    return receipt.hash;
  }

  /** Get user's escrow balance in wei. */
  async getEscrowBalance(): Promise<bigint> {
    return this.escrow.getEscrow(this.wallet.address);
  }

  // Discovery

  /** Get all available workers. */
  async getWorkers(): Promise<WorkerAd[]> {
    return this.discovery.getWorkers();
  }

  // Inference

  /**
   * Run a complete inference request:
   * discover → connect → encrypt → send → stream → pay → return
   */
  async runInference(
    prompt: string,
    options: InferenceOptions = {}
  ): Promise<string> {
    const startTime = Date.now();

    // 1. Discover best worker
    const worker = await this.discovery.selectBestWorker(
      options.model ?? "",
      options.maxPrice ?? 0n
    );
    if (!worker) {
      throw new Error("No workers available matching criteria");
    }

    console.log(
      `[SDK] Selected worker ${worker.address.slice(0, 10)}… (${worker.model}, ${worker.pricePerToken} wei/token)`
    );

    // 2. Get worker's public key from their status API if not in ad
    let workerPubKey = worker.publicKey;
    if (!workerPubKey) {
      try {
        const resp = await fetch(`http://localhost:8002/status`);
        if (resp.ok) {
          const data = (await resp.json()) as { public_key?: string };
          workerPubKey = data.public_key ?? "";
        }
      } catch {
        console.warn("[SDK] Could not fetch worker public key");
      }
    }
    if (!workerPubKey) {
      throw new Error(
        "Worker public key unavailable. Cannot run end-to-end encrypted inference."
      );
    }

    // 3. Set up payment channel
    const payment = new PaymentChannel(
      worker.address,
      this.relayFeeAddress,
      worker.pricePerToken,
      this.chainId,
      this.wallet.privateKey
    );

    // Initial payment proof floor (1 token) for compatibility with workers
    // that reject zero-value proofs.
    const initialProof = payment.incrementAndSign(1);

    // 4. Generate session keypair for encryption
    const session = generateSessionKeypair();

    // 5. Encrypt prompt
    const encryptedPrompt = encryptForWorker(prompt, workerPubKey);

    // 6. Connect to worker via relay
    let fullResponse = "";
    let totalTokens = 0;
    let done = false;

    const relayClient = new RelayClient({
      decryptToken: (encrypted: string) =>
        decryptFromWorker(encrypted, session.privateKey),
      onToken: (token: string, count: number) => {
        fullResponse += token;
        totalTokens = count;
        options.onToken?.(token);

        // Sign new payment proof every 10 tokens (delta-based).
        if (count % 10 === 0 && count > payment.getTokenCount()) {
          const proof = payment.incrementAndSign(count - payment.getTokenCount());
          relayClient.sendPaymentUpdate(proof).catch(() => { });
        }
      },
      onDone: (tokens: number) => {
        totalTokens = tokens;
        done = true;
      },
      onError: (err: string) => {
        console.error(`[SDK] Error: ${err}`);
        done = true;
      },
    });

    const httpRelayUrl = this.relayUrl
      .replace("ws://", "http://")
      .replace("wss://", "https://");

    await relayClient.connect(
      httpRelayUrl,
      worker.address,
      payment.getSessionId()
    );

    // 7. Send request
    await relayClient.sendInferenceRequest(
      encryptedPrompt,
      initialProof,
      session.publicKey
    );

    // 8. Wait for completion (with timeout)
    const timeout = 120000; // 2 minutes
    const start = Date.now();
    while (!done && Date.now() - start < timeout) {
      await new Promise((r) => setTimeout(r, 100));
    }

    // 9. Final payment proof
    const targetTokens = Math.max(totalTokens, 1);
    const remainingTokens = targetTokens - payment.getTokenCount();
    let latestProof = payment.getLatestProof();
    if (remainingTokens > 0) {
      latestProof = payment.incrementAndSign(remainingTokens);
    }
    await relayClient.sendPaymentUpdate(latestProof);

    const stats: InferenceStats = {
      sessionId: payment.getSessionId(),
      totalTokens,
      totalCostWei: payment.getTotalCost(),
      workerAddress: worker.address,
      proofsGenerated: payment.getProofCount(),
      durationMs: Date.now() - startTime,
    };

    options.onDone?.(stats);

    relayClient.disconnect();

    console.log(
      `[SDK] Inference complete: ${totalTokens} tokens, cost ${ethers.formatEther(stats.totalCostWei)} POL`
    );

    return fullResponse;
  }

  // Settlement

  /** Settle a session on-chain. Returns tx hash. */
  async settleSession(
    sessionId: string,
    workerAddress: string,
    relayAddress: string,
    amountWei: bigint,
    signature: string
  ): Promise<string> {
    const tx = await this.escrow.settle(
      this.wallet.address,
      workerAddress,
      relayAddress,
      amountWei,
      sessionId,
      signature
    );
    const receipt = await tx.wait();
    return receipt.hash;
  }
}

// Re-exports
export { PaymentChannel, PaymentProof } from "./payment";
export { RelayClient } from "./relay-client";
export { Discovery, WorkerAd } from "./discovery";
export {
  decryptFromWorker,
  encryptForWorker,
  generateSessionKeypair,
  signPaymentProof,
} from "./crypto";
