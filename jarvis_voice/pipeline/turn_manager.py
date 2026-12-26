"""Turn state machine coordinating T0..T6 timestamps and speculative safety."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
import time
from typing import Callable

from jarvis_voice.monitoring.latency_tracker import TurnTrace


class VoicePipelineState(str, Enum):
    IDLE = "IDLE"
    LISTENING = "LISTENING"
    SPEECH_DETECTED = "SPEECH_DETECTED"
    PROCESSING = "PROCESSING"
    THINKING = "THINKING"
    SPEAKING = "SPEAKING"
    INTERRUPTED = "INTERRUPTED"
    ERROR = "ERROR"


@dataclass
class ActiveTurn:
    turn_id: str
    generation_id: int
    trace: TurnTrace
    started_at: float = field(default_factory=time.perf_counter)
    closed: bool = False


class TurnManager:
    """Tracks current turn lifecycle and prevents stale state transitions."""

    def __init__(self, on_state_change: Callable[[VoicePipelineState, str | None], None] | None = None) -> None:
        self._state = VoicePipelineState.IDLE
        self._turn_counter = 0
        self._cold_remaining = 1
        self._active_turn: ActiveTurn | None = None
        self._on_state_change = on_state_change

    @property
    def state(self) -> VoicePipelineState:
        return self._state

    @property
    def active_turn(self) -> ActiveTurn | None:
        return self._active_turn

    def set_state(self, state: VoicePipelineState, turn_id: str | None = None) -> None:
        self._state = state
        if self._on_state_change:
            self._on_state_change(state, turn_id or (self._active_turn.turn_id if self._active_turn else None))

    def begin_turn(
        self,
        generation_id: int,
        *,
        t0_last_speech: float | None = None,
        t1_vad_endpoint: float | None = None,
    ) -> ActiveTurn:
        self._turn_counter += 1
        is_cold = self._cold_remaining > 0
        if self._cold_remaining > 0:
            self._cold_remaining -= 1
        turn_id = f"turn-{self._turn_counter:04d}"
        trace = TurnTrace(
            turn_id=turn_id,
            generation_id=generation_id,
            is_cold=is_cold,
            t0_last_speech=t0_last_speech,
            t1_vad_endpoint=t1_vad_endpoint,
        )
        turn = ActiveTurn(turn_id=turn_id, generation_id=generation_id, trace=trace)
        self._active_turn = turn
        self.set_state(VoicePipelineState.PROCESSING, turn_id)
        return turn

    def mark_interrupted(self, generation_id: int) -> ActiveTurn | None:
        turn = self._active_turn
        if turn and turn.generation_id <= generation_id and not turn.closed:
            turn.trace.interrupted = True
            turn.closed = True
            self._active_turn = None
        self.set_state(VoicePipelineState.INTERRUPTED, turn.turn_id if turn else None)
        return turn

    def close_turn(self, generation_id: int) -> ActiveTurn | None:
        turn = self._active_turn
        if turn and turn.generation_id == generation_id and not turn.closed:
            turn.closed = True
            self._active_turn = None
            return turn
        return None
