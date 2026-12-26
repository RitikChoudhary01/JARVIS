"""Native Windows UI Automation (UIA) interaction helpers.

Invokes controls semantically (InvokePattern, ValuePattern, TogglePattern) without
relying on fragile pixel coordinates whenever UIA exposes patterns.
"""

from __future__ import annotations

from typing import Any

from .win32_input import click_mouse, send_unicode_text


def _find_matching_control(
    window_handle: int = 0,
    name: str = "",
    automation_id: str = "",
    control_type: str = "",
) -> Any:
    import uiautomation as auto  # type: ignore

    root = auto.ControlFromHandle(window_handle) if window_handle else auto.GetForegroundControl()
    if not root:
        return None
    want_name = name.strip().lower()
    want_aid = automation_id.strip().lower()
    want_type = control_type.strip().lower()

    queue: list[tuple[Any, int]] = [(root, 0)]
    visited = 0
    while queue and visited < 300:
        ctrl, depth = queue.pop(0)
        visited += 1
        try:
            ctype = str(ctrl.ControlTypeName or "").replace("Control", "").lower()
            cname = str(ctrl.Name or "").strip().lower()
            caid = str(ctrl.AutomationId or "").strip().lower()
            if depth > 0 and (want_name or want_aid or want_type):
                type_ok = (not want_type) or (want_type in ctype)
                aid_ok = (not want_aid) or (want_aid == caid)
                name_ok = (not want_name) or (want_name in cname)
                # Exact AutomationId match takes precedence even when caller guessed a human label
                if want_aid and aid_ok and type_ok:
                    return ctrl
                if type_ok and aid_ok and name_ok:
                    return ctrl
            if depth < 8:
                for child in ctrl.GetChildren():
                    queue.append((child, depth + 1))
        except Exception:
            continue
    return None


def uia_click_control(
    *,
    window_handle: int = 0,
    name: str = "",
    automation_id: str = "",
    control_type: str = "",
) -> dict[str, Any]:
    """Click or invoke a native UIA control."""
    import uiautomation as auto  # type: ignore

    with auto.UIAutomationInitializerInThread():
        ctrl = _find_matching_control(window_handle, name, automation_id, control_type)
        if not ctrl:
            return {"ok": False, "error": f"UIA control not found (name={name!r}, aid={automation_id!r}, type={control_type!r})"}
        label = str(ctrl.Name or "")
        ctype = str(ctrl.ControlTypeName or "")
        try:
            inv = ctrl.GetInvokePattern()
            if inv:
                inv.Invoke()
                return {"ok": True, "via": "InvokePattern", "name": label, "control_type": ctype}
        except Exception:
            pass
        try:
            tog = ctrl.GetTogglePattern()
            if tog:
                tog.Toggle()
                return {"ok": True, "via": "TogglePattern", "name": label, "control_type": ctype}
        except Exception:
            pass
        rect = ctrl.BoundingRectangle
        if rect and rect.width() > 0 and rect.height() > 0:
            cx = int((rect.left + rect.right) / 2)
            cy = int((rect.top + rect.bottom) / 2)
            click_mouse(cx, cy, button="left", clicks=1, smooth=True)
            return {"ok": True, "via": "BoundingRectClick", "name": label, "control_type": ctype, "x": cx, "y": cy}
        return {"ok": False, "error": f"Control '{label}' has no InvokePattern or clickable bounds"}


