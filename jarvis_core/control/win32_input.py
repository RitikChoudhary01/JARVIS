"""DPI-aware Win32 SendInput and window management primitives for Windows 11.

Provides fast, non-blocking OS-level input (Unicode typing, key combos, smooth
interpolated mouse movement, clicks, drags, vertical/horizontal scrolling) and
window lifecycle control without relying on fragile hardcoded sleeps.
"""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import os
from pathlib import Path
import shutil
import subprocess
import time
from typing import Any

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32
psapi = ctypes.windll.psapi

_DPI_INITIALIZED = False

INPUT_MOUSE = 0
INPUT_KEYBOARD = 1
OUR_TAG = 0x4A525653  # 'JRVS' dwExtraInfo tag so input hooks distinguish agent vs human input

KEYEVENTF_EXTENDEDKEY = 0x0001
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004

MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_RIGHTDOWN = 0x0008
MOUSEEVENTF_RIGHTUP = 0x0010
MOUSEEVENTF_MIDDLEDOWN = 0x0020
MOUSEEVENTF_MIDDLEUP = 0x0040
MOUSEEVENTF_WHEEL = 0x0800
MOUSEEVENTF_HWHEEL = 0x01000
MOUSEEVENTF_VIRTUALDESK = 0x4000
MOUSEEVENTF_ABSOLUTE = 0x8000

SW_RESTORE = 9
SW_MINIMIZE = 6
SW_MAXIMIZE = 3
SW_SHOW = 5
WM_CLOSE = 0x0010

SM_XVIRTUALSCREEN = 76
SM_YVIRTUALSCREEN = 77
SM_CXVIRTUALSCREEN = 78
SM_CYVIRTUALSCREEN = 79

MODIFIER_VKS: tuple[int, ...] = (
    0x10,  # VK_SHIFT
    0xA0,  # VK_LSHIFT
    0xA1,  # VK_RSHIFT
    0x11,  # VK_CONTROL
    0xA2,  # VK_LCONTROL
    0xA3,  # VK_RCONTROL
    0x12,  # VK_MENU (Alt)
    0xA4,  # VK_LMENU
    0xA5,  # VK_RMENU
    0x5B,  # VK_LWIN
    0x5C,  # VK_RWIN
)

EXTENDED_VKS: set[int] = {
    0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28,  # PageUp/Down, End, Home, Arrows
    0x2D, 0x2E, 0x5B, 0x5C, 0x5D, 0x6F, 0xA3, 0xA5,  # Ins, Del, Win, Apps, Divide, RCtrl, RAlt
}

VK_MAP: dict[str, int] = {
    "backspace": 0x08, "back": 0x08,
    "tab": 0x09,
    "enter": 0x0D, "return": 0x0D,
    "shift": 0x10, "lshift": 0xA0, "rshift": 0xA1,
    "ctrl": 0x11, "control": 0x11, "lctrl": 0xA2, "rctrl": 0xA3,
    "alt": 0x12, "menu": 0x12, "lalt": 0xA4, "ralt": 0xA5,
    "pause": 0x13, "capslock": 0x14,
    "esc": 0x1B, "escape": 0x1B,
    "space": 0x20, " ": 0x20,
    "pageup": 0x21, "pgup": 0x21,
    "pagedown": 0x22, "pgdn": 0x22,
    "end": 0x23, "home": 0x24,
    "left": 0x25, "up": 0x26, "right": 0x27, "down": 0x28,
    "printscreen": 0x2C, "insert": 0x2D, "del": 0x2E, "delete": 0x2E,
    "win": 0x5B, "lwin": 0x5B, "super": 0x5B, "rwin": 0x5C,
    "f1": 0x70, "f2": 0x71, "f3": 0x72, "f4": 0x73,
    "f5": 0x74, "f6": 0x75, "f7": 0x76, "f8": 0x77,
    "f9": 0x78, "f10": 0x79, "f11": 0x7A, "f12": 0x7B,
}

