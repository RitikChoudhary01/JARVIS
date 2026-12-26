"""Semantic-first ScreenState builder (Browser DOM -> Windows UIA + WinRT OCR Boxes).

Fuses Windows UIA controls with local WinRT OCR line bounding boxes so JARVIS
can click and type accurately inside ANY app (Electron, Chrome, WinUI3, Games)
without needing cloud screenshots for standard UI labels.
Also enforces DeskDive-inspired privacy guards on password fields and excluded apps.
"""

from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
import time
from typing import Any, Awaitable, Callable

import cv2
import numpy as np
from pydantic import BaseModel, Field

from .capture import capture_manager
from .event_cache import hwnd_control_cache

BROWSER_APPS = {"chrome.exe", "msedge.exe", "brave.exe", "firefox.exe"}
ELECTRON_OR_WEB_APPS = BROWSER_APPS | {"antigravity ide.exe", "code.exe", "electron.exe", "discord.exe", "obsidian.exe", "spotify.exe"}
PRIVACY_EXCLUDED_APPS = {"keepass.exe", "keepassxc.exe", "1password.exe", "bitwarden.exe", "lastpass.exe"}

# Dedicated single-thread COM executor so UIA never deadlocks across worker threads.
_UIA_EXECUTOR = ThreadPoolExecutor(max_workers=1, thread_name_prefix="jarvis-uia")
_BUILD_LOCK: asyncio.Lock | None = None


