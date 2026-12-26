"""JARVIS Desktop Launcher & System Tray for the New jarvis_core Architecture.

Starts cleanly with zero visible terminals:
  * jarvis_core FastAPI & WebSocket server (:8844)
  * Next.js UI & Gateway (:3000)
  * Node Voice Microservice (:3001) & Python jarvis_voice (:8845)
  * Edge App Mode window + System Tray icon (Ctrl+Shift+A, Emergency Stop, Quit)
"""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
import urllib.request

from PIL import Image, ImageDraw

ROOT_DIR = Path(__file__).resolve().parents[1]
VOICE_VENV_PYTHON = ROOT_DIR / "jarvis_voice" / ".venv" / "Scripts" / "python.exe"
APP_DATA_DIR = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "JARVIS"
LOG_DIR = APP_DATA_DIR / "logs"
PROFILE_DIR = APP_DATA_DIR / "WebAppProfile"
ICON_PATH = APP_DATA_DIR / "jarvis.ico"

APP_URL = "http://127.0.0.1:3000"
CORE_PING_URL = "http://127.0.0.1:8844/ping"

EDGE_CANDIDATES = [
    Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
    Path(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
]

WM_USER = 0x0400
WM_TRAYICON = WM_USER + 20
WM_HOTKEY = 0x0312
WM_COMMAND = 0x0111
WM_DESTROY = 0x0002
WM_LBUTTONDBLCLK = 0x0203
WM_RBUTTONUP = 0x0205

NIM_ADD = 0x00000000
NIM_DELETE = 0x00000002
NIF_MESSAGE = 0x00000001
NIF_ICON = 0x00000002
NIF_TIP = 0x00000004

MOD_CONTROL = 0x0002
MOD_SHIFT = 0x0004
MOD_NOREPEAT = 0x4000
HOTKEY_OPEN_ID = 1

CMD_OPEN = 1001
CMD_ESTOP = 1002
CMD_EXIT = 1005

IMAGE_ICON = 1
LR_LOADFROMFILE = 0x0010
MF_STRING = 0x0000
MF_SEPARATOR = 0x0800
TPM_RIGHTBUTTON = 0x0002
CREATE_NO_WINDOW = 0x08000000


def ensure_jarvis_icon() -> Path:
    APP_DATA_DIR.mkdir(parents=True, exist_ok=True)
    if ICON_PATH.is_file() and ICON_PATH.stat().st_size > 200:
        return ICON_PATH

    size = 128
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.ellipse((4, 4, size - 4, size - 4), fill=(12, 12, 16, 255), outline=(245, 158, 11, 255), width=6)
    draw.ellipse((22, 22, size - 22, size - 22), outline=(56, 189, 248, 220), width=4)
    draw.ellipse((44, 44, size - 44, size - 44), fill=(245, 158, 11, 255))
    img.save(ICON_PATH, format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])
    return ICON_PATH


def _port_open(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.4)
        return s.connect_ex(("127.0.0.1", port)) == 0


def _http_ok(url: str, timeout: float = 1.0) -> bool:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            return 200 <= resp.status < 400
    except Exception:
        return False


def _find_edge() -> Path:
    for c in EDGE_CANDIDATES:
        if c.is_file():
            return c
    raise FileNotFoundError("Microsoft Edge (msedge.exe) not found.")


