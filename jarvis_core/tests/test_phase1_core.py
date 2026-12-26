"""Phase 1 Verification Suite for JARVIS Core Desktop Control & Perception."""

from __future__ import annotations

import asyncio
import json
import os
import sys
import time
from pathlib import Path
from unittest.mock import AsyncMock, patch

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

os.environ["JARVIS_DISABLE_AUTO_CAPTURE"] = "1"

from jarvis_core.control.scheduler import (
    DesktopActionScheduler,
    EmergencyStopManager,
    HumanTakeoverMonitor,
    cancellation_registry,
    desktop_scheduler,
    emergency_stop_manager,
)
from jarvis_core.control.win32_input import MODIFIER_VKS, release_all_held_inputs
from jarvis_core.perception.capture import ScreenCaptureManager, compute_dhash, hamming_distance
from jarvis_core.perception.screen_state import (
    ScreenDimensions,
    ScreenElement,
    ScreenState,
    build_screen_state,
    set_browser_dom_provider,
)
from jarvis_core.server import app


@pytest.fixture(autouse=True)
def _reset_safety():
    emergency_stop_manager.acknowledge_reset("fixture setup")
    desktop_scheduler.takeover.clear_takeover()
    set_browser_dom_provider(None)
    yield
    emergency_stop_manager.acknowledge_reset("fixture cleanup")
    set_browser_dom_provider(None)


def test_emergency_stop_and_release_inputs():
    mgr = EmergencyStopManager()
    tok = cancellation_registry.create("phase1-estop")
    events: list[str] = []
    mgr.register_listener(lambda ev, _data: events.append(ev))

    res = mgr.trigger("unit test")
    assert mgr.is_latched() is True
    assert tok.is_cancelled is True
    assert res["released"] is True
    assert res["latency_ms"] < 150.0
    assert "emergency_stop.triggered" in events

    reset = mgr.acknowledge_reset("ok")
    assert reset["latched"] is False
    assert "emergency_stop.reset" in events
    cancellation_registry.release("phase1-estop")


def test_win32_modifier_release():
    import ctypes

    res = release_all_held_inputs()
    assert res["released"] is True
    assert res["modifiers_cleared"] == len(MODIFIER_VKS)
    user32 = ctypes.windll.user32
    for vk in MODIFIER_VKS:
        assert isinstance(int(user32.GetAsyncKeyState(vk)), int)


@pytest.mark.asyncio
async def test_desktop_scheduler_exclusive_lease_and_stale_rejection():
    sched = DesktopActionScheduler(takeover_monitor=HumanTakeoverMonitor(grace_s=0.0))
    timeline: list[str] = []

    async def worker(name: str):
        async def _act():
            timeline.append(f"start:{name}")
            await asyncio.sleep(0.05)
            timeline.append(f"end:{name}")
            return {"ok": True, "message": name}

        return await sched.run_exclusive(
            agent_id=name,
            action_name="click",
            coro_fn=_act,
            requires_physical_input=False,
        )

    r1, r2 = await asyncio.gather(worker("agentA"), worker("agentB"))
    assert r1["ok"] and r2["ok"]
    # Strict mutual exclusion: startA -> endA -> startB -> endB (or B then A), never interleaved
    assert timeline in (
        ["start:agentA", "end:agentA", "start:agentB", "end:agentB"],
        ["start:agentB", "end:agentB", "start:agentA", "end:agentA"],
    )

    # Stale expected window must be rejected
    stale = await sched.run_exclusive(
        agent_id="agentA",
        action_name="type_text",
        coro_fn=AsyncMock(return_value={"ok": True}),
        expected_window="__NON_EXISTENT_WINDOW_XYZ__",
        requires_physical_input=False,
    )
    assert stale["ok"] is False
    assert stale.get("stale_action") is True


@pytest.mark.asyncio
async def test_human_takeover_pauses_physical_action():
    monitor = HumanTakeoverMonitor(grace_s=1.0)
    sched = DesktopActionScheduler(takeover_monitor=monitor)
    with patch.object(monitor, "is_user_taking_control", return_value=True):
        res = await sched.run_exclusive(
            agent_id="computer_agent",
            action_name="click",
            coro_fn=AsyncMock(return_value={"ok": True}),
            requires_physical_input=True,
        )
    assert res["ok"] is False
    assert res.get("user_takeover") is True


def test_capture_manager_ring_buffer_and_dhash():
    mgr = ScreenCaptureManager(target_fps=20.0)
    assert mgr.frames.maxlen == 5

    rec = mgr.grab_once(1)
    assert rec.seq == 1
    assert rec.width > 0 and rec.height > 0
    snap = mgr.snapshot_metadata(refresh_if_empty=False)
    assert snap["capture_latency_ms"] >= 0.0
    assert snap["dpi_scale"] >= 1.0
    assert snap["buffer_len"] == 1

    # Synthetic dHash check
    f1 = np.zeros((180, 320, 3), dtype=np.uint8)
    f2 = f1.copy()
    cv2.rectangle(f2, (20, 20), (260, 140), (255, 255, 255), -1)
    h1 = compute_dhash(f1)
    h1b = compute_dhash(f1.copy())
    h2 = compute_dhash(f2)
    assert hamming_distance(h1, h1b) == 0
    assert hamming_distance(h1, h2) > 4


