"""
DePIN AI Inference Network — GPU Worker Node
=============================================
Connects outbound to a relay, registers itself, and handles AI inference
requests via Ollama. Verifies payment proofs on-chain before running inference.

Startup:
  1. Load keys from .env
  2. Connect to relay via WebSocket
  3. Listen for encrypted inference requests
  4. Stream tokens back through relay tunnel
"""

from __future__ import annotations

import asyncio
import json
import os
import time
from collections import deque
from datetime import UTC, datetime

import httpx
import uvicorn
import websockets
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric.x25519 import (
    X25519PrivateKey,
    X25519PublicKey,
)
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from dotenv import load_dotenv
from eth_account import Account
from eth_account.messages import encode_defunct
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from web3 import Web3

load_dotenv()

# Configuration
RPC_URL = os.getenv("RPC_URL", "https://rpc-amoy.polygon.technology")
RELAY_URL = os.getenv("RELAY_URL", "ws://localhost:8001")
MODEL_NAME = os.getenv("MODEL_NAME", "qwen2.5:3b")
PRICE_PER_TOKEN_GWEI = int(os.getenv("PRICE_PER_TOKEN_GWEI", "10"))
PRICE_PER_TOKEN_WEI = PRICE_PER_TOKEN_GWEI * 10**9
MAX_CONCURRENT = int(os.getenv("MAX_CONCURRENT_SESSIONS", "2"))
CHAIN_ID = int(os.getenv("CHAIN_ID", "80002"))
ESCROW_CONTRACT = os.getenv("ESCROW_CONTRACT", "")
REGISTRY_CONTRACT = os.getenv("REGISTRY_CONTRACT", "")
WORKER_PORT = int(os.getenv("WORKER_PORT", "8002"))
OLLAMA_URL = os.getenv("OLLAMA_URL", "http://localhost:11434")
RELAY_FEE_ADDRESS = os.getenv(
    "RELAY_FEE_ADDRESS",
    "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
)


def _ts() -> str:
    return datetime.now(UTC).strftime("%H:%M:%S")


# Key Management
def load_or_generate_key() -> tuple[str, str]:
    """Load EVM private key from env or generate one."""
    pk = os.getenv("WORKER_PRIVATE_KEY", "")
    if not pk:
        acct = Account.create()
        pk = acct.key.hex()
        print(f"[WORKER] [{_ts()}] Generated new wallet key. Add to .env:")
        print(f"  WORKER_PRIVATE_KEY={pk}")
        print(f"  Address: {acct.address}")
    acct = Account.from_key(pk)
    return pk, acct.address


# X25519 keypair for encryption
x25519_private = X25519PrivateKey.generate()
x25519_public = x25519_private.public_key()
x25519_public_hex = x25519_public.public_bytes(
    serialization.Encoding.Raw, serialization.PublicFormat.Raw
).hex()


def decrypt_message(encrypted_str: str) -> str:
    """Decrypt AES-256-GCM message using X25519 ECDH shared secret.

    Format: ephemeral_pubkey_hex:iv_hex:ciphertext_hex
    """
    parts = encrypted_str.split(":")
    if len(parts) != 3:
        raise ValueError("Invalid encrypted format — expected pubkey:iv:ciphertext")

    ephem_pub_bytes = bytes.fromhex(parts[0])
    iv = bytes.fromhex(parts[1])
    ciphertext = bytes.fromhex(parts[2])

    ephem_pub = X25519PublicKey.from_public_bytes(ephem_pub_bytes)
    shared_secret = x25519_private.exchange(ephem_pub)

    derived_key = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=b"depin-v1",
        info=b"",
    ).derive(shared_secret)

    aesgcm = AESGCM(derived_key)
    plaintext = aesgcm.decrypt(iv, ciphertext, None)
    return plaintext.decode("utf-8")


def encrypt_message_for_user(plaintext: str, user_pubkey_hex: str) -> str:
    """Encrypt worker response chunk for a user session key.

    Output format: worker_pubkey_hex:iv_hex:ciphertext_hex
    """
    user_pub_raw = bytes.fromhex(user_pubkey_hex)
    if len(user_pub_raw) != 32:
        raise ValueError("Invalid user public key length")

    user_pub = X25519PublicKey.from_public_bytes(user_pub_raw)
    shared_secret = x25519_private.exchange(user_pub)
    derived_key = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=b"depin-v1",
        info=b"",
    ).derive(shared_secret)

    iv = os.urandom(12)
    aesgcm = AESGCM(derived_key)
    ciphertext = aesgcm.encrypt(iv, plaintext.encode("utf-8"), None)
    return f"{x25519_public_hex}:{iv.hex()}:{ciphertext.hex()}"


