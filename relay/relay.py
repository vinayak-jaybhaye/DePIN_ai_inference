"""
DePIN AI Inference Network — Relay Node
========================================
FastAPI + WebSocket relay server. Acts as a "blind courier" between
SDK clients and GPU workers — forwards encrypted bytes without reading content.

Endpoints:
  WS  /worker/register/{worker_address}        — worker registration
  WS  /client/connect/{worker_address}/{sid}   — client tunnel to worker
  GET /status                                  — relay status JSON
  GET /workers                                 — list connected workers
"""
from __future__ import annotations

import asyncio
import time
import os
from datetime import datetime, timezone

from dotenv import load_dotenv
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
import uvicorn

load_dotenv()

PORT = int(os.getenv("PORT", "8001"))
MAX_WORKERS = int(os.getenv("MAX_WORKERS", "50"))
MAX_SESSIONS = int(os.getenv("MAX_SESSIONS", "200"))

app = FastAPI(title="DePIN Relay Node")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# State
worker_tunnels: dict[str, WebSocket] = {}           # worker_address -> ws
client_sessions: dict[str, WebSocket] = {}          # session_id -> client ws
session_to_worker: dict[str, str] = {}              # session_id -> worker_address
worker_client_map: dict[str, set[str]] = {}         # worker_address -> set of session_ids
start_time = time.time()


def _ts() -> str:
    return datetime.now(timezone.utc).strftime("%H:%M:%S")


# Worker Registration
@app.websocket("/worker/register/{worker_address}")
async def worker_register(ws: WebSocket, worker_address: str):
    if len(worker_tunnels) >= MAX_WORKERS:
        await ws.close(code=1008, reason="Max workers reached")
        return

    await ws.accept()
    worker_tunnels[worker_address] = ws
    worker_client_map[worker_address] = set()
    print(f"[RELAY] [{_ts()}] Worker {worker_address} connected")

    try:
        while True:
            # Keep-alive: worker sends pings, we read them
            data = await asyncio.wait_for(ws.receive_text(), timeout=120)
            # If the worker sends a message not tied to a session,
            # check if it's targeted to a specific client session
            try:
                import json
                msg = json.loads(data)
                target_sid = msg.get("session_id")
                if target_sid and target_sid in client_sessions:
                    await client_sessions[target_sid].send_text(data)
            except (json.JSONDecodeError, Exception):
                pass
    except (WebSocketDisconnect, asyncio.TimeoutError, Exception) as e:
        print(f"[RELAY] [{_ts()}] Worker {worker_address} disconnected: {type(e).__name__}")
    finally:
        worker_tunnels.pop(worker_address, None)
        # Clean up associated client sessions
        for sid in list(worker_client_map.get(worker_address, [])):
            client_sessions.pop(sid, None)
            session_to_worker.pop(sid, None)
        worker_client_map.pop(worker_address, None)


# Client Connection
@app.websocket("/client/connect/{worker_address}/{session_id}")
async def client_connect(ws: WebSocket, worker_address: str, session_id: str):
    if worker_address not in worker_tunnels:
        await ws.accept()
        await ws.send_text('{"type":"error","code":"worker_offline","message":"Worker not connected"}')
        await ws.close(code=1008)
        return

    if len(client_sessions) >= MAX_SESSIONS:
        await ws.accept()
        await ws.send_text('{"type":"error","code":"max_sessions","message":"Relay at capacity"}')
        await ws.close(code=1008)
        return

    await ws.accept()
    client_sessions[session_id] = ws
    session_to_worker[session_id] = worker_address
    worker_client_map.setdefault(worker_address, set()).add(session_id)
    print(f"[RELAY] [{_ts()}] Client session {session_id[:8]}… → worker {worker_address[:10]}…")

    worker_ws = worker_tunnels[worker_address]

    async def client_to_worker():
        """Forward client messages to worker."""
        try:
            while True:
                data = await ws.receive_text()
                if worker_address in worker_tunnels:
                    await worker_tunnels[worker_address].send_text(data)
                else:
                    await ws.send_text('{"type":"error","code":"worker_offline","message":"Worker disconnected"}')
                    break
        except WebSocketDisconnect:
            pass

    async def worker_to_client():
        """
        Worker responses are forwarded in the worker_register handler
        when the message contains a matching session_id. This coroutine
        just keeps the client connection alive until disconnect.
        """
        try:
            while True:
                await asyncio.sleep(1)
                # Check if client is still connected
                if session_id not in client_sessions:
                    break
        except Exception:
            pass

    try:
        await asyncio.gather(client_to_worker(), worker_to_client())
    except Exception as e:
        print(f"[RELAY] [{_ts()}] Session {session_id[:8]}… error: {e}")
    finally:
        client_sessions.pop(session_id, None)
        session_to_worker.pop(session_id, None)
        worker_client_map.get(worker_address, set()).discard(session_id)
        print(f"[RELAY] [{_ts()}] Session {session_id[:8]}… cleaned up")


# HTTP Endpoints
@app.get("/status")
async def status():
    return {
        "relay": "online",
        "connected_workers": len(worker_tunnels),
        "active_sessions": len(client_sessions),
        "uptime_seconds": round(time.time() - start_time, 1),
        "max_workers": MAX_WORKERS,
        "max_sessions": MAX_SESSIONS,
    }


@app.get("/workers")
async def list_workers():
    return {
        "workers": list(worker_tunnels.keys()),
        "count": len(worker_tunnels),
    }


# Entry
if __name__ == "__main__":
    print(f"[RELAY] Starting on port {PORT}…")
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="info")