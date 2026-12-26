"""Unified Dynamic Tool Registry for Native and MCP tools.

Avoids dumping every tool instruction into the main system prompt: agents
query `discover(query)` at runtime, inspect input schemas, and execute
through a permission-checked, schema-validated interface.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import time
from typing import Any, Awaitable, Callable

import jsonschema


ToolHandler = Callable[[dict[str, Any]], Awaitable[dict[str, Any]]]


@dataclass
class ToolSpec:
    name: str
    description: str
    input_schema: dict[str, Any]
    handler: ToolHandler
    source: str = "native"  # native | mcp:<server>
    permission: str = "auto"  # auto | confirm
    available: bool = True
    timeout_s: float = 20.0
    health: str = "healthy"
    tags: list[str] = field(default_factory=list)
    last_used_ts: float = 0.0
    error_count: int = 0

    def to_metadata(self, include_schema: bool = True) -> dict[str, Any]:
        out: dict[str, Any] = {
            "name": self.name,
            "description": self.description,
            "source": self.source,
            "permission": self.permission,
            "available": self.available,
            "timeout_s": self.timeout_s,
            "health": self.health,
            "tags": self.tags,
        }
        if include_schema:
            out["input_schema"] = self.input_schema
        return out


class ToolRegistry:
    """Central runtime tool discovery and execution registry."""

    def __init__(self) -> None:
        self._tools: dict[str, ToolSpec] = {}

    def register(self, spec: ToolSpec) -> None:
        self._tools[spec.name] = spec

    def unregister_by_source(self, source: str) -> int:
        to_del = [name for name, t in self._tools.items() if t.source == source]
        for name in to_del:
            del self._tools[name]
        return len(to_del)

    def get(self, name: str) -> ToolSpec | None:
        return self._tools.get(name)

    def list_all(self, *, available_only: bool = False) -> list[dict[str, Any]]:
        return [
            t.to_metadata(include_schema=True)
            for t in self._tools.values()
            if not available_only or t.available
        ]

    def discover(self, query: str = "", *, limit: int = 12) -> list[dict[str, Any]]:
        """Search tools dynamically by keyword/tag without loading all schemas into prompts."""
        q = query.strip().lower()
        items = [t for t in self._tools.values() if t.available]
        if not q:
            return [t.to_metadata(include_schema=False) for t in items[:limit]]

        tokens = [tok for tok in q.split() if tok]
        scored: list[tuple[int, ToolSpec]] = []
        for t in items:
            hay = f"{t.name} {t.description} {' '.join(t.tags)} {t.source}".lower()
            score = sum(3 if tok in t.name.lower() else 1 for tok in tokens if tok in hay)
            if score > 0:
                scored.append((score, t))
        scored.sort(key=lambda pair: (-pair[0], pair[1].name))
        return [t.to_metadata(include_schema=True) for _, t in scored[:limit]]

    async def invoke(
        self,
        name: str,
        arguments: dict[str, Any] | None = None,
        *,
        confirmed: bool = False,
    ) -> dict[str, Any]:
        spec = self._tools.get(name)
        if spec is None:
            return {"ok": False, "error": f"Unknown tool: {name}"}
        if not spec.available:
            return {"ok": False, "error": f"Tool '{name}' is currently unavailable ({spec.health})"}
        if spec.permission == "confirm" and not confirmed:
            return {
                "ok": False,
                "confirmation_required": True,
                "tool": name,
                "arguments": arguments or {},
                "error": f"Confirmation required before executing '{name}'.",
            }

        args = arguments or {}
        try:
            jsonschema.validate(instance=args, schema=spec.input_schema)
        except jsonschema.ValidationError as exc:
            return {"ok": False, "validation_error": True, "error": f"Invalid arguments for '{name}': {exc.message}"}

        t0 = time.perf_counter()
        try:
            res = await asyncio.wait_for(spec.handler(args), timeout=spec.timeout_s)
            spec.last_used_ts = time.time()
            spec.health = "healthy" if res.get("ok", True) else spec.health
            return {
                **res,
                "tool": name,
                "source": spec.source,
                "latency_ms": round((time.perf_counter() - t0) * 1000.0, 2),
            }
        except asyncio.TimeoutError:
            spec.error_count += 1
            spec.health = "degraded"
            return {"ok": False, "tool": name, "error": f"Tool '{name}' timed out after {spec.timeout_s}s"}
        except Exception as exc:
            spec.error_count += 1
            spec.health = "degraded"
            return {"ok": False, "tool": name, "error": str(exc)}


tool_registry = ToolRegistry()
