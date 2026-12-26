"""Shared HTTP/Win32 runtime bridge helper for JARVIS stdio MCP servers."""

from __future__ import annotations

import os
from typing import Any

import httpx

RUNTIME_URL = os.environ.get("JARVIS_RUNTIME_URL", "http://127.0.0.1:8844").rstrip("/")


def runtime_get(path: str, timeout: float = 5.0) -> dict[str, Any]:
    try:
        r = httpx.get(f"{RUNTIME_URL}{path}", timeout=timeout)
        return r.json() if r.content else {"ok": r.is_success}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


def runtime_post(path: str, payload: dict[str, Any], timeout: float = 12.0) -> dict[str, Any]:
    try:
        r = httpx.post(f"{RUNTIME_URL}{path}", json=payload, timeout=timeout)
        data = r.json() if r.content else {}
        if isinstance(data, dict):
            return {"ok": bool(data.get("ok", r.is_success)), **data}
        return {"ok": r.is_success, "data": data}
    except Exception as exc:
        return {"ok": False, "offline": True, "error": str(exc)}


def chrome_rpc(action: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    """Call Main Chrome Extension via :8844 /chrome/rpc."""
    return runtime_post("/chrome/rpc", {"action": action, "params": params or {}})


def engine_exec(action: str, params: dict[str, Any] | None = None, *, confirm: bool = False) -> dict[str, Any]:
    """Execute desktop/Chrome control through :8844 DesktopActionScheduler, with local fallback."""
    res = runtime_post("/engine/execute", {"action": action, "params": params or {}, "confirm": confirm})
    if not res.get("offline"):
        return res

    # Standalone fallback when MCP server is invoked outside :8844 (e.g. external MCP client or unit test)
    from jarvis_core.control.win32_input import (
        focus_window,
        launch_application,
        press_key_combo,
        scroll_mouse,
        send_unicode_text,
    )

    p = params or {}
    if action == "launch_application":
        return launch_application(str(p.get("target") or ""))
    if action == "focus_window":
        return focus_window(p.get("target") or "")
    if action == "press_key":
        return {"ok": True, "keys": press_key_combo(str(p.get("key") or "enter"))}
    if action == "type_text":
        sent = send_unicode_text(str(p.get("text") or ""))
        return {"ok": sent >= 0}
    if action == "scroll":
        return scroll_mouse(int(p.get("amount") or 5), direction=str(p.get("direction") or "down"))
    return {"ok": False, "error": f"JARVIS runtime offline and no standalone fallback for '{action}'"}


def ensure_chrome_focused(query: str = "chrome") -> dict[str, Any]:
    """Restore and bring Main Chrome window to foreground cleanly."""
    res = engine_exec("focus_window", {"target": query})
    if res.get("ok"):
        return res
    return engine_exec("launch_application", {"target": "chrome"})
