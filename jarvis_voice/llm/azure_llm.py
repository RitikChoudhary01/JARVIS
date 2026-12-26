"""Persistent streaming Azure GPT-4.1 mini client with safe cancellation."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import logging
import time
from typing import Awaitable, Callable

import httpx
from openai import AsyncOpenAI

logger = logging.getLogger("jarvis_voice.llm.azure")

DEFAULT_VOICE_SYSTEM_PROMPT = (
    "You are JARVIS — Tony Stark's calm, razor-sharp, subtly witty British AI operating system on Windows 11. "
    "Address the user gracefully as Sir (or crisp 'Ji Sir' in Romanized Hinglish matching their language). "
    "Speak naturally in 1 to 2 tight spoken sentences with zero markdown, bullets, or emojis. "
    "Never use generic customer-service filler — lead with poise, competence, and direct answers."
)


@dataclass
class LlmStreamResult:
    text: str
    first_token_ts: float | None
    completed_ts: float
    cancelled: bool = False
    error: str | None = None


class AzureStreamingLLM:
    """Streaming GPT-4.1 mini client reusing persistent keep-alive HTTP connections."""

    def __init__(
        self,
        *,
        base_url: str,
        api_key: str,
        model: str = "gpt-4.1-mini",
        system_prompt: str = DEFAULT_VOICE_SYSTEM_PROMPT,
        max_tokens: int = 140,
        temperature: float = 0.5,
        history_turns: int = 8,
        timeout_s: float = 12.0,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.model = model
        self.system_prompt = system_prompt
        self.max_tokens = max_tokens
        self.temperature = temperature
        self.history_turns = history_turns
        self.timeout_s = timeout_s

        self._http_client = httpx.AsyncClient(
            timeout=httpx.Timeout(timeout_s, connect=5.0),
            limits=httpx.Limits(max_keepalive_connections=8, max_connections=16, keepalive_expiry=90.0),
        )
        self._client = AsyncOpenAI(
            api_key=self.api_key,
            base_url=self.base_url,
            default_headers={"api-key": self.api_key},
            http_client=self._http_client,
            max_retries=1,
        )
        self._history: list[dict[str, str]] = []
        self._warmed = False

    @property
    def is_warmed(self) -> bool:
        return self._warmed

    @property
    def history(self) -> list[dict[str, str]]:
        return list(self._history)

    def append_turn(self, user_text: str, assistant_text: str) -> None:
        if user_text:
            self._history.append({"role": "user", "content": user_text})
        if assistant_text:
            self._history.append({"role": "assistant", "content": assistant_text})
        max_msgs = self.history_turns * 2
        if len(self._history) > max_msgs:
            self._history = self._history[-max_msgs:]

    def clear_history(self) -> None:
        self._history.clear()

    async def warmup(self) -> float:
        """Open and warm the TLS + HTTP keep-alive connection pool to Azure."""
        if not self.base_url or not self.api_key:
            return 0.0
        t0 = time.perf_counter()
        try:
            resp = await self._client.chat.completions.create(
                model=self.model,
                messages=[{"role": "user", "content": "hi"}],
                max_tokens=1,
                stream=False,
            )
            _ = resp.choices
            self._warmed = True
        except Exception as exc:
            logger.warning("LLM warmup failed (non-fatal): %s", exc)
        return (time.perf_counter() - t0) * 1000.0

    def build_messages(self, user_text: str, *, extra_context: str = "") -> list[dict[str, str]]:
        sys_msg = self.system_prompt
        if extra_context:
            sys_msg = f"{sys_msg}\nContext: {extra_context}"
        msgs: list[dict[str, str]] = [{"role": "system", "content": sys_msg}]
        msgs.extend(self._history[-(self.history_turns * 2) :])
        msgs.append({"role": "user", "content": user_text})
        return msgs

    async def stream_completion(
        self,
        user_text: str,
        *,
        on_token: Callable[[str, float], Awaitable[None] | None],
        cancel_event: asyncio.Event | None = None,
        extra_context: str = "",
        max_tokens: int | None = None,
    ) -> LlmStreamResult:
        """Stream tokens from GPT-4.1 mini; aborts immediately if cancel_event is set."""
        messages = self.build_messages(user_text, extra_context=extra_context)
        chunks: list[str] = []
        first_token_ts: float | None = None
        cancelled = False

        try:
            stream = await self._client.chat.completions.create(
                model=self.model,
                messages=messages,  # type: ignore[arg-type]
                max_tokens=max_tokens or self.max_tokens,
                temperature=self.temperature,
                stream=True,
            )
            try:
                async for event in stream:
                    if cancel_event is not None and cancel_event.is_set():
                        cancelled = True
                        break
                    choices = getattr(event, "choices", None)
                    if not choices:
                        continue
                    delta = getattr(choices[0], "delta", None)
                    token = getattr(delta, "content", None) if delta else None
                    if token:
                        now = time.perf_counter()
                        if first_token_ts is None:
                            first_token_ts = now
                        chunks.append(token)
                        res = on_token(token, now)
                        if asyncio.iscoroutine(res):
                            await res
            finally:
                await stream.close()
        except asyncio.CancelledError:
            cancelled = True
            raise
        except Exception as exc:
            return LlmStreamResult(
                text="".join(chunks),
                first_token_ts=first_token_ts,
                completed_ts=time.perf_counter(),
                cancelled=cancelled,
                error=str(exc),
            )

        return LlmStreamResult(
            text="".join(chunks).strip(),
            first_token_ts=first_token_ts,
            completed_ts=time.perf_counter(),
            cancelled=cancelled,
        )

    async def close(self) -> None:
        await self._http_client.aclose()
