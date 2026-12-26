"""Native Windows 11 System, Audio, Brightness, Media, Settings & Power Controls."""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import os
import subprocess
from typing import Any

from .win32_input import (
    _INPUT_UNION,
    INPUT,
    INPUT_KEYBOARD,
    KEYBDINPUT,
    KEYEVENTF_EXTENDEDKEY,
    KEYEVENTF_KEYUP,
    _send_inputs,
    user32,
)

VK_VOLUME_MUTE = 0xAD
VK_VOLUME_DOWN = 0xAE
VK_VOLUME_UP = 0xAF
VK_MEDIA_NEXT_TRACK = 0xB0
VK_MEDIA_PREV_TRACK = 0xB1
VK_MEDIA_STOP = 0xB2
VK_MEDIA_PLAY_PAUSE = 0xB3

_SETTINGS_URIS: dict[str, str] = {
    "wifi": "ms-settings:network-wifi",
    "network": "ms-settings:network-status",
    "bluetooth": "ms-settings:bluetooth",
    "sound": "ms-settings:sound",
    "audio": "ms-settings:sound",
    "display": "ms-settings:display",
    "brightness": "ms-settings:display",
    "battery": "ms-settings:batterysaver",
    "power": "ms-settings:powersleep",
    "apps": "ms-settings:appsfeatures",
    "privacy": "ms-settings:privacy",
    "update": "ms-settings:windowsupdate",
    "windowsupdate": "ms-settings:windowsupdate",
    "storage": "ms-settings:storagesense",
    "personalization": "ms-settings:personalization",
    "darkmode": "ms-settings:colors",
}


def _tap_vks(vk: int, count: int = 1) -> int:
    """Dispatch `count` hardware media/volume key presses in one Win32 SendInput syscall."""
    if os.name != "nt" or count <= 0:
        return 0
    inputs: list[INPUT] = []
    for _ in range(min(count, 60)):
        inputs.append(INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=vk, wScan=0, dwFlags=KEYEVENTF_EXTENDEDKEY, time=0, dwExtraInfo=0))))
        inputs.append(INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=vk, wScan=0, dwFlags=KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP, time=0, dwExtraInfo=0))))
    return _send_inputs(inputs)