class JarvisSupervisor:
    def __init__(self) -> None:
        self.owned_procs: list[subprocess.Popen] = []

    def ensure_services_running(self) -> None:
        LOG_DIR.mkdir(parents=True, exist_ok=True)

        # 1. Start jarvis_core (:8844)
        if not _port_open(8844):
            core_log = open(LOG_DIR / "jarvis_core.log", "a", encoding="utf-8")
            p = subprocess.Popen(
                [sys.executable, "-m", "uvicorn", "jarvis_core.server:app", "--host", "127.0.0.1", "--port", "8844"],
                cwd=str(ROOT_DIR),
                stdout=core_log,
                stderr=core_log,
                creationflags=CREATE_NO_WINDOW,
            )
            self.owned_procs.append(p)

        # 2. Start Next.js UI (:3000)
        if not _port_open(3000):
            web_log = open(LOG_DIR / "web.log", "a", encoding="utf-8")
            next_cli = ROOT_DIR / "node_modules" / "next" / "dist" / "bin" / "next"
            has_build = (ROOT_DIR / ".next" / "BUILD_ID").is_file()
            mode = "start" if has_build else "dev"
            p = subprocess.Popen(
                ["node", str(next_cli), mode, "-H", "127.0.0.1", "-p", "3000"],
                cwd=str(ROOT_DIR),
                stdout=web_log,
                stderr=web_log,
                creationflags=CREATE_NO_WINDOW,
            )
            self.owned_procs.append(p)

        # 3. Start Node Voice Service (:3001)
        voice_dir = ROOT_DIR / "mini-services" / "voice"
        if not _port_open(3001) and (voice_dir / "index.ts").is_file():
            voice_log = open(LOG_DIR / "voice.log", "a", encoding="utf-8")
            p = subprocess.Popen(
                ["node", "--experimental-strip-types", "index.ts"],
                cwd=str(voice_dir),
                stdout=voice_log,
                stderr=voice_log,
                creationflags=CREATE_NO_WINDOW,
            )
            self.owned_procs.append(p)

        # 4. Start Python Real-Time Voice Engine (:8845) in headless WS mode so it never overlaps Browser Live Voice (:3001) mic/speakers
        if not _port_open(8845) and VOICE_VENV_PYTHON.is_file():
            rt_voice_log = open(LOG_DIR / "jarvis_voice.log", "a", encoding="utf-8")
            p = subprocess.Popen(
                [str(VOICE_VENV_PYTHON), "-m", "jarvis_voice.app.main", "--headless"],
                cwd=str(ROOT_DIR),
                stdout=rt_voice_log,
                stderr=rt_voice_log,
                creationflags=CREATE_NO_WINDOW,
            )
            self.owned_procs.append(p)

        deadline = time.time() + 20.0
        while time.time() < deadline:
            if _http_ok(APP_URL) and _http_ok(CORE_PING_URL):
                break
            time.sleep(0.35)

    def open_app_window(self) -> None:
        PROFILE_DIR.mkdir(parents=True, exist_ok=True)
        edge = _find_edge()
        subprocess.Popen(
            [
                str(edge),
                f"--app={APP_URL}",
                f"--user-data-dir={PROFILE_DIR}",
                "--no-first-run",
                "--no-default-browser-check",
                "--window-size=1320,860",
            ],
            cwd=str(ROOT_DIR),
        )

    def trigger_emergency_stop(self) -> None:
        try:
            req = urllib.request.Request(
                "http://127.0.0.1:8844/emergency-stop",
                data=b'{"reason":"Tray Emergency Stop"}',
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            urllib.request.urlopen(req, timeout=1.5).close()
        except Exception:
            pass

    def shutdown(self) -> None:
        for p in self.owned_procs:
            try:
                if p.poll() is None:
                    p.terminate()
            except Exception:
                pass
        time.sleep(0.3)
        for p in self.owned_procs:
            try:
                if p.poll() is None:
                    p.kill()
            except Exception:
                pass


user32 = ctypes.windll.user32
shell32 = ctypes.windll.shell32
kernel32 = ctypes.windll.kernel32
WNDPROC = ctypes.WINFUNCTYPE(ctypes.c_longlong, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)


class WNDCLASSW(ctypes.Structure):
    _fields_ = [
        ("style", wintypes.UINT),
        ("lpfnWndProc", WNDPROC),
        ("cbClsExtra", ctypes.c_int),
        ("cbWndExtra", ctypes.c_int),
        ("hInstance", wintypes.HINSTANCE),
        ("hIcon", wintypes.HICON),
        ("hCursor", wintypes.HANDLE),
        ("hbrBackground", wintypes.HBRUSH),
        ("lpszMenuName", wintypes.LPCWSTR),
        ("lpszClassName", wintypes.LPCWSTR),
    ]


class NOTIFYICONDATAW(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("hWnd", wintypes.HWND),
        ("uID", wintypes.UINT),
        ("uFlags", wintypes.UINT),
        ("uCallbackMessage", wintypes.UINT),
        ("hIcon", wintypes.HICON),
        ("szTip", wintypes.WCHAR * 128),
        ("dwState", wintypes.DWORD),
        ("dwStateMask", wintypes.DWORD),
        ("szInfo", wintypes.WCHAR * 256),
        ("uVersion", wintypes.UINT),
        ("szInfoTitle", wintypes.WCHAR * 64),
        ("dwInfoFlags", wintypes.DWORD),
    ]


def run_tray(sup: JarvisSupervisor, icon_path: Path) -> None:
    hinst = kernel32.GetModuleHandleW(None)
    hicon = user32.LoadImageW(None, str(icon_path), IMAGE_ICON, 32, 32, LR_LOADFROMFILE)

    def show_menu(hwnd: wintypes.HWND) -> None:
        menu = user32.CreatePopupMenu()
        user32.AppendMenuW(menu, MF_STRING, CMD_OPEN, "Open JARVIS App (Ctrl+Shift+A)")
        user32.AppendMenuW(menu, MF_STRING, CMD_ESTOP, "Emergency Stop Desktop Actions")
        user32.AppendMenuW(menu, MF_SEPARATOR, 0, None)
        user32.AppendMenuW(menu, MF_STRING, CMD_EXIT, "Quit JARVIS")
        pt = wintypes.POINT()
        user32.GetCursorPos(ctypes.byref(pt))
        user32.SetForegroundWindow(hwnd)
        user32.TrackPopupMenu(menu, TPM_RIGHTBUTTON, pt.x, pt.y, 0, hwnd, None)
        user32.DestroyMenu(menu)

    def wnd_proc(hwnd, msg, wparam, lparam):
        if msg == WM_TRAYICON:
            if lparam == WM_LBUTTONDBLCLK:
                sup.open_app_window()
            elif lparam == WM_RBUTTONUP:
                show_menu(hwnd)
            return 0
        if msg == WM_HOTKEY and wparam == HOTKEY_OPEN_ID:
            sup.open_app_window()
            return 0
        if msg == WM_COMMAND:
            cmd = wparam & 0xFFFF
            if cmd == CMD_OPEN:
                sup.open_app_window()
            elif cmd == CMD_ESTOP:
                sup.trigger_emergency_stop()
            elif cmd == CMD_EXIT:
                user32.DestroyWindow(hwnd)
            return 0
        if msg == WM_DESTROY:
            nid = NOTIFYICONDATAW()
            nid.cbSize = ctypes.sizeof(NOTIFYICONDATAW)
            nid.hWnd = hwnd
            nid.uID = 1
            shell32.Shell_NotifyIconW(NIM_DELETE, ctypes.byref(nid))
            user32.UnregisterHotKey(hwnd, HOTKEY_OPEN_ID)
            sup.shutdown()
            user32.PostQuitMessage(0)
            return 0
        return user32.DefWindowProcW(hwnd, msg, wparam, lparam)

    proc_ref = WNDPROC(wnd_proc)
    cls = WNDCLASSW()
    cls.lpfnWndProc = proc_ref
    cls.hInstance = hinst
    cls.lpszClassName = "JarvisCoreTrayClass"
    user32.RegisterClassW(ctypes.byref(cls))

    hwnd = user32.CreateWindowExW(0, cls.lpszClassName, "JARVIS Tray", 0, 0, 0, 0, 0, None, None, hinst, None)
    nid = NOTIFYICONDATAW()
    nid.cbSize = ctypes.sizeof(NOTIFYICONDATAW)
    nid.hWnd = hwnd
    nid.uID = 1
    nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP
    nid.uCallbackMessage = WM_TRAYICON
    nid.hIcon = hicon
    nid.szTip = "JARVIS Autonomous OS (Double-click to open)"
    shell32.Shell_NotifyIconW(NIM_ADD, ctypes.byref(nid))
    user32.RegisterHotKey(hwnd, HOTKEY_OPEN_ID, MOD_CONTROL | MOD_SHIFT | MOD_NOREPEAT, ord("A"))

    msg = wintypes.MSG()
    while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
        user32.TranslateMessage(ctypes.byref(msg))
        user32.DispatchMessageW(ctypes.byref(msg))


def main() -> None:
    icon_path = ensure_jarvis_icon()
    sup = JarvisSupervisor()
    mutex = kernel32.CreateMutexW(None, False, "Local\\JarvisCoreAppMutex")
    already_running = kernel32.GetLastError() == 183
    if already_running:
        sup.ensure_services_running()
        sup.open_app_window()
        if mutex:
            kernel32.CloseHandle(mutex)
        return

    sup.ensure_services_running()
    sup.open_app_window()
    run_tray(sup, icon_path)


if __name__ == "__main__":
    main()
