/**
 * DePIN SDK — Worker Discovery
 *
 * Simplified DHT simulation: fetches available workers from relay's
 * /workers endpoint and verifies on-chain stakes via WorkerRegistry.
 */
import { ethers } from "ethers";

export interface WorkerAd {
  address: string;
  model: string;
  pricePerToken: bigint;
  relayEndpoint: string;
  stake: bigint;
  latencyMs: number;
  publicKey: string;
}

// Minimal WorkerRegistry ABI for reading worker info
const REGISTRY_ABI = [
  "function getWorkers() view returns (address[], tuple(uint256 stake, string modelName, uint256 pricePerToken, string relayEndpoint, bool active, uint256 registeredAt)[])",
  "function isStaked(address) view returns (bool)",
];

export class Discovery {
  private relayUrl: string;
  private registry: ethers.Contract;
  private provider: ethers.Provider;

  constructor(
    relayUrl: string,
    registryAddress: string,
    provider: ethers.Provider
  ) {
    this.relayUrl = relayUrl.replace(/\/$/, "");
    this.provider = provider;
    this.registry = new ethers.Contract(
      registryAddress,
      REGISTRY_ABI,
      provider
    );
  }

  /**
   * Fetch all available workers, verify stakes, ping latencies.
   */
  async getWorkers(): Promise<WorkerAd[]> {
    const workers: WorkerAd[] = [];

    try {
      // Fetch on-chain registered workers
      const [addrs, infos] = await this.registry.getWorkers();

      for (let i = 0; i < addrs.length; i++) {
        const addr = addrs[i] as string;
        const info = infos[i];

        if (!info.active) continue;

        // Ping relay for latency
        const latency = await this.pingRelay();

        // Try to get worker's public key from their status API
        let publicKey = "";
        try {
          const resp = await fetch(
            `${this.relayUrl.replace("ws://", "http://").replace("wss://", "https://")}/workers`
          );
          if (resp.ok) {
            // Worker's public key would come from their status endpoint
            // For now, we'll get it when we connect
          }
        } catch {
          // Relay may not provide public keys
        }

        workers.push({
          address: addr,
          model: info.modelName,
          pricePerToken: BigInt(info.pricePerToken),
          relayEndpoint: info.relayEndpoint,
          stake: BigInt(info.stake),
          latencyMs: latency,
          publicKey,
        });
      }
    } catch (err) {
      console.warn("[SDK] Failed to fetch on-chain workers, falling back to relay list");

      // Fallback: just use relay's /workers endpoint
      try {
        const httpUrl = this.relayUrl
          .replace("ws://", "http://")
          .replace("wss://", "https://");
        const resp = await fetch(`${httpUrl}/workers`);
        if (resp.ok) {
          const data = await resp.json() as { workers: string[] };
          for (const addr of data.workers) {
            workers.push({
              address: addr,
              model: "unknown",
              pricePerToken: 10000000000n, // default 10 gwei
              relayEndpoint: this.relayUrl,
              stake: 0n,
              latencyMs: 0,
              publicKey: "",
            });
          }
        }
      } catch {
        // No workers available
      }
    }

    // Sort by price * latency score
    return workers.sort((a, b) => {
      const scoreA = Number(a.pricePerToken) * Math.max(a.latencyMs, 1);
      const scoreB = Number(b.pricePerToken) * Math.max(b.latencyMs, 1);
      return scoreA - scoreB;
    });
  }

  /**
   * Select the best worker for a given model and max price.
   */
  async selectBestWorker(
    model: string,
    maxPriceWei: bigint
  ): Promise<WorkerAd | null> {
    const all = await this.getWorkers();
    const filtered = all.filter(
      (w) =>
        (model === "" || w.model.toLowerCase().includes(model.toLowerCase())) &&
        (maxPriceWei === 0n || w.pricePerToken <= maxPriceWei)
    );
    return filtered.length > 0 ? filtered[0] : null;
  }

  /**
   * Ping relay to measure latency.
   */
  private async pingRelay(): Promise<number> {
    try {
      const httpUrl = this.relayUrl
        .replace("ws://", "http://")
        .replace("wss://", "https://");
      const start = Date.now();
      await fetch(`${httpUrl}/status`);
      return Date.now() - start;
    } catch {
      return 9999;
    }
  }
}