# Web3 Setup
w3 = Web3(Web3.HTTPProvider(RPC_URL))

# ABI fragments for verification
ESCROW_ABI_FRAGMENT = [
    {
        "inputs": [{"name": "user", "type": "address"}],
        "name": "getEscrow",
        "outputs": [{"name": "", "type": "uint256"}],
        "stateMutability": "view",
        "type": "function",
    },
    {
        "inputs": [
            {"name": "user", "type": "address"},
            {"name": "worker", "type": "address"},
            {"name": "relay", "type": "address"},
            {"name": "amount", "type": "uint256"},
            {"name": "sessionId", "type": "bytes32"},
            {"name": "userSignature", "type": "bytes"},
        ],
        "name": "settle",
        "outputs": [],
        "stateMutability": "nonpayable",
        "type": "function",
    },
    {
        "inputs": [{"name": "", "type": "bytes32"}],
        "name": "settledSessions",
        "outputs": [{"name": "", "type": "bool"}],
        "stateMutability": "view",
        "type": "function",
    },
]

escrow_contract = None
_worker_private_key = ""


def verify_payment_signature(
    user_address: str,
    worker_address: str,
    relay_address: str,
    amount_wei: int,
    session_id: str,
    signature: str,
) -> bool:
    """Verify EIP-191 payment proof signature."""
    try:
        message_hash = Web3.solidity_keccak(
            ["address", "address", "uint256", "bytes32", "uint256"],
            [
                Web3.to_checksum_address(worker_address),
                Web3.to_checksum_address(relay_address),
                amount_wei,
                bytes.fromhex(session_id.replace("0x", "")),
                CHAIN_ID,
            ],
        )
        msg = encode_defunct(primitive=message_hash)
        recovered = Account.recover_message(msg, signature=signature)
        return recovered.lower() == user_address.lower()
    except Exception as e:
        print(f"[WORKER] [{_ts()}] Signature verification error: {e}")
        return False


def normalize_session_id(session_id: str) -> str:
    sid = session_id.strip()
    if not sid.startswith("0x"):
        sid = f"0x{sid}"
    return sid


def is_valid_session_id(session_id: str) -> bool:
    sid = normalize_session_id(session_id)
    if len(sid) != 66:
        return False
    try:
        bytes.fromhex(sid[2:])
        return True
    except ValueError:
        return False


def parse_amount_wei(value) -> int:
    try:
        if value is None:
            return 0
        if isinstance(value, int):
            return value
        if isinstance(value, str):
            value = value.strip()
            return int(value or "0")
        return int(value)
    except (TypeError, ValueError):
        return -1


# Minimum escrow balance required (100 tokens worth)
MIN_ESCROW_WEI = PRICE_PER_TOKEN_WEI * 100


def check_user_escrow(user_address: str) -> int:
    """Check user's escrow balance on-chain. Returns 0 if not configured or error."""
    if not ESCROW_CONTRACT:
        print(f"[WORKER] [{_ts()}] ESCROW_CONTRACT not configured — rejecting request")
        return 0
    try:
        contract = w3.eth.contract(
            address=Web3.to_checksum_address(ESCROW_CONTRACT),
            abi=ESCROW_ABI_FRAGMENT,
        )
        balance = contract.functions.getEscrow(Web3.to_checksum_address(user_address)).call()
        print(f"[WORKER] [{_ts()}] Escrow balance for {user_address[:10]}…: {balance} wei")
        return balance
    except Exception as e:
        print(f"[WORKER] [{_ts()}] Escrow check error: {e}")
        return 0


def is_session_already_settled(session_id: str) -> bool:
    if not escrow_contract:
        return False
    try:
        sid = normalize_session_id(session_id)
        return bool(escrow_contract.functions.settledSessions(sid).call())
    except Exception:
        return False


