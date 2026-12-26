"""Persistent SQLite Memory for Session, Task, and Operational Knowledge (no secrets)."""

from __future__ import annotations

import json
from pathlib import Path
import sqlite3
import time
from typing import Any

DB_PATH = Path(__file__).resolve().parents[1] / "jarvis_memory.db"


class PersistentMemory:
    """Stores task state, agent results, and operational preferences safely."""

    def __init__(self, db_path: Path | None = None) -> None:
        self.db_path = db_path or DB_PATH
        self._init_db()

    def _conn(self) -> sqlite3.Connection:
        return sqlite3.connect(str(self.db_path), timeout=3.0)

    def _init_db(self) -> None:
        with self._conn() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS task_memory (
                    task_id TEXT PRIMARY KEY,
                    objective TEXT,
                    status TEXT,
                    plan_json TEXT,
                    results_json TEXT,
                    evidence_json TEXT,
                    errors_json TEXT,
                    verified INTEGER DEFAULT 0,
                    updated_at REAL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS operational_memory (
                    key TEXT PRIMARY KEY,
                    value_json TEXT,
                    updated_at REAL
                )
                """
            )

    def save_task(
        self,
        *,
        task_id: str,
        objective: str,
        status: str,
        plan: list[dict[str, Any]] | None = None,
        results: list[dict[str, Any]] | None = None,
        evidence: list[str] | None = None,
        errors: list[str] | None = None,
        verified: bool = False,
    ) -> None:
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO task_memory
                    (task_id, objective, status, plan_json, results_json, evidence_json, errors_json, verified, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(task_id) DO UPDATE SET
                    objective = excluded.objective,
                    status = excluded.status,
                    plan_json = excluded.plan_json,
                    results_json = excluded.results_json,
                    evidence_json = excluded.evidence_json,
                    errors_json = excluded.errors_json,
                    verified = excluded.verified,
                    updated_at = excluded.updated_at
                """,
                (
                    task_id,
                    objective[:500],
                    status,
                    json.dumps(plan or [])[:12000],
                    json.dumps(results or [])[:24000],
                    json.dumps(evidence or [])[:16000],
                    json.dumps(errors or [])[:8000],
                    1 if verified else 0,
                    time.time(),
                ),
            )

    def get_task(self, task_id: str) -> dict[str, Any] | None:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT task_id, objective, status, plan_json, results_json, evidence_json, errors_json, verified, updated_at FROM task_memory WHERE task_id = ?",
                (task_id,),
            ).fetchone()
        if not row:
            return None
        return {
            "task_id": row[0],
            "objective": row[1],
            "status": row[2],
            "plan": json.loads(row[3] or "[]"),
            "results": json.loads(row[4] or "[]"),
            "evidence": json.loads(row[5] or "[]"),
            "errors": json.loads(row[6] or "[]"),
            "verified": bool(row[7]),
            "updated_at": row[8],
        }

    def set_preference(self, key: str, value: Any) -> None:
        lowered = key.lower()
        if any(bad in lowered for bad in ("token", "secret", "password", "api_key", "credential")):
            raise ValueError("Credentials and tokens must never be stored in operational memory.")
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO operational_memory (key, value_json, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
                """,
                (key, json.dumps(value), time.time()),
            )

    def get_preference(self, key: str, default: Any = None) -> Any:
        with self._conn() as conn:
            row = conn.execute("SELECT value_json FROM operational_memory WHERE key = ?", (key,)).fetchone()
        return json.loads(row[0]) if row else default


persistent_memory = PersistentMemory()