def test_screen_state_schema_has_no_screenshots():
    st = ScreenState(
        active_window="Untitled - Notepad",
        application="notepad.exe",
        process_id=100,
        window_handle=200,
        visible_elements=[ScreenElement(element_id="u1", source="windows_uia", role_or_type="Edit", label="Editor")],
        accessibility_elements=[ScreenElement(element_id="u1", source="windows_uia", role_or_type="Edit", label="Editor")],
        screen_dimensions=ScreenDimensions(width=1920, height=1080, monitor_index=1, dpi_scale=1.25),
        perception_confidence=0.88,
        state_version=1,
        perception_source="windows_uia",
    )
    serialized = json.dumps(st.model_dump())
    assert "image_b64" not in serialized
    assert "bgr" not in serialized
    assert st.has_semantic_elements() is True

    with pytest.raises(ValidationError):
        ScreenState(perception_confidence=1.8)


@pytest.mark.asyncio
async def test_semantic_priority_dom_uia_ocr():
    fake_snap = {
        "active_window": "Google Chrome",
        "active_application": "chrome.exe",
        "process_id": 111,
        "window_handle": 222,
        "active_monitor": 1,
        "monitors": [{"index": 1, "width": 1920, "height": 1080}],
        "dpi_scale": 1.0,
        "last_change_ts": 100.0,
    }

    async def fake_dom():
        return {"url": "https://example.com", "loading_state": "complete", "elements": [{"element_id": "b1", "role": "button", "label": "Search"}]}

    set_browser_dom_provider(fake_dom)
    with (
        patch("jarvis_core.perception.screen_state.capture_manager.snapshot_metadata", return_value=fake_snap),
        patch("jarvis_core.perception.screen_state.inspect_uia_elements") as mock_uia,
    ):
        st_dom = await build_screen_state()
        assert st_dom.perception_source == "browser_dom"
        assert st_dom.browser_url == "https://example.com"
        assert st_dom.has_semantic_elements() is True
        mock_uia.assert_not_called()

    set_browser_dom_provider(None)
    notepad_snap = {**fake_snap, "active_window": "Untitled - Notepad", "active_application": "notepad.exe"}
    with (
        patch("jarvis_core.perception.screen_state.capture_manager.snapshot_metadata", return_value=notepad_snap),
        patch("jarvis_core.perception.screen_state.inspect_uia_elements", return_value={"elements": [{"element_id": "u1", "role_or_type": "Edit", "label": "Text"}], "dialogs": []}),
        patch("jarvis_core.perception.screen_state.run_winrt_ocr_on_bgr", new=AsyncMock()) as mock_ocr,
    ):
        st_uia = await build_screen_state()
        assert st_uia.perception_source == "windows_uia"
        assert st_uia.has_semantic_elements() is True
        mock_ocr.assert_not_called()

    with (
        patch("jarvis_core.perception.screen_state.capture_manager.snapshot_metadata", return_value=notepad_snap),
        patch("jarvis_core.perception.screen_state.inspect_uia_elements", return_value={"elements": [], "dialogs": []}),
        patch("jarvis_core.perception.screen_state.capture_manager.latest_frame", return_value=type("F", (), {"bgr": np.zeros((100, 100, 3), dtype=np.uint8)})()),
        patch("jarvis_core.perception.screen_state.run_winrt_ocr_on_bgr", new=AsyncMock(return_value={"engine": "windows-media-ocr", "text": "Save File"})),
    ):
        st_ocr = await build_screen_state(allow_ocr_fallback=True)
        assert st_ocr.perception_source == "windows-media-ocr"
        assert "Save File" in st_ocr.ocr_text


def test_fastapi_server_lifespan_and_emergency_stop():
    with TestClient(app) as client:
        r_ping = client.get("/ping")
        assert r_ping.status_code == 200
        assert r_ping.json()["ok"] is True

        r_stop = client.post("/emergency-stop", json={"reason": "api test"})
        assert r_stop.status_code == 200
        assert r_stop.json()["latched"] is True

        r_exec = client.post("/execute", json={"action": "type_text", "params": {"text": "blocked"}})
        assert r_exec.status_code == 423
        assert r_exec.json()["emergency_stop"] is True

        r_bad_reset = client.post("/emergency-stop/reset", json={"acknowledged": False})
        assert r_bad_reset.status_code == 400

        r_ok_reset = client.post("/emergency-stop/reset", json={"acknowledged": True, "note": "cleared"})
        assert r_ok_reset.status_code == 200
        assert r_ok_reset.json()["latched"] is False
