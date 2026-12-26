# Changelog

All notable changes to JARVIS are documented in this file.

## [2.0.0] - 2026-12-26

### Added
- **Skydive Live Desktop Perception (`jarvis_core/perception/`):** Windows Graphics Capture (`wgc`) / `mss` fallback, `SetWinEventHook` + HWND UIA caching (`event_cache.py`), active-window cropped WinRT OCR, Set-of-Mark (`SoM`) multimodal vision (`see_screen`, `vision_click`, `/vision/see`), and adaptive settle detection (`settle.py`).
- **Unified Desktop Action Authority (`jarvis_core/control/`):** Exclusive `desktop_scheduler` leases, `Double-Escape` emergency stop, Win32 `SendInput`, serialized UIA actions, and Chrome Extension tab/DOM RPC (`jarvis_chrome_extension/`).
- **4-Lane Multi-Execution & Zero-LLM SkillCache (`jarvis_core/agents/`):** Isolated `foreground_desktop`, `background_browser`, `os_headless`, and `research_pool` lanes (`/tasks/run-batch`, `/api/jarvis/missions`) plus automatic compiled skill replay (`skill_cache.py`).
- **Dynamic Tool Registry & MCP Servers (`jarvis_core/tools/`, `jarvis_core/mcp_servers/`):** Runtime tool discovery and built-in `youtube_mcp.py` and `chrome_mcp.py` servers.
- **Real-Time Streaming Voice (`mini-services/voice/`, `src/components/aria/live/`):** Silero VAD v5 (`silero_vad_v5.onnx`), Azure Speech WebSocket streaming with phrase biasing for live word-by-word captions, pipelined local neural TTS, barge-in interruption, and live screen vision grounding.
- **Auto-Managed Live Screen HUD (`src/components/aria/screen-live.tsx`):** Automatically opens during active desktop automation and auto-closes on idle (`0%` background capture CPU).
- **Open-Source Repository Standards:** MIT `LICENSE`, `CONTRIBUTING.md`, `examples/`, and GitHub Issue/PR templates.
