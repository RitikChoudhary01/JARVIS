"""Integration & reliability tests for VoicePipeline: multi-turn, long response, non-blocking task, WS, mic capture, and network recovery."""

from __future__ import annotations

import asyncio
import json
import time

import numpy as np
import pytest
import websockets

from jarvis_voice.app.config import VoiceEngineConfig
from jarvis_voice.audio.capture import AudioCaptureEngine, AudioFrame
from jarvis_voice.integration.jarvis_bridge import JarvisBridge
from jarvis_voice.monitoring.latency_tracker import LatencyTracker, TurnTrace, percentile
from jarvis_voice.pipeline.voice_pipeline import VoicePipeline


def test_latency_tracker_percentiles_and_overlap() -> None:
    tracker = LatencyTracker()
    for i in range(10):
        t0 = 100.0 + i
        tracker.record(
            TurnTrace(
                turn_id=f"t-{i}",
                generation_id=i + 1,
                is_cold=(i == 0),
                t0_last_speech=t0,
                t1_vad_endpoint=t0 + 0.22,
                t2_asr_final=t0 + 0.30,
                t3_llm_first_token=t0 + 0.70,
                t4_first_phrase=t0 + 0.76,
                t5_tts_first_byte=t0 + 0.91,
                t6_first_audible=t0 + 0.93,
            )
        )
    warm = tracker.summary(include_cold=False)
    assert warm["successful_trials"] == 9
    assert warm["e2e_ms"]["p50"] == 930.0
    assert percentile([10.0, 20.0, 30.0, 40.0], 50) == 25.0


@pytest.mark.asyncio
async def test_live_wasapi_microphone_capture_delivers_frames() -> None:
    loop = asyncio.get_running_loop()
    cap = AudioCaptureEngine(sample_rate=16000, frame_samples=512, prefer_wasapi=True)
    frames: list[AudioFrame] = []
    sel = cap.start(loop, frames.append)
    assert "WASAPI" in sel.hostapi_name
    await asyncio.sleep(0.25)
    await cap.stop()
    assert len(frames) >= 3
    assert all(len(f.pcm16) == 512 * 2 for f in frames)


@pytest.mark.asyncio
async def test_pipeline_multi_turn_long_response_ws_and_nonblocking_task() -> None:
    cfg = VoiceEngineConfig.from_env()
    if not (cfg.llm_configured() and cfg.speech_configured()):
        pytest.skip("Azure OpenAI/Speech not configured")

    cfg.ws_port = 18845
    pipe = VoicePipeline(cfg, enable_audio_devices=True, enable_ws_server=True)
    # Mute physical mic so ambient room sound does not interfere with deterministic turns
    await pipe.start()
    pipe.capture.set_muted(True)

    try:
        # 1. Verify WebSocket server broadcasts & accepts health query
        async with websockets.connect(f"ws://{cfg.ws_host}:{cfg.ws_port}") as ws:
            hello = json.loads(await asyncio.wait_for(ws.recv(), timeout=3.0))
            assert hello["event"] == "voice.connected"
            await ws.send(json.dumps({"command": "health"}))
            health = json.loads(await asyncio.wait_for(ws.recv(), timeout=3.0))
            assert health["event"] == "voice.health"
            assert health["ttsConnected"] is True
            assert health["sttConnected"] is True

        # 2. Conversational Turn 1 + Turn 2 (memory continuity) + Long response (multi-sentence TTS)
        tr1 = await pipe.process_user_text("My favorite color is cobalt blue. Acknowledge briefly.")
        assert not tr1.failed
        assert tr1.t5_tts_first_byte is not None
        assert tr1.t6_first_audible is not None

        tr2 = await pipe.process_user_text("What is my favorite color, and explain why the sky looks blue in three short sentences?")
        assert not tr2.failed
        assert "cobalt" in tr2.assistant_text.lower() or "blue" in tr2.assistant_text.lower()
        assert tr2.t6_first_audible is not None

        # 3. Simultaneous non-blocking Task Execution Channel
        t_start = time.perf_counter()
        cls = JarvisBridge.classify("Research the best open-source speech-to-speech systems on Perplexity")
        assert cls.is_task is True
        tr_task = await pipe.process_user_text("Research the best open-source speech-to-speech systems")
        ack_ms = (time.perf_counter() - t_start) * 1000.0
        assert ack_ms < 2500.0  # Immediate acknowledgement without waiting for full research
        assert tr_task.assistant_text

        # 4. CPU/RAM resource check
        res = pipe.perf_logger.sample_resources()
        assert res["rss_mb"] < 900.0
    finally:
        await pipe.stop()


@pytest.mark.asyncio
async def test_tts_piper_offline_fallback_on_network_failure() -> None:
    """Verify local Piper fallback synthesizes audio cleanly if Azure Speech is unreachable."""
    from pathlib import Path
    import os
    from jarvis_voice.tts.azure_tts import AzureStreamingTTS

    model = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "JARVIS" / "voices" / "en_GB-alan-medium.onnx"
    if not model.is_file():
        pytest.skip("Offline Piper voice model not present")

    chunks: list[bytes] = []
    tts = AzureStreamingTTS(
        api_key="invalid-key",
        region="invalid-region",
        sample_rate=24000,
        enable_piper_fallback=True,
    )
    tts._loop = asyncio.get_running_loop()
    tts._on_audio_chunk = lambda pcm, _gen, _ts: chunks.append(pcm)
    tts.set_active_generation(1)
    # Trigger Piper fallback directly (simulating Azure Speech connection failure)
    from jarvis_voice.tts.azure_tts import TtsSynthesisMetrics

    metrics = TtsSynthesisMetrics(generation_id=1)
    await tts._piper_fallback("Systems are online, sir.", generation_id=1, metrics=metrics)
    assert metrics.used_fallback is True
    assert metrics.total_bytes > 8000
    assert len(chunks) == 1