APP_ALIASES: dict[str, list[str]] = {
    "notepad": ["notepad.exe"],
    "calc": ["calc.exe"],
    "calculator": ["calc.exe"],
    "paint": ["mspaint.exe"],
    "explorer": ["explorer.exe"],
    "terminal": ["wt.exe", "cmd.exe"],
    "cmd": ["cmd.exe"],
    "powershell": ["powershell.exe"],
    "edge": ["msedge.exe"],
    "chrome": ["chrome.exe"],
    "google chrome": ["chrome.exe"],
    "vscode": ["code"],
    "code": ["code"],
    "antigravity": ["antigravity"],
    "settings": ["cmd", "/c", "start", "ms-settings:"],
}


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", wintypes.LONG),
        ("dy", wintypes.LONG),
        ("mouseData", wintypes.DWORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wintypes.WORD),
        ("wScan", wintypes.WORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class HARDWAREINPUT(ctypes.Structure):
    _fields_ = [
        ("uMsg", wintypes.DWORD),
        ("wParamL", wintypes.WORD),
        ("wParamH", wintypes.WORD),
    ]


class _INPUT_UNION(ctypes.Union):
    _fields_ = [
        ("mi", MOUSEINPUT),
        ("ki", KEYBDINPUT),
        ("hi", HARDWAREINPUT),
    ]


class INPUT(ctypes.Structure):
    _fields_ = [
        ("type", wintypes.DWORD),
        ("union", _INPUT_UNION),
    ]


def ensure_dpi_awareness() -> None:
    """Enable Per-Monitor DPI awareness so screen pixels match logical coordinates."""
    global _DPI_INITIALIZED
    if _DPI_INITIALIZED or os.name != "nt":
        return
    try:
        # 2 = PROCESS_PER_MONITOR_DPI_AWARE
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:
        try:
            user32.SetProcessDPIAware()
        except Exception:
            pass
    _DPI_INITIALIZED = True


def _send_inputs(events: list[INPUT]) -> int:
    if not events:
        return 0
    arr = (INPUT * len(events))(*events)
    return int(user32.SendInput(len(events), arr, ctypes.sizeof(INPUT)))


class _MONITORINFOEXW(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("rcMonitor", wintypes.RECT),
        ("rcWork", wintypes.RECT),
        ("dwFlags", wintypes.DWORD),
        ("szDevice", wintypes.WCHAR * 32),
    ]


def list_displays() -> list[dict[str, Any]]:
    """Enumerate physical Windows monitors via EnumDisplayMonitors (Freefall pattern)."""
    ensure_dpi_awareness()
    found: list[dict[str, Any]] = []
    EnumMonProc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HMONITOR, wintypes.HDC, ctypes.POINTER(wintypes.RECT), wintypes.LPARAM)

    def _collect(hmon: int, _hdc: int, _rect: Any, _lparam: int) -> bool:
        info = _MONITORINFOEXW()
        info.cbSize = ctypes.sizeof(_MONITORINFOEXW)
        if user32.GetMonitorInfoW(hmon, ctypes.byref(info)):
            r = info.rcMonitor
            found.append({
                "index": len(found) + 1,
                "device": info.szDevice,
                "left": int(r.left),
                "top": int(r.top),
                "width": int(r.right - r.left),
                "height": int(r.bottom - r.top),
                "is_primary": bool(info.dwFlags & 1),
            })
        return True

    cb = EnumMonProc(_collect)
    user32.EnumDisplayMonitors(None, None, cb, 0)
    found.sort(key=lambda d: (not d["is_primary"], d["left"], d["top"]))
    for idx, d in enumerate(found, start=1):
        d["index"] = idx
    return found or [{"index": 1, "device": "PRIMARY", "left": 0, "top": 0, "width": 1920, "height": 1080, "is_primary": True}]


class DisplayMapping:
    """Pure math mapping between norm1000 / screenshot pixels and physical Windows desktop coordinates."""

    def __init__(self, shot_w: int, shot_h: int, origin_x: int, origin_y: int, width_pt: int, height_pt: int) -> None:
        self.shot_w = max(1, int(shot_w))
        self.shot_h = max(1, int(shot_h))
        self.origin_x = int(origin_x)
        self.origin_y = int(origin_y)
        self.width_pt = max(1, int(width_pt))
        self.height_pt = max(1, int(height_pt))

    @classmethod
    def for_monitor(cls, monitor_index: int = 1, shot_w: int = 1000, shot_h: int = 1000) -> "DisplayMapping":
        mons = list_displays()
        mon = next((m for m in mons if m["index"] == monitor_index), mons[0])
        return cls(shot_w, shot_h, mon["left"], mon["top"], mon["width"], mon["height"])

    def norm1000_to_global(self, nx: float, ny: float) -> tuple[int, int]:
        nx = max(0.0, min(999.9, float(nx)))
        ny = max(0.0, min(999.9, float(ny)))
        gx = self.origin_x + (nx + 0.5) * self.width_pt / 1000.0
        gy = self.origin_y + (ny + 0.5) * self.height_pt / 1000.0
        return int(round(gx)), int(round(gy))

    def shot_to_global(self, x: float, y: float) -> tuple[int, int]:
        x = max(0.0, min(float(self.shot_w - 1), float(x)))
        y = max(0.0, min(float(self.shot_h - 1), float(y)))
        gx = self.origin_x + (x + 0.5) * self.width_pt / self.shot_w
        gy = self.origin_y + (y + 0.5) * self.height_pt / self.shot_h
        return int(round(gx)), int(round(gy))


