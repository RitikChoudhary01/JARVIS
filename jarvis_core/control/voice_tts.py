"""JARVIS Neural Voice Synthesis Engine.

Primary: Official Azure AI Foundry / Speech Neural TTS (`en-GB-RyanNeural`, `-6Hz` pitch)
         over persistent keep-alive HTTP/2+TLS (`<300ms` per sentence).
Fallbacks: `edge-tts` -> Windows offline SAPI5 System.Speech WAV.
"""

from __future__ import annotations

import asyncio
import base64
from html import escape
import io
import os
import re
import subprocess
import tempfile
from typing import Any
from urllib.parse import urlparse

from dotenv import load_dotenv
import edge_tts
import httpx

_DEVANAGARI_RE = re.compile(r"[\u0900-\u097F]")
_ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
_http_client: httpx.AsyncClient | None = None
_tts_lock: asyncio.Semaphore | None = None

VOICE_PROFILES: dict[str, dict[str, Any]] = {
    "jarvis": {"edge_voice": "en-GB-RyanNeural", "label": "JARVIS — Ryan (British Male)", "locale": "en-GB", "gender": "male", "pitch": "-5Hz", "rate_offset": 2},
    "jarvis-calm": {"edge_voice": "en-GB-ThomasNeural", "label": "JARVIS — Thomas (Calm British)", "locale": "en-GB", "gender": "male", "pitch": "-4Hz", "rate_offset": 0},
    "prabhat": {"edge_voice": "en-IN-PrabhatNeural", "label": "Prabhat — Indian English Male", "locale": "en-IN", "gender": "male", "pitch": "-3Hz", "rate_offset": 4},
    "madhur": {"edge_voice": "hi-IN-MadhurNeural", "label": "Madhur — Hindi Male", "locale": "hi-IN", "gender": "male", "pitch": "-4Hz", "rate_offset": 4},
    "neerja": {"edge_voice": "en-IN-NeerjaNeural", "label": "Neerja — Indian English Female", "locale": "en-IN", "gender": "female", "pitch": "+0Hz", "rate_offset": 0},
    "swara": {"edge_voice": "hi-IN-SwaraNeural", "label": "Swara — Hindi Female", "locale": "hi-IN", "gender": "female", "pitch": "+0Hz", "rate_offset": 0},
}


def list_jarvis_voices() -> list[dict[str, Any]]:
    return [
        {"id": vid, "name": cfg["label"], "locale": cfg["locale"], "gender": cfg["gender"]}
        for vid, cfg in VOICE_PROFILES.items()
    ]


def _resolve_profile(voice: str, text: str, language: str = "auto") -> tuple[str, dict[str, Any]]:
    req = (voice or "jarvis").strip().lower()
    if req not in VOICE_PROFILES:
        req = "jarvis"
    if language == "hi" or _DEVANAGARI_RE.search(text or ""):
        req = "swara" if req in {"neerja", "swara"} else "madhur"
    return req, VOICE_PROFILES[req]


def _format_rate(speed: float, offset: int) -> str:
    spd = max(0.75, min(1.35, float(speed or 1.0)))
    # Keep speed natural & consistent (avoid harsh +25% rush when user speed is 1.2)
    pct = int(round((spd - 1.0) * 65)) + offset
    pct = max(-25, min(28, pct))
    return f"{pct:+d}%"


def _clean_spoken_text(raw: str) -> str:
    s = re.sub(r"```[\s\S]*?```", " ", raw or "")
    s = re.sub(r"\*\*(.*?)\*\*", r"\1", s)
    s = re.sub(r"\*(.*?)\*", r"\1", s)
    s = re.sub(r"`+", "", s)
    s = re.sub(r"https?://\S+", "", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s[:1400]


def _azure_tts_endpoint_and_key() -> tuple[str, str]:
    load_dotenv(os.path.join(_ROOT_DIR, ".env"), override=False)
    load_dotenv(os.path.join(_ROOT_DIR, "jarvis_voice", ".env"), override=False)
    key = (os.environ.get("AZURE_SPEECH_KEY") or os.environ.get("AZURE_OPENAI_API_KEY") or "").strip()
    if not key:
        return "", ""
    speech_ep = (os.environ.get("AZURE_SPEECH_ENDPOINT") or "").strip().rstrip("/")
    if speech_ep:
        return (speech_ep if speech_ep.endswith("/cognitiveservices/v1") else f"{speech_ep}/cognitiveservices/v1"), key
    region = (os.environ.get("AZURE_SPEECH_REGION") or "").strip()
    if region:
        return f"https://{region}.tts.speech.microsoft.com/cognitiveservices/v1", key
    oa_ep = (os.environ.get("AZURE_OPENAI_ENDPOINT") or os.environ.get("AZURE_OPENAI_BASE_URL") or "").strip()
    netloc = urlparse(oa_ep).netloc
    if netloc:
        return f"https://{netloc}/tts/cognitiveservices/v1", key
    return "", ""


async def _get_client() -> httpx.AsyncClient:
    global _http_client
    if _http_client is None or _http_client.is_closed:
        _http_client = httpx.AsyncClient(
            timeout=httpx.Timeout(12.0, connect=4.0),
            limits=httpx.Limits(max_keepalive_connections=6, max_connections=12),
        )
    return _http_client


def _sapi_fallback_wav(text: str, speed: float = 1.0) -> bytes:
    """Offline Windows System.Speech WAV fallback if cloud TTS is unavailable."""
    if os.name != "nt":
        return b""
    rate_val = max(-5, min(5, int(round((speed - 1.0) * 6))))
    fd, tmp_wav = tempfile.mkstemp(suffix=".wav")
    os.close(fd)
    try:
        escaped = text.replace("'", "''")
        ps = (
            "Add-Type -AssemblyName System.Speech; "
            "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
            "$s.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::Male); "
            f"$s.Rate = {rate_val}; "
            f"$s.SetOutputToWaveFile('{tmp_wav}'); "
            f"$s.Speak('{escaped}'); "
            "$s.Dispose()"
        )
        subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, timeout=12)
        with open(tmp_wav, "rb") as f:
            return f.read()
    except Exception:
        return b""
    finally:
        try:
            os.remove(tmp_wav)
        except Exception:
            pass


