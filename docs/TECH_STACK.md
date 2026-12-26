# TECH STACK — JARVIS (Rebuilt on ARIA)
**Document Status:** Draft v1.0  
**Verified Against Machine Environment:** `d:\DREAM PROJECT` on Windows 11 (`10.0.26200`)

---

## 1. Verified Environment Inventory

| Component | Status on Machine | Version / Location | Architectural Impact |
|---|---|---|---|
| **Node.js / npm** | Installed | `v24.15.0` / `npm 11.17.0` | Primary Plane 1 runtime & build toolchain |
| **Python / uv** | Installed | `Python 3.12.0` / `uv 0.11.16` | Primary Plane 2 Windows agent runtime (`device-agent`) |
| **WebView2 Runtime** | Installed | `159.0.4402.78` | Ready for Tauri 2 / Edge WebView2 desktop shell |
| **.NET Runtime** | Installed (Runtime only) | `8.0.34` (`Microsoft.NETCore.App`, `WindowsDesktop.App`) | **No .NET SDK** — cannot compile C# projects without installing SDK |
| **Rust / Cargo** | **Not Installed** | — | Required before compiling Tauri 2 (`src-tauri/`) |
| **VS C++ Build Tools** | **Not Installed** | — | Required on Windows for Rust/Tauri native builds |
| **Bun / pnpm** | **Not Installed** | — | `mini-services/voice` must switch from `bun` to Node 24 |
| **Tesseract OCR** | Installed | `C:\Program Files\Tesseract-OCR\tesseract.exe` | Available for `pytesseract` (not on global `PATH`; path resolved explicitly) |
| **Playwright** | Installed | `1.66.1` (Node & Python) | Ready for headless/headed CDP browser automation |
| **Git** | Installed | `2.54.0.windows.1` | Version control |
| **ffmpeg** | **Not Installed** | — | Needed only if advanced audio/video transcoding is added later |

### Python Packages Verified in Active Environment
- Present: `fastapi`, `uvicorn`, `mss`, `cv2` (OpenCV), `pytesseract`, `playwright`, `comtypes`, `pyautogui`, `pygetwindow`, `psutil`, `sqlalchemy`, `aiosqlite`, `httpx`, `pydantic`.
- Missing: `pycaw` (listed in `device-agent/requirements.txt`; needed for native Windows audio volume control — to be installed or handled gracefully).

---

## 2. Stack Selection & Justification

