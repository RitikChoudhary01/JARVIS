"""Official MCP v2 Server for Rich YouTube Search, Direct Playback, Controls & Transcripts.

Combines fast HTTP `ytInitialData` video resolution (~250ms) with Main Chrome Extension
in-page `<video>` control + Win32 Chrome YouTube shortcut fallback so JARVIS can
search, pick real videos, play, pause, seek, control speed/volume/captions, and read transcripts.
"""

from __future__ import annotations

from html import unescape
import json
import re
from typing import Any
from urllib.parse import parse_qs, quote_plus, urlparse

import httpx
from mcp.server.mcpserver import MCPServer

from jarvis_core.mcp_servers._runtime_bridge import (
    chrome_rpc,
    engine_exec,
    ensure_chrome_focused,
    runtime_get,
)

mcp = MCPServer("jarvis-youtube-mcp")

_UA = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/136.0.0.0 Safari/537.36",
    "Accept-Language": "en-US,en;q=0.9",
}

_YT_SHORTCUTS: dict[str, str] = {
    "play_pause": "k",
    "play": "k",
    "pause": "k",
    "mute": "m",
    "unmute": "m",
    "mute_toggle": "m",
    "seek_forward": "l",
    "seek_backward": "j",
    "next": "shift+n",
    "previous": "shift+p",
    "fullscreen": "f",
    "theater": "t",
    "miniplayer": "i",
    "captions": "c",
    "volume_up": "up",
    "volume_down": "down",
    "speed_up": "shift+.",
    "speed_down": "shift+,",
}


def _j(obj: dict[str, Any]) -> str:
    return json.dumps(obj, ensure_ascii=False)


def _extract_video_id(query_or_url: str) -> str | None:
    s = query_or_url.strip()
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", s):
        return s
    if s.startswith(("http://", "https://")):
        u = urlparse(s)
        qs = parse_qs(u.query)
        if qs.get("v"):
            return qs["v"][0]
        if "youtu.be" in u.netloc and u.path.strip("/"):
            return u.path.strip("/").split("/")[0]
        m = re.search(r"/(?:shorts|embed)/([A-Za-z0-9_-]{11})", u.path)
        if m:
            return m.group(1)
    return None


def _extract_yt_json(html: str, marker: str) -> dict[str, Any] | None:
    idx = html.find(marker)
    if idx < 0:
        return None
    brace_start = html.find("{", idx)
    if brace_start < 0:
        return None
    depth = 0
    in_str = False
    esc = False
    for pos in range(brace_start, min(len(html), brace_start + 1_500_000)):
        ch = html[pos]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                try:
                    return json.loads(html[brace_start : pos + 1])
                except Exception:
                    return None
    return None


def _walk_video_renderers(node: Any, out: list[dict[str, Any]], limit: int) -> None:
    if len(out) >= limit:
        return
    if isinstance(node, dict):
        vr = node.get("videoRenderer")
        if isinstance(vr, dict) and vr.get("videoId"):
            vid = str(vr["videoId"])
            runs = (vr.get("title") or {}).get("runs") or []
            title = "".join(str(r.get("text") or "") for r in runs) or str((vr.get("title") or {}).get("simpleText") or "")
            chan_runs = (vr.get("ownerText") or {}).get("runs") or []
            channel = "".join(str(r.get("text") or "") for r in chan_runs)
            duration = str((vr.get("lengthText") or {}).get("simpleText") or "LIVE")
            views = str((vr.get("shortViewCountText") or {}).get("simpleText") or "")
            out.append({
                "index": len(out) + 1,
                "video_id": vid,
                "title": title.strip(),
                "channel": channel.strip(),
                "duration": duration,
                "views": views,
                "watch_url": f"https://www.youtube.com/watch?v={vid}",
            })
            return
        for v in node.values():
            _walk_video_renderers(v, out, limit)
    elif isinstance(node, list):
        for item in node:
            _walk_video_renderers(item, out, limit)


@mcp.tool()
def yt_search_videos(query: str, max_results: int = 6) -> str:
    """Search YouTube and return real video titles, channels, durations, video IDs, and direct watch URLs."""
    q = query.strip()
    if not q:
        return _j({"ok": False, "error": "Empty search query."})
    limit = max(1, min(12, int(max_results)))
    url = f"https://www.youtube.com/results?search_query={quote_plus(q)}"
    try:
        r = httpx.get(url, headers=_UA, timeout=10.0, follow_redirects=True)
        data = _extract_yt_json(r.text, "var ytInitialData = ") or _extract_yt_json(r.text, "ytInitialData = ")
        videos: list[dict[str, Any]] = []
        if data:
            _walk_video_renderers(data, videos, limit)
        if not videos:
            # Regex fallback for videoId + title pairs
            ids = list(dict.fromkeys(re.findall(r'"videoId":"([A-Za-z0-9_-]{11})"', r.text)))[:limit]
            videos = [{"index": i + 1, "video_id": vid, "title": f"YouTube Video {vid}", "watch_url": f"https://www.youtube.com/watch?v={vid}"} for i, vid in enumerate(ids)]
        return _j({"ok": bool(videos), "query": q, "count": len(videos), "videos": videos})
    except Exception as exc:
        return _j({"ok": False, "query": q, "error": str(exc)})


