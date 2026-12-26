"""Official MCP v2 Server for Full Main Chrome Browser Control.

Uses JARVIS Main Chrome Extension (full tabs, DOM, selectors, JS) whenever connected,
with automatic fallback to Win32 focus/URL launch/keyboard shortcuts so every action
still works reliably on the user's real Chrome profile.
"""

from __future__ import annotations

import json
from typing import Any
from urllib.parse import quote_plus

from mcp.server.mcpserver import MCPServer

from jarvis_core.mcp_servers._runtime_bridge import (
    chrome_rpc,
    engine_exec,
    ensure_chrome_focused,
    runtime_get,
)

mcp = MCPServer("jarvis-chrome-mcp")

_CHROME_SHORTCUTS: dict[str, str] = {
    "new_tab": "ctrl+t",
    "close_tab": "ctrl+w",
    "reopen_closed_tab": "ctrl+shift+t",
    "next_tab": "ctrl+tab",
    "prev_tab": "ctrl+shift+tab",
    "reload": "ctrl+r",
    "hard_reload": "ctrl+shift+r",
    "back": "alt+left",
    "forward": "alt+right",
    "address_bar": "ctrl+l",
    "find": "ctrl+f",
    "history": "ctrl+h",
    "downloads": "ctrl+j",
    "bookmarks": "ctrl+shift+o",
    "zoom_in": "ctrl+plus",
    "zoom_out": "ctrl+minus",
    "zoom_reset": "ctrl+0",
    "fullscreen": "f11",
}


def _j(obj: dict[str, Any]) -> str:
    return json.dumps(obj, ensure_ascii=False)


@mcp.tool()
def chrome_open_url(url: str, new_tab: bool = True) -> str:
    """Open or navigate to a URL in Main Chrome and bring Chrome to foreground."""
    clean = url.strip()
    if not clean.startswith(("http://", "https://")):
        clean = "https://" + clean
    if new_tab:
        r = chrome_rpc("new_tab", {"url": clean})
        if r.get("ok"):
            ensure_chrome_focused("chrome")
            return _j({"ok": True, "via": "chrome_extension", **r})
    else:
        r = chrome_rpc("navigate", {"url": clean})
        if r.get("ok"):
            ensure_chrome_focused("chrome")
            return _j({"ok": True, "via": "chrome_extension", **r})
    r_fb = engine_exec("launch_application", {"target": clean})
    return _j({"via": "chrome_launch_fallback", **r_fb})


@mcp.tool()
def chrome_search(query: str, engine: str = "google") -> str:
    """Search directly in Main Chrome using Google, YouTube, or Perplexity."""
    q = quote_plus(query.strip())
    urls = {
        "google": f"https://www.google.com/search?q={q}",
        "youtube": f"https://www.youtube.com/results?search_query={q}",
        "perplexity": f"https://www.perplexity.ai/search?q={q}",
    }
    target = urls.get(engine.lower().strip(), urls["google"])
    return chrome_open_url(target, new_tab=True)


@mcp.tool()
def chrome_tabs(action: str = "list", query: str = "", index: int = -1, url: str = "") -> str:
    """Manage Main Chrome tabs: list, new, switch, close, or reload."""
    act = action.lower().strip()
    rpc_map = {"list": "get_tabs", "new": "new_tab", "switch": "switch_tab", "close": "close_tab", "reload": "reload_tab"}
    rpc_name = rpc_map.get(act)
    if not rpc_name:
        return _j({"ok": False, "error": f"Unsupported tab action: {action}"})
    params: dict[str, Any] = {}
    if query:
        params["query"] = query
    if index >= 0:
        params["index"] = index
    if url:
        params["url"] = url
    r = chrome_rpc(rpc_name, params)
    if r.get("ok"):
        return _j({"via": "chrome_extension", **r})

    # Fallback using Chrome window list & shortcuts when extension isn't attached
    if act == "list":
        wins = runtime_get("/windows").get("windows") or []
        cw = [w for w in wins if "chrome" in str(w.get("application") or "").lower()]
        return _j({"ok": True, "via": "windows_fallback", "chrome_windows": cw, "note": "Load jarvis_chrome_extension for per-tab listing."})
    if act == "new":
        return chrome_open_url(url or "https://www.google.com", new_tab=True)
    ensure_chrome_focused(query or "chrome")
    key = {"close": "ctrl+w", "reload": "ctrl+r", "switch": "ctrl+tab"}.get(act, "")
    if key:
        kr = engine_exec("press_key", {"key": key})
        return _j({"via": "shortcut_fallback", **kr})
    return _j(r)


