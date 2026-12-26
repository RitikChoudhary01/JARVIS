"""Dynamic MCP Client Manager using the official Python `mcp` SDK.

Supports `stdio` (local subprocess MCP servers) and `http` (Streamable HTTP
remote MCP servers), runtime `list_tools()` discovery, health monitoring, and
clean disconnect/reconnect lifecycle.
"""

from __future__ import annotations

from contextlib import AsyncExitStack
from dataclasses import dataclass
import json
from typing import Any

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

try:
    from mcp.client.streamable_http import streamable_http_client
except ImportError:
    streamable_http_client = None  # type: ignore

from .registry import ToolRegistry, ToolSpec, tool_registry


@dataclass
class McpServerConnection:
    server_id: str
    transport: str  # stdio | http
    config: dict[str, Any]
    stack: AsyncExitStack
    session: ClientSession
    tool_names: list[str]
    status: str = "connected"


class McpClientManager:
    """Manages live MCP server connections and registers their tools dynamically."""

    def __init__(self, registry: ToolRegistry | None = None) -> None:
        self.registry = registry or tool_registry
        self._connections: dict[str, McpServerConnection] = {}

    def list_servers(self) -> list[dict[str, Any]]:
        return [
            {
                "server_id": conn.server_id,
                "transport": conn.transport,
                "status": conn.status,
                "tools": conn.tool_names,
            }
            for conn in self._connections.values()
        ]

    async def connect_stdio(
        self,
        *,
        server_id: str,
        command: str,
        args: list[str] | None = None,
        env: dict[str, str] | None = None,
        confirm_tools: set[str] | None = None,
    ) -> dict[str, Any]:
        """Connect to a local stdio MCP server and register all discovered tools."""
        if server_id in self._connections:
            await self.disconnect(server_id)

        stack = AsyncExitStack()
        try:
            params = StdioServerParameters(command=command, args=args or [], env=env)
            read_s, write_s = await stack.enter_async_context(stdio_client(params))
            session = await stack.enter_async_context(ClientSession(read_s, write_s))
            await session.initialize()
            return await self._register_session(
                server_id=server_id,
                transport="stdio",
                config={"command": command, "args": args or []},
                stack=stack,
                session=session,
                confirm_tools=confirm_tools or set(),
            )
        except Exception as exc:
            await stack.aclose()
            return {"ok": False, "server_id": server_id, "error": str(exc)}

    async def connect_http(
        self,
        *,
        server_id: str,
        url: str,
        confirm_tools: set[str] | None = None,
    ) -> dict[str, Any]:
        """Connect to a Streamable HTTP MCP server and register discovered tools."""
        if streamable_http_client is None:
            return {"ok": False, "server_id": server_id, "error": "Streamable HTTP client unavailable in mcp SDK."}
        if server_id in self._connections:
            await self.disconnect(server_id)

        stack = AsyncExitStack()
        try:
            read_s, write_s, _ = await stack.enter_async_context(streamable_http_client(url))
            session = await stack.enter_async_context(ClientSession(read_s, write_s))
            await session.initialize()
            return await self._register_session(
                server_id=server_id,
                transport="http",
                config={"url": url},
                stack=stack,
                session=session,
                confirm_tools=confirm_tools or set(),
            )
        except Exception as exc:
            await stack.aclose()
            return {"ok": False, "server_id": server_id, "error": str(exc)}

    async def _register_session(
        self,
        *,
        server_id: str,
        transport: str,
        config: dict[str, Any],
        stack: AsyncExitStack,
        session: ClientSession,
        confirm_tools: set[str],
    ) -> dict[str, Any]:
        resp = await session.list_tools()
        source_tag = f"mcp:{server_id}"
        discovered_names: list[str] = []

        for tool in resp.tools:
            raw_name = tool.name
            reg_name = f"mcp.{server_id}.{raw_name}"
            raw_schema = getattr(tool, "input_schema", None) or getattr(tool, "inputSchema", None)
            schema = raw_schema if isinstance(raw_schema, dict) else {"type": "object", "properties": {}}
            discovered_names.append(reg_name)

            async def _call(args: dict[str, Any], _sess: ClientSession = session, _tname: str = raw_name) -> dict[str, Any]:
                out = await _sess.call_tool(_tname, arguments=args)
                texts: list[str] = []
                for item in getattr(out, "content", []) or []:
                    txt = getattr(item, "text", None)
                    texts.append(txt if txt is not None else str(item))
                is_err = bool(getattr(out, "is_error", getattr(out, "isError", False)))
                joined = "\n".join(texts)
                if not is_err and joined.strip().startswith("{"):
                    try:
                        parsed = json.loads(joined)
                        if isinstance(parsed, dict) and "ok" in parsed:
                            return {
                                "ok": bool(parsed["ok"]),
                                "output": joined,
                                **({"error": str(parsed["error"])} if parsed.get("error") else {}),
                            }
                    except Exception:
                        pass
                return {"ok": not is_err, "output": joined, **({"error": joined} if is_err else {})}

            self.registry.register(
                ToolSpec(
                    name=reg_name,
                    description=str(tool.description or f"MCP tool {raw_name} from {server_id}"),
                    input_schema=schema,
                    handler=_call,
                    source=source_tag,
                    permission="confirm" if raw_name in confirm_tools else "auto",
                    tags=["mcp", server_id, raw_name],
                )
            )

        self._connections[server_id] = McpServerConnection(
            server_id=server_id,
            transport=transport,
            config=config,
            stack=stack,
            session=session,
            tool_names=discovered_names,
        )
        return {"ok": True, "server_id": server_id, "tools_registered": discovered_names}

    async def disconnect(self, server_id: str) -> bool:
        conn = self._connections.pop(server_id, None)
        if not conn:
            return False
        self.registry.unregister_by_source(f"mcp:{server_id}")
        try:
            await conn.stack.aclose()
        except Exception:
            pass
        return True

    async def disconnect_all(self) -> None:
        for sid in list(self._connections.keys()):
            await self.disconnect(sid)


mcp_manager = McpClientManager()
