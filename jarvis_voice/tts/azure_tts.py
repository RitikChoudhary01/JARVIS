"""Persistent Azure Neural TTS WebSocket V2 engine with Piper offline fallback."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import html
import logging
import os
from pathlib import Path
import threading
import time
from typing import Callable

import azure.cognitiveservices.speech as speechsdk

logger = logging.getLogger("jarvis_voice.tts.azure")

AudioChunkCallback = Callable[[bytes, int, float], None]  # (pcm16_24k, generation_id, t5_perf)


@dataclass
class TtsSynthesisMetrics:
    generation_id: int
    first_byte_ts: float | None = None
    sdk_first_byte_ms: float | None = None
    sdk_network_ms: float | None = None
    total_bytes: int = 0
    used_fallback: bool = False


class _PushSink(speechsdk.audio.PushAudioOutputStreamCallback):
    """Receives raw PCM bytes from Azure WebSocket V2 the instant they arrive."""

    def __init__(self, on_chunk: Callable[[bytes, float], None]) -> None:
        super().__init__()
        self._on_chunk = on_chunk

    def write(self, audio_buffer: memoryview) -> int:
        ts = time.perf_counter()
        data = bytes(audio_buffer)
        if data:
            self._on_chunk(data, ts)
        return len(audio_buffer)

    def close(self) -> None:
        pass


class AzureStreamingTTS:
    """Persistent WebSocket V2 Azure Neural TTS synthesizer with generation-gated cancellation."""

    def __init__(
        self,
        *,
        api_key: str,
        region: str = "",
        endpoint: str = "",
        voice: str = "en-GB-RyanNeural",
        rate: str = "+6%",
        pitch: str = "-6Hz",
        style: str = "",
        sample_rate: int = 24000,
        enable_piper_fallback: bool = True,
    ) -> None:
        self.api_key = api_key
        self.region = region
        self.endpoint = endpoint
        self.voice = voice
        self.rate = rate
        self.pitch = pitch
        self.style = style
        self.sample_rate = sample_rate
        self.enable_piper_fallback = enable_piper_fallback

        self._synthesizer: speechsdk.SpeechSynthesizer | None = None
        self._connection: speechsdk.Connection | None = None
        self._sink: _PushSink | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._on_audio_chunk: AudioChunkCallback | None = None

        self._lock = threading.Lock()
        self._active_generation_id: int = 0
        self._current_synth_gen: int = 0
        self._first_byte_seen_for_gen: int = -1
        self._synth_lock = asyncio.Lock()
        self._connected = False
        self._piper_voice = None

    @property
    def is_connected(self) -> bool:
        return self._connected and self._synthesizer is not None

    def _build_config(self) -> speechsdk.SpeechConfig:
        if self.endpoint:
            cfg = speechsdk.SpeechConfig(subscription=self.api_key, endpoint=self.endpoint)
        else:
            cfg = speechsdk.SpeechConfig(subscription=self.api_key, region=self.region)
        cfg.speech_synthesis_voice_name = self.voice
        fmt = (
            speechsdk.SpeechSynthesisOutputFormat.Raw16Khz16BitMonoPcm
            if self.sample_rate == 16000
            else speechsdk.SpeechSynthesisOutputFormat.Raw24Khz16BitMonoPcm
        )
        cfg.set_speech_synthesis_output_format(fmt)
        # Force WebSocket streaming transport
        cfg.set_service_property(
            "synthesizer.synthesis.connection.synthesisConnectionImpl",
            "websocket",
            speechsdk.ServicePropertyChannel.UriQueryParameter,
        )
        return cfg

    def build_ssml(self, text: str) -> str:
        escaped = html.escape(text, quote=True)
        locale = "-".join(self.voice.split("-")[:2]) if "-" in self.voice else "en-GB"
        inner = escaped
        if (self.rate and self.rate not in ("0%", "1.0", "1")) or self.pitch:
            attrs = []
            if self.rate and self.rate not in ("0%", "1.0", "1"):
                attrs.append(f"rate='{html.escape(self.rate, quote=True)}'")
            if self.pitch:
                attrs.append(f"pitch='{html.escape(self.pitch, quote=True)}'")
            inner = f"<prosody {' '.join(attrs)}>{inner}</prosody>"
        if self.style:
            inner = f"<mstts:express-as style='{html.escape(self.style, quote=True)}'>{inner}</mstts:express-as>"
        return (
            f"<speak version='1.0' xml:lang='{locale}' "
            "xmlns='http://www.w3.org/2001/10/synthesis' "
            "xmlns:mstts='http://www.w3.org/2001/mstts'>"
            f"<voice name='{html.escape(self.voice, quote=True)}'>"
            "<mstts:silence type='Sentenceboundary' value='10ms'/>"
            f"{inner}</voice></speak>"
        )

    async def start(
        self,
        loop: asyncio.AbstractEventLoop,
        *,
        on_audio_chunk: AudioChunkCallback,
        warmup: bool = True,
    ) -> None:
        self._loop = loop
        self._on_audio_chunk = on_audio_chunk
        await self._connect(warmup=warmup)

    async def _connect(self, *, warmup: bool = True) -> None:
        if not self.api_key or (not self.region and not self.endpoint):
            raise ValueError("Azure Speech credentials missing for TTS.")

        def _init_sync() -> tuple[speechsdk.SpeechSynthesizer, speechsdk.Connection, _PushSink]:
            cfg = self._build_config()

            def _on_bytes(data: bytes, ts: float) -> None:
                with self._lock:
                    active_gen = self._active_generation_id
                    synth_gen = self._current_synth_gen
                if synth_gen != active_gen or synth_gen <= 0:
                    return
                if self._on_audio_chunk and self._loop:
                    try:
                        self._loop.call_soon_threadsafe(self._on_audio_chunk, data, synth_gen, ts)
                    except RuntimeError:
                        pass

            sink = _PushSink(_on_bytes)
            push_stream = speechsdk.audio.PushAudioOutputStream(sink)
            audio_cfg = speechsdk.audio.AudioOutputConfig(stream=push_stream)
            synth = speechsdk.SpeechSynthesizer(speech_config=cfg, audio_config=audio_cfg)
            conn = speechsdk.Connection.from_speech_synthesizer(synth)
            conn.open(True)
            if warmup:
                # Warm the actual WebSocket TLS + synthesis session cleanly with silent/tiny utterance
                with self._lock:
                    self._active_generation_id = 0
                    self._current_synth_gen = -1
                res = synth.speak_ssml_async(
                    "<speak version='1.0' xml:lang='en-GB' xmlns='http://www.w3.org/2001/10/synthesis'>"
                    f"<voice name='{html.escape(self.voice, quote=True)}'><break time='1ms'/></voice></speak>"
                ).get()
                if res.reason == speechsdk.ResultReason.Canceled:
                    logger.warning("Azure TTS warmup notice: %s", res.cancellation_details.error_details)
            return synth, conn, sink

        self._synthesizer, self._connection, self._sink = await asyncio.to_thread(_init_sync)
        self._connected = True
        logger.info("Azure TTS WebSocket connected (voice=%s sr=%dHz)", self.voice, self.sample_rate)

    def set_active_generation(self, generation_id: int) -> None:
        with self._lock:
            self._active_generation_id = generation_id

    def cancel(self, new_generation_id: int) -> None:
        """Immediately gate out stale PCM callbacks and abort active Azure synthesis."""
        with self._lock:
            self._active_generation_id = new_generation_id
            self._current_synth_gen = -1
        synth = self._synthesizer
        if synth is not None:
            threading.Thread(target=self._stop_synth_bg, args=(synth,), daemon=True).start()

    @staticmethod
    def _stop_synth_bg(synth: speechsdk.SpeechSynthesizer) -> None:
        try:
            synth.stop_speaking_async().get()
        except Exception:
            pass

    async def synthesize_phrase(self, text: str, generation_id: int) -> TtsSynthesisMetrics:
        """Stream one speakable phrase through the persistent WebSocket synthesizer."""
        metrics = TtsSynthesisMetrics(generation_id=generation_id)
        if not text.strip():
            return metrics

        async with self._synth_lock:
            with self._lock:
                if generation_id != self._active_generation_id:
                    return metrics
                self._current_synth_gen = generation_id

            if self._synthesizer is None:
                await self._connect(warmup=False)

            ssml = self.build_ssml(text)
            synth = self._synthesizer
            assert synth is not None

            def _run_sync() -> speechsdk.SpeechSynthesisResult:
                return synth.speak_ssml_async(ssml).get()

            try:
                res = await asyncio.to_thread(_run_sync)
                if res.reason == speechsdk.ResultReason.SynthesizingAudioCompleted:
                    fb_s = res.properties.get_property(
                        speechsdk.PropertyId.SpeechServiceResponse_SynthesisFirstByteLatencyMs
                    )
                    net_s = res.properties.get_property(
                        speechsdk.PropertyId.SpeechServiceResponse_SynthesisNetworkLatencyMs
                    )
                    metrics.sdk_first_byte_ms = float(fb_s) if fb_s else None
                    metrics.sdk_network_ms = float(net_s) if net_s else None
                    metrics.total_bytes = len(res.audio_data or b"")
                    return metrics
                if res.reason == speechsdk.ResultReason.Canceled:
                    details = res.cancellation_details
                    if details.reason == speechsdk.CancellationReason.CancelledByUser:
                        return metrics
                    logger.warning("Azure TTS canceled (%s): %s", details.reason, details.error_details)
            except Exception as exc:
                logger.warning("Azure TTS error: %s", exc)

            # Fallback to local Piper if enabled and generation is still active
            with self._lock:
                still_active = generation_id == self._active_generation_id
            if still_active and self.enable_piper_fallback:
                await self._piper_fallback(text, generation_id, metrics)

        return metrics

    async def _piper_fallback(self, text: str, generation_id: int, metrics: TtsSynthesisMetrics) -> None:
        voices_dir = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "JARVIS" / "voices"
        model = voices_dir / "en_GB-alan-medium.onnx"
        if not model.is_file():
            return
        try:
            try:
                from piper_tts.voice import PiperVoice  # type: ignore[import-not-found]
            except ImportError:
                from piper.voice import PiperVoice
            import numpy as np

            if self._piper_voice is None:
                self._piper_voice = await asyncio.to_thread(PiperVoice.load, str(model))

            def _gen() -> bytes:
                chunks = [c.audio_int16_bytes for c in self._piper_voice.synthesize(text)]
                pcm22 = b"".join(chunks)
                if not pcm22 or self.sample_rate == 22050:
                    return pcm22
                src = np.frombuffer(pcm22, dtype=np.int16).astype(np.float32)
                n_out = int(len(src) * (self.sample_rate / 22050.0))
                if n_out <= 1:
                    return b""
                resampled = np.interp(
                    np.linspace(0, len(src) - 1, n_out),
                    np.arange(len(src)),
                    src,
                ).astype(np.int16)
                return resampled.tobytes()

            pcm = await asyncio.to_thread(_gen)
            if pcm and self._on_audio_chunk:
                metrics.used_fallback = True
                metrics.total_bytes = len(pcm)
                self._on_audio_chunk(pcm, generation_id, time.perf_counter())
        except Exception as exc:
            logger.warning("Piper fallback failed: %s", exc)

    async def stop(self) -> None:
        self._connected = False
        with self._lock:
            self._active_generation_id = -1
            self._current_synth_gen = -1
        synth = self._synthesizer
        conn = self._connection
        self._synthesizer = None
        self._connection = None

        def _close_sync() -> None:
            if synth is not None:
                try:
                    synth.stop_speaking_async().get()
                except Exception:
                    pass
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass

        await asyncio.to_thread(_close_sync)