def _coreaudio_volume(action: str, level: int | None = None, step_pct: int = 12) -> dict[str, Any] | None:
    """Read or set real Windows CoreAudio master endpoint volume via COM IAudioEndpointVolume."""
    if os.name != "nt":
        return None
    try:
        from ctypes import POINTER, cast
        import comtypes  # type: ignore
        from comtypes import CLSCTX_ALL, COMMETHOD, GUID, IUnknown  # type: ignore

        class IAudioEndpointVolume(IUnknown):
            _iid_ = GUID("{5CDF2C82-841E-4546-9722-0CF74078229A}")
            _methods_ = [
                COMMETHOD([], ctypes.HRESULT, "RegisterControlChangeNotify", (["in"], ctypes.c_void_p, "pNotify")),
                COMMETHOD([], ctypes.HRESULT, "UnregisterControlChangeNotify", (["in"], ctypes.c_void_p, "pNotify")),
                COMMETHOD([], ctypes.HRESULT, "GetChannelCount", (["out"], POINTER(ctypes.c_uint), "pnChannelCount")),
                COMMETHOD([], ctypes.HRESULT, "SetMasterVolumeLevel", (["in"], ctypes.c_float, "fLevelDB"), (["in"], POINTER(GUID), "pguidEventContext")),
                COMMETHOD([], ctypes.HRESULT, "SetMasterVolumeLevelScalar", (["in"], ctypes.c_float, "fLevel"), (["in"], POINTER(GUID), "pguidEventContext")),
                COMMETHOD([], ctypes.HRESULT, "GetMasterVolumeLevel", (["out"], POINTER(ctypes.c_float), "pfLevelDB")),
                COMMETHOD([], ctypes.HRESULT, "GetMasterVolumeLevelScalar", (["out"], POINTER(ctypes.c_float), "pfLevel")),
                COMMETHOD([], ctypes.HRESULT, "SetChannelVolumeLevel", (["in"], ctypes.c_uint, "nChannel"), (["in"], ctypes.c_float, "fLevelDB"), (["in"], POINTER(GUID), "pguidEventContext")),
                COMMETHOD([], ctypes.HRESULT, "SetChannelVolumeLevelScalar", (["in"], ctypes.c_uint, "nChannel"), (["in"], ctypes.c_float, "fLevel"), (["in"], POINTER(GUID), "pguidEventContext")),
                COMMETHOD([], ctypes.HRESULT, "GetChannelVolumeLevel", (["in"], ctypes.c_uint, "nChannel"), (["out"], POINTER(ctypes.c_float), "pfLevelDB")),
                COMMETHOD([], ctypes.HRESULT, "GetChannelVolumeLevelScalar", (["in"], ctypes.c_uint, "nChannel"), (["out"], POINTER(ctypes.c_float), "pfLevel")),
                COMMETHOD([], ctypes.HRESULT, "SetMute", (["in"], ctypes.c_int, "bMute"), (["in"], POINTER(GUID), "pguidEventContext")),
                COMMETHOD([], ctypes.HRESULT, "GetMute", (["out"], POINTER(ctypes.c_int), "pbMute")),
            ]

        class IMMDevice(IUnknown):
            _iid_ = GUID("{D666063F-1587-4E43-81F1-B948E807363F}")
            _methods_ = [
                COMMETHOD([], ctypes.HRESULT, "Activate", (["in"], POINTER(GUID), "iid"), (["in"], ctypes.c_uint, "dwClsCtx"), (["in"], ctypes.c_void_p, "pActivationParams"), (["out"], POINTER(POINTER(IUnknown)), "ppInterface")),
            ]

        class IMMDeviceEnumerator(IUnknown):
            _iid_ = GUID("{A95664D2-9614-4F35-A746-DE8DB63617E6}")
            _methods_ = [
                COMMETHOD([], ctypes.HRESULT, "EnumAudioEndpoints", (["in"], ctypes.c_int, "dataFlow"), (["in"], ctypes.c_uint, "dwStateMask"), (["out"], POINTER(ctypes.c_void_p), "ppDevices")),
                COMMETHOD([], ctypes.HRESULT, "GetDefaultAudioEndpoint", (["in"], ctypes.c_int, "dataFlow"), (["in"], ctypes.c_int, "role"), (["out"], POINTER(POINTER(IMMDevice)), "ppEndpoint")),
            ]

        CLSID_MMDeviceEnumerator = GUID("{BCDE0395-E52F-467C-8E3D-C4579291692E}")
        comtypes.CoInitialize()
        try:
            enum = comtypes.CoCreateInstance(CLSID_MMDeviceEnumerator, IMMDeviceEnumerator, CLSCTX_ALL)
            dev = enum.GetDefaultAudioEndpoint(0, 1)
            iface = dev.Activate(ctypes.byref(IAudioEndpointVolume._iid_), CLSCTX_ALL, None)
            ep = cast(iface, POINTER(IAudioEndpointVolume))

            cur_pct = int(round(float(ep.GetMasterVolumeLevelScalar()) * 100.0))
            cur_mute = bool(ep.GetMute())
            act = action.lower().strip()

            if act == "get":
                return {"ok": True, "via": "coreaudio", "level": cur_pct, "muted": cur_mute}
            if act in {"full", "max", "100"} or (act == "set" and level is not None and int(level) >= 100):
                ep.SetMute(0, None)
                ep.SetMasterVolumeLevelScalar(1.0, None)
            elif act == "mute":
                ep.SetMute(1, None)
            elif act == "unmute":
                ep.SetMute(0, None)
            elif act == "up":
                ep.SetMute(0, None)
                nxt = min(100, cur_pct + max(2, int(step_pct)))
                ep.SetMasterVolumeLevelScalar(nxt / 100.0, None)
            elif act == "down":
                nxt = max(0, cur_pct - max(2, int(step_pct)))
                ep.SetMasterVolumeLevelScalar(nxt / 100.0, None)
            elif act == "set" and level is not None:
                pct = max(0, min(100, int(level)))
                if pct > 0:
                    ep.SetMute(0, None)
                ep.SetMasterVolumeLevelScalar(pct / 100.0, None)
            else:
                return None

            verified_pct = int(round(float(ep.GetMasterVolumeLevelScalar()) * 100.0))
            verified_mute = bool(ep.GetMute())
            return {
                "ok": True,
                "via": "coreaudio",
                "action": act,
                "previous_level": cur_pct,
                "level": verified_pct,
                "muted": verified_mute,
            }
        finally:
            comtypes.CoUninitialize()
    except Exception:
        return None


