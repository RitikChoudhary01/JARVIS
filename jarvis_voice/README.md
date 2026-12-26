# JARVIS Real-Time Voice Engine (`jarvis_voice`)

Independent, modular, low-latency conversational voice engine for JARVIS on Windows 11.

## Architecture

- **Audio Capture & Playback (`audio/`)**: Native Windows WASAPI (`sounddevice` non-blocking callbacks, ~3 ms hardware latency, instant ring-buffer flush).
- **Local VAD (`vad/`)**: Silero VAD ONNX (`~0.16 ms/frame` on CPU), pre-speech buffering, and dual-threshold barge-in detection.
- **Streaming STT (`stt/`)**: Azure Speech SDK continuous `PushAudioInputStream` with interim partials (`recognizing`) and finalized transcripts (`recognized`).
- **Brain (`llm/`)**: Persistent keep-alive Azure `gpt-4.1-mini` streaming + incremental `TextStreamBuffer` phrase chunking + safe speculative prefill.
- **Streaming TTS (`tts/`)**: Persistent WebSocket V2 Azure Neural TTS emitting `Raw24Khz16BitMonoPcm` directly into the playback ring buffer (+ Piper offline fallback).
- **Interruption (`pipeline/interruption_manager.py`)**: Generation-epoch gating + synchronous buffer flush + LLM/TTS cancellation.
- **JARVIS Integration (`integration/`)**: Local WebSocket telemetry/control server (`ws://127.0.0.1:8845`) + non-blocking task handoff to `:3000/api/jarvis/dispatch`.
- **Telemetry (`monitoring/`)**: Exact `T0`–`T6` timestamps, overlap-aware `T6 - T0`, p50/p95/p99 aggregation, JSONL logs, and CPU/RAM tracking.

## Setup

```powershell
# Activate or use the isolated Python 3.12 venv
d:\DREAM PROJECT\jarvis_voice\.venv\Scripts\python.exe -m pip install -r d:\DREAM PROJECT\jarvis_voice\requirements.txt
```

## Configuration

`jarvis_voice` reads `d:\DREAM PROJECT\.env` automatically (`AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_VOICE_DEPLOYMENT`), and optionally `AZURE_SPEECH_KEY` / `AZURE_SPEECH_REGION` (auto-discovered via Azure Foundry STS when omitted).

## Run

```powershell
# Full live microphone -> speaker voice engine
$env:PYTHONPATH="d:\DREAM PROJECT"
& "d:\DREAM PROJECT\jarvis_voice\.venv\Scripts\python.exe" -m jarvis_voice.app.main

# Interactive text mode (tests LLM + streaming Azure TTS + speakers)
& "d:\DREAM PROJECT\jarvis_voice\.venv\Scripts\python.exe" -m jarvis_voice.app.main --text
```

## Run Tests & 100-Trial Benchmark

```powershell
$env:PYTHONPATH="d:\DREAM PROJECT"
& "d:\DREAM PROJECT\jarvis_voice\.venv\Scripts\pytest.exe" d:\DREAM PROJECT\jarvis_voice\tests -v
```
