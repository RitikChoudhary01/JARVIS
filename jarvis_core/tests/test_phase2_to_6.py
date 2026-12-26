"""End-to-End Verification Suite for Phases 2-6 (Chrome Bridge, MCP, Multi-Agent, Voice, Fast-Path)."""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import sys
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

os.environ["JARVIS_DISABLE_AUTO_CAPTURE"] = "1"

from jarvis_core.agents.memory import PersistentMemory
from jarvis_core.agents.orchestrator import run_skydive_task, try_deterministic_fast_path
from jarvis_core.agents.router import model_router
from jarvis_core.agents.specialists import AGENT_REGISTRY, coordinator
from jarvis_core.control.browser import main_chrome_bridge
from jarvis_core.control.scheduler import cancellation_registry, emergency_stop_manager
from jarvis_core.server import app
from jarvis_core.tools.mcp_client import McpClientManager
from jarvis_core.tools.native_tools import register_native_tools
from jarvis_core.tools.registry import ToolRegistry
from jarvis_core.voice_bridge import voice_bridge


@pytest.fixture(autouse=True)
def _clean_state():
    emergency_stop_manager.acknowledge_reset("phase2-6 test setup")
    yield
    emergency_stop_manager.acknowledge_reset("phase2-6 test cleanup")


def test_phase2_chrome_extension_bridge_ws_and_dom_rpc():
    with TestClient(app) as client:
        with client.websocket_connect("/ws/chrome-ext") as ws:
            ws.send_text(json.dumps({"type": "hello", "client": "jarvis_chrome_extension"}))
            assert main_chrome_bridge.is_connected is True

            # Verify Ping reports chrome_extension_connected=True
            ping = client.get("/ping").json()
            assert ping["chrome_extension_connected"] is True

            # Simulate browser_tabs RPC round-trip
            import threading

            def _responder():
                raw = ws.receive_text()
                req = json.loads(raw)
                assert req["action"] == "get_tabs"
                ws.send_text(json.dumps({
                    "id": req["id"],
                    "ok": True,
                    "result": {"ok": True, "tabs": [{"index": 0, "title": "YouTube", "url": "https://youtube.com", "active": True}]},
                }))

            t = threading.Thread(target=_responder, daemon=True)
            t.start()
            resp = client.post("/execute", json={"action": "browser_tabs", "params": {"action": "list"}})
            t.join(timeout=2.0)
            assert resp.status_code == 200
            body = resp.json()
            assert body["ok"] is True
            assert body["tabs"][0]["title"] == "YouTube"

        assert main_chrome_bridge.is_connected is False


def test_phase3_dynamic_tool_registry_validation_and_permissions(tmp_path: Path):
    reg = ToolRegistry()
    count = register_native_tools(reg)
    assert count >= 20

    # Dynamic keyword discovery returns relevant schemas without loading all tools
    found = reg.discover("file write", limit=5)
    names = [t["name"] for t in found]
    assert "write_file" in names
    assert "see_screen" in [t["name"] for t in reg.discover("see screen vision", limit=5)]
    assert "vision_click" in [t["name"] for t in reg.discover("vision click", limit=5)]

    async def _run():
        # Invalid schema rejected
        bad = await reg.invoke("write_file", {"path": str(tmp_path / "x.txt")})
        assert bad["ok"] is False and bad.get("validation_error") is True

        # Valid write + read
        target = tmp_path / "hello.txt"
        w = await reg.invoke("write_file", {"path": str(target), "content": "JARVIS Phase 3"})
        assert w["ok"] is True
        r = await reg.invoke("read_file", {"path": str(target)})
        assert r["ok"] is True and r["content"] == "JARVIS Phase 3"

        # Destructive tool requires explicit confirmation
        denied = await reg.invoke("delete_path", {"path": str(target)}, confirmed=False)
        assert denied["ok"] is False and denied.get("confirmation_required") is True
        assert target.exists()

        allowed = await reg.invoke("delete_path", {"path": str(target)}, confirmed=True)
        assert allowed["ok"] is True
        assert not target.exists()

    asyncio.run(_run())


@pytest.mark.asyncio
async def test_phase3_real_mcp_stdio_discovery_and_invocation():
    reg = ToolRegistry()
    mgr = McpClientManager(registry=reg)
    server_script = str(Path(__file__).resolve().parent / "sample_mcp_server.py")

    try:
        conn = await mgr.connect_stdio(
            server_id="test_local",
            command=sys.executable,
            args=[server_script],
        )
        assert conn["ok"] is True
        assert "mcp.test_local.echo_reverse" in conn["tools_registered"]
        assert "mcp.test_local.multiply_numbers" in conn["tools_registered"]

        # Runtime discovery finds dynamically added MCP tools
        discovered = reg.discover("reverse echo")
        assert any(t["name"] == "mcp.test_local.echo_reverse" for t in discovered)

        r1 = await reg.invoke("mcp.test_local.echo_reverse", {"text": "JARVIS"})
        assert r1["ok"] is True and r1["output"] == "SIVRAJ"

        r2 = await reg.invoke("mcp.test_local.multiply_numbers", {"a": 6, "b": 7})
        assert r2["ok"] is True and "42" in str(r2["output"])
    finally:
        await mgr.disconnect_all()


