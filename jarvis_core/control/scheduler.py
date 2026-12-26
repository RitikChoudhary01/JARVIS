"""Centralized Desktop Action Scheduler, Human Takeover, and Emergency Stop.

Enforces single execution authority: multiple agents may think in parallel,
but only one action owns physical mouse/keyboard input at any moment.
"""

from __future__ import annotations

import asyncio
from collections import deque
from dataclasses import dataclass, field
import heapq
import os
import threading
import time
from typing import Any, Awaitable, Callable
import uuid

from .win32_input import (
    ctypes,
    focus_window,
    get_active_window_info,
    get_cursor_pos,
    release_all_held_inputs,
    user32,
    wintypes,
)


class CancelToken:
    """Thread/async-safe cancellation and mid-task steer token."""

    def __init__(self, task_id: str) -> None:
        self.task_id = task_id
        self._cancelled = threading.Event()
        self._paused = threading.Event()
        self._lock = threading.Lock()
        self._steers: deque[str] = deque(maxlen=16)
        self.reason: str = ""
        self.pause_reason: str = ""

    @property
    def is_cancelled(self) -> bool:
        return self._cancelled.is_set()

    @property
    def is_paused(self) -> bool:
        return self._paused.is_set()

    def cancel(self, reason: str = "Cancelled") -> None:
        self.reason = reason
        self._cancelled.set()
        self._paused.clear()

    def pause(self, reason: str = "Paused for user control") -> None:
        self.pause_reason = reason
        self._paused.set()

    def resume(self) -> None:
        self.pause_reason = ""
        self._paused.clear()

    def push_steer(self, instruction: str) -> None:
        text = instruction.strip()
        if text:
            with self._lock:
                self._steers.append(text)

    def pop_steer(self) -> str | None:
        with self._lock:
            return self._steers.popleft() if self._steers else None


class CancellationRegistry:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._tokens: dict[str, CancelToken] = {}

    def create(self, task_id: str | None = None) -> CancelToken:
        tid = task_id or f"task-{uuid.uuid4().hex[:8]}"
        tok = CancelToken(tid)
        with self._lock:
            self._tokens[tid] = tok
        return tok

    def get(self, task_id: str) -> CancelToken | None:
        with self._lock:
            return self._tokens.get(task_id)

    def cancel_all(self, reason: str = "Emergency stop triggered") -> int:
        with self._lock:
            tokens = list(self._tokens.values())
        count = 0
        for tok in tokens:
            if not tok.is_cancelled:
                tok.cancel(reason)
                count += 1
        return count

    def release(self, task_id: str) -> None:
        with self._lock:
            self._tokens.pop(task_id, None)


cancellation_registry = CancellationRegistry()


