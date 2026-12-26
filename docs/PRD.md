# PRD — JARVIS (Rebuilt on ARIA)
**Document Status:** Draft v1.0 (Architecture & Planning Phase)  
**Target Platform:** Windows 11 Desktop (Local-First Hybrid)  
**Baseline Codebase:** `d:\DREAM PROJECT` (ARIA v2 / Next.js + Python Device Agent + SQLite)

---

## 1. Product Vision

**JARVIS** is a personal AI operating system, autonomous computer-use agent, deep research engine, startup operations assistant, and self-inspection/development workspace (**Builder Mode**) built by evolving and refactoring the existing **ARIA** codebase in `d:\DREAM PROJECT`.

Instead of building a generic chatbot or discarding working infrastructure, JARVIS consolidates ARIA's proven capabilities (AES-256-GCM memory vault, live MSS/OpenCV desktop perception, `comtypes` Windows UI Automation, Playwright CDP browser automation, multi-round research pipeline, MCP client support) into a cohesive, strictly typed, secure, modular desktop application with two integrated modes sharing a single runtime:

- **Mode A — Assistant Mode:** Natural text + voice interaction, autonomous Windows & browser execution, verified web research, document/startup operations, and project-scoped persistent memory.
- **Mode B — Builder Mode:** First-class internal engineering workspace to inspect architecture, manage the capability registry, test tools in a sandboxed Tool Laboratory, configure provider-independent AI models, inspect task traces/logs, curate memory, monitor CPU/RAM/GPU telemetry, and manage extensions safely.

---

## 2. Target User & Hardware Constraints

- **Primary User:** Solo founder / builder / power user operating on Windows 11.
- **Target Hardware Baseline (Observed):**
  - OS: Windows 11 Home Single Language (`10.0.26200`, 64-bit)
  - CPU: Intel Core i5-13420H (8 cores, 12 threads)
  - GPU: NVIDIA GeForce RTX 3050 (6 GB VRAM)
  - RAM: 16 GB system memory
- **Resource & Latency Goals:**
  - Idle desktop shell + backend overhead kept low; no continuous screenshot capture or local LLM loading when idle.
  - Streaming responses for perceived responsiveness; deterministic local execution (zero LLM calls) for file, OS, and DOM/UIA steps where possible.
  - Cloud inference by default for complex reasoning/vision, with optional local OpenAI-compatible/Ollama routing.

---

## 3. Operating Modes & Navigation

The UI consolidates ARIA's fragmented navigation (`talk`, `research`, `work`, `recent`, `memory`, `you`, plus legacy 16-item `sidebar.tsx`) into **6 dark-first, low-noise primary workspaces**:

1. **Assistant:** Unified chat + voice control, live collapsible execution activity panel, inline approval cards for gated actions, file attachments, and active model indicator.
2. **Research:** Structured deep-web investigations with live stage progress, source reliability grading (`A–D`), verified facts vs. estimates/assumptions separation, and exportable reports.
3. **Work:** Startup & personal execution hub — Tasks & Execution Queue, Projects/Milestones, Todos, CRM Leads, Outreach Drafts (approval-gated), Automations, and Finance ledger.
4. **Memory:** Four-category persistent memory manager (Personal Preferences, Project Context, Task History, Knowledge & Research) backed by the AES-256-GCM vault + project isolation + semantic RAG search.
5. **Builder:** First-class developer workspace containing:
   - *Architecture Explorer* (live module graph, health, dependencies)
   - *Capability Registry* (all tools, schemas, permissions, versions, health, test status)
   - *Tool Laboratory* (schema-validated dry-run / live execution tester)
   - *Model Studio* (multi-provider adapters, role routing, circuit breaker & latency stats)
   - *Execution Inspector* (persistent task plans, step states, trace spans, verification receipts, error logs)
   - *Memory Inspector* (vault audit log, RAG chunk diagnostics, duplicate/isolation checks)
   - *System Monitor* (CPU, RAM, GPU where available, active processes, module states, error counts)
   - *Development Console* (controlled module validation, test runner, capability installation gate)