def settle_session_onchain(
    session_id: str,
    user_address: str,
    amount_wei: int,
    signature: str,
    worker_address: str,
) -> str:
    if not escrow_contract:
        raise RuntimeError("Escrow contract not configured")
    if not _worker_private_key:
        raise RuntimeError("Worker private key unavailable")

    sid = normalize_session_id(session_id)

    tx = escrow_contract.functions.settle(
        Web3.to_checksum_address(user_address),
        Web3.to_checksum_address(worker_address),
        Web3.to_checksum_address(RELAY_FEE_ADDRESS),
        amount_wei,
        sid,
        signature,
    ).build_transaction(
        {
            "from": Web3.to_checksum_address(worker_address),
            "chainId": CHAIN_ID,
            "nonce": w3.eth.get_transaction_count(Web3.to_checksum_address(worker_address)),
            "gas": 350000,
            "gasPrice": w3.eth.gas_price,
        }
    )

    signed = w3.eth.account.sign_transaction(tx, private_key=_worker_private_key)
    tx_hash = w3.eth.send_raw_transaction(signed.raw_transaction)
    receipt = w3.eth.wait_for_transaction_receipt(tx_hash, timeout=120)
    if receipt.status != 1:
        raise RuntimeError("Settlement transaction reverted")
    return receipt.transactionHash.hex()


# Ollama Client
async def check_ollama() -> bool:
    """Check if Ollama is running and has models."""
    try:
        async with httpx.AsyncClient() as client:
            resp = await client.get(f"{OLLAMA_URL}/api/tags", timeout=5)
            if resp.status_code == 200:
                models = resp.json().get("models", [])
                names = [m["name"] for m in models]
                print(f"[WORKER] [{_ts()}] Ollama online. Models: {names}")
                return True
    except Exception:
        pass
    print(
        f"[WORKER] [{_ts()}] ⚠ Ollama not reachable at {OLLAMA_URL}. Inference will fail until started."
    )
    return False


async def run_inference(prompt: str):
    """Stream tokens from Ollama. Yields (token, total_count) tuples."""
    token_count = 0
    async with httpx.AsyncClient(timeout=120) as client:
        async with client.stream(
            "POST",
            f"{OLLAMA_URL}/api/generate",
            json={"model": MODEL_NAME, "prompt": prompt, "stream": True},
        ) as resp:
            async for line in resp.aiter_lines():
                if not line:
                    continue
                try:
                    chunk = json.loads(line)
                    token = chunk.get("response", "")
                    if token:
                        token_count += 1
                        yield token, token_count
                    if chunk.get("done"):
                        break
                except json.JSONDecodeError:
                    continue


# Worker State
active_sessions: int = 0
total_earned_wei: int = 0
payment_proofs: dict[str, dict] = {}  # session_id -> latest proof
session_clients: dict[str, str] = {}  # session_id -> user address
total_completed_sessions: int = 0
total_rejected_sessions: int = 0
total_failed_sessions: int = 0
total_settlement_success: int = 0
total_settlement_failed: int = 0
total_settled_wei: int = 0
last_settlement_tx: str = ""
last_event: str = "startup"

SESSION_HISTORY_LIMIT = int(os.getenv("SESSION_HISTORY_LIMIT", "25"))
recent_sessions: deque[dict] = deque(maxlen=SESSION_HISTORY_LIMIT)


def record_session_event(
    session_id: str,
    state: str,
    user_address: str = "",
    amount_wei: int = 0,
    tokens: int = 0,
    error_code: str = "",
    note: str = "",
):
    global last_event
    sid = session_id if session_id.startswith("0x") else f"0x{session_id}"
    event = {
        "timestamp": datetime.now(UTC).isoformat(),
        "session_id": sid,
        "state": state,
        "user_address": user_address,
        "amount_wei": str(amount_wei),
        "tokens": tokens,
        "error_code": error_code,
        "note": note,
    }
    recent_sessions.appendleft(event)
    last_event = f"{state}:{sid[:10]}"


