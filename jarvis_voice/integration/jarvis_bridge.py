"""Non-blocking bridge between the Fast Voice Channel and JARVIS Task Execution."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import logging
import re
from typing import Awaitable, Callable

import httpx

logger = logging.getLogger("jarvis_voice.integration.bridge")

_CONVERSATIONAL_RE = re.compile(
    r"\b(explain|what is|who is|why did|how does|tell me about|difference between|kya hota hai|kaise kaam)\b",
    re.IGNORECASE,
)

_ACTION_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"^(?:jarvis\s+)?(?:stop|ruko|band karo|cancel|abort|halt|pause|resume|continue)\b", re.I), "Updating task control now, sir."),
    (re.compile(r"\b(?:instead|change to|switch to)\b", re.I), "Adjusting the active task, sir."),
    (re.compile(r"\b(?:open|launch|start|kholo|khol)\s+(?:google\s+)?(chrome|notepad|calculator|calc|explorer|vs\s*code|vscode|terminal|powershell|spotify|whatsapp|settings)\b", re.I), "Opening {0}, sir."),
    (re.compile(r"\b(?:volume|sound|awaaz)\s*(?:up|down|badhao|kam|\d+)|^(?:mute|unmute)\b", re.I), "Adjusting audio, sir."),
    (re.compile(r"\bbrightness\b", re.I), "Adjusting display brightness, sir."),
    (re.compile(r"\b(?:pause|resume|next|previous|skip)\s*(?:music|song|track|gaana)?\b", re.I), "Updating playback, sir."),
    (re.compile(r"\b(?:youtube|yt)\b.*\b(?:play|chala[oy]?|sunao|search)\b", re.I), "Opening YouTube now, sir."),
    (re.compile(r"\b(?:perplex[a-z]*|chatgpt|claude|gemini)\b", re.I), "Delegating that to {0} now, sir. I'll update you when it's ready."),
    (re.compile(r"\b(?:research|investigate|deep dive|compare|search web|google)\b", re.I), "Starting that research now, sir. I'll summarize the results as soon as it finishes."),
    (re.compile(r"\b(?:screenshot|screen\s*dekho|capture screen|create file|write file|save .*report|run script|run tests)\b", re.I), "Running that task on your system now, sir."),
]


@dataclass
class TaskClassification:
    is_task: bool
    acknowledgement: str = ""
    prefer_path: str = "auto"


class JarvisBridge:
    """Async non-blocking client connecting jarvis_voice to JARVIS (:3000 / :8844)."""

    def __init__(self, *, app_url: str = "http://127.0.0.1:3000", core_url: str = "http://127.0.0.1:8844", timeout_s: float = 95.0) -> None:
        self.app_url = app_url.rstrip("/")
        self.core_url = core_url.rstrip("/")
        self._client = httpx.AsyncClient(
            timeout=httpx.Timeout(timeout_s, connect=2.5),
            limits=httpx.Limits(max_keepalive_connections=4, max_connections=8),
        )
        self._active_tasks: set[asyncio.Task[None]] = set()

    @staticmethod
    def classify(user_text: str) -> TaskClassification:
        clean = user_text.strip()
        if not clean:
            return TaskClassification(is_task=False)
        if _CONVERSATIONAL_RE.search(clean) and not re.search(r"https?://|\b(perplexity|chrome|notepad|youtube)\b", clean, re.I):
            return TaskClassification(is_task=False)

        for pattern, ack_tpl in _ACTION_PATTERNS:
            m = pattern.search(clean)
            if m:
                target = m.group(1).strip() if m.lastindex and m.group(1) else "that"
                ack = ack_tpl.format(target)
                return TaskClassification(is_task=True, acknowledgement=ack, prefer_path="auto")

        return TaskClassification(is_task=False)

    async def dispatch_background(
        self,
        user_text: str,
        *,
        on_complete: Callable[[bool, str], Awaitable[None]] | None = None,
    ) -> None:
        """Dispatch a laptop/browser/research task without blocking the voice pipeline."""
        async def _runner() -> None:
            ok = False
            summary = ""
            try:
                resp = await self._client.post(
                    f"{self.core_url}/voice/command",
                    json={"transcript": user_text},
                )
                if resp.status_code == 200:
                    data = resp.json()
                    ok = bool(data.get("ok", True))
                    if data.get("requires_approval"):
                        summary = f"Confirmation needed: {data.get('approval_reason') or 'please approve in JARVIS.'}"
                    else:
                        summary = str(data.get("spoken_reply") or data.get("final_summary") or data.get("summary") or "").strip()
                else:
                    summary = f"JARVIS core returned status {resp.status_code}."
            except Exception as exc:
                logger.warning("JARVIS bridge dispatch failed: %s", exc)
                summary = "The desktop task service appears offline right now."

            if on_complete and summary:
                # Keep spoken announcement crisp
                spoken = summary.replace("\n", " ").strip()
                if len(spoken) > 260:
                    spoken = spoken[:257].rsplit(" ", 1)[0] + "..."
                await on_complete(ok, spoken)

        task = asyncio.create_task(_runner(), name="jarvis-bridge-dispatch")
        self._active_tasks.add(task)
        task.add_done_callback(self._active_tasks.discard)

    async def health(self) -> bool:
        try:
            r = await self._client.get(f"{self.app_url}/api/settings", timeout=1.5)
            return r.status_code < 500
        except Exception:
            return False

    async def close(self) -> None:
        for t in list(self._active_tasks):
            if not t.done():
                t.cancel()
        await self._client.aclose()