async def run_on_uia_thread(fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
    """Serialize all python-uiautomation COM calls onto one dedicated STA/MTA thread."""
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(_UIA_EXECUTOR, lambda: fn(*args, **kwargs))


class ScreenDimensions(BaseModel):
    width: int = 1920
    height: int = 1080
    monitor_index: int = 1
    dpi_scale: float = Field(default=1.0, ge=0.5, le=4.0)


class ScreenElement(BaseModel):
    element_id: str
    source: str  # browser_dom | browser_a11y | windows_uia | winrt_ocr
    role_or_type: str
    label: str = ""
    automation_id: str = ""
    rect: dict[str, int] | None = None
    value: str = ""


class ScreenState(BaseModel):
    active_window: str = ""
    application: str = ""
    process_id: int = 0
    window_handle: int = 0
    browser_url: str = ""
    visible_elements: list[ScreenElement] = Field(default_factory=list)
    accessibility_elements: list[ScreenElement] = Field(default_factory=list)
    loading_state: str = "complete"
    detected_dialogs: list[str] = Field(default_factory=list)
    last_state_change: float = 0.0
    screen_dimensions: ScreenDimensions = Field(default_factory=ScreenDimensions)
    perception_confidence: float = Field(default=0.0, ge=0.0, le=1.0)
    state_version: int = 0
    perception_source: str = "none"
    ocr_text: str = ""
    perception_ms: float = 0.0
    privacy_protected: bool = False

    def has_semantic_elements(self) -> bool:
        return any(e.source in {"browser_dom", "browser_a11y", "windows_uia"} for e in self.visible_elements)


BrowserDomProvider = Callable[[], Awaitable[dict[str, Any] | None]]
_browser_dom_provider: BrowserDomProvider | None = None
_state_version = 0
_LATEST_ELEMENT_CACHE: dict[str, ScreenElement] = {}


def set_browser_dom_provider(provider: BrowserDomProvider | None) -> None:
    """Register Main Chrome Extension / CDP DOM provider."""
    global _browser_dom_provider
    _browser_dom_provider = provider


def get_cached_element(element_id: str) -> ScreenElement | None:
    key = element_id.strip().lstrip("#")
    if key in _LATEST_ELEMENT_CACHE:
        return _LATEST_ELEMENT_CACHE[key]
    if key.isdigit():
        idx = int(key) - 1
        vals = list(_LATEST_ELEMENT_CACHE.values())
        if 0 <= idx < len(vals):
            return vals[idx]
    return None


def find_cached_element_by_text(query: str) -> ScreenElement | None:
    q = query.strip().lower()
    if not q:
        return None
    # Prefer exact match, then substring match, prioritizing UIA/DOM before OCR
    ranked = sorted(
        _LATEST_ELEMENT_CACHE.values(),
        key=lambda e: (0 if e.source in ("browser_dom", "windows_uia") else 1, len(e.label)),
    )
    for el in ranked:
        if el.label.strip().lower() == q and el.rect:
            return el
    for el in ranked:
        if q in el.label.strip().lower() and el.rect:
            return el
    return None


def inspect_uia_elements(window_handle: int = 0, max_depth: int = 6, max_elements: int = 36) -> dict[str, Any]:
    """Extract interactive UI controls, key readout text, dialogs, and password protections via UIA."""
    import uiautomation as auto  # type: ignore

    elements: list[dict[str, Any]] = []
    dialogs: list[str] = []
    interactive_types = {
        "ButtonControl", "EditControl", "CheckBoxControl", "RadioButtonControl",
        "ComboBoxControl", "ListItemControl", "MenuItemControl", "TabItemControl",
        "HyperlinkControl", "SliderControl", "DocumentControl", "TreeItemControl",
    }
    skip_branch_types = {"TitleBarControl", "ScrollBarControl", "ThumbControl"}
    chrome_labels = {"Minimize", "Minimise", "Maximize", "Maximise", "Restore", "Close", "System",
                     "Minimize Calculator", "Maximize Calculator", "Close Calculator"}

    with auto.UIAutomationInitializerInThread():
        root = auto.ControlFromHandle(window_handle) if window_handle else auto.GetForegroundControl()
        if not root:
            return {"elements": [], "dialogs": []}

        queue: list[tuple[Any, int]] = [(root, 0)]
        seen = 0
        while queue and len(elements) < max_elements and seen < 170:
            ctrl, depth = queue.pop(0)
            seen += 1
            try:
                ctype = str(ctrl.ControlTypeName or "")
                if depth > 0 and ctype in skip_branch_types:
                    continue
                if depth > 0 and ctype in interactive_types:
                    name = str(ctrl.Name or "").strip()
                    aid = str(ctrl.AutomationId or "").strip()
                    if name in chrome_labels or aid in {"Minimize", "Maximize", "Close"}:
                        continue
                    if name or aid:
                        is_pw = False
                        if ctype == "EditControl":
                            try:
                                is_pw = bool(ctrl.IsPassword)
                            except Exception:
                                pass
                        rect = ctrl.BoundingRectangle
                        rect_dict = (
                            {
                                "x": int(rect.left),
                                "y": int(rect.top),
                                "w": max(0, int(rect.right - rect.left)),
                                "h": max(0, int(rect.bottom - rect.top)),
                            }
                            if rect and rect.width() > 0 and rect.height() > 0
                            else None
                        )
                        elements.append({
                            "element_id": f"u{len(elements) + 1}",
                            "role_or_type": ctype.replace("Control", ""),
                            "label": "[Protected Password Field]" if is_pw else name[:80],
                            "automation_id": aid[:60],
                            "rect": rect_dict,
                            "value": "[Protected]" if is_pw else "",
                        })
                elif ctype == "TextControl" and depth > 0:
                    aid = str(ctrl.AutomationId or "").strip()
                    aid_low = aid.lower()
                    if any(k in aid_low for k in ("result", "display", "expression", "output", "status")):
                        name = str(ctrl.Name or "").strip()
                        if name:
                            rect = ctrl.BoundingRectangle
                            rect_dict = (
                                {
                                    "x": int(rect.left),
                                    "y": int(rect.top),
                                    "w": max(0, int(rect.right - rect.left)),
                                    "h": max(0, int(rect.bottom - rect.top)),
                                }
                                if rect and rect.width() > 0 and rect.height() > 0
                                else None
                            )
                            elements.append({
                                "element_id": f"u{len(elements) + 1}",
                                "role_or_type": "OutputText",
                                "label": name[:80],
                                "automation_id": aid[:60],
                                "rect": rect_dict,
                                "value": name[:80],
                            })
                elif ctype == "WindowControl" and depth > 0:
                    name = str(ctrl.Name or "").strip()
                    if name:
                        dialogs.append(name[:80])
                if depth < max_depth:
                    for child in ctrl.GetChildren():
                        queue.append((child, depth + 1))
            except Exception:
                continue

    return {"elements": elements, "dialogs": dialogs}


async def run_winrt_ocr_on_bgr(
    bgr: np.ndarray,
    *,
    monitor_left: int = 0,
    monitor_top: int = 0,
    max_lines: int = 55,
    scale_hint_width: int = 1280,
) -> dict[str, Any]:
    """Run fast local Windows Media OCR with exact screen coordinate mapping."""
    try:
        from winrt.windows.graphics.imaging import BitmapPixelFormat, SoftwareBitmap  # type: ignore
        from winrt.windows.media.ocr import OcrEngine  # type: ignore
        from winrt.windows.storage.streams import DataWriter  # type: ignore

        engine = OcrEngine.try_create_from_user_profile_languages()
        if engine is None:
            return {"engine": "windows-media-ocr", "text": "", "lines": []}

        src_h, src_w = bgr.shape[:2]
        scale = 1.0
        work_bgr = bgr
        if scale_hint_width > 0 and src_w > scale_hint_width:
            scale = float(scale_hint_width) / float(src_w)
            work_bgr = cv2.resize(bgr, (int(round(src_w * scale)), int(round(src_h * scale))), interpolation=cv2.INTER_AREA)

        bgra = cv2.cvtColor(work_bgr, cv2.COLOR_BGR2BGRA)
        h, w = bgra.shape[:2]
        writer = DataWriter()
        writer.write_bytes(bgra.tobytes())
        ibuf = writer.detach_buffer()
        bmp = SoftwareBitmap.create_copy_from_buffer(ibuf, BitmapPixelFormat.BGRA8, w, h)
        result = await engine.recognize_async(bmp)

        inv_scale = 1.0 / scale
        lines: list[dict[str, Any]] = []
        if result:
            for line in result.lines:
                txt = str(line.text or "").strip()
                if not txt:
                    continue
                xs, ys, x2s, y2s = [], [], [], []
                for wd in line.words:
                    r = wd.bounding_rect
                    if r.width > 0 and r.height > 0:
                        xs.append(int(round(r.x * inv_scale)))
                        ys.append(int(round(r.y * inv_scale)))
                        x2s.append(int(round((r.x + r.width) * inv_scale)))
                        y2s.append(int(round((r.y + r.height) * inv_scale)))
                rect = None
                if xs:
                    x1 = monitor_left + min(xs)
                    y1 = monitor_top + min(ys)
                    x2 = monitor_left + max(x2s)
                    y2 = monitor_top + max(y2s)
                    rect = {"x": x1, "y": y1, "w": max(1, x2 - x1), "h": max(1, y2 - y1)}
                lines.append({"text": txt[:80], "rect": rect})
                if len(lines) >= max_lines:
                    break
        return {
            "engine": "windows-media-ocr",
            "text": result.text if result else "",
            "lines": lines,
        }
    except Exception as exc:
        return {"engine": "windows-media-ocr-unavailable", "text": "", "lines": [], "error": str(exc)}


async def build_screen_state(*, allow_ocr_fallback: bool = True, refresh_capture: bool = False) -> ScreenState:
    """Build structured ScreenState fusing DOM -> UIA -> clickable WinRT OCR boxes."""
    global _state_version, _LATEST_ELEMENT_CACHE, _BUILD_LOCK
    if _BUILD_LOCK is None:
        _BUILD_LOCK = asyncio.Lock()
    async with _BUILD_LOCK:
        return await _build_screen_state_locked(
            allow_ocr_fallback=allow_ocr_fallback,
            refresh_capture=refresh_capture,
        )


async def _build_screen_state_locked(*, allow_ocr_fallback: bool = True, refresh_capture: bool = False) -> ScreenState:
    global _state_version, _LATEST_ELEMENT_CACHE
    t0 = time.perf_counter()
    snap = capture_manager.snapshot_metadata(refresh_if_empty=refresh_capture)
    _state_version += 1

    # Also preserve exact monitor geometry via EnumDisplayMonitors when available
    from jarvis_core.control.win32_input import list_displays

    disp_mons = list_displays()
    mons = disp_mons or snap.get("monitors") or [{"index": 1, "left": 0, "top": 0, "width": 1920, "height": 1080}]
    mon_idx = int(snap.get("active_monitor") or 1)
    mon = next((m for m in mons if m["index"] == mon_idx), mons[0])
    dims = ScreenDimensions(
        width=int(mon["width"]),
        height=int(mon["height"]),
        monitor_index=mon_idx,
        dpi_scale=float(snap.get("dpi_scale") or 1.0),
    )

    app_name = str(snap.get("active_application") or "")
    win_title = str(snap.get("active_window") or "")
    hwnd = int(snap.get("window_handle") or 0)
    pid = int(snap.get("process_id") or 0)

    # DeskDive-inspired privacy guard for excluded password/vault applications
    if app_name.lower() in PRIVACY_EXCLUDED_APPS or "password" in win_title.lower():
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return ScreenState(
            active_window="[Protected Application]",
            application=app_name,
            process_id=pid,
            window_handle=hwnd,
            screen_dimensions=dims,
            perception_confidence=1.0,
            state_version=_state_version,
            perception_source="privacy_protected",
            perception_ms=elapsed_ms,
            privacy_protected=True,
        )

    elements: list[ScreenElement] = []
    dialogs: list[str] = []
    browser_url = ""
    loading_state = "complete"
    source = "none"
    confidence = 0.25
    ocr_text = ""

    # 1. Browser DOM / A11y first when browser is active and extension connected
    if app_name.lower() in BROWSER_APPS and _browser_dom_provider is not None:
        try:
            dom = await _browser_dom_provider()
            if dom and dom.get("elements"):
                browser_url = str(dom.get("url") or "")
                loading_state = str(dom.get("loading_state") or "complete")
                for idx, item in enumerate(dom["elements"][:45], start=1):
                    elements.append(
                        ScreenElement(
                            element_id=str(item.get("element_id") or f"b{idx}"),
                            source=str(item.get("source") or "browser_dom"),
                            role_or_type=str(item.get("role") or item.get("tag") or "element"),
                            label=str(item.get("label") or item.get("text") or "")[:80],
                            rect=item.get("rect"),
                            value=str(item.get("value") or "")[:60],
                        )
                    )
                source = "browser_dom"
                confidence = 0.95
        except Exception:
            pass

    # 2. Windows UI Automation second (HWND+rect+frame cached; skip on Chromium/Electron shells)
    if not elements and app_name.lower() not in ELECTRON_OR_WEB_APPS:
        try:
            frame_seq = int(snap.get("latest_seq") or 0)
            win_rect = snap.get("window_rect") if isinstance(snap.get("window_rect"), dict) else None
            uia_res = hwnd_control_cache.get(
                hwnd=hwnd,
                title=win_title,
                rect=win_rect,
                frame_seq=frame_seq,
            )
            if uia_res is None:
                uia_res = await asyncio.wait_for(run_on_uia_thread(inspect_uia_elements, hwnd, 6, 36), timeout=0.9)
                if isinstance(uia_res, dict) and uia_res.get("elements"):
                    hwnd_control_cache.put(
                        hwnd=hwnd,
                        title=win_title,
                        rect=win_rect,
                        frame_seq=frame_seq,
                        uia_res=uia_res,
                    )
            dialogs = uia_res.get("dialogs") or []
            for item in uia_res.get("elements") or []:
                elements.append(
                    ScreenElement(
                        element_id=item["element_id"],
                        source="windows_uia",
                        role_or_type=item["role_or_type"],
                        label=item["label"],
                        automation_id=item.get("automation_id", ""),
                        rect=item.get("rect"),
                        value=item.get("value", ""),
                    )
                )
            if elements:
                source = "windows_uia"
                confidence = 0.88
        except Exception:
            pass

    # 3. Active-window-scoped WinRT OCR whenever UIA yields chrome-only buttons
    non_chrome = [
        el for el in elements
        if el.label not in {"Minimize", "Minimise", "Maximize", "Maximise", "Restore", "Close", "System"}
    ]
    if not non_chrome and allow_ocr_fallback:
        rec = capture_manager.latest_frame(refresh_if_empty=True)
        if rec is not None:
            mon_left = int(mon.get("left", 0))
            mon_top = int(mon.get("top", 0))
            win_rect = snap.get("window_rect") or {}
            ocr_bgr = rec.bgr
            ocr_left, ocr_top = mon_left, mon_top
            fh, fw = rec.bgr.shape[:2]
            if isinstance(win_rect, dict) and int(win_rect.get("w") or 0) >= 160 and int(win_rect.get("h") or 0) >= 120:
                rx1 = max(0, int(win_rect["x"]) - mon_left)
                ry1 = max(0, int(win_rect["y"]) - mon_top)
                rx2 = min(fw, rx1 + int(win_rect["w"]))
                ry2 = min(fh, ry1 + int(win_rect["h"]))
                if (rx2 - rx1) >= 160 and (ry2 - ry1) >= 120:
                    ocr_bgr = rec.bgr[ry1:ry2, rx1:rx2]
                    ocr_left = mon_left + rx1
                    ocr_top = mon_top + ry1

            ocr = await run_winrt_ocr_on_bgr(
                ocr_bgr,
                monitor_left=ocr_left,
                monitor_top=ocr_top,
                max_lines=55,
                scale_hint_width=1120,
            )
            ocr_text = str(ocr.get("text") or "").strip()
            ocr_els: list[ScreenElement] = []
            for line in ocr.get("lines") or []:
                r = line.get("rect")
                if not r:
                    continue
                ocr_els.append(
                    ScreenElement(
                        element_id=f"o{len(ocr_els) + 1}",
                        source="winrt_ocr",
                        role_or_type="ocr_text",
                        label=line["text"],
                        rect=r,
                    )
                )
            if ocr_els:
                elements.extend(ocr_els[:40])
            if (ocr_els or ocr_text) and not non_chrome:
                source = str(ocr.get("engine") or "windows-media-ocr")
                confidence = 0.78 if ocr_els else 0.62

    _LATEST_ELEMENT_CACHE = {el.element_id: el for el in elements}
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return ScreenState(
        active_window=win_title,
        application=app_name,
        process_id=pid,
        window_handle=hwnd,
        browser_url=browser_url,
        visible_elements=elements,
        accessibility_elements=[e for e in elements if e.source in ("browser_dom", "browser_a11y", "windows_uia")],
        loading_state=loading_state,
        detected_dialogs=dialogs,
        last_state_change=float(snap.get("last_change_ts") or time.time()),
        screen_dimensions=dims,
        perception_confidence=confidence,
        state_version=_state_version,
        perception_source=source,
        ocr_text=ocr_text[:2000],
        perception_ms=elapsed_ms,
    )
