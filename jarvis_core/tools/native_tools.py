"""Native Windows, Main Chrome, Filesystem, and Research Tool Adapters."""

from __future__ import annotations

import asyncio
from html import unescape
from pathlib import Path
import re
import shutil
import subprocess
import time
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

import httpx

from jarvis_core.agents.router import model_router
from jarvis_core.control.browser import main_chrome_bridge
from jarvis_core.control.scheduler import desktop_scheduler
from jarvis_core.control.uia_actions import uia_click_control, uia_read_text, uia_set_text_control
from jarvis_core.control.system_ctrl import (
    control_brightness,
    control_media,
    control_power,
    control_volume,
    get_system_status,
    open_settings_panel,
)
from jarvis_core.control.win32_input import (
    DisplayMapping,
    click_mouse,
    focus_window,
    get_clipboard_text,
    launch_application,
    press_key_combo,
    scroll_mouse,
    send_unicode_text,
    set_clipboard_text,
    set_window_state,
)
from jarvis_core.perception.capture import capture_manager
from jarvis_core.perception.screen_state import (
    build_screen_state,
    find_cached_element_by_text,
    get_cached_element,
    run_on_uia_thread,
)

from .registry import ToolRegistry, ToolSpec, tool_registry


def register_native_tools(registry: ToolRegistry | None = None) -> int:
    """Register all built-in deterministic native tools into ToolRegistry."""
    reg = registry or tool_registry

    async def _observe(_args: dict[str, Any]) -> dict[str, Any]:
        st = await build_screen_state(allow_ocr_fallback=True, refresh_capture=False)
        return {"ok": True, "screen_state": st.model_dump()}

    async def _launch_app(args: dict[str, Any]) -> dict[str, Any]:
        return await desktop_scheduler.run_exclusive(
            agent_id="tool:launch_application",
            action_name="launch_application",
            coro_fn=lambda: asyncio.to_thread(launch_application, str(args["target"])),
            requires_physical_input=False,
        )

    async def _focus_win(args: dict[str, Any]) -> dict[str, Any]:
        return await desktop_scheduler.run_exclusive(
            agent_id="tool:focus_window",
            action_name="focus_window",
            coro_fn=lambda: asyncio.to_thread(focus_window, str(args["target"])),
            requires_physical_input=False,
        )

    async def _win_state(args: dict[str, Any]) -> dict[str, Any]:
        return await desktop_scheduler.run_exclusive(
            agent_id="tool:window_state",
            action_name="window_state",
            coro_fn=lambda: asyncio.to_thread(set_window_state, str(args["target"]), state=str(args["state"])),
            requires_physical_input=False,
        )

    async def _type_text(args: dict[str, Any]) -> dict[str, Any]:
        return await desktop_scheduler.run_exclusive(
            agent_id="tool:type_text",
            action_name="type_text",
            coro_fn=lambda: asyncio.to_thread(lambda: {"ok": send_unicode_text(str(args["text"])) >= 0, "chars": len(str(args["text"]))}),
            expected_window=args.get("expected_window"),
            requires_physical_input=True,
        )

    async def _press_key(args: dict[str, Any]) -> dict[str, Any]:
        return await desktop_scheduler.run_exclusive(
            agent_id="tool:press_key",
            action_name="press_key",
            coro_fn=lambda: asyncio.to_thread(lambda: {"ok": True, "keys": press_key_combo(str(args["key"]))}),
            expected_window=args.get("expected_window"),
            requires_physical_input=True,
        )

    async def _click(args: dict[str, Any]) -> dict[str, Any]:
        rx, ry = args.get("x"), args.get("y")
        if bool(args.get("norm1000", False)) and rx is not None and ry is not None:
            rx, ry = DisplayMapping.for_monitor(1).norm1000_to_global(float(rx), float(ry))
        return await desktop_scheduler.run_exclusive(
            agent_id="tool:click",
            action_name="click",
            coro_fn=lambda: asyncio.to_thread(
                lambda: {"ok": True, **click_mouse(rx, ry, button=str(args.get("button", "left")), clicks=int(args.get("clicks", 1)))}
            ),
            expected_window=args.get("expected_window"),
            requires_physical_input=True,
        )

    async def _scroll(args: dict[str, Any]) -> dict[str, Any]:
        return await desktop_scheduler.run_exclusive(
            agent_id="tool:scroll",
            action_name="scroll",
            coro_fn=lambda: asyncio.to_thread(
                lambda: {"ok": True, **scroll_mouse(int(args.get("amount", 4)), direction=str(args.get("direction", "down")))}
            ),
            requires_physical_input=True,
        )

    async def _uia_click(args: dict[str, Any]) -> dict[str, Any]:
        return await desktop_scheduler.run_exclusive(
            agent_id="tool:uia_click",
            action_name="uia_click",
            coro_fn=lambda: run_on_uia_thread(
                uia_click_control,
                name=str(args.get("name", "")),
                automation_id=str(args.get("automation_id", "")),
                control_type=str(args.get("control_type", "")),
            ),
            requires_physical_input=True,
        )

    async def _uia_set(args: dict[str, Any]) -> dict[str, Any]:
        return await desktop_scheduler.run_exclusive(
            agent_id="tool:uia_set_text",
            action_name="uia_set_text",
            coro_fn=lambda: run_on_uia_thread(
                uia_set_text_control,
                text=str(args["text"]),
                name=str(args.get("name", "")),
                automation_id=str(args.get("automation_id", "")),
                control_type=str(args.get("control_type", "Edit")),
            ),
            requires_physical_input=True,
        )

    async def _browser_op(op: str, args: dict[str, Any]) -> dict[str, Any]:
        return await main_chrome_bridge.exec_action(op, args)

    async def _read_file(args: dict[str, Any]) -> dict[str, Any]:
        p = Path(str(args["path"])).expanduser()
        if not p.is_file():
            return {"ok": False, "error": f"File not found: {p}"}
        max_chars = int(args.get("max_chars", 20000))
        return {"ok": True, "path": str(p), "content": p.read_text(encoding="utf-8", errors="replace")[:max_chars]}

    async def _write_file(args: dict[str, Any]) -> dict[str, Any]:
        p = Path(str(args["path"])).expanduser()
        p.parent.mkdir(parents=True, exist_ok=True)
        content = str(args["content"])
        p.write_text(content, encoding="utf-8")
        return {"ok": True, "path": str(p), "bytes": len(content.encode("utf-8"))}

    async def _list_files(args: dict[str, Any]) -> dict[str, Any]:
        p = Path(str(args.get("path", "."))).expanduser()
        if not p.is_dir():
            return {"ok": False, "error": f"Directory not found: {p}"}
        pattern = str(args.get("pattern", "*"))
        items = [{"name": item.name, "is_dir": item.is_dir()} for item in sorted(p.glob(pattern))[:150]]
        return {"ok": True, "path": str(p), "items": items}

    async def _create_folder(args: dict[str, Any]) -> dict[str, Any]:
        p = Path(str(args["path"])).expanduser()
        p.mkdir(parents=True, exist_ok=True)
        return {"ok": True, "path": str(p)}

    async def _move_path(args: dict[str, Any]) -> dict[str, Any]:
        src = Path(str(args["source"])).expanduser()
        dst = Path(str(args["destination"])).expanduser()
        if not src.exists():
            return {"ok": False, "error": f"Source not found: {src}"}
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dst))
        return {"ok": True, "source": str(src), "destination": str(dst)}

    async def _delete_path(args: dict[str, Any]) -> dict[str, Any]:
        p = Path(str(args["path"])).expanduser()
        if not p.exists():
            return {"ok": False, "error": f"Path not found: {p}"}
        if p.is_dir():
            shutil.rmtree(p)
        else:
            p.unlink()
        return {"ok": True, "deleted": str(p)}

    async def _run_command(args: dict[str, Any]) -> dict[str, Any]:
        cmd = str(args["command"])
        cwd = str(args.get("cwd") or ".")
        proc = await asyncio.to_thread(
            subprocess.run,
            cmd,
            shell=True,
            cwd=cwd,
            capture_output=True,
            text=True,
            timeout=int(args.get("timeout_s", 25)),
        )
        return {
            "ok": proc.returncode == 0,
            "returncode": proc.returncode,
            "stdout": proc.stdout[-8000:],
            "stderr": proc.stderr[-4000:],
        }

    async def _fetch_url(args: dict[str, Any]) -> dict[str, Any]:
        url = str(args["url"]).strip()
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(7.5, connect=2.5),
            follow_redirects=True,
            headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/136.0.0.0"},
        ) as client:
            # Fast structured GitHub repo metadata + README path when researching open-source projects
            gh = re.match(r"^https?://(?:www\.)?github\.com/([^/]+)/([^/?#]+?)(?:\.git)?/?$", url, re.I)
            if gh:
                owner, repo = gh.group(1), gh.group(2)
                try:
                    meta_r, readme_r = await asyncio.gather(
                        client.get(f"https://api.github.com/repos/{owner}/{repo}", headers={"Accept": "application/vnd.github+json"}),
                        client.get(f"https://raw.githubusercontent.com/{owner}/{repo}/HEAD/README.md"),
                        return_exceptions=True,
                    )
                    parts: list[str] = []
                    if isinstance(meta_r, httpx.Response) and meta_r.is_success:
                        mj = meta_r.json()
                        parts.append(
                            f"GitHub Repo: {mj.get('full_name')} | Stars: {mj.get('stargazers_count')} | "
                            f"Language: {mj.get('language')} | Updated: {mj.get('updated_at')}\n"
                            f"Description: {mj.get('description') or ''}"
                        )
                    if isinstance(readme_r, httpx.Response) and readme_r.is_success:
                        parts.append(readme_r.text[:12000])
                    if parts:
                        return {"ok": True, "status": 200, "url": url, "text": "\n\n".join(parts)[:15000]}
                except Exception:
                    pass

            r = await client.get(url)
            raw = r.text
            # Prefer main/article content if present to reduce navbar/footer noise
            main_m = re.search(r"<(?:main|article)[^>]*>([\s\S]*?)</(?:main|article)>", raw, flags=re.I)
            body_html = main_m.group(1) if (main_m and len(main_m.group(1)) > 600) else raw
            cleaned = re.sub(r"<(script|style|noscript|svg|nav|footer)[^>]*>[\s\S]*?</\1>", " ", body_html, flags=re.I)
            cleaned = re.sub(r"<[^>]+>", " ", cleaned)
            cleaned = unescape(re.sub(r"\s+", " ", cleaned)).strip()
            return {"ok": r.status_code < 400, "status": r.status_code, "url": str(r.url), "text": cleaned[:15000]}

    async def _web_search(args: dict[str, Any]) -> dict[str, Any]:
        query = str(args["query"]).strip()
        max_results = max(1, min(12, int(args.get("max_results", 6))))
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/136.0.0.0 Safari/537.36",
            "Accept-Language": "en-US,en;q=0.9",
        }
        q_low = query.lower()
        is_tech = bool(re.search(r"\b(open[- ]source|github|repo|model|ai|voice|stt|tts|speech|llm|python|sdk|framework|library|api|benchmark|arxiv|paper)\b", q_low))

        async with httpx.AsyncClient(timeout=httpx.Timeout(7.5, connect=2.5), follow_redirects=True, headers=headers) as client:
            async def _ddg() -> list[dict[str, str]]:
                out: list[dict[str, str]] = []
                try:
                    r = await client.post("https://html.duckduckgo.com/html/", data={"q": query})
                    if r.status_code < 400:
                        links = re.findall(r'<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)</a>', r.text)
                        snippets = re.findall(r'<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)</a>', r.text)
                        for idx, (href, raw_title) in enumerate(links[:max_results]):
                            url = unescape(href)
                            if "uddg=" in url:
                                qs = parse_qs(urlparse(url).query)
                                if "uddg" in qs:
                                    url = unquote(qs["uddg"][0])
                            title = unescape(re.sub(r"<[^>]+>", "", raw_title)).strip()
                            snip = unescape(re.sub(r"<[^>]+>", "", snippets[idx])).strip() if idx < len(snippets) else ""
                            if url.startswith("http") and "duckduckgo.com/y.js" not in url:
                                out.append({"title": title, "url": url, "snippet": snip, "source": "duckduckgo"})
                except Exception:
                    pass
                return out

            async def _bing() -> list[dict[str, str]]:
                out: list[dict[str, str]] = []
                q_terms = [t for t in re.findall(r"[a-z0-9]{3,}", q_low) if t not in {"the", "and", "for", "with", "what", "how", "latest", "best"}]
                try:
                    from urllib.parse import quote_plus

                    r = await client.get(f"https://www.bing.com/search?q={quote_plus(query)}&count=8&mkt=en-US&setlang=en")
                    if r.status_code < 400:
                        for block in re.findall(r'<li class="b_algo"[\s\S]*?</li>', r.text)[:max_results]:
                            am = re.search(r'<h2[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)</a>', block)
                            if not am:
                                continue
                            href = unescape(am.group(1))
                            if "bing.com/ck/" in href:
                                um = re.search(r"[?&]u=([^&]+)", href)
                                if um:
                                    import base64
                                    raw_u = unquote(um.group(1))
                                    if raw_u and not raw_u.startswith("http"):
                                        raw_u = raw_u[2:] if raw_u.startswith("a1") else raw_u
                                    try:
                                        pad = "=" * (-len(raw_u) % 4)
                                        dec = base64.urlsafe_b64decode(raw_u + pad).decode("utf-8", errors="ignore")
                                        if dec.startswith("http"):
                                            href = dec
                                    except Exception:
                                        pass
                            if not href.startswith("http") or "bing.com" in href:
                                continue
                            pm = re.search(r"<p[^>]*>([\s\S]*?)</p>", block)
                            title = unescape(re.sub(r"<[^>]+>", "", am.group(2))).strip()
                            snip = unescape(re.sub(r"<[^>]+>", "", pm.group(1))).strip() if pm else ""
                            hay = f"{title} {snip} {href}".lower()
                            if q_terms and not any(t in hay for t in q_terms):
                                continue
                            out.append({"title": title, "url": href, "snippet": snip, "source": "bing"})
                except Exception:
                    pass
                return out

            async def _github() -> list[dict[str, str]]:
                if not is_tech:
                    return []
                out: list[dict[str, str]] = []
                try:
                    from urllib.parse import quote_plus
                    gh_q = re.sub(r"\b(latest|best|compare|comparison|research|open[- ]source|technologies|models|2025|2026)\b", " ", q_low)
                    gh_q = re.sub(r"\s+", " ", gh_q).strip() or query[:80]
                    r = await client.get(
                        f"https://api.github.com/search/repositories?q={quote_plus(gh_q)}&sort=stars&per_page=4",
                        headers={"Accept": "application/vnd.github+json"},
                    )
                    if r.is_success:
                        for item in (r.json().get("items") or [])[:4]:
                            out.append({
                                "title": f"{item.get('full_name')} ({item.get('stargazers_count', 0)} stars)",
                                "url": str(item.get("html_url") or ""),
                                "snippet": str(item.get("description") or "")[:240],
                                "source": "github",
                            })
                except Exception:
                    pass
                return out

            async def _arxiv() -> list[dict[str, str]]:
                if not is_tech:
                    return []
                out: list[dict[str, str]] = []
                try:
                    from urllib.parse import quote_plus
                    r = await client.get(f"https://export.arxiv.org/api/query?search_query=all:{quote_plus(query[:100])}&max_results=3")
                    if r.is_success:
                        for entry in re.findall(r"<entry>([\s\S]*?)</entry>", r.text)[:3]:
                            tm = re.search(r"<title>([\s\S]*?)</title>", entry)
                            idm = re.search(r"<id>([\s\S]*?)</id>", entry)
                            sm = re.search(r"<summary>([\s\S]*?)</summary>", entry)
                            if tm and idm:
                                out.append({
                                    "title": re.sub(r"\s+", " ", tm.group(1)).strip(),
                                    "url": idm.group(1).strip(),
                                    "snippet": re.sub(r"\s+", " ", sm.group(1)).strip()[:240] if sm else "",
                                    "source": "arxiv",
                                })
                except Exception:
                    pass
                return out

            buckets = await asyncio.gather(_ddg(), _github(), _arxiv(), _bing(), return_exceptions=True)
            merged: list[dict[str, str]] = []
            seen_urls: set[str] = set()
            # Interleave across engines so top results reflect diverse authoritative sources
            lists = [b for b in buckets if isinstance(b, list)]
            max_len = max((len(b) for b in lists), default=0)
            for idx in range(max_len):
                for b in lists:
                    if idx < len(b):
                        u = b[idx].get("url", "").rstrip("/")
                        if u and u not in seen_urls:
                            seen_urls.add(u)
                            merged.append(b[idx])
                            if len(merged) >= max_results:
                                break
                if len(merged) >= max_results:
                    break
        return {"ok": bool(merged), "query": query, "results": merged, **({"error": "No search results returned"} if not merged else {})}

    async def _uia_read(args: dict[str, Any]) -> dict[str, Any]:
        return await run_on_uia_thread(
            uia_read_text,
            name=str(args.get("name", "")),
            automation_id=str(args.get("automation_id", "")),
            control_type=str(args.get("control_type", "")),
        )

    async def _get_clip(_args: dict[str, Any]) -> dict[str, Any]:
        txt = await asyncio.to_thread(get_clipboard_text)
        return {"ok": True, "text": txt}

    async def _set_clip(args: dict[str, Any]) -> dict[str, Any]:
        ok = await asyncio.to_thread(set_clipboard_text, str(args["text"]))
        return {"ok": ok}

    async def _search_files(args: dict[str, Any]) -> dict[str, Any]:
        root = Path(str(args.get("root", "."))).expanduser()
        q = str(args.get("query", "")).lower()
        if not root.is_dir():
            return {"ok": False, "error": f"Directory not found: {root}"}
        matches = [str(p) for p in root.rglob("*") if q in p.name.lower()][:50]
        return {"ok": True, "matches": matches}

    async def _see_screen(args: dict[str, Any]) -> dict[str, Any]:
        question = str(args.get("question") or "Describe the active window, visible UI state, and any dialogs or errors on screen.")
        st = await build_screen_state(allow_ocr_fallback=True, refresh_capture=True)
        if st.privacy_protected:
            return {"ok": True, "privacy_protected": True, "summary": "Screen observation skipped because a protected password/vault application is active."}
        shot = capture_manager.get_som_jpeg_b64([e.model_dump() for e in st.visible_elements], max_dim=1280, quality=74, refresh=True)
        if not shot.get("image_b64"):
            return {"ok": False, "error": "Unable to capture live screen frame."}
        res = await model_router.complete_json(
            system=(
                "You are JARVIS live vision observer. Inspect the current Set-of-Mark annotated laptop frame and answer accurately.\n"
                'Return STRICT JSON: {"summary":"...","active_app":"...","visible_targets":["..."],"dialogs":["..."]}'
            ),
            user=f"Window: {st.active_window} ({st.application})\nElements: {len(st.visible_elements)}\nQuestion: {question}",
            tier="vision",
            image_b64=shot["image_b64"],
        )
        return {"ok": True, "window": st.active_window, "application": st.application, **res}

    async def _vision_click(args: dict[str, Any]) -> dict[str, Any]:
        target_desc = str(args["target"]).strip()
        st = await build_screen_state(allow_ocr_fallback=True, refresh_capture=True)
        if st.privacy_protected:
            return {"ok": False, "error": "Cannot click inside a privacy-protected password/vault application."}
        win_rect = None
        if st.window_handle:
            from jarvis_core.control.win32_input import get_active_window_info
            win_rect = (await asyncio.to_thread(get_active_window_info)).get("rect")
        shot = capture_manager.get_som_jpeg_b64(
            [e.model_dump() for e in st.visible_elements],
            max_dim=1280,
            quality=80,
            refresh=True,
            crop_rect=win_rect if isinstance(win_rect, dict) else None,
        )
        if not shot.get("image_b64"):
            return {"ok": False, "error": "Unable to capture live screen frame."}
        iw, ih = int(shot["img_width"]), int(shot["img_height"])
        loc = await model_router.complete_json(
            system=(
                f"Locate the exact UI element on this {iw}x{ih} Set-of-Mark annotated window image.\n"
                "You may either return the element_id (like u5 or o12) OR exact pixel (x, y) in this image.\n"
                'Return STRICT JSON ONLY: {"found": true, "element_id": "...", "x": <int>, "y": <int>, "label": "..."} '
                'or {"found": false, "reason": "..."}'
            ),
            user=f"Target UI element: {target_desc}",
            tier="vision",
            image_b64=shot["image_b64"],
            temperature=0.0,
            vision_detail="high",
        )
        if not loc.get("found"):
            return {"ok": False, "error": f"Visual target not found: {loc.get('reason') or target_desc}"}
        eid = str(loc.get("element_id") or "").strip()
        cached = get_cached_element(eid) if eid else None
        if cached and cached.rect:
            dx = cached.rect["x"] + cached.rect["w"] // 2
            dy = cached.rect["y"] + cached.rect["h"] // 2
        elif "x" in loc and "y" in loc:
            ox = int(shot.get("crop_origin_x") or 0)
            oy = int(shot.get("crop_origin_y") or 0)
            sw = int(shot.get("crop_width") or iw)
            sh = int(shot.get("crop_height") or ih)
            dx = int(round(ox + float(loc["x"]) * sw / max(1, iw)))
            dy = int(round(oy + float(loc["y"]) * sh / max(1, ih)))
        else:
            return {"ok": False, "error": f"No coordinates returned for: {target_desc}"}
        return await desktop_scheduler.run_exclusive(
            agent_id="tool:vision_click",
            action_name="vision_click",
            coro_fn=lambda: asyncio.to_thread(
                lambda: {"ok": True, "label": loc.get("label", target_desc), **click_mouse(dx, dy, button=str(args.get("button", "left")), clicks=int(args.get("clicks", 1)))}
            ),
            requires_physical_input=True,
        )

    async def _click_element(args: dict[str, Any]) -> dict[str, Any]:
        eid = str(args["element_id"]).strip()
        el = get_cached_element(eid)
        if not el:
            return {"ok": False, "error": f"Unknown/stale element_id '{eid}'. Call observe_screen first."}
        if el.source == "browser_dom":
            return await main_chrome_bridge.exec_action("browser_click", {"element_id": eid})
        if el.source == "windows_uia" and el.label and el.label != "[Protected Password Field]":
            r_uia = await desktop_scheduler.run_exclusive(
                agent_id="tool:click_element",
                action_name="uia_click",
                coro_fn=lambda: run_on_uia_thread(uia_click_control, name=el.label, automation_id=el.automation_id),
                requires_physical_input=True,
            )
            if r_uia.get("ok"):
                return r_uia
        if el.rect:
            dx = el.rect["x"] + el.rect["w"] // 2
            dy = el.rect["y"] + el.rect["h"] // 2
            return await desktop_scheduler.run_exclusive(
                agent_id="tool:click_element",
                action_name="click_element",
                coro_fn=lambda: asyncio.to_thread(
                    lambda: {"ok": True, "element_id": eid, "label": el.label, **click_mouse(dx, dy, button=str(args.get("button", "left")), clicks=int(args.get("clicks", 1)))}
                ),
                requires_physical_input=True,
            )
        return {"ok": False, "error": f"Element '{eid}' has no clickable bounds."}

    async def _type_into(args: dict[str, Any]) -> dict[str, Any]:
        eid = str(args["element_id"]).strip()
        text = str(args["text"])
        press_enter = bool(args.get("press_enter", False))
        clear_first = bool(args.get("clear_first", True))
        el = get_cached_element(eid)
        if not el:
            return {"ok": False, "error": f"Unknown/stale element_id '{eid}'. Call observe_screen first."}
        if el.source == "browser_dom":
            return await main_chrome_bridge.exec_action("browser_type", {"element_id": eid, "text": text, "press_enter": press_enter})
        if not el.rect:
            return {"ok": False, "error": f"Element '{eid}' has no bounding box to focus."}
        dx = el.rect["x"] + el.rect["w"] // 2
        dy = el.rect["y"] + el.rect["h"] // 2

        def _focus_and_type() -> dict[str, Any]:
            click_mouse(dx, dy, button="left", clicks=1, smooth=True)
            time.sleep(0.05)
            if clear_first:
                press_key_combo("ctrl+a")
                time.sleep(0.02)
                press_key_combo("backspace")
                time.sleep(0.02)
            sent = send_unicode_text(text)
            if press_enter:
                time.sleep(0.06)
                press_key_combo("enter")
            return {"ok": sent > 0 or not text, "element_id": eid, "chars": len(text), "x": dx, "y": dy}

        return await desktop_scheduler.run_exclusive(
            agent_id="tool:type_into",
            action_name="type_into",
            coro_fn=lambda: asyncio.to_thread(_focus_and_type),
            requires_physical_input=True,
        )

    async def _click_text(args: dict[str, Any]) -> dict[str, Any]:
        q = str(args["text"]).strip()
        el = find_cached_element_by_text(q)
        if not el:
            await build_screen_state(allow_ocr_fallback=True, refresh_capture=True)
            el = find_cached_element_by_text(q)
        if not el or not el.rect:
            return {"ok": False, "error": f"Visible text '{q}' not found on active window."}
        dx = el.rect["x"] + el.rect["w"] // 2
        dy = el.rect["y"] + el.rect["h"] // 2
        return await desktop_scheduler.run_exclusive(
            agent_id="tool:click_text",
            action_name="click_text",
            coro_fn=lambda: asyncio.to_thread(lambda: {"ok": True, "matched": el.label, "source": el.source, **click_mouse(dx, dy)}),
            requires_physical_input=True,
        )

    async def _sys_vol(args: dict[str, Any]) -> dict[str, Any]:
        return await asyncio.to_thread(
            control_volume,
            action=str(args.get("action") or "set"),
            level=int(args["level"]) if args.get("level") is not None else None,
            steps=int(args.get("steps") or 5),
        )

    async def _sys_bright(args: dict[str, Any]) -> dict[str, Any]:
        return await asyncio.to_thread(
            control_brightness,
            action=str(args.get("action") or "get"),
            level=int(args["level"]) if args.get("level") is not None else None,
            step=int(args.get("step") or 15),
        )

    async def _sys_media(args: dict[str, Any]) -> dict[str, Any]:
        return await asyncio.to_thread(control_media, action=str(args.get("action") or "play_pause"))

    async def _sys_status(_args: dict[str, Any]) -> dict[str, Any]:
        return await asyncio.to_thread(get_system_status)

    async def _sys_settings(args: dict[str, Any]) -> dict[str, Any]:
        return await asyncio.to_thread(open_settings_panel, str(args["panel"]))

    async def _sys_power(args: dict[str, Any]) -> dict[str, Any]:
        return await asyncio.to_thread(control_power, str(args["action"]))

    specs = [
        ToolSpec("observe_screen", "Capture current structured ScreenState (DOM -> UIA -> local OCR, zero screenshots).", {"type": "object", "properties": {}}, _observe, tags=["perception", "desktop"]),
        ToolSpec("launch_application", "Open or focus a Windows application.", {"type": "object", "properties": {"target": {"type": "string"}}, "required": ["target"]}, _launch_app, tags=["desktop", "app"]),
        ToolSpec("focus_window", "Switch foreground focus to an open window.", {"type": "object", "properties": {"target": {"type": "string"}}, "required": ["target"]}, _focus_win, tags=["desktop", "window"]),
        ToolSpec("window_state", "Minimize, maximize, restore, or close a window.", {"type": "object", "properties": {"target": {"type": "string"}, "state": {"type": "string", "enum": ["minimize", "maximize", "restore", "close"]}}, "required": ["target", "state"]}, _win_state, tags=["desktop", "window"]),
        ToolSpec("type_text", "Type Unicode text at the active cursor via Win32 SendInput.", {"type": "object", "properties": {"text": {"type": "string"}, "expected_window": {"type": "string"}}, "required": ["text"]}, _type_text, tags=["desktop", "keyboard"]),
        ToolSpec("press_key", "Press a key or hotkey combo (e.g. ctrl+s, enter).", {"type": "object", "properties": {"key": {"type": "string"}, "expected_window": {"type": "string"}}, "required": ["key"]}, _press_key, tags=["desktop", "keyboard"]),
        ToolSpec("click", "Click mouse at (x, y). Set norm1000=true to use 0..1000 screen grid coordinates.", {"type": "object", "properties": {"x": {"type": "integer"}, "y": {"type": "integer"}, "norm1000": {"type": "boolean"}, "button": {"type": "string"}, "clicks": {"type": "integer"}}, "required": []}, _click, tags=["desktop", "mouse"]),
        ToolSpec("scroll", "Scroll screen vertically.", {"type": "object", "properties": {"direction": {"type": "string"}, "amount": {"type": "integer"}}, "required": []}, _scroll, tags=["desktop", "mouse"]),
        ToolSpec("uia_click", "Click a Windows UI Automation control semantically by name/automation_id/type.", {"type": "object", "properties": {"name": {"type": "string"}, "automation_id": {"type": "string"}, "control_type": {"type": "string"}}, "required": []}, _uia_click, tags=["desktop", "uia"]),
        ToolSpec("uia_set_text", "Set text in a Windows UI Automation input control semantically.", {"type": "object", "properties": {"text": {"type": "string"}, "name": {"type": "string"}, "automation_id": {"type": "string"}, "control_type": {"type": "string"}}, "required": ["text"]}, _uia_set, tags=["desktop", "uia"]),
        ToolSpec("browser_tabs", "List, open (optionally silent background=true), switch, or close Main Chrome tabs.", {"type": "object", "properties": {"action": {"type": "string", "enum": ["list", "new", "switch", "close"]}, "url": {"type": "string"}, "index": {"type": "integer"}, "query": {"type": "string"}, "tab_id": {"type": "integer"}, "background": {"type": "boolean"}}, "required": ["action"]}, lambda a: _browser_op("browser_tabs", a), tags=["browser", "chrome"]),
        ToolSpec("browser_navigate", "Navigate active or target Chrome tab (tab_id) to a URL.", {"type": "object", "properties": {"url": {"type": "string"}, "tab_id": {"type": "integer"}}, "required": ["url"]}, lambda a: _browser_op("browser_navigate", a), tags=["browser", "chrome"]),
        ToolSpec("browser_get_elements", "Extract interactive DOM elements from Main Chrome (supports background tab_id).", {"type": "object", "properties": {"max_elements": {"type": "integer"}, "tab_id": {"type": "integer"}}}, lambda a: _browser_op("browser_get_elements", a), tags=["browser", "chrome"]),
        ToolSpec("browser_click", "Click a Main Chrome DOM element by element_id (optional background tab_id).", {"type": "object", "properties": {"element_id": {"type": "string"}, "tab_id": {"type": "integer"}}, "required": ["element_id"]}, lambda a: _browser_op("browser_click", a), tags=["browser", "chrome"]),
        ToolSpec("browser_type", "Type into a Main Chrome DOM element (optional background tab_id) and optionally press Enter.", {"type": "object", "properties": {"element_id": {"type": "string"}, "text": {"type": "string"}, "press_enter": {"type": "boolean"}, "tab_id": {"type": "integer"}}, "required": ["element_id", "text"]}, lambda a: _browser_op("browser_type", a), tags=["browser", "chrome"]),
        ToolSpec("browser_scroll", "Scroll active or target Chrome tab (tab_id).", {"type": "object", "properties": {"direction": {"type": "string"}, "amount": {"type": "integer"}, "tab_id": {"type": "integer"}}}, lambda a: _browser_op("browser_scroll", a), tags=["browser", "chrome"]),
        ToolSpec("browser_extract", "Extract visible text from active or target Chrome tab (tab_id).", {"type": "object", "properties": {"max_chars": {"type": "integer"}, "tab_id": {"type": "integer"}}}, lambda a: _browser_op("browser_extract", a), tags=["browser", "chrome"]),
        ToolSpec("read_file", "Read contents of a local file.", {"type": "object", "properties": {"path": {"type": "string"}, "max_chars": {"type": "integer"}}, "required": ["path"]}, _read_file, tags=["files", "coding"]),
        ToolSpec("write_file", "Write or update a local file.", {"type": "object", "properties": {"path": {"type": "string"}, "content": {"type": "string"}}, "required": ["path", "content"]}, _write_file, tags=["files", "coding", "document"]),
        ToolSpec("list_files", "List files and folders in a directory.", {"type": "object", "properties": {"path": {"type": "string"}, "pattern": {"type": "string"}}, "required": ["path"]}, _list_files, tags=["files"]),
        ToolSpec("create_folder", "Create a folder (including parent folders).", {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]}, _create_folder, tags=["files"]),
        ToolSpec("move_path", "Move or rename a file or folder.", {"type": "object", "properties": {"source": {"type": "string"}, "destination": {"type": "string"}}, "required": ["source", "destination"]}, _move_path, tags=["files"]),
        ToolSpec("delete_path", "Delete a file or folder (requires confirmation).", {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]}, _delete_path, permission="confirm", tags=["files", "destructive"]),
        ToolSpec("run_command", "Execute a shell command in the workspace (requires confirmation).", {"type": "object", "properties": {"command": {"type": "string"}, "cwd": {"type": "string"}, "timeout_s": {"type": "integer"}}, "required": ["command"]}, _run_command, permission="confirm", timeout_s=30.0, tags=["coding", "terminal"]),
        ToolSpec("web_search", "Search the public web and return titles, URLs, and snippets.", {"type": "object", "properties": {"query": {"type": "string"}, "max_results": {"type": "integer"}}, "required": ["query"]}, _web_search, tags=["research", "web", "search"]),
        ToolSpec("fetch_url", "Fetch HTTP/HTTPS page text directly without opening a browser.", {"type": "object", "properties": {"url": {"type": "string"}}, "required": ["url"]}, _fetch_url, tags=["research", "web"]),
        ToolSpec("uia_read_text", "Read text or value from a Windows UI Automation control or active window.", {"type": "object", "properties": {"name": {"type": "string"}, "automation_id": {"type": "string"}, "control_type": {"type": "string"}}}, _uia_read, tags=["desktop", "uia", "read"]),
        ToolSpec("get_clipboard", "Read current text from the Windows clipboard.", {"type": "object", "properties": {}}, _get_clip, tags=["desktop", "clipboard"]),
        ToolSpec("set_clipboard", "Set text onto the Windows clipboard.", {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"]}, _set_clip, tags=["desktop", "clipboard"]),
        ToolSpec("search_files", "Search files recursively inside a directory.", {"type": "object", "properties": {"root": {"type": "string"}, "query": {"type": "string"}}, "required": ["root", "query"]}, _search_files, tags=["files", "search"]),
        ToolSpec("see_screen", "Look at the live laptop screen right now using WGC capture + Vision AI to understand what is visible.", {"type": "object", "properties": {"question": {"type": "string"}}}, _see_screen, tags=["perception", "vision", "live"]),
        ToolSpec("vision_click", "Visually locate a button/input/icon on the live screen and click it (use when DOM & UIA cannot find it).", {"type": "object", "properties": {"target": {"type": "string"}, "button": {"type": "string"}, "clicks": {"type": "integer"}}, "required": ["target"]}, _vision_click, tags=["desktop", "vision", "mouse"]),
        ToolSpec("click_element", "Click any observed ScreenElement ID (b*, u*, or o* OCR label) accurately inside any app.", {"type": "object", "properties": {"element_id": {"type": "string"}, "button": {"type": "string"}, "clicks": {"type": "integer"}}, "required": ["element_id"]}, _click_element, tags=["desktop", "browser", "click", "inside"]),
        ToolSpec("type_into", "Click an observed ScreenElement ID (b*, u*, or o*) to focus it, type text, and optionally press Enter.", {"type": "object", "properties": {"element_id": {"type": "string"}, "text": {"type": "string"}, "press_enter": {"type": "boolean"}}, "required": ["element_id", "text"]}, _type_into, tags=["desktop", "browser", "type", "inside"]),
        ToolSpec("click_text", "Find visible button/link/label text on the active window (UIA + WinRT OCR) and click it directly.", {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"]}, _click_text, tags=["desktop", "ocr", "click", "inside"]),
        ToolSpec("system_volume", "Control real Windows CoreAudio master/Bluetooth speaker volume: action=get|full|set|mute|unmute|up|down, optional level (0-100).", {"type": "object", "properties": {"action": {"type": "string", "enum": ["get", "full", "max", "set", "mute", "unmute", "up", "down"]}, "level": {"type": "integer"}, "steps": {"type": "integer"}}, "required": ["action"]}, _sys_vol, tags=["system", "volume", "sound", "audio", "laptop"]),
        ToolSpec("system_brightness", "Get or adjust laptop screen brightness: action=get|full|low|set|up|down, optional level (0-100).", {"type": "object", "properties": {"action": {"type": "string", "enum": ["get", "full", "max", "low", "min", "set", "up", "down"]}, "level": {"type": "integer"}, "step": {"type": "integer"}}, "required": ["action"]}, _sys_bright, tags=["system", "brightness", "display", "screen", "laptop"]),
        ToolSpec("media_control", "Control system audio/video media playback: play_pause, next, previous, stop.", {"type": "object", "properties": {"action": {"type": "string", "enum": ["play_pause", "play", "pause", "next", "previous", "stop"]}}, "required": ["action"]}, _sys_media, tags=["system", "media", "music", "audio"]),
        ToolSpec("system_status", "Read live laptop CPU, RAM, and battery/AC status.", {"type": "object", "properties": {}}, _sys_status, tags=["system", "health", "battery", "cpu", "ram"]),
        ToolSpec("open_settings_panel", "Open a Windows 11 Settings page (wifi, bluetooth, sound, display, battery, apps, privacy, update, darkmode).", {"type": "object", "properties": {"panel": {"type": "string"}}, "required": ["panel"]}, _sys_settings, tags=["system", "settings", "wifi", "bluetooth"]),
        ToolSpec("system_power", "Run laptop power control: lock, sleep, shutdown, restart, abort (requires confirmation).", {"type": "object", "properties": {"action": {"type": "string", "enum": ["lock", "sleep", "shutdown", "restart", "abort"]}}, "required": ["action"]}, _sys_power, permission="confirm", tags=["system", "power", "destructive"]),
    ]
    for s in specs:
        reg.register(s)
    return len(specs)
