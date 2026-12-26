"""Local WebSocket event server for JARVIS UI & external control."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import json
import logging
from typing import Any, Awaitable, Callable

import websockets
from websockets.asyncio.server import Server, ServerConnection, serve

logger = logging.getLogger("jarvis_voice.integration.ws")

CommandHandler = Callable[[str, dict[str, Any]], Awaitable[dict[str, Any] | None]]


class VoiceWebSocketServer:
    """Broadcasts live voice states, transcripts, and latency metrics over ws://127.0.0.1:8845."""

    def __init__(
        self,
        *,
        host: str = "127.0.0.1",
        port: int = 8845,
        on_command: CommandHandler | None = None,
    ) -> None:
        self.host = host
        self.port = port
        self.on_command = on_command
        self._clients: set[ServerConnection] = set()
        self._server: Server | None = None

    @property
    def client_count(self) -> int:
        return len(self._clients)

    async def start(self) -> None:
        self._server = await serve(self._handle_client, self.host, self.port)
        logger.info("Voice WebSocket server listening on ws://%s:%d", self.host, self.port)

    async def _handle_client(self, ws: ServerConnection) -> None:
        self._clients.add(ws)
        try:
            await ws.send(
                json.dumps(
                    {
                        "event": "voice.connected",
                        "ts": datetime.now(timezone.utc).isoformat(),
                    }
                )
            )
            async for raw in ws:
                try:
                    msg = json.loads(str(raw))
                except json.JSONDecodeError:
                    continue
                cmd = str(msg.get("command") or msg.get("event") or "").strip()
                if cmd and self.on_command:
                    reply = await self.on_command(cmd, msg)
                    if reply is not None:
                        await ws.send(json.dumps(reply))
        except websockets.ConnectionClosed:
            pass
        finally:
            self._clients.discard(ws)

    async def broadcast(self, event: str, data: dict[str, Any]) -> None:
        if not self._clients:
            return
        payload = json.dumps(
            {
                "event": event,
                "data": data,
                "ts": datetime.now(timezone.utc).isoformat(),
            },
            ensure_ascii=False,
        )
        dead: list[ServerConnection] = []
        for client in list(self._clients):
            try:
                await client.send(payload)
            except Exception:
                dead.append(client)
        for d in dead:
            self._clients.discard(d)

    async def stop(self) -> None:
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
            self._server = None
        self._clients.clear()