def control_volume(action: str = "set", level: int | None = None, steps: int = 5) -> dict[str, Any]:
    """Adjust Windows master speaker/Bluetooth volume via CoreAudio (verified readback) with SendInput fallback."""
    ca = _coreaudio_volume(action, level=level, step_pct=max(5, int(steps) * 2))
    if ca is not None:
        return ca

    act = action.lower().strip()
    if act in {"full", "max", "100"} or (act == "set" and level is not None and int(level) >= 100):
        _tap_vks(VK_VOLUME_UP, 52)
        return {"ok": True, "via": "sendinput_fallback", "action": "full", "level": 100}
    if act == "mute":
        _tap_vks(VK_VOLUME_MUTE, 1)
        return {"ok": True, "via": "sendinput_fallback", "action": "mute"}
    if act == "unmute":
        _tap_vks(VK_VOLUME_UP, 1)
        _tap_vks(VK_VOLUME_DOWN, 1)
        return {"ok": True, "via": "sendinput_fallback", "action": "unmute"}
    if act == "up":
        n = max(1, min(25, int(steps)))
        _tap_vks(VK_VOLUME_UP, n)
        return {"ok": True, "via": "sendinput_fallback", "action": "up", "approx_delta_pct": n * 2}
    if act == "down":
        n = max(1, min(25, int(steps)))
        _tap_vks(VK_VOLUME_DOWN, n)
        return {"ok": True, "via": "sendinput_fallback", "action": "down", "approx_delta_pct": -(n * 2)}
    if act == "set" and level is not None:
        pct = max(0, min(100, int(level)))
        _tap_vks(VK_VOLUME_DOWN, 52)
        if pct > 0:
            _tap_vks(VK_VOLUME_UP, max(1, round(pct / 2)))
        return {"ok": True, "via": "sendinput_fallback", "action": "set", "level": pct}
    return {"ok": False, "error": f"Unsupported volume action '{action}' (use get/set/full/mute/unmute/up/down)."}


def control_media(action: str = "play_pause") -> dict[str, Any]:
    """Send Windows system media transport control keys."""
    act = action.lower().strip()
    vk_map = {
        "play_pause": VK_MEDIA_PLAY_PAUSE,
        "play": VK_MEDIA_PLAY_PAUSE,
        "pause": VK_MEDIA_PLAY_PAUSE,
        "next": VK_MEDIA_NEXT_TRACK,
        "previous": VK_MEDIA_PREV_TRACK,
        "prev": VK_MEDIA_PREV_TRACK,
        "stop": VK_MEDIA_STOP,
    }
    vk = vk_map.get(act)
    if not vk:
        return {"ok": False, "error": f"Unsupported media action '{action}'."}
    _tap_vks(vk, 1)
    return {"ok": True, "action": act}


def control_brightness(action: str = "get", level: int | None = None, step: int = 15) -> dict[str, Any]:
    """Read or set laptop internal display brightness via Windows WMI."""
    if os.name != "nt":
        return {"ok": False, "error": "Brightness control requires Windows."}
    act = action.lower().strip()
    try:
        cur_p = subprocess.run(
            ["powershell", "-NoProfile", "-Command", "(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness).CurrentBrightness"],
            capture_output=True, text=True, timeout=4,
        )
        cur_txt = (cur_p.stdout or "").strip()
        cur_val = int(cur_txt.splitlines()[0]) if cur_txt and cur_txt.splitlines()[0].isdigit() else None
    except Exception:
        cur_val = None

    if act == "get":
        if cur_val is None:
            return {"ok": False, "error": "No WMI brightness-capable internal display detected."}
        return {"ok": True, "brightness": cur_val}

    target: int | None = None
    if act in {"full", "max"}:
        target = 100
    elif act in {"low", "min", "dim"}:
        target = 25
    elif act == "up":
        target = min(100, (cur_val if cur_val is not None else 50) + max(5, int(step)))
    elif act == "down":
        target = max(10, (cur_val if cur_val is not None else 60) - max(5, int(step)))
    elif act == "set" and level is not None:
        target = max(0, min(100, int(level)))

    if target is None:
        return {"ok": False, "error": f"Unsupported brightness action '{action}'."}

    res = subprocess.run(
        ["powershell", "-NoProfile", "-Command", f"(Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightnessMethods).WmiSetBrightness(1, {target})"],
        capture_output=True, text=True, timeout=5,
    )
    if res.returncode != 0:
        return {"ok": False, "error": (res.stderr or "WMI brightness adjustment not supported on active display.").strip()}
    return {"ok": True, "action": act, "brightness": target}


