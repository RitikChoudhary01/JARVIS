"""Continuous task-scoped Windows screen capture (WGC primary + mss fallback).

Idle CPU < 5%: Capture sleeps when no automation task or live viewer is active,
and wakes WGC instantaneously when a task starts, a live vision stream connects,
or an on-demand frame is requested.
"""

from __future__ import annotations

import asyncio
import base64
from collections import deque
import ctypes
from dataclasses import dataclass
import os
import threading
import time
from typing import Any

import cv2
import mss
import numpy as np

from jarvis_core.control.win32_input import ensure_dpi_awareness, get_active_window_info


def compute_dhash(gray_or_bgr: np.ndarray) -> int:
    """Compute 64-bit perceptual difference hash via vectorized NumPy ops."""
    gray = cv2.cvtColor(gray_or_bgr, cv2.COLOR_BGR2GRAY) if gray_or_bgr.ndim == 3 else gray_or_bgr
    resized = cv2.resize(gray, (9, 8), interpolation=cv2.INTER_AREA)
    diff = resized[:, 1:] > resized[:, :-1]
    packed = np.packbits(diff.astype(np.uint8))
    return int.from_bytes(packed.tobytes(), "big")


def hamming_distance(h1: int, h2: int) -> int:
    return (h1 ^ h2).bit_count()


@dataclass
class FrameRecord:
    seq: int
    ts: float
    dhash: int
    monitor_index: int
    width: int
    height: int
    bgr: np.ndarray


