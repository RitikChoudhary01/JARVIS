"""Continuous live screen perception for Skydive.

While a task or the live screen viewer is active, this watches the already-running
task-scoped capture (WGC/mss) for meaningful screen changes and keeps a fresh
semantic ScreenState (browser DOM / Windows UIA / WinRT OCR) ready.

Benefits:
- `node_observe` reuses the freshest semantic state instead of blocking on UIA+OCR
  every cycle -> faster, smoother observe->decide->act loop.
- Between actions Jarvis keeps "watching" the screen, so the next observation after
  an action is near-instant and reflects what actually changed.
- Idle when no watcher is active (no capture, no OCR, 0% background cost).
"""

from __future__ import annotations

import asyncio
import time
from typing import Any, Awaitable, Callable

from .capture import capture_manager
from .event_cache import hwnd_control_cache, win_event_watcher
from .screen_state import ScreenState

StateBuilder = Callable[..., Awaitable[ScreenState]]


class LivePerception:
    def __init__(self) -> None:
        self._refs = 0
        self._task: asyncio.Task[Any] | None = None
        self._builder: StateBuilder | None = None
        self._snapshot: dict[str, Any] | None = None
        self._refreshing = False
        self._min_interval_s = 0.12
        self._max_idle_refresh_s = 2.5
        self._cycles = 0
        self._errors = 0
        self._last_refresh_ms = 0.0
        self._wake_event: asyncio.Event | None = None
        self._loop_ref: asyncio.AbstractEventLoop | None = None

    # ---------------- lifecycle ----------------

    def _on_win_event_threadsafe(self) -> None:
        hwnd_control_cache.invalidate()
        loop = self._loop_ref
        ev = self._wake_event
        if loop is not None and ev is not None and not loop.is_closed():
            try:
                loop.call_soon_threadsafe(ev.set)
            except Exception:
                pass

    def start(self, builder: StateBuilder, *, min_interval_s: float | None = None) -> None:
        """Ref-counted activation. `builder` is called as builder(allow_ocr_fallback=True, refresh_capture=False)."""
        self._builder = builder
        if min_interval_s is not None:
            self._min_interval_s = max(0.05, float(min_interval_s))
        self._refs += 1
        win_event_watcher.register_wake_callback(self._on_win_event_threadsafe)
        win_event_watcher.start()
        if self._task is not None and not self._task.done():
            return
        try:
            loop = asyncio.get_running_loop()
            self._loop_ref = loop
            self._wake_event = asyncio.Event()
        except RuntimeError:
            self._task = None
            return
        self._task = loop.create_task(self._loop(), name="jarvis-live-perception")

    def stop(self) -> None:
        self._refs = max(0, self._refs - 1)
        if self._refs == 0:
            win_event_watcher.stop()
            task = self._task
            self._task = None
            if task is not None and not task.done():
                task.cancel()

    async def aclose(self) -> None:
        if self._refs > 0:
            self._refs = 1
            win_event_watcher.stop()
        self._refs = 0
        task = self._task
        self._task = None
        if task is not None and not task.done():
            task.cancel()
            try:
                await task
            except (asyncio.CancelledError, Exception):
                pass

    # ---------------- snapshot access ----------------

    def publish(self, state: ScreenState, *, seq: int | None = None) -> dict[str, Any]:
        snap = {
            "state": state,
            "dict": state.model_dump(),
            "seq": int(capture_manager.latest_seq if seq is None else seq),
            "ts": time.time(),
        }
        self._snapshot = snap
        self._cycles += 1
        return snap

    def invalidate(self) -> None:
        """Mark cached snapshot & HWND UIA cache stale so next observation refreshes cleanly."""
        self._snapshot = None
        hwnd_control_cache.invalidate()

    def get_fresh_or_unchanged(
        self,
        *,
        max_age_s: float = 12.0,
        last_observed_seq: int = 0,
        active_window: str = "",
    ) -> dict[str, Any] | None:
        """Reuse snapshot in <1ms if screen hasn't meaningfully changed since last observation."""
        snap = self._snapshot
        if snap is None:
            return None
        if (time.time() - snap["ts"]) > max_age_s:
            return None
        st = snap.get("state")
        if active_window and st is not None and str(getattr(st, "active_window", "")) != active_window:
            return None
        ref_seq = max(int(last_observed_seq or 0), int(snap.get("seq") or 0))
        if ref_seq and capture_manager.has_changed_since(ref_seq):
            return None
        return snap

    def get_fresh(
        self,
        *,
        max_age_s: float = 2.5,
        min_seq: int = 0,
    ) -> dict[str, Any] | None:
        snap = self._snapshot
        if snap is None:
            return None
        if (time.time() - snap["ts"]) > max_age_s:
            return None
        if min_seq and snap["seq"] < min_seq:
            return None
        return snap

    def latest(self) -> dict[str, Any] | None:
        return self._snapshot

    async def wait_fresh(
        self,
        *,
        max_age_s: float = 2.5,
        min_seq: int = 0,
        timeout_s: float = 0.3,
    ) -> dict[str, Any] | None:
        """Wait briefly for the watcher to publish a fresh enough snapshot (avoids duplicate builds)."""
        deadline = time.monotonic() + max(0.0, timeout_s)
        while True:
            snap = self.get_fresh(max_age_s=max_age_s, min_seq=min_seq)
            if snap is not None or time.monotonic() >= deadline:
                return snap
            await asyncio.sleep(0.025)

    def status(self) -> dict[str, Any]:
        snap = self._snapshot
        return {
            "active": self._refs > 0,
            "watchers": self._refs,
            "snapshot_age_ms": round((time.time() - snap["ts"]) * 1000.0, 1) if snap else None,
            "snapshot_seq": snap["seq"] if snap else None,
            "refreshes": self._cycles,
            "errors": self._errors,
            "last_refresh_ms": self._last_refresh_ms,
        }

    # ---------------- background loop ----------------

    async def _refresh(self) -> None:
        if self._builder is None or self._refreshing:
            return
        self._refreshing = True
        try:
            seq_start = capture_manager.latest_seq
            t0 = time.perf_counter()
            state = await self._builder(allow_ocr_fallback=True, refresh_capture=False)
            self._last_refresh_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            # If the screen stayed settled while we built the state, this snapshot also
            # describes the newest captured frame, so it can satisfy post-action freshness.
            seq_end = capture_manager.latest_seq
            changed_during_build = seq_end > seq_start and capture_manager.has_changed_since(seq_start)
            self.publish(state, seq=seq_start if changed_during_build else seq_end)
        except asyncio.CancelledError:
            raise
        except Exception:
            self._errors += 1
        finally:
            self._refreshing = False

    async def _loop(self) -> None:
        first = True
        while True:
            try:
                if self._builder is None:
                    await asyncio.sleep(0.2)
                    continue

                # Capture sleeps when nothing is watching: keep one initial snapshot,
                # then stay quiet until capture actually runs (task / live viewer).
                if not capture_manager.is_running():
                    if self._snapshot is None:
                        await self._refresh()
                    first = False
                    await asyncio.sleep(0.25)
                    continue

                # Wake with a fresh snapshot right away when the watcher (re)starts or
                # the cached snapshot has aged out, instead of waiting for a screen diff.
                snap = self._snapshot
                if first or snap is None or (time.time() - snap["ts"]) > self._max_idle_refresh_s:
                    first = False
                    await self._refresh()
                    await asyncio.sleep(self._min_interval_s)
                    continue

                first = False
                after_ts = capture_manager.last_change_ts
                changed = False
                if self._wake_event is not None:
                    self._wake_event.clear()
                    wake_task = asyncio.create_task(self._wake_event.wait())
                    cap_task = asyncio.create_task(capture_manager.wait_for_screen_change(after_ts, timeout_s=0.45))
                    done, pending = await asyncio.wait({wake_task, cap_task}, return_when=asyncio.FIRST_COMPLETED)
                    for pt in pending:
                        pt.cancel()
                    changed = any(
                        (t is wake_task and not t.cancelled()) or (t is cap_task and not t.cancelled() and t.result())
                        for t in done
                    )
                else:
                    changed = await capture_manager.wait_for_screen_change(after_ts, timeout_s=0.45)
                snap = self._snapshot
                stale = snap is None or (time.time() - snap["ts"]) > self._max_idle_refresh_s
                if changed or stale:
                    await self._refresh()
                    await asyncio.sleep(self._min_interval_s)
            except asyncio.CancelledError:
                raise
            except Exception:
                self._errors += 1
                await asyncio.sleep(0.25)


live_perception = LivePerception()