class EmergencyStopManager:
    """Global emergency stop latch with Double-Escape detection and instant key release."""

    def __init__(self, double_tap_window_s: float = 0.45) -> None:
        self.double_tap_window_s = double_tap_window_s
        self._lock = threading.Lock()
        self._latched = False
        self._reason = ""
        self._triggered_at = 0.0
        self._trigger_count = 0
        self._listeners: list[Callable[[str, dict[str, Any]], None]] = []
        self._last_esc_ts = 0.0
        self._esc_was_down = False
        self._watcher_stop = threading.Event()
        self._watcher_thread: threading.Thread | None = None

    def is_latched(self) -> bool:
        with self._lock:
            return self._latched

    def status(self) -> dict[str, Any]:
        with self._lock:
            return {
                "latched": self._latched,
                "reason": self._reason,
                "triggered_at": self._triggered_at,
                "trigger_count": self._trigger_count,
            }

    def register_listener(self, cb: Callable[[str, dict[str, Any]], None]) -> None:
        with self._lock:
            self._listeners.append(cb)

    def _emit(self, event: str, payload: dict[str, Any]) -> None:
        with self._lock:
            listeners = list(self._listeners)
        for cb in listeners:
            try:
                cb(event, payload)
            except Exception:
                pass

    def trigger(self, reason: str = "User emergency stop") -> dict[str, Any]:
        t0 = time.perf_counter()
        rel = release_all_held_inputs()
        cancelled = cancellation_registry.cancel_all(reason)
        with self._lock:
            self._latched = True
            self._reason = reason
            self._triggered_at = time.time()
            self._trigger_count += 1
            count = self._trigger_count
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        payload = {
            "latched": True,
            "reason": reason,
            "cancelled_tasks": cancelled,
            "released": rel["released"],
            "latency_ms": latency_ms,
            "trigger_count": count,
        }
        self._emit("emergency_stop.triggered", payload)
        return payload

    def acknowledge_reset(self, note: str = "User acknowledged reset") -> dict[str, Any]:
        with self._lock:
            self._latched = False
            self._reason = ""
        payload = {"latched": False, "note": note}
        self._emit("emergency_stop.reset", payload)
        return payload

    def start_double_escape_watcher(self) -> None:
        """Start lightweight background Double-Escape monitor (Win32 GetAsyncKeyState)."""
        if os.name != "nt":
            return
        if self._watcher_thread and self._watcher_thread.is_alive():
            return
        self._watcher_stop.clear()
        VK_ESCAPE = 0x1B

        def _loop() -> None:
            while not self._watcher_stop.is_set():
                down = bool(user32.GetAsyncKeyState(VK_ESCAPE) & 0x8000)
                if down and not self._esc_was_down:
                    now = time.monotonic()
                    if now - self._last_esc_ts <= self.double_tap_window_s:
                        self._last_esc_ts = 0.0
                        if not self.is_latched():
                            self.trigger("Double-Escape emergency stop")
                    else:
                        self._last_esc_ts = now
                self._esc_was_down = down
                self._watcher_stop.wait(0.025)

        self._watcher_thread = threading.Thread(target=_loop, name="jarvis-esc-watcher", daemon=True)
        self._watcher_thread.start()

    def stop_double_escape_watcher(self) -> None:
        self._watcher_stop.set()


emergency_stop_manager = EmergencyStopManager()


class _LASTINPUTINFO(ctypes.Structure):
    _fields_ = [("cbSize", wintypes.UINT), ("dwTime", wintypes.DWORD)]


class HumanTakeoverMonitor:
    """Detects manual user mouse/keyboard activity so JARVIS yields cleanly."""

    def __init__(self, grace_s: float = 0.65) -> None:
        self.grace_s = grace_s
        self._lock = threading.Lock()
        self._last_agent_input_ts = 0.0
        self._last_agent_os_tick = 0
        self._last_agent_cursor: tuple[int, int] | None = None
        self._agent_executing = False
        self._takeover_active = False

    @staticmethod
    def _os_input_tick() -> int:
        if os.name != "nt":
            return 0
        lii = _LASTINPUTINFO(cbSize=ctypes.sizeof(_LASTINPUTINFO), dwTime=0)
        if not user32.GetLastInputInfo(ctypes.byref(lii)):
            return 0
        return int(lii.dwTime)

    def mark_agent_input(self) -> None:
        pos = get_cursor_pos() if os.name == "nt" else (0, 0)
        tick = self._os_input_tick()
        with self._lock:
            self._last_agent_input_ts = time.monotonic()
            self._last_agent_os_tick = tick
            self._last_agent_cursor = pos

    def set_executing(self, active: bool) -> None:
        pos = get_cursor_pos() if os.name == "nt" else (0, 0)
        tick = self._os_input_tick()
        with self._lock:
            self._agent_executing = active
            self._last_agent_input_ts = time.monotonic()
            self._last_agent_os_tick = tick
            self._last_agent_cursor = pos

    def _last_os_input_age_s(self) -> float:
        if os.name != "nt":
            return 999.0
        dw_time = self._os_input_tick()
        if not dw_time:
            return 999.0
        tick_now = ctypes.windll.kernel32.GetTickCount() & 0xFFFFFFFF
        elapsed_ms = (tick_now - dw_time) & 0xFFFFFFFF
        return elapsed_ms / 1000.0

    def is_user_taking_control(self) -> bool:
        with self._lock:
            last_agent = self._last_agent_input_ts
            last_agent_tick = self._last_agent_os_tick
            expected_cursor = self._last_agent_cursor
            executing = self._agent_executing
        # Never block the very first physical action before the agent has established a baseline
        if last_agent == 0.0:
            self.mark_agent_input()
            return False
        if executing and (time.monotonic() - last_agent) < 0.25:
            return False
        if (time.monotonic() - last_agent) < self.grace_s:
            return False
        cur_tick = self._os_input_tick()
        # If OS last-input tick has not changed since the agent's own SendInput, user did not intervene
        if cur_tick and last_agent_tick and cur_tick == last_agent_tick:
            return False
        age_s = self._last_os_input_age_s()
        # If human stopped touching input for >1.5s, yield back cleanly so agent can re-observe and resume
        if age_s > 1.5:
            self._takeover_active = False
            return False
        if expected_cursor is not None and os.name == "nt":
            cx, cy = get_cursor_pos()
            if abs(cx - expected_cursor[0]) > 24 or abs(cy - expected_cursor[1]) > 24:
                if age_s < 1.2:
                    self._takeover_active = True
                    return True
        if age_s < 0.45 and (time.monotonic() - last_agent) >= self.grace_s:
            self._takeover_active = True
            return True
        return False

    def clear_takeover(self) -> None:
        with self._lock:
            self._takeover_active = False


