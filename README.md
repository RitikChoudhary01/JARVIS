# JARVIS — Autonomous AI Operating System

**Local-first, cloud-assisted, multi-agent AI Operating System for Windows 11.**  
Built to understand natural voice or text objectives, perceive the live Windows desktop, orchestrate specialized agents and MCP tools, and autonomously operate native apps, browsers, codebases, and research workflows.

---

## Core Capabilities

### 1. Skydive-Style Live Desktop Perception & Control
- **Low-Latency Screen Capture:** Windows Graphics Capture (`wgc`) / `mss` fallback (`jarvis_core/perception/capture.py`) with changed-frame detection and adaptive task-scoped streaming (`/stream`).
- **Layered Screen Understanding (`jarvis_core/perception/`):**
  1. Chrome Extension DOM & tab control (`jarvis_chrome_extension/` + `jarvis_core/control/browser.py`)
  2. Windows UI Automation (`uia_actions.py`) serialized on a dedicated COM STA executor with HWND caching (`event_cache.py`) and `SetWinEventHook` wakeups
  3. Native Windows Media OCR (`screen_state.py`) cropped to the active window
  4. Set-of-Mark (`SoM`) multimodal vision fallback (`see_screen`, `vision_click`, `/vision/see`)
- **Human-Like Input & Central Scheduler:** Win32 `SendInput` mouse/keyboard (`win32_input.py`) gated through a single exclusive `desktop_scheduler` (`scheduler.py`) with active-window validation, settle detection (`settle.py`), and `Double-Escape` emergency stop.
- **Auto-Managed Live Screen HUD (`src/components/aria/screen-live.tsx`):** Automatically opens during active desktop automation to show live perception boxes, cursor position, and action ripples, then auto-closes when idle so background capture sleeps at 0% CPU.

### 2. Real-Time Full-Duplex Voice Engine
- **Streaming Ears (`mini-services/voice/ai.ts`, `src/components/aria/live/use-aria-live.ts`):**
  - Client-side **Silero VAD v5** (`public/vad/silero_vad_v5.onnx`) with pre-roll buffering and rumble filtering.
  - Real-time **Azure Speech WebSocket streaming** with JARVIS domain phrase biasing (`JARVIS`, `ChatGPT`, `Perplexity`, `Antigravity`, `YouTube`, `Chrome`, Hinglish commands) for **word-by-word live captions** (`user:partial`) while speaking, plus dual-locale REST and local fallback.
- **Streaming Mind & Pipelined Voice (`mini-services/voice/index.ts`, `tts.ts`):**
  - Streams LLM tokens sentence-by-sentence into local neural TTS (**Piper / Windows SAPI5** via `:8844/audio/speak`).
  - Supports instant **barge-in** (`user:interrupt`), voice approvals mid-task, live screen inspection (`"Have you seen my screen?"`), and concurrent background task updates (`work:progress`).
- **Headless Python Voice Engine (`jarvis_voice/`):** Standalone voice daemon on `:8845` (`--headless`).

### 3. 4-Lane Multi-Execution & Zero-LLM Skill Cache
- **Isolated Execution Lanes (`jarvis_core/agents/lane_manager.py`, `/tasks/run-batch`, `/api/jarvis/missions`):**
  - `foreground_desktop` (serialized single authority for physical mouse/keyboard)
  - `background_browser` (concurrent Chrome tab operations via `tab_id` / `background` extension RPC)
  - `os_headless` (parallel system queries, file operations, status checks)
  - `research_pool` (concurrent multi-source research)
- **Zero-LLM Skill Cache (`jarvis_core/agents/skill_cache.py`):** Automatically compiles verified multi-step workflows into parameterized skills for `<30ms` deterministic replay without LLM overhead.

### 4. Dynamic Tool Discovery, MCP & Multi-Agent Intelligence
- **Unified Tool Registry (`jarvis_core/tools/registry.py`, `native_tools.py`):** Runtime tool discovery, JSON schema inspection, health status, and permission gating.
- **Built-in MCP Servers (`jarvis_core/mcp_servers/`):**
  - `youtube_mcp.py` — search, playback, player control, state, and transcripts
  - `chrome_mcp.py` — open URLs, search, tab management, DOM snapshots, click/type/scroll/read
  - Extensible stdio/HTTP MCP client (`mcp_client.py`)
