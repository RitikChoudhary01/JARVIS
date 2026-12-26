# VOICE ARCHITECTURE — JARVIS Real-Time Voice Engine

**Document Status:** Phase B Design v1.0  
**Target Workspace:** `d:\DREAM PROJECT\jarvis_voice\`  
**Verified Host:** Windows 11 · Intel Core i5-13420H · NVIDIA RTX 3050 6GB · 16GB RAM · Python 3.12.0  

---

## 1. Phase A Audit Summary (Current JARVIS Voice Baseline)

Inspection of `d:\DREAM PROJECT` established the exact current voice topology and its latency bottlenecks:

| Layer | Current Implementation | Observed Bottleneck |
|---|---|---|
| **Mic & VAD** | Browser `@ricky0123/vad-web` (`public/vad/silero_vad_legacy.onnx`) in `src/components/aria/live/use-aria-live.ts` | Buffers entire utterance until `endSilenceMs = 520 ms`, encodes full WAV, base64-encodes, and sends over Socket.IO. No streaming ASR. |
| **Voice Gateway** | `mini-services/voice/index.ts` (Node 24, `:3001`, Socket.IO) | Separate session store (`sessions.json`), JSON-envelope LLM output (`ReplyStream`) delaying first clause, multi-hop HTTP to `:8844` and `:3000`. |
| **STT** | `device-agent/agent_modules/audio_transcribe.py` (`:8844/audio/transcribe`, `faster-whisper` `tiny` CPU `int8`) | Batch-only transcription after full audio upload; no interim partial transcripts. |
| **LLM** | `mini-services/voice/ai.ts` (`gpt-4.1-mini` via `rk01ck.services.ai.azure.com`) | `response_format: json_object` forces envelope parsing; `max_completion_tokens: 800`, temperature `0.72`. |
| **TTS** | `mini-services/voice/tts.ts` → `:8844/audio/speak` (`Piper` / PowerShell `System.Speech`) | Synthesizes full WAV per sentence over HTTP, base64-encodes, sends over Socket.IO, decodes in browser `AudioContext`. |

### Verified Azure Credentials & Endpoint Reality
- `.env` configures `AZURE_OPENAI_ENDPOINT=https://rk01ck.services.ai.azure.com/openai/v1` and `AZURE_OPENAI_API_KEY`.
- Probing `POST https://rk01ck.services.ai.azure.com/sts/v1.0/issueToken` returned **HTTP 200** with `region = southeastasia` and scope `['speechservices', 'vision', 'https://api.microsofttranslator.com/']`.
- Direct Azure Speech SDK (`azure-cognitiveservices-speech==1.53.2`) verification confirmed both WebSocket TTS (`en-GB-RyanNeural`, `Raw24Khz16BitMonoPcm`) and continuous streaming STT (`en-IN`, interim + final) succeed in `southeastasia` using either `AZURE_SPEECH_KEY`/`AZURE_SPEECH_REGION` or the existing Foundry key + auto-discovered region.

---

## 2. Architectural Decisions & Trade-Offs

### 2.1 Native Windows WASAPI (`sounddevice`) vs. WebRTC vs. PyAudio MME
Hardware enumeration on the target laptop (`sounddevice 0.5.6`) revealed:
- **MME default devices** (`PyAudio` default): `90.0 ms` input + `90.0 ms` output = **180 ms** fixed audio buffer overhead.
- **Windows WASAPI devices** (`Realtek(R) Audio`, `OnePlus Nord Buds 3r`, `NVIDIA Broadcast`): **`3.0 ms` input + `3.0 ms` output** hardware latency.

**Decision:** Use **direct native Windows WASAPI (`sounddevice` non-blocking callback streams)** for single-machine audio capture and playback, behind a replaceable `AudioCapture` / `AudioPlayback` interface.
- **Why not WebRTC now:** For a single-machine desktop assistant, WebRTC (`aiortc` + ICE/DTLS/SRTP + browser Opus encode/decode + jitter buffer) adds ~40–100 ms latency and heavy media-thread complexity with zero single-host benefit.
- **Replaceability:** A `WebSocketAudioTransport` or `WebRTCAudioTransport` can be plugged into the same `AudioInputStream` / `AudioOutputStream` interface later if mobile/remote access is added.