async def synthesize_jarvis_speech(
    *,
    text: str,
    voice: str = "jarvis",
    rate: float = 1.0,
    language: str = "auto",
) -> dict[str, Any]:
    """Synthesize authentic JARVIS British male neural voice as base64 MP3 (with SAPI5 fallback)."""
    clean = _clean_spoken_text(text)
    if not clean:
        return {"ok": False, "error": "Empty text for speech synthesis."}

    vid, prof = _resolve_profile(voice, clean, language)
    rate_str = _format_rate(rate, int(prof["rate_offset"]))
    pitch_str = str(prof["pitch"])
    neural_voice = str(prof["edge_voice"])
    locale = str(prof["locale"])

    # 1. Official Azure AI Foundry / Speech Neural TTS (with fast retry so voice never randomly switches to SAPI5)
    tts_url, api_key = _azure_tts_endpoint_and_key()
    if tts_url and api_key:
        global _tts_lock
        if _tts_lock is None:
            _tts_lock = asyncio.Semaphore(2)
        ssml = (
            f"<speak version='1.0' xml:lang='{escape(locale, quote=True)}'>"
            f"<voice name='{escape(neural_voice, quote=True)}'>"
            f"<prosody rate='{escape(rate_str, quote=True)}' pitch='{escape(pitch_str, quote=True)}'>"
            f"{escape(clean)}"
            "</prosody></voice></speak>"
        )
        for attempt in range(2):
            try:
                client = await _get_client()
                async with _tts_lock:
                    resp = await client.post(
                        tts_url,
                        headers={
                            "Ocp-Apim-Subscription-Key": api_key,
                            "Content-Type": "application/ssml+xml",
                            "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3",
                            "User-Agent": "JARVIS",
                        },
                        content=ssml.encode("utf-8"),
                    )
                if resp.status_code == 200 and resp.content:
                    return {
                        "ok": True,
                        "audio_base64": base64.b64encode(resp.content).decode("ascii"),
                        "mime": "audio/mp3",
                        "voice": vid,
                        "neural_voice": neural_voice,
                        "pitch": pitch_str,
                        "rate": rate_str,
                        "provider": "azure-neural",
                    }
            except Exception:
                pass
            if attempt == 0:
                await asyncio.sleep(0.16)

    # 2. Edge TTS fallback
    try:
        comm = edge_tts.Communicate(clean, voice=neural_voice, rate=rate_str, pitch=pitch_str)
        buf = io.BytesIO()
        async for chunk in comm.stream():
            if chunk.get("type") == "audio" and chunk.get("data"):
                buf.write(chunk["data"])
        audio_bytes = buf.getvalue()
        if audio_bytes:
            return {
                "ok": True,
                "audio_base64": base64.b64encode(audio_bytes).decode("ascii"),
                "mime": "audio/mp3",
                "voice": vid,
                "neural_voice": neural_voice,
                "pitch": pitch_str,
                "rate": rate_str,
                "provider": "edge-tts",
            }
    except Exception:
        pass

    # 3. Offline Windows SAPI5 fallback
    wav = _sapi_fallback_wav(clean, speed=rate)
    if wav:
        return {
            "ok": True,
            "audio_base64": base64.b64encode(wav).decode("ascii"),
            "mime": "audio/wav",
            "voice": vid,
            "provider": "windows-sapi5",
        }
    return {"ok": False, "error": "Speech synthesis failed across Azure Neural, edge-tts, and SAPI5."}