# Relay Connection
async def handle_inference_request(ws, msg: dict, worker_address: str):
    """Process an inference request from a client via relay."""
    global active_sessions, total_earned_wei
    global total_completed_sessions, total_rejected_sessions, total_failed_sessions
    global total_settlement_success, total_settlement_failed, total_settled_wei, last_settlement_tx

    session_id = normalize_session_id(msg.get("session_id", ""))
    payment_proof = msg.get("payment_proof", {})
    encrypted_prompt = msg.get("encrypted_prompt", "")
    user_pubkey = msg.get("user_pubkey", "")
    sid_short = session_id[:8]
    user_address = payment_proof.get("user_address", "")
    relay_address = payment_proof.get("relay_address", RELAY_FEE_ADDRESS)
    amount_wei = parse_amount_wei(payment_proof.get("amount_wei", 0))
    proof_sid = normalize_session_id(payment_proof.get("session_id", session_id))
    signature = payment_proof.get("signature", "")

    if amount_wei < 0:
        total_rejected_sessions += 1
        record_session_event(
            session_id=session_id,
            state="rejected",
            user_address=user_address,
            amount_wei=0,
            error_code="invalid_amount_format",
            note="Payment proof amount is not a valid integer",
        )
        await ws.send(
            json.dumps(
                {
                    "type": "error",
                    "code": "invalid_amount_format",
                    "message": "Payment proof amount format invalid",
                    "session_id": session_id,
                }
            )
        )
        return

    if not user_address or not signature:
        total_rejected_sessions += 1
        record_session_event(
            session_id=session_id,
            state="rejected",
            user_address=user_address,
            amount_wei=amount_wei,
            error_code="missing_proof_fields",
            note="Missing user address or signature",
        )
        await ws.send(
            json.dumps(
                {
                    "type": "error",
                    "code": "missing_proof_fields",
                    "message": "Payment proof missing required fields",
                    "session_id": session_id,
                }
            )
        )
        return

    try:
        relay_address = Web3.to_checksum_address(relay_address)
    except Exception:
        total_rejected_sessions += 1
        record_session_event(
            session_id=session_id,
            state="rejected",
            user_address=user_address,
            amount_wei=amount_wei,
            error_code="invalid_relay_address",
            note=f"Invalid relay address in proof: {relay_address}",
        )
        await ws.send(
            json.dumps(
                {
                    "type": "error",
                    "code": "invalid_relay_address",
                    "message": "Payment proof relay address invalid",
                    "session_id": session_id,
                }
            )
        )
        return

    if relay_address.lower() != RELAY_FEE_ADDRESS.lower():
        total_rejected_sessions += 1
        record_session_event(
            session_id=session_id,
            state="rejected",
            user_address=user_address,
            amount_wei=amount_wei,
            error_code="relay_mismatch",
            note=f"Proof relay {relay_address} does not match configured relay {RELAY_FEE_ADDRESS}",
        )
        await ws.send(
            json.dumps(
                {
                    "type": "error",
                    "code": "relay_mismatch",
                    "message": "Payment proof relay address mismatch",
                    "session_id": session_id,
                }
            )
        )
        return

    if not isinstance(user_pubkey, str) or not user_pubkey:
        total_rejected_sessions += 1
        record_session_event(
            session_id=session_id,
            state="rejected",
            user_address=user_address,
            amount_wei=amount_wei,
            error_code="missing_user_pubkey",
            note="Missing user session public key",
        )
        await ws.send(
            json.dumps(
                {
                    "type": "error",
                    "code": "missing_user_pubkey",
                    "message": "Missing user session public key",
                    "session_id": session_id,
                }
            )
        )
        return
    try:
        user_pub_bytes = bytes.fromhex(user_pubkey)
        if len(user_pub_bytes) != 32:
            raise ValueError("Invalid public key length")
    except ValueError:
        total_rejected_sessions += 1
        record_session_event(
            session_id=session_id,
            state="rejected",
            user_address=user_address,
            amount_wei=amount_wei,
            error_code="invalid_user_pubkey",
            note="User session public key is not valid hex",
        )
        await ws.send(
            json.dumps(
                {
                    "type": "error",
                    "code": "invalid_user_pubkey",
                    "message": "User session public key invalid",
                    "session_id": session_id,
                }
            )
        )
        return

    if proof_sid != session_id:
        total_rejected_sessions += 1
        record_session_event(
            session_id=session_id,
            state="rejected",
            user_address=user_address,
            amount_wei=amount_wei,
            error_code="session_mismatch",
            note="Proof session_id mismatch",
        )
        await ws.send(
            json.dumps(
                {
                    "type": "error",
                    "code": "session_mismatch",
                    "message": "Payment proof session mismatch",
                    "session_id": session_id,
                }
            )
        )
        return

    if not is_valid_session_id(session_id):
        total_rejected_sessions += 1
        record_session_event(
            session_id=session_id,
            state="rejected",
            user_address=user_address,
            amount_wei=amount_wei,
            error_code="invalid_session_id",
            note="Invalid session id format",
        )
        await ws.send(
            json.dumps(
                {
                    "type": "error",
                    "code": "invalid_session_id",
                    "message": "Invalid session id format",
                    "session_id": session_id,
                }
            )
        )
        return

    if is_session_already_settled(session_id):
        total_rejected_sessions += 1
        record_session_event(
            session_id=session_id,
            state="rejected",
            user_address=user_address,
            amount_wei=amount_wei,
            error_code="already_settled",
            note="Session already settled on-chain",
        )
        await ws.send(
            json.dumps(
                {
                    "type": "error",
                    "code": "already_settled",
                    "message": "Session already settled",
                    "session_id": session_id,
                }
            )
        )
        return

    record_session_event(
        session_id=session_id,
        state="received",
        user_address=user_address,
        amount_wei=amount_wei,
    )

    # Load shedding
    if active_sessions >= MAX_CONCURRENT:
        total_rejected_sessions += 1
        record_session_event(
            session_id=session_id,
            state="rejected",
            user_address=user_address,
            amount_wei=amount_wei,
            error_code="overloaded",
            note="Worker at capacity",
        )
        await ws.send(
            json.dumps(
                {
                    "type": "error",
                    "code": "overloaded",
                    "message": "Worker at capacity",
                    "session_id": session_id,
                }
            )
        )
        return

    # Verify payment signature
    sig_ok = verify_payment_signature(
        payment_proof.get("user_address", ""),
        worker_address,
        RELAY_FEE_ADDRESS,
        int(payment_proof.get("amount_wei", 0)),
        session_id,
        payment_proof.get("signature", ""),
    )
    if not sig_ok:
        total_rejected_sessions += 1
        record_session_event(
            session_id=session_id,
            state="rejected",
            user_address=user_address,
            amount_wei=amount_wei,
            error_code="invalid_signature",
            note="Payment proof signature invalid",
        )
        await ws.send(
            json.dumps(
                {
                    "type": "error",
                    "code": "invalid_signature",
                    "message": "Payment proof signature invalid",
                    "session_id": session_id,
                }
            )
        )
        print(f"[WORKER] [{_ts()}] ✗ Invalid signature for session {sid_short}…")
        return

    # Check escrow — must have at least MIN_ESCROW_WEI deposited
    escrow_bal = check_user_escrow(payment_proof.get("user_address", ""))
    if escrow_bal < MIN_ESCROW_WEI:
        total_rejected_sessions += 1
        record_session_event(
            session_id=session_id,
            state="rejected",
            user_address=user_address,
            amount_wei=amount_wei,
            error_code="insufficient_escrow",
            note=f"Escrow too low: {escrow_bal}",
        )
        await ws.send(
            json.dumps(
                {
                    "type": "error",
                    "code": "insufficient_escrow",
                    "message": f"Insufficient escrow. Need at least {MIN_ESCROW_WEI} wei ({MIN_ESCROW_WEI // 10**9} gwei). You have {escrow_bal} wei.",
                    "session_id": session_id,
                }
            )
        )
        print(
            f"[WORKER] [{_ts()}] Rejected session {sid_short}… — escrow too low ({escrow_bal} < {MIN_ESCROW_WEI})"
        )
        return

    if escrow_bal < amount_wei:
        total_rejected_sessions += 1
        record_session_event(
            session_id=session_id,
            state="rejected",
            user_address=user_address,
            amount_wei=amount_wei,
            error_code="proof_exceeds_escrow",
            note=f"Proof amount {amount_wei} exceeds escrow {escrow_bal}",
        )
        await ws.send(
            json.dumps(
                {
                    "type": "error",
                    "code": "proof_exceeds_escrow",
                    "message": "Payment proof amount exceeds current escrow balance",
                    "session_id": session_id,
                }
            )
        )
        return

    payment_proofs[session_id] = {
        **payment_proof,
        "session_id": session_id,
        "relay_address": RELAY_FEE_ADDRESS,
        "amount_wei": str(amount_wei),
    }
    session_clients[session_id] = user_address

    # Decrypt prompt
    try:
        prompt = decrypt_message(encrypted_prompt)
    except Exception as e:
        total_rejected_sessions += 1
        record_session_event(
            session_id=session_id,
            state="rejected",
            user_address=user_address,
            amount_wei=amount_wei,
            error_code="invalid_encrypted_prompt",
            note=f"Prompt decryption failed: {e}",
        )
        await ws.send(
            json.dumps(
                {
                    "type": "error",
                    "code": "invalid_encrypted_prompt",
                    "message": "Prompt decryption failed",
                    "session_id": session_id,
                }
            )
        )
        return

    print(f'[WORKER] [{_ts()}] ▶ Session {sid_short}… prompt: "{prompt[:50]}…"')
    active_sessions += 1
    record_session_event(
        session_id=session_id,
        state="running",
        user_address=user_address,
        amount_wei=amount_wei,
    )

    try:
        total_tokens = 0
        async for token, count in run_inference(prompt):
            total_tokens = count
            encrypted_token = encrypt_message_for_user(token, user_pubkey)
            await ws.send(
                json.dumps(
                    {
                        "type": "token",
                        "content_enc": encrypted_token,
                        "token_count": count,
                        "session_id": session_id,
                    }
                )
            )

        await ws.send(
            json.dumps(
                {
                    "type": "done",
                    "total_tokens": total_tokens,
                    "session_id": session_id,
                }
            )
        )

        # Store latest payment proof (in case payment updates arrived)
        expected_amount = total_tokens * PRICE_PER_TOKEN_WEI
        final_proof = payment_proofs.get(session_id, payment_proof)

        # Give a brief window for any in-flight proof update messages.
        deadline = time.time() + 0.75
        while time.time() < deadline:
            candidate = payment_proofs.get(session_id, final_proof)
            candidate_amount = parse_amount_wei(candidate.get("amount_wei", 0))
            final_proof = candidate
            if candidate_amount == expected_amount:
                break
            await asyncio.sleep(0.05)

        payment_proofs[session_id] = final_proof
        final_amount = parse_amount_wei(final_proof.get("amount_wei", 0))

        if final_amount < 0:
            final_amount = 0

        # Never allow charging above measured usage.
        if final_amount > expected_amount:
            total_settlement_failed += 1
            total_completed_sessions += 1
            record_session_event(
                session_id=session_id,
                state="settlement_failed",
                user_address=final_proof.get("user_address", user_address),
                amount_wei=final_amount,
                tokens=total_tokens,
                error_code="proof_above_usage",
                note=f"Proof amount {final_amount} exceeds usage {expected_amount}",
            )
            print(
                f"[WORKER] [{_ts()}] ✗ Refusing overcharge for {sid_short}… "
                f"proof={final_amount} usage={expected_amount}"
            )
            return

        total_earned_wei += final_amount
        total_completed_sessions += 1
        record_session_event(
            session_id=session_id,
            state="completed",
            user_address=final_proof.get("user_address", user_address),
            amount_wei=final_amount,
            tokens=total_tokens,
        )
        print(f"[WORKER] [{_ts()}] ✓ Session {sid_short}… done ({total_tokens} tokens)")

        # Auto-settle on-chain from worker side
        if final_amount == 0:
            record_session_event(
                session_id=session_id,
                state="settlement_skipped",
                user_address=final_proof.get("user_address", user_address),
                amount_wei=0,
                tokens=total_tokens,
                note="Zero-amount session",
            )
        else:
            try:
                settled_tx = settle_session_onchain(
                    session_id=session_id,
                    user_address=final_proof.get("user_address", user_address),
                    amount_wei=final_amount,
                    signature=final_proof.get("signature", ""),
                    worker_address=worker_address,
                )
                total_settlement_success += 1
                total_settled_wei += final_amount
                last_settlement_tx = settled_tx
                record_session_event(
                    session_id=session_id,
                    state="settled",
                    user_address=final_proof.get("user_address", user_address),
                    amount_wei=final_amount,
                    tokens=total_tokens,
                    note=f"tx:{settled_tx}",
                )
                print(f"[WORKER] [{_ts()}] ⛓ Settled session {sid_short}… tx={settled_tx}")
            except Exception as settle_err:
                total_settlement_failed += 1
                record_session_event(
                    session_id=session_id,
                    state="settlement_failed",
                    user_address=final_proof.get("user_address", user_address),
                    amount_wei=final_amount,
                    tokens=total_tokens,
                    error_code="settle_failed",
                    note=str(settle_err),
                )
                print(f"[WORKER] [{_ts()}] ✗ Settlement failed for {sid_short}… {settle_err}")

    except httpx.ConnectError:
        total_failed_sessions += 1
        record_session_event(
            session_id=session_id,
            state="failed",
            user_address=user_address,
            amount_wei=amount_wei,
            error_code="no_model",
            note="Ollama not running or model unavailable",
        )
        await ws.send(
            json.dumps(
                {
                    "type": "error",
                    "code": "no_model",
                    "message": "Ollama not running or model not available",
                    "session_id": session_id,
                }
            )
        )
        print(f"[WORKER] [{_ts()}] ✗ Ollama not reachable for session {sid_short}…")
    except Exception as e:
        total_failed_sessions += 1
        record_session_event(
            session_id=session_id,
            state="failed",
            user_address=user_address,
            amount_wei=amount_wei,
            error_code="inference_error",
            note=str(e),
        )
        await ws.send(
            json.dumps(
                {
                    "type": "error",
                    "code": "inference_error",
                    "message": str(e),
                    "session_id": session_id,
                }
            )
        )
        print(f"[WORKER] [{_ts()}] ✗ Inference error: {e}")
    finally:
        active_sessions -= 1
        payment_proofs.pop(session_id, None)
        session_clients.pop(session_id, None)


