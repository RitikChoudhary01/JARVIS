"""Skydive continuous laptop-control integration tests (resumable approvals, routing, normalization)."""

from __future__ import annotations

from unittest.mock import AsyncMock, patch

import pytest

from jarvis_core.agents import orchestrator
from jarvis_core.agents.orchestrator import (
    choose_execution_mode,
    get_paused_skydive,
    resume_skydive_task,
    run_skydive_task,
)
from jarvis_core.server import _normalize_task_result
from jarvis_core.tools.native_tools import register_native_tools


def _fake_screen():
    return type(
        "S",
        (),
        {
            "application": "explorer.exe",
            "active_window": "Files",
            "browser_url": "",
            "detected_dialogs": [],
            "visible_elements": [],
            "ocr_text": "Ready",
            "perception_source": "windows-media-ocr",
            "perception_ms": 5.0,
            "model_dump": lambda self: {
                "application": "explorer.exe",
                "active_window": "Files",
                "visible_elements": [],
                "ocr_text": "Ready",
            },
        },
    )()


@pytest.mark.asyncio
async def test_confirmation_pause_then_resume_executes_same_task(tmp_path):
    register_native_tools()
    target = tmp_path / "to_delete.txt"
    target.write_text("temp", encoding="utf-8")
    task_id = "sky-confirm-test"
    llm_replies = [
        {
            "done": False,
            "steps": [
                {
                    "tool": "delete_path",
                    "arguments": {"path": str(target)},
                    "description": "Delete temporary file",
                }
            ],
            "_meta": {"model": "fast-mock", "latency_ms": 8.0},
        },
        {
            "done": True,
            "summary": "Deleted the temporary file.",
            "_meta": {"model": "fast-mock", "latency_ms": 6.0},
        },
    ]

    with (
        patch("jarvis_core.agents.orchestrator.capture_manager.begin_watch", return_value="mock"),
        patch("jarvis_core.agents.orchestrator.capture_manager.end_watch", return_value=None),
        patch("jarvis_core.agents.orchestrator.build_screen_state", new=AsyncMock(return_value=_fake_screen())),
        patch("jarvis_core.agents.orchestrator.model_router.complete_json", side_effect=llm_replies),
    ):
        first = await run_skydive_task(goal="Delete the temporary file", task_id=task_id)
        assert first["status"] == "awaiting_approval"
        assert first["requires_approval"] is True
        assert first["pending_confirmation_tool"]["tool"] == "delete_path"
        assert target.is_file(), "Paused destructive step must NOT execute before approval"
        snap = get_paused_skydive(task_id)
        assert snap is not None

        resumed = await resume_skydive_task(
            task_id,
            confirmed_tool=first["pending_confirmation_tool"],
        )
        assert resumed is not None
        assert resumed["status"] == "completed"
        assert not target.exists(), "Approved delete_path should run on resume"
        assert get_paused_skydive(task_id) is None


@pytest.mark.asyncio
async def test_need_user_pause_then_continue(tmp_path):
    register_native_tools()
    target = tmp_path / "hello.txt"
    task_id = "sky-needuser-test"
    llm_replies = [
        {"steps": [], "done": False, "need_user": "Please solve the CAPTCHA in Chrome"},
        {
            "done": False,
            "steps": [
                {"tool": "write_file", "arguments": {"path": str(target), "content": "Hello"}, "description": "Write hello file"}
            ],
            "_meta": {"model": "fast-mock", "latency_ms": 5.0},
        },
        {"done": True, "summary": "CAPTCHA solved and file written.", "_meta": {"model": "fast-mock", "latency_ms": 5.0}},
    ]

    with (
        patch("jarvis_core.agents.orchestrator.capture_manager.begin_watch", return_value="mock"),
        patch("jarvis_core.agents.orchestrator.capture_manager.end_watch", return_value=None),
        patch("jarvis_core.agents.orchestrator.build_screen_state", new=AsyncMock(return_value=_fake_screen())),
        patch("jarvis_core.agents.orchestrator.model_router.complete_json", side_effect=llm_replies),
    ):
        first = await run_skydive_task(goal="Write hello file on the web app after login", task_id=task_id)
        assert first["status"] == "awaiting_approval"
        assert first["requires_approval"] is True
        assert first.get("pending_confirmation_tool") is None
        assert "CAPTCHA" in str(first.get("approval_reason"))

        resumed = await resume_skydive_task(task_id, note="User solved the CAPTCHA and said continue.")
        assert resumed is not None
        assert resumed["status"] == "completed"
        assert target.read_text(encoding="utf-8") == "Hello"