| Layer | Technology | Rationale |
|---|---|---|
| **Frontend UI** | **React 19 + TypeScript 5 + Tailwind CSS v4 + Radix UI / Lucide** | Already installed (`package.json`), dark-first glass design tokens exist, fast iteration, strong ecosystem. |
| **Application Framework / Plane 1** | **Next.js 16.1.1 (Node.js 24)** *(Tauri 2 wrapper target)* | Houses 40+ existing API routes, SSR/SSE streaming, and TypeScript orchestrator. Avoids rewriting working endpoints from scratch while refactoring internal `src/core/*` modules cleanly. |
| **Desktop Shell** | **Tauri 2 (Target) / Edge WebView2 App Mode (Milestone 1 fallback)** | WebView2 159 is already present. Once Rust + VS C++ Build Tools are installed, Tauri 2 wraps the local UI + manages Node/Python sidecars with minimal RAM (~50–100 MB vs. Electron's ~300+ MB). |
| **Orchestration & AI Runtime** | **Python 3.12 + LangGraph + LangChain Core** *(already installed)* | Verified installed (`langgraph`, `langchain_core`, `openai`, `anthropic`, `google.genai`, `websockets`). Powers the **Intelligent Path** `StateGraph` with checkpoints, recovery, and immediate cancellation while **Fast Path** bypasses LLM calls completely. |
| **Local Event Transport** | **Persistent WebSocket (`ws://127.0.0.1:8844/ws`) + SSE** | Eliminates ARIA's multi-hop HTTP polling (`:3001 → :3000 → :8844 → loopback :8844`) and enables instant streaming tokens, perception push events, and barge-in cancellation. |
| **Windows Perception & Control (Plane 2)** | **Python 3.12 + FastAPI + Uvicorn** (`jarvis-runtime/`, evolved from `device-agent/`) | Already verified on machine: `comtypes` (`UIAutomationCore.dll`) gives native Windows UIA without requiring `.NET SDK`; `mss` + `cv2` provides sub-30ms frame diffing; `pytesseract` provides local OCR; `playwright` handles browser DOM/CDP. |
| **Database & Migrations** | **SQLite (WAL mode) + Prisma 6.11.1** | Single-file local database (`db/custom.db`), zero daemon overhead, ACID transactions, Prisma schema migrations. Replaces the broken/unused Postgres+Redis scaffold (`docker-compose.yml`). |
| **Security / Crypto** | **Node `crypto` (AES-256-GCM + `scrypt`) + Windows DPAPI (via PowerShell/.NET or native addon) for master key protection** | Builds directly on ARIA's `vault.ts` sealing, upgrading key protection and adding strict secret redaction in logs. |
| **AI Model Layer** | **Provider-Independent Adapter (`src/core/models/`)** | Supports Azure AI Foundry (`/openai/v1/responses` + `/chat/completions`), OpenAI, Anthropic, Google Gemini, and local OpenAI-compatible servers (Ollama/LM Studio). |
| **Voice Pipeline** | **Browser Silero VAD (`@ricky0123/vad-web`) + Node 24 Socket.IO Gateway + Edge-TTS / Configurable STT & TTS** | Replaces `bun` dependency so voice runs natively on installed Node 24 and forwards directly into the unified Orchestrator. |
| **Testing & Linting** | **Vitest / Node Test Runner + Playwright E2E + `tsc --noEmit` + `pytest` + `ruff`** | Replaces `ignoreBuildErrors: true` with real compile-time and runtime verification. |

---

## 3. Explicit Stack Deviations From Master Prompt (With Concrete Reasons)

1. **C#/.NET Windows UIA Service -> Python 3.12 `comtypes` UIA Service (for now):**
   - *Reason:* `.NET SDK` is not installed, whereas Python 3.12 + `comtypes` (`UIAutomationCore.dll`) is already installed, tested (`TEST_B_C_UIA` in `ARIA_2_TEST_REPORT.md`), and fast enough for semantic UI trees. Interface boundaries remain HTTP/JSON so a C# UIA/WGC plugin can replace or augment it later without touching Plane 1.
2. **Vite SPA -> Next.js 16 (with Tauri 2 sidecar readiness):**
   - *Reason:* Existing ARIA runs on Next.js 16 with React 19 and 40+ Prisma-backed API routes. Rebuilding cleanly inside `src/` preserves working features while modularizing `src/core/*`. If a pure static Vite bundle is later desired for Tauri 2 without a Node HTTP server, the clean `src/components/jarvis/*` → `src/core/*` separation makes extracting an API client trivial.
3. **Tauri 2 Compilation Deferred to Post-Toolchain Check:**
   - *Reason:* `rustc`, `cargo`, and MSVC Build Tools are missing on the host. Milestone 1 builds the clean modular shell + backend ready for Tauri 2 wrapping as soon as those tools are installed.

---

## 4. Cleanup Candidates (Requires Explicit User Approval Before Execution)

The following workspace items are disconnected from the live ARIA runtime and should be reviewed for archival or removal in Milestone 1/2:
- `api/`, `core_engine/`, `plugins/`, `infra/`, `docker-compose.yml`, `pyproject.toml` (incomplete Postgres/Redis/Python 3.13 scaffold)
- `laptop-engine/` (superseded duplicate of `device-agent/`)
- Root temporary artifacts (`check-jobs-tmp.mjs`, `verify-*.png`, `read_*.txt`, `*.tar`, `llm_router.py`, `nul`)
