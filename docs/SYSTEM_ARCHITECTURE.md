# SYSTEM ARCHITECTURE — JARVIS (Rebuilt on ARIA)
**Document Status:** Draft v1.0  
**Scope:** Full system topology, process boundaries, directory layout, module interfaces, and architectural trade-offs.

---

## 1. Executive Architectural Assessment of Current ARIA Repo

Inspection of `d:\DREAM PROJECT` revealed **three overlapping generations** of code:
1. **Live ARIA v2 Application (Active, Working Core):**
   - Frontend & Orchestrator: Next.js 16.1.1 + React 19 + Prisma 6 + SQLite (`db/custom.db`, 24+ tables, AES-256-GCM `db/.aria-vault-key`).
   - Windows Device Agent (`device-agent/`): Python 3.12 FastAPI service on `:8844` with `live_perception.py` (MSS + OpenCV + dHash + Tesseract), `uia_inspect.py` (`comtypes` `UIAutomationCore.dll`), `browser_automation.py` (Playwright 1.66.1), `aria_overlay.py`, `persistent_runtime.py`, `engine_bridge.py`.
   - Voice Service (`mini-services/voice/`): Socket.IO server on `:3001` (currently configured for `bun`, which is not installed, and keeping separate `sessions.json`).
2. **Legacy Duplicate Engine (`laptop-engine/`):** Older copy of `device-agent/` with duplicate files.
3. **Abandoned Python/Postgres Scaffold (`api/`, `core_engine/`, `plugins/`, `docker-compose.yml`, `pyproject.toml`):** Incomplete FastAPI + PostgreSQL/pgvector + Redis scaffold requiring Python `>=3.13` (system has `3.12.0`).

### Architectural Decision: Evolve & Rebuild Inside ARIA (Consolidate, Don't Fragment)
We **retain and harden** ARIA's working SQLite database, AES-256-GCM vault, `comtypes` UIA automation, MSS/OpenCV live perception, Playwright CDP integration, and multi-round research pipeline — while **replacing/refactoring**:
- Monolithic files (`tools.ts` 2,299 lines, `aria_agent.py` 2,002 lines, `orchestrator.ts` 1,139 lines, `voice/index.ts` 1,162 lines, `page.tsx` 737 lines) into small, strictly bounded modules.
- Azure-only LLM coupling (`azure.ts`/`router.ts`) with a **provider-independent Model Adapter Layer**.
- Unsafe permission defaults (`permissions.ts`) and ignored TypeScript build errors (`next.config.ts`).
- Fragmented UI views into the **6-tab JARVIS OS Shell** (`Assistant`, `Research`, `Work`, `Memory`, `Builder`, `Settings`) with **Builder Mode** as a first-class system interface.
- Disconnected `mini-services/voice` session state into a unified voice gateway feeding the same Orchestrator/Conversation store on Node.js 24.

---

## 2. Target System Topology (Dual-Path + WebSocket Event Bus + Desktop Shell)

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ DESKTOP SHELL (Target: Tauri 2 + WebView2 | Phase 3–8: WebView2 / Browser)  │
│  • Hosts React 19 + TypeScript + Tailwind UI (6 workspaces + Builder Mode)   │
│  • Persistent WebSocket client for tokens, perception events & task state    │
│  • Zero API keys or privileged OS access in frontend bundle                  │
└───────────────────────────────┬──────────────────────────────────────────────┘
                                │ Persistent WebSocket + Localhost HTTP/SSE
