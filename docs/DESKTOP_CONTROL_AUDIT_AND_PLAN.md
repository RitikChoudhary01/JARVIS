# DESKTOP CONTROL AUDIT & IMPLEMENTATION PLAN (Phase 0)

**Document Status:** Phase 0 Audit & Plan v1.0  
**Target Workspace:** `d:\DREAM PROJECT\jarvis_desktop\` + existing `device-agent/` (`:8844`)  
**Python Environment:** `d:\DREAM PROJECT\device-agent\.venv` (Python 3.12.0)

---

## 1. Existing Desktop-Control Inventory & Dependency Map

| Capability | Existing Location | Verified Runtime / Packages |
|---|---|---|
| **Windows App Launch, Window List & Focus** | `device-agent/aria_agent.py` (`open_app`, `activate_window`, `close_app`), `agent_modules/windows_input.py` (`/window/active`, `/drag`) | `pygetwindow 0.0.9`, `pywin32 311`, `ctypes` Win32 `EnumWindows` |
| **Keyboard & Mouse Input** | `device-agent/agent_modules/engine_bridge.py` (`_win32_send_unicode_text`, `click_screen`, `scroll_screen`, `press_key`), `aria_agent.py` (`/type`, `/click`, `/press`, `/scroll`) | Win32 `SendInput` (`KEYEVENTF_UNICODE`), `PyAutoGUI 0.9.54` |
| **Windows UI Automation** | `device-agent/agent_modules/uia_inspect.py` (`/uia/tree`, `/uia/find`, `/uia/click`, `/uia/settext`, `/clipboard`) | `comtypes 1.5.1` (`UIAutomationCore.dll`), `pywinauto 0.6.9`, `pyperclip 1.11.0` |
| **Browser Control** | `device-agent/agent_modules/browser_automation.py` (`exec_browser_action`, CDP `:9222` + `%LOCALAPPDATA%\Aria\ChromeProfile`), `jarvis_runtime/web_ai_delegate.py` | `playwright 1.60.0` (numbered DOM elements `e1..eN`) |
| **Desktop Capture & Perception** | `device-agent/agent_modules/live_perception.py` (adaptive `mss` + `cv2` 64-bit dHash + ROI diff + takeover monitor + Tesseract CLI OCR) | `mss 10.2.0`, `opencv-python 4.13.0.92`, `pytesseract 0.3.13`, `winrt-Windows.Media.Ocr` (installed, unused yet) |
| **Task Controller & Cancellation** | `src/core/orchestrator/fast-path.ts` (`matchFastPath`, `:3000`), `device-agent/jarvis_runtime/langgraph_engine.py`, `cancellation.py`, `ws_server.py` (`:8844/ws`) | `langgraph 1.1.3`, `httpx 0.29.0`, `websockets` |
| **Voice Engine (Independent)** | `jarvis_voice/` (`ws://127.0.0.1:8845`), `mini-services/voice/` (`:3001`) | Untouched by desktop control work |

---

## 2. Identified Conflicts, Duplications & Gaps

1. **Duplicate / Split Action Loops:**
   - `src/lib/aria/computer-use.ts` (TypeScript legacy loop) and `device-agent/jarvis_runtime/langgraph_engine.py` (Python Skydive loop) duplicate desktop/browser reasoning. `langgraph_engine.py` via `:8844/ws` + `fast-path.ts` is the active execution path.
   - `engine_bridge.py` still loops back via `httpx.ASGITransport` (`_call_local`) for `/app/open`, `/window/activate`, `/drag`, and `/perception/ocr` instead of calling direct Python primitives.
2. **Repeated Screenshot Sending to LLM (Rule 4 Violation):**
   - `langgraph_engine.py` (`node_decide`) attaches `latest_visual_b64` on **every cycle** even when `ui_context` already has semantic Browser DOM (`e1..eN`) or Windows UIA (`c1..cN`) controls.
3. **Missing Double-Escape Global Emergency Stop & Modifier Release:**
   - `cancellation_registry` and mouse/keyboard takeover detection exist, but there is **no global Double-Escape emergency stop listener** and no automatic release of held `Ctrl`/`Alt`/`Shift`/`Win` keys or mouse buttons on abort.
