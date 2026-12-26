"""100-Trial End-of-Speech to First-Audible-Audio Real Benchmark Harness.

Generates realistic spoken 16kHz PCM utterances (pre-synthesized once before the benchmark loop),
streams them at real-time 32ms frame pacing through:
  SileroVADDetector -> AzureStreamingSTT -> AzureStreamingLLM (GPT-4.1 mini) ->
  TextStreamBuffer -> AzureStreamingTTS (WebSocket V2) -> AudioPlaybackEngine (WASAPI/callback)

Measures exact T0..T6 per trial, separates Cold vs Warm trials, computes p50/p95/p99,
CPU/RAM usage, failure rate, and writes results to jarvis_voice/logs/benchmark_100.json.
"""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import sys
import time

import azure.cognitiveservices.speech as speechsdk
import numpy as np

from jarvis_voice.app.config import VoiceEngineConfig
from jarvis_voice.audio.capture import AudioFrame
from jarvis_voice.monitoring.latency_tracker import LatencyTracker, TurnTrace
from jarvis_voice.pipeline.voice_pipeline import VoicePipeline

SAMPLE_PROMPTS = [
    "What time is it in Tokyo?",
    "Say hello in three words.",
    "What is the capital of Japan?",
    "Give me a quick motivational quote.",
    "How many planets are in our solar system?",
    "Tell me one fun fact about lightning.",
    "Who invented the World Wide Web?",
    "What is the boiling point of water?",
    "Explain gravity in one short sentence.",
    "How are you doing today, Jarvis?",
]


def build_speech_fixtures(cfg: VoiceEngineConfig, prompts: list[str]) -> list[tuple[str, bytes]]:
    """Pre-synthesize 16kHz PCM16 audio for each prompt once so benchmark measures real pipeline turns."""
    scfg = speechsdk.SpeechConfig(subscription=cfg.azure_speech_key, region=cfg.azure_speech_region)
    scfg.speech_synthesis_voice_name = "en-IN-PrabhatNeural"
    scfg.set_speech_synthesis_output_format(speechsdk.SpeechSynthesisOutputFormat.Raw16Khz16BitMonoPcm)
    synth = speechsdk.SpeechSynthesizer(speech_config=scfg, audio_config=None)
    fixtures: list[tuple[str, bytes]] = []
    for p in prompts:
        res = synth.speak_text_async(p).get()
        if res.reason == speechsdk.ResultReason.SynthesizingAudioCompleted and res.audio_data:
            fixtures.append((p, res.audio_data))
    return fixtures


async def run_one_trial(
    pipe: VoicePipeline,
    prompt: str,
    pcm16: bytes,
    *,
    is_cold: bool,
    realtime_pacing: bool = True,
) -> TurnTrace:
    pipe.vad.reset()
    pipe._transcript.clear()
    before_count = len(pipe.tracker.traces)

    step = 512 * 2  # 32ms @ 16kHz
    for i in range(0, len(pcm16), step):
        chunk = pcm16[i : i + step]
        if len(chunk) < step:
            chunk += b"\x00" * (step - len(chunk))
        arr = np.frombuffer(chunk, dtype=np.int16).astype(np.float32) * (1.0 / 32768.0)
        rms = float(np.sqrt(np.mean(arr * arr)))
        pipe._on_audio_frame(
            AudioFrame(pcm16=chunk, samples_f32=arr, sample_rate=16000, timestamp=time.perf_counter(), rms=rms)
        )
        if realtime_pacing:
            await asyncio.sleep(0.025)

    # Trailing silence frames to trigger Silero VAD SPEECH_END (stop_secs=0.24s => 8 frames = 256ms)
    zero = b"\x00" * step
    zarr = np.zeros(512, dtype=np.float32)
    for _ in range(12):
        pipe._on_audio_frame(
            AudioFrame(pcm16=zero, samples_f32=zarr, sample_rate=16000, timestamp=time.perf_counter(), rms=0.0)
        )
        await asyncio.sleep(0.025)

    # Wait for T6 first audible playback (or failure) up to 10s
    deadline = time.perf_counter() + 10.0
    while time.perf_counter() < deadline:
        if len(pipe.tracker.traces) > before_count:
            break
        await asyncio.sleep(0.02)

    # Wait for playback buffer AND turn state to return to LISTENING before next trial
    drain_deadline = time.perf_counter() + 6.0
    while time.perf_counter() < drain_deadline:
        if not pipe.playback.is_playing and pipe.turns.state.value == "LISTENING":
            break
        await asyncio.sleep(0.04)
    await asyncio.sleep(0.1)

    if len(pipe.tracker.traces) > before_count:
        trace = pipe.tracker.traces[-1]
        trace.is_cold = is_cold
        return trace

    failed = TurnTrace(
        turn_id=f"missed-{before_count + 1}",
        generation_id=pipe.interruption.generation_id,
        is_cold=is_cold,
        user_text=prompt,
        failed=True,
        error="Timed out waiting for T6 first audible playback",
    )
    pipe.tracker.record(failed)
    return failed