def _abs_virtual_coords(x: int, y: int) -> tuple[int, int]:
    vx = user32.GetSystemMetrics(SM_XVIRTUALSCREEN)
    vy = user32.GetSystemMetrics(SM_YVIRTUALSCREEN)
    vw = max(1, user32.GetSystemMetrics(SM_CXVIRTUALSCREEN))
    vh = max(1, user32.GetSystemMetrics(SM_CYVIRTUALSCREEN))
    nx = int(round(((x - vx) * 65535) / max(1, vw - 1)))
    ny = int(round(((y - vy) * 65535) / max(1, vh - 1)))
    return max(0, min(65535, nx)), max(0, min(65535, ny))


def get_cursor_pos() -> tuple[int, int]:
    ensure_dpi_awareness()
    pt = wintypes.POINT()
    user32.GetCursorPos(ctypes.byref(pt))
    return int(pt.x), int(pt.y)


def release_all_held_inputs() -> dict[str, Any]:
    """Immediately release all modifier keys and mouse buttons via SendInput."""
    ensure_dpi_awareness()
    events: list[INPUT] = []
    for vk in MODIFIER_VKS:
        flags = KEYEVENTF_KEYUP | (KEYEVENTF_EXTENDEDKEY if vk in EXTENDED_VKS else 0)
        events.append(INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=vk, wScan=0, dwFlags=flags, time=0, dwExtraInfo=0))))
    for mflag in (MOUSEEVENTF_LEFTUP, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_MIDDLEUP):
        events.append(INPUT(type=INPUT_MOUSE, union=_INPUT_UNION(mi=MOUSEINPUT(dx=0, dy=0, mouseData=0, dwFlags=mflag, time=0, dwExtraInfo=0))))
    sent = _send_inputs(events)
    return {"released": True, "events_sent": sent, "modifiers_cleared": len(MODIFIER_VKS)}


def send_unicode_text(text: str) -> int:
    """Type Unicode/ASCII text reliably and briskly via Win32 SendInput."""
    ensure_dpi_awareness()
    if not text:
        return 0
    normalized = text.replace("\r\n", "\n")
    # For very long text (>160 chars), use fast clipboard paste; otherwise high-speed paced SendInput
    if len(normalized) > 160 and set_clipboard_text(normalized):
        press_key_combo("ctrl+v")
        return len(normalized)

    total = 0
    pace = 0.0035 if len(normalized) > 1 else 0.0
    for ch in normalized:
        if ch == "\n":
            ev = [
                INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=0x0D, wScan=0x1C, dwFlags=0, time=0, dwExtraInfo=OUR_TAG))),
                INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=0x0D, wScan=0x1C, dwFlags=KEYEVENTF_KEYUP, time=0, dwExtraInfo=OUR_TAG))),
            ]
        elif ch == "\t":
            ev = [
                INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=0x09, wScan=0x0F, dwFlags=0, time=0, dwExtraInfo=OUR_TAG))),
                INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=0x09, wScan=0x0F, dwFlags=KEYEVENTF_KEYUP, time=0, dwExtraInfo=OUR_TAG))),
            ]
        else:
            code = ord(ch)
            ev = [
                INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=0, wScan=code, dwFlags=KEYEVENTF_UNICODE, time=0, dwExtraInfo=OUR_TAG))),
                INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=0, wScan=code, dwFlags=KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, time=0, dwExtraInfo=OUR_TAG))),
            ]
        total += _send_inputs(ev)
        if pace:
            time.sleep(pace)
    return total


