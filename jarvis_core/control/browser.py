"""Main Chrome Extension Bridge & Browser Control Interface.

Primary: Connects over WebSocket to the lightweight JARVIS Chrome Extension
running inside the user's real Main Chrome (all logins, cookies, and tabs).
Fallback: Optional Playwright CDP attach when explicitly enabled on port 9222.
"""

from __future__ import annotations

import asyncio
import json
import time
from typing import Any
import uuid

from fastapi import WebSocket

from jarvis_core.control.win32_input import (
    focus_window,
    launch_application,
    press_key_combo,
    scroll_mouse,
    send_unicode_text,
)
from jarvis_core.perception.screen_state import build_screen_state, set_browser_dom_provider


class MainChromeBridge:
    """Bidirectional RPC bridge between JARVIS Core and the Main Chrome Extension."""

    def __init__(self) -> None:
        self._ws: WebSocket | None = None
        self._pending: dict[str, asyncio.Future[dict[str, Any]]] = {}
        self._lock = asyncio.Lock()
        self.connected_at: float = 0.0
        self.client_info: dict[str, Any] = {}

    @property
    def is_connected(self) -> bool:
        return self._ws is not None

    async def attach(self, ws: WebSocket, hello: dict[str, Any] | None = None) -> None:
        async with self._lock:
            self._ws = ws
            self.connected_at = time.time()
            self.client_info = hello or {}
        set_browser_dom_provider(self.get_dom_snapshot)

    def detach(self, ws: WebSocket | None = None) -> None:
        if ws is None or self._ws is ws:
            self._ws = None
            self.connected_at = 0.0
            for fut in self._pending.values():
                if not fut.done():
                    fut.set_result({"ok": False, "error": "Chrome extension disconnected."})
            self._pending.clear()
            set_browser_dom_provider(None)

    def handle_incoming_message(self, raw: str) -> bool:
        """Resolve a pending RPC response from the Chrome Extension."""
        try:
            msg = json.loads(raw)
        except Exception:
            return False
        req_id = msg.get("id")
        if req_id and req_id in self._pending:
            fut = self._pending.pop(req_id)
            if not fut.done():
                fut.set_result(msg)
            return True
        return False

    async def call(self, action: str, params: dict[str, Any] | None = None, timeout_s: float = 8.0) -> dict[str, Any]:
        if self._ws is None:
            return {
                "ok": False,
                "error": "Main Chrome extension not connected. Load jarvis_chrome_extension in chrome://extensions.",
            }
        req_id = uuid.uuid4().hex[:10]
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[dict[str, Any]] = loop.create_future()
        self._pending[req_id] = fut
        try:
            await self._ws.send_text(json.dumps({"id": req_id, "action": action, "params": params or {}}))
            resp = await asyncio.wait_for(fut, timeout=timeout_s)
            if not resp.get("ok"):
                return {"ok": False, "error": str(resp.get("error") or "Chrome action failed")}
            res = resp.get("result")
            if isinstance(res, dict):
                return {"ok": bool(res.get("ok", True)), **res}
            return {"ok": True, "data": res}
        except asyncio.TimeoutError:
            self._pending.pop(req_id, None)
            return {"ok": False, "error": f"Chrome extension timed out on '{action}'"}
        except Exception as exc:
            self._pending.pop(req_id, None)
            return {"ok": False, "error": str(exc)}

    async def get_dom_snapshot(self) -> dict[str, Any] | None:
        if not self.is_connected:
            return None
        res = await self.call("get_dom_elements", {"max_elements": 45}, timeout_s=3.5)
        if not res.get("ok"):
            return None
        return {
            "url": res.get("url", ""),
            "title": res.get("title", ""),
            "loading_state": res.get("loading_state", "complete"),
            "elements": res.get("elements") or [],
        }

    async def exec_action(self, action: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        p = params or {}
        if not self.is_connected:
            if action == "browser_navigate":
                url = str(p.get("url") or "").strip()
                if url:
                    return await asyncio.to_thread(launch_application, url)
            if action == "browser_tabs":
                sub = str(p.get("action") or "list").lower()
                if sub == "new":
                    url = str(p.get("url") or "https://www.google.com").strip()
                    return await asyncio.to_thread(launch_application, url)
                if sub in {"close", "switch"}:
                    query = str(p.get("query") or "chrome")
                    foc = await asyncio.to_thread(focus_window, query if sub == "switch" else "chrome")
                    if sub == "close" and foc.get("ok"):
                        await asyncio.to_thread(press_key_combo, "ctrl+w")
                        return {"ok": True, "via": "win32_shortcut", "action": "close"}
                    if sub == "switch" and foc.get("ok"):
                        if not p.get("query"):
                            await asyncio.to_thread(press_key_combo, "ctrl+tab")
                        return {"ok": True, "via": "win32_focus", "action": "switch"}
                    return foc
            if action == "browser_scroll":
                await asyncio.to_thread(focus_window, "chrome")
                notches = max(1, min(14, abs(int(p.get("amount") or 500)) // 100 or 4))
                res_s = await asyncio.to_thread(scroll_mouse, notches, direction=str(p.get("direction") or "down"))
                return {"ok": True, "via": "win32_scroll", **res_s}
            if action == "browser_extract":
                await asyncio.to_thread(focus_window, "chrome")
                st = await build_screen_state(allow_ocr_fallback=True, refresh_capture=True)
                max_c = int(p.get("max_chars") or 6000)
                return {
                    "ok": bool(st.ocr_text),
                    "via": "winrt_ocr_fallback",
                    "title": st.active_window,
                    "url": st.browser_url,
                    "text": st.ocr_text[:max_c],
                }
            if action == "browser_type":
                await asyncio.to_thread(focus_window, "chrome")
                text = str(p.get("text") or "")
                await asyncio.to_thread(send_unicode_text, text)
                if p.get("press_enter"):
                    await asyncio.to_thread(press_key_combo, "enter")
                return {"ok": True, "via": "win32_type", "chars": len(text)}

        mapping = {
            "browser_tabs": lambda: self.call(
                {"list": "get_tabs", "new": "new_tab", "switch": "switch_tab", "close": "close_tab"}.get(
                    str(p.get("action") or "list"), "get_tabs"
                ),
                p,
            ),
            "browser_navigate": lambda: self.call(
                "navigate",
                {
                    "url": str(p.get("url") or ""),
                    **({"tab_id": int(p["tab_id"])} if p.get("tab_id") is not None else {}),
                },
            ),
            "browser_get_elements": lambda: self.call("get_dom_elements", p),
            "browser_click": lambda: self.call(
                "click_element",
                {
                    "element_id": str(p.get("element_id") or ""),
                    **({"tab_id": int(p["tab_id"])} if p.get("tab_id") is not None else {}),
                },
            ),
            "browser_type": lambda: self.call(
                "type_element",
                {
                    "element_id": str(p.get("element_id") or ""),
                    "text": str(p.get("text") or ""),
                    "press_enter": bool(p.get("press_enter", False)),
                    **({"tab_id": int(p["tab_id"])} if p.get("tab_id") is not None else {}),
                },
            ),
            "browser_scroll": lambda: self.call(
                "scroll",
                {
                    "direction": str(p.get("direction") or "down"),
                    "amount": int(p.get("amount") or 500),
                    **({"tab_id": int(p["tab_id"])} if p.get("tab_id") is not None else {}),
                },
            ),
            "browser_extract": lambda: self.call(
                "extract_text",
                {
                    "max_chars": int(p.get("max_chars") or 6000),
                    **({"tab_id": int(p["tab_id"])} if p.get("tab_id") is not None else {}),
                },
            ),
        }
        fn = mapping.get(action)
        if fn is None:
            return {"ok": False, "error": f"Unknown browser action: {action}"}
        return await fn()


main_chrome_bridge = MainChromeBridge()
