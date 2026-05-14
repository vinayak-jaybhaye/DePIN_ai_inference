const X25519_ALGO = { name: "X25519" } as AlgorithmIdentifier;
const HKDF_SALT = new TextEncoder().encode("depin-v1");

export interface SessionCryptoContext {
  privateKey: CryptoKey;
  publicKeyHex: string;
}

function ensureWebCrypto(): void {
  if (!globalThis.crypto?.subtle) {
    throw new Error("Web Crypto API unavailable in this browser");
  }
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength
  ) as ArrayBuffer;
}

function hexToBytes(hex: string): Uint8Array {
  const normalized = hex.trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(normalized) || normalized.length % 2 !== 0) {
    throw new Error("Invalid hex value");
  }
  const out = new Uint8Array(normalized.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(normalized.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function importX25519PublicKey(pubHex: string): Promise<CryptoKey> {
  const raw = hexToBytes(pubHex);
  if (raw.length !== 32) {
    throw new Error("X25519 public key must be 32 bytes");
  }
  return crypto.subtle.importKey(
    "raw",
    toArrayBuffer(raw),
    X25519_ALGO,
    false,
    []
  );
}

async function deriveAesKey(
  privateKey: CryptoKey,
  peerPublicKey: CryptoKey
): Promise<CryptoKey> {
  const sharedBits = await crypto.subtle.deriveBits(
    { name: "X25519", public: peerPublicKey } as unknown as AlgorithmIdentifier,
    privateKey,
    256
  );
  const sharedSecret = new Uint8Array(sharedBits);
  const hkdfBase = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(sharedSecret),
    "HKDF",
    false,
    ["deriveKey"]
  );

  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: HKDF_SALT,
      info: new Uint8Array(0),
    },
    hkdfBase,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

function randomIv(): Uint8Array {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  return iv;
}

export async function createSessionCryptoContext(): Promise<SessionCryptoContext> {
  ensureWebCrypto();
  const kp = (await crypto.subtle.generateKey(X25519_ALGO, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const publicRaw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));

  return {
    privateKey: kp.privateKey,
    publicKeyHex: bytesToHex(publicRaw),
  };
}

export async function encryptPromptForWorker(
  plaintext: string,
  workerPublicKeyHex: string,
  session: SessionCryptoContext
): Promise<string> {
  ensureWebCrypto();
  const workerPublicKey = await importX25519PublicKey(workerPublicKeyHex);
  const aesKey = await deriveAesKey(session.privateKey, workerPublicKey);
  const iv = randomIv();

  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv) },
    aesKey,
    new TextEncoder().encode(plaintext)
  );

  return `${session.publicKeyHex}:${bytesToHex(iv)}:${bytesToHex(new Uint8Array(encrypted))}`;
}

export async function decryptWorkerMessage(
  encryptedStr: string,
  session: SessionCryptoContext
): Promise<string> {
  ensureWebCrypto();
  const parts = encryptedStr.split(":");
  if (parts.length !== 3) {
    throw new Error("Invalid encrypted payload format");
  }

  const [senderPubHex, ivHex, ciphertextHex] = parts;
  const senderPub = await importX25519PublicKey(senderPubHex);
  const iv = hexToBytes(ivHex);
  const ciphertext = hexToBytes(ciphertextHex);
  const aesKey = await deriveAesKey(session.privateKey, senderPub);

  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv) },
    aesKey,
    toArrayBuffer(ciphertext)
  );
  return new TextDecoder().decode(decrypted);
}