def _resolve_vk(token: str) -> int:
    t = token.strip().lower()
    if t in VK_MAP:
        return VK_MAP[t]
    if len(t) == 1:
        vk = user32.VkKeyScanW(ord(t))
        if vk != -1:
            return vk & 0xFF
    raise ValueError(f"Unsupported key token: {token!r}")


def press_key_combo(combo: str) -> list[str]:
    """Press a single key or '+'-separated hotkey (e.g. 'ctrl+s', 'ctrl+a') with scan codes."""
    ensure_dpi_awareness()
    parts = [p.strip().lower() for p in combo.replace("{", "").replace("}", "").split("+") if p.strip()]
    if not parts:
        raise ValueError("Empty key combo")
    vks = [_resolve_vk(p) for p in parts]
    scans = [int(user32.MapVirtualKeyW(vk, 0)) for vk in vks]

    if len(vks) == 1:
        vk, sc = vks[0], scans[0]
        ext = KEYEVENTF_EXTENDEDKEY if vk in EXTENDED_VKS else 0
        _send_inputs([
            INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=vk, wScan=sc, dwFlags=ext, time=0, dwExtraInfo=0))),
            INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=vk, wScan=sc, dwFlags=ext | KEYEVENTF_KEYUP, time=0, dwExtraInfo=0))),
        ])
        return parts

    # Multi-key chord: press modifiers -> brief hold -> tap main key -> brief hold -> release modifiers
    # Ensures WinUI3/modern Windows 11 apps (e.g. Notepad) reliably register Ctrl+A / Ctrl+C / Ctrl+S.
    mods = list(zip(vks[:-1], scans[:-1]))
    key_vk, key_sc = vks[-1], scans[-1]
    key_ext = KEYEVENTF_EXTENDEDKEY if key_vk in EXTENDED_VKS else 0

    down_mods = [
        INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=vk, wScan=sc, dwFlags=(KEYEVENTF_EXTENDEDKEY if vk in EXTENDED_VKS else 0), time=0, dwExtraInfo=0)))
        for vk, sc in mods
    ]
    _send_inputs(down_mods)
    time.sleep(0.018)
    _send_inputs([
        INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=key_vk, wScan=key_sc, dwFlags=key_ext, time=0, dwExtraInfo=0))),
    ])
    time.sleep(0.015)
    _send_inputs([
        INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=key_vk, wScan=key_sc, dwFlags=key_ext | KEYEVENTF_KEYUP, time=0, dwExtraInfo=0))),
    ])
    time.sleep(0.015)
    up_mods = [
        INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=vk, wScan=sc, dwFlags=KEYEVENTF_KEYUP | (KEYEVENTF_EXTENDEDKEY if vk in EXTENDED_VKS else 0), time=0, dwExtraInfo=0)))
        for vk, sc in reversed(mods)
    ]
    _send_inputs(up_mods)
    return parts


def move_mouse(x: int, y: int, *, smooth: bool = True, duration_s: float = 0.045) -> tuple[int, int]:
    """Move mouse cursor to desktop coordinates (x, y) smoothly via SendInput."""
    ensure_dpi_awareness()
    sx, sy = get_cursor_pos()
    if not smooth or duration_s <= 0 or (abs(x - sx) < 4 and abs(y - sy) < 4):
        ax, ay = _abs_virtual_coords(x, y)
        _send_inputs([INPUT(type=INPUT_MOUSE, union=_INPUT_UNION(mi=MOUSEINPUT(dx=ax, dy=ay, mouseData=0, dwFlags=MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, time=0, dwExtraInfo=0)))])
        return get_cursor_pos()

    steps = max(4, min(10, int(duration_s / 0.007)))
    for i in range(1, steps + 1):
        t = i / steps
        # Ease-out cubic curve for human-like deceleration
        ease = 1 - (1 - t) ** 3
        cx = int(round(sx + (x - sx) * ease))
        cy = int(round(sy + (y - sy) * ease))
        ax, ay = _abs_virtual_coords(cx, cy)
        _send_inputs([INPUT(type=INPUT_MOUSE, union=_INPUT_UNION(mi=MOUSEINPUT(dx=ax, dy=ay, mouseData=0, dwFlags=MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, time=0, dwExtraInfo=0)))])
        time.sleep(duration_s / steps)
    return get_cursor_pos()


