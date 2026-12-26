# VOICE TEST PLAN — JARVIS Real-Time Voice Engine

**Document Status:** Phase B Test Plan v1.0  
**Test Directory:** `d:\DREAM PROJECT\jarvis_voice\tests\`  
**Runner:** `pytest` + `pytest-asyncio` (via `jarvis_voice\.venv`)

---

## 1. Test Matrix (14 Mandatory Verification Areas)

| # | Test File | Coverage | Verification Method |
|---|---|---|---|
| 1 | `test_vad.py` | Microphone capture availability, frame shape, Silero speech start/end, noise vs speech discrimination, pre-speech buffer, barge-in threshold boost | Real WASAPI device enumeration + real Silero ONNX inference on speech/noise WAV fixtures |
| 2 | `test_stt.py` | Streaming partial transcription (`recognizing`), final transcription (`recognized`), `en-IN` & Hinglish phrases, silence finalization latency, confidence gating | Real Azure Speech SDK streaming against synthesized/recorded 16 kHz PCM streams |
| 3 | `test_llm.py` | `gpt-4.1-mini` token streaming, persistent client reuse, incremental `TextStreamBuffer` phrase splitting, prompt context windowing, mid-stream cancellation | Real Azure OpenAI `gpt-4.1-mini` streaming + deterministic `TextStreamBuffer` unit tests |
| 4 | `test_tts.py` | Azure Neural TTS WebSocket V2 PCM streaming, first-byte latency, persistent synthesizer reuse, mid-synthesis cancellation, local Piper fallback | Real Azure Speech SDK WebSocket synthesis + Piper fallback test |
| 5 | `test_barge_in.py` | Immediate ring-buffer audio clear, stale generation-ID frame rejection, LLM & TTS task cancellation, multi-turn recovery, timing `<150 ms` | Real `AudioPlaybackEngine` + `InterruptionManager` + end-to-end mocked/live cancellation measurement |
| 6 | `test_latency.py` | `T0`–`T6` timestamp accuracy, overlap-aware `T6 - T0`, network disconnect recovery, simultaneous non-blocking task execution, long multi-sentence streaming, CPU/RAM (`psutil`), **100-trial cold vs warm benchmark** | Real pipeline benchmark harness running 100 trials (separated into cold & warm), reporting p50/p95/p99, failures, CPU%, RAM MB |

---

## 2. Benchmark Protocol (100 Trials)

To ensure reproducible, honest, non-synthetic measurements:
1. **Cold-Connection Trials (e.g., first 5 trials):** Freshly initialized `AzureStreamingSTT`, `AzureStreamingLLM`, and `AzureStreamingTTS` before warm keep-alive stabilizes. Reported separately.
2. **Warm-Connection Trials (100 representative trials):** Realistic user utterances spanning short greetings, conversational questions, Hinglish queries, and multi-sentence requests streamed into the full pipeline (`Silero VAD → Azure Streaming STT → Azure GPT-4.1 mini → TextStreamBuffer → Azure TTS WebSocket V2 → WASAPI Playback Buffer`).
3. **Metrics Exported (`jarvis_voice/logs/benchmark_100.json`):**
   - `T0`..`T6` per trial + stage deltas (`T1-T0`, `T2-T1`, `T3-T2`, `T4-T3`, `T5-T4`, `T6-T5`, `T6-T0`).
   - `p50`, `p95`, `p99`, `mean`, `min`, `max` for `T6 - T0`.
   - Failure count, recognition accuracy (WER / exact-match ratio on known reference utterances), CPU %, RSS memory MB.
4. **Live Hardware Sanity Check:** Separate live microphone capture + speaker playback verification on Windows WASAPI to verify `T6 - T5` real hardware audio callback timing and zero audio clicks/glitches.
