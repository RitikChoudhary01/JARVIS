"""Unified real-time streaming voice pipeline for JARVIS."""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

from jarvis_voice.app.config import VoiceEngineConfig
from jarvis_voice.audio.capture import AudioCaptureEngine, AudioFrame
from jarvis_voice.audio.playback import AudioPlaybackEngine
from jarvis_voice.integration.jarvis_bridge import JarvisBridge
from jarvis_voice.integration.websocket_server import VoiceWebSocketServer
from jarvis_voice.llm.azure_llm import AzureStreamingLLM
from jarvis_voice.llm.text_stream import TextStreamBuffer
from jarvis_voice.monitoring.latency_tracker import LatencyTracker, TurnTrace
from jarvis_voice.monitoring.performance_logger import PerformanceLogger
from jarvis_voice.pipeline.interruption_manager import InterruptionManager
from jarvis_voice.pipeline.turn_manager import ActiveTurn, TurnManager, VoicePipelineState
from jarvis_voice.stt.azure_stt import AzureStreamingSTT
from jarvis_voice.stt.transcript_manager import TranscriptState, normalize_transcript
from jarvis_voice.tts.azure_tts import AzureStreamingTTS
from jarvis_voice.vad.silero_vad import SileroVADDetector, VadEventType

logger = logging.getLogger("jarvis_voice.pipeline")