def test_choose_execution_mode_routes_desktop_goals_to_skydive():
    assert choose_execution_mode("open notepad and write Hello ARIA") == "skydive"
    assert choose_execution_mode("search youtube for lofi and play the first video") == "skydive"
    assert choose_execution_mode("go to settings and open display") == "skydive"
    assert choose_execution_mode("scroll down") == "skydive"
    assert choose_execution_mode("research and compare TTS options and write a report") == "coordinator"


def test_normalize_task_result_for_ui_and_voice():
    norm = _normalize_task_result(
        {
            "task_id": "sky-1",
            "status": "awaiting_approval",
            "requires_approval": True,
            "approval_reason": "Confirmation required before running 'delete_path'.",
            "pending_confirmation_tool": {"tool": "delete_path", "arguments": {"path": "x"}, "description": "Delete x"},
            "completed_actions": [{"tool": "write_file", "ok": True, "description": "Wrote file"}],
        },
        mode="skydive",
    )
    assert norm["taskId"] == "sky-1"
    assert norm["ok"] is False
    assert norm["requiresApproval"] is True
    assert norm["pendingConfirmationTool"]["tool"] == "delete_path"
    assert norm["summary"]

    done = _normalize_task_result(
        {
            "task_id": "sky-2",
            "status": "completed",
            "final_summary": "Played the video.",
            "completed_actions": [{"tool": "click", "ok": True, "description": "Clicked video"}],
        },
        mode="skydive",
    )
    assert done["ok"] is True
    assert done["summary"] == "Played the video."
    assert done["requiresApproval"] is False
    assert done["taskId"] == "sky-2"


def test_live_perception_snapshot_freshness_and_status():
    import asyncio

    from jarvis_core.perception.live_perception import LivePerception

    async def _run():
        lp = LivePerception()
        assert lp.get_fresh() is None
        snap = lp.publish(_fake_screen(), seq=7)
        assert snap["seq"] == 7
        assert lp.get_fresh(max_age_s=5.0, min_seq=7) is not None
        assert lp.get_fresh(max_age_s=5.0, min_seq=8) is None
        st = lp.status()
        assert st["refreshes"] == 1 and st["snapshot_seq"] == 7
        await lp.aclose()

    asyncio.run(_run())


@pytest.mark.asyncio
async def test_live_screen_action_marker_emitted_on_click():
    register_native_tools()
    events: list[tuple[str, dict]] = []

    async def _emit(name: str, data: dict) -> None:
        events.append((name, data))

    llm_replies = [
        {
            "done": False,
            "steps": [
                {
                    "tool": "click",
                    "arguments": {"x": 420, "y": 640, "norm1000": True},
                    "description": "Click the play button",
                }
            ],
            "_meta": {"model": "fast-mock", "latency_ms": 5.0},
        },
        {"done": True, "summary": "Clicked the play button.", "_meta": {"model": "fast-mock", "latency_ms": 5.0}},
    ]
    fake_res = {"ok": True, "x": 800, "y": 500, "latency_ms": 12.0}

    with (
        patch("jarvis_core.agents.orchestrator.capture_manager.begin_watch", return_value="mock"),
        patch("jarvis_core.agents.orchestrator.capture_manager.end_watch", return_value=None),
        patch("jarvis_core.agents.orchestrator.build_screen_state", new=AsyncMock(return_value=_fake_screen())),
        patch("jarvis_core.agents.orchestrator.model_router.complete_json", side_effect=llm_replies),
        patch("jarvis_core.agents.orchestrator.wait_until_settled", new=AsyncMock(return_value=None)),
        patch.object(orchestrator.tool_registry, "invoke", new=AsyncMock(return_value=fake_res)),
    ):
        res = await run_skydive_task(goal="Click the play button", task_id="sky-marker-test", emit=_emit)

    assert res["status"] == "completed"
    exec_events = [d for _, d in events if d.get("stage") == "execute"]
    assert exec_events and exec_events[0]["marker"] == {"x": 420.0, "y": 640.0}
    result_events = [d for _, d in events if d.get("stage") == "execute_result"]
    assert result_events and "marker" in result_events[0]
    assert result_events[0]["marker"]["x"] == 416.7