def click_mouse(x: int | None = None, y: int | None = None, *, button: str = "left", clicks: int = 1, smooth: bool = True) -> dict[str, Any]:
    """Move (if coordinates provided) and click mouse button."""
    ensure_dpi_awareness()
    if x is not None and y is not None:
        move_mouse(int(x), int(y), smooth=smooth)
    cx, cy = get_cursor_pos()
    btn = button.lower().strip()
    if btn == "right":
        down_f, up_f = MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP
    elif btn == "middle":
        down_f, up_f = MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP
    else:
        down_f, up_f = MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP
        btn = "left"

    count = max(1, min(int(clicks), 3))
    for i in range(count):
        _send_inputs([
            INPUT(type=INPUT_MOUSE, union=_INPUT_UNION(mi=MOUSEINPUT(dx=0, dy=0, mouseData=0, dwFlags=down_f, time=0, dwExtraInfo=0))),
            INPUT(type=INPUT_MOUSE, union=_INPUT_UNION(mi=MOUSEINPUT(dx=0, dy=0, mouseData=0, dwFlags=up_f, time=0, dwExtraInfo=0))),
        ])
        if i + 1 < count:
            time.sleep(0.04)
    return {"x": cx, "y": cy, "button": btn, "clicks": count}


def drag_mouse(x1: int, y1: int, x2: int, y2: int, *, button: str = "left", duration_s: float = 0.2) -> dict[str, Any]:
    """Drag from (x1, y1) to (x2, y2) smoothly."""
    ensure_dpi_awareness()
    move_mouse(int(x1), int(y1), smooth=True, duration_s=0.06)
    down_f = MOUSEEVENTF_RIGHTDOWN if button == "right" else MOUSEEVENTF_LEFTDOWN
    up_f = MOUSEEVENTF_RIGHTUP if button == "right" else MOUSEEVENTF_LEFTUP
    _send_inputs([INPUT(type=INPUT_MOUSE, union=_INPUT_UNION(mi=MOUSEINPUT(dx=0, dy=0, mouseData=0, dwFlags=down_f, time=0, dwExtraInfo=0)))])
    time.sleep(0.03)
    move_mouse(int(x2), int(y2), smooth=True, duration_s=duration_s)
    time.sleep(0.03)
    _send_inputs([INPUT(type=INPUT_MOUSE, union=_INPUT_UNION(mi=MOUSEINPUT(dx=0, dy=0, mouseData=0, dwFlags=up_f, time=0, dwExtraInfo=0)))])
    return {"from": [x1, y1], "to": [x2, y2], "button": button}


def scroll_mouse(amount: int, *, direction: str = "down", horizontal: bool = False) -> dict[str, Any]:
    """Scroll vertically or horizontally in wheel notches (120 units/notch)."""
    ensure_dpi_awareness()
    notches = abs(int(amount))
    delta = (notches * 120) if notches <= 25 else notches
    d = direction.lower().strip()
    if horizontal:
        signed = delta if d == "right" else -delta
        flag = MOUSEEVENTF_HWHEEL
    else:
        signed = -delta if d == "down" else delta
        flag = MOUSEEVENTF_WHEEL
    _send_inputs([
        INPUT(type=INPUT_MOUSE, union=_INPUT_UNION(mi=MOUSEINPUT(dx=0, dy=0, mouseData=ctypes.c_uint32(signed).value, dwFlags=flag, time=0, dwExtraInfo=0)))
    ])
    return {"direction": d, "horizontal": horizontal, "delta": signed}


def _process_name_for_pid(pid: int) -> str:
    if not pid:
        return ""
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    h = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not h:
        return ""
    try:
        buf = ctypes.create_unicode_buffer(260)
        size = wintypes.DWORD(260)
        if kernel32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size)):
            return Path(buf.value).name
    finally:
        kernel32.CloseHandle(h)
    return ""


