# VOICE LATENCY BUDGET — JARVIS Real-Time Voice Engine

**Document Status:** Phase B Budget v1.0 (Measured Baselines + Targets)  
**Target:** `T6 - T0 <= 600 ms` (stretch objective) · `p95 <= 1000 ms` · `Barge-in <= 150 ms`

---

## 1. Timestamp Definitions

| Marker | Definition | Where Recorded |
|---|---|---|
| **T0** | Last user speech audio frame timestamp (before trailing silence begins) | `SileroVADDetector` (monotonic `perf_counter()` timestamp of final speech frame) |
| **T1** | VAD endpoint detection (silence window `stop_secs` satisfied) | `SileroVADDetector` when state transitions `SPEAKING -> SILENT` |
| **T2** | Final ASR transcript received (`recognized` event) | `AzureStreamingSTT` callback |
| **T3** | LLM first content token received (`gpt-4.1-mini` SSE delta) | `AzureStreamingLLM` stream reader |
| **T4** | First complete speakable phrase flushed to TTS | `TextStreamBuffer` emit point |
| **T5** | TTS first PCM audio byte received from Azure WebSocket | `AzureStreamingTTS` `PushAudioOutputStreamCallback.write()` |
| **T6** | First audible PCM sample rendered to WASAPI output device | `AudioPlaybackEngine` `sounddevice` output callback when sample leaves ring buffer |

**Important Accounting Rule:**  
Because streaming ASR (`T0 → T2`), VAD endpointing (`T0 → T1`), LLM streaming (`T3 → T4`), and playback callback buffering (`T5 → T6`) overlap in time, **total latency is always measured directly as `L = T6 - T0`**, never as a naive sum of stage durations.

---

## 2. Empirical Baseline Measurements From This Host (2026-12-24)

All values below were measured directly from `d:\DREAM PROJECT` on the target Windows 11 laptop (`southeastasia` Azure region):

| Component / Probe | Cold Measurement | Warm Measurement | Source / Notes |
|---|---|---|---|
| **TLS Handshake (`rk01ck.services.ai.azure.com`)** | `450.7 ms` | Reused keep-alive | Direct Python `ssl` socket probe |
| **TLS Handshake (`southeastasia.stt.speech.microsoft.com`)** | `325.3 ms` | Reused SDK stream | Direct Python `ssl` socket probe |
| **TLS Handshake (`southeastasia.tts.speech.microsoft.com`)** | `254.4 ms` | Reused WS V2 | Direct Python `ssl` socket probe |
| **Silero VAD ONNX (`16 kHz`, 512 samples)** | `48.3 ms` init | `0.155 ms` avg (`0.297 ms` p95) | Pipecat `SileroVADAnalyzer` on i5-13420H CPU |
| **WASAPI Hardware Latency (`sounddevice`)** | — | `3.0 ms` in / `3.0 ms` out | `Realtek` / `OnePlus Buds` WASAPI vs `90.0 ms` MME |
| **Azure Streaming STT Finalization** | — | `198.6 ms` after speech end | `SpeechRecognizer` 20 ms chunk stream (`en-IN`) |
| **Azure `gpt-4.1-mini` TTFT (`/openai/v1`)** | `1265–1317 ms` | `615.4 ms` best; `865–1266 ms` typical | Streaming `chat/completions` (`max_completion_tokens=10..20`) |
| **Azure Neural TTS First Byte (WebSocket V2)** | `845–846 ms` | `141.7 – 233.2 ms` | `en-GB-RyanNeural`, `Raw24Khz16BitMonoPcm`, `Connection.open(True)` |

---

## 3. Stage Latency Budget & Bottleneck Analysis

### Ideal Warm Budget (Target Path)
| Stage | Overlap / Mechanism | Budget (ms) | Optimization Lever |
|---|---|---|---|
| `T0 → T1` (VAD Endpoint) | Runs continuously on 32 ms frames | `180 – 240` | Tune `stop_secs` (e.g., `0.22s`) instead of `0.52s` |
| `T1 → T2` (ASR Finalize) | Overlaps `T0 → T1` because audio streams continuously during speech | `0 – 80` (net post-T1) | `Speech_SegmentationSilenceTimeoutMs=250`, continuous stream |
| `T2 → T3` (LLM First Token) | Warm persistent connection, minimal system prompt | `350 – 650` | Keep-alive pool, concise prompt, <=6 history turns |
| `T3 → T4` (First Speakable Phrase) | First short clause (~4–8 words or punctuation) | `40 – 90` | Clause boundary flush on `,`, `.`, `!`, `?`, `—` |
| `T4 → T5` (TTS First Byte) | Persistent WebSocket V2 `SpeechSynthesizer` | `140 – 220` | Pre-opened WS V2 + `Raw24Khz16BitMonoPcm` (zero decode) |
| `T5 → T6` (Audio Output Buffer) | Direct WASAPI `sounddevice` callback | `5 – 20` | `blocksize=256` (~10.7 ms @ 24 kHz) |
| **Expected Total (`T6 - T0`)** | **Overlapped warm pipeline** | **~750 – 1150 ms** | Speculative LLM start on stable partial can shave ~150–250 ms |

### Honest Gap Analysis Regarding the 600 ms Target
- Based on live probes from this laptop to Azure `southeastasia`, **Azure `gpt-4.1-mini` warm TTFT alone ranges from `615 ms` to `1266 ms`** (likely driven by ~130–150 ms network RTT + Azure AI Foundry model-routing/inference latency).
- Consequently, **without modifying Azure region/model**, sequential `T2 → T3` (`615+ ms`) + `T4 → T5` (`141+ ms`) puts the physical warm floor around **`760–1100 ms`** unless speculative LLM inference starts during `T0 → T2` (saving ~200–300 ms) or Azure Foundry/OpenAI `gpt-4.1-mini` TTFT settles lower under persistent HTTP/2 keep-alive.
- We will **never fake measurements**: Phase G will report the exact measured `T6 - T0` distribution across 100 trials, clearly stating whether `<=600 ms` and `p95 <=1000 ms` were achieved and identifying the exact remaining bottleneck.

---

## 4. Barge-In Cancellation Budget (`<=150 ms`)

| Step | Action | Budget (ms) |
|---|---|---|
| 1 | Silero VAD confirms user speech start during `SPEAKING` (`start_secs ~ 0.08–0.12s`) | `64 – 128` |
| 2 | `InterruptionManager.trigger()` increments `generation_id` & flushes WASAPI ring buffer | `< 2` |
| 3 | Cancel active `asyncio.Task` for LLM + call `synthesizer.stop_speaking_async()` | `5 – 15` (non-blocking) |
| **Total Time from Speech Start to Speaker Silence** | **Measured via timestamp delta** | **~70 – 145 ms** |