@mcp.tool()
def yt_play(query_or_url: str, index: int = 1) -> str:
    """Search YouTube if needed, pick the matching video (1-indexed), open it directly on watch page in Main Chrome, and start playing."""
    raw = query_or_url.strip()
    vid = _extract_video_id(raw)
    selected: dict[str, Any] = {}
    if vid:
        watch_url = f"https://www.youtube.com/watch?v={vid}"
    else:
        search_payload = json.loads(yt_search_videos(raw, max_results=max(5, int(index))))
        videos = search_payload.get("videos") or []
        if videos:
            pick = videos[min(max(0, int(index) - 1), len(videos) - 1)]
            vid = pick["video_id"]
            watch_url = pick["watch_url"]
            selected = pick
        else:
            watch_url = f"https://www.youtube.com/results?search_query={quote_plus(raw)}"

    # Prefer opening/navigating inside Chrome Extension if connected
    ext_open = chrome_rpc("new_tab", {"url": watch_url})
    if ext_open.get("ok"):
        ensure_chrome_focused("YouTube")
        return _j({"ok": True, "via": "chrome_extension", "watch_url": watch_url, "video": selected})

    # Fallback: open direct watch URL in Main Chrome & focus window
    launch_res = engine_exec("launch_application", {"target": watch_url})
    return _j({"ok": bool(launch_res.get("ok")), "via": "chrome_direct_watch", "watch_url": watch_url, "video": selected, **launch_res})


@mcp.tool()
def yt_player_control(action: str, value: str = "") -> str:
    """Control active YouTube playback: play, pause, play_pause, mute, unmute, mute_toggle, next, previous, seek_forward, seek_backward, seek_to_sec, volume_up, volume_down, set_volume, set_speed, fullscreen, theater, captions, jump_percent, click_result."""
    act = action.lower().strip()
    ext_cmd = {"seek_to_sec": "seek_to", "seek_forward": "seek_delta", "seek_backward": "seek_delta"}.get(act, act)
    ext_val: Any = value
    if act == "seek_forward" and not str(value).strip():
        ext_val = 10
    elif act == "seek_backward":
        ext_val = -abs(int(value or 10))
    r_ext = chrome_rpc("yt_control", {"command": ext_cmd, "value": ext_val})
    if r_ext.get("ok"):
        return _j({"via": "chrome_extension_in_page", **r_ext})

    # Win32 fallback using official YouTube keyboard shortcuts with Chrome YouTube window focused
    ensure_chrome_focused("YouTube" if any("youtube" in str(w.get("title") or "").lower() for w in (runtime_get("/windows").get("windows") or [])) else "chrome")
    if act == "jump_percent":
        pct_digit = str(max(0, min(9, int(value or 0) // 10)))
        r = engine_exec("press_key", {"key": pct_digit, "expected_window": "Chrome"})
        return _j({"via": "youtube_shortcut", "action": act, **r})
    key = _YT_SHORTCUTS.get(act)
    if not key:
        return _j({"ok": False, "error": f"Action '{act}' requires Chrome extension or valid shortcut ({sorted(_YT_SHORTCUTS)})."})
    r = engine_exec("press_key", {"key": key, "expected_window": "Chrome"})
    return _j({"via": "youtube_shortcut", "action": act, **r})


@mcp.tool()
def yt_get_state() -> str:
    """Get active YouTube tab playback state (title, URL, paused, volume, current_time, duration)."""
    r_ext = chrome_rpc("yt_control", {"command": "get_state", "focus": False})
    if r_ext.get("ok"):
        return _j({"via": "chrome_extension", **r_ext})
    wins = runtime_get("/windows").get("windows") or []
    yt_wins = [w for w in wins if "youtube" in str(w.get("title") or "").lower()]
    return _j({
        "ok": bool(yt_wins),
        "via": "windows_fallback",
        "youtube_windows": yt_wins,
        "note": "Load jarvis_chrome_extension for exact playback timestamp/volume telemetry.",
    })


@mcp.tool()
def yt_get_transcript(url_or_video_id: str, max_chars: int = 8000) -> str:
    """Fetch YouTube video title, author, description, and spoken transcript/captions cleanly."""
    vid = _extract_video_id(url_or_video_id)
    if not vid:
        return _j({"ok": False, "error": f"Could not extract YouTube video ID from '{url_or_video_id}'"})
    watch_url = f"https://www.youtube.com/watch?v={vid}"
    try:
        r = httpx.get(watch_url, headers=_UA, timeout=12.0, follow_redirects=True)
        player = _extract_yt_json(r.text, "var ytInitialPlayerResponse = ") or _extract_yt_json(r.text, "ytInitialPlayerResponse = ") or {}
        vd = player.get("videoDetails") or {}
        tracks = ((player.get("captions") or {}).get("playerCaptionsTracklistRenderer") or {}).get("captionTracks") or []
        transcript = ""
        if tracks:
            chosen = next((t for t in tracks if str(t.get("languageCode", "")).startswith("en")), tracks[0])
            cap_url = chosen.get("baseUrl")
            if cap_url:
                cap_r = httpx.get(cap_url, headers=_UA, timeout=10.0)
                lines = [unescape(re.sub(r"<[^>]+>", " ", seg)).strip() for seg in re.findall(r"<text[^>]*>(.*?)</text>", cap_r.text, re.S)]
                transcript = re.sub(r"\s+", " ", " ".join(l for l in lines if l)).strip()[: int(max_chars)]
        return _j({
            "ok": True,
            "video_id": vid,
            "title": vd.get("title", ""),
            "author": vd.get("author", ""),
            "length_seconds": vd.get("lengthSeconds", ""),
            "description": str(vd.get("shortDescription") or "")[:1500],
            "has_transcript": bool(transcript),
            "transcript": transcript,
        })
    except Exception as exc:
        return _j({"ok": False, "video_id": vid, "error": str(exc)})


if __name__ == "__main__":
    mcp.run(transport="stdio")