4. **Slow Subprocess OCR vs. Native Windows OCR:**
   - `live_perception.py` invokes `tesseract.exe` as an external subprocess instead of using installed in-process `winrt.windows.media.ocr` (Windows Media OCR).
5. **Missing Unified `ScreenState` Schema & Form/Submit Safety Gate:**
   - No unified `ScreenState` object merging `active_window`, `application`, `url`, `visible_elements`, `loading_state`, and `last_state_change`.
   - `HIGH_RISK_ACTIONS` in `langgraph_engine.py` does not inspect `browser_click_element` / `uia_click_control` target text for destructive/external triggers (`Send`, `Submit`, `Delete`, `Pay`, `Checkout`, `Purchase`).
6. **Capture Frame Rate:**
   - `live_perception.py` burst interval is `220 ms` (~4.5 FPS); needs a configurable 15–30 FPS capture buffer during active desktop tasks with zero idle CPU when inactive.

---

## 3. Consolidated Implementation Plan (`jarvis_desktop/`)

To satisfy the target modular structure without duplicating `:8844` or breaking `:3000`, `:3001`, `:8844`, or `:8845`, `jarvis_desktop/` implements clean modular engines backed by verified Windows/Playwright primitives and integrates cleanly with `:8844` (`ws_server.py`) and `jarvis_voice` (`ws://127.0.0.1:8845`):

1. **Phase 1 — Native Desktop Control (`windows/`, `safety/`):**
   - `window_manager.py` (launch with readiness wait, Win32 `EnumWindows` + process lookup, switch/restore/maximize), `keyboard.py` (Win32 Unicode `SendInput` + hotkeys + `release_all_modifiers`), `mouse.py` (DPI-clamped move/click/scroll/drag + release), `emergency_stop.py` (**global Double-Escape listener** + immediate abort & input release).
2. **Phase 2 — Browser Control (`browser/`):**
   - `browser_manager.py`, `dom_controller.py`, `browser_verifier.py` wrapping persistent Playwright + CDP `:9222` with semantic DOM `e1..eN`, multi-tab switching, page load readiness checks, and post-action URL/DOM change verification.
3. **Phase 3 — Continuous Capture (`capture/`):**
   - `desktop_capture.py`, `frame_buffer.py`, `change_detector.py` supporting 15–30 FPS active `mss` capture (zero idle CPU), rolling ring buffer, dHash + pixel diff, window transition tracking, and native `winrt.windows.media.ocr` (`perception/ocr.py`, Tesseract fallback).
4. **Phase 4 — Hybrid Perception (`perception/`):**
   - `screen_state.py`, `accessibility.py`, `ocr.py`, `visual_grounding.py` delivering unified `ScreenState` JSON (`DOM -> UIA -> Windows OCR -> Vision fallback`), confidence scores, and Rule-4 compliance (vision screenshot only when semantic controls fail/empty).
5. **Phase 5 & 6 — Action Controller, Safety & Recovery (`core/`, `execution/`, `recovery/`, `safety/`):**
   - Deterministic local router (`core/task_planner.py`) + bounded `OBSERVE -> UNDERSTAND -> PLAN -> ACT -> VERIFY` loop (`core/orchestrator.py`), semantic-first `action_executor.py`, `safety/permissions.py` (auto vs confirmation-required for Send/Submit/Delete/Pay/Settings), and `recovery_manager.py` (bounded ladder: focus retry -> re-observe -> alternate method -> honest fail).
6. **Phase 7 — Voice Integration (`integration/voice_bridge.py`):**
   - Bridges desktop task updates, confirmations, and voice interrupts to `jarvis_voice` (`ws://127.0.0.1:8845`) while continuing desktop tasks if TTS is unavailable.
7. **Phase 8 — Benchmark & Telemetry (`monitoring/`, `tests/`):**
   - Instrumented `metrics.py` + `structured_logger.py` + real **15-scenario benchmark** (`tests/benchmark_desktop.py`) reporting p50/p95 latencies, task/recovery success rates, incorrect action rate, and CPU/RAM usage.