def uia_set_text_control(
    *,
    text: str,
    window_handle: int = 0,
    name: str = "",
    automation_id: str = "",
    control_type: str = "Edit",
) -> dict[str, Any]:
    """Set text directly via ValuePattern or focus + Win32 Unicode SendInput."""
    import uiautomation as auto  # type: ignore

    with auto.UIAutomationInitializerInThread():
        ctrl = _find_matching_control(window_handle, name, automation_id, control_type)
        if not ctrl:
            return {"ok": False, "error": f"UIA edit control not found (name={name!r}, aid={automation_id!r})"}
        label = str(ctrl.Name or "")
        try:
            vp = ctrl.GetValuePattern()
            if vp and not vp.IsReadOnly:
                vp.SetValue(text)
                return {"ok": True, "via": "ValuePattern", "name": label, "chars": len(text)}
        except Exception:
            pass
        try:
            ctrl.SetFocus()
        except Exception:
            rect = ctrl.BoundingRectangle
            if rect and rect.width() > 0 and rect.height() > 0:
                click_mouse(int((rect.left + rect.right) / 2), int((rect.top + rect.bottom) / 2))
        sent = send_unicode_text(text)
        return {"ok": sent > 0 or not text, "via": "FocusSendInput", "name": label, "chars": len(text)}


def uia_read_text(
    *,
    window_handle: int = 0,
    name: str = "",
    automation_id: str = "",
    control_type: str = "",
) -> dict[str, Any]:
    """Read text/value from a native UIA control (e.g. Calculator display, Notepad document)."""
    import uiautomation as auto  # type: ignore

    with auto.UIAutomationInitializerInThread():
        if name or automation_id or control_type:
            # Allow passing a cached element_id (e.g. "u3") directly from ui_summary
            from jarvis_core.perception.screen_state import get_cached_element

            cached = get_cached_element(automation_id or name)
            if cached is not None:
                cached_text = str(cached.value or cached.label or "").strip()
                if cached_text:
                    return {
                        "ok": True,
                        "text": cached_text,
                        "name": cached.label,
                        "automation_id": cached.automation_id or cached.element_id,
                    }
            ctrl = _find_matching_control(window_handle, name, automation_id, control_type)
            if not ctrl and name:
                for tok in sorted([w for w in name.lower().split() if len(w) >= 4], key=len, reverse=True):
                    ctrl = _find_matching_control(window_handle, tok, automation_id, control_type)
                    if ctrl:
                        break
            if ctrl:
                val = ""
                try:
                    vp = ctrl.GetValuePattern()
                    if vp:
                        val = str(vp.Value or "")
                except Exception:
                    pass
                if not val:
                    try:
                        tp = ctrl.GetTextPattern()
                        if tp:
                            val = str(tp.DocumentRange.GetText(-1) or "")
                    except Exception:
                        pass
                if not val:
                    val = str(ctrl.Name or "")
                return {"ok": True, "text": val, "name": str(ctrl.Name or ""), "automation_id": str(ctrl.AutomationId or "")}

        # Collect readable text from foreground window controls (excluding internal Chrome/titlebar chrome)
        root = auto.ControlFromHandle(window_handle) if window_handle else auto.GetForegroundControl()
        if not root:
            return {"ok": False, "error": "No foreground window"}
        if automation_id or name:
            # Target control was explicitly requested and did not match anything on the active window
            active_nm = str(root.Name or "")
            return {
                "ok": False,
                "error": f"Control (name={name!r}, automation_id={automation_id!r}) not found in foreground window '{active_nm[:60]}'",
            }
        noise_names = {"Minimize", "Minimise", "Maximize", "Maximise", "Restore", "Close", "System", "Chrome Legacy Window"}
        texts: list[str] = []
        queue: list[tuple[Any, int]] = [(root, 0)]
        seen = 0
        while queue and seen < 160 and len(texts) < 40:
            c, d = queue.pop(0)
            seen += 1
            try:
                nm = str(c.Name or "").strip()
                aid = str(c.AutomationId or "").strip()
                if nm in noise_names or aid in {"Minimize", "Maximize", "Close"}:
                    continue
                val = ""
                try:
                    vp = c.GetValuePattern()
                    if vp and vp.Value:
                        val = str(vp.Value)
                except Exception:
                    pass
                entry = val or nm
                if d > 0 and entry:
                    texts.append(f"{aid}: {entry}" if (aid and not aid.isdigit()) else entry)
                if d < 7:
                    for ch in c.GetChildren():
                        queue.append((ch, d + 1))
            except Exception:
                continue
        return {"ok": True, "text": "\n".join(texts), "lines": texts}