┌───────────────────────────────▼──────────────────────────────────────────────┐
│ PLANE 1: CONTROL GATEWAY & DATA LAYER (Node.js 24 + TypeScript + Prisma)     │
│  • Auth, API Gateway, Unified Voice Gateway (Node 24, replacing Bun)         │
│  • Fast-Path Local Router (zero-LLM deterministic command dispatch)          │
│  • Capability Registry & Safety/Permission Policy Source of Truth            │
│  • SQLite (db/custom.db, WAL): Vault, Conversations, Tasks, Traces, Metrics  │
└───────────────────────────────┬──────────────────────────────────────────────┘
                                │ Persistent WebSocket RPC (ws://127.0.0.1:8844/ws)
┌───────────────────────────────▼──────────────────────────────────────────────┐
│ PLANE 2: JARVIS EXECUTION & INTELLIGENCE RUNTIME (Python 3.12)               │
│  • Fast Path Executor: comtypes UIA (STA worker), Playwright CDP, Files/OS   │
│  • Intelligent Path: LangGraph StateGraph (SQLite checkpointer, recovery)    │
│  • Provider-Independent Model Adapters (Azure, OpenAI, Anthropic, Gemini)    │
│  • Adaptive Perception: MSS + OpenCV + dHash + Tesseract (event-push)        │
│  • Shared Layer-A/B Safety Firewall + CancellationToken Registry             │
└──────────────────────────────────────────────────────────────────────────────┘
```

### Dual-Path Orchestration (Fast Path vs. Intelligent Path)
- **Fast Path (Zero LLM):** Known deterministic operations (open/focus app, click/type UI element, scroll, browser DOM action, file read, media/brightness control) dispatch directly over the persistent WebSocket through the **Permission Engine** and **Capability Registry** with zero LangGraph or LLM overhead.
- **Intelligent Path (LangGraph in Python):** Multi-step planning, research subgraphs, conditional workflows, startup analysis, and error recovery execute inside a **LangGraph `StateGraph`** with SQLite checkpoints, streaming node updates, HITL `interrupt()` nodes, and instant `CancellationToken` abort.
- **Multi-AI Specialization via Direct Chrome Web-AI Delegation (Primary, No Extra API Keys Required):**
  - **Chrome Web-AI Capability (`research.web_ai_delegate`):** Rather than requiring paid API keys for every specialist AI, JARVIS routes specialized tasks (e.g., `perplexity.ai` for deep web research, or ChatGPT/Claude/Gemini web UIs) directly through the user's Chrome session (`:9222` CDP or persistent Chrome profile) using Playwright DOM automation. It enters the prompt, waits deterministically for streaming completion, extracts both the full response and cited source URLs, and passes them through Layer-B sanitization + JARVIS's Research Verifier. Site profiles (`perplexity`, `chatgpt`, `claude`, `gemini`) use resilient ARIA/DOM selectors inspectable in Builder Mode. If a login wall or CAPTCHA/anti-bot gate appears, execution pauses cleanly for the user in the visible Chrome window.
  - **Core Orchestrator `ModelAdapter`:** JARVIS's own planning/reasoning loop remains provider-independent (Azure, OpenAI, Anthropic, Gemini, Ollama, plus optional API providers if the user ever adds one).
- **Unified Infrastructure:** Both paths share the exact same **Permission Engine**, **Capability Registry**, **Layer-A/B Safety Firewall**, and persisted **`ExecutionTrace`** observability.

### Why Python `comtypes` UIA Instead of a Separate C#/.NET Service (Right Now)
- **Observed constraint:** `.NET SDK` is **not installed** on this machine (only .NET 8.0 runtime is present), whereas Python 3.12 + `comtypes` + `UIAutomationCore.dll` + `mss` + `cv2` + `pytesseract` + `playwright` are already installed and verified working in `device-agent/`.
- **Decision:** Keep Windows UIA, screen capture, OCR, and Playwright inside the modularized Python `device-agent` behind a clean, typed HTTP/JSON contract. If native WinRT Windows Graphics Capture (WGC) or higher-throughput UIA event hooks are needed in a later milestone, a C#/.NET worker can implement the exact same `PerceptionProvider` / `UiaProvider` contract without changing Plane 1.

### Why Tauri 2 Is Target Shell, With Staged Activation
- **Observed constraint:** WebView2 Runtime (`159.0.4402.78`) is installed, but **`rustc` / `cargo` and Visual Studio C++ Build Tools are NOT installed**.
- **Decision:** Design the frontend and backend API boundaries cleanly over `127.0.0.1` HTTP/SSE so that:
  - **Milestone 1** delivers the clean modular backend foundation, capability registry, provider-independent model layer, Builder Mode shell, and strict TypeScript verification running cleanly on Node 24 + WebView2/Browser.
  - **Tauri 2 Native Wrapper** (`src-tauri/`) attaches cleanly as a thin native shell (system tray, global shortcut, lifecycle sidecar manager for Node + Python agent) as soon as Rust + MSVC Build Tools are installed.
- **Note on Next.js vs. Vite:** The existing UI uses Next.js 16 App Router (`src/app/page.tsx` + `src/app/api/*`). Keeping Next.js 16 as the unified Plane 1 web UI + TypeScript API runtime during Milestone 1 avoids rewriting 40+ working API routes just to switch bundlers, while still supporting Tauri 2 sidecar wrapping (Next.js standalone server or Vite frontend migration later). *This trade-off is presented for user sign-off before M1 coding.*

---

## 3. Core Module Boundaries & Interfaces

Every module communicates through explicit TypeScript interfaces and Zod schemas. Circular imports are prohibited.

| Module | Owner Path (Target) | Public Interface Contract | Allowed Dependencies |
|---|---|---|---|
| **Config & Secrets** | `src/core/config/` | `getConfig()`, `getSecret(key)`, `setSecret(key, val)` | `crypto`, `db` |
| **Model Adapters** | `src/core/models/` | `ModelAdapter.complete()`, `.stream()`, `.completeJson()`, `ModelRouter.route(role, req)` | `config` |
| **Capability Registry** | `src/core/capabilities/` | `registerCapability(def)`, `listCapabilities()`, `invokeCapability(id, input, ctx)`, `testCapability(id)` | `safety`, `traces` |
| **Safety & Permissions** | `src/core/safety/` | `authorize(capId, params, confirmed)`, `sanitizeUntrusted(src, text)`, `redactSecrets(text)` | `db`, `config` |
| **Agent Orchestrator** | `src/core/orchestrator/` | `createTask(goal, opts)`, `runTask(id)`, `confirmStep(id)`, `cancelTask(id)`, `pauseTask(id)` | `brain`, `capabilities`, `safety`, `traces`, `db` |
| **AI Brain** | `src/core/brain/` | `analyzeIntent(msg, ctx)`, `buildPlan(goal, caps, ctx)`, `replanOnFailure(task, err)` | `models`, `memory`, `capabilities` |
| **Perception Client** | `src/core/perception/` | `getLiveContext()`, `captureScreen(opts)`, `inspectUiTree(opts)`, `runOcr(roi)` | `device-bridge`, `safety` |
| **Control Client** | `src/core/control/` | `execDesktopAction(act)`, `execBrowserAction(act)`, `execActionBatch(acts)` | `device-bridge`, `safety`, `perception` |
| **Research Engine** | `src/core/research/` | `startResearch(obj, mode)`, `cancelResearch(id)`, `streamEvents(id)` | `models`, `control`, `safety`, `db` |
| **Memory Engine** | `src/core/memory/` | `remember(item)`, `recall(query, scope)`, `forget(id)`, `auditVault()` | `db`, `config` |
| **Voice Gateway** | `src/voice/` + `mini-services/voice/` | `handleVoiceTurn(audio, session)` -> dispatches to `Orchestrator` / `Brain` | `orchestrator`, `brain`, `models` |
| **Builder & Telemetry** | `src/core/builder/` | `getArchitectureGraph()`, `getSystemHealth()`, `getTraces()`, `runModuleTests()` | read-only hooks into all registries + `db` |

---

## 4. Target Project Directory Structure

```text
d:\DREAM PROJECT\
├── docs/                          # Foundational engineering documents (8 files)
├── prisma/                        # SQLite schema & versioned migrations
├── db/                            # SQLite database (custom.db) & sealed vault key
├── src/
│   ├── app/                       # Next.js App Router pages & thin HTTP/SSE route handlers
│   │   ├── api/                   # Validated REST/SSE endpoints delegating to src/core/*
│   │   ├── globals.css
│   │   ├── layout.tsx
│   │   └── page.tsx               # Thin shell mounting JarvisShell
│   ├── core/                      # Modular TypeScript backend (strictly typed, no UI imports)
│   │   ├── config/                # Central env, settings, encrypted provider config
│   │   ├── models/                # ModelAdapter interface + Azure/OpenAI/Anthropic/Gemini/Local
│   │   ├── capabilities/          # CapabilityRegistry + modular capability packs (fs, os, browser, research, mcp, dev)
│   │   ├── safety/                # 3-level permissions, Layer-A policy, Layer-B prompt-injection guard, secret redactor
│   │   ├── orchestrator/          # Task state machine, DAG runner, verifier, recovery, trace spans
│   │   ├── brain/                 # Intent analyzer, planner, context builder
│   │   ├── memory/                # 4-category memory, AES-256-GCM vault, project-isolated RAG
│   │   ├── research/              # Multi-round web investigation, verifier, fact/estimate/assumption reporter
│   │   ├── work/                  # Projects, todos, CRM, outreach drafts, automations, finance
│   │   ├── bridge/                # Hardened HTTP client + lifecycle manager for device-agent
│   │   └── builder/               # Architecture graph, system monitor, tool lab runner, diagnostics
│   ├── components/
│   │   ├── ui/                    # Reusable Radix/shadcn primitives
│   │   └── jarvis/                # Dark-first 6-tab UI (Assistant, Research, Work, Memory, Builder, Settings)
│   │       ├── shell/             # Top/side navigation, collapsible activity drawer, command palette
│   │       ├── assistant/         # Chat stream, voice orb, approval cards, attachment bar
│   │       ├── research/          # Live research workspace
│   │       ├── work/              # Projects, tasks, CRM, outreach, automations
│   │       ├── memory/            # 4-category memory + vault + RAG inspector
│   │       ├── builder/           # Architecture Explorer, Capability Registry, Tool Lab, Model Studio, Inspector, Monitor, Console
│   │       └── settings/          # Providers, permissions, voice, device bridge
│   └── lib/                       # Shared low-level utilities (db singleton, logger, json, errors)
├── device-agent/                  # Modular Python 3.12 Windows perception & control runtime (:8844)
│   ├── app.py                     # Thin FastAPI bootstrap, token auth, router registration
│   ├── core/                      # Config, audit logger, path guard, command denylist
│   ├── routers/                   # perception.py, uia.py, input.py, browser.py, files.py, system.py, runtime.py, overlay.py
│   └── services/                  # Stateful Playwright manager, live MSS/OpenCV loop, comtypes UIA engine
├── mini-services/voice/           # Node 24 compatible Socket.IO voice bridge -> Plane 1 Orchestrator
├── tests/                         # Unit, integration, contract, and E2E Playwright/API tests
└── [archive/legacy cleanup later] # api/, core_engine/, laptop-engine/, scratch files (only removed with explicit user approval)
```

---

## 5. Major Risks & Technical Constraints

1. **Duplicate / Conflicting Codebases (`api/`, `core_engine/`, `laptop-engine/`):** Leaving them mixed with live code confuses contributors and tools. *Mitigation:* Freeze them immediately and archive/remove only after explicit approval.
2. **Missing Tauri 2 Build Toolchain (`rustc`, `cargo`, VS C++ Build Tools):** Blocks compiling `src-tauri/` today. *Mitigation:* Decouple desktop shell behind localhost HTTP/SSE so Milestone 1 runs immediately and Tauri 2 wraps cleanly once toolchain is installed.
3. **Missing `.NET SDK` & `pycaw`:** Blocks building a custom C# UIA daemon and breaks `device-agent` audio volume if `pycaw` isn't installed. *Mitigation:* Use Python `comtypes` `UIAutomationCore.dll` (already working) and verify/install `pycaw` in Python env during M1.
4. **Voice Service Runtime Mismatch (`bun` vs. Node 24):** `mini-services/voice/package.json` invokes `bun`, which is not installed. *Mitigation:* Migrate voice scripts to Node 24 (`tsx` or native TypeScript strip-types in Node 24) and route all turns through Plane 1.
5. **Security & Type Debt in Current ARIA:** `ignoreBuildErrors: true` in `next.config.ts` hides type bugs; `permissions.ts` sets risky actions (`send_message`, `install_software`, `account_change`) to level 1 (`auto`); traces/router stats are in-memory only. *Mitigation:* Fix all three in Milestones 1–2.
6. **Desktop Automation Fragility:** Windows UWP/Electron/game surfaces sometimes lack UIA trees; Playwright managed profile lacks user cookies; CAPTCHAs must pause for human action. *Mitigation:* Strict tiered fallback (`API/MCP → Playwright DOM → Windows UIA → OCR/Vision`) + mandatory verification + HITL pause on CAPTCHA/OTP/auth walls.
