"""Confidence-aware partial and final transcript manager."""

from __future__ import annotations

from dataclasses import dataclass, field
import re
import time

_NOISE_ONLY_RE = re.compile(r"^[\W_]*$")


def normalize_transcript(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^\w\s]", "", text.lower())).strip()


@dataclass
class TranscriptState:
    """Tracks incremental partials and finalized utterance transcripts for a turn."""

    partial_text: str = ""
    last_partial_ts: float = 0.0
    stable_partial_count: int = 0
    final_segments: list[str] = field(default_factory=list)
    final_ts: float = 0.0
    min_confidence: float = 1.0

    def update_partial(self, text: str, ts: float | None = None) -> bool:
        clean = text.strip()
        if not clean or _NOISE_ONLY_RE.match(clean):
            return False
        if normalize_transcript(clean) == normalize_transcript(self.partial_text):
            self.stable_partial_count += 1
        else:
            self.stable_partial_count = 0
        self.partial_text = clean
        self.last_partial_ts = ts if ts is not None else time.perf_counter()
        return True

    def add_final(self, text: str, confidence: float = 1.0, ts: float | None = None) -> str:
        clean = text.strip()
        if not clean or _NOISE_ONLY_RE.match(clean):
            return ""
        self.final_segments.append(clean)
        self.final_ts = ts if ts is not None else time.perf_counter()
        self.min_confidence = min(self.min_confidence, confidence)
        self.partial_text = ""
        return self.combined_final()

    def combined_final(self) -> str:
        return " ".join(self.final_segments).strip()

    def is_confident(self, threshold: float = 0.35) -> bool:
        text = self.combined_final()
        if not text:
            return False
        return self.min_confidence >= threshold

    def clear(self) -> None:
        self.partial_text = ""
        self.last_partial_ts = 0.0
        self.stable_partial_count = 0
        self.final_segments.clear()
        self.final_ts = 0.0
        self.min_confidence = 1.0
