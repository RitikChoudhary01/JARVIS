"""Structured JSONL performance logger and CPU/RAM resource sampler."""

from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
from typing import Any

import psutil

from .latency_tracker import TurnTrace


class PerformanceLogger:
    """Writes turn latency traces and process CPU/RAM snapshots to JSONL."""

    def __init__(self, log_dir: Path) -> None:
        self.log_dir = log_dir
        self.log_dir.mkdir(parents=True, exist_ok=True)
        self.jsonl_path = self.log_dir / "voice_metrics.jsonl"
        self._proc = psutil.Process(os.getpid())
        # Prime cpu_percent baseline
        self._proc.cpu_percent(interval=None)

    def sample_resources(self) -> dict[str, float]:
        mem = self._proc.memory_info()
        return {
            "rss_mb": round(mem.rss / (1024 * 1024), 2),
            "cpu_percent": round(self._proc.cpu_percent(interval=None), 2),
            "threads": float(self._proc.num_threads()),
        }

    def log_turn(self, trace: TurnTrace) -> dict[str, Any]:
        entry = {
            "ts": datetime.now(timezone.utc).isoformat(),
            "event": "voice_turn",
            **trace.to_dict(),
            "resources": self.sample_resources(),
        }
        with self.jsonl_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
        return entry

    def log_event(self, event: str, data: dict[str, Any]) -> None:
        entry = {
            "ts": datetime.now(timezone.utc).isoformat(),
            "event": event,
            **data,
            "resources": self.sample_resources(),
        }
        with self.jsonl_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