### 2.2 Pipecat Evaluation & Orchestration Choice
Inspected installed `pipecat-ai==1.19.0` source:
- **Adopted from Pipecat:** `pipecat.audio.vad.silero.SileroVADAnalyzer` (ONNX Runtime CPU inference measured at **0.155 ms avg / 0.297 ms p95** per 32 ms frame at 16 kHz, 48.3 ms startup, zero PyTorch dependency).
- **Where Pipecat defaults fall short for our target:**
  - `LocalAudioTransport` (`pipecat/transports/local/audio.py`) binds `PyAudio` on the default MME device (180 ms combined latency) and writes synchronously via a single-thread executor.
  - Exact sub-stage instrumentation (`T0`–`T6` including `T5` first TTS byte vs `T6` first audible sample leaving the WASAPI DAC ring buffer) requires direct hooks at the audio callback boundary.
- **Decision:** Build a clean, 8-component async pipeline in `jarvis_voice/` using `SileroVADAnalyzer` for local VAD, direct `sounddevice` WASAPI callbacks for audio I/O, direct Azure Speech SDK streaming (`PushAudioInputStream` / `PushAudioOutputStreamCallback` WebSocket V2), and direct persistent HTTP keep-alive `AsyncOpenAI` / `httpx` streaming for `gpt-4.1-mini`.

### 2.3 Two-Channel Execution (Voice Channel vs. Task Channel)
Voice responsiveness never blocks on computer-use tools:
1. **Fast Voice Channel (`jarvis_voice`):** Handles mic → Silero VAD → Azure Streaming STT → `gpt-4.1-mini` conversational brain → incremental clause buffer → Azure Streaming TTS → WASAPI ring buffer.
2. **Task Execution Channel (`JarvisBridge`):** Routes action intents (`open`, `search`, `research`, `chrome`, `file`, `volume`, `brightness`, `screenshot`, etc.) asynchronously to JARVIS (`:3000/api/jarvis/dispatch` / `:8844/ws`). The voice channel immediately speaks a natural acknowledgement and announces completion asynchronously when idle.

---

## 3. Component Topology

```text
Microphone (WASAPI 16kHz/48kHz -> 16kHz mono PCM16, 20-32ms frames)
   │
   ▼
AudioCaptureEngine (sounddevice InputStream callback, non-blocking ring/queue, auto-recovery)
   │
   ├──► Local Silero VAD (ONNX CPU, ~0.16ms/frame, pre-speech pad, dual barge-in threshold)
   │       ├── speech_start (while speaking) ──► InterruptionManager (<5ms local flush + async cancel)
   │       └── speech_end (T0 -> T1) ──────────► TurnManager
   │
   └──► Azure Streaming STT (PushAudioInputStream, WebSocket continuous recognition)
           ├── recognizing (partial transcripts) ──► TranscriptManager (speculative context / UI)
           └── recognized (final transcript, T2) ──► TurnManager
                                                          │
                                    ┌─────────────────────┴──────────────────────┐
                                    ▼                                            ▼
                        Fast Intent Check / Brain                    Async Task Channel
                        (Azure gpt-4.1-mini stream, T3)              (:3000 / :8844 non-blocking)
                                    │
                                    ▼
                        Incremental TextStreamBuffer (clause/sentence boundaries, T4)
                                    │
                                    ▼
                        Azure Neural TTS WebSocket V2 (persistent SpeechSynthesizer, Raw24kHz16BitMonoPcm, T5)
                                    │
                                    ▼
                        AudioPlaybackEngine (sounddevice WASAPI OutputStream ring buffer, T6)
                                    │
                                    ▼
                                 Speaker
```

---

## 4. Module Structure (`jarvis_voice/`)