@dataclass(order=True)
class ScheduledRequest:
    priority: int
    seq: int
    request_id: str = field(compare=False)
    agent_id: str = field(compare=False)
    action_name: str = field(compare=False)
    expected_window: str | None = field(default=None, compare=False)
    requires_physical_input: bool = field(default=True, compare=False)


class DesktopActionScheduler:
    """Single centralized authority for all physical Windows desktop operations."""

    def __init__(self, takeover_monitor: HumanTakeoverMonitor | None = None) -> None:
        self._lease_lock = asyncio.Lock()
        self._queue_lock = threading.Lock()
        self._heap: list[ScheduledRequest] = []
        self._seq = 0
        self._cancelled_ids: set[str] = set()
        self._history: deque[dict[str, Any]] = deque(maxlen=200)
        self._active_owner: str | None = None
        self.takeover = takeover_monitor or HumanTakeoverMonitor()

    def queue_snapshot(self) -> list[dict[str, Any]]:
        with self._queue_lock:
            return [
                {
                    "request_id": r.request_id,
                    "agent_id": r.agent_id,
                    "action": r.action_name,
                    "priority": r.priority,
                }
                for r in sorted(self._heap)
                if r.request_id not in self._cancelled_ids
            ]

    def history(self, limit: int = 50) -> list[dict[str, Any]]:
        return list(self._history)[-limit:]

    def cancel_request(self, request_id: str) -> bool:
        with self._queue_lock:
            self._cancelled_ids.add(request_id)
        return True

    def clear_pending(self) -> int:
        with self._queue_lock:
            n = len(self._heap)
            self._heap.clear()
            self._cancelled_ids.clear()
            return n

    async def run_exclusive(
        self,
        *,
        agent_id: str,
        action_name: str,
        coro_fn: Callable[[], Awaitable[dict[str, Any]]],
        priority: int = 5,
        expected_window: str | None = None,
        requires_physical_input: bool = True,
        verify_fn: Callable[[dict[str, Any], dict[str, Any]], tuple[bool, str]] | None = None,
        timeout_s: float = 15.0,
    ) -> dict[str, Any]:
        """Acquire exclusive desktop lease, validate window/safety, execute, and verify."""
        if emergency_stop_manager.is_latched():
            return {
                "ok": False,
                "emergency_stop": True,
                "error": "Emergency stop is latched. Acknowledge and reset before acting.",
            }

        req_id = f"act-{uuid.uuid4().hex[:8]}"
        with self._queue_lock:
            self._seq += 1
            req = ScheduledRequest(
                priority=priority,
                seq=self._seq,
                request_id=req_id,
                agent_id=agent_id,
                action_name=action_name,
                expected_window=expected_window,
                requires_physical_input=requires_physical_input,
            )
            heapq.heappush(self._heap, req)

        t_queued = time.perf_counter()
        async with self._lease_lock:
            with self._queue_lock:
                # Pop until we reach non-cancelled item; if ours was cancelled, abort
                while self._heap and self._heap[0].request_id in self._cancelled_ids:
                    heapq.heappop(self._heap)
                if req_id in self._cancelled_ids:
                    self._cancelled_ids.discard(req_id)
                    return {"ok": False, "cancelled": True, "action_id": req_id, "error": "Action cancelled in queue."}
                # Remove this request from heap
                self._heap = [item for item in self._heap if item.request_id != req_id]
                heapq.heapify(self._heap)

            if emergency_stop_manager.is_latched():
                return {"ok": False, "emergency_stop": True, "action_id": req_id, "error": "Emergency stop active."}

            if requires_physical_input and self.takeover.is_user_taking_control():
                return {
                    "ok": False,
                    "user_takeover": True,
                    "action_id": req_id,
                    "error": "Paused: user is actively controlling mouse/keyboard.",
                }

            before_win = get_active_window_info() if os.name == "nt" else {"title": "", "application": ""}
            if expected_window:
                def _win_matches(want_raw: str, win_info: dict[str, Any]) -> bool:
                    active_title = str(win_info.get("title") or "").lower()
                    active_app = str(win_info.get("application") or "").lower()
                    want = want_raw.lower().strip()
                    if want in active_title or want in active_app:
                        return True
                    # Match app suffix when a document title changes on edit (e.g. "Untitled - Notepad" -> "*text - Notepad")
                    if " - " in want:
                        suffix = want.rsplit(" - ", 1)[-1].strip()
                        if suffix and (suffix in active_app or active_title.endswith(suffix)):
                            return True
                    return False

                if not _win_matches(expected_window, before_win):
                    if os.name == "nt" and (
                        int(before_win.get("hwnd") or 0) == 0
                        or str(before_win.get("title") or "") in {"", "TaskbarExtendedUIFlyout"}
                    ):
                        refocus = focus_window(expected_window)
                        if refocus.get("ok"):
                            before_win = get_active_window_info()
                    if not _win_matches(expected_window, before_win):
                        return {
                            "ok": False,
                            "stale_action": True,
                            "action_id": req_id,
                            "error": f"Stale action rejected: expected '{expected_window}', active='{before_win.get('title', '')}'",
                        }

            self._active_owner = agent_id
            wait_ms = round((time.perf_counter() - t_queued) * 1000.0, 2)
            t_exec = time.perf_counter()
            try:
                if requires_physical_input:
                    self.takeover.set_executing(True)
                self.takeover.mark_agent_input()
                res = await asyncio.wait_for(coro_fn(), timeout=timeout_s)
                self.takeover.mark_agent_input()
            except asyncio.TimeoutError:
                res = {"ok": False, "error": f"Action '{action_name}' timed out after {timeout_s}s"}
            except Exception as exc:
                res = {"ok": False, "error": str(exc)}
            finally:
                if requires_physical_input:
                    self.takeover.set_executing(False)
                self._active_owner = None

            dispatch_ms = round((time.perf_counter() - t_exec) * 1000.0, 2)
            t_ver = time.perf_counter()
            after_win = get_active_window_info() if os.name == "nt" else {"title": "", "application": ""}
            if verify_fn is not None:
                verified, verify_detail = verify_fn(before_win, res)
            else:
                verified = bool(res.get("ok"))
                verify_detail = str(res.get("message") or ("ok" if verified else res.get("error") or "failed"))
            verify_ms = round((time.perf_counter() - t_ver) * 1000.0, 2)

            enriched = {
                **res,
                "action_id": req_id,
                "agent_id": agent_id,
                "action": action_name,
                "verified": verified,
                "verify_detail": verify_detail,
                "active_window": after_win.get("title", ""),
                "telemetry": {
                    "queue_wait_ms": wait_ms,
                    "dispatch_ms": dispatch_ms,
                    "verify_ms": verify_ms,
                },
            }
            self._history.append({
                "action_id": req_id,
                "ts": time.time(),
                "agent_id": agent_id,
                "action": action_name,
                "ok": bool(res.get("ok")),
                "verified": verified,
                "dispatch_ms": dispatch_ms,
            })
            return enriched


desktop_scheduler = DesktopActionScheduler()