@pytest.mark.asyncio
async def test_fast_path_runs_without_llm_or_watchers():
    register_native_tools()
    events: list[tuple[str, dict]] = []

    async def _emit(name: str, data: dict) -> None:
        events.append((name, data))

    fake_res = {"ok": True, "latency_ms": 3.0}
    with (
        patch("jarvis_core.agents.orchestrator.capture_manager.begin_watch", side_effect=AssertionError("fast path must not capture")),
        patch("jarvis_core.agents.orchestrator.model_router.complete_json", side_effect=AssertionError("fast path must not call LLM")),
        patch.object(orchestrator.tool_registry, "invoke", new=AsyncMock(return_value=fake_res)) as inv,
    ):
        res = await run_skydive_task(goal="set volume to 35", task_id="sky-fast-test", emit=_emit)

    assert res["status"] == "completed" and res.get("fast_path") is True
    assert res["completed_actions"][0]["tool"] == "system_volume"
    inv.assert_awaited_once()
    assert any(d.get("stage") == "execute_result" and d.get("ok") is True for _, d in events)
    from jarvis_core.perception.live_perception import live_perception

    assert live_perception.status()["active"] is False


@pytest.mark.asyncio
async def test_non_visual_batch_skips_settle_and_extra_llm_cycle():
    register_native_tools()
    llm_replies = [
        {
            "done": False,
            "steps": [
                {"tool": "system_volume", "arguments": {"action": "up", "steps": 2}, "description": "Volume up"},
                {"tool": "system_brightness", "arguments": {"action": "up", "step": 15}, "description": "Brightness up"},
            ],
            "_meta": {"model": "fast-mock", "latency_ms": 4.0},
        },
        {"done": True, "summary": "Volume and brightness raised.", "_meta": {"model": "fast-mock", "latency_ms": 3.0}},
    ]
    settle_mock = AsyncMock(return_value=None)
    with (
        patch("jarvis_core.agents.orchestrator.capture_manager.begin_watch", return_value="mock"),
        patch("jarvis_core.agents.orchestrator.capture_manager.end_watch", return_value=None),
        patch("jarvis_core.agents.orchestrator.build_screen_state", new=AsyncMock(return_value=_fake_screen())),
        patch("jarvis_core.agents.orchestrator.model_router.complete_json", side_effect=llm_replies) as llm,
        patch("jarvis_core.agents.orchestrator.wait_until_settled", new=settle_mock),
        patch.object(orchestrator.tool_registry, "invoke", new=AsyncMock(return_value={"ok": True, "latency_ms": 2.0})),
    ):
        res = await run_skydive_task(goal="volume up and brightness up", task_id="sky-batch-test")

    assert res["status"] == "completed"
    assert [a["tool"] for a in res["completed_actions"]] == ["system_volume", "system_brightness"]
    # One decide for both queued steps + one final done check: no extra LLM call between batch steps.
    assert llm.call_count == 2
    settle_mock.assert_not_awaited()