class _SYSTEM_POWER_STATUS(ctypes.Structure):
    _fields_ = [
        ("ACLineStatus", ctypes.c_byte),
        ("BatteryFlag", ctypes.c_byte),
        ("BatteryLifePercent", ctypes.c_byte),
        ("SystemStatusFlag", ctypes.c_byte),
        ("BatteryLifeTime", wintypes.DWORD),
        ("BatteryFullLifeTime", wintypes.DWORD),
    ]


def get_system_status() -> dict[str, Any]:
    """Return live CPU, RAM, battery, and active window telemetry."""
    info: dict[str, Any] = {"ok": True}
    try:
        import psutil  # type: ignore

        vm = psutil.virtual_memory()
        info["cpu_percent"] = psutil.cpu_percent(interval=0.05)
        info["ram_used_mb"] = round(vm.used / (1024 * 1024), 1)
        info["ram_total_mb"] = round(vm.total / (1024 * 1024), 1)
        info["ram_percent"] = vm.percent
    except Exception:
        pass
    if os.name == "nt":
        st = _SYSTEM_POWER_STATUS()
        if ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(st)):
            pct = int(st.BatteryLifePercent)
            info["battery_percent"] = None if pct == 255 else pct
            info["ac_plugged_in"] = bool(st.ACLineStatus == 1)
    return info


def open_settings_panel(panel: str) -> dict[str, Any]:
    """Open a Windows 11 Settings page cleanly."""
    key = panel.lower().strip().replace(" ", "")
    uri = _SETTINGS_URIS.get(key)
    if not uri:
        if key.startswith("ms-settings:"):
            uri = key
        else:
            return {"ok": False, "error": f"Unknown settings panel '{panel}'. Supported: {sorted(_SETTINGS_URIS)}"}
    if os.name == "nt":
        os.startfile(uri)  # type: ignore[attr-defined]
        return {"ok": True, "panel": key, "uri": uri}
    return {"ok": False, "error": "Windows required."}


def control_power(action: str) -> dict[str, Any]:
    """Execute a Windows power operation (lock, sleep, shutdown, restart, abort)."""
    if os.name != "nt":
        return {"ok": False, "error": "Power control requires Windows."}
    act = action.lower().strip()
    if act == "lock":
        ok = bool(user32.LockWorkStation())
        return {"ok": ok, "action": "lock"}
    if act == "sleep":
        subprocess.Popen(["rundll32.exe", "powrprof.dll,SetSuspendState", "0,1,0"], shell=False)
        return {"ok": True, "action": "sleep"}
    if act == "shutdown":
        subprocess.Popen(["shutdown", "/s", "/t", "10", "/c", "JARVIS scheduled shutdown"], shell=False)
        return {"ok": True, "action": "shutdown", "delay_s": 10}
    if act == "restart":
        subprocess.Popen(["shutdown", "/r", "/t", "10", "/c", "JARVIS scheduled restart"], shell=False)
        return {"ok": True, "action": "restart", "delay_s": 10}
    if act == "abort":
        r = subprocess.run(["shutdown", "/a"], capture_output=True, text=True, timeout=4)
        return {"ok": r.returncode == 0, "action": "abort", "detail": (r.stdout or r.stderr).strip()}
    return {"ok": False, "error": f"Unsupported power action '{action}'."}
