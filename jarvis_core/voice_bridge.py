"""Real-Time Voice Bridge connecting `jarvis_voice` to `jarvis_core`.

Supports:
  * Immediate voice Emergency Stop ("jarvis stop", "stop", "ruko")
  * Instant Pause & Resume ("pause the current task", "resume")
  * Mid-task steering ("open notepad instead")
  * Fast-path or asynchronous MultiAgentCoordinator execution without blocking voice
"""

from __future__ import annotations

import asyncio
import re
from typing import Any, Awaitable, Callable
import uuid

from jarvis_core.agents.orchestrator import (
    cancel_paused_skydive,
    get_paused_skydive,
    list_paused_skydive_ids,
    resume_skydive_task,
    run_skydive_task,
    try_deterministic_fast_path,
)
from jarvis_core.agents.specialists import coordinator
from jarvis_core.control.scheduler import (
    cancellation_registry,
    desktop_scheduler,
    emergency_stop_manager,
)
from jarvis_core.tools.registry import tool_registry

STOP_PATTERNS = re.compile(r"^(?:jarvis\s+)?(?:stop|ruko|band karo|cancel|abort|halt)(?:\s+now|\s+karo)?[.!]*$", re.I)
PAUSE_PATTERNS = re.compile(r"^(?:jarvis\s+)?pause(?:\s+the)?(?:\s+current)?(?:\s+task)?[.!]*$", re.I)
RESUME_PATTERNS = re.compile(r"^(?:jarvis\s+)?(?:resume|continue)(?:\s+the)?(?:\s+current)?(?:\s+task)?[.!]*$", re.I)
APPROVE_PATTERNS = re.compile(
    r"^(?:haa+n*|han+ji?|yes+|yeah|yea|yep|okie?|oky+|okay|sure|go\s*ahead|approve|theek\s*hai|thik\s*h?ai?|bilkul|chalo|acha|accha|kar\s*do|continue|proceed|done)[.!]*$",
    re.I,
)
REJECT_PATTERNS = re.compile(
    r"^(?:nahi+n*|nhi+|na+|no+|nope|cancel|stop|mat\s*k[ar]*ro|ruk\s*jao|reject|band\s*k[ar]*ro|rehne\s*de|abort)[.!]*$",
    re.I,
)


