"""Real-time Azure Speech-to-Text continuous streaming recognizer."""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Callable

import azure.cognitiveservices.speech as speechsdk

logger = logging.getLogger("jarvis_voice.stt.azure")

PartialCallback = Callable[[str, float], None]  # (text, ts_perf)
FinalCallback = Callable[[str, float, float], None]  # (text, ts_perf, confidence)
ErrorCallback = Callable[[str], None]


class AzureStreamingSTT:
    """Continuous streaming speech recognizer backed by Azure Speech SDK."""

    def __init__(
        self,
        *,
        api_key: str,
        region: str = "",
        endpoint: str = "",
        language: str = "en-IN",
        languages: list[str] | None = None,
        auto_detect_language: bool = False,
        sample_rate: int = 16000,
        segmentation_silence_ms: int = 250,
        initial_silence_ms: int = 5000,
    ) -> None:
        self.api_key = api_key
        self.region = region
        self.endpoint = endpoint
        self.language = language
        self.languages = languages or [language]
        self.auto_detect_language = auto_detect_language and len(self.languages) > 1
        self.sample_rate = sample_rate
        self.segmentation_silence_ms = segmentation_silence_ms
        self.initial_silence_ms = initial_silence_ms

        self._loop: asyncio.AbstractEventLoop | None = None
        self._on_partial: PartialCallback | None = None
        self._on_final: FinalCallback | None = None
        self._on_error: ErrorCallback | None = None

        self._speech_config: speechsdk.SpeechConfig | None = None
        self._audio_stream: speechsdk.audio.PushAudioInputStream | None = None
        self._recognizer: speechsdk.SpeechRecognizer | None = None
        self._connected = False
        self._reconnecting = False
        self._running = False
        self._reconnect_count = 0

    @property
    def is_connected(self) -> bool:
        return self._connected and self._recognizer is not None

    @property
    def reconnect_count(self) -> int:
        return self._reconnect_count

    def _build_speech_config(self) -> speechsdk.SpeechConfig:
        if self.endpoint:
            cfg = speechsdk.SpeechConfig(subscription=self.api_key, endpoint=self.endpoint)
        else:
            cfg = speechsdk.SpeechConfig(subscription=self.api_key, region=self.region)
        cfg.speech_recognition_language = self.language
        cfg.set_profanity(speechsdk.ProfanityOption.Raw)
        cfg.set_property(
            speechsdk.PropertyId.Speech_SegmentationSilenceTimeoutMs,
            str(self.segmentation_silence_ms),
        )
        cfg.set_property(
            speechsdk.PropertyId.SpeechServiceConnection_EndSilenceTimeoutMs,
            str(self.segmentation_silence_ms),
        )
        cfg.set_property(
            speechsdk.PropertyId.SpeechServiceConnection_InitialSilenceTimeoutMs,
            str(self.initial_silence_ms),
        )
        cfg.set_property(
            speechsdk.PropertyId.SpeechServiceResponse_PostProcessingOption,
            "TrueText",
        )
        cfg.output_format = speechsdk.OutputFormat.Detailed
        return cfg

    async def start(
        self,
        loop: asyncio.AbstractEventLoop,
        *,
        on_partial: PartialCallback,
        on_final: FinalCallback,
        on_error: ErrorCallback | None = None,
    ) -> None:
        self._loop = loop
        self._on_partial = on_partial
        self._on_final = on_final
        self._on_error = on_error
        self._running = True
        await self._connect()

    async def _connect(self) -> None:
        if not self.api_key or (not self.region and not self.endpoint):
            raise ValueError("Azure Speech credentials missing for STT.")

        def _init_sync() -> tuple[speechsdk.audio.PushAudioInputStream, speechsdk.SpeechRecognizer]:
            cfg = self._build_speech_config()
            self._speech_config = cfg
            fmt = speechsdk.audio.AudioStreamFormat(
                samples_per_second=self.sample_rate,
                bits_per_sample=16,
                channels=1,
            )
            push = speechsdk.audio.PushAudioInputStream(fmt)
            audio_cfg = speechsdk.audio.AudioConfig(stream=push)
            if self.auto_detect_language:
                auto_cfg = speechsdk.languageconfig.AutoDetectSourceLanguageConfig(
                    languages=self.languages[:4]
                )
                rec = speechsdk.SpeechRecognizer(
                    speech_config=cfg,
                    auto_detect_source_language_config=auto_cfg,
                    audio_config=audio_cfg,
                )
            else:
                rec = speechsdk.SpeechRecognizer(speech_config=cfg, audio_config=audio_cfg)

            try:
                phrase_list = speechsdk.PhraseListGrammar.from_recognizer(rec)
                for term in (
                    "JARVIS", "ChatGPT", "Perplexity", "Gemini", "Claude", "OpenAI",
                    "Google Chrome", "YouTube", "WhatsApp", "Spotify", "Notepad", "VS Code",
                    "kholo", "batao", "chalu karo",
                ):
                    phrase_list.addPhrase(term)
            except Exception:
                pass

            rec.recognizing.connect(self._handle_recognizing)
            rec.recognized.connect(self._handle_recognized)
            rec.canceled.connect(self._handle_canceled)
            rec.session_started.connect(lambda _e: logger.debug("Azure STT session started"))
            rec.session_stopped.connect(lambda _e: logger.debug("Azure STT session stopped"))

            conn = speechsdk.Connection.from_recognizer(rec)
            conn.open(True)
            rec.start_continuous_recognition_async().get()
            return push, rec

        self._audio_stream, self._recognizer = await asyncio.to_thread(_init_sync)
        self._connected = True
        logger.info("Azure STT connected (lang=%s silence=%dms)", self.language, self.segmentation_silence_ms)

    def push_audio(self, pcm16: bytes) -> None:
        """Push 16kHz mono PCM16 bytes into the continuous Azure recognizer."""
        if self._audio_stream is not None and pcm16:
            try:
                self._audio_stream.write(pcm16)
            except Exception as exc:
                logger.warning("Azure STT write error: %s", exc)

    def push_silence(self, duration_ms: int = 300) -> None:
        """Push zero-samples to help Azure finalize an utterance immediately."""
        n_samples = int(self.sample_rate * duration_ms / 1000)
        if n_samples > 0:
            self.push_audio(b"\x00" * (n_samples * 2))

    def _handle_recognizing(self, evt: speechsdk.SpeechRecognitionEventArgs) -> None:
        if evt.result.reason != speechsdk.ResultReason.RecognizingSpeech:
            return
        text = (evt.result.text or "").strip()
        if text and self._on_partial and self._loop:
            ts = time.perf_counter()
            try:
                self._loop.call_soon_threadsafe(self._on_partial, text, ts)
            except RuntimeError:
                pass

    def _handle_recognized(self, evt: speechsdk.SpeechRecognitionEventArgs) -> None:
        if evt.result.reason != speechsdk.ResultReason.RecognizedSpeech:
            return
        text = (evt.result.text or "").strip()
        if not text:
            return
        confidence = 1.0
        try:
            raw_json = evt.result.properties.get_property(
                speechsdk.PropertyId.SpeechServiceResponse_JsonResult
            )
            if raw_json:
                import json

                parsed = json.loads(raw_json)
                nbest = parsed.get("NBest")
                if isinstance(nbest, list) and nbest:
                    confidence = float(nbest[0].get("Confidence", 1.0))
        except Exception:
            pass
        if self._on_final and self._loop:
            ts = time.perf_counter()
            try:
                self._loop.call_soon_threadsafe(self._on_final, text, ts, confidence)
            except RuntimeError:
                pass

    def _handle_canceled(self, evt: speechsdk.SpeechRecognitionCanceledEventArgs) -> None:
        details = evt.result.cancellation_details
        self._connected = False
        if details.reason == speechsdk.CancellationReason.Error:
            msg = f"Azure STT error: {details.error_details or details.reason}"
            logger.warning(msg)
            if self._on_error and self._loop:
                try:
                    self._loop.call_soon_threadsafe(self._on_error, msg)
                except RuntimeError:
                    pass
            if self._running and self._loop and not self._reconnecting:
                try:
                    self._loop.call_soon_threadsafe(
                        lambda: asyncio.create_task(self.reconnect())
                    )
                except RuntimeError:
                    pass

    async def reconnect(self) -> None:
        if self._reconnecting or not self._running:
            return
        self._reconnecting = True
        try:
            await self._disconnect_only()
            for attempt in range(4):
                if not self._running:
                    break
                try:
                    await asyncio.sleep(min(4.0, 0.4 * (2**attempt)))
                    await self._connect()
                    self._reconnect_count += 1
                    logger.info("Azure STT reconnected (attempt %d)", attempt + 1)
                    return
                except Exception as exc:
                    logger.warning("Azure STT reconnect attempt %d failed: %s", attempt + 1, exc)
        finally:
            self._reconnecting = False

    async def _disconnect_only(self) -> None:
        self._connected = False
        rec = self._recognizer
        stream = self._audio_stream
        self._recognizer = None
        self._audio_stream = None

        def _close_sync() -> None:
            if stream is not None:
                try:
                    stream.close()
                except Exception:
                    pass
            if rec is not None:
                try:
                    rec.stop_continuous_recognition_async().get()
                except Exception:
                    pass

        await asyncio.to_thread(_close_sync)

    async def stop(self) -> None:
        self._running = False
        await self._disconnect_only()
