"""CLI entrypoint for the standalone JARVIS Real-Time Voice Engine."""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import signal
import sys
from pathlib import Path

from jarvis_voice.app.config import VoiceEngineConfig
from jarvis_voice.pipeline.voice_pipeline import VoicePipeline


def configure_logging(level: str = "INFO") -> None:
    logging.basicConfig(
        level=getattr(logging, level.upper(), logging.INFO),
        format="%(asctime)s | %(levelname)-7s | %(name)s | %(message)s",
        datefmt="%H:%M:%S",
    )


async def run_engine(*, headless: bool = False, text_mode: bool = False, log_level: str = "INFO") -> None:
    configure_logging(log_level)
    cfg = VoiceEngineConfig.from_env()
    pipeline = VoicePipeline(
        cfg,
        enable_audio_devices=not headless,
        enable_ws_server=True,
    )
    stop_event = asyncio.Event()

    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except NotImplementedError:
            # Windows ProactorEventLoop fallback
            pass

    await pipeline.start()
    print(f"[jarvis_voice] Ready: {json.dumps(cfg.safe_summary())}")
    print(f"[jarvis_voice] WebSocket: ws://{cfg.ws_host}:{cfg.ws_port}")

    if text_mode:
        print("[jarvis_voice] Text REPL active (type 'quit' to exit, 'stats' for latency summary):")
        while not stop_event.is_set():
            line = await asyncio.to_thread(sys.stdin.readline)
            if not line:
                break
            cmd = line.strip()
            if cmd.lower() in ("quit", "exit"):
                break
            if cmd.lower() == "stats":
                print(json.dumps(pipeline.tracker.summary(), indent=2))
                continue
            if cmd:
                trace = await pipeline.process_user_text(cmd)
                print(f"JARVIS: {trace.assistant_text}")
                print(f"METRICS: {json.dumps(trace.to_dict())}")
    else:
        print("[jarvis_voice] Listening continuously on microphone. Press Ctrl+C to stop.")
        try:
            while not stop_event.is_set():
                await asyncio.sleep(0.5)
        except (KeyboardInterrupt, asyncio.CancelledError):
            pass

    await pipeline.stop()
    print("[jarvis_voice] Stopped cleanly.")


def main() -> None:
    parser = argparse.ArgumentParser(description="JARVIS Real-Time Voice Engine")
    parser.add_argument("--headless", action="store_true", help="Disable hardware audio capture/playback")
    parser.add_argument("--text", action="store_true", help="Run interactive text input against TTS/LLM")
    parser.add_argument("--log-level", default="INFO", help="Logging level (DEBUG, INFO, WARNING)")
    args = parser.parse_args()

    try:
        asyncio.run(run_engine(headless=args.headless, text_mode=args.text, log_level=args.log_level))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
