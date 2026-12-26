# VOICE IMPLEMENTATION PLAN — JARVIS Real-Time Voice Engine

**Document Status:** Phase B Plan v1.0  
**Target Directory:** `d:\DREAM PROJECT\jarvis_voice\`  
**Python Environment:** `d:\DREAM PROJECT\jarvis_voice\.venv` (Python 3.12.0, isolated from `device-agent\.venv`)

---

## Phase-by-Phase Execution Sequence

### Phase A — Project Audit (Completed)
- Audited `mini-services/voice/*`, `device-agent/agent_modules/audio_*.py`, `src/components/aria/live/*`, `src/core/orchestrator/*`, and `.env`.
- Verified active services (`:3000`, `:3001`, `:8844`), audio hardware (`WASAPI` 3 ms devices vs `MME` 90 ms devices), and Azure Foundry `southeastasia` Speech + `gpt-4.1-mini` availability.

### Phase B — Technical Design (Current)
- Author `VOICE_ARCHITECTURE.md`, `VOICE_IMPLEMENTATION_PLAN.md`, `VOICE_LATENCY_BUDGET.md`, and `VOICE_TEST_PLAN.md`.

### Phase C — Minimal Working Engine
1. Create `jarvis_voice/` package layout, `config.py`, `requirements.txt`, `.env.example`, `README.md`.
2. Implement WASAPI `sounddevice` `AudioCaptureEngine` (16 kHz mono frames) and `AudioPlaybackEngine` (24 kHz mono PCM ring buffer with `T6` playback callback instrumentation).
3. Implement `SileroVADDetector` using Pipecat's `SileroVADAnalyzer` ONNX model with configurable thresholds and pre-speech padding.
4. Implement `AzureStreamingSTT` (continuous `PushAudioInputStream` + interim/final callbacks) and `TranscriptManager`.
5. Implement `AzureStreamingLLM` (`gpt-4.1-mini` warm `AsyncOpenAI`/`httpx` streaming) + `TextStreamBuffer` (clause/sentence boundary detection).
6. Implement `AzureStreamingTTS` (persistent WebSocket V2 `SpeechSynthesizer` with `Raw24Khz16BitMonoPcm` + `PushAudioOutputStreamCallback` + Piper fallback).
7. Wire end-to-end `VoicePipeline` + `TurnManager` and verify live voice turn end-to-end.

### Phase D — Optimization & Instrumentation
1. Implement `LatencyTracker` (`T0`–`T6` + stage deltas + overlap accounting) and `PerformanceLogger` (JSONL + p50/p95/p99 + `psutil` CPU/RAM).
2. Tune Silero VAD `stop_secs` / `start_secs` / `confidence`, Azure `Speech_SegmentationSilenceTimeoutMs`, and `TextStreamBuffer` first-clause threshold.
3. Pre-warm LLM HTTP connection pool + Azure TTS WebSocket + Azure STT stream on startup, and maintain periodic keep-alive.
4. Evaluate speculative LLM pre-warming / safe transcript finalization overlap without ever speaking incomplete-command answers.

### Phase E — Barge-In & Interruption
1. Implement `InterruptionManager` with monotonic `generation_id` epochs.
2. On barge-in detection during `SPEAKING` / `THINKING`:
   - Flush playback ring buffer synchronously in `<5 ms`.
   - Cancel active `asyncio.Task` for LLM stream.
   - Call `stop_speaking_async()` on Azure TTS synthesizer and drop any stale chunks whose `generation_id != current_generation_id`.
3. Measure exact cancellation latency from speech-start detection to playback silence (`<=150 ms` target).

### Phase F — JARVIS Integration
1. Build `websocket_server.py` (`ws://127.0.0.1:8845/ws` + `/health`) for UI/desktop state streaming and text/settings/interrupt control.
2. Build `jarvis_bridge.py` to classify/handoff task intents (`TASK` vs `CHAT`) to JARVIS (`:3000/api/jarvis/dispatch` and `:8844/ws`) asynchronously without blocking audio I/O, speaking concise result summaries when tasks finish.

### Phase G — Final Validation & 100-Trial Benchmark
1. Implement and run unit + integration tests (`tests/test_vad.py`, `test_stt.py`, `test_llm.py`, `test_tts.py`, `test_barge_in.py`, `test_latency.py`).
2. Execute 100 representative end-of-speech-to-first-audio benchmark trials (separating cold-connection vs warm-connection trials, measuring actual `T0`–`T6`, p50, p95, p99, CPU, RAM).
3. Produce the final engineering validation report with honest pass/fail results against every target.
