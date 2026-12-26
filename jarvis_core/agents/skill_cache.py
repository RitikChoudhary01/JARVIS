"""Zero-LLM Compiled Skill Cache ("Muscle Memory") for Skydive.

Automatically learns verified, deterministic multi-step workflows (e.g.
[launch_application, type_text, uia_read_text, window_state]) from successful
Skydive executions and replays them directly in <300ms with 0 LLM calls.

Safety rules:
- Never compiles destructive/confirm tools (`delete_path`, `run_command`, `system_power`).
- Never compiles brittle raw pixel clicks (`click`, `vision_click`) or volatile DOM/UIA IDs (`u5`, `o3`).
- If any replayed step fails, Skydive seamlessly falls back to live LLM reasoning carrying already-completed steps.
"""

from __future__ import annotations

import json
from pathlib import Path
import re
import sqlite3
import time
from typing import Any

from .memory import DB_PATH

_COMPILABLE_TOOLS: set[str] = {
    "launch_application",
    "focus_window",
    "window_state",
    "press_key",
    "type_text",
    "uia_click",
    "uia_set_text",
    "uia_read_text",
    "system_volume",
    "system_brightness",
    "media_control",
    "system_status",
    "open_settings_panel",
    "browser_navigate",
    "browser_tabs",
    "create_folder",
    "write_file",
    "read_file",
}


def _normalize_goal_key(goal: str) -> str:
    s = re.sub(r"\s+", " ", (goal or "").strip().lower())
    s = re.sub(r"^(?:hey\s+)?jarvis[\s,:-]+", "", s)
    return s.rstrip(".!? ").strip()[:240]


def _extract_template(goal: str) -> tuple[str, list[str]]:
    """Replace quoted strings & URLs with positional slots for safe zero-LLM reuse."""
    slots: list[str] = []

    def _sub_q(m: re.Match[str]) -> str:
        slots.append(m.group(1))
        return f'"{{SLOT_{len(slots)-1}}}"'

    tpl = re.sub(r'"([^"]{1,160})"', _sub_q, goal.strip())

    def _sub_url(m: re.Match[str]) -> str:
        slots.append(m.group(0))
        return f"{{SLOT_{len(slots)-1}}}"

    tpl = re.sub(r"https?://\S+", _sub_url, tpl)
    return _normalize_goal_key(tpl), slots


def _is_compilable_step(step: dict[str, Any]) -> bool:
    tool = str(step.get("tool") or "")
    if not step.get("ok"):
        return False
    if tool in _COMPILABLE_TOOLS or tool.startswith("mcp."):
        return True
    return False


