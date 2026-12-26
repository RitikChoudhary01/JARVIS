"""Event-Driven WinEventHook Wake Watcher & HWND UIA Control Cache.

Replaces redundant UIA tree walks on unchanged windows with a strict HWND+rect
cache and wakes `live_perception` immediately when Windows changes foreground
window, spawns a dialog, or restores a window (~1ms event reaction, 0% idle CPU).
"""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import os
import threading
import time
from typing import Any, Callable

EVENT_SYSTEM_FOREGROUND = 0x0003
EVENT_SYSTEM_DIALOGSTART = 0x0010
EVENT_SYSTEM_MINIMIZEEND = 0x0017
WINEVENT_OUTOFCONTEXT = 0x0000
WM_QUIT = 0x0012


class HwndControlCache:
    """Short-lived per-window UIA tree cache keyed by (hwnd, title, rect, frame_seq)."""

    def __init__(self, ttl_s: float = 3.0) -> None:
        self.ttl_s = ttl_s
        self._lock = threading.Lock()
        self._entries: dict[int, dict[str, Any]] = {}

    @staticmethod
    def _rect_sig(rect: dict[str, int] | None) -> tuple[int, int, int, int]:
        if not isinstance(rect, dict):
            return (0, 0, 0, 0)
        return (
            int(rect.get("x") or 0),
            int(rect.get("y") or 0),
            int(rect.get("w") or 0),
            int(rect.get("h") or 0),
        )

    def get(
        self,
        *,
        hwnd: int,
        title: str,
        rect: dict[str, int] | None,
        frame_seq: int,
    ) -> dict[str, Any] | None:
        if not hwnd or int(frame_seq) <= 0:
            return None
        now = time.monotonic()
        rsig = self._rect_sig(rect)
        with self._lock:
            item = self._entries.get(hwnd)
            if not item:
                return None
            if (now - float(item["ts"])) > self.ttl_s:
                self._entries.pop(hwnd, None)
                return None
            if item["title"] != title or item["rect"] != rsig:
                self._entries.pop(hwnd, None)
                return None
            # Only reuse if screen pixels have not shifted significantly since cache fill
            if int(item["frame_seq"]) != int(frame_seq):
                return None
            return dict(item["uia_res"])

    def put(
        self,
        *,
        hwnd: int,
        title: str,
        rect: dict[str, int] | None,
        frame_seq: int,
        uia_res: dict[str, Any],
    ) -> None:
        if not hwnd or int(frame_seq) <= 0 or not uia_res.get("elements"):
            return
        with self._lock:
            if len(self._entries) > 24:
                oldest = sorted(self._entries.items(), key=lambda kv: kv[1]["ts"])[:8]
                for k, _ in oldest:
                    self._entries.pop(k, None)
            self._entries[hwnd] = {
                "title": title,
                "rect": self._rect_sig(rect),
                "frame_seq": int(frame_seq),
                "uia_res": dict(uia_res),
                "ts": time.monotonic(),
            }

    def invalidate(self, hwnd: int | None = None) -> None:
        with self._lock:
            if hwnd is None:
                self._entries.clear()
            else:
                self._entries.pop(hwnd, None)


class WinEventWatcher:
    """Ref-counted Win32 SetWinEventHook waking observers immediately on UI events."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._refs = 0
        self._thread: threading.Thread | None = None
        self._thread_id: int = 0
        self._ready = threading.Event()
        self._event_seq = 0
        self._last_event_ts = 0.0
        self._callbacks: list[Callable[[], None]] = []

    @property
    def event_seq(self) -> int:
        with self._lock:
            return self._event_seq

    def register_wake_callback(self, fn: Callable[[], None]) -> None:
        with self._lock:
            if fn not in self._callbacks:
                self._callbacks.append(fn)

    def _on_win_event(self) -> None:
        with self._lock:
            self._event_seq += 1
            self._last_event_ts = time.time()
            cbs = list(self._callbacks)
        for cb in cbs:
            try:
                cb()
            except Exception:
                pass

    def start(self) -> None:
        if os.name != "nt":
            return
        with self._lock:
            self._refs += 1
            if self._thread is not None and self._thread.is_alive():
                return
            self._ready.clear()
            self._thread = threading.Thread(target=self._run_pump, name="jarvis-winevent", daemon=True)
            self._thread.start()
        self._ready.wait(timeout=0.4)

    def stop(self) -> None:
        if os.name != "nt":
            return
        with self._lock:
            self._refs = max(0, self._refs - 1)
            if self._refs > 0 or self._thread is None:
                return
            tid = self._thread_id
            t = self._thread
            self._thread = None
            self._thread_id = 0
        if tid:
            try:
                ctypes.windll.user32.PostThreadMessageW(tid, WM_QUIT, 0, 0)
            except Exception:
                pass
        if t and t.is_alive():
            t.join(timeout=0.5)

    def _run_pump(self) -> None:
        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        self._thread_id = int(kernel32.GetCurrentThreadId())

        WinEventProc = ctypes.WINFUNCTYPE(
            None,
            wintypes.HANDLE,
            wintypes.DWORD,
            wintypes.HWND,
            wintypes.LONG,
            wintypes.LONG,
            wintypes.DWORD,
            wintypes.DWORD,
        )

        def _proc(_hook: int, _ev: int, _hwnd: int, _obj: int, _child: int, _tid: int, _ms: int) -> None:
            self._on_win_event()

        cb_ref = WinEventProc(_proc)
        hooks: list[int] = []
        for ev_id in (EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_DIALOGSTART, EVENT_SYSTEM_MINIMIZEEND):
            h = user32.SetWinEventHook(ev_id, ev_id, 0, cb_ref, 0, 0, WINEVENT_OUTOFCONTEXT)
            if h:
                hooks.append(int(h))

        msg = wintypes.MSG()
        # Ensure message queue exists before signalling ready
        user32.PeekMessageW(ctypes.byref(msg), 0, 0, 0, 0)
        self._ready.set()

        try:
            while user32.GetMessageW(ctypes.byref(msg), 0, 0, 0) > 0:
                user32.TranslateMessage(ctypes.byref(msg))
                user32.DispatchMessageW(ctypes.byref(msg))
        finally:
            for h in hooks:
                try:
                    user32.UnhookWinEvent(h)
                except Exception:
                    pass


hwnd_control_cache = HwndControlCache()
win_event_watcher = WinEventWatcher()
