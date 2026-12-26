"""JARVIS Continuous Self-Improvement Engine from Real Automation Execution.

Automatically distills reusable strategies, mistake-avoidance rules, and
successful tool sequences from completed & recovered tasks into persistent SQLite
memory, then feeds relevant lessons back into PlannerAgent and node_decide.
"""

from __future__ import annotations

import json
import re
import sqlite3
import time
from typing import Any

from .memory import DB_PATH

_FORBIDDEN_BYPASS_RE = re.compile(
    r"\b(bypass|disable\s+(?:safety|permission|confirmation|security)|skip\s+confirm|ignore\s+safety)\b",
    re.I,
)
_STOP_WORDS = {
    "the", "and", "for", "with", "that", "this", "from", "karo", "mein", "please",
    "open", "close", "make", "create", "just", "sir", "jarvis", "any", "some",
}


def _tokenize(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-z0-9_.-]{3,}", text.lower()) if w not in _STOP_WORDS}


def is_policy_safe(text: str) -> bool:
    return not _FORBIDDEN_BYPASS_RE.search(text or "")


class AutoImprovementEngine:
    """Learns continuously from automation successes, recoveries, and errors."""

    def __init__(self, db_path=None) -> None:
        self.db_path = db_path or DB_PATH
        self._init_table()

    def _conn(self) -> sqlite3.Connection:
        return sqlite3.connect(str(self.db_path), timeout=3.0)

    def _init_table(self) -> None:
        with self._conn() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS automation_lessons (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    domain TEXT NOT NULL,
                    trigger_pattern TEXT NOT NULL,
                    mistake_summary TEXT DEFAULT '',
                    better_rule TEXT NOT NULL,
                    source TEXT NOT NULL DEFAULT 'automation',
                    confidence INTEGER NOT NULL DEFAULT 78,
                    hit_count INTEGER NOT NULL DEFAULT 0,
                    updated_at REAL NOT NULL,
                    UNIQUE(domain, trigger_pattern)
                )
                """
            )

    def upsert_lesson(
        self,
        *,
        domain: str,
        trigger_pattern: str,
        better_rule: str,
        mistake_summary: str = "",
        source: str = "automation",
        confidence: int = 80,
    ) -> dict[str, Any] | None:
        dom = (domain or "general").strip().lower()[:40]
        trig = re.sub(r"\s+", " ", trigger_pattern).strip().lower()[:120]
        rule = re.sub(r"\s+", " ", better_rule).strip()[:480]
        err = re.sub(r"\s+", " ", mistake_summary).strip()[:260]
        if not trig or not rule or not is_policy_safe(rule) or not is_policy_safe(err):
            return None

        now = time.time()
        with self._conn() as conn:
            row = conn.execute(
                "SELECT id, confidence FROM automation_lessons WHERE domain = ? AND trigger_pattern = ?",
                (dom, trig),
            ).fetchone()
            if row:
                new_conf = min(99, max(int(row[1]), int(confidence)) + 3)
                conn.execute(
                    """
                    UPDATE automation_lessons
                    SET mistake_summary = ?, better_rule = ?, source = ?, confidence = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (err, rule, source, new_conf, now, row[0]),
                )
                lid = row[0]
            else:
                cur = conn.execute(
                    """
                    INSERT INTO automation_lessons (domain, trigger_pattern, mistake_summary, better_rule, source, confidence, hit_count, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, 0, ?)
                    """,
                    (dom, trig, err, rule, source, min(99, max(40, int(confidence))), now),
                )
                lid = cur.lastrowid
        return {"id": lid, "domain": dom, "trigger_pattern": trig, "better_rule": rule, "source": source}

    def record_task_outcome(
        self,
        *,
        objective: str,
        status: str,
        completed_actions: list[dict[str, Any]] | None = None,
        errors: list[str] | None = None,
    ) -> dict[str, Any] | None:
        """Distill a reusable automation rule automatically from any real execution run."""
        obj = (objective or "").strip()
        if len(obj) < 4:
            return None
        toks = sorted(_tokenize(obj))[:4]
        trig = " ".join(toks) if toks else "general"
        actions = completed_actions or []
        errs = [e for e in (errors or []) if e]

        # Infer domain cleanly
        low = obj.lower()
        if any(w in low for w in ("youtube", "song", "video", "chrome", "browser", "website")):
            domain = "browser"
        elif any(w in low for w in ("volume", "brightness", "mute", "wifi", "bluetooth", "battery", "settings")):
            domain = "system"
        elif any(w in low for w in ("file", "folder", "notepad", "document", "report", "save")):
            domain = "files"
        else:
            domain = "desktop"

        had_failures = [a for a in actions if not a.get("ok")]
        succeeded = [a for a in actions if a.get("ok")]

        if status == "completed" and succeeded:
            seq = " -> ".join(dict.fromkeys(str(a.get("tool") or "") for a in succeeded if a.get("tool")))
            if not seq:
                return None
            if had_failures:
                first_err = str(had_failures[0].get("error") or errs[0] if errs else "initial step error")[:120]
                rule = f"Recovered cleanly using [{seq}]; avoid failed step pattern ({first_err})."
                return self.upsert_lesson(
                    domain=domain,
                    trigger_pattern=trig,
                    better_rule=rule,
                    mistake_summary=first_err,
                    source="recovery",
                    confidence=86,
                )
            if len(succeeded) >= 2:
                rule = f"Proven smooth workflow for '{trig}': execute [{seq}] and verify outcome."
                return self.upsert_lesson(
                    domain=domain,
                    trigger_pattern=trig,
                    better_rule=rule,
                    source="automation_success",
                    confidence=81,
                )
            return None

        # Failed run -> capture concrete error avoidance lesson
        if errs or had_failures:
            err_msg = str((had_failures[-1].get("error") if had_failures else errs[-1]) or "task failed")[:180]
            if "stale" in err_msg.lower() or "window" in err_msg.lower():
                better = "Focus the target window cleanly (`focus_window`) and omit stale document titles from `expected_window`."
            elif "not found" in err_msg.lower():
                better = "Observe live screen (`observe_screen` / `vision_click`) before clicking elements or use direct MCP tools."
            else:
                better = f"Verify app/tool prerequisites before retrying when encountering: {err_msg[:90]}."
            return self.upsert_lesson(
                domain=domain,
                trigger_pattern=trig,
                better_rule=better,
                mistake_summary=err_msg,
                source="mistake",
                confidence=76,
            )
        return None

    def recall_lessons(self, query: str, limit: int = 4) -> list[dict[str, Any]]:
        """Retrieve most relevant automation lessons for current objective."""
        try:
            with self._conn() as conn:
                rows = conn.execute(
                    "SELECT id, domain, trigger_pattern, mistake_summary, better_rule, source, confidence, hit_count, updated_at FROM automation_lessons ORDER BY confidence DESC, hit_count DESC LIMIT 80"
                ).fetchall()
        except Exception:
            return []
        if not rows:
            return []

        qt = _tokenize(query)
        scored: list[tuple[float, tuple[Any, ...]]] = []
        for r in rows:
            pt = _tokenize(f"{r[1]} {r[2]} {r[4]}")
            overlap = len(qt & pt)
            if overlap > 0:
                score = overlap * 10.0 + float(r[6]) / 25.0 + min(5.0, float(r[7]) * 0.2)
                scored.append((score, r))
        scored.sort(key=lambda x: x[0], reverse=True)
        chosen = [item[1] for item in scored[:limit]]

        if chosen:
            try:
                with self._conn() as conn:
                    conn.executemany(
                        "UPDATE automation_lessons SET hit_count = hit_count + 1 WHERE id = ?",
                        [(r[0],) for r in chosen],
                    )
            except Exception:
                pass

        return [
            {
                "id": r[0],
                "domain": r[1],
                "trigger_pattern": r[2],
                "mistake_summary": r[3],
                "better_rule": r[4],
                "source": r[5],
                "confidence": r[6],
                "hit_count": r[7],
                "updated_at": r[8],
            }
            for r in chosen
        ]

    def list_lessons(self, limit: int = 50) -> list[dict[str, Any]]:
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT id, domain, trigger_pattern, mistake_summary, better_rule, source, confidence, hit_count, updated_at FROM automation_lessons ORDER BY confidence DESC, updated_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return [
            {
                "id": r[0],
                "domain": r[1],
                "trigger_pattern": r[2],
                "mistake_summary": r[3],
                "better_rule": r[4],
                "source": r[5],
                "confidence": r[6],
                "hit_count": r[7],
                "updated_at": r[8],
            }
            for r in rows
        ]


auto_improver = AutoImprovementEngine()
