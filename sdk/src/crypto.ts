/**
 * DePIN SDK — Cryptographic utilities
 *
 * X25519 ECDH + HKDF-SHA256 + AES-256-GCM for prompt encryption.
 * EIP-191 payment proof signing via ethers.js.
 */
import crypto from "crypto";
import { ethers } from "ethers";

// X25519 Key Generation

export interface SessionKeypair {
  privateKey: string; // hex
  publicKey: string; // hex
}

/**
 * Generate an X25519 keypair for a session.
 */
export function generateSessionKeypair(): SessionKeypair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("x25519", {
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "der" },
  });

  // Extract raw 32-byte keys from DER containers
  const rawPub = publicKey.subarray(-32);
  const rawPriv = privateKey.subarray(-32);

  return {
    publicKey: rawPub.toString("hex"),
    privateKey: rawPriv.toString("hex"),
  };
}

// ECDH + Encryption

/**
 * Derive a 32-byte AES key from X25519 shared secret.
 */
function deriveAESKey(sharedSecret: Buffer): Buffer {
  const key = crypto.hkdfSync(
    "sha256",
    sharedSecret,
    Buffer.from("depin-v1"),
    Buffer.alloc(0),
    32
  );
  return Buffer.isBuffer(key) ? key : Buffer.from(key);
}

/**
 * Encrypt a plaintext prompt for a worker using X25519 ECDH + AES-256-GCM.
 *
 * Output format: ephemeral_pubkey_hex:iv_hex:ciphertext_hex
 */
export function encryptForWorker(
  plaintext: string,
  workerPublicKeyHex: string
): string {
  // Generate ephemeral X25519 keypair
  const ephemeral = crypto.generateKeyPairSync("x25519", {
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "der" },
  });

  const ephPubRaw = ephemeral.publicKey.subarray(-32);

  // Import worker's public key
  const workerPubRaw = Buffer.from(workerPublicKeyHex, "hex");
  const workerPubKey = crypto.createPublicKey({
    key: Buffer.concat([
      // X25519 SPKI header
      Buffer.from("302a300506032b656e032100", "hex"),
      workerPubRaw,
    ]),
    format: "der",
    type: "spki",
  });

  // Import ephemeral private key
  const ephPrivKey = crypto.createPrivateKey({
    key: ephemeral.privateKey,
    format: "der",
    type: "pkcs8",
  });

  // ECDH shared secret
  const sharedSecret = crypto.diffieHellman({
    publicKey: workerPubKey,
    privateKey: ephPrivKey,
  });

  // Derive AES key
  const aesKeyBuf = deriveAESKey(sharedSecret);
  const aesKey = Buffer.from(aesKeyBuf);

  // AES-256-GCM encrypt
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", aesKey, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  const ciphertext = Buffer.concat([encrypted, authTag]);

  return `${ephPubRaw.toString("hex")}:${iv.toString("hex")}:${ciphertext.toString("hex")}`;
}

/**
 * Decrypt a response from a worker (if responses are encrypted).
 */
export function decryptFromWorker(
  encryptedStr: string,
  sessionPrivateKeyHex: string
): string {
  const [pubHex, ivHex, ctHex] = encryptedStr.split(":");
  const pubRaw = Buffer.from(pubHex, "hex");
  const iv = Buffer.from(ivHex, "hex");
  const ciphertext = Buffer.from(ctHex, "hex");

  // Import sender's public key
  const senderPubKey = crypto.createPublicKey({
    key: Buffer.concat([
      Buffer.from("302a300506032b656e032100", "hex"),
      pubRaw,
    ]),
    format: "der",
    type: "spki",
  });

  // Import our private key
  const privRaw = Buffer.from(sessionPrivateKeyHex, "hex");
  const privKey = crypto.createPrivateKey({
    key: Buffer.concat([
      Buffer.from("302e020100300506032b656e04220420", "hex"),
      privRaw,
    ]),
    format: "der",
    type: "pkcs8",
  });

  const shared = crypto.diffieHellman({
    publicKey: senderPubKey,
    privateKey: privKey,
  });

  const aesKeyBuf = deriveAESKey(shared);
  const aesKey = Buffer.from(aesKeyBuf);

  // Split ciphertext and auth tag (last 16 bytes)
  const ct = ciphertext.subarray(0, ciphertext.length - 16);
  const tag = ciphertext.subarray(ciphertext.length - 16);

  const decipher = crypto.createDecipheriv("aes-256-gcm", aesKey, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ct), decipher.final()]);
  return decrypted.toString("utf8");
}

// Payment Proof Signing

/**
 * Sign a payment proof using EIP-191 personal sign.
 */
export function signPaymentProof(
  workerAddress: string,
  relayAddress: string,
  amountWei: bigint,
  sessionId: string,
  chainId: bigint,
  privateKey: string
): string {
  const messageHash = ethers.solidityPackedKeccak256(
    ["address", "address", "uint256", "bytes32", "uint256"],
    [workerAddress, relayAddress, amountWei, sessionId, chainId]
  );
  const wallet = new ethers.Wallet(privateKey);
  // signMessageSync returns the signature synchronously
  return wallet.signMessageSync(ethers.getBytes(messageHash));
}
