"""JARVIS Core FastAPI Desktop Control, MCP, Multi-Agent & Voice Bridge Server (Port 8844)."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import json
from pathlib import Path
import os
import sys
import time
from typing import Any
from urllib.parse import quote_plus
import uuid

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from jarvis_core.agents.learning import auto_improver
from jarvis_core.agents.memory import persistent_memory
from jarvis_core.agents import orchestrator as skydive_orch
from jarvis_core.agents.orchestrator import (
    cancel_paused_skydive,
    choose_execution_mode,
    get_active_skydive,
    get_paused_skydive,
    get_recent_skydive,
    has_paused_skydive,
    resume_skydive_task,
    run_skydive_task,
)
from jarvis_core.agents.lane_manager import classify_goal_lane, multi_exec_manager
from jarvis_core.agents.router import model_router
from jarvis_core.agents.skill_cache import skill_cache
from jarvis_core.agents.specialists import AGENT_REGISTRY, coordinator
from jarvis_core.control.browser import main_chrome_bridge
from jarvis_core.control.scheduler import (
    cancellation_registry,
    desktop_scheduler,
    emergency_stop_manager,
)
from jarvis_core.control.system_ctrl import (
    control_brightness,
    control_media,
    control_power,
    control_volume,
    get_system_status,
)
from jarvis_core.control.voice_tts import list_jarvis_voices, synthesize_jarvis_speech, _azure_tts_endpoint_and_key
from jarvis_core.control.uia_actions import uia_click_control, uia_set_text_control
from jarvis_core.control.win32_input import (
    click_mouse,
    drag_mouse,
    ensure_dpi_awareness,
    focus_window,
    get_active_window_info,
    get_cursor_pos,
    launch_application,
    list_displays,
    list_windows,
    move_mouse,
    press_key_combo,
    resize_move_window,
    scroll_mouse,
    send_unicode_text,
    set_window_state,
)
from jarvis_core.perception.capture import capture_manager
from jarvis_core.perception.live_perception import live_perception
from jarvis_core.perception.screen_state import PRIVACY_EXCLUDED_APPS, build_screen_state, run_on_uia_thread
from jarvis_core.tools.mcp_client import mcp_manager
from jarvis_core.tools.native_tools import register_native_tools
from jarvis_core.tools.registry import tool_registry
from jarvis_core.voice_bridge import voice_bridge

_EVENT_SUBSCRIBERS: set[WebSocket] = set()
_RUNNING_TASKS: dict[str, asyncio.Task[Any]] = {}


async def broadcast_event(event: str, payload: dict[str, Any]) -> None:
    if not _EVENT_SUBSCRIBERS:
        return
    body = {"event": event, **payload}
    if "taskId" not in body and "task_id" in body:
        body["taskId"] = body["task_id"]
    if "data" not in body:
        body["data"] = payload
    msg = json.dumps(body)
    dead: list[WebSocket] = []
    for ws in list(_EVENT_SUBSCRIBERS):
        try:
            await ws.send_text(msg)
        except Exception:
            dead.append(ws)
    for ws in dead:
        _EVENT_SUBSCRIBERS.discard(ws)


def _normalize_task_result(out: dict[str, Any], *, mode: str = "") -> dict[str, Any]:
    """Normalize Skydive/Coordinator results into the single shape consumed by UI/voice/WS."""
    tid = str(out.get("task_id") or out.get("taskId") or "")
    status = str(out.get("status") or ("completed" if out.get("ok") else "failed"))
    raw_summary = out.get("summary") or out.get("final_summary")
    results = out.get("results")
    if not raw_summary and isinstance(results, list):
        parts = [
            str(r.get("summary") or r.get("final_summary") or "").strip()
            for r in results
            if isinstance(r, dict)
        ]
        raw_summary = "\n".join(p for p in parts if p).strip()
    summary = str(raw_summary or f"Task {status}")
    requires = bool(out.get("requires_approval") or out.get("requiresApproval") or status == "awaiting_approval")
    approval_reason = str(out.get("approval_reason") or out.get("approvalReason") or (summary if requires else ""))
    pending_tool = out.get("pending_confirmation_tool")
    if pending_tool is None:
        pending_tool = out.get("pendingConfirmationTool")
    completed_actions = out.get("completed_actions")
    if completed_actions is None:
        completed_actions = [
            a
            for r in (results or [])
            if isinstance(r, dict)
            for a in (r.get("completed_actions") or [])
        ]
    if results is None:
        results = [
            {"ok": bool(a.get("ok", True)), "summary": a.get("description") or a.get("tool"), **a}
            for a in (completed_actions or [])
            if isinstance(a, dict)
        ]
    if not mode:
        mode = str(out.get("mode") or ("skydive" if (out.get("completed_actions") is not None or out.get("fast_path")) else "coordinator"))
    return {
        **out,
        "ok": status == "completed",
        "task_id": tid,
        "taskId": tid,
        "mode": mode,
        "status": status,
        "summary": summary,
        "final_summary": summary,
        "requires_approval": requires,
        "requiresApproval": requires,
        "approval_reason": approval_reason,
        "approvalReason": approval_reason,
        "pending_confirmation_tool": pending_tool,
        "pendingConfirmationTool": pending_tool,
        "completed_actions": completed_actions or [],
        "results": results or [],
        "verified": bool(out["verified"]) if "verified" in out else (status == "completed"),
    }


def _task_view(task_id: str) -> dict[str, Any] | None:
    active = get_active_skydive(task_id)
    paused = get_paused_skydive(task_id)
    recent = get_recent_skydive(task_id)
    saved = persistent_memory.get_task(task_id)
    if not active and not paused and not recent and not saved:
        return None
    src: dict[str, Any] = recent or active or paused or {}
    if paused is not None:
        status = "awaiting_approval"
    elif src is active or active is not None:
        status = str(active.get("status") or "running")
        if status in {"observing", "deciding"}:
            status = "running"
    else:
        status = str(src.get("status") or (saved or {}).get("status") or "running")
    goal = str(src.get("goal") or (saved or {}).get("objective") or "")
    raw_actions = src.get("completed_actions") or ((src.get("results") if src is not active else None) or (saved or {}).get("results") or [])
    steps: list[dict[str, Any]] = []
    for i, a in enumerate(raw_actions[-40:]):
        if not isinstance(a, dict):
            continue
        steps.append(
            {
                "id": f"{task_id}-step-{i}",
                "index": i,
                "description": str(a.get("description") or a.get("tool") or "Action"),
                "tool": str(a.get("tool") or ""),
                "status": "done" if a.get("ok", True) else "failed",
                "output": str(a.get("error") or "") or None,
            }
        )
    pending_tool = (paused or {}).get("pending_confirmation_tool") if paused else None
    if paused is not None and isinstance(pending_tool, dict):
        steps.append(
            {
                "id": f"{task_id}-confirm",
                "index": len(steps),
                "description": str(pending_tool.get("description") or f"Run {pending_tool.get('tool')}"),
                "tool": str(pending_tool.get("tool") or ""),
                "status": "awaiting_confirmation",
                "output": None,
            }
        )
    summary = str(src.get("final_summary") or src.get("summary") or "")
    if paused is not None and (paused.get("final_summary") or paused.get("approval_reason")):
        summary = str(paused.get("final_summary") or paused.get("approval_reason"))
    if not summary and saved:
        summary = str(saved.get("status") or "")
    if status in {"running", "queued", "pending"} and summary in {"", "running"}:
        summary = "Working on it..."
    reason = str((paused or {}).get("approval_reason") or (paused or {}).get("final_summary") or (recent or {}).get("approval_reason") or "")
    err_list = (saved or {}).get("errors") or []
    return {
        "id": task_id,
        "taskId": task_id,
        "task_id": task_id,
        "goal": goal,
        "title": (goal[:90] if goal else "Laptop task"),
        "status": status,
        "summary": summary,
        "error": (str(src.get("last_error") or "") or (str(err_list[-1]) if err_list else "")) or None,
        "requiresApproval": paused is not None,
        "approvalReason": reason,
        "pendingConfirmationTool": pending_tool if isinstance(pending_tool, dict) else None,
        "active": bool(active) or (task_id in _RUNNING_TASKS and not _RUNNING_TASKS[task_id].done()),
        "steps": steps,
        "completed_actions": raw_actions[-60:],
        "cycle": int(src.get("cycle_count") or src.get("cycle") or 0),
        "mode": "skydive",
        "createdAt": time.time(),
    }


def _spawn_task(task_id: str, coro: Any) -> None:
    task = asyncio.create_task(coro)
    _RUNNING_TASKS[task_id] = task

    def _cleanup(_t: asyncio.Task[Any]) -> None:
        if _RUNNING_TASKS.get(task_id) is _t:
            _RUNNING_TASKS.pop(task_id, None)

    task.add_done_callback(_cleanup)


class ExecuteActionBody(BaseModel):
    action: str = Field(..., min_length=1)
    params: dict[str, Any] = Field(default_factory=dict)
    agent_id: str = Field(default="computer_agent")
    priority: int = Field(default=5, ge=0, le=10)
    expected_window: str | None = None
    timeout_s: float = Field(default=15.0, ge=0.5, le=90.0)


class EmergencyStopBody(BaseModel):
    reason: str = Field(default="User emergency stop")


class EmergencyResetBody(BaseModel):
    acknowledged: bool = False
    note: str = Field(default="User confirmed reset")


class ToolInvokeBody(BaseModel):
    name: str
    arguments: dict[str, Any] = Field(default_factory=dict)
    confirmed: bool = False


class McpConnectBody(BaseModel):
    server_id: str
    transport: str = "stdio"  # stdio | http
    command: str = ""
    args: list[str] = Field(default_factory=list)
    url: str = ""


class TaskRunBody(BaseModel):
    goal: str = Field(..., min_length=1)
    mode: str = Field(default="auto")  # auto | coordinator | skydive
    lane: str | None = None
    task_id: str | None = None
    confirmed_tool: dict[str, Any] | None = None
    background: bool = False
    conversation_id: str | None = None


class TaskBatchBody(BaseModel):
    goals: list[str] = Field(..., min_length=1, max_length=8)
    mode: str = Field(default="auto")
    background: bool = False


class TaskConfirmBody(BaseModel):
    approve: bool = False
    note: str | None = None


class SteerBody(BaseModel):
    instruction: str = Field(..., min_length=1)


class VoiceCommandBody(BaseModel):
    transcript: str = Field(..., min_length=1)


class LegacyEngineBody(BaseModel):
    action: str = Field(..., min_length=1)
    params: dict[str, Any] = Field(default_factory=dict)
    confirm: bool = False
    timeout_ms: int = 15000


class ChromeRpcBody(BaseModel):
    action: str = Field(..., min_length=1)
    params: dict[str, Any] = Field(default_factory=dict)
    timeout_s: float = Field(default=8.0, ge=0.5, le=30.0)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    ensure_dpi_awareness()
    register_native_tools(tool_registry)
    emergency_stop_manager.start_double_escape_watcher()
    if os.environ.get("JARVIS_SKIP_AUTO_MCP") != "1":
        await asyncio.gather(
            mcp_manager.connect_stdio(server_id="youtube", command=sys.executable, args=["-m", "jarvis_core.mcp_servers.youtube_mcp"]),
            mcp_manager.connect_stdio(server_id="chrome", command=sys.executable, args=["-m", "jarvis_core.mcp_servers.chrome_mcp"]),
            return_exceptions=True,
        )
    # Task-scoped capture: keep WGC sleeping at 0% idle CPU until a task, /stream, or /screen-state needs it
    yield
    await live_perception.aclose()
    await mcp_manager.disconnect_all()
    await model_router.aclose()
    capture_manager.stop()
    emergency_stop_manager.stop_double_escape_watcher()


app = FastAPI(title="JARVIS Core Autonomous OS", version="2.0.0", lifespan=lifespan)


@app.get("/ping")
async def ping() -> dict[str, Any]:
    return {
        "ok": True,
        "service": "jarvis-core",
        "emergency_stop": emergency_stop_manager.status(),
        "capture_backend": capture_manager._backend,  # noqa: SLF001
        "chrome_extension_connected": main_chrome_bridge.is_connected,
        "tools_count": len(tool_registry.list_all()),
        "mcp_servers": mcp_manager.list_servers(),
        "agents": list(AGENT_REGISTRY.keys()),
    }


@app.get("/screen-state")
async def get_screen_state(ocr: bool = True) -> dict[str, Any]:
    st = await build_screen_state(allow_ocr_fallback=ocr, refresh_capture=False)
    return {"ok": True, "screen_state": st.model_dump()}


@app.get("/search")
async def search_web_endpoint(q: str = "", max: int = 8) -> dict[str, Any]:
    """Direct local multi-engine search endpoint consumed by Next.js Research Lab (`bridgeSearch`)."""
    query = q.strip()
    if not query:
        return {"ok": False, "results": [], "error": "Missing query q"}
    return await tool_registry.invoke("web_search", {"query": query, "max_results": max})


def _screen_privacy_protected() -> bool:
    try:
        win = get_active_window_info()
        app = str(win.get("application") or "").lower()
        title = str(win.get("title") or "").lower()
        return app in PRIVACY_EXCLUDED_APPS or "password" in title
    except Exception:
        return False


def _perception_live_payload() -> dict[str, Any]:
    snap = capture_manager.snapshot_metadata(refresh_if_empty=True)
    snap["privacy_protected"] = _screen_privacy_protected()
    snap["live_perception"] = live_perception.status()
    lp = live_perception.latest()
    if lp is not None:
        st = lp["state"]
        boxes: list[dict[str, Any]] = []
        try:
            dims = getattr(st, "screen_dimensions", None)
            mons = list_displays()
            mon_idx = int(getattr(dims, "monitor_index", 1) or 1)
            mon = next((m for m in mons if m["index"] == mon_idx), mons[0] if mons else None)
            if mon:
                mw = max(1, int(mon["width"]))
                mh = max(1, int(mon["height"]))
                ox = int(mon.get("left") or 0)
                oy = int(mon.get("top") or 0)
                for e in st.visible_elements[:36]:
                    r = getattr(e, "rect", None)
                    if not isinstance(r, dict):
                        continue
                    w = int(r.get("w") or 0)
                    h = int(r.get("h") or 0)
                    if w <= 2 or h <= 2:
                        continue
                    x = float(r.get("x") or 0) - ox
                    y = float(r.get("y") or 0) - oy
                    if x + w < 0 or y + h < 0 or x > mw or y > mh:
                        continue
                    nx = round(max(0.0, min(1000.0, x * 1000.0 / mw)), 1)
                    ny = round(max(0.0, min(1000.0, y * 1000.0 / mh)), 1)
                    nw = round(max(3.0, min(1000.0 - nx, w * 1000.0 / mw)), 1)
                    nh = round(max(3.0, min(1000.0 - ny, h * 1000.0 / mh)), 1)
                    boxes.append(
                        {
                            "id": str(getattr(e, "element_id", "") or ""),
                            "label": str(getattr(e, "label", "") or "")[:40],
                            "source": str(getattr(e, "source", "") or ""),
                            "x": nx,
                            "y": ny,
                            "w": nw,
                            "h": nh,
                        }
                    )
                    if len(boxes) >= 24:
                        break
        except Exception:
            boxes = []
        snap["semantic"] = {
            "application": st.application,
            "active_window": st.active_window,
            "source": st.perception_source,
            "confidence": st.perception_confidence,
            "elements": len(st.visible_elements),
            "ocr_chars": len(st.ocr_text or ""),
            "age_ms": round((time.time() - lp["ts"]) * 1000.0, 1),
            "sample_labels": [e.label for e in st.visible_elements[:8] if e.label],
            "boxes": boxes,
        }
    return snap


@app.get("/perception/cursor")
async def get_perception_cursor() -> dict[str, Any]:
    """Live cursor position in 0..1000 monitor coordinates for the screen-view overlay."""

    def _read() -> dict[str, Any]:
        try:
            cx, cy = get_cursor_pos()
            mons = list_displays()
            idx = int(getattr(capture_manager, "_active_monitor", 1) or 1)
            mon = next((m for m in mons if m["index"] == idx), mons[0] if mons else None)
            if not mon:
                return {"ok": False, "x": 0.0, "y": 0.0, "inside": False}
            left = int(mon.get("left") or 0)
            top = int(mon.get("top") or 0)
            mw = max(1, int(mon["width"]))
            mh = max(1, int(mon["height"]))
            inside = left <= cx < left + mw and top <= cy < top + mh
            nx = max(0.0, min(1000.0, (cx - left) * 1000.0 / mw))
            ny = max(0.0, min(1000.0, (cy - top) * 1000.0 / mh))
            return {"ok": True, "x": round(nx, 1), "y": round(ny, 1), "inside": inside}
        except Exception as exc:
            return {"ok": False, "error": str(exc), "x": 0.0, "y": 0.0, "inside": False}

    return await asyncio.to_thread(_read)


@app.get("/perception/live")
async def get_perception_live() -> dict[str, Any]:
    snap = await asyncio.to_thread(_perception_live_payload)
    return {"ok": True, **snap}


@app.get("/stream")
async def live_mjpeg_stream(request: Request) -> StreamingResponse:
    """Live MJPEG laptop video stream (wakes WGC + live perception while viewed, sleeps when closed)."""
    async def _gen():
        capture_manager.begin_watch()
        live_perception.start(build_screen_state, min_interval_s=0.35)
        try:
            await asyncio.sleep(0.08)
            last_seq = -1
            last_sent = 0.0
            while not await request.is_disconnected():
                if _screen_privacy_protected():
                    last_seq = -1
                    await asyncio.sleep(0.2)
                    continue
                seq = capture_manager.latest_seq
                now = time.time()
                if seq != last_seq or (now - last_sent) > 1.0:
                    jpg, _, _, _ = await asyncio.to_thread(
                        capture_manager.get_jpeg_bytes, max_dim=1280, quality=68, refresh=(last_seq < 0)
                    )
                    if jpg:
                        yield (
                            b"--frame\r\n"
                            b"Content-Type: image/jpeg\r\n"
                            + f"Content-Length: {len(jpg)}\r\n\r\n".encode("ascii")
                            + jpg
                            + b"\r\n"
                        )
                        last_seq = seq
                        last_sent = now
                await asyncio.sleep(0.06)
        finally:
            live_perception.stop()
            capture_manager.end_watch()

    return StreamingResponse(_gen(), media_type="multipart/x-mixed-replace; boundary=frame")


@app.post("/vision/see")
async def vision_see_now(body: dict[str, Any] | None = None) -> dict[str, Any]:
    q = str((body or {}).get("question") or "Describe what is currently on the user's laptop screen.")
    return await tool_registry.invoke("see_screen", {"question": q})


@app.get("/windows")
async def get_windows() -> dict[str, Any]:
    wins = await asyncio.to_thread(list_windows)
    active = await asyncio.to_thread(get_active_window_info)
    return {"ok": True, "active": active, "windows": wins}


@app.get("/scheduler/status")
async def scheduler_status() -> dict[str, Any]:
    return {
        "ok": True,
        "emergency_stop": emergency_stop_manager.status(),
        "queue": desktop_scheduler.queue_snapshot(),
        "history": desktop_scheduler.history(limit=25),
    }


@app.post("/emergency-stop")
async def trigger_emergency_stop(body: EmergencyStopBody) -> dict[str, Any]:
    desktop_scheduler.clear_pending()
    res = emergency_stop_manager.trigger(body.reason)
    await broadcast_event("emergency_stop.triggered", res)
    return {"ok": True, **res}


@app.post("/emergency-stop/reset")
async def reset_emergency_stop(body: EmergencyResetBody) -> Any:
    if not body.acknowledged:
        return JSONResponse(
            status_code=400,
            content={"ok": False, "error": "Explicit acknowledgement (acknowledged=true) is required to clear emergency stop."},
        )
    res = emergency_stop_manager.acknowledge_reset(body.note)
    await broadcast_event("emergency_stop.reset", res)
    return {"ok": True, **res}


@app.get("/tools")
async def list_tools() -> dict[str, Any]:
    return {"ok": True, "tools": tool_registry.list_all()}


@app.get("/tools/discover")
async def discover_tools(q: str = "", limit: int = 12) -> dict[str, Any]:
    return {"ok": True, "tools": tool_registry.discover(q, limit=limit)}


@app.post("/tools/invoke")
async def invoke_tool(body: ToolInvokeBody) -> Any:
    res = await tool_registry.invoke(body.name, body.arguments, confirmed=body.confirmed)
    if res.get("confirmation_required"):
        return JSONResponse(status_code=409, content=res)
    return res


class AudioSpeakBody(BaseModel):
    text: str = Field(..., min_length=1)
    voice: str = Field(default="jarvis")
    rate: float = Field(default=1.0, ge=0.5, le=2.0)
    language: str = Field(default="auto")


@app.get("/audio/voices")
async def get_audio_voices() -> dict[str, Any]:
    return {"ok": True, "data": {"voices": list_jarvis_voices()}}


@app.post("/audio/speak")
async def post_audio_speak(body: AudioSpeakBody) -> Any:
    res = await synthesize_jarvis_speech(
        text=body.text,
        voice=body.voice,
        rate=body.rate,
        language=body.language,
    )
    if not res.get("ok"):
        return JSONResponse(status_code=503, content={"ok": False, "error": res.get("error", "TTS failed")})
    return {"ok": True, "data": res}


class AudioTranscribeBody(BaseModel):
    audio_base64: str = Field(..., min_length=16)
    language: str = Field(default="auto")


@app.post("/audio/transcribe")
async def post_audio_transcribe(body: AudioTranscribeBody) -> dict[str, Any]:
    import base64
    from urllib.parse import urlparse
    import httpx

    _, api_key = _azure_tts_endpoint_and_key()
    tts_url, _ = _azure_tts_endpoint_and_key()
    if not api_key or not tts_url:
        return {"ok": False, "data": {"text": ""}}
    try:
        raw_b64 = body.audio_base64.split(",", 1)[-1].strip()
        wav = base64.b64decode(raw_b64)
        host = urlparse(tts_url).netloc
        lang = "hi-IN" if body.language.lower().startswith("hi") else "en-IN"
        stt_url = f"https://{host}/stt/speech/recognition/conversation/cognitiveservices/v1?language={lang}&format=detailed"
        async with httpx.AsyncClient(timeout=8.0) as client:
            r = await client.post(
                stt_url,
                headers={"Ocp-Apim-Subscription-Key": api_key, "Content-Type": "audio/wav; codecs=audio/pcm; samplerate=16000"},
                content=wav,
            )
            if r.is_success:
                j = r.json()
                txt = str(j.get("DisplayText") or ((j.get("NBest") or [{}])[0]).get("Display") or "").strip()
                return {"ok": bool(txt), "data": {"text": txt}}
    except Exception:
        pass
    return {"ok": False, "data": {"text": ""}}


@app.post("/chrome/rpc")
async def chrome_extension_rpc(body: ChromeRpcBody) -> dict[str, Any]:
    return await main_chrome_bridge.call(body.action, body.params, timeout_s=body.timeout_s)


@app.get("/learning/lessons")
async def get_learning_lessons(q: str = "", limit: int = 30) -> dict[str, Any]:
    if q.strip():
        return {"ok": True, "lessons": auto_improver.recall_lessons(q, limit=limit)}
    return {"ok": True, "lessons": auto_improver.list_lessons(limit=limit)}


@app.get("/skills/compiled")
async def get_compiled_skills(limit: int = 40) -> dict[str, Any]:
    """List zero-LLM compiled muscle-memory workflows learned from verified runs."""
    return {"ok": True, "skills": skill_cache.list_skills(limit=limit)}


@app.get("/missions")
async def list_missions() -> dict[str, Any]:
    """Live snapshot of concurrent execution across all 4 JARVIS lanes."""
    return {"ok": True, **multi_exec_manager.snapshot()}


@app.get("/tools/mcp/servers")
async def list_mcp_servers() -> dict[str, Any]:
    return {"ok": True, "servers": mcp_manager.list_servers()}


@app.post("/tools/mcp/connect")
async def connect_mcp_server(body: McpConnectBody) -> dict[str, Any]:
    if body.transport == "http":
        return await mcp_manager.connect_http(server_id=body.server_id, url=body.url)
    return await mcp_manager.connect_stdio(server_id=body.server_id, command=body.command, args=body.args)


@app.post("/tasks/run-batch")
async def run_tasks_batch(body: TaskBatchBody) -> dict[str, Any]:
    """Execute multiple goals concurrently across isolated execution lanes."""
    clean_goals = [g.strip() for g in body.goals if g.strip()]
    if not clean_goals:
        return {"ok": False, "error": "No valid goals supplied", "tasks": []}

    async def _run_one(goal_txt: str) -> dict[str, Any]:
        req = TaskRunBody(goal=goal_txt, mode=body.mode, background=body.background)
        return await run_task(req)

    results = await asyncio.gather(*[_run_one(g) for g in clean_goals], return_exceptions=True)
    out: list[dict[str, Any]] = []
    for g, res in zip(clean_goals, results):
        if isinstance(res, dict):
            out.append(res)
        else:
            out.append({"ok": False, "goal": g, "status": "failed", "error": str(res)})
    return {
        "ok": all(r.get("ok") or r.get("status") in {"completed", "running"} for r in out),
        "count": len(out),
        "tasks": out,
        "lanes": multi_exec_manager.snapshot()["lanes"],
    }


@app.post("/tasks/run")
async def run_task(body: TaskRunBody) -> dict[str, Any]:
    mode = body.mode if body.mode in {"skydive", "coordinator"} else choose_execution_mode(body.goal)
    lane = body.lane or classify_goal_lane(body.goal, mode=mode)
    tid = body.task_id or (f"sky-{uuid.uuid4().hex[:8]}" if mode == "skydive" else f"task-{uuid.uuid4().hex[:8]}")

    async def _exec_inner() -> dict[str, Any]:
        if mode == "skydive" or body.confirmed_tool:
            return await run_skydive_task(
                goal=body.goal,
                task_id=tid,
                emit=broadcast_event,
                confirmed_tool=body.confirmed_tool,
            )
        return await coordinator.execute_objective(objective=body.goal, task_id=tid, emit=broadcast_event)

    async def _runner() -> dict[str, Any]:
        try:
            return await multi_exec_manager.run_in_lane(
                task_id=tid,
                goal=body.goal,
                lane=lane,
                coro_fn=_exec_inner,
            )
        except asyncio.CancelledError:
            skydive_orch._ACTIVE_SKYDIVE.pop(tid, None)  # noqa: SLF001
            raise
        except Exception as exc:
            skydive_orch._ACTIVE_SKYDIVE.pop(tid, None)  # noqa: SLF001
            summary = f"Task failed to start: {exc}"
            skydive_orch.remember_skydive_result(tid, {"status": "failed", "summary": summary})
            await broadcast_event(
                "task.failed",
                {"task_id": tid, "taskId": tid, "status": "failed", "summary": summary},
            )
            return {"task_id": tid, "lane": lane, "status": "failed", "summary": summary}

    if body.background:
        # Register a provisional active entry so status polling works from the first millisecond
        skydive_orch._ACTIVE_SKYDIVE[tid] = {  # noqa: SLF001
            "task_id": tid,
            "taskId": tid,
            "goal": body.goal,
            "lane": lane,
            "status": "running",
            "stage": "observe",
            "cycle": 0,
            "completed_actions": [],
            "updated_at": time.time(),
        }
        _spawn_task(tid, _runner())
        queued = _normalize_task_result(
            {"task_id": tid, "lane": lane, "status": "running", "summary": "Started — working on it.", "accepted": True},
            mode=mode,
        )
        queued["ok"] = True
        queued["background"] = True
        return queued

    out = await _runner()
    return _normalize_task_result(out, mode=mode)


@app.get("/tasks/{task_id}")
async def get_task_status(task_id: str) -> Any:
    view = _task_view(task_id)
    if not view:
        return JSONResponse(status_code=404, content={"ok": False, "error": "Task not found"})
    return {
        "ok": True,
        "task": view,
        "id": task_id,
        "taskId": task_id,
        "status": view["status"],
        "summary": view["summary"],
        "error": view["error"],
        "requiresApproval": view["requiresApproval"],
        "approvalReason": view["approvalReason"],
        "steps": view["steps"],
    }


@app.post("/tasks/{task_id}/confirm")
async def confirm_task(task_id: str, body: TaskConfirmBody) -> Any:
    snap = get_paused_skydive(task_id)
    if snap is None:
        return JSONResponse(status_code=404, content={"ok": False, "error": "No paused task awaiting confirmation"})
    if not body.approve:
        cancel_paused_skydive(task_id, "Rejected by user")
        await broadcast_event(
            "task.cancelled",
            {"task_id": task_id, "taskId": task_id, "status": "cancelled", "summary": "Rejected by user."},
        )
        return {"ok": True, "approved": False, "task_id": task_id, "taskId": task_id, "status": "cancelled"}
    confirmed = snap.get("pending_confirmation_tool") if isinstance(snap.get("pending_confirmation_tool"), dict) else None
    note = None if confirmed else (body.note or "User approved / resolved. Continue.")
    out = await resume_skydive_task(task_id, emit=broadcast_event, confirmed_tool=confirmed, note=note)
    if out is None:
        return JSONResponse(status_code=409, content={"ok": False, "error": "Task is no longer paused"})
    return _normalize_task_result(out, mode="skydive")


@app.post("/tasks/{task_id}/steer")
async def steer_task(task_id: str, body: SteerBody) -> Any:
    tok = cancellation_registry.get(task_id)
    if tok is None and has_paused_skydive(task_id):
        tok = cancellation_registry.create(task_id)
    if tok is None:
        return JSONResponse(status_code=404, content={"ok": False, "error": "Active task not found"})
    tok.push_steer(body.instruction)
    await broadcast_event(
        "task.steered",
        {
            "task_id": task_id,
            "taskId": task_id,
            "instruction": body.instruction,
            "data": {"taskId": task_id, "node": "task.steered", "instruction": body.instruction},
        },
    )
    return {"ok": True, "applied": True, "task_id": task_id, "steered": body.instruction}


@app.post("/tasks/{task_id}/cancel")
async def cancel_task(task_id: str) -> Any:
    tok = cancellation_registry.get(task_id)
    paused = cancel_paused_skydive(task_id, "User cancelled via API") if has_paused_skydive(task_id) else None
    task = _RUNNING_TASKS.get(task_id)
    if task is not None and not task.done():
        task.cancel()
    if not tok and not paused and task is None:
        return JSONResponse(status_code=404, content={"ok": False, "error": "Active task not found"})
    if tok is not None:
        tok.cancel("User cancelled via API")
    skydive_orch._ACTIVE_SKYDIVE.pop(task_id, None)  # noqa: SLF001
    await broadcast_event(
        "task.cancelled",
        {"task_id": task_id, "taskId": task_id, "status": "cancelled", "summary": "Cancelled by user."},
    )
    return {"ok": True, "task_id": task_id, "taskId": task_id, "cancelled": True}


@app.post("/tasks/{task_id}/pause")
async def pause_task(task_id: str) -> Any:
    tok = cancellation_registry.get(task_id)
    if tok is None:
        return JSONResponse(status_code=404, content={"ok": False, "error": "Active task not found"})
    tok.pause("User paused via API")
    desktop_scheduler.clear_pending()
    await broadcast_event(
        "task.paused",
        {
            "task_id": task_id,
            "taskId": task_id,
            "status": "paused",
            "reason": "User paused via API",
            "data": {"taskId": task_id, "node": "task.paused", "reason": "User paused via API"},
        },
    )
    return {"ok": True, "applied": True, "task_id": task_id, "taskId": task_id, "paused": True}


@app.post("/tasks/{task_id}/resume")
async def resume_task(task_id: str) -> Any:
    snap = get_paused_skydive(task_id)
    if snap is not None:
        if isinstance(snap.get("pending_confirmation_tool"), dict):
            return JSONResponse(
                status_code=409,
                content={"ok": False, "applied": False, "requires_confirmation": True, "error": "Confirmation required before resuming"},
            )
        tok = cancellation_registry.get(task_id)
        if tok is not None:
            tok.resume()
        _spawn_task(task_id, resume_skydive_task(task_id, emit=broadcast_event, note="User asked to continue."))
        await broadcast_event(
            "task.resumed",
            {"task_id": task_id, "taskId": task_id, "status": "running", "data": {"taskId": task_id, "node": "task.resumed"}},
        )
        return {"ok": True, "applied": True, "task_id": task_id, "taskId": task_id, "resumed": True, "accepted": True}
    tok = cancellation_registry.get(task_id)
    if tok is not None:
        tok.resume()
        await broadcast_event(
            "task.resumed",
            {"task_id": task_id, "taskId": task_id, "status": "running", "data": {"taskId": task_id, "node": "task.resumed"}},
        )
        return {"ok": True, "applied": True, "task_id": task_id, "taskId": task_id, "resumed": True}
    saved = persistent_memory.get_task(task_id)
    if not saved:
        return JSONResponse(status_code=404, content={"ok": False, "error": "Task not found"})
    new_id = f"{task_id}-resumed"
    _spawn_task(new_id, run_skydive_task(goal=str(saved["objective"]), task_id=new_id, emit=broadcast_event))
    return {"ok": True, "applied": True, "task_id": new_id, "taskId": new_id, "resumed": True, "accepted": True}


@app.post("/voice/command")
async def handle_voice_command(body: VoiceCommandBody) -> dict[str, Any]:
    return await voice_bridge.handle_transcript(body.transcript, emit=broadcast_event)


@app.websocket("/ws/chrome-ext")
async def ws_chrome_extension(ws: WebSocket) -> None:
    await ws.accept()
    await main_chrome_bridge.attach(ws)
    await broadcast_event("chrome_ext.connected", {"connected": True})
    try:
        while True:
            raw = await ws.receive_text()
            if not main_chrome_bridge.handle_incoming_message(raw):
                try:
                    msg = json.loads(raw)
                    if msg.get("type") == "hello":
                        main_chrome_bridge.client_info = msg
                except Exception:
                    pass
    except WebSocketDisconnect:
        pass
    finally:
        main_chrome_bridge.detach(ws)
        await broadcast_event("chrome_ext.disconnected", {"connected": False})


@app.websocket("/ws/events")
async def ws_events(ws: WebSocket) -> None:
    await ws.accept()
    _EVENT_SUBSCRIBERS.add(ws)
    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        _EVENT_SUBSCRIBERS.discard(ws)


async def _dispatch_action(act: str, p: dict[str, Any]) -> dict[str, Any]:
    if act == "browser_play_youtube":
        q = quote_plus(str(p.get("query") or ""))
        yt_url = f"https://www.youtube.com/results?search_query={q}"
        if main_chrome_bridge.is_connected:
            return await main_chrome_bridge.exec_action("browser_navigate", {"url": yt_url})
        return await asyncio.to_thread(launch_application, yt_url)
    if act.startswith("browser_"):
        return await main_chrome_bridge.exec_action(act, p)
    if act in ("launch_application", "open_application"):
        return await asyncio.to_thread(launch_application, str(p.get("target") or p.get("app") or ""))
    if act in ("focus_window", "switch_application", "activate_window"):
        return await asyncio.to_thread(focus_window, p.get("target") or p.get("hwnd") or p.get("title") or "")
    if act == "window_state":
        return await asyncio.to_thread(set_window_state, p.get("target") or "", state=str(p.get("state") or "restore"))
    if act == "resize_move_window":
        return await asyncio.to_thread(
            resize_move_window,
            p.get("target") or "",
            int(p.get("x") or 0),
            int(p.get("y") or 0),
            int(p.get("width") or 800),
            int(p.get("height") or 600),
        )
    if act == "move_mouse":
        cx, cy = await asyncio.to_thread(move_mouse, int(p["x"]), int(p["y"]), smooth=bool(p.get("smooth", True)))
        return {"ok": True, "x": cx, "y": cy}
    if act in ("click", "click_screen"):
        return await asyncio.to_thread(
            click_mouse,
            int(p["x"]) if "x" in p and p["x"] is not None else None,
            int(p["y"]) if "y" in p and p["y"] is not None else None,
            button=str(p.get("button") or "left"),
            clicks=int(p.get("clicks") or 1),
            smooth=bool(p.get("smooth", True)),
        )
    if act == "drag":
        return await asyncio.to_thread(
            drag_mouse,
            int(p["x1"]), int(p["y1"]), int(p["x2"]), int(p["y2"]),
            button=str(p.get("button") or "left"),
        )
    if act in ("scroll", "scroll_screen"):
        return await asyncio.to_thread(
            scroll_mouse,
            int(p.get("amount") or 3),
            direction=str(p.get("direction") or "down"),
            horizontal=bool(p.get("horizontal", False)),
        )
    if act == "type_text":
        text = str(p.get("text") or "")
        sent = await asyncio.to_thread(send_unicode_text, text)
        return {"ok": sent > 0 or not text, "chars": len(text)}
    if act == "press_key":
        keys = await asyncio.to_thread(press_key_combo, str(p.get("key") or "enter"))
        return {"ok": True, "keys": keys}
    if act in ("uia_click", "click_ui_element"):
        return await run_on_uia_thread(
            uia_click_control,
            window_handle=int(p.get("window_handle") or 0),
            name=str(p.get("name") or ""),
            automation_id=str(p.get("automation_id") or ""),
            control_type=str(p.get("control_type") or ""),
        )
    if act in ("uia_set_text", "type_into_element"):
        return await run_on_uia_thread(
            uia_set_text_control,
            text=str(p.get("text") or ""),
            window_handle=int(p.get("window_handle") or 0),
            name=str(p.get("name") or ""),
            automation_id=str(p.get("automation_id") or ""),
            control_type=str(p.get("control_type") or "Edit"),
        )
    if act in ("os_volume", "system_volume"):
        return await asyncio.to_thread(
            control_volume,
            action=str(p.get("action") or "set"),
            level=int(p["level"]) if p.get("level") is not None else None,
        )
    if act in ("os_brightness", "system_brightness"):
        return await asyncio.to_thread(
            control_brightness,
            action=str(p.get("action") or "get"),
            level=int(p["level"]) if p.get("level") is not None else None,
        )
    if act in ("os_media", "media_control"):
        return await asyncio.to_thread(control_media, action=str(p.get("action") or "play_pause"))
    if act in ("os_power", "system_power"):
        return await asyncio.to_thread(control_power, action=str(p.get("action") or ""))
    if act in ("system_health", "system_status"):
        return await asyncio.to_thread(get_system_status)
    return {"ok": False, "error": f"Unsupported action: {act}"}


@app.post("/engine/execute")
async def legacy_engine_execute(body: LegacyEngineBody) -> Any:
    """Compatibility bridge for Next.js UI fast-path & builtin capabilities."""
    if emergency_stop_manager.is_latched():
        return JSONResponse(status_code=423, content={"ok": False, "success": False, "emergency_stop": True, "error": "Emergency stop active."})
    physical = body.action not in {"launch_application", "open_application", "focus_window", "switch_application", "window_state"} and not body.action.startswith("browser_")
    res = await desktop_scheduler.run_exclusive(
        agent_id="ui_fast_path",
        action_name=body.action,
        coro_fn=lambda: _dispatch_action(body.action, body.params),
        requires_physical_input=physical,
        timeout_s=max(1.0, body.timeout_ms / 1000.0),
    )
    ok_flag = bool(res.get("ok"))
    msg = str(res.get("message") or (f"Executed {body.action}" if ok_flag else res.get("error") or "Failed"))
    return JSONResponse(
        status_code=423 if res.get("emergency_stop") else (409 if res.get("user_takeover") else 200),
        content={**res, "success": ok_flag, "summary": msg, "message": msg},
    )


@app.websocket("/ws")
async def ws_runtime_rpc(ws: WebSocket) -> None:
    """WebSocket RPC bridge for Next.js `JarvisWsClient` (`fast.exec`, `langgraph.run`, `perception.live`)."""
    await ws.accept()
    _EVENT_SUBSCRIBERS.add(ws)
    try:
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except Exception:
                continue
            rpc_id = msg.get("id")
            method = str(msg.get("method") or msg.get("action") or "")
            params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
            if not rpc_id:
                continue

            async def _handle_rpc(rid: str, m: str, p: dict[str, Any]) -> None:
                try:
                    if m == "perception.live":
                        res = await asyncio.to_thread(_perception_live_payload)
                    elif m == "fast.exec":
                        act = str(p.get("action") or "")
                        ap = p.get("params") if isinstance(p.get("params"), dict) else {}
                        physical = act not in {"launch_application", "open_application", "focus_window", "switch_application", "window_state"} and not act.startswith("browser_")
                        res = await desktop_scheduler.run_exclusive(
                            agent_id="ws_fast_path",
                            action_name=act,
                            coro_fn=lambda: _dispatch_action(act, ap),
                            requires_physical_input=physical,
                        )
                        res["success"] = bool(res.get("ok"))
                        res.setdefault("summary", f"Executed {act}" if res["ok"] else res.get("error", "Failed"))
                    elif m == "langgraph.run":
                        goal = str(p.get("goal") or "")
                        tid = str(p.get("taskId") or f"lg-{uuid.uuid4().hex[:8]}")
                        mode = str(p.get("mode") or "")
                        if mode not in {"skydive", "coordinator"}:
                            mode = choose_execution_mode(goal)
                        lane = str(p.get("lane") or "") or classify_goal_lane(goal, mode=mode)

                        async def _ws_exec() -> dict[str, Any]:
                            if mode == "skydive":
                                return await run_skydive_task(goal=goal, task_id=tid, emit=broadcast_event)
                            return await coordinator.execute_objective(objective=goal, task_id=tid, emit=broadcast_event)

                        out = await multi_exec_manager.run_in_lane(
                            task_id=tid,
                            goal=goal,
                            lane=lane,
                            coro_fn=_ws_exec,
                        )
                        res = _normalize_task_result(out, mode=mode)
                        res["ok"] = res["status"] == "completed"
                    elif m == "task.cancel":
                        tid = str(p.get("taskId") or "")
                        tok = cancellation_registry.get(tid)
                        paused = cancel_paused_skydive(tid, "Cancelled via WS") if has_paused_skydive(tid) else None
                        t = _RUNNING_TASKS.get(tid)
                        if t is not None and not t.done():
                            t.cancel()
                        skydive_orch._ACTIVE_SKYDIVE.pop(tid, None)  # noqa: SLF001
                        if tok:
                            tok.cancel("Cancelled via WS")
                        await broadcast_event(
                            "task.cancelled",
                            {"task_id": tid, "taskId": tid, "status": "cancelled", "summary": "Cancelled by user."},
                        )
                        res = {"ok": True, "applied": bool(tok or paused or t), "cancelled": bool(tok or paused or t), "taskId": tid}
                    elif m == "task.pause":
                        tid = str(p.get("taskId") or "")
                        reason = str(p.get("reason") or "Paused via user")
                        tok = cancellation_registry.get(tid)
                        if tok:
                            tok.pause(reason)
                            desktop_scheduler.clear_pending()
                        await broadcast_event(
                            "task.paused",
                            {"task_id": tid, "taskId": tid, "status": "paused", "reason": reason, "data": {"taskId": tid, "node": "task.paused", "reason": reason}},
                        )
                        res = {"ok": bool(tok), "applied": bool(tok), "paused": bool(tok), "taskId": tid}
                    elif m == "task.resume":
                        tid = str(p.get("taskId") or "")
                        snap = get_paused_skydive(tid)
                        applied = False
                        if snap is not None:
                            if isinstance(snap.get("pending_confirmation_tool"), dict):
                                res = {"ok": False, "applied": False, "requires_confirmation": True, "taskId": tid, "error": "Confirmation required"}
                                await ws.send_text(json.dumps({"id": rid, "ok": False, "error": "Confirmation required", "result": res}))
                                return
                            tok = cancellation_registry.get(tid)
                            if tok is not None:
                                tok.resume()
                            _spawn_task(tid, resume_skydive_task(tid, emit=broadcast_event, note="User asked to continue."))
                            applied = True
                        else:
                            tok = cancellation_registry.get(tid)
                            if tok is not None:
                                tok.resume()
                                applied = True
                        await broadcast_event(
                            "task.resumed",
                            {"task_id": tid, "taskId": tid, "status": "running", "data": {"taskId": tid, "node": "task.resumed"}},
                        )
                        res = {"ok": applied, "applied": applied, "resumed": applied, "taskId": tid}
                    elif m == "task.steer":
                        tid = str(p.get("taskId") or "")
                        instruction = str(p.get("instruction") or "")
                        tok = cancellation_registry.get(tid)
                        if tok is None and has_paused_skydive(tid):
                            tok = cancellation_registry.create(tid)
                        applied = bool(tok and instruction.strip())
                        if tok and instruction.strip():
                            tok.push_steer(instruction)
                        await broadcast_event(
                            "task.steered",
                            {"task_id": tid, "taskId": tid, "instruction": instruction, "data": {"taskId": tid, "node": "task.steered", "instruction": instruction}},
                        )
                        res = {"ok": applied, "applied": applied, "taskId": tid, "instruction": instruction}
                    else:
                        res = {"ok": False, "error": f"Unknown WS RPC method: {m}"}
                    await ws.send_text(json.dumps({"id": rid, "ok": bool(res.get("ok", True)), "result": res}))
                except Exception as exc:
                    await ws.send_text(json.dumps({"id": rid, "ok": False, "error": str(exc)}))

            asyncio.create_task(_handle_rpc(str(rpc_id), method, params))
    except WebSocketDisconnect:
        pass
    finally:
        _EVENT_SUBSCRIBERS.discard(ws)


@app.post("/execute")
async def execute_action(body: ExecuteActionBody) -> Any:
    if emergency_stop_manager.is_latched():
        return JSONResponse(
            status_code=423,
            content={"ok": False, "emergency_stop": True, "error": "Emergency stop is active. Reset required."},
        )

    physical = body.action not in {"launch_application", "focus_window", "window_state"} and not body.action.startswith("browser_")
    res = await desktop_scheduler.run_exclusive(
        agent_id=body.agent_id,
        action_name=body.action,
        coro_fn=lambda: _dispatch_action(body.action, body.params),
        priority=body.priority,
        expected_window=body.expected_window,
        requires_physical_input=physical,
        timeout_s=body.timeout_s,
    )
    if res.get("emergency_stop"):
        return JSONResponse(status_code=423, content=res)
    if res.get("user_takeover") or res.get("stale_action"):
        return JSONResponse(status_code=409, content=res)
    return res
