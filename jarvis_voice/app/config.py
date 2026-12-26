"""Centralized configuration and safe credential resolution for jarvis_voice."""

from __future__ import annotations

import base64
from dataclasses import dataclass, field
import json
import os
from pathlib import Path
from urllib.parse import urlparse

from dotenv import load_dotenv
import httpx

ROOT_DIR = Path(__file__).resolve().parents[2]
VOICE_DIR = Path(__file__).resolve().parents[1]


def redact_secret(value: str | None) -> str:
    """Return a masked representation of a secret suitable for logs."""
    if not value:
        return "<unset>"
    s = value.strip()
    if len(s) <= 8:
        return "***"
    return f"{s[:3]}...{s[-4:]}"


def _discover_foundry_speech_region(endpoint: str, api_key: str) -> str | None:
    """Query Azure AI Foundry STS token endpoint once to discover the resource region."""
    if not endpoint or not api_key:
        return None
    try:
        parsed = urlparse(endpoint)
        if not parsed.scheme or not parsed.netloc:
            return None
        sts_url = f"{parsed.scheme}://{parsed.netloc}/sts/v1.0/issueToken"
        resp = httpx.post(
            sts_url,
            headers={"Ocp-Apim-Subscription-Key": api_key},
            timeout=6.0,
        )
        if resp.status_code != 200 or "." not in resp.text:
            return None
        payload = resp.text.split(".")[1]
        payload += "=" * (-len(payload) % 4)
        claims = json.loads(base64.urlsafe_b64decode(payload))
        region = claims.get("region")
        return str(region).strip() if region else None
    except Exception:
        return None


