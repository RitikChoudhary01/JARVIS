"""Sub-150ms barge-in interruption and generation-epoch manager."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import logging
import time
from typing import Callable

from jarvis_voice.audio.playback import AudioPlaybackEngine
from jarvis_voice.tts.azure_tts import AzureStreamingTTS

logger = logging.getLogger("jarvis_voice.pipeline.interruption")


@dataclass
class InterruptionResult:
    old_generation_id: int
    new_generation_id: int
    flush_ms: float
    total_cancel_ms: float


class InterruptionManager:
    """Coordinates instant playback flush, LLM stream abort, and TTS synthesis cancel."""

    def __init__(
        self,
        *,
        playback: AudioPlaybackEngine,
        tts: AzureStreamingTTS | None = None,
        on_interrupt: Callable[[InterruptionResult], None] | None = None,
    ) -> None:
        self.playback = playback
        self.tts = tts
        self.on_interrupt = on_interrupt

        self._generation_id: int = 0
        self._active_cancel_event: asyncio.Event | None = None
        self._active_tasks: set[asyncio.Task[object]] = set()

    @property
    def generation_id(self) -> int:
        return self._generation_id

    def next_generation(self) -> tuple[int, asyncio.Event]:
        """Advance to a fresh turn epoch and return (generation_id, cancel_event)."""
        self._generation_id += 1
        ev = asyncio.Event()
        self._active_cancel_event = ev
        self.playback.set_generation(self._generation_id)
        if self.tts is not None:
            self.tts.set_active_generation(self._generation_id)
        return self._generation_id, ev

    def register_task(self, task: asyncio.Task[object]) -> None:
        self._active_tasks.add(task)
        task.add_done_callback(self._active_tasks.discard)

    def trigger_barge_in(self, *, speech_detected_ts: float | None = None) -> InterruptionResult:
        """Abort current speech output and in-flight generation immediately."""
        t0 = speech_detected_ts if speech_detected_ts is not None else time.perf_counter()
        old_gen = self._generation_id
        new_gen = old_gen + 1
        self._generation_id = new_gen

        # 1. Immediately clear hardware playback ring buffer (<1ms)
        flush_ms = self.playback.flush(new_generation_id=new_gen)

        # 2. Signal cancellation to active LLM stream & workers
        if self._active_cancel_event is not None:
            self._active_cancel_event.set()
            self._active_cancel_event = None

        for task in list(self._active_tasks):
            if not task.done():
                task.cancel()
        self._active_tasks.clear()

        # 3. Cancel active Azure TTS synthesis and reject stale callbacks
        if self.tts is not None:
            self.tts.cancel(new_gen)

        total_cancel_ms = (time.perf_counter() - t0) * 1000.0
        res = InterruptionResult(
            old_generation_id=old_gen,
            new_generation_id=new_gen,
            flush_ms=round(flush_ms, 3),
            total_cancel_ms=round(total_cancel_ms, 3),
        )
        logger.info(
            "Barge-in executed: gen %d -> %d flush=%.3fms total=%.3fms",
            old_gen,
            new_gen,
            res.flush_ms,
            res.total_cancel_ms,
        )
        if self.on_interrupt:
            self.on_interrupt(res)
        return res