async def relay_loop(worker_address: str):
    """Main loop: connect to relay and process messages."""
    url = f"{RELAY_URL}/worker/register/{worker_address}"
    retry_count = 0
    max_retries = 10

    while retry_count < max_retries:
        try:
            async with websockets.connect(url, ping_interval=30) as ws:
                print(
                    f"[WORKER] [{_ts()}] Connected to relay as {worker_address}. Ready for inference."
                )
                retry_count = 0

                while True:
                    raw = await ws.recv()
                    try:
                        msg = json.loads(raw)
                    except json.JSONDecodeError:
                        continue

                    msg_type = msg.get("type", "")
                    if msg_type == "inference_request":
                        asyncio.create_task(handle_inference_request(ws, msg, worker_address))
                    elif msg_type == "payment_update":
                        sid = msg.get("session_id", "")
                        if sid:
                            updated_proof = msg.get("payment_proof", {})
                            sid_norm = normalize_session_id(sid)
                            if sid_norm not in payment_proofs:
                                record_session_event(
                                    session_id=sid_norm,
                                    state="proof_update_ignored",
                                    error_code="unknown_session",
                                    note="Received update for unknown session",
                                )
                                continue

                            existing = payment_proofs[sid_norm]
                            expected_user = existing.get(
                                "user_address", session_clients.get(sid_norm, "")
                            )
                            updated_user = updated_proof.get("user_address", "")
                            updated_relay = updated_proof.get("relay_address", RELAY_FEE_ADDRESS)
                            updated_amount = parse_amount_wei(updated_proof.get("amount_wei", 0))

                            if updated_amount < 0:
                                record_session_event(
                                    session_id=sid_norm,
                                    state="proof_update_rejected",
                                    user_address=updated_user,
                                    amount_wei=0,
                                    error_code="invalid_amount_format",
                                    note="Proof update amount invalid",
                                )
                                continue

                            if updated_user.lower() != expected_user.lower():
                                record_session_event(
                                    session_id=sid_norm,
                                    state="proof_update_rejected",
                                    user_address=updated_user,
                                    amount_wei=updated_amount,
                                    error_code="user_mismatch",
                                    note="Proof update user mismatch",
                                )
                                continue

                            try:
                                updated_relay = Web3.to_checksum_address(updated_relay)
                            except Exception:
                                record_session_event(
                                    session_id=sid_norm,
                                    state="proof_update_rejected",
                                    user_address=updated_user,
                                    amount_wei=updated_amount,
                                    error_code="invalid_relay_address",
                                    note=f"Invalid relay address in update: {updated_relay}",
                                )
                                continue

                            if updated_relay.lower() != RELAY_FEE_ADDRESS.lower():
                                record_session_event(
                                    session_id=sid_norm,
                                    state="proof_update_rejected",
                                    user_address=updated_user,
                                    amount_wei=updated_amount,
                                    error_code="relay_mismatch",
                                    note=f"Proof relay {updated_relay} does not match configured relay {RELAY_FEE_ADDRESS}",
                                )
                                continue

                            if not verify_payment_signature(
                                updated_user,
                                worker_address,
                                RELAY_FEE_ADDRESS,
                                updated_amount,
                                sid_norm,
                                updated_proof.get("signature", ""),
                            ):
                                record_session_event(
                                    session_id=sid_norm,
                                    state="proof_update_rejected",
                                    user_address=updated_user,
                                    amount_wei=updated_amount,
                                    error_code="invalid_signature",
                                    note="Proof update signature invalid",
                                )
                                continue

                            current_escrow = check_user_escrow(updated_user)
                            if current_escrow < updated_amount:
                                record_session_event(
                                    session_id=sid_norm,
                                    state="proof_update_rejected",
                                    user_address=updated_user,
                                    amount_wei=updated_amount,
                                    error_code="proof_exceeds_escrow",
                                    note=f"Escrow {current_escrow} < proof {updated_amount}",
                                )
                                continue

                            payment_proofs[sid_norm] = {
                                **updated_proof,
                                "session_id": sid_norm,
                                "relay_address": RELAY_FEE_ADDRESS,
                                "amount_wei": str(updated_amount),
                            }
                            record_session_event(
                                session_id=sid_norm,
                                state="proof_updated",
                                user_address=updated_user,
                                amount_wei=updated_amount,
                            )
                    else:
                        print(f"[WORKER] [{_ts()}] Unknown message type: {msg_type}")

        except (websockets.ConnectionClosed, ConnectionRefusedError, OSError) as e:
            retry_count += 1
            wait = min(2**retry_count, 30)
            print(
                f"[WORKER] [{_ts()}] Relay connection lost ({e}). Retry {retry_count}/{max_retries} in {wait}s…"
            )
            await asyncio.sleep(wait)

    print(f"[WORKER] [{_ts()}] Max retries reached. Exiting.")