def get_active_window_info() -> dict[str, Any]:
    """Return foreground window handle, title, PID, process name, and rect."""
    ensure_dpi_awareness()
    hwnd = int(user32.GetForegroundWindow() or 0)
    # Windows briefly returns 0 during UWP/window focus transitions; retry briefly
    for _ in range(3):
        if hwnd:
            break
        time.sleep(0.025)
        hwnd = int(user32.GetForegroundWindow() or 0)
    if not hwnd:
        return {"hwnd": 0, "title": "", "pid": 0, "application": "", "rect": None}
    length = user32.GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(length + 1)
    user32.GetWindowTextW(hwnd, buf, length + 1)
    pid = wintypes.DWORD(0)
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    rect = wintypes.RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(rect))
    return {
        "hwnd": hwnd,
        "title": buf.value,
        "pid": int(pid.value),
        "application": _process_name_for_pid(int(pid.value)),
        "rect": {
            "x": int(rect.left),
            "y": int(rect.top),
            "w": int(rect.right - rect.left),
            "h": int(rect.bottom - rect.top),
        },
    }


def list_windows() -> list[dict[str, Any]]:
    """Enumerate visible top-level windows with titles and process names."""
    ensure_dpi_awareness()
    out: list[dict[str, Any]] = []
    EnumProc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def _cb(hwnd: int, _lparam: int) -> bool:
        if not user32.IsWindowVisible(hwnd):
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        if length <= 0:
            return True
        buf = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buf, length + 1)
        title = buf.value.strip()
        if not title:
            return True
        pid = wintypes.DWORD(0)
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        rect = wintypes.RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(rect))
        out.append({
            "hwnd": int(hwnd),
            "title": title,
            "pid": int(pid.value),
            "application": _process_name_for_pid(int(pid.value)),
            "minimized": bool(user32.IsIconic(hwnd)),
            "rect": {
                "x": int(rect.left),
                "y": int(rect.top),
                "w": int(rect.right - rect.left),
                "h": int(rect.bottom - rect.top),
            },
        })
        return True

    user32.EnumWindows(EnumProc(_cb), 0)
    return out


def _find_window_candidates(target: str | int) -> list[dict[str, Any]]:
    """Find and rank matching windows, preferring UWP ApplicationFrameHost frames over CoreWindows."""
    wins = list_windows()
    if isinstance(target, int) or (isinstance(target, str) and target.isdigit()):
        want_hwnd = int(target)
        return [w for w in wins if w["hwnd"] == want_hwnd]
    q = str(target).strip().lower()
    if not q:
        return []
    matches = [w for w in wins if q in w["title"].lower() or q in w["application"].lower()]
    matches.sort(
        key=lambda w: (
            1 if w["title"].lower() == "taskbarextendeduiflyout" else 0,
            0 if w["application"].lower() == "applicationframehost.exe" else 1,
            0 if q in w["title"].lower() else 1,
            0 if not w.get("minimized") else 1,
        )
    )
    return matches


def _focus_hwnd(hwnd: int) -> bool:
    if user32.IsIconic(hwnd):
        user32.ShowWindow(hwnd, SW_RESTORE)
    else:
        user32.ShowWindow(hwnd, SW_SHOW)

    try:
        user32.AllowSetForegroundWindow(-1)
    except Exception:
        pass

    fg = user32.GetForegroundWindow()
    cur_tid = kernel32.GetCurrentThreadId()
    fg_tid = user32.GetWindowThreadProcessId(fg, None) if fg else 0
    target_tid = user32.GetWindowThreadProcessId(hwnd, None)
    if fg_tid and fg_tid != cur_tid:
        user32.AttachThreadInput(fg_tid, cur_tid, True)
    if target_tid and target_tid != cur_tid:
        user32.AttachThreadInput(target_tid, cur_tid, True)

    user32.BringWindowToTop(hwnd)
    user32.SetForegroundWindow(hwnd)
    # If Windows background-focus lock ignored SetForegroundWindow, briefly tap Alt (standard Win32 unlock)
    if int(user32.GetForegroundWindow() or 0) != hwnd:
        VK_MENU = 0x12
        _send_inputs([
            INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=VK_MENU, wScan=0x38, dwFlags=0, time=0, dwExtraInfo=OUR_TAG))),
            INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=KEYBDINPUT(wVk=VK_MENU, wScan=0x38, dwFlags=KEYEVENTF_KEYUP, time=0, dwExtraInfo=OUR_TAG))),
        ])
        time.sleep(0.02)
        user32.BringWindowToTop(hwnd)
        user32.SetForegroundWindow(hwnd)

    if fg_tid and fg_tid != cur_tid:
        user32.AttachThreadInput(fg_tid, cur_tid, False)
    if target_tid and target_tid != cur_tid:
        user32.AttachThreadInput(target_tid, cur_tid, False)

    for _ in range(6):
        if int(user32.GetForegroundWindow() or 0) == hwnd:
            return True
        time.sleep(0.025)
    return int(user32.GetForegroundWindow() or 0) == hwnd


