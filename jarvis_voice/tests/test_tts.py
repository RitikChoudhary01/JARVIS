"""Tests for Azure Neural TTS WebSocket V2 PCM streaming and cancellation."""

from __future__ import annotations

import asyncio

import pytest

from jarvis_voice.app.config import VoiceEngineConfig
from jarvis_voice.tts.azure_tts import AzureStreamingTTS


@pytest.mark.asyncio
async def test_azure_tts_websocket_pcm_streaming_and_cancel() -> None:
    cfg = VoiceEngineConfig.from_env()
    if not cfg.speech_configured():
        pytest.skip("Azure Speech not configured")

    chunks: list[tuple[bytes, int, float]] = []
    tts = AzureStreamingTTS(
        api_key=cfg.azure_speech_key,
        region=cfg.azure_speech_region,
        voice=cfg.tts_voice,
        sample_rate=24000,
    )
    loop = asyncio.get_running_loop()
    await tts.start(
        loop,
        on_audio_chunk=lambda pcm, gen, ts: chunks.append((pcm, gen, ts)),
        warmup=True,
    )
    assert tts.is_connected

    tts.set_active_generation(1)
    m1 = await tts.synthesize_phrase("Certainly, sir.", generation_id=1)
    assert m1.total_bytes > 4000
    assert any(gen == 1 for _, gen, _ in chunks)

    # Cancel immediately before/during synthesis
    tts.set_active_generation(2)
    task = asyncio.create_task(
        tts.synthesize_phrase(
            "This is a longer sentence intended to test immediate mid-synthesis cancellation.",
            generation_id=2,
        )
    )
    await asyncio.sleep(0.05)
    tts.cancel(3)
    await task

    count_after_cancel = len(chunks)
    await asyncio.sleep(0.15)
    # No generation-2 chunks may arrive once generation jumped to 3
    assert all(gen != 2 for _, gen, _ in chunks[count_after_cancel:])
    await tts.stop()