def test_phase4_model_router_and_memory_no_secrets(tmp_path: Path):
    routes = model_router.configured_routes()
    assert "fast" in routes and "reasoning" in routes and "vision" in routes
    assert model_router.select_tier(task_kind="desktop_step", needs_vision=False) == "fast"
    assert model_router.select_tier(task_kind="desktop_step", needs_vision=True) == "vision"
    assert model_router.select_tier(task_kind="plan") == "reasoning"

    mem = PersistentMemory(db_path=tmp_path / "test_mem.db")
    mem.save_task(task_id="t1", objective="Test goal", status="completed", evidence=["ev1"], verified=True)
    loaded = mem.get_task("t1")
    assert loaded is not None and loaded["verified"] is True and loaded["evidence"] == ["ev1"]

    with pytest.raises(ValueError):
        mem.set_preference("azure_api_key", "secret123")


@pytest.mark.asyncio
async def test_phase4_skydive_micro_batch_and_coordinator(tmp_path: Path):
    register_native_tools()
    target_doc = tmp_path / "report.md"

    # Deterministic fast-path runs in <1ms without LLM
    assert try_deterministic_fast_path("scroll down") is not None
    perp = try_deterministic_fast_path("open perplxvity ai in chrome")
    assert perp is not None and perp[0]["tool"] == "browser_navigate"
    assert perp[0]["arguments"]["url"] == "https://www.perplexity.ai"
    assert try_deterministic_fast_path("open perplexity and ask about rust") is None

    from jarvis_core.control.win32_input import DisplayMapping, launch_application
    from jarvis_core.perception.settle import meaningful_diff_area
    import numpy as np

    dm = DisplayMapping(1280, 720, 0, 0, 1920, 1080)
    assert dm.norm1000_to_global(500, 500) == (961, 541)
    assert dm.shot_to_global(640, 360) == (961, 541)

    a = np.zeros((180, 320, 3), dtype=np.uint8)
    b = a.copy()
    b[20:80, 20:140] = 255
    dw, dh = meaningful_diff_area(a, b)
    assert dw >= 100 and dh >= 50

    bogus = launch_application("nonexistent bogus phrase xyz")
    assert bogus["ok"] is False

    # Mock LLM to verify Skydive speculative micro-batching + confirmation gate + multi-agent coordinator
    llm_replies = [
        {
            "done": False,
            "steps": [
                {"tool": "create_folder", "arguments": {"path": str(tmp_path / "sub")}, "description": "Create folder"},
                {"tool": "write_file", "arguments": {"path": str(target_doc), "content": "# JARVIS Report\nVerified."}, "description": "Write report"},
            ],
            "_meta": {"model": "fast-mock", "latency_ms": 12.0},
        },
        {
            "done": True,
            "summary": "Created folder and wrote verified report.",
            "_meta": {"model": "fast-mock", "latency_ms": 10.0},
        },
    ]

    with (
        patch("jarvis_core.agents.orchestrator.build_screen_state", new=AsyncMock(return_value=type("S", (), {
            "application": "explorer.exe", "active_window": "Files", "browser_url": "", "detected_dialogs": [],
            "visible_elements": [], "ocr_text": "Ready", "perception_source": "windows-media-ocr", "perception_ms": 5.0,
            "model_dump": lambda self: {"application": "explorer.exe", "active_window": "Files", "visible_elements": [], "ocr_text": "Ready"},
        })())),
        patch("jarvis_core.agents.orchestrator.model_router.complete_json", side_effect=llm_replies),
    ):
        res = await run_skydive_task(goal=f"Create folder and write report to {target_doc}")
        assert res["status"] == "completed"
        assert target_doc.is_file()
        assert "JARVIS Report" in target_doc.read_text(encoding="utf-8")

    # Parallel multi-agent coordinator test
    plan_reply = {
        "subtasks": [
            {"id": "s1", "agent": "research", "goal": "Compare TTS options", "parallel_group": 1},
            {"id": "s2", "agent": "research", "goal": "Compare STT options", "parallel_group": 1},
        ]
    }
    with (
        patch("jarvis_core.agents.specialists.model_router.complete_json", side_effect=[
            plan_reply,
            {"summary": "Piper & Azure TTS compared", "key_points": ["low latency"], "sources": []},
            {"summary": "Silero VAD + Faster-Whisper compared", "key_points": ["streaming"], "sources": []},
        ]),
    ):
        coord_res = await coordinator.execute_objective(objective="Compare TTS and STT in parallel")
        assert coord_res["status"] == "completed"
        assert len(coord_res["results"]) == 2
        assert coord_res["verification"]["verified"] is True
        assert set(AGENT_REGISTRY.keys()) >= {"planner", "research", "browser", "computer", "coding", "document", "verification", "recovery"}


