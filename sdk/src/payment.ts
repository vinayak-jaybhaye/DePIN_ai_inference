/**
 * DePIN SDK — Payment Channel
 *
 * Manages incremental off-chain payment proofs for streaming inference.
 * Each token batch increments the amount and generates a new signed proof.
 */
import { ethers } from "ethers";
import { signPaymentProof } from "./crypto";

export interface PaymentProof {
  sessionId: string;
  workerAddress: string;
  relayAddress: string;
  amountWei: string; // string for JSON serialization of bigint
  userAddress: string;
  signature: string;
}

export class PaymentChannel {
  private readonly sessionId: string;
  private readonly workerAddress: string;
  private readonly relayAddress: string;
  private readonly userPrivateKey: string;
  private readonly userAddress: string;
  private readonly pricePerToken: bigint;
  private readonly chainId: bigint;
  private currentAmountWei: bigint = 0n;
  private tokenCount: number = 0;
  private proofCount: number = 0;

  constructor(
    workerAddress: string,
    relayAddress: string,
    pricePerToken: bigint,
    chainId: bigint,
    privateKey: string
  ) {
    this.sessionId = ethers.keccak256(ethers.randomBytes(32));
    this.workerAddress = workerAddress;
    this.relayAddress = relayAddress;
    this.pricePerToken = pricePerToken;
    this.chainId = chainId;
    this.userPrivateKey = privateKey;
    this.userAddress = new ethers.Wallet(privateKey).address;
  }

  /**
   * Increment token count and generate new signed payment proof.
   */
  incrementAndSign(newTokens: number): PaymentProof {
    this.tokenCount += newTokens;
    this.currentAmountWei = BigInt(this.tokenCount) * this.pricePerToken;

    const signature = signPaymentProof(
      this.workerAddress,
      this.relayAddress,
      this.currentAmountWei,
      this.sessionId,
      this.chainId,
      this.userPrivateKey
    );

    this.proofCount++;

    return {
      sessionId: this.sessionId,
      workerAddress: this.workerAddress,
      relayAddress: this.relayAddress,
      amountWei: this.currentAmountWei.toString(),
      userAddress: this.userAddress,
      signature,
    };
  }

  /** Get the latest signed proof. */
  getLatestProof(): PaymentProof {
    const signature = signPaymentProof(
      this.workerAddress,
      this.relayAddress,
      this.currentAmountWei,
      this.sessionId,
      this.chainId,
      this.userPrivateKey
    );

    return {
      sessionId: this.sessionId,
      workerAddress: this.workerAddress,
      relayAddress: this.relayAddress,
      amountWei: this.currentAmountWei.toString(),
      userAddress: this.userAddress,
      signature,
    };
  }

  /** Get the session ID. */
  getSessionId(): string {
    return this.sessionId;
  }

  /** Get total cost so far. */
  getTotalCost(): bigint {
    return this.currentAmountWei;
  }

  /** Get total tokens counted. */
  getTokenCount(): number {
    return this.tokenCount;
  }

  /** Get number of signed payment proofs generated. */
  getProofCount(): number {
    return this.proofCount;
  }
}