def focus_window(target: str | int) -> dict[str, Any]:
    """Bring an existing window matching HWND or title/app substring to foreground."""
    ensure_dpi_awareness()
    candidates = _find_window_candidates(target)
    if not candidates:
        return {"ok": False, "error": f"No open window matching {target!r}"}

    last_match = candidates[0]
    for match in candidates[:3]:
        last_match = match
        if _focus_hwnd(int(match["hwnd"])):
            return {"ok": True, "window": match, "foreground_confirmed": True}
    return {"ok": True, "window": last_match, "foreground_confirmed": False}


def set_window_state(target: str | int, *, state: str) -> dict[str, Any]:
    """Minimize, maximize, restore, or close a window."""
    st = state.lower().strip()
    if st == "close":
        cands = _find_window_candidates(target)
        win = cands[0] if cands else None
    else:
        res = focus_window(target)
        win = res.get("window")
    if not win:
        return {"ok": False, "error": f"Window not found: {target!r}"}
    hwnd = int(win["hwnd"])
    if st == "minimize":
        user32.ShowWindow(hwnd, SW_MINIMIZE)
    elif st == "maximize":
        user32.ShowWindow(hwnd, SW_MAXIMIZE)
    elif st == "restore":
        user32.ShowWindow(hwnd, SW_RESTORE)
    elif st == "close":
        user32.PostMessageW(hwnd, WM_CLOSE, 0, 0)
        deadline = time.monotonic() + 0.5
        while time.monotonic() < deadline and user32.IsWindowVisible(hwnd):
            time.sleep(0.04)
    else:
        return {"ok": False, "error": f"Unsupported state: {state}"}
    return {"ok": True, "hwnd": hwnd, "state": st, "title": win["title"]}


def resize_move_window(target: str | int, x: int, y: int, width: int, height: int) -> dict[str, Any]:
    """Reposition and resize a window."""
    wins = list_windows()
    q = str(target).strip().lower()
    win = next((w for w in wins if (q.isdigit() and w["hwnd"] == int(q)) or q in w["title"].lower() or q in w["application"].lower()), None)
    if not win:
        return {"ok": False, "error": f"Window not found: {target!r}"}
    hwnd = int(win["hwnd"])
    if user32.IsIconic(hwnd):
        user32.ShowWindow(hwnd, SW_RESTORE)
    ok = bool(user32.MoveWindow(hwnd, int(x), int(y), int(width), int(height), True))
    return {"ok": ok, "hwnd": hwnd, "rect": {"x": x, "y": y, "w": width, "h": height}}


def _configure_clipboard_ctypes() -> None:
    user32.OpenClipboard.argtypes = [wintypes.HWND]
    user32.OpenClipboard.restype = wintypes.BOOL
    user32.CloseClipboard.argtypes = []
    user32.CloseClipboard.restype = wintypes.BOOL
    user32.EmptyClipboard.argtypes = []
    user32.EmptyClipboard.restype = wintypes.BOOL
    user32.GetClipboardData.argtypes = [wintypes.UINT]
    user32.GetClipboardData.restype = ctypes.c_void_p
    user32.SetClipboardData.argtypes = [wintypes.UINT, ctypes.c_void_p]
    user32.SetClipboardData.restype = ctypes.c_void_p
    kernel32.GlobalAlloc.argtypes = [wintypes.UINT, ctypes.c_size_t]
    kernel32.GlobalAlloc.restype = ctypes.c_void_p
    kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
    kernel32.GlobalLock.restype = ctypes.c_void_p
    kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
    kernel32.GlobalUnlock.restype = wintypes.BOOL
    kernel32.GlobalFree.argtypes = [ctypes.c_void_p]
    kernel32.GlobalFree.restype = ctypes.c_void_p


_configure_clipboard_ctypes()


