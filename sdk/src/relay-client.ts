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
          const msg = JSON.parse(raw.toString());
          switch (msg.type) {
            case "token":
              this.callbacks.onToken(msg.content, msg.token_count);
              break;
            case "done":
              this.callbacks.onDone(msg.total_tokens);
              break;
            case "error":
              this.callbacks.onError(
                `${msg.code || "unknown"}: ${msg.message || "Unknown error"}`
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