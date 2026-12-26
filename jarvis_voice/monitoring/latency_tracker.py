"""High-resolution T0..T6 latency instrumentation with overlap-aware metrics."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
import math
import time
from typing import Any


@dataclass
class TurnTrace:
    """Timestamps and derived latencies for a single conversational turn."""

    turn_id: str
    generation_id: int
    is_cold: bool = False
    user_text: str = ""
    assistant_text: str = ""
    interrupted: bool = False
    failed: bool = False
    error: str = ""

    # Monotonic perf_counter() timestamps (seconds)
    t0_last_speech: float | None = None
    t1_vad_endpoint: float | None = None
    t2_asr_final: float | None = None
    t3_llm_first_token: float | None = None
    t4_first_phrase: float | None = None
    t5_tts_first_byte: float | None = None
    t6_first_audible: float | None = None

    # Optional barge-in timing (seconds)
    barge_in_detected_ts: float | None = None
    barge_in_silenced_ts: float | None = None

    # Extra diagnostics
    sdk_tts_first_byte_ms: float | None = None
    sdk_tts_network_ms: float | None = None
    speculative_hit: bool = False

    def _ms(self, a: float | None, b: float | None) -> float | None:
        if a is None or b is None:
            return None
        return round((b - a) * 1000.0, 2)

    def endpoint_detection_ms(self) -> float | None:
        return self._ms(self.t0_last_speech, self.t1_vad_endpoint)

    def asr_finalization_ms(self) -> float | None:
        return self._ms(self.t1_vad_endpoint, self.t2_asr_final)

    def llm_first_token_ms(self) -> float | None:
        return self._ms(self.t2_asr_final, self.t3_llm_first_token)

    def text_prep_ms(self) -> float | None:
        return self._ms(self.t3_llm_first_token, self.t4_first_phrase)

    def tts_first_audio_ms(self) -> float | None:
        return self._ms(self.t4_first_phrase, self.t5_tts_first_byte)

    def playback_buffer_ms(self) -> float | None:
        return self._ms(self.t5_tts_first_byte, self.t6_first_audible)

    def total_e2e_ms(self) -> float | None:
        """True end-of-speech to first audible playback (T6 - T0)."""
        return self._ms(self.t0_last_speech, self.t6_first_audible)

    def barge_in_ms(self) -> float | None:
        return self._ms(self.barge_in_detected_ts, self.barge_in_silenced_ts)

    def to_dict(self) -> dict[str, Any]:
        return {
            "turn_id": self.turn_id,
            "generation_id": self.generation_id,
            "is_cold": self.is_cold,
            "interrupted": self.interrupted,
            "failed": self.failed,
            "error": self.error,
            "user_text": self.user_text,
            "assistant_text": self.assistant_text,
            "speculative_hit": self.speculative_hit,
            "endpoint_detection_ms": self.endpoint_detection_ms(),
            "asr_finalization_ms": self.asr_finalization_ms(),
            "llm_first_token_ms": self.llm_first_token_ms(),
            "text_prep_ms": self.text_prep_ms(),
            "tts_first_audio_ms": self.tts_first_audio_ms(),
            "playback_buffer_ms": self.playback_buffer_ms(),
            "total_e2e_ms": self.total_e2e_ms(),
            "barge_in_ms": self.barge_in_ms(),
            "sdk_tts_first_byte_ms": self.sdk_tts_first_byte_ms,
            "sdk_tts_network_ms": self.sdk_tts_network_ms,
        }


def percentile(values: list[float], p: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    if len(ordered) == 1:
        return round(ordered[0], 2)
    idx = (len(ordered) - 1) * (p / 100.0)
    lo = math.floor(idx)
    hi = math.ceil(idx)
    if lo == hi:
        return round(ordered[lo], 2)
    frac = idx - lo
    return round(ordered[lo] * (1.0 - frac) + ordered[hi] * frac, 2)


class LatencyTracker:
    """Aggregates TurnTrace measurements and computes p50/p95/p99 statistics."""

    def __init__(self) -> None:
        self._traces: list[TurnTrace] = []
        self._barge_ins_ms: list[float] = []

    @property
    def traces(self) -> list[TurnTrace]:
        return list(self._traces)

    def record(self, trace: TurnTrace) -> None:
        self._traces.append(trace)
        bi = trace.barge_in_ms()
        if bi is not None:
            self._barge_ins_ms.append(bi)

    def record_barge_in(self, duration_ms: float) -> None:
        self._barge_ins_ms.append(round(duration_ms, 2))

    def summary(self, *, include_cold: bool = True) -> dict[str, Any]:
        subset = self._traces if include_cold else [t for t in self._traces if not t.is_cold]
        ok_traces = [t for t in subset if not t.failed and t.total_e2e_ms() is not None]
        totals = [float(t.total_e2e_ms()) for t in ok_traces if t.total_e2e_ms() is not None]

        def stage_stats(vals: list[float]) -> dict[str, float | None]:
            if not vals:
                return {"mean": None, "p50": None, "p95": None, "p99": None, "min": None, "max": None}
            return {
                "mean": round(sum(vals) / len(vals), 2),
                "p50": percentile(vals, 50),
                "p95": percentile(vals, 95),
                "p99": percentile(vals, 99),
                "min": round(min(vals), 2),
                "max": round(max(vals), 2),
            }

        return {
            "total_trials": len(subset),
            "successful_trials": len(ok_traces),
            "failed_trials": sum(1 for t in subset if t.failed),
            "interrupted_trials": sum(1 for t in subset if t.interrupted),
            "e2e_ms": stage_stats(totals),
            "endpoint_ms": stage_stats([x for t in ok_traces if (x := t.endpoint_detection_ms()) is not None]),
            "asr_ms": stage_stats([x for t in ok_traces if (x := t.asr_finalization_ms()) is not None]),
            "llm_ttft_ms": stage_stats([x for t in ok_traces if (x := t.llm_first_token_ms()) is not None]),
            "text_prep_ms": stage_stats([x for t in ok_traces if (x := t.text_prep_ms()) is not None]),
            "tts_first_byte_ms": stage_stats([x for t in ok_traces if (x := t.tts_first_audio_ms()) is not None]),
            "playback_ms": stage_stats([x for t in ok_traces if (x := t.playback_buffer_ms()) is not None]),
            "barge_in_ms": stage_stats(self._barge_ins_ms),
        }
