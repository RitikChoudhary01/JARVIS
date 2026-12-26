"""Tests for sub-150ms barge-in interruption, ring-buffer flush, and stale audio rejection."""

from __future__ import annotations

import asyncio
import time

import pytest

from jarvis_voice.audio.playback import AudioPlaybackEngine
from jarvis_voice.pipeline.interruption_manager import InterruptionManager


@pytest.mark.asyncio
async def test_barge_in_flushes_playback_and_rejects_stale_generations() -> None:
    loop = asyncio.get_running_loop()
    playback = AudioPlaybackEngine(sample_rate=24000, blocksize=256)
    playback.start(loop, open_device=False)

    mgr = InterruptionManager(playback=playback)
    gen1, cancel1 = mgr.next_generation()

    # Enqueue 1 second of PCM16 audio for generation 1
    pcm = b"\x11\x01" * 24000
    assert playback.enqueue(pcm, gen1) is True
    assert playback.buffered_bytes() == len(pcm)

    # Simulate an active LLM/TTS worker task
    worker_cancelled = asyncio.Event()

    async def dummy_worker() -> None:
        try:
            await asyncio.sleep(10)
        except asyncio.CancelledError:
            worker_cancelled.set()
            raise

    task = asyncio.create_task(dummy_worker())
    mgr.register_task(task)
    await asyncio.sleep(0.01)

    # Trigger barge-in
    t_detect = time.perf_counter()
    res = mgr.trigger_barge_in(speech_detected_ts=t_detect)

    assert res.old_generation_id == gen1
    assert res.new_generation_id == gen1 + 1
    assert res.flush_ms < 10.0
    assert res.total_cancel_ms < 150.0
    assert cancel1.is_set()
    assert playback.buffered_bytes() == 0

    # Late chunk from old generation MUST be rejected
    assert playback.enqueue(b"\x22\x02" * 512, gen1) is False
    assert playback.buffered_bytes() == 0

    await asyncio.sleep(0.02)
    assert worker_cancelled.is_set()
    await playback.stop()


@pytest.mark.asyncio
async def test_live_pipeline_barge_in_via_vad_speech_frames() -> None:
    """Verify real Silero VAD speech frames interrupt active VoicePipeline playback in <150ms."""
    from jarvis_voice.app.config import VoiceEngineConfig
    from jarvis_voice.audio.capture import AudioFrame
    from jarvis_voice.pipeline.voice_pipeline import VoicePipeline
    from jarvis_voice.pipeline.turn_manager import VoicePipelineState
    import numpy as np

    cfg = VoiceEngineConfig.from_env()
    if not (cfg.llm_configured() and cfg.speech_configured()):
        pytest.skip("Azure credentials required")

    import azure.cognitiveservices.speech as speechsdk

    scfg = speechsdk.SpeechConfig(subscription=cfg.azure_speech_key, region=cfg.azure_speech_region)
    scfg.set_speech_synthesis_output_format(speechsdk.SpeechSynthesisOutputFormat.Raw16Khz16BitMonoPcm)
    synth = speechsdk.SpeechSynthesizer(speech_config=scfg, audio_config=None)
    interrupt_pcm = synth.speak_text_async("Stop, I changed my mind.").get().audio_data

    cfg.ws_port = 18852
    pipe = VoicePipeline(cfg, enable_audio_devices=True, enable_ws_server=False)
    await pipe.start()
    pipe.capture.set_muted(True)
    try:
        # Start a long spoken response asynchronously
        turn_task = asyncio.create_task(
            pipe.process_user_text("Tell me a four-sentence story about Mars exploration.")
        )

        # Wait until TTS actually starts playing audio
        deadline = time.perf_counter() + 8.0
        while time.perf_counter() < deadline:
            if pipe.turns.state == VoicePipelineState.SPEAKING and pipe.playback.is_playing:
                break
            await asyncio.sleep(0.02)
        assert pipe.turns.state == VoicePipelineState.SPEAKING

        # Inject barge-in speech frames via Silero VAD while JARVIS is speaking
        step = 512 * 2
        barge_triggered = False
        for i in range(0, len(interrupt_pcm), step):
            chunk = interrupt_pcm[i : i + step]
            if len(chunk) < step:
                chunk += b"\x00" * (step - len(chunk))
            arr = np.frombuffer(chunk, dtype=np.int16).astype(np.float32) * (1.0 / 32768.0)
            rms = float(np.sqrt(np.mean(arr * arr)))
            pipe._on_audio_frame(
                AudioFrame(pcm16=chunk, samples_f32=arr, sample_rate=16000, timestamp=time.perf_counter(), rms=rms)
            )
            if pipe.tracker._barge_ins_ms:
                barge_triggered = True
                break
            await asyncio.sleep(0.02)

        assert barge_triggered is True
        assert pipe.tracker._barge_ins_ms[-1] < 150.0
        assert pipe.playback.buffered_bytes() == 0
        await asyncio.wait_for(turn_task, timeout=3.0)
    finally:
        await pipe.stop()

