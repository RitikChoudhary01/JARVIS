"""Tests for Azure GPT-4.1 mini streaming, cancellation, and TextStreamBuffer."""

from __future__ import annotations

import asyncio

import pytest

from jarvis_voice.app.config import VoiceEngineConfig
from jarvis_voice.llm.azure_llm import AzureStreamingLLM
from jarvis_voice.llm.text_stream import TextStreamBuffer, clean_for_speech


def test_text_stream_buffer_incremental_phrases() -> None:
    buf = TextStreamBuffer(first_chunk_min_chars=8, first_clause_min_chars=20, next_chunk_min_chars=18)
    emitted: list[str] = []
    for tok in ["Certainly, ", "sir. ", "I am ", "**opening** ", "Chrome now, ", "please hold on."]:
        emitted.extend(buf.push(tok))
    emitted.extend(buf.flush())

    assert len(emitted) >= 2
    assert emitted[0] == "Certainly, sir."
    assert "**" not in " ".join(emitted)
    assert clean_for_speech("Check [docs](https://example.com) `ok`") == "Check docs ok"


@pytest.mark.asyncio
async def test_azure_llm_streaming_and_cancellation() -> None:
    cfg = VoiceEngineConfig.from_env()
    if not cfg.llm_configured():
        pytest.skip("Azure OpenAI not configured")

    llm = AzureStreamingLLM(
        base_url=cfg.openai_base_v1(),
        api_key=cfg.azure_openai_api_key,
        model=cfg.azure_openai_deployment,
        max_tokens=60,
    )
    await llm.warmup()
    assert llm.is_warmed

    tokens: list[str] = []
    res = await llm.stream_completion(
        "Reply in one short sentence: what is 2 plus 2?",
        on_token=lambda tok, _ts: tokens.append(tok),
    )
    assert res.error is None
    assert res.first_token_ts is not None
    assert len(tokens) >= 1
    assert "4" in res.text or "four" in res.text.lower()

    # Verify cancellation stops stream early
    cancel = asyncio.Event()
    cancel_tokens: list[str] = []

    def _cancel_after_two(tok: str, _ts: float) -> None:
        cancel_tokens.append(tok)
        if len(cancel_tokens) >= 2:
            cancel.set()

    res2 = await llm.stream_completion(
        "Count slowly from one to fifty in words.",
        on_token=_cancel_after_two,
        cancel_event=cancel,
    )
    assert res2.cancelled is True
    assert len(cancel_tokens) <= 4
    await llm.close()