class ScreenCaptureManager:
    """Task-scoped WGC event-driven capture (mss fallback) with bounded 5-frame buffer."""

    def __init__(self, target_fps: float = 18.0, change_threshold: int = 4) -> None:
        ensure_dpi_awareness()
        self.target_fps = max(1.0, min(30.0, float(target_fps)))
        self.change_threshold = change_threshold
        # Keep only last 5 full-res frames in RAM (~30 MB max) to stay lightweight
        self.frames: deque[FrameRecord] = deque(maxlen=5)
        self._lock = threading.Lock()
        self._change_cond = threading.Condition(self._lock)
        self._seq = 0
        self._last_hash = 0
        self._last_change_ts = 0.0
        self._last_capture_ms = 0.0
        self._active_monitor = 1
        self._backend = "idle"
        self._running = False
        self._watch_count = 0
        self._stop_event = threading.Event()
        self._wgc_control: Any = None
        self._fallback_thread: threading.Thread | None = None

    def get_monitors(self) -> list[dict[str, Any]]:
        ensure_dpi_awareness()
        with mss.MSS() as sct:
            return [
                {
                    "index": idx,
                    "left": int(m["left"]),
                    "top": int(m["top"]),
                    "width": int(m["width"]),
                    "height": int(m["height"]),
                }
                for idx, m in enumerate(sct.monitors[1:], start=1)
            ]

    def get_dpi_scale(self, hwnd: int = 0) -> float:
        if os.name != "nt":
            return 1.0
        try:
            user32 = ctypes.windll.user32
            if hwnd:
                dpi = user32.GetDpiForWindow(hwnd)
                if dpi:
                    return round(float(dpi) / 96.0, 2)
            dpi = user32.GetDpiForSystem()
            return round(float(dpi) / 96.0, 2) if dpi else 1.0
        except Exception:
            return 1.0

    def map_image_to_desktop(
        self,
        img_x: float,
        img_y: float,
        monitor_index: int,
        img_width: int,
        img_height: int,
    ) -> tuple[int, int]:
        mons = self.get_monitors()
        mon = next((m for m in mons if m["index"] == monitor_index), None) or (
            mons[0] if mons else {"left": 0, "top": 0, "width": 1920, "height": 1080}
        )
        sx = mon["width"] / max(1, img_width)
        sy = mon["height"] / max(1, img_height)
        return int(round(mon["left"] + img_x * sx)), int(round(mon["top"] + img_y * sy))

    def _ingest_bgr(self, bgr: np.ndarray, monitor_index: int, capture_ms: float) -> FrameRecord:
        h = compute_dhash(bgr)
        now = time.time()
        with self._change_cond:
            changed = (self._seq == 0) or (hamming_distance(self._last_hash, h) >= self.change_threshold)
            self._seq += 1
            if changed:
                self._last_hash = h
                self._last_change_ts = now
            rec = FrameRecord(
                seq=self._seq,
                ts=now,
                dhash=h,
                monitor_index=monitor_index,
                width=int(bgr.shape[1]),
                height=int(bgr.shape[0]),
                bgr=bgr,
            )
            self.frames.append(rec)
            self._last_capture_ms = round(capture_ms, 2)
            if changed:
                self._change_cond.notify_all()
            return rec

    def grab_once(self, monitor_index: int | None = None) -> FrameRecord:
        ensure_dpi_awareness()
        t0 = time.perf_counter()
        idx = monitor_index or self._active_monitor
        with mss.MSS() as sct:
            mons = sct.monitors
            mon = mons[idx] if 1 <= idx < len(mons) else mons[0]
            raw = sct.grab(mon)
            bgr = np.asarray(raw)[:, :, :3].copy()
        ms = (time.perf_counter() - t0) * 1000.0
        if self._backend == "idle":
            self._backend = "mss"
        return self._ingest_bgr(bgr, idx, ms)

    def begin_watch(self, monitor_index: int = 1) -> str:
        """Reference-counted activation of live screen capture for active tasks/streams."""
        with self._lock:
            self._watch_count += 1
            need_start = not self._running
        if need_start:
            return self.start(monitor_index=monitor_index, prefer_wgc=True)
        return self._backend

    def end_watch(self) -> None:
        """Release one watcher; automatically sleeps capture when count hits zero."""
        with self._lock:
            self._watch_count = max(0, self._watch_count - 1)
            should_stop = self._watch_count == 0 and self._running
        if should_stop:
            self.stop()

    def start(self, monitor_index: int = 1, prefer_wgc: bool = True) -> str:
        if self._running:
            return self._backend
        self._active_monitor = max(1, int(monitor_index))
        self._stop_event.clear()
        self._running = True

        if prefer_wgc and os.name == "nt":
            try:
                from windows_capture import WindowsCapture  # type: ignore

                interval_ms = max(50, int(round(1000.0 / self.target_fps)))
                cap = WindowsCapture(
                    cursor_capture=False,
                    draw_border=False,
                    minimum_update_interval=interval_ms,
                    monitor_index=self._active_monitor,
                )
                last_ingest = [0.0]

                @cap.event
                def on_frame_arrived(frame: Any, capture_control: Any) -> None:
                    if self._stop_event.is_set():
                        capture_control.stop()
                        return
                    now_m = time.monotonic()
                    if now_m - last_ingest[0] < (1.0 / self.target_fps) * 0.85:
                        return
                    last_ingest[0] = now_m
                    t0 = time.perf_counter()
                    bgr = frame.convert_to_bgr().frame_buffer.copy()
                    self._ingest_bgr(bgr, self._active_monitor, (time.perf_counter() - t0) * 1000.0)

                @cap.event
                def on_closed() -> None:
                    self._running = False

                self._wgc_control = cap.start_free_threaded()
                self._backend = "wgc"
                return self._backend
            except Exception:
                self._wgc_control = None

        self._backend = "mss"

        def _mss_loop() -> None:
            interval = 1.0 / self.target_fps
            while not self._stop_event.is_set():
                try:
                    self.grab_once(self._active_monitor)
                except Exception:
                    pass
                self._stop_event.wait(interval)

        self._fallback_thread = threading.Thread(target=_mss_loop, name="jarvis-mss-capture", daemon=True)
        self._fallback_thread.start()
        return self._backend

    def stop(self) -> None:
        self._stop_event.set()
        self._running = False
        if self._wgc_control is not None:
            try:
                if not self._wgc_control.is_finished():
                    self._wgc_control.stop()
            except Exception:
                pass
            self._wgc_control = None
        if self._fallback_thread is not None:
            self._fallback_thread.join(timeout=1.0)
            self._fallback_thread = None
        self._backend = "idle"

    def latest_frame(self, refresh_if_empty: bool = True) -> FrameRecord | None:
        with self._lock:
            if self.frames:
                rec = self.frames[-1]
                if not refresh_if_empty or (time.time() - rec.ts) < 0.8 or self._running:
                    return rec
        if refresh_if_empty:
            return self.grab_once(self._active_monitor)
        return None

    def get_jpeg_bytes(self, *, max_dim: int = 1280, quality: int = 72, refresh: bool = True) -> tuple[bytes, int, int, int]:
        """Encode current live frame (or fresh grab) to JPEG bytes + dimensions."""
        rec = self.latest_frame(refresh_if_empty=refresh)
        if rec is None:
            rec = self.grab_once(self._active_monitor)
        img = rec.bgr
        h, w = img.shape[:2]
        scale = min(1.0, float(max_dim) / float(max(h, w)))
        if scale < 1.0:
            img = cv2.resize(img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
        ih, iw = img.shape[:2]
        ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), int(quality)])
        return (buf.tobytes() if ok else b""), iw, ih, rec.monitor_index

    def get_jpeg_b64(self, *, max_dim: int = 1280, quality: int = 72, refresh: bool = True) -> dict[str, Any]:
        raw, iw, ih, mon_idx = self.get_jpeg_bytes(max_dim=max_dim, quality=quality, refresh=refresh)
        return {
            "image_b64": base64.b64encode(raw).decode("ascii") if raw else "",
            "img_width": iw,
            "img_height": ih,
            "monitor_index": mon_idx,
        }

    def get_som_jpeg_b64(
        self,
        elements: list[dict[str, Any]] | None = None,
        *,
        max_dim: int = 1280,
        quality: int = 76,
        refresh: bool = True,
        crop_rect: dict[str, int] | None = None,
    ) -> dict[str, Any]:
        """Encode live frame annotated with Set-of-Mark element boxes & optional window crop."""
        rec = self.latest_frame(refresh_if_empty=refresh)
        if rec is None:
            rec = self.grab_once(self._active_monitor)
        img = rec.bgr.copy()
        h, w = img.shape[:2]

        mons = self.get_monitors()
        mon = next((m for m in mons if m["index"] == rec.monitor_index), None) or (mons[0] if mons else {"left": 0, "top": 0, "width": w, "height": h})

        origin_x = int(mon["left"])
        origin_y = int(mon["top"])
        span_w = int(mon["width"])
        span_h = int(mon["height"])

        if isinstance(crop_rect, dict) and int(crop_rect.get("w") or 0) >= 240 and int(crop_rect.get("h") or 0) >= 180:
            cx1 = max(0, int(crop_rect["x"]) - origin_x)
            cy1 = max(0, int(crop_rect["y"]) - origin_y)
            cx2 = min(w, cx1 + int(crop_rect["w"]))
            cy2 = min(h, cy1 + int(crop_rect["h"]))
            if (cx2 - cx1) >= 240 and (cy2 - cy1) >= 180 and ((cx2 - cx1) < w or (cy2 - cy1) < h):
                img = img[cy1:cy2, cx1:cx2]
                origin_x += cx1
                origin_y += cy1
                span_w = cx2 - cx1
                span_h = cy2 - cy1

        ch, cw = img.shape[:2]
        scale = min(1.0, float(max_dim) / float(max(ch, cw)))
        if scale < 1.0:
            img = cv2.resize(img, (int(cw * scale), int(ch * scale)), interpolation=cv2.INTER_AREA)
        ih, iw = img.shape[:2]
        sx = iw / max(1, span_w)
        sy = ih / max(1, span_h)

        # Draw numbered Set-of-Mark boxes from UIA + WinRT OCR elements
        for el in (elements or [])[:35]:
            r = el.get("rect")
            eid = str(el.get("element_id") or "")
            if not r or not eid:
                continue
            x1 = int(round((r["x"] - origin_x) * sx))
            y1 = int(round((r["y"] - origin_y) * sy))
            x2 = int(round((r["x"] + r["w"] - origin_x) * sx))
            y2 = int(round((r["y"] + r["h"] - origin_y) * sy))
            if x2 <= 0 or y2 <= 0 or x1 >= iw or y1 >= ih or x2 <= x1 or y2 <= y1:
                continue
            color = (0, 200, 255) if eid.startswith("u") else (80, 220, 120)
            cv2.rectangle(img, (x1, y1), (x2, y2), color, 1)
            cv2.putText(img, eid, (max(2, x1), max(12, y1 - 2)), cv2.FONT_HERSHEY_SIMPLEX, 0.38, color, 1, cv2.LINE_AA)

        ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), int(quality)])
        return {
            "image_b64": base64.b64encode(buf.tobytes()).decode("ascii") if ok else "",
            "img_width": iw,
            "img_height": ih,
            "monitor_index": rec.monitor_index,
            "crop_origin_x": origin_x,
            "crop_origin_y": origin_y,
            "crop_width": span_w,
            "crop_height": span_h,
        }

    def snapshot_metadata(self, refresh_if_empty: bool = True) -> dict[str, Any]:
        rec = self.latest_frame(refresh_if_empty=refresh_if_empty)
        win = get_active_window_info() if os.name == "nt" else {"hwnd": 0, "title": "", "pid": 0, "application": "", "rect": None}
        mons = self.get_monitors()
        active_mon = next((m for m in mons if m["index"] == self._active_monitor), None) or (
            mons[0] if mons else {"index": 1, "width": 1920, "height": 1080}
        )
        return {
            "backend": self._backend,
            "running": self._running,
            "watch_count": self._watch_count,
            "latest_seq": rec.seq if rec else 0,
            "last_change_ts": self._last_change_ts,
            "capture_latency_ms": self._last_capture_ms,
            "buffer_len": len(self.frames),
            "buffer_capacity": self.frames.maxlen,
            "active_monitor": active_mon["index"],
            "monitors": mons,
            "dpi_scale": self.get_dpi_scale(int(win.get("hwnd") or 0)),
            "active_window": win.get("title", ""),
            "active_application": win.get("application", ""),
            "process_id": win.get("pid", 0),
            "window_handle": win.get("hwnd", 0),
            "window_rect": win.get("rect"),
        }

    def has_changed_since(self, seq: int) -> bool:
        with self._lock:
            if not self.frames:
                return False
            baseline = next((f for f in self.frames if f.seq <= seq), self.frames[0])
            latest = self.frames[-1]
            if latest.seq <= seq:
                return False
            return hamming_distance(baseline.dhash, latest.dhash) >= self.change_threshold

    @property
    def latest_seq(self) -> int:
        with self._lock:
            return self._seq

    @property
    def last_change_ts(self) -> float:
        with self._lock:
            return self._last_change_ts

    def is_running(self) -> bool:
        return bool(self._running)

    async def wait_for_screen_change(self, after_ts: float, timeout_s: float = 0.4) -> bool:
        """Wait until the captured screen meaningfully changes (no grabbing, no CPU spin)."""
        deadline = time.monotonic() + max(0.02, timeout_s)
        while time.monotonic() < deadline:
            with self._lock:
                if self._last_change_ts > after_ts:
                    return True
            await asyncio.sleep(0.03)
        return False

    async def wait_for_change(self, since_seq: int, timeout_s: float = 3.0) -> bool:
        deadline = time.monotonic() + max(0.05, timeout_s)
        while time.monotonic() < deadline:
            if self.has_changed_since(since_seq):
                return True
            if not self._running:
                self.grab_once(self._active_monitor)
                if self.has_changed_since(since_seq):
                    return True
            await asyncio.sleep(0.04)
        return False


capture_manager = ScreenCaptureManager()