def get_clipboard_text() -> str:
    """Read Unicode text from the Windows clipboard safely."""
    ensure_dpi_awareness()
    CF_UNICODETEXT = 13
    if not user32.OpenClipboard(0):
        return ""
    try:
        h = user32.GetClipboardData(CF_UNICODETEXT)
        if not h:
            return ""
        ptr = kernel32.GlobalLock(h)
        if not ptr:
            return ""
        try:
            return ctypes.wstring_at(ptr)
        finally:
            kernel32.GlobalUnlock(h)
    finally:
        user32.CloseClipboard()


def set_clipboard_text(text: str) -> bool:
    """Write Unicode text to the Windows clipboard safely."""
    ensure_dpi_awareness()
    CF_UNICODETEXT = 13
    GMEM_MOVEABLE = 0x0002
    data = (text + "\0").encode("utf-16-le")
    if not user32.OpenClipboard(0):
        return False
    try:
        user32.EmptyClipboard()
        h = kernel32.GlobalAlloc(GMEM_MOVEABLE, len(data))
        if not h:
            return False
        ptr = kernel32.GlobalLock(h)
        if not ptr:
            kernel32.GlobalFree(h)
            return False
        ctypes.memmove(ptr, data, len(data))
        kernel32.GlobalUnlock(h)
        if not user32.SetClipboardData(CF_UNICODETEXT, h):
            kernel32.GlobalFree(h)
            return False
        return True
    finally:
        user32.CloseClipboard()


def _find_chrome_exe() -> str | None:
    candidates = [
        Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
        Path(r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"),
        Path(os.environ.get("LOCALAPPDATA", "")) / r"Google\Chrome\Application\chrome.exe",
    ]
    for c in candidates:
        if c.is_file():
            return str(c)
    return shutil.which("chrome")


def launch_application(target: str) -> dict[str, Any]:
    """Focus existing window, open a URL in Chrome, or launch a verified local app."""
    q = target.strip()
    if not q:
        return {"ok": False, "error": "Empty application target"}

    low = q.lower()
    if low.startswith(("http://", "https://")):
        chrome = _find_chrome_exe()
        if chrome:
            proc = subprocess.Popen([chrome, q], shell=False)
            deadline = time.monotonic() + 1.8
            while time.monotonic() < deadline:
                time.sleep(0.15)
                res_f = focus_window("chrome")
                if res_f.get("ok") and res_f.get("foreground_confirmed"):
                    return {"ok": True, "resolved": "chrome_url", "pid": proc.pid, "url": q, "window": res_f.get("window")}
            return {"ok": True, "resolved": "chrome_url", "pid": proc.pid, "url": q}
        proc = subprocess.Popen(["cmd", "/c", "start", "", q], shell=False)
        return {"ok": True, "resolved": "shell_url", "pid": proc.pid, "url": q}

    if low not in APP_ALIASES:
        existing = focus_window(q)
        if existing.get("ok"):
            return {"ok": True, "resolved": "focused_existing", **existing}
    else:
        existing = focus_window(q)
        if existing.get("ok"):
            return {"ok": True, "resolved": "focused_existing", **existing}

    if low in APP_ALIASES:
        cmd = APP_ALIASES[low]
        if cmd[0] == "chrome.exe":
            chrome = _find_chrome_exe()
            if chrome:
                cmd = [chrome]
        proc = subprocess.Popen(cmd, shell=False)
        # Wait up to 2.2s for the launched app window to actually appear and gain foreground focus
        deadline = time.monotonic() + 2.2
        hint = low.replace("google ", "").replace("calculator", "calc").split()[0]
        while time.monotonic() < deadline:
            res_f = focus_window(hint)
            if res_f.get("ok"):
                return {"ok": True, "resolved": "launched_and_focused", "pid": proc.pid, **res_f}
            time.sleep(0.08)
        return {"ok": True, "resolved": "launched", "pid": proc.pid, "command": cmd}

    expanded = Path(os.path.expanduser(q))
    if expanded.exists() or low.startswith("ms-settings:") or shutil.which(q):
        try:
            proc = subprocess.Popen([str(expanded) if expanded.exists() else q], shell=False)
            return {"ok": True, "resolved": "launched", "pid": proc.pid, "target": q}
        except Exception:
            proc = subprocess.Popen(["cmd", "/c", "start", "", q], shell=False)
            return {"ok": True, "resolved": "shell_start", "pid": proc.pid, "target": q}

    return {"ok": False, "error": f"Unknown application or target: {q!r}"}