@pytest.mark.asyncio
async def test_skydive_findings_propagate_and_session_continues(tmp_path):
    import json

    register_native_tools()
    orchestrator.clear_session_context()
    src = tmp_path / "source.txt"
    src.write_text("PROJECT_ALPHA_42", encoding="utf-8")
    dst = tmp_path / "summary.txt"

    seen_prompts: list[dict] = []

    async def fake_llm(*, system: str, user: str, tier: str = "fast", image_b64: str = "", temperature: float = 0.1):
        payload = json.loads(user)
        seen_prompts.append(payload)
        if payload["objective"].startswith("Read"):
            if not payload["completed"]:
                return {"done": False, "steps": [{"tool": "read_file", "arguments": {"path": str(src)}, "description": "Read source file"}]}
            return {"done": True, "summary": "Read source."}
        # Second consecutive task relies on session_context & findings from task 1
        return {
            "done": bool(payload["completed"]),
            "steps": [] if payload["completed"] else [{"tool": "write_file", "arguments": {"path": str(dst), "content": "Copied"}, "description": "Write dst"}],
            "summary": "Continued smoothly.",
        }

    with (
        patch("jarvis_core.agents.orchestrator.capture_manager.begin_watch", return_value="mock"),
        patch("jarvis_core.agents.orchestrator.capture_manager.end_watch", return_value=None),
        patch("jarvis_core.agents.orchestrator.build_screen_state", new=AsyncMock(return_value=_fake_screen())),
        patch("jarvis_core.agents.orchestrator.model_router.complete_json", side_effect=fake_llm),
    ):
        r1 = await run_skydive_task(goal="Read source file", task_id="sky-cont-1")
        assert r1["status"] == "completed"
        # Check second LLM prompt of task 1 actually received `findings` with file content
        assert any("PROJECT_ALPHA_42" in f for f in seen_prompts[1]["findings"])

        r2 = await run_skydive_task(goal="Now save summary", task_id="sky-cont-2")
        assert r2["status"] == "completed"
        # Task 2 cycle 1 receives Task 1's session_context automatically
        t2_ctx = [p.get("session_context") for p in seen_prompts if p["objective"] == "Now save summary"]
        assert t2_ctx and t2_ctx[0] and t2_ctx[0][-1]["files"]


@pytest.mark.asyncio
async def test_unchanged_screen_reuses_snapshot_without_rebuild():
    import numpy as np

    register_native_tools()
    from jarvis_core.perception.live_perception import live_perception

    live_perception.invalidate()
    build_mock = AsyncMock(return_value=_fake_screen())
    llm_replies = [
        {"done": False, "steps": [{"tool": "system_status", "arguments": {}, "description": "Check health"}]},
        {"done": True, "summary": "Healthy."},
    ]
    with (
        patch("jarvis_core.agents.orchestrator.capture_manager.begin_watch", return_value="mock"),
        patch("jarvis_core.agents.orchestrator.capture_manager.end_watch", return_value=None),
        patch("jarvis_core.agents.orchestrator.capture_manager.has_changed_since", return_value=False),
        patch("jarvis_core.agents.orchestrator.get_active_window_info", return_value={"title": "Files"}),
        patch("jarvis_core.agents.orchestrator.build_screen_state", new=build_mock),
        patch("jarvis_core.agents.orchestrator.model_router.complete_json", side_effect=llm_replies),
        patch.object(orchestrator.tool_registry, "invoke", new=AsyncMock(return_value={"ok": True, "summary": "OK"})),
    ):
        res = await run_skydive_task(goal="Inspect telemetry metrics and verify overall state", task_id="sky-reuse-test")

    assert res["status"] == "completed"
    # Cycle 1 builds once; Cycle 2 after non-visual `system_status` reuses live snapshot without calling build_screen_state again
    assert build_mock.await_count == 1

    # Also verify settle ignores micro flicker <0.55% area
    from jarvis_core.perception.settle import meaningful_diff_area

    a = np.zeros((180, 320, 3), dtype=np.uint8)
    b = a.copy()
    b[10:14, 10:12] = 255
    assert meaningful_diff_area(a, b) == (0, 0)