async def run_benchmark(*, cold_trials: int = 3, warm_trials: int = 100) -> dict:
    cfg = VoiceEngineConfig.from_env()
    if not (cfg.llm_configured() and cfg.speech_configured()):
        raise RuntimeError("Azure credentials required to run live 100-trial benchmark.")

    fixtures = build_speech_fixtures(cfg, SAMPLE_PROMPTS)
    if not fixtures:
        raise RuntimeError("Failed to prepare speech audio fixtures.")

    # 1. Cold trials (fresh pipeline without pre-warming or first turn right on boot)
    cold_tracker = LatencyTracker()
    for c_idx in range(cold_trials):
        cfg_cold = VoiceEngineConfig.from_env()
        cfg_cold.ws_port = 18846 + c_idx
        pipe_cold = VoicePipeline(cfg_cold, enable_audio_devices=True, enable_ws_server=False)
        await pipe_cold.start()
        pipe_cold.capture.set_muted(True)
        prompt, pcm = fixtures[c_idx % len(fixtures)]
        tr = await run_one_trial(pipe_cold, prompt, pcm, is_cold=True)
        cold_tracker.record(tr)
        print(
            f"[COLD {c_idx+1}/{cold_trials}] e2e={tr.total_e2e_ms()}ms "
            f"(vad={tr.endpoint_detection_ms()} asr={tr.asr_finalization_ms()} "
            f"llm={tr.llm_first_token_ms()} tts={tr.tts_first_audio_ms()} play={tr.playback_buffer_ms()})",
            flush=True,
        )
        await pipe_cold.stop()

    # 2. Warm trials (100 representative turns on persistent warm pipeline)
    cfg.ws_port = 18850
    pipe = VoicePipeline(cfg, enable_audio_devices=True, enable_ws_server=False)
    await pipe.start()
    pipe.capture.set_muted(True)

    # Clear history every 8 turns so context remains concise and realistic
    cpu_samples: list[float] = []
    ram_samples: list[float] = []
    exact_transcript_hits = 0

    try:
        for idx in range(warm_trials):
            if idx % 8 == 0:
                pipe.llm.clear_history()
            prompt, pcm = fixtures[idx % len(fixtures)]
            tr = await run_one_trial(pipe, prompt, pcm, is_cold=False)
            res = pipe.perf_logger.sample_resources()
            cpu_samples.append(res["cpu_percent"])
            ram_samples.append(res["rss_mb"])

            # Check recognition accuracy (at least 60% word overlap)
            ref_words = set(prompt.lower().strip("?.").split())
            hyp_words = set(tr.user_text.lower().strip("?.").split())
            if ref_words and len(ref_words & hyp_words) / len(ref_words) >= 0.6:
                exact_transcript_hits += 1

            print(
                f"[WARM {idx+1:03d}/{warm_trials}] e2e={tr.total_e2e_ms()}ms "
                f"vad={tr.endpoint_detection_ms()} asr={tr.asr_finalization_ms()} "
                f"llm={tr.llm_first_token_ms()} tts={tr.tts_first_audio_ms()} "
                f"play={tr.playback_buffer_ms()} spec={tr.speculative_hit} err={tr.error}",
                flush=True,
            )

        warm_summary = pipe.tracker.summary(include_cold=False)

        # 3. Barge-in cancellation trials (5 trials interrupting active speech)
        barge_pcm = fixtures[0][1]
        for b_idx in range(5):
            pipe.vad.reset()
            turn_task = asyncio.create_task(
                pipe.process_user_text("Explain the history of computing in four short sentences.")
            )
            dl = time.perf_counter() + 8.0
            while time.perf_counter() < dl:
                if pipe.turns.state.value == "SPEAKING" and pipe.playback.is_playing:
                    break
                await asyncio.sleep(0.02)
            step = 512 * 2
            before_b = len(pipe.tracker._barge_ins_ms)
            for off in range(0, len(barge_pcm), step):
                chunk = barge_pcm[off : off + step]
                if len(chunk) < step:
                    chunk += b"\x00" * (step - len(chunk))
                arr = np.frombuffer(chunk, dtype=np.int16).astype(np.float32) * (1.0 / 32768.0)
                rms = float(np.sqrt(np.mean(arr * arr)))
                pipe._on_audio_frame(
                    AudioFrame(pcm16=chunk, samples_f32=arr, sample_rate=16000, timestamp=time.perf_counter(), rms=rms)
                )
                if len(pipe.tracker._barge_ins_ms) > before_b:
                    break
                await asyncio.sleep(0.02)
            try:
                await asyncio.wait_for(turn_task, timeout=2.5)
            except asyncio.TimeoutError:
                pass
            await asyncio.sleep(0.15)
        warm_summary = pipe.tracker.summary(include_cold=False)
    finally:
        await pipe.stop()

    cold_summary = cold_tracker.summary(include_cold=True)
    report = {
        "cold": cold_summary,
        "warm": warm_summary,
        "recognition_accuracy_pct": round((exact_transcript_hits / max(1, warm_trials)) * 100.0, 2),
        "resources": {
            "avg_cpu_percent": round(sum(cpu_samples) / max(1, len(cpu_samples)), 2),
            "avg_rss_mb": round(sum(ram_samples) / max(1, len(ram_samples)), 2),
            "max_rss_mb": round(max(ram_samples) if ram_samples else 0.0, 2),
        },
        "warm_trials_detail": [t.to_dict() for t in pipe.tracker.traces if not t.is_cold],
        "cold_trials_detail": [t.to_dict() for t in cold_tracker.traces],
    }

    out_path = cfg.log_dir / "benchmark_100.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"\nSaved full benchmark report to {out_path}")
    print("COLD SUMMARY:", json.dumps(cold_summary, indent=2))
    print("WARM SUMMARY:", json.dumps(warm_summary, indent=2))
    print("ACCURACY & RESOURCES:", json.dumps({"recognition_accuracy_pct": report["recognition_accuracy_pct"], **report["resources"]}, indent=2))
    return report


if __name__ == "__main__":
    cold_n = int(os.getenv("JARVIS_BENCH_COLD", "3"))
    warm_n = int(os.getenv("JARVIS_BENCH_WARM", "100"))
    asyncio.run(run_benchmark(cold_trials=cold_n, warm_trials=warm_n))