class VoicePipeline:
    """End-to-end streaming voice engine: Mic -> Silero VAD -> Azure STT -> GPT-4.1 mini -> Azure TTS -> Speaker."""

    def __init__(
        self,
        config: VoiceEngineConfig,
        *,
        enable_audio_devices: bool = True,
        enable_ws_server: bool = True,
    ) -> None:
        self.config = config
        self.enable_audio_devices = enable_audio_devices
        self.enable_ws_server = enable_ws_server

        self.capture = AudioCaptureEngine(
            sample_rate=config.input_sample_rate,
            frame_samples=config.vad_frame_samples,
            device_hint=config.input_device_hint,
            prefer_wasapi=config.prefer_wasapi,
        )
        self.playback = AudioPlaybackEngine(
            sample_rate=config.output_sample_rate,
            blocksize=config.playback_blocksize,
            device_hint=config.output_device_hint,
            prefer_wasapi=config.prefer_wasapi,
        )
        self.vad = SileroVADDetector(
            sample_rate=config.input_sample_rate,
            frame_samples=config.vad_frame_samples,
            confidence=config.vad_confidence,
            barge_confidence=config.vad_barge_confidence,
            min_volume=config.vad_min_volume,
            barge_min_volume=config.vad_barge_min_volume,
            start_secs=config.vad_start_secs,
            stop_secs=config.vad_stop_secs,
            pre_speech_frames=config.vad_pre_speech_frames,
        )
        self.stt = AzureStreamingSTT(
            api_key=config.azure_speech_key,
            region=config.azure_speech_region,
            endpoint=config.azure_speech_endpoint,
            language=config.stt_language,
            languages=config.stt_languages,
            segmentation_silence_ms=config.stt_segmentation_silence_ms,
            initial_silence_ms=config.stt_initial_silence_ms,
        )
        self.llm = AzureStreamingLLM(
            base_url=config.openai_base_v1(),
            api_key=config.azure_openai_api_key,
            model=config.azure_openai_deployment,
            max_tokens=config.llm_max_tokens,
            temperature=config.llm_temperature,
            history_turns=config.llm_history_turns,
            timeout_s=config.llm_timeout_s,
        )
        self.tts = AzureStreamingTTS(
            api_key=config.azure_speech_key,
            region=config.azure_speech_region,
            endpoint=config.azure_speech_endpoint,
            voice=config.tts_voice,
            rate=config.tts_rate,
            style=config.tts_style,
            sample_rate=config.output_sample_rate,
            enable_piper_fallback=config.tts_fallback_piper,
        )
        self.bridge = JarvisBridge(app_url=config.jarvis_app_url)
        self.tracker = LatencyTracker()
        self.perf_logger = PerformanceLogger(config.log_dir)

        self.interruption = InterruptionManager(
            playback=self.playback,
            tts=self.tts,
            on_interrupt=self._on_interruption_executed,
        )
        self.turns = TurnManager(on_state_change=self._on_state_change)
        self.ws_server = VoiceWebSocketServer(
            host=config.ws_host,
            port=config.ws_port,
            on_command=self._handle_ws_command,
        )

        self._loop: asyncio.AbstractEventLoop | None = None
        self._transcript = TranscriptState()
        self._pending_turn: ActiveTurn | None = None
        self._pending_final_future: asyncio.Future[str] | None = None
        self._spec_task: asyncio.Task[tuple[str, float | None]] | None = None
        self._spec_text: str = ""
        self._turn_locks_gen: dict[int, TurnTrace] = {}
        self._tts_queues: dict[int, asyncio.Queue[str | None]] = {}
        self._tts_workers: dict[int, asyncio.Task[None]] = {}
        self._keepalive_task: asyncio.Task[None] | None = None
        self._running = False

    async def start(self) -> None:
        self._loop = asyncio.get_running_loop()
        self._running = True

        if self.enable_ws_server:
            await self.ws_server.start()

        self.playback.start(
            self._loop,
            on_first_audible=self._on_first_audible,
            on_drain=self._on_playback_drain,
            open_device=self.enable_audio_devices,
        )

        # Pre-warm cloud services in parallel so Turn 1 avoids cold TLS handshakes
        warmup_tasks: list[asyncio.Future[Any]] = []
        if self.config.llm_configured():
            warmup_tasks.append(asyncio.ensure_future(self.llm.warmup()))
        if self.config.speech_configured():
            warmup_tasks.append(
                asyncio.ensure_future(
                    self.stt.start(
                        self._loop,
                        on_partial=self._on_stt_partial,
                        on_final=self._on_stt_final,
                        on_error=self._on_stt_error,
                    )
                )
            )
            warmup_tasks.append(
                asyncio.ensure_future(
                    self.tts.start(
                        self._loop,
                        on_audio_chunk=self._on_tts_audio_chunk,
                        warmup=True,
                    )
                )
            )
        if warmup_tasks:
            await asyncio.gather(*warmup_tasks, return_exceptions=True)

        if self.enable_audio_devices:
            self.capture.start(self._loop, self._on_audio_frame)

        self._keepalive_task = self._loop.create_task(self._keepalive_loop(), name="voice-keepalive")
        self.turns.set_state(VoicePipelineState.LISTENING)
        logger.info("JARVIS VoicePipeline ready: %s", self.config.safe_summary())

    async def _keepalive_loop(self) -> None:
        """Keep persistent LLM HTTP connection warm during idle stretches."""
        while self._running:
            await asyncio.sleep(self.config.tts_keepalive_secs)
            if not self._running:
                break
            if self.turns.state == VoicePipelineState.LISTENING and self.config.llm_configured():
                await self.llm.warmup()

    def _on_state_change(self, state: VoicePipelineState, turn_id: str | None) -> None:
        if self.enable_ws_server and self._loop and self._loop.is_running():
            self._loop.create_task(
                self.ws_server.broadcast("voice.state", {"state": state.value, "turnId": turn_id})
            )

    def _on_interruption_executed(self, res: Any) -> None:
        self.tracker.record_barge_in(res.total_cancel_ms)
        self.turns.mark_interrupted(res.old_generation_id)
        if self._pending_final_future and not self._pending_final_future.done():
            self._pending_final_future.cancel()
        if self._spec_task and not self._spec_task.done():
            self._spec_task.cancel()
        self.turns.set_state(VoicePipelineState.LISTENING)
        if self.enable_ws_server and self._loop:
            self._loop.create_task(
                self.ws_server.broadcast(
                    "voice.interrupted",
                    {
                        "oldGen": res.old_generation_id,
                        "newGen": res.new_generation_id,
                        "cancelMs": res.total_cancel_ms,
                    },
                )
            )

    def _on_audio_frame(self, frame: AudioFrame) -> None:
        """Process one 32ms 16kHz frame from WASAPI capture."""
        if not self._running:
            return
        playback_active = self.playback.is_playing or self.turns.state in (
            VoicePipelineState.THINKING,
            VoicePipelineState.SPEAKING,
        )
        vad_res = self.vad.process_frame(
            frame.pcm16,
            timestamp=frame.timestamp,
            rms=frame.rms,
            playback_active=playback_active,
        )

        if vad_res.event == VadEventType.SPEECH_START:
            if playback_active:
                self.interruption.trigger_barge_in(speech_detected_ts=frame.timestamp)
            self._transcript.clear()
            self.turns.set_state(VoicePipelineState.SPEECH_DETECTED)
            if self.stt.is_connected:
                self.stt.push_audio(vad_res.pre_roll_pcm)
            return

        if vad_res.event == VadEventType.SPEECH_FRAME:
            if self.stt.is_connected:
                self.stt.push_audio(frame.pcm16)
            return

        if vad_res.event == VadEventType.SPEECH_END:
            if self.stt.is_connected:
                self.stt.push_silence(280)
            if self._loop:
                self._loop.create_task(
                    self._handle_speech_end(
                        t0_last_speech=vad_res.t0_last_speech,
                        t1_endpoint=vad_res.t1_endpoint,
                    )
                )

    def _on_stt_partial(self, text: str, ts: float) -> None:
        if self._transcript.update_partial(text, ts):
            if self.enable_ws_server and self._loop:
                self._loop.create_task(self.ws_server.broadcast("voice.partial", {"text": text}))

    def _on_stt_final(self, text: str, ts: float, confidence: float) -> None:
        combined = self._transcript.add_final(text, confidence=confidence, ts=ts)
        if not combined:
            return
        if self._pending_final_future and not self._pending_final_future.done():
            self._pending_final_future.set_result(combined)

    def _on_stt_error(self, msg: str) -> None:
        logger.warning("STT error event: %s", msg)

    def _on_tts_audio_chunk(self, pcm16: bytes, generation_id: int, t5_perf: float) -> None:
        trace = self._turn_locks_gen.get(generation_id)
        if trace and trace.t5_tts_first_byte is None:
            trace.t5_tts_first_byte = t5_perf
            self.turns.set_state(VoicePipelineState.SPEAKING, trace.turn_id)
        self.playback.enqueue(pcm16, generation_id)

    def _on_first_audible(self, generation_id: int, t6_perf: float) -> None:
        trace = self._turn_locks_gen.get(generation_id)
        if trace and trace.t6_first_audible is None:
            trace.t6_first_audible = t6_perf
            self.tracker.record(trace)
            entry = self.perf_logger.log_turn(trace)
            logger.info(
                "Turn %s first audio: E2E(T6-T0)=%sms (LLM=%sms TTS=%sms Play=%sms)",
                trace.turn_id,
                entry.get("total_e2e_ms"),
                entry.get("llm_first_token_ms"),
                entry.get("tts_first_audio_ms"),
                entry.get("playback_buffer_ms"),
            )
            if self.enable_ws_server and self._loop:
                self._loop.create_task(self.ws_server.broadcast("voice.metrics", entry))

    def _on_playback_drain(self, generation_id: int) -> None:
        turn = self.turns.close_turn(generation_id)
        if turn is not None and self.turns.state == VoicePipelineState.SPEAKING:
            self.turns.set_state(VoicePipelineState.LISTENING)

    async def _handle_speech_end(self, *, t0_last_speech: float, t1_endpoint: float) -> None:
        """Wait for Azure STT finalization (with optional safe speculative LLM prefill) and respond."""
        assert self._loop is not None
        gen_id, cancel_event = self.interruption.next_generation()
        turn = self.turns.begin_turn(
            gen_id,
            t0_last_speech=t0_last_speech,
            t1_vad_endpoint=t1_endpoint,
        )
        self._turn_locks_gen[gen_id] = turn.trace

        # Wait briefly if final transcript hasn't arrived yet
        final_text = self._transcript.combined_final()
        if not final_text:
            fut: asyncio.Future[str] = self._loop.create_future()
            self._pending_final_future = fut

            # Optional safe speculative LLM prefill on stable partial (never spoken until final matches!)
            spec_buf: list[str] = []
            spec_first_tok: list[float | None] = [None]
            partial_snap = self._transcript.partial_text.strip()
            spec_task: asyncio.Task[Any] | None = None
            if (
                self.config.llm_speculative_enabled
                and len(partial_snap.split()) >= 3
                and not self.bridge.classify(partial_snap).is_task
            ):
                spec_cancel = asyncio.Event()

                def _on_spec_token(tok: str, ts: float) -> None:
                    if spec_first_tok[0] is None:
                        spec_first_tok[0] = ts
                    spec_buf.append(tok)

                async def _spec_run() -> str:
                    res = await self.llm.stream_completion(
                        partial_snap,
                        on_token=_on_spec_token,
                        cancel_event=spec_cancel,
                    )
                    return res.text

                spec_task = asyncio.create_task(_spec_run())
                self._spec_task = spec_task
                self._spec_text = partial_snap

            try:
                final_text = await asyncio.wait_for(fut, timeout=2.2)
            except (asyncio.TimeoutError, asyncio.CancelledError):
                final_text = self._transcript.combined_final() or self._transcript.partial_text.strip()
            finally:
                self._pending_final_future = None

            if cancel_event.is_set():
                if spec_task and not spec_task.done():
                    spec_task.cancel()
                return

            turn.trace.t2_asr_final = self._transcript.final_ts or time.perf_counter()

            # Check if speculative run matched final transcript
            if spec_task is not None:
                if (
                    final_text
                    and normalize_transcript(final_text) == normalize_transcript(partial_snap)
                    and not spec_task.cancelled()
                ):
                    turn.trace.speculative_hit = True
                    turn.trace.user_text = final_text
                    await self._consume_speculative_and_finish(
                        turn, gen_id, cancel_event, spec_task, spec_buf, spec_first_tok[0], final_text
                    )
                    return
                else:
                    if not spec_task.done():
                        spec_task.cancel()
        else:
            turn.trace.t2_asr_final = self._transcript.final_ts or time.perf_counter()

        if not final_text or not self._transcript.is_confident(0.25) and len(final_text) < 2:
            self.turns.close_turn(gen_id)
            self.turns.set_state(VoicePipelineState.LISTENING)
            return

        await self.process_user_text(final_text, existing_turn=turn, existing_cancel=cancel_event)

    async def _consume_speculative_and_finish(
        self,
        turn: ActiveTurn,
        gen_id: int,
        cancel_event: asyncio.Event,
        spec_task: asyncio.Task[str],
        spec_buf: list[str],
        first_tok_ts: float | None,
        user_text: str,
    ) -> None:
        if self.enable_ws_server and self._loop:
            await self.ws_server.broadcast("voice.transcript", {"text": user_text, "turnId": turn.turn_id})
        self.turns.set_state(VoicePipelineState.THINKING, turn.turn_id)

        tts_queue = self._start_tts_worker(gen_id, turn.trace, cancel_event)
        splitter = TextStreamBuffer()
        idx = 0
        if first_tok_ts is not None:
            turn.trace.t3_llm_first_token = first_tok_ts

        while not spec_task.done() or idx < len(spec_buf):
            if cancel_event.is_set():
                if not spec_task.done():
                    spec_task.cancel()
                await tts_queue.put(None)
                return
            while idx < len(spec_buf):
                tok = spec_buf[idx]
                idx += 1
                if turn.trace.t3_llm_first_token is None:
                    turn.trace.t3_llm_first_token = time.perf_counter()
                for phrase in splitter.push(tok):
                    if turn.trace.t4_first_phrase is None:
                        turn.trace.t4_first_phrase = time.perf_counter()
                    await tts_queue.put(phrase)
            await asyncio.sleep(0.005)

        for phrase in splitter.flush():
            if turn.trace.t4_first_phrase is None:
                turn.trace.t4_first_phrase = time.perf_counter()
            await tts_queue.put(phrase)

        reply_text = "".join(spec_buf).strip()
        turn.trace.assistant_text = reply_text
        if reply_text:
            self.llm.append_turn(user_text, reply_text)
        await tts_queue.put(None)
        worker = self._tts_workers.get(gen_id)
        if worker:
            await worker

    async def process_user_text(
        self,
        user_text: str,
        *,
        existing_turn: ActiveTurn | None = None,
        existing_cancel: asyncio.Event | None = None,
        t0_override: float | None = None,
        t1_override: float | None = None,
        t2_override: float | None = None,
    ) -> TurnTrace:
        """Process a finalized user utterance through Task/Fast-Voice routing + Streaming TTS."""
        if existing_turn is not None and existing_cancel is not None:
            turn = existing_turn
            gen_id = turn.generation_id
            cancel_event = existing_cancel
        else:
            gen_id, cancel_event = self.interruption.next_generation()
            now = time.perf_counter()
            turn = self.turns.begin_turn(
                gen_id,
                t0_last_speech=t0_override or now,
                t1_vad_endpoint=t1_override or now,
            )
            turn.trace.t2_asr_final = t2_override or now
            self._turn_locks_gen[gen_id] = turn.trace

        turn.trace.user_text = user_text
        if self.enable_ws_server:
            await self.ws_server.broadcast("voice.transcript", {"text": user_text, "turnId": turn.turn_id})

        # 1. Non-blocking Task Execution Channel check
        task_cls = self.bridge.classify(user_text)
        if task_cls.is_task:
            ack = task_cls.acknowledgement
            turn.trace.t3_llm_first_token = time.perf_counter()
            turn.trace.t4_first_phrase = turn.trace.t3_llm_first_token
            turn.trace.assistant_text = ack
            self.turns.set_state(VoicePipelineState.SPEAKING, turn.turn_id)

            async def _on_task_done(_ok: bool, spoken_summary: str) -> None:
                if self._running and self.turns.state == VoicePipelineState.LISTENING and not self.playback.is_playing:
                    await self.speak_notification(spoken_summary)

            await self.bridge.dispatch_background(user_text, on_complete=_on_task_done)
            await self.tts.synthesize_phrase(ack, gen_id)
            self.playback.mark_stream_finished(gen_id)
            self.llm.append_turn(user_text, ack)
            return turn.trace

        # 2. Fast Conversational Voice Channel (Azure GPT-4.1 mini streaming -> TextStreamBuffer -> Azure TTS)
        self.turns.set_state(VoicePipelineState.THINKING, turn.turn_id)
        tts_queue = self._start_tts_worker(gen_id, turn.trace, cancel_event)
        splitter = TextStreamBuffer()

        async def _on_token(tok: str, ts: float) -> None:
            if cancel_event.is_set():
                return
            if turn.trace.t3_llm_first_token is None:
                turn.trace.t3_llm_first_token = ts
            if self.enable_ws_server:
                await self.ws_server.broadcast("voice.delta", {"turnId": turn.turn_id, "delta": tok})
            for phrase in splitter.push(tok):
                if turn.trace.t4_first_phrase is None:
                    turn.trace.t4_first_phrase = time.perf_counter()
                await tts_queue.put(phrase)

        llm_task = asyncio.create_task(
            self.llm.stream_completion(user_text, on_token=_on_token, cancel_event=cancel_event),
            name=f"llm-{turn.turn_id}",
        )
        self.interruption.register_task(llm_task)

        try:
            llm_res = await llm_task
        except asyncio.CancelledError:
            turn.trace.interrupted = True
            await tts_queue.put(None)
            return turn.trace

        if llm_res.error:
            turn.trace.failed = True
            turn.trace.error = llm_res.error
            self.tracker.record(turn.trace)
            self.perf_logger.log_turn(turn.trace)
            await tts_queue.put(None)
            self.turns.close_turn(gen_id)
            self.turns.set_state(VoicePipelineState.LISTENING)
            return turn.trace

        if not cancel_event.is_set():
            for phrase in splitter.flush():
                if turn.trace.t4_first_phrase is None:
                    turn.trace.t4_first_phrase = time.perf_counter()
                await tts_queue.put(phrase)
            turn.trace.assistant_text = llm_res.text
            if llm_res.text:
                self.llm.append_turn(user_text, llm_res.text)

        await tts_queue.put(None)
        worker = self._tts_workers.get(gen_id)
        if worker:
            await worker
        return turn.trace

    def _start_tts_worker(
        self,
        generation_id: int,
        trace: TurnTrace,
        cancel_event: asyncio.Event,
    ) -> asyncio.Queue[str | None]:
        q: asyncio.Queue[str | None] = asyncio.Queue()
        self._tts_queues[generation_id] = q

        async def _worker() -> None:
            try:
                while True:
                    phrase = await q.get()
                    if phrase is None or cancel_event.is_set():
                        break
                    metrics = await self.tts.synthesize_phrase(phrase, generation_id)
                    if trace.sdk_tts_first_byte_ms is None and metrics.sdk_first_byte_ms is not None:
                        trace.sdk_tts_first_byte_ms = metrics.sdk_first_byte_ms
                        trace.sdk_tts_network_ms = metrics.sdk_network_ms
            except asyncio.CancelledError:
                pass
            finally:
                self.playback.mark_stream_finished(generation_id)
                self._tts_queues.pop(generation_id, None)
                self._tts_workers.pop(generation_id, None)

        task = asyncio.create_task(_worker(), name=f"tts-worker-{generation_id}")
        self._tts_workers[generation_id] = task
        self.interruption.register_task(task)
        return q

    async def speak_notification(self, text: str) -> None:
        """Speak an asynchronous background task notification when idle."""
        if not text.strip():
            return
        gen_id, _ = self.interruption.next_generation()
        self.turns.set_state(VoicePipelineState.SPEAKING)
        await self.tts.synthesize_phrase(text, gen_id)
        self.playback.mark_stream_finished(gen_id)

    async def _handle_ws_command(self, cmd: str, payload: dict[str, Any]) -> dict[str, Any] | None:
        if cmd in ("interrupt", "barge_in", "stop"):
            res = self.interruption.trigger_barge_in()
            return {"event": "voice.interrupted", "cancelMs": res.total_cancel_ms}
        if cmd == "text_message":
            text = str(payload.get("text") or "").strip()
            if text and self._loop:
                self._loop.create_task(self.process_user_text(text))
                return {"event": "voice.accepted", "text": text}
        if cmd == "mute":
            self.capture.set_muted(bool(payload.get("muted", True)))
            return {"event": "voice.muted", "muted": bool(payload.get("muted", True))}
        if cmd == "stats":
            return {"event": "voice.stats", "summary": self.tracker.summary()}
        if cmd == "desktop_progress":
            txt = str(payload.get("text") or "").strip()
            if txt and self._loop and self.turns.state == VoicePipelineState.LISTENING and not self.playback.is_playing:
                self._loop.create_task(self.speak_notification(txt))
            return {"event": "voice.ack", "ok": True}
        if cmd == "health":
            return {
                "event": "voice.health",
                "state": self.turns.state.value,
                "sttConnected": self.stt.is_connected,
                "ttsConnected": self.tts.is_connected,
                "llmWarmed": self.llm.is_warmed,
                "captureActive": self.capture.is_running,
                "resources": self.perf_logger.sample_resources(),
            }
        return None

    async def stop(self) -> None:
        self._running = False
        if self._keepalive_task and not self._keepalive_task.done():
            self._keepalive_task.cancel()
            try:
                await self._keepalive_task
            except asyncio.CancelledError:
                pass
        await self.capture.stop()
        await self.playback.stop()
        await self.stt.stop()
        await self.tts.stop()
        await self.llm.close()
        await self.bridge.close()
        if self.enable_ws_server:
            await self.ws_server.stop()
        self.turns.set_state(VoicePipelineState.IDLE)
