"""Windows WASAPI audio device selection and stream settings."""

from __future__ import annotations

from dataclasses import dataclass
import sys
from typing import Any

import sounddevice as sd


@dataclass
class AudioDeviceSelection:
    """Resolved input and output audio device indices and metadata."""

    input_index: int | None
    input_name: str
    output_index: int | None
    output_name: str
    hostapi_name: str
    is_wasapi: bool
    input_latency_ms: float
    output_latency_ms: float


def _wasapi_hostapi_index() -> int | None:
    try:
        for idx, api in enumerate(sd.query_hostapis()):
            if "WASAPI" in str(api.get("name", "")).upper():
                return idx
    except Exception:
        pass
    return None


def _clean_base_name(name: str) -> str:
    return name.split("(")[0].strip().lower()


def select_audio_devices(
    *,
    input_hint: str = "",
    output_hint: str = "",
    prefer_wasapi: bool = True,
) -> AudioDeviceSelection:
    """Select the lowest-latency Windows WASAPI devices matching hints or OS defaults."""
    devices = sd.query_devices()
    hostapis = sd.query_hostapis()
    wasapi_idx = _wasapi_hostapi_index() if (prefer_wasapi and sys.platform == "win32") else None

    default_in, default_out = sd.default.device
    default_in_name = str(devices[default_in]["name"]) if isinstance(default_in, int) and 0 <= default_in < len(devices) else ""
    default_out_name = str(devices[default_out]["name"]) if isinstance(default_out, int) and 0 <= default_out < len(devices) else ""

    def pick(kind: str, hint: str, default_idx: Any, default_name: str) -> tuple[int | None, dict[str, Any]]:
        ch_key = "max_input_channels" if kind == "input" else "max_output_channels"
        candidates = [
            (i, d)
            for i, d in enumerate(devices)
            if int(d.get(ch_key, 0)) > 0
        ]
        if not candidates:
            return None, {}

        # Prefer WASAPI devices if available
        if wasapi_idx is not None:
            wasapi_cands = [(i, d) for i, d in candidates if d.get("hostapi") == wasapi_idx]
            if wasapi_cands:
                candidates = wasapi_cands

        if hint:
            h = hint.lower()
            for i, d in candidates:
                if h in str(d.get("name", "")).lower():
                    return i, d

        # Match OS default device name inside WASAPI list, preferring onboard wired over Bluetooth HFP/A2DP
        # unless the user explicitly requested a device hint (Bluetooth output + mic often throws PaError -9992).
        if default_name and "buds" not in default_name.lower() and "bluetooth" not in default_name.lower():
            base = _clean_base_name(default_name)
            for i, d in candidates:
                dn = str(d.get("name", "")).lower()
                if default_name.lower() in dn or (base and base in dn):
                    return i, d

        # Prefer onboard Realtek / Speakers / Microphone before virtual or Bluetooth devices
        realtek = [
            (i, d)
            for i, d in candidates
            if "realtek" in str(d.get("name", "")).lower()
        ]
        if realtek:
            return realtek[0]

        # Avoid NVIDIA Broadcast virtual mic unless explicitly requested (adds GPU overhead)
        non_virtual = [(i, d) for i, d in candidates if "nvidia broadcast" not in str(d.get("name", "")).lower()]
        if non_virtual:
            return non_virtual[0]

        if isinstance(default_idx, int) and 0 <= default_idx < len(devices):
            return default_idx, devices[default_idx]
        return candidates[0]

    in_idx, in_dev = pick("input", input_hint, default_in, default_in_name)
    out_idx, out_dev = pick("output", output_hint, default_out, default_out_name)

    out_api_idx = out_dev.get("hostapi") if out_dev else None
    api_name = str(hostapis[out_api_idx]["name"]) if isinstance(out_api_idx, int) and out_api_idx < len(hostapis) else "Default"
    is_wasapi = "WASAPI" in api_name.upper()

    return AudioDeviceSelection(
        input_index=in_idx,
        input_name=str(in_dev.get("name", "Default Input")),
        output_index=out_idx,
        output_name=str(out_dev.get("name", "Default Output")),
        hostapi_name=api_name,
        is_wasapi=is_wasapi,
        input_latency_ms=round(float(in_dev.get("default_low_input_latency", 0.0)) * 1000, 2),
        output_latency_ms=round(float(out_dev.get("default_low_output_latency", 0.0)) * 1000, 2),
    )


def wasapi_extra_settings(is_wasapi: bool) -> Any:
    """Return sounddevice WasapiSettings(auto_convert=True) on Windows WASAPI."""
    if is_wasapi and sys.platform == "win32" and hasattr(sd, "WasapiSettings"):
        return sd.WasapiSettings(exclusive=False, auto_convert=True)
    return None
