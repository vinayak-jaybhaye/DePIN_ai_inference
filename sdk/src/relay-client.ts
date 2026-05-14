/**
 * DePIN SDK — Relay Client
 *
 * WebSocket client connecting to the relay node for tunneled
 * communication with GPU workers.
 */
import WebSocket from "ws";
import { PaymentProof } from "./payment";

export interface RelayClientCallbacks {
  onToken: (token: string, count: number) => void;
  onDone: (totalTokens: number) => void;
  onError: (err: string) => void;
  decryptToken?: (encrypted: string) => string;
}

export class RelayClient {
  private ws: WebSocket | null = null;
  private callbacks: RelayClientCallbacks;
  private connected: boolean = false;

  constructor(callbacks: RelayClientCallbacks) {
    this.callbacks = callbacks;
  }

  /**
   * Connect to a worker through the relay.
   */
  async connect(
    relayUrl: string,
    workerAddress: string,
    sessionId: string
  ): Promise<void> {
    const wsUrl = relayUrl
      .replace("http://", "ws://")
      .replace("https://", "wss://");
    const url = `${wsUrl}/client/connect/${workerAddress}/${sessionId}`;

    return new Promise<void>((resolve, reject) => {
      this.ws = new WebSocket(url);

      const timeout = setTimeout(() => {
        reject(new Error("Connection timeout"));
        this.ws?.close();
      }, 10000);

      this.ws.on("open", () => {
        clearTimeout(timeout);
        this.connected = true;
        resolve();
      });

      this.ws.on("message", (raw: WebSocket.Data) => {
        try {
          const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
          switch (msg.type) {
            case "token": {
              const tokenCountRaw = msg.token_count;
              const tokenCount =
                typeof tokenCountRaw === "number"
                  ? tokenCountRaw
                  : Number(tokenCountRaw ?? 0);
              let token = "";

              if (typeof msg.content_enc === "string") {
                if (!this.callbacks.decryptToken) {
                  this.callbacks.onError("encrypted_token_received_without_decryptor");
                  break;
                }
                token = this.callbacks.decryptToken(msg.content_enc);
              } else if (typeof msg.content === "string") {
                token = msg.content;
              } else {
                this.callbacks.onError("token_payload_missing");
                break;
              }

              this.callbacks.onToken(token, tokenCount);
              break;
            }
            case "done": {
              const totalTokensRaw = msg.total_tokens;
              const totalTokens =
                typeof totalTokensRaw === "number"
                  ? totalTokensRaw
                  : Number(totalTokensRaw ?? 0);
              this.callbacks.onDone(totalTokens);
              break;
            }
            case "error":
              this.callbacks.onError(
                `${String(msg.code || "unknown")}: ${String(msg.message || "Unknown error")}`
              );
              break;
            default:
              break;
          }
        } catch {
          // Ignore non-JSON messages
        }
      });

      this.ws.on("error", (err: Error) => {
        clearTimeout(timeout);
        this.callbacks.onError(err.message);
        reject(err);
      });

      this.ws.on("close", () => {
        this.connected = false;
      });
    });
  }

  /**
   * Send an inference request to the connected worker.
   */
  async sendInferenceRequest(
    encryptedPrompt: string,
    paymentProof: PaymentProof,
    userPubkey: string
  ): Promise<void> {
    if (!this.ws || !this.connected) {
      throw new Error("Not connected to relay");
    }

    const msg = {
      type: "inference_request",
      session_id: paymentProof.sessionId,
      encrypted_prompt: encryptedPrompt,
      payment_proof: {
        amount_wei: paymentProof.amountWei,
        session_id: paymentProof.sessionId,
        user_address: paymentProof.userAddress,
        relay_address: paymentProof.relayAddress,
        signature: paymentProof.signature,
      },
      user_pubkey: userPubkey,
    };

    this.ws.send(JSON.stringify(msg));
  }

  /**
   * Send updated payment proof to worker.
   */
  async sendPaymentUpdate(proof: PaymentProof): Promise<void> {
    if (!this.ws || !this.connected) return;

    this.ws.send(
      JSON.stringify({
        type: "payment_update",
        session_id: proof.sessionId,
        payment_proof: {
          amount_wei: proof.amountWei,
          session_id: proof.sessionId,
          user_address: proof.userAddress,
          relay_address: proof.relayAddress,
          signature: proof.signature,
        },
      })
    );
  }

  /** Disconnect from relay. */
  disconnect(): void {
    this.ws?.close();
    this.ws = null;
    this.connected = false;
  }

  /** Check connection status. */
  isConnected(): boolean {
    return this.connected;
  }
}