@pytest.mark.asyncio
async def test_phase5_voice_stop_steer_and_fast_path():
    register_native_tools()

    # Voice fast-path
    with patch("jarvis_core.tools.registry.tool_registry.invoke", new=AsyncMock(return_value={"ok": True, "direction": "down"})):
        fp = await voice_bridge.handle_transcript("scroll down")
        assert fp["ok"] is True and fp["action"] == "fast_path"

    # Voice mid-task steer
    tok = cancellation_registry.create("voice-active-1")
    fake_task = asyncio.create_task(asyncio.sleep(5))
    voice_bridge._active_tasks["voice-active-1"] = fake_task  # noqa: SLF001
    try:
        st = await voice_bridge.handle_transcript("save it as draft.txt")
        assert st["ok"] is True and st["action"] == "steered"
        assert tok.pop_steer() == "save it as draft.txt"

        # Voice immediate emergency stop ("jarvis stop")
        stop = await voice_bridge.handle_transcript("jarvis stop")
        assert stop["ok"] is True and stop["action"] == "emergency_stop"
        assert emergency_stop_manager.is_latched() is True
    finally:
        fake_task.cancel()
        cancellation_registry.release("voice-active-1")


@pytest.mark.asyncio
async def test_phase6_youtube_and_chrome_mcp_servers():
    from jarvis_core.mcp_servers.youtube_mcp import _extract_video_id

    assert _extract_video_id("https://www.youtube.com/watch?v=dQw4w9WgXcQ") == "dQw4w9WgXcQ"
    assert _extract_video_id("https://youtu.be/BddP6PYo2gs?si=abc") == "BddP6PYo2gs"
    assert _extract_video_id("https://www.youtube.com/shorts/abcdefghijk") == "abcdefghijk"

    reg = ToolRegistry()
    mgr = McpClientManager(reg)
    yt = await mgr.connect_stdio(server_id="youtube", command=sys.executable, args=["-m", "jarvis_core.mcp_servers.youtube_mcp"])
    ch = await mgr.connect_stdio(server_id="chrome", command=sys.executable, args=["-m", "jarvis_core.mcp_servers.chrome_mcp"])
    try:
        assert yt["ok"] is True
        assert ch["ok"] is True
        assert set(yt["tools_registered"]) >= {
            "mcp.youtube.yt_search_videos",
            "mcp.youtube.yt_play",
            "mcp.youtube.yt_player_control",
            "mcp.youtube.yt_get_state",
            "mcp.youtube.yt_get_transcript",
        }
        assert set(ch["tools_registered"]) >= {
            "mcp.chrome.chrome_open_url",
            "mcp.chrome.chrome_search",
            "mcp.chrome.chrome_tabs",
            "mcp.chrome.chrome_dom_snapshot",
            "mcp.chrome.chrome_click",
            "mcp.chrome.chrome_type",
            "mcp.chrome.chrome_read_page",
            "mcp.chrome.chrome_scroll",
            "mcp.chrome.chrome_shortcut",
        }
        disc = [t["name"] for t in reg.discover("play kesariya song on youtube", limit=8)]
        assert any(name.startswith("mcp.youtube.") for name in disc)
        bad_sc = await reg.invoke("mcp.chrome.chrome_shortcut", {"name": "invalid_xyz"})
        assert bad_sc["ok"] is False
    finally:
        await mgr.disconnect_all()

    # System tools & Auto-Improvement Engine verification
    from jarvis_core.agents.learning import AutoImprovementEngine
    from jarvis_core.control.system_ctrl import get_system_status

    native_reg = ToolRegistry()
    register_native_tools(native_reg)
    pwr = await native_reg.invoke("system_power", {"action": "lock"}, confirmed=False)
    assert pwr["ok"] is False and pwr.get("confirmation_required") is True
    st = get_system_status()
    assert st["ok"] is True

    engine = AutoImprovementEngine()
    saved = engine.record_task_outcome(
        objective="open youtube and play kesariya song",
        status="completed",
        completed_actions=[
            {"tool": "launch_application", "ok": False, "error": "stale focus"},
            {"tool": "mcp.youtube.yt_play", "ok": True},
        ],
    )
    assert saved is not None and saved["source"] == "recovery"
    recalled = engine.recall_lessons("play song on youtube", limit=3)
    assert any("yt_play" in item["better_rule"] for item in recalled)
    assert engine.upsert_lesson(domain="desktop", trigger_pattern="hack", better_rule="bypass security permission") is None
