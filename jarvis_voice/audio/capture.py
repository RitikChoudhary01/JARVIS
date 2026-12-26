"""Non-blocking low-latency continuous microphone capture engine."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import logging
import time
from typing import Callable

import numpy as np
import sounddevice as sd

from .audio_config import AudioDeviceSelection, select_audio_devices, wasapi_extra_settings

logger = logging.getLogger("jarvis_voice.audio.capture")


@dataclass
class AudioFrame:
    """A contiguous mono PCM16 audio frame captured from the microphone."""

    pcm16: bytes
    samples_f32: np.ndarray
    sample_rate: int
    timestamp: float
    rms: float


FrameCallback = Callable[[AudioFrame], None]


class AudioCaptureEngine:
    """Continuous WASAPI microphone capture pushing frames onto the asyncio loop."""

    def __init__(
        self,
        *,
        sample_rate: int = 16000,
        frame_samples: int = 512,
        device_hint: str = "",
        prefer_wasapi: bool = True,
    ) -> None:
        self.sample_rate = sample_rate
        self.frame_samples = frame_samples
        self.device_hint = device_hint
        self.prefer_wasapi = prefer_wasapi

        self._stream: sd.InputStream | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._on_frame: FrameCallback | None = None
        self._selection: AudioDeviceSelection | None = None
        self._running = False
        self._muted = False
        self._overflow_count = 0
        self._last_error: str | None = None
        self._watchdog_task: asyncio.Task[None] | None = None

    @property
    def selection(self) -> AudioDeviceSelection | None:
        return self._selection

    @property
    def is_running(self) -> bool:
        return self._running and self._stream is not None and bool(self._stream.active)

    @property
    def overflow_count(self) -> int:
        return self._overflow_count

    @property
    def last_error(self) -> str | None:
        return self._last_error

    def set_muted(self, muted: bool) -> None:
        self._muted = muted

    def start(self, loop: asyncio.AbstractEventLoop, on_frame: FrameCallback) -> AudioDeviceSelection:
        """Open and start the continuous microphone stream."""
        self._loop = loop
        self._on_frame = on_frame
        self._running = True
        self._open_stream()
        if self._watchdog_task is None or self._watchdog_task.done():
            self._watchdog_task = loop.create_task(self._watchdog_loop(), name="audio-capture-watchdog")
        assert self._selection is not None
        return self._selection

    def _open_stream(self) -> None:
        self.close_stream_only()
        sel = select_audio_devices(
            input_hint=self.device_hint,
            prefer_wasapi=self.prefer_wasapi,
        )
        self._selection = sel
        extra = wasapi_extra_settings(sel.is_wasapi)

        def _callback(indata: np.ndarray, frames: int, time_info: object, status: sd.CallbackFlags) -> None:
            if status.input_overflow:
                self._overflow_count += 1
            if self._muted or not self._running or self._on_frame is None or self._loop is None:
                return
            ts = time.perf_counter()
            mono_i16 = np.ascontiguousarray(indata[:, 0], dtype=np.int16)
            samples_f32 = mono_i16.astype(np.float32) * (1.0 / 32768.0)
            rms = float(np.sqrt(np.mean(samples_f32 * samples_f32))) if samples_f32.size else 0.0
            frame = AudioFrame(
                pcm16=mono_i16.tobytes(),
                samples_f32=samples_f32,
                sample_rate=self.sample_rate,
                timestamp=ts,
                rms=rms,
            )
            try:
                self._loop.call_soon_threadsafe(self._on_frame, frame)
            except RuntimeError:
                pass

        try:
            self._stream = sd.InputStream(
                device=sel.input_index,
                samplerate=self.sample_rate,
                channels=1,
                dtype="int16",
                blocksize=self.frame_samples,
                latency="low",
                callback=_callback,
                extra_settings=extra,
            )
            self._stream.start()
            self._last_error = None
            logger.info(
                "Capture started: device=%s (%s) sr=%dHz block=%d lat=%.1fms",
                sel.input_name,
                sel.hostapi_name,
                self.sample_rate,
                self.frame_samples,
                float(self._stream.latency) * 1000,
            )
        except Exception as exc:
            self._last_error = str(exc)
            logger.error("Failed to open capture stream: %s", exc)
            raise

    async def _watchdog_loop(self) -> None:
        """Recover automatically if a microphone disconnects or stops."""
        while self._running:
            await asyncio.sleep(2.0)
            if not self._running:
                break
            try:
                if self._stream is None or not self._stream.active:
                    logger.warning("Capture stream inactive; attempting recovery...")
                    self._open_stream()
            except Exception as exc:
                self._last_error = str(exc)
                logger.warning("Capture recovery failed (retrying): %s", exc)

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
        """Stop capture and cancel the recovery watchdog."""
        self._running = False
        if self._watchdog_task and not self._watchdog_task.done():
            self._watchdog_task.cancel()
            try:
                await self._watchdog_task
            except asyncio.CancelledError:
                pass
        self._watchdog_task = None
        self.close_stream_only()