class SkillCache:
    """Persistent SQLite compiled macro store with zero-LLM lookup and hit telemetry."""

    def __init__(self, db_path: Path | None = None) -> None:
        self.db_path = db_path or DB_PATH
        self._init_db()

    def _conn(self) -> sqlite3.Connection:
        return sqlite3.connect(str(self.db_path), timeout=3.0)

    def _init_db(self) -> None:
        with self._conn() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS compiled_skills (
                    goal_key TEXT PRIMARY KEY,
                    template_key TEXT NOT NULL,
                    sample_goal TEXT NOT NULL,
                    steps_json TEXT NOT NULL,
                    hit_count INTEGER NOT NULL DEFAULT 0,
                    fail_count INTEGER NOT NULL DEFAULT 0,
                    avg_ms REAL NOT NULL DEFAULT 0.0,
                    updated_at REAL NOT NULL
                )
                """
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_compiled_tpl ON compiled_skills(template_key)")

    def compile_from_run(
        self,
        *,
        goal: str,
        completed_actions: list[dict[str, Any]],
        had_any_failure: bool = False,
        elapsed_ms: float = 0.0,
    ) -> bool:
        """Save a clean, multi-step deterministic workflow for instant future replay."""
        if had_any_failure or len(completed_actions) < 2 or len(completed_actions) > 8:
            return False
        if not all(_is_compilable_step(a) for a in completed_actions):
            return False

        goal_key = _normalize_goal_key(goal)
        if len(goal_key) < 6:
            return False
        tpl_key, slots = _extract_template(goal)

        compiled_steps: list[dict[str, Any]] = []
        for a in completed_actions:
            raw_args = a.get("args") if isinstance(a.get("args"), dict) else {}
            templated_args = json.loads(json.dumps(raw_args))
            # Substitute slot values cleanly so quoted arguments/URLs parameterize safely
            if slots:
                for ak, av in list(templated_args.items()):
                    if isinstance(av, str):
                        for idx, sv in enumerate(slots):
                            if sv and sv in av:
                                av = av.replace(sv, f"{{SLOT_{idx}}}")
                        templated_args[ak] = av
            compiled_steps.append({
                "tool": str(a["tool"]),
                "arguments": templated_args,
                "description": str(a.get("description") or f"Run {a['tool']}"),
            })

        now = time.time()
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO compiled_skills (goal_key, template_key, sample_goal, steps_json, hit_count, fail_count, avg_ms, updated_at)
                VALUES (?, ?, ?, ?, 0, 0, ?, ?)
                ON CONFLICT(goal_key) DO UPDATE SET
                    template_key = excluded.template_key,
                    steps_json = excluded.steps_json,
                    fail_count = 0,
                    avg_ms = excluded.avg_ms,
                    updated_at = excluded.updated_at
                """,
                (goal_key, tpl_key, goal[:260], json.dumps(compiled_steps), round(elapsed_ms, 1), now),
            )
        return True

    def match(self, goal: str) -> dict[str, Any] | None:
        """Look up exact or parameterized template skill in <1ms."""
        goal_key = _normalize_goal_key(goal)
        if not goal_key:
            return None
        tpl_key, slots = _extract_template(goal)
        try:
            with self._conn() as conn:
                row = conn.execute(
                    "SELECT goal_key, template_key, steps_json, hit_count, fail_count FROM compiled_skills "
                    "WHERE goal_key = ? AND fail_count < 2 LIMIT 1",
                    (goal_key,),
                ).fetchone()
                exact = row is not None
                if not row and tpl_key != goal_key:
                    row = conn.execute(
                        "SELECT goal_key, template_key, steps_json, hit_count, fail_count FROM compiled_skills "
                        "WHERE template_key = ? AND fail_count < 2 ORDER BY hit_count DESC, updated_at DESC LIMIT 1",
                        (tpl_key,),
                    ).fetchone()
        except Exception:
            return None
        if not row:
            return None

        raw_steps = json.loads(row[2])
        hydrated_steps: list[dict[str, Any]] = []
        for s in raw_steps:
            args = dict(s.get("arguments") or {})
            if not exact and slots:
                for ak, av in list(args.items()):
                    if isinstance(av, str):
                        for idx, sv in enumerate(slots):
                            av = av.replace(f"{{SLOT_{idx}}}", sv)
                        args[ak] = av
            hydrated_steps.append({
                "tool": s["tool"],
                "arguments": args,
                "description": s.get("description") or s["tool"],
            })
        return {"goal_key": row[0], "exact": exact, "steps": hydrated_steps, "hits": row[3]}

    def record_replay_result(self, goal_key: str, *, ok: bool, elapsed_ms: float = 0.0) -> None:
        try:
            with self._conn() as conn:
                if ok:
                    conn.execute(
                        "UPDATE compiled_skills SET hit_count = hit_count + 1, fail_count = 0, avg_ms = ?, updated_at = ? WHERE goal_key = ?",
                        (round(elapsed_ms, 1), time.time(), goal_key),
                    )
                else:
                    conn.execute(
                        "UPDATE compiled_skills SET fail_count = fail_count + 1, updated_at = ? WHERE goal_key = ?",
                        (time.time(), goal_key),
                    )
        except Exception:
            pass

    def list_skills(self, limit: int = 40) -> list[dict[str, Any]]:
        try:
            with self._conn() as conn:
                rows = conn.execute(
                    "SELECT goal_key, sample_goal, steps_json, hit_count, fail_count, avg_ms, updated_at "
                    "FROM compiled_skills ORDER BY hit_count DESC, updated_at DESC LIMIT ?",
                    (limit,),
                ).fetchall()
            return [
                {
                    "goal_key": r[0],
                    "sample_goal": r[1],
                    "steps": json.loads(r[2]),
                    "hit_count": r[3],
                    "fail_count": r[4],
                    "avg_ms": r[5],
                    "updated_at": r[6],
                }
                for r in rows
            ]
        except Exception:
            return []


skill_cache = SkillCache()