@pytest.mark.asyncio
async def test_self_recovery_continues_past_transient_failures():
    register_native_tools()
    seen_hints: list[str] = []

    async def fake_llm(*, system: str, user: str, tier: str = "fast", image_b64: str = "", temperature: float = 0.1):
        import json

        p = json.loads(user)
        if p.get("recovery_hint"):
            seen_hints.append(p["recovery_hint"])
        ok_cnt = sum(1 for a in p["completed"] if a.get("ok"))
        if ok_cnt:
            return {"done": True, "summary": "Recovered cleanly."}
        return {"done": False, "steps": [{"tool": "focus_window", "arguments": {"target": "Notepad"}, "description": "Focus Notepad"}]}

    side_effects = [
        {"ok": False, "error": "Miss 1"},
        {"ok": False, "error": "Miss 2"},
        {"ok": False, "error": "Miss 3"},
        {"ok": False, "error": "Miss 4"},
        {"ok": True, "summary": "Focused Notepad"},
    ]
    with (
        patch("jarvis_core.agents.orchestrator.capture_manager.begin_watch", return_value="mock"),
        patch("jarvis_core.agents.orchestrator.capture_manager.end_watch", return_value=None),
        patch("jarvis_core.agents.orchestrator.capture_manager.get_som_jpeg_b64", return_value={"image_b64": ""}),
        patch("jarvis_core.agents.orchestrator.build_screen_state", new=AsyncMock(return_value=_fake_screen())),
        patch("jarvis_core.agents.orchestrator.model_router.complete_json", side_effect=fake_llm),
        patch("jarvis_core.agents.orchestrator.wait_until_settled", new=AsyncMock(return_value=None)),
        patch.object(orchestrator.tool_registry, "invoke", side_effect=side_effects),
    ):
        res = await run_skydive_task(goal="Focus Notepad reliably", task_id="sky-recover-test")

    assert res["status"] == "completed"
    assert len(seen_hints) >= 3


@pytest.mark.asyncio
async def test_cached_element_uia_read_text_and_parallel_research():
    from jarvis_core.control.uia_actions import uia_read_text
    from jarvis_core.perception.screen_state import ScreenElement, _LATEST_ELEMENT_CACHE

    _LATEST_ELEMENT_CACHE["u99"] = ScreenElement(
        element_id="u99",
        source="windows_uia",
        role_or_type="OutputText",
        label="Display is 126",
        automation_id="CalculatorResults",
        value="Display is 126",
    )
    try:
        res = uia_read_text(automation_id="u99")
        assert res["ok"] is True and res["text"] == "Display is 126"
    finally:
        _LATEST_ELEMENT_CACHE.pop("u99", None)


@pytest.mark.asyncio
async def test_hwnd_control_cache_and_invalidation():
    from jarvis_core.perception.event_cache import HwndControlCache

    cache = HwndControlCache(ttl_s=3.0)
    rect = {"x": 10, "y": 20, "w": 500, "h": 400}
    sample = {"elements": [{"element_id": "u1", "label": "Save"}], "dialogs": []}
    cache.put(hwnd=12345, title="Notepad", rect=rect, frame_seq=10, uia_res=sample)

    assert cache.get(hwnd=12345, title="Notepad", rect=rect, frame_seq=10) == sample
    # Any geometry/title/frame change automatically misses cache
    assert cache.get(hwnd=12345, title="*Notepad", rect=rect, frame_seq=10) is None
    assert cache.get(hwnd=12345, title="Notepad", rect=rect, frame_seq=11) is None
    cache.invalidate(12345)
    assert cache.get(hwnd=12345, title="Notepad", rect=rect, frame_seq=10) is None


