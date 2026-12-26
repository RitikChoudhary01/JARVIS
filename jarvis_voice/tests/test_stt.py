"""Tests for Azure Streaming STT (partials, finals, Indian English/Hinglish) and TranscriptManager."""

from __future__ import annotations

import asyncio
import time

import pytest

from jarvis_voice.app.config import VoiceEngineConfig
from jarvis_voice.stt.azure_stt import AzureStreamingSTT
from jarvis_voice.stt.transcript_manager import TranscriptState, normalize_transcript


def test_transcript_manager_confidence_and_stability() -> None:
    tm = TranscriptState()
    assert tm.update_partial("open") is True
    assert tm.update_partial("open chrome") is True
    assert tm.update_partial("open chrome") is True
    assert tm.stable_partial_count == 1
    assert tm.add_final("Open Chrome.", confidence=0.92) == "Open Chrome."
    assert tm.is_confident(0.5) is True
    assert normalize_transcript("Open Chrome!") == "open chrome"
    tm.clear()
    assert tm.combined_final() == ""


@pytest.mark.asyncio
async def test_azure_streaming_stt_partial_and_final() -> None:
    cfg = VoiceEngineConfig.from_env()
    if not cfg.speech_configured():
        pytest.skip("Azure Speech not configured")

    import azure.cognitiveservices.speech as speechsdk

    scfg = speechsdk.SpeechConfig(subscription=cfg.azure_speech_key, region=cfg.azure_speech_region)
    scfg.set_speech_synthesis_output_format(speechsdk.SpeechSynthesisOutputFormat.Raw16Khz16BitMonoPcm)
    synth = speechsdk.SpeechSynthesizer(speech_config=scfg, audio_config=None)
    pcm16 = synth.speak_text_async("Check the weather in New Delhi today.").get().audio_data

    partials: list[str] = []
    finals: list[tuple[str, float]] = []
    done = asyncio.Event()

    stt = AzureStreamingSTT(
        api_key=cfg.azure_speech_key,
        region=cfg.azure_speech_region,
        language="en-IN",
        segmentation_silence_ms=250,
    )
    loop = asyncio.get_running_loop()
    await stt.start(
        loop,
        on_partial=lambda txt, _ts: partials.append(txt),
        on_final=lambda txt, _ts, conf: (finals.append((txt, conf)), done.set()),
    )

    step = 640  # 20ms @ 16kHz
    for i in range(0, len(pcm16), step):
        stt.push_audio(pcm16[i : i + step])
        await asyncio.sleep(0.015)
    stt.push_silence(450)

    await asyncio.wait_for(done.wait(), timeout=8.0)
    await stt.stop()

    assert len(partials) >= 1
    assert len(finals) >= 1
    assert "delhi" in finals[0][0].lower()