6. **Settings:** Provider credentials (secure storage), permission policy levels, voice/device bridge settings, theme/preferences, and system diagnostics.

---

## 4. Functional Requirements (Core Engines)

| ID | Engine | Key Requirements |
|---|---|---|
| **FR-1** | **Agent Orchestrator** | Explicit task lifecycle (`pending → planning → awaiting_approval → running → verifying → recovering → completed / failed / cancelled`). Never executes raw mouse/keyboard directly; emits typed capability invocations through the execution & safety layer. Never reports success without post-action verification. |
| **FR-2** | **AI Brain & Browser Web-AI Delegation** | Core reasoning/orchestration via configurable `ModelAdapter` (existing Azure/OpenAI/Gemini/Anthropic/Ollama). Plus **Direct Chrome Web-AI Delegation (`research.web_ai_delegate`) as a primary research/specialist path** — opening `perplexity.ai` (or other configured web AIs) directly in the user's Chrome (`:9222` CDP or persistent profile), submitting prompts, extracting answers + citations without requiring separate Perplexity API keys. |
| **FR-3** | **Perception Engine** | On-demand & task-scoped live perception (`MSS + OpenCV` diffing + `dHash` deduplication). Semantic-first hierarchy: App/Workspace API → MCP → Playwright DOM → Windows UIA (`comtypes`) → OCR (`Tesseract`) / Vision coordinates. |
| **FR-4** | **Computer Control Engine** | Launch/close/focus apps, click/type/scroll/drag via UIA or Playwright CDP, manage tabs, fill forms, handle mouse-takeover detection, and execute deterministic action batches with post-step verification. |
| **FR-5** | **Research Engine** | Multi-round web search, page extraction, claim cross-verification, source reliability scoring, contradiction detection, and strict labeling of *Verified Facts* vs. *Estimates* vs. *Assumptions*. |
| **FR-6** | **Memory Engine** | 4 categories (`preference`, `project`, `task_history`, `knowledge`), SQLite persistence, AES-256-GCM sealing for sensitive personal entries, duplicate prevention, project-level isolation, user deletion. |
| **FR-7** | **Voice Engine** | Unified interface to the same Orchestrator/Brain (no split session store). STT, streaming TTS, VAD, barge-in cancellation, configurable voice providers, running cleanly on Node.js 24 without requiring `bun`. |
| **FR-8** | **Safety & Permission Engine** | 3-level policy (`auto`, `ask`, `never`) with locked floors. Mandatory HITL confirmation before financial transactions, external sends, important deletions, untrusted software installs, security changes, or irreversible account changes. Layer-B prompt-injection isolation for untrusted web/OCR text. |
| **FR-9** | **Modular Capability System** | Declarative capability manifest (`id`, `name`, `version`, `inputSchema`, `outputSchema`, `permissions`, `health`, `tests`) so new tools register without modifying the central orchestrator. |

---

## 5. Non-Functional Requirements

- **Type Safety & Build Discipline:** Remove `typescript: { ignoreBuildErrors: true }` from `next.config.ts`; enforce strict TypeScript (`tsc --noEmit`), Zod runtime validation on all API/tool boundaries, and Ruff/mypy on Python modules.
- **Security:** Zero hardcoded secrets; API keys stored encrypted at rest (Windows DPAPI / OS vault or sealed vault) and never exposed to frontend JS; secret-filtered child process environments.
- **Observability:** Persisted `ExecutionTrace` spans, model call metrics, and structured JSON logs across TypeScript and Python services.
- **Honesty:** No simulated/mocked functionality presented as live behavior. Unimplemented or unavailable hardware/provider capabilities report accurate status.

---

## 6. Explicit Non-Goals for Milestone 1

- Full Tauri 2 native installer packaging (deferred until Rust + VS C++ Build Tools prerequisite is installed, though architecture & API boundaries are designed for Tauri 2 from day one).
- Complex external vector databases (PostgreSQL/pgvector/Chroma) or Redis event bus — SQLite remains the sole database until scale demonstrates a concrete need.
- Local 7B+ LLM inference by default (too heavy for 16 GB RAM / 6 GB VRAM alongside desktop apps + Playwright).
