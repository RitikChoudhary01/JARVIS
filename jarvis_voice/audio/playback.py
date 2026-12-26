"""Low-latency WASAPI audio playback engine with instant ring-buffer flush."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import logging
import threading
import time
from typing import Callable

import numpy as np
import sounddevice as sd

from .audio_config import AudioDeviceSelection, select_audio_devices, wasapi_extra_settings

logger = logging.getLogger("jarvis_voice.audio.playback")

FirstAudibleCallback = Callable[[int, float], None]  # (generation_id, t6_perf_counter)
DrainCallback = Callable[[int], None]  # (generation_id)


@dataclass
class _AudioSegment:
    generation_id: int
    data: bytearray
    offset: int = 0


class AudioPlaybackEngine:
    """Streaming PCM16 audio player backed by a low-latency sounddevice OutputStream."""

    def __init__(
        self,
        *,
        sample_rate: int = 24000,
        blocksize: int = 256,
        device_hint: str = "",
        prefer_wasapi: bool = True,
    ) -> None:
        self.sample_rate = sample_rate
        self.blocksize = blocksize
        self.device_hint = device_hint
        self.prefer_wasapi = prefer_wasapi

        self._lock = threading.Lock()
        self._segments: list[_AudioSegment] = []
        self._active_generation_id: int = 0
        self._reported_first_audible_gen: int = -1
        self._turn_stream_finished_gen: int = -1
        self._is_playing_audio = False

        self._stream: sd.OutputStream | None = None
        self._selection: AudioDeviceSelection | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._on_first_audible: FirstAudibleCallback | None = None
        self._on_drain: DrainCallback | None = None
        self._running = False
        self._underflow_count = 0
        self._last_error: str | None = None
        self._watchdog_task: asyncio.Task[None] | None = None

    @property
    def selection(self) -> AudioDeviceSelection | None:
        return self._selection

    @property
    def is_playing(self) -> bool:
        with self._lock:
            return self._is_playing_audio or bool(self._segments)

    @property
    def underflow_count(self) -> int:
        return self._underflow_count

    @property
    def active_generation_id(self) -> int:
        with self._lock:
            return self._active_generation_id

    def start(
        self,
        loop: asyncio.AbstractEventLoop,
        *,
        on_first_audible: FirstAudibleCallback | None = None,
        on_drain: DrainCallback | None = None,
        open_device: bool = True,
    ) -> AudioDeviceSelection | None:
        """Start the playback engine (and optionally open the WASAPI hardware stream)."""
        self._loop = loop
        self._on_first_audible = on_first_audible
        self._on_drain = on_drain
        self._running = True
        if open_device:
            self._open_stream()
            if self._watchdog_task is None or self._watchdog_task.done():
                self._watchdog_task = loop.create_task(self._watchdog_loop(), name="audio-playback-watchdog")
        return self._selection

    def _open_stream(self) -> None:
        self.close_stream_only()
        sel = select_audio_devices(
            output_hint=self.device_hint,
            prefer_wasapi=self.prefer_wasapi,
        )
        self._selection = sel
        extra = wasapi_extra_settings(sel.is_wasapi)

        def _out_callback(outdata: np.ndarray, frames: int, time_info: object, status: sd.CallbackFlags) -> None:
            if status.output_underflow:
                self._underflow_count += 1
            needed_bytes = frames * 2  # int16 mono = 2 bytes/sample
            buf = bytearray()
            first_gen_to_report: int | None = None
            drained_gen: int | None = None

            with self._lock:
                while len(buf) < needed_bytes and self._segments:
                    seg = self._segments[0]
                    if seg.generation_id != self._active_generation_id:
                        self._segments.pop(0)
                        continue
                    avail = len(seg.data) - seg.offset
                    if avail <= 0:
                        self._segments.pop(0)
                        continue
                    take = min(avail, needed_bytes - len(buf))
                    buf.extend(seg.data[seg.offset : seg.offset + take])
                    seg.offset += take
                    if seg.offset >= len(seg.data):
                        self._segments.pop(0)
                    if self._reported_first_audible_gen != seg.generation_id:
                        self._reported_first_audible_gen = seg.generation_id
                        first_gen_to_report = seg.generation_id

                had_audio = len(buf) > 0
                self._is_playing_audio = had_audio or bool(self._segments)
                if (
                    not self._segments
                    and self._turn_stream_finished_gen == self._active_generation_id
                    and self._active_generation_id > 0
                ):
                    drained_gen = self._active_generation_id
                    self._turn_stream_finished_gen = -1

            if len(buf) < needed_bytes:
                buf.extend(b"\x00" * (needed_bytes - len(buf)))

            samples = np.frombuffer(buf, dtype=np.int16).reshape(frames, 1)
            outdata[:] = samples

            if first_gen_to_report is not None and self._on_first_audible and self._loop:
                t6 = time.perf_counter()
                try:
                    self._loop.call_soon_threadsafe(self._on_first_audible, first_gen_to_report, t6)
                except RuntimeError:
                    pass

            if drained_gen is not None and self._on_drain and self._loop:
                try:
                    self._loop.call_soon_threadsafe(self._on_drain, drained_gen)
                except RuntimeError:
                    pass

        attempts: list[tuple[int | None, Any, int]] = [
            (sel.output_index, extra, self.blocksize),
            (sel.output_index, extra, 0),
            (None, None, 0),
        ]
        last_exc: Exception | None = None
        for dev_idx, dev_extra, blk in attempts:
            try:
                self._stream = sd.OutputStream(
                    device=dev_idx,
                    samplerate=self.sample_rate,
                    channels=1,
                    dtype="int16",
                    blocksize=blk,
                    latency="low",
                    callback=_out_callback,
                    extra_settings=dev_extra,
                )
                self._stream.start()
                self._last_error = None
                logger.info(
                    "Playback started: device=%s (%s) sr=%dHz block=%d lat=%.1fms",
                    sel.output_name if dev_idx is not None else "System Default",
                    sel.hostapi_name if dev_idx is not None else "Default",
                    self.sample_rate,
                    blk,
                    float(self._stream.latency) * 1000,
                )
                return
            except Exception as exc:
                last_exc = exc
                self.close_stream_only()

        self._last_error = str(last_exc)
        logger.error("Failed to open playback stream after fallbacks: %s", last_exc)
        if last_exc is not None:
            raise last_exc

    def set_generation(self, generation_id: int) -> None:
        """Advance the active playback generation epoch, discarding any older audio."""
        with self._lock:
            self._active_generation_id = generation_id
            self._segments = [s for s in self._segments if s.generation_id == generation_id]
            self._turn_stream_finished_gen = -1

    def enqueue(self, pcm16: bytes, generation_id: int) -> bool:
        """Queue PCM16 mono bytes for playback if generation_id is still active."""
        if not pcm16:
            return False
        # Ensure even byte count for int16
        if len(pcm16) % 2 == 1:
            pcm16 = pcm16[:-1]
        if not pcm16:
            return False

        with self._lock:
            if generation_id != self._active_generation_id:
                return False
            self._segments.append(_AudioSegment(generation_id=generation_id, data=bytearray(pcm16)))
            self._is_playing_audio = True
            return True

    def mark_stream_finished(self, generation_id: int) -> None:
        """Mark that TTS has finished producing audio for this generation."""
        drained_now = False
        with self._lock:
            if generation_id != self._active_generation_id:
                return
            if not self._segments:
                self._is_playing_audio = False
                drained_now = True
            else:
                self._turn_stream_finished_gen = generation_id
        if drained_now and self._on_drain and self._loop:
            try:
                self._loop.call_soon_threadsafe(self._on_drain, generation_id)
            except RuntimeError:
                pass

    def flush(self, new_generation_id: int | None = None) -> float:
        """Immediately discard all queued audio (<1ms) and advance generation epoch."""
        t_start = time.perf_counter()
        with self._lock:
            if new_generation_id is not None:
                self._active_generation_id = new_generation_id
            else:
                self._active_generation_id += 1
            self._segments.clear()
            self._is_playing_audio = False
            self._turn_stream_finished_gen = -1
        return (time.perf_counter() - t_start) * 1000.0

    def buffered_bytes(self) -> int:
        with self._lock:
            return sum(max(0, len(s.data) - s.offset) for s in self._segments)

    def pull_frames_for_test(self, frames: int) -> tuple[bytes, int | None]:
        """Deterministic pull helper for headless unit/benchmark tests (simulates DAC callback)."""
        needed_bytes = frames * 2
        buf = bytearray()
        first_gen: int | None = None
        with self._lock:
            while len(buf) < needed_bytes and self._segments:
                seg = self._segments[0]
                if seg.generation_id != self._active_generation_id:
                    self._segments.pop(0)
                    continue
                avail = len(seg.data) - seg.offset
                take = min(avail, needed_bytes - len(buf))
                buf.extend(seg.data[seg.offset : seg.offset + take])
                seg.offset += take
                if seg.offset >= len(seg.data):
                    self._segments.pop(0)
                if self._reported_first_audible_gen != seg.generation_id:
                    self._reported_first_audible_gen = seg.generation_id
                    first_gen = seg.generation_id
            self._is_playing_audio = bool(self._segments)
        return bytes(buf), first_gen

    async def _watchdog_loop(self) -> None:
        while self._running:
            await asyncio.sleep(2.5)
            if not self._running:
                break
            try:
                if self._stream is None or not self._stream.active:
                    logger.warning("Playback stream inactive; attempting recovery...")
                    self._open_stream()
            except Exception as exc:
                self._last_error = str(exc)
                logger.warning("Playback recovery failed: %s", exc)

    def close_stream_only(self) -> None:
        if self._stream is not None:
            try:
                self._stream.stop()
            except Exception:
                pass
            try:
                self._stream.close()
            except Exception:
                pass
            self._stream = None

    async def stop(self) -> None:
        self._running = False
        self.flush()
        if self._watchdog_task and not self._watchdog_task.done():
            self._watchdog_task.cancel()
            try:
                await self._watchdog_task
            except asyncio.CancelledError:
                pass
        self._watchdog_task = None
        self.close_stream_only()