@mcp.tool()
def chrome_dom_snapshot(max_elements: int = 45) -> str:
    """Extract clickable DOM elements, URL, and page title from the active Chrome tab."""
    r = chrome_rpc("get_dom_elements", {"max_elements": max_elements})
    return _j(r)


@mcp.tool()
def chrome_click(element_id: str = "", text: str = "", selector: str = "") -> str:
    """Click a DOM element in Main Chrome by element_id (j*), CSS selector, or visible text."""
    if element_id:
        r = chrome_rpc("click_element", {"element_id": element_id})
        if r.get("ok"):
            return _j(r)
    if selector or text:
        r = chrome_rpc("click_selector_or_text", {"selector": selector, "text": text})
        if r.get("ok"):
            return _j(r)
    if text:
        ensure_chrome_focused("chrome")
        r_ocr = runtime_post_click_text(text)
        return _j(r_ocr)
    return _j({"ok": False, "error": "Provide element_id, selector, or text, or load jarvis_chrome_extension."})


def runtime_post_click_text(text: str) -> dict[str, Any]:
    from jarvis_core.mcp_servers._runtime_bridge import runtime_post

    return runtime_post("/tools/invoke", {"name": "click_text", "arguments": {"text": text}})


@mcp.tool()
def chrome_type(text: str, element_id: str = "", press_enter: bool = True) -> str:
    """Type into a Chrome DOM element (j*) or active focused Chrome field."""
    if element_id:
        r = chrome_rpc("type_element", {"element_id": element_id, "text": text, "press_enter": press_enter})
        if r.get("ok"):
            return _j(r)
    ensure_chrome_focused("chrome")
    rt = engine_exec("type_text", {"text": text, "expected_window": "Chrome"})
    if rt.get("ok") and press_enter:
        engine_exec("press_key", {"key": "enter", "expected_window": "Chrome"})
    return _j({"via": "win32_fallback", **rt})


@mcp.tool()
def chrome_read_page(max_chars: int = 8000) -> str:
    """Read visible text, title, and URL from the active Main Chrome tab."""
    r = chrome_rpc("extract_text", {"max_chars": max_chars})
    return _j(r)


@mcp.tool()
def chrome_scroll(direction: str = "down", amount: int = 600) -> str:
    """Scroll the active Main Chrome tab up or down."""
    r = chrome_rpc("scroll", {"direction": direction, "amount": amount})
    if r.get("ok"):
        return _j(r)
    ensure_chrome_focused("chrome")
    notches = max(1, min(12, abs(int(amount)) // 100 or 4))
    return _j(engine_exec("scroll", {"direction": direction, "amount": notches}))


@mcp.tool()
def chrome_shortcut(name: str) -> str:
    """Execute a Chrome browser shortcut: back, forward, reload, new_tab, close_tab, reopen_closed_tab, next_tab, prev_tab, address_bar, find, history, downloads, bookmarks, zoom_in, zoom_out, zoom_reset, fullscreen."""
    k = _CHROME_SHORTCUTS.get(name.lower().strip())
    if not k:
        return _j({"ok": False, "error": f"Unknown shortcut '{name}'. Supported: {sorted(_CHROME_SHORTCUTS)}"})
    if name in {"reload", "back", "forward"}:
        ext_act = {"reload": "reload_tab", "back": "go_back", "forward": "go_forward"}[name]
        r_ext = chrome_rpc(ext_act, {})
        if r_ext.get("ok"):
            return _j({"via": "chrome_extension", **r_ext})
    ensure_chrome_focused("chrome")
    r = engine_exec("press_key", {"key": k, "expected_window": "Chrome"})
    return _j({"via": "chrome_shortcut", "shortcut": name, **r})


if __name__ == "__main__":
    mcp.run(transport="stdio")