- `app/config.py`: Centralized typed config, `.env` loading, Azure Foundry STS region auto-discovery, credential redaction.
- `app/main.py`: Async entry point, pre-warming, signal handling, CLI mode & daemon mode.
- `audio/audio_config.py`: WASAPI device discovery, preferred device matching, fallback to default, sample-rate conversion (`48kHz` → `16kHz` / `24kHz`).
- `audio/capture.py`: Non-blocking `sounddevice` input stream with pre-roll buffer and hotplug/error recovery.
- `audio/playback.py`: Lock-free-style thread-safe PCM ring buffer + `sounddevice` WASAPI output callback recording exact `T6` audible sample timestamps and instant `flush()` on barge-in.
- `vad/silero_vad.py`: Local Silero VAD wrapper with pre-speech/post-speech buffering, noise-floor tracking, and stricter barge-in threshold while JARVIS speaks.
- `stt/azure_stt.py`: Continuous Azure Speech SDK recognizer with connection keep-alive, `en-IN`/`hi-IN`/`en-US` multilingual support, and auto-reconnect.
- `stt/transcript_manager.py`: Partial stabilization, confidence/empty-noise filtering, and `T2` finalization tracking.
- `llm/azure_llm.py`: Persistent `httpx.AsyncClient` / `AsyncOpenAI` streaming client for `gpt-4.1-mini` with connection pre-warming, short history window, and immediate `asyncio.Task` cancellation.
- `llm/text_stream.py`: Incremental phrase/sentence chunker balancing low TTFA (early clause flush on first sentence) against natural TTS prosody.
- `tts/azure_tts.py`: Persistent Azure Speech WebSocket V2 synthesizer (`Raw24Khz16BitMonoPcm`) with `PushAudioOutputStreamCallback`, generation-ID gating, `stop_speaking_async()` cancellation, and optional local Piper offline fallback.
- `pipeline/interruption_manager.py`: Generation-epoch counter + `<150 ms` cancellation pipeline (clear playback ring buffer → cancel LLM task → cancel TTS synthesis → reset turn state).
- `pipeline/turn_manager.py`: Coordinates `T0`–`T6` lifecycle, prevents overlapping/stale responses, handles partial-transcript safety.
- `pipeline/voice_pipeline.py`: Ties capture, VAD, STT, LLM, TTS, playback, and bridge together with zero blocking calls in the audio callback or asyncio loop.
- `integration/websocket_server.py`: Local WebSocket (`ws://127.0.0.1:8845/ws`) emitting live states, transcripts, assistant deltas, and latency stats to JARVIS UI.
- `integration/jarvis_bridge.py`: Async HTTP/WS client to JARVIS (`:3000/api/jarvis/dispatch` & `:8844/ws`).
- `monitoring/latency_tracker.py` & `monitoring/performance_logger.py`: Exact `T0`–`T6` measurement, p50/p95/p99 aggregation, CPU/RAM sampling via `psutil`, JSONL logs.

---

## 5. Known Limitations & Hardware Constraints

1. **Physical Network RTT to Azure `southeastasia`:** Measured TCP+TLS RTT from this host is `254–450 ms` (~125–150 ms one-way/round-trip packet delay). Warm `gpt-4.1-mini` TTFT measured `615–1266 ms` and warm Azure TTS first-byte measured `141–233 ms`. Achieving `<=600 ms` total `T6 - T0` across a remote cloud LLM + STT + TTS is constrained by cloud inference latency and network RTT; `<=1000 ms` p95 requires aggressive stage overlap and pre-warming.
2. **Acoustic Echo Cancellation (AEC) on Laptop Speakers:** Without headphones or an AEC filter (e.g., `NVIDIA Broadcast` or Windows Communications AEC), speaker audio bleeding into the laptop mic can trigger false VAD barge-ins. Mitigation: prefer `NVIDIA Broadcast` / headset if present, apply playback-active VAD confidence boost + RMS gate, and document AEC behavior honestly.
3. **Existing Services Preserved:** Port `:3000`, `:3001`, and `:8844` remain untouched so the existing JARVIS application continues operating normally.