class VoiceCommandBridge:
    """Routes real-time spoken transcripts to stop, pause, resume, steer, fast-path, or async coordinator."""

    def __init__(self) -> None:
        self._active_tasks: dict[str, asyncio.Task[dict[str, Any]]] = {}

    def active_task_ids(self) -> list[str]:
        self._active_tasks = {tid: t for tid, t in self._active_tasks.items() if not t.done()}
        return list(self._active_tasks.keys())

    async def handle_transcript(
        self,
        transcript: str,
        *,
        emit: Callable[[str, dict[str, Any]], Awaitable[None]] | None = None,
    ) -> dict[str, Any]:
        text = transcript.strip()
        if not text:
            return {"ok": False, "spoken_reply": "I didn't catch that."}

        # 1. Immediate Voice Emergency Stop
        if STOP_PATTERNS.match(text):
            desktop_scheduler.clear_pending()
            estop = emergency_stop_manager.trigger(f"Voice stop: {text}")
            for t in self._active_tasks.values():
                if not t.done():
                    t.cancel()
            for ptid in list_paused_skydive_ids():
                cancel_paused_skydive(ptid, f"Voice stop: {text}")
            return {
                "ok": True,
                "action": "emergency_stop",
                "spoken_reply": "Stopped all desktop actions immediately.",
                **estop,
            }

        # 2. Voice Pause / Resume on active task
        active_ids = self.active_task_ids()
        if PAUSE_PATTERNS.match(text):
            paused_count = 0
            for tid in active_ids:
                tok = cancellation_registry.get(tid)
                if tok:
                    tok.pause("Voice pause")
                    paused_count += 1
            desktop_scheduler.clear_pending()
            return {
                "ok": True,
                "action": "paused",
                "paused_tasks": paused_count,
                "spoken_reply": "Paused the current task." if paused_count else "No active task to pause.",
            }

        if RESUME_PATTERNS.match(text):
            if emergency_stop_manager.is_latched():
                emergency_stop_manager.acknowledge_reset("Voice resume")
            resumed_count = 0
            for tid in active_ids:
                tok = cancellation_registry.get(tid)
                if tok and tok.is_paused:
                    tok.resume()
                    resumed_count += 1
            paused_ids = list_paused_skydive_ids()
            if resumed_count == 0 and paused_ids:
                ptid = paused_ids[-1]
                snap = get_paused_skydive(ptid) or {}
                confirmed = snap.get("pending_confirmation_tool") if isinstance(snap.get("pending_confirmation_tool"), dict) else None
                if not confirmed:
                    # awaiting user action (CAPTCHA/login/password): continue after user says resume
                    async def _continue_runner() -> dict[str, Any]:
                        return await resume_skydive_task(
                            ptid,
                            emit=emit,
                            note="User resolved the issue and asked to continue.",
                        ) or {"status": "failed"}

                    task = asyncio.create_task(_continue_runner())
                    self._active_tasks[ptid] = task
                    return {
                        "ok": True,
                        "action": "resumed",
                        "task_id": ptid,
                        "spoken_reply": "Continuing from the current screen.",
                    }
            return {
                "ok": True,
                "action": "resumed",
                "resumed_tasks": resumed_count,
                "spoken_reply": "Resuming from current screen state." if resumed_count else "Ready.",
            }

        # 3. Active task mid-flight steering (e.g. "open notepad instead")
        if active_ids:
            tid = active_ids[-1]
            tok = cancellation_registry.get(tid)
            if tok is not None:
                tok.push_steer(text)
                if tok.is_paused:
                    tok.resume()
                return {
                    "ok": True,
                    "action": "steered",
                    "task_id": tid,
                    "spoken_reply": f"Got it, adjusting active task: {text}",
                }

        # 3b. Confirmation / rejection for a paused Skydive task (approval gate / CAPTCHA / login)
        paused_ids = list_paused_skydive_ids()
        if paused_ids and (APPROVE_PATTERNS.match(text) or REJECT_PATTERNS.match(text)):
            ptid = paused_ids[-1]
            snap = get_paused_skydive(ptid) or {}
            if REJECT_PATTERNS.match(text):
                cancel_paused_skydive(ptid, "Rejected by voice")
                return {
                    "ok": True,
                    "action": "rejected",
                    "task_id": ptid,
                    "spoken_reply": "Theek hai, maine woh action cancel kar diya.",
                }
            confirmed = snap.get("pending_confirmation_tool") if isinstance(snap.get("pending_confirmation_tool"), dict) else None

            async def _resume_runner() -> dict[str, Any]:
                return await resume_skydive_task(ptid, emit=emit, confirmed_tool=confirmed) or {"status": "failed"}

            task = asyncio.create_task(_resume_runner())
            self._active_tasks[ptid] = task
            return {
                "ok": True,
                "action": "approved",
                "task_id": ptid,
                "spoken_reply": "Theek hai, approved — aage badh raha hoon.",
            }

        # 4. Deterministic zero-LLM fast-path (<50ms reply)
        fast = try_deterministic_fast_path(text)
        if fast:
            step = fast[0]
            res = await tool_registry.invoke(step["tool"], step["arguments"])
            return {
                "ok": bool(res.get("ok")),
                "action": "fast_path",
                "spoken_reply": step["description"] if res.get("ok") else f"Failed: {res.get('error')}",
                "result": res,
            }

        # 5. Launch Skydive adaptive laptop-control loop in background so voice stays responsive
        tid = f"voice-{uuid.uuid4().hex[:8]}"

        async def _runner() -> dict[str, Any]:
            return await run_skydive_task(goal=text, task_id=tid, emit=emit)

        task = asyncio.create_task(_runner())
        self._active_tasks[tid] = task
        return {
            "ok": True,
            "action": "started",
            "task_id": tid,
            "taskId": tid,
            "mode": "skydive",
            "spoken_reply": f"On it — working on {text[:80]}. Say stop anytime to cancel.",
        }


voice_bridge = VoiceCommandBridge()