# Status API
status_app = FastAPI(title="DePIN Worker Status")
status_app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

_worker_address = ""


@status_app.get("/status")
async def worker_status():
    return {
        "worker": "online",
        "address": _worker_address,
        "model": MODEL_NAME,
        "price_per_token_gwei": PRICE_PER_TOKEN_GWEI,
        "active_sessions": active_sessions,
        "total_earned_wei": str(total_earned_wei),
        "metrics": {
            "completed_sessions": total_completed_sessions,
            "rejected_sessions": total_rejected_sessions,
            "failed_sessions": total_failed_sessions,
            "settlement_success": total_settlement_success,
            "settlement_failed": total_settlement_failed,
            "total_settled_wei": str(total_settled_wei),
            "tracked_payment_proofs": len(payment_proofs),
            "min_escrow_wei": str(MIN_ESCROW_WEI),
        },
        "recent_sessions": list(recent_sessions)[:10],
        "last_event": last_event,
        "last_settlement_tx": last_settlement_tx,
        "relay_fee_address": RELAY_FEE_ADDRESS,
        "public_key": x25519_public_hex,
    }


# Entry
async def main():
    global _worker_address, _worker_private_key, escrow_contract

    private_key, wallet_address = load_or_generate_key()
    _worker_private_key = private_key
    _worker_address = wallet_address
    print(f"[WORKER] [{_ts()}] Wallet: {wallet_address}")
    print(f"[WORKER] [{_ts()}] Model: {MODEL_NAME} | Price: {PRICE_PER_TOKEN_GWEI} gwei/token")
    print(f"[WORKER] [{_ts()}] X25519 public key: {x25519_public_hex}")

    if ESCROW_CONTRACT:
        try:
            escrow_contract = w3.eth.contract(
                address=Web3.to_checksum_address(ESCROW_CONTRACT),
                abi=ESCROW_ABI_FRAGMENT,
            )
            print(f"[WORKER] [{_ts()}] Escrow contract: {ESCROW_CONTRACT}")
            print(f"[WORKER] [{_ts()}] Relay fee address: {RELAY_FEE_ADDRESS}")
        except Exception as e:
            print(f"[WORKER] [{_ts()}] ✗ Escrow contract init failed: {e}")
            escrow_contract = None
    else:
        print(f"[WORKER] [{_ts()}] ⚠ ESCROW_CONTRACT not set; auto-settlement disabled")

    await check_ollama()

    # Start status API in background
    config = uvicorn.Config(status_app, host="0.0.0.0", port=WORKER_PORT, log_level="warning")
    server = uvicorn.Server(config)
    api_task = asyncio.create_task(server.serve())

    # Connect to relay
    await relay_loop(wallet_address)

    api_task.cancel()


if __name__ == "__main__":
    asyncio.run(main())
