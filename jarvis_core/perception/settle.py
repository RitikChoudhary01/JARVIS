"""Freefall-inspired smart act-or-wait screen settle engine.

Instead of fixed `sleep(1.0)` calls, waits only until the screen finishes
changing meaningfully, ignoring tiny cursor/caret blinks (<= 4px) and
capping wait time cleanly.
"""

from __future__ import annotations

import asyncio
import os
import time

import cv2
import numpy as np

from jarvis_core.control.scheduler import CancelToken, emergency_stop_manager
from .capture import capture_manager

# Tunable so the act->observe handoff waits only as long as the screen is actually moving.
QUIET_S = max(0.08, float(os.environ.get("JARVIS_SETTLE_QUIET_S", "0.14") or 0.14))
CARET_PX = 6
MAX_SETTLE_S = max(0.25, float(os.environ.get("JARVIS_SETTLE_MAX_S", "0.65") or 0.65))
MIN_CHANGED_RATIO = 0.0055  # Ignore <0.55% area micro-flicker (cursor blink, favicon spinner, clock)


def meaningful_diff_area(bgr_a: np.ndarray, bgr_b: np.ndarray) -> tuple[int, int]:
    """Return (changed_width, changed_height) of bounding box exceeding caret/spinner noise."""
    if bgr_a.shape != bgr_b.shape:
        return bgr_b.shape[1], bgr_b.shape[0]
    small_a = cv2.resize(bgr_a, (320, 180), interpolation=cv2.INTER_AREA)
    small_b = cv2.resize(bgr_b, (320, 180), interpolation=cv2.INTER_AREA)
    diff = cv2.absdiff(small_a, small_b)
    gray = cv2.cvtColor(diff, cv2.COLOR_BGR2GRAY)
    _, thresh = cv2.threshold(gray, 20, 255, cv2.THRESH_BINARY)
    changed_pixels = int(cv2.countNonZero(thresh))
    if changed_pixels < 14:
        return 0, 0
    pts = cv2.findNonZero(thresh)
    if pts is None:
        return 0, 0
    _, _, w, h = cv2.boundingRect(pts)
    sx = bgr_b.shape[1] / 320.0
    sy = bgr_b.shape[0] / 180.0
    bw, bh = int(round(w * sx)), int(round(h * sy))
    if bw <= CARET_PX and bh <= CARET_PX:
        return 0, 0
    if (changed_pixels / (320.0 * 180.0)) < MIN_CHANGED_RATIO:
        # Ignore sparse simultaneous micro-blinks across corners (cursor + clock + favicon spinner)
        if (changed_pixels / max(1.0, w * h)) < 0.14 and max(w, h) > 20:
            return 0, 0
    return bw, bh


async def wait_until_settled(
    *,
    baseline_seq: int,
    token: CancelToken | None = None,
    max_wait_s: float = MAX_SETTLE_S,
    quiet_s: float = QUIET_S,
) -> dict[str, float | bool]:
    """Wait until screen stops moving meaningfully (or max_wait_s elapses)."""
    t0 = time.monotonic()
    deadline = t0 + max_wait_s
    last_big_change = t0
    saw_change = False
    prev_rec = capture_manager.latest_frame(refresh_if_empty=True)

    while time.monotonic() < deadline:
        if emergency_stop_manager.is_latched() or (token and token.is_cancelled):
            return {"settled": False, "cancelled": True, "elapsed_ms": round((time.monotonic() - t0) * 1000.0, 2)}

        await asyncio.sleep(0.035)
        cur_rec = capture_manager.latest_frame(refresh_if_empty=True)
        if cur_rec is not None and prev_rec is not None and cur_rec.seq != prev_rec.seq:
            dw, dh = meaningful_diff_area(prev_rec.bgr, cur_rec.bgr)
            if dw > CARET_PX or dh > CARET_PX:
                last_big_change = time.monotonic()
                saw_change = True
            prev_rec = cur_rec

        if (time.monotonic() - last_big_change) >= quiet_s and (saw_change or (time.monotonic() - t0) >= quiet_s):
            return {"settled": True, "saw_change": saw_change, "elapsed_ms": round((time.monotonic() - t0) * 1000.0, 2)}

    return {"settled": True, "saw_change": saw_change, "timed_out": True, "elapsed_ms": round((time.monotonic() - t0) * 1000.0, 2)}
