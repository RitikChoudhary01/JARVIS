"""Local Silero VAD detector with pre-speech buffering and dual barge-in thresholding."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from enum import Enum
import time
from typing import Any

import numpy as np
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.audio.vad.vad_analyzer import VADParams


class VadEventType(str, Enum):
    NONE = "none"
    SPEECH_START = "speech_start"
    SPEECH_FRAME = "speech_frame"
    SPEECH_END = "speech_end"


@dataclass
class VadResult:
    """Output of processing one 32ms (512-sample @ 16kHz) frame."""

    event: VadEventType
    probability: float
    rms: float
    is_speech_frame: bool
    pre_roll_pcm: bytes = b""
    t0_last_speech: float = 0.0
    t1_endpoint: float = 0.0


class SileroVADDetector:
    """Stateful local Silero VAD detector using ONNX Runtime on CPU (~0.16ms/frame)."""

    def __init__(
        self,
        *,
        sample_rate: int = 16000,
        frame_samples: int = 512,
        confidence: float = 0.58,
        barge_confidence: float = 0.74,
        min_volume: float = 0.004,
        barge_min_volume: float = 0.012,
        start_secs: float = 0.096,
        stop_secs: float = 0.24,
        pre_speech_frames: int = 10,
    ) -> None:
        self.sample_rate = sample_rate
        self.frame_samples = frame_samples
        self.frame_duration_s = frame_samples / float(sample_rate)

        self.confidence = confidence
        self.barge_confidence = barge_confidence
        self.min_volume = min_volume
        self.barge_min_volume = barge_min_volume
        self.start_secs = start_secs
        self.stop_secs = stop_secs

        self._start_frames_needed = max(1, round(start_secs / self.frame_duration_s))
        self._stop_frames_needed = max(1, round(stop_secs / self.frame_duration_s))

        self._analyzer = SileroVADAnalyzer(
            params=VADParams(
                confidence=confidence,
                start_secs=start_secs,
                stop_secs=stop_secs,
                min_volume=0.0,
            )
        )
        self._analyzer.set_sample_rate(sample_rate)

        self._pre_roll: deque[bytes] = deque(maxlen=max(1, pre_speech_frames))
        self._in_speech = False
        self._speech_streak = 0
        self._silence_streak = 0
        self._last_speech_ts = 0.0
        self._noise_floor_rms = 0.002

    @property
    def in_speech(self) -> bool:
        return self._in_speech

    @property
    def noise_floor_rms(self) -> float:
        return self._noise_floor_rms

    def reset(self) -> None:
        self._in_speech = False
        self._speech_streak = 0
        self._silence_streak = 0
        self._last_speech_ts = 0.0
        self._pre_roll.clear()

    def process_frame(
        self,
        pcm16: bytes,
        *,
        timestamp: float | None = None,
        rms: float | None = None,
        playback_active: bool = False,
    ) -> VadResult:
        """Analyze one 512-sample (1024-byte) 16kHz PCM16 frame."""
        ts = timestamp if timestamp is not None else time.perf_counter()
        if rms is None:
            arr = np.frombuffer(pcm16, dtype=np.int16).astype(np.float32) * (1.0 / 32768.0)
            rms = float(np.sqrt(np.mean(arr * arr))) if arr.size else 0.0

        prob = float(np.asarray(self._analyzer.voice_confidence(pcm16)).item())

        conf_thresh = self.barge_confidence if (playback_active and not self._in_speech) else self.confidence
        vol_thresh = self.barge_min_volume if (playback_active and not self._in_speech) else max(
            self.min_volume, self._noise_floor_rms * 1.4
        )
        is_speech = prob >= conf_thresh and rms >= vol_thresh

        if not is_speech and not self._in_speech:
            self._noise_floor_rms = self._noise_floor_rms * 0.96 + rms * 0.04

        if not self._in_speech:
            self._pre_roll.append(pcm16)
            if is_speech:
                self._speech_streak += 1
                self._last_speech_ts = ts
                if self._speech_streak >= self._start_frames_needed:
                    self._in_speech = True
                    self._silence_streak = 0
                    pre_roll_bytes = b"".join(self._pre_roll)
                    self._pre_roll.clear()
                    return VadResult(
                        event=VadEventType.SPEECH_START,
                        probability=prob,
                        rms=rms,
                        is_speech_frame=True,
                        pre_roll_pcm=pre_roll_bytes,
                        t0_last_speech=self._last_speech_ts,
                    )
            else:
                self._speech_streak = 0
            return VadResult(
                event=VadEventType.NONE,
                probability=prob,
                rms=rms,
                is_speech_frame=is_speech,
            )

        # Currently inside active user speech
        if is_speech:
            self._silence_streak = 0
            self._last_speech_ts = ts
            return VadResult(
                event=VadEventType.SPEECH_FRAME,
                probability=prob,
                rms=rms,
                is_speech_frame=True,
                t0_last_speech=self._last_speech_ts,
            )

        self._silence_streak += 1
        if self._silence_streak >= self._stop_frames_needed:
            t0 = self._last_speech_ts or ts
            t1 = ts
            self._in_speech = False
            self._speech_streak = 0
            self._silence_streak = 0
            return VadResult(
                event=VadEventType.SPEECH_END,
                probability=prob,
                rms=rms,
                is_speech_frame=False,
                t0_last_speech=t0,
                t1_endpoint=t1,
            )

        return VadResult(
            event=VadEventType.SPEECH_FRAME,
            probability=prob,
            rms=rms,
            is_speech_frame=False,
            t0_last_speech=self._last_speech_ts,
        )