- **Specialized Agents (`jarvis_core/agents/orchestrator.py`, `specialists.py`):** Planner, Research, Browser, Computer, Coding, Document, Verification, and Recovery agents coordinated dynamically.
- **Multi-Model Router (`jarvis_core/agents/router.py`, `src/core/models/router.ts`):** Routes tasks across fast, general, reasoning, and vision tiers with fallbacks and timeouts.

### 5. Deep Research Lab, Memory & Desktop Workspace UI
- **Research Lab (`src/lib/aria/research/`):** Multi-engine concurrent search (DuckDuckGo, GitHub, arXiv, Bing), page extraction, claim verification, and structured report generation (`DOCX`, `XLSX`, `PPTX`, `PDF`, Markdown).
- **Persistent Memory & Self-Improvement (`jarvis_core/agents/memory.py`, `learning.py`):** SQLite task/episode memory, operational preferences, and automated lesson recall.
- **Unified Next.js Workspace (`src/components/aria/views/`):** Assistant, Live Voice Stage, Live Screen Monitor, Work & Lane Monitor, Research Lab, Memory/RAG, MCP Manager, Skills, Permissions, and System Diagnostics.

---

## Service Architecture & Ports

| Service | Location | Port |
|---|---|---:|
| Next.js Application UI & API | `src/` | `3000` |
| Real-Time Voice WebSocket & Streaming STT | `mini-services/voice/index.ts` | `3001` |
| JARVIS Core (FastAPI Desktop, MCP & Agents) | `jarvis_core/server.py` | `8844` |
| Python Voice Engine (`--headless`) | `jarvis_voice/app/main.py` | `8845` |

---

## Quick Start (Windows 11)

1. **Configure Environment**
   Copy `.env.example` to `.env` and fill in your Azure OpenAI / Speech credentials (never commit `.env`):
   ```powershell
   Copy-Item .env.example .env
   ```

2. **Install Dependencies**
   ```powershell
   npm install
   pip install -r jarvis_core/requirements.txt
   cd mini-services/voice && npm install && cd ../..
   ```

3. **Build & Run Services**
   ```powershell
   # Build Next.js UI
   npx next build

   # Terminal 1: JARVIS Core (:8844)
   python -m uvicorn jarvis_core.server:app --host 127.0.0.1 --port 8844

   # Terminal 2: Voice Service (:3001)
   cd mini-services/voice && node --experimental-strip-types index.ts

   # Terminal 3: Next.js App (:3000)
   node node_modules/next/dist/bin/next start -H 127.0.0.1 -p 3000
   ```
   Or use `Launch_JARVIS.vbs` / `python -m jarvis_core.desktop_launcher` for unified startup.

4. **Chrome Extension (Optional for Main-Profile Tab Control)**
   Load `jarvis_chrome_extension/` as an unpacked extension in Chrome (`chrome://extensions`).

---

## Safety & Privacy Controls
- **Privacy Protection:** Password managers and vault apps are automatically excluded from capture and vision (`PRIVACY_EXCLUDED_APPS`).
- **Confirmation Gates:** Destructive actions, messages, deletions, and system power actions pause for explicit confirmation (`awaiting_approval`).
- **Emergency Stop:** Instant cancellation via `Double-Escape`, voice command (`"Stop"`), or `/emergency-stop`.
- **No Secrets in Repo:** `.gitignore` excludes `.env*`, local databases (`*.db`, `db/`), vault keys, tokens, and runtime voice session logs.

---

## Tests & Examples
Run the core test suite (`31 passed` in `jarvis_core/tests/`):
```powershell
pytest jarvis_core/tests/ -v
```

Run the live API example (with `:8844` running):
```powershell
python examples/quick_task.py
```
See [`examples/README.md`](examples/README.md) for additional API and voice health examples.

---

## Community, Releases & License
- **Bug Reports & Feature Requests:** Open an issue via [GitHub Issues](https://github.com/RitikChoudhary01/JARVIS/issues) using the templates in `.github/ISSUE_TEMPLATE/`.
- **Version History & Releases:** See [`CHANGELOG.md`](CHANGELOG.md) and tagged releases (`v2.0.0`).
- **Contributing:** Read [`CONTRIBUTING.md`](CONTRIBUTING.md) before opening a pull request.
- **License:** Released under the [MIT License](LICENSE).