@pytest.mark.asyncio
async def test_four_lane_multi_execution_runs_concurrently():
    import asyncio
    from jarvis_core.agents.lane_manager import MultiExecutionManager, classify_goal_lane

    mgr = MultiExecutionManager()
    assert classify_goal_lane("set volume to 50") == "os_headless"
    assert classify_goal_lane("research and compare speech models") == "research_pool"
    assert classify_goal_lane("open Notepad and write hello") == "foreground_desktop"

    active_peaks = {"os_headless": 0, "fg_concurrent": 0}
    cur_fg = 0
    cur_os = 0

    async def _run_os(idx: int):
        nonlocal cur_os
        cur_os += 1
        active_peaks["os_headless"] = max(active_peaks["os_headless"], cur_os)
        await asyncio.sleep(0.08)
        cur_os -= 1
        return {"ok": True, "status": "completed", "summary": f"os-{idx}"}

    async def _run_fg(idx: int):
        nonlocal cur_fg
        cur_fg += 1
        active_peaks["fg_concurrent"] = max(active_peaks["fg_concurrent"], cur_fg)
        await asyncio.sleep(0.06)
        cur_fg -= 1
        return {"ok": True, "status": "completed", "summary": f"fg-{idx}"}

    out = await asyncio.gather(
        mgr.run_in_lane(task_id="m1", goal="volume 30", lane="os_headless", coro_fn=lambda: _run_os(1)),
        mgr.run_in_lane(task_id="m2", goal="check battery", lane="os_headless", coro_fn=lambda: _run_os(2)),
        mgr.run_in_lane(task_id="m3", goal="open notepad", lane="foreground_desktop", coro_fn=lambda: _run_fg(1)),
        mgr.run_in_lane(task_id="m4", goal="open calc", lane="foreground_desktop", coro_fn=lambda: _run_fg(2)),
    )
    assert all(r["status"] == "completed" for r in out)
    # os_headless executes concurrently (peak >= 2), while foreground_desktop stays strictly serialized (= 1)
    assert active_peaks["os_headless"] >= 2
    assert active_peaks["fg_concurrent"] == 1
    snap = mgr.snapshot()
    assert len(snap["recent"]) == 4 and set(snap["lanes"].keys()) == {
        "foreground_desktop", "background_browser", "os_headless", "research_pool"
    }


@pytest.mark.asyncio
async def test_compiled_skill_cache_zero_llm_replay_and_safe_fallback(tmp_path):
    from jarvis_core.agents.skill_cache import SkillCache

    register_native_tools()
    isolated_cache = SkillCache(db_path=tmp_path / "skills.db")
    target = tmp_path / "macro.txt"

    compiled = isolated_cache.compile_from_run(
        goal='Create macro note "Alpha42" cleanly',
        completed_actions=[
            {"tool": "create_folder", "args": {"path": str(tmp_path / "sub")}, "ok": True, "description": "Create folder"},
            {"tool": "write_file", "args": {"path": str(target), "content": "Alpha42"}, "ok": True, "description": "Write file"},
        ],
        had_any_failure=False,
        elapsed_ms=42.0,
    )
    assert compiled is True

    # Parameterized template match hydrates new slot value ("Beta99") with 0 LLM calls
    hit = isolated_cache.match('Create macro note "Beta99" cleanly')
    assert hit is not None and hit["steps"][1]["arguments"]["content"] == "Beta99"

    with (
        patch("jarvis_core.agents.orchestrator.skill_cache", isolated_cache),
        patch("jarvis_core.agents.orchestrator.capture_manager.begin_watch", side_effect=AssertionError("zero-LLM replay skips capture")),
        patch("jarvis_core.agents.orchestrator.model_router.complete_json", side_effect=AssertionError("zero-LLM replay skips LLM")),
    ):
        res = await run_skydive_task(
            goal='Create macro note "Beta99" cleanly',
            task_id="sky-skill-replay",
            use_skill_cache=True,
        )
    assert res["status"] == "completed" and res.get("compiled_skill") is True
    assert target.read_text(encoding="utf-8") == "Beta99"


@pytest.mark.asyncio
async def test_server_missions_skills_and_batch_endpoints():
    from httpx import ASGITransport, AsyncClient
    from jarvis_core.server import app

    register_native_tools()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        rm = await ac.get("/missions")
        assert rm.status_code == 200 and rm.json()["ok"] is True
        rs = await ac.get("/skills/compiled")
        assert rs.status_code == 200 and rs.json()["ok"] is True
        rb = await ac.post("/tasks/run-batch", json={"goals": ["check battery status", "check cpu usage"], "mode": "skydive"})
        assert rb.status_code == 200 and rb.json()["count"] == 2 and rb.json()["ok"] is True


@pytest.fixture(autouse=True)
def _clean_paused():
    yield
    orchestrator._PAUSED_SKYDIVE.clear()  # noqa: SLF001
    orchestrator._ACTIVE_SKYDIVE.clear()  # noqa: SLF001
    orchestrator.clear_session_context()
