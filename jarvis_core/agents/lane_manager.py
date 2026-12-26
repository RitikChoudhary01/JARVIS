"""4-Lane Concurrent Execution Manager for Non-Blocking Multi-Tasking.

Splits JARVIS work cleanly across four independent execution lanes so background
operations never stall physical desktop automation and parallel missions never fight:
  1. foreground_desktop (concurrency=1): Physical Win32 mouse/keyboard/GUI windows
  2. background_browser (concurrency=4): Tab-scoped Chrome DOM / YouTube control
  3. os_headless       (concurrency=6): Volume, brightness, media, files, status
  4. research_pool     (concurrency=4): Web search, GitHub/arXiv, coordinator synthesis
"""

from __future__ import annotations

import asyncio
from collections import deque
import re
import time
from typing import Any, Awaitable, Callable
import uuid

from jarvis_core.control.browser import main_chrome_bridge

LANE_LIMITS: dict[str, int] = {
    "foreground_desktop": 1,
    "background_browser": 4,
    "os_headless": 6,
    "research_pool": 4,
}

_HEADLESS_RE = re.compile(
    r"\b(volume|awaaz|sound|audio|mute|unmute|brightness|dim|battery|cpu|ram|"
    r"system\s+status|health|media|pause\s+music|next\s+track|previous\s+track|"
    r"read_file|write_file|list_files|search_files|create_folder|clipboard)\b",
    re.I,
)
_RESEARCH_RE = re.compile(
    r"\b(research|investigate|compare|comparison|pros?\s+and\s+cons?|report|"
    r"summar(?:y|ize|ise)|sources?|citations?|benchmark|survey|study)\b",
    re.I,
)
_GUI_ACTION_RE = re.compile(
    r"\b(open|launch|start|click|type|write\s+in|notepad|calculator|paint|vscode|"
    r"antigravity|settings|explorer|terminal|window|scroll|drag|kholo|likho|close)\b",
    re.I,
)
_CHROME_BG_RE = re.compile(
    r"\b(tab|tabs|youtube|yt|extract\s+page|read\s+page|chrome\s+tab|background\s+tab)\b",
    re.I,
)


def classify_goal_lane(goal: str, *, mode: str = "auto") -> str:
    """Route a goal into the lightest conflict-free execution lane."""
    g = (goal or "").strip()
    if mode == "coordinator":
        return "research_pool"
    if _RESEARCH_RE.search(g) and not _GUI_ACTION_RE.search(g):
        return "research_pool"
    if _HEADLESS_RE.search(g) and not re.search(r"\b(open|launch|click|notepad|calculator|chrome|settings)\b", g, re.I):
        return "os_headless"
    if main_chrome_bridge.is_connected and _CHROME_BG_RE.search(g) and not re.search(r"\b(notepad|calculator|paint|explorer)\b", g, re.I):
        return "background_browser"
    if re.search(r"^(?:play\s+.+\s+on\s+youtube|youtube\s+(?:pe|par)\s+.+\s+(?:play|bajao|chalao))", g, re.I) and main_chrome_bridge.is_connected:
        return "background_browser"
    return "foreground_desktop"


class MultiExecutionManager:
    """Tracks and runs concurrent missions across isolated execution lanes."""

    def __init__(self) -> None:
        self._sems: dict[str, asyncio.Semaphore] | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._active: dict[str, dict[str, Any]] = {}
        self._recent: deque[dict[str, Any]] = deque(maxlen=60)
        self._lane_counts: dict[str, int] = {k: 0 for k in LANE_LIMITS}

    def _get_sems(self) -> dict[str, asyncio.Semaphore]:
        loop = asyncio.get_running_loop()
        if self._sems is None or self._loop is not loop:
            self._loop = loop
            self._sems = {k: asyncio.Semaphore(lim) for k, lim in LANE_LIMITS.items()}
        return self._sems

    async def run_in_lane(
        self,
        *,
        task_id: str,
        goal: str,
        lane: str,
        coro_fn: Callable[[], Awaitable[dict[str, Any]]],
    ) -> dict[str, Any]:
        target_lane = lane if lane in LANE_LIMITS else "foreground_desktop"
        sem = self._get_sems()[target_lane]
        t_queued = time.perf_counter()
        entry: dict[str, Any] = {
            "task_id": task_id,
            "taskId": task_id,
            "goal": goal[:140],
            "lane": target_lane,
            "status": "queued",
            "queued_at": time.time(),
            "started_at": None,
        }
        self._active[task_id] = entry

        async with sem:
            self._lane_counts[target_lane] = self._lane_counts.get(target_lane, 0) + 1
            wait_ms = round((time.perf_counter() - t_queued) * 1000.0, 2)
            entry["status"] = "running"
            entry["started_at"] = time.time()
            entry["queue_wait_ms"] = wait_ms
            t0 = time.perf_counter()
            try:
                res = await coro_fn()
                elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
                done_rec = {
                    **entry,
                    "status": str(res.get("status") or ("completed" if res.get("ok", True) else "failed")),
                    "ended_at": time.time(),
                    "elapsed_ms": elapsed_ms,
                    "summary": str(res.get("summary") or res.get("final_summary") or "")[:200],
                }
                self._recent.appendleft(done_rec)
                if isinstance(res, dict):
                    res.setdefault("lane", target_lane)
                    res.setdefault("queue_wait_ms", wait_ms)
                return res
            except Exception as exc:
                self._recent.appendleft({
                    **entry,
                    "status": "failed",
                    "ended_at": time.time(),
                    "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
                    "error": str(exc)[:180],
                })
                raise
            finally:
                self._lane_counts[target_lane] = max(0, self._lane_counts.get(target_lane, 1) - 1)
                self._active.pop(task_id, None)

    def snapshot(self) -> dict[str, Any]:
        return {
            "active": list(self._active.values()),
            "recent": list(self._recent)[:20],
            "lanes": {
                name: {
                    "limit": lim,
                    "running": self._lane_counts.get(name, 0),
                }
                for name, lim in LANE_LIMITS.items()
            },
        }


multi_exec_manager = MultiExecutionManager()