@dataclass
class VoiceEngineConfig:
    """Typed runtime configuration for the JARVIS real-time voice engine."""

    # Azure OpenAI / Foundry
    azure_openai_endpoint: str = ""
    azure_openai_api_key: str = ""
    azure_openai_deployment: str = "gpt-4.1-mini"
    azure_openai_api_version: str = "2025-04-01-preview"

    # Azure Speech (STT & TTS)
    azure_speech_key: str = ""
    azure_speech_region: str = ""
    azure_speech_endpoint: str = ""

    # Audio I/O
    input_sample_rate: int = 16000
    output_sample_rate: int = 24000
    vad_frame_samples: int = 512  # 32ms @ 16kHz (required by Silero VAD v5)
    playback_blocksize: int = 256  # ~10.7ms @ 24kHz
    input_device_hint: str = ""
    output_device_hint: str = ""
    prefer_wasapi: bool = True

    # Silero VAD parameters (tuned for responsive turn-taking & barge-in)
    vad_confidence: float = 0.58
    vad_barge_confidence: float = 0.74
    vad_min_volume: float = 0.004  # RMS floor for speech
    vad_barge_min_volume: float = 0.012
    vad_start_secs: float = 0.096  # 3 frames @ 32ms
    vad_stop_secs: float = 0.192  # 6 frames @ 32ms
    vad_pre_speech_frames: int = 10  # 320ms pre-roll

    # STT parameters
    stt_language: str = "en-IN"
    stt_languages: list[str] = field(default_factory=lambda: ["en-IN", "hi-IN", "en-US"])
    stt_segmentation_silence_ms: int = 150
    stt_initial_silence_ms: int = 5000

    # LLM parameters
    llm_max_tokens: int = 90
    llm_temperature: float = 0.35
    llm_history_turns: int = 8
    llm_speculative_enabled: bool = True
    llm_timeout_s: float = 12.0

    # TTS parameters
    tts_voice: str = "en-GB-RyanNeural"
    tts_rate: str = "+6%"
    tts_style: str = ""
    tts_keepalive_secs: float = 45.0
    tts_fallback_piper: bool = True

    # Integration & Monitoring
    ws_host: str = "127.0.0.1"
    ws_port: int = 8845
    jarvis_app_url: str = "http://127.0.0.1:3000"
    jarvis_runtime_ws: str = "ws://127.0.0.1:8844/ws"
    log_dir: Path = field(default_factory=lambda: VOICE_DIR / "logs")

    @classmethod
    def from_env(cls, env_path: Path | None = None, *, discover_region: bool = True) -> "VoiceEngineConfig":
        """Load configuration from workspace .env and environment variables."""
        candidates = [env_path] if env_path else [ROOT_DIR / ".env", VOICE_DIR / ".env"]
        for p in candidates:
            if p and p.is_file():
                load_dotenv(p, override=False)

        oai_endpoint = (
            os.getenv("AZURE_OPENAI_ENDPOINT")
            or os.getenv("AZURE_OPENAI_BASE_URL")
            or ""
        ).strip().rstrip("/")
        oai_key = (os.getenv("AZURE_OPENAI_API_KEY") or "").strip()
        deployment = (
            os.getenv("AZURE_OPENAI_VOICE_DEPLOYMENT")
            or os.getenv("ARIA_MODEL_FAST")
            or os.getenv("AZURE_OPENAI_MODEL")
            or "gpt-4.1-mini"
        ).strip()
        api_version = (os.getenv("AZURE_OPENAI_API_VERSION") or "2025-04-01-preview").strip()

        speech_key = (
            os.getenv("AZURE_SPEECH_KEY")
            or os.getenv("AZURE_SPEECH_API_KEY")
            or oai_key
        ).strip()
        speech_region = (os.getenv("AZURE_SPEECH_REGION") or "").strip()
        speech_endpoint = (os.getenv("AZURE_SPEECH_ENDPOINT") or "").strip()

        if not speech_region and not speech_endpoint and discover_region and oai_endpoint and speech_key:
            discovered = _discover_foundry_speech_region(oai_endpoint, speech_key)
            if discovered:
                speech_region = discovered

        langs_raw = os.getenv("JARVIS_STT_LANGUAGES", "en-IN,hi-IN,en-US")
        stt_languages = [x.strip() for x in langs_raw.split(",") if x.strip()]

        return cls(
            azure_openai_endpoint=oai_endpoint,
            azure_openai_api_key=oai_key,
            azure_openai_deployment=deployment,
            azure_openai_api_version=api_version,
            azure_speech_key=speech_key,
            azure_speech_region=speech_region,
            azure_speech_endpoint=speech_endpoint,
            input_device_hint=os.getenv("JARVIS_MIC_DEVICE", "").strip(),
            output_device_hint=os.getenv("JARVIS_SPEAKER_DEVICE", "").strip(),
            vad_confidence=float(os.getenv("JARVIS_VAD_CONFIDENCE", "0.58")),
            vad_barge_confidence=float(os.getenv("JARVIS_VAD_BARGE_CONFIDENCE", "0.74")),
            vad_stop_secs=float(os.getenv("JARVIS_VAD_STOP_SECS", "0.192")),
            vad_start_secs=float(os.getenv("JARVIS_VAD_START_SECS", "0.096")),
            stt_language=os.getenv("JARVIS_STT_LANGUAGE", "en-IN").strip(),
            stt_languages=stt_languages,
            stt_segmentation_silence_ms=int(os.getenv("JARVIS_STT_SILENCE_MS", "150")),
            llm_max_tokens=int(os.getenv("JARVIS_LLM_MAX_TOKENS", "90")),
            llm_speculative_enabled=os.getenv("JARVIS_SPECULATIVE_LLM", "1") not in ("0", "false", "False"),
            tts_voice=os.getenv("JARVIS_VOICE_NAME", "en-GB-RyanNeural").strip(),
            tts_rate=os.getenv("JARVIS_VOICE_RATE", "+6%").strip(),
            tts_style=os.getenv("JARVIS_VOICE_STYLE", "").strip(),
            ws_host=os.getenv("JARVIS_VOICE_WS_HOST", "127.0.0.1").strip(),
            ws_port=int(os.getenv("JARVIS_VOICE_WS_PORT", "8845")),
            jarvis_app_url=os.getenv("JARVIS_APP_URL", "http://127.0.0.1:3000").strip().rstrip("/"),
            jarvis_runtime_ws=os.getenv("JARVIS_RUNTIME_WS", "ws://127.0.0.1:8844/ws").strip(),
        )

    def openai_base_v1(self) -> str:
        """Normalize Azure OpenAI / Foundry base URL for OpenAI v1 chat/completions."""
        if not self.azure_openai_endpoint:
            return ""
        parsed = urlparse(self.azure_openai_endpoint)
        return f"{parsed.scheme}://{parsed.netloc}/openai/v1"

    def speech_configured(self) -> bool:
        return bool(self.azure_speech_key and (self.azure_speech_region or self.azure_speech_endpoint))

    def llm_configured(self) -> bool:
        return bool(self.azure_openai_endpoint and self.azure_openai_api_key)

    def safe_summary(self) -> dict[str, str]:
        return {
            "openai_endpoint": self.openai_base_v1() or "<unset>",
            "openai_key": redact_secret(self.azure_openai_api_key),
            "openai_deployment": self.azure_openai_deployment,
            "speech_region": self.azure_speech_region or "<unset>",
            "speech_key": redact_secret(self.azure_speech_key),
            "tts_voice": self.tts_voice,
            "stt_language": self.stt_language,
        }
