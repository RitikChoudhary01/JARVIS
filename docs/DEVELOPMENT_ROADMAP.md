# DEVELOPMENT ROADMAP — JARVIS (ARIA → JARVIS Transformation)
**Document Status:** Draft v1.1 (Aligned with [ARIA_TO_JARVIS_MIGRATION_PLAN.md](../ARIA_TO_JARVIS_MIGRATION_PLAN.md))  
**Methodology:** Incremental, verification-gated phases (Phases 1–9). No phase is marked complete until the app boots, executes end-to-end without critical errors, measures real performance metrics, and passes its test suite.

---

## Phase 1 & Phase 2 — ARIA Audit & JARVIS Architecture (COMPLETED)
- Inspected `d:\DREAM PROJECT` and verified local toolchains, packages, and bottlenecks.
- Produced `ARIA_TO_JARVIS_MIGRATION_PLAN.md`, `docs/PERFORMANCE_BOTTLENECK_REPORT.md`, `docs/COMPONENT_REPLACEMENT_MATRIX.md`, and the 8 foundational docs in `docs/`.
- **Gate:** Awaiting user approval before destructive cleanup or Phase 3 rebuild.

---

## Phase 3 — Foundation Rebuild (Milestone 1 — NEXT)
**Goal:** Establish a strictly typed, secure, SQLite-backed foundation with persistent WebSocket transport, provider-independent `ModelAdapter`, and `CapabilityRegistry`.

### Scope of Phase 3
1. **Strict TypeScript & Config Hygiene:**
   - Remove `ignoreBuildErrors: true` from `next.config.ts` and resolve baseline TypeScript errors across `src/`.
   - Add central config validation and structured JSON logger (`src/lib/logger.ts`) with automatic secret redaction.
2. **Database & Security Hardening:**
   - Back up `db/custom.db`; apply additive Prisma migration for `ProviderConfig`, `ModelRoute`, `Capability`, `CapabilityTestRun`, `ExecutionTrace`, and `ModelCallMetric`; enable SQLite WAL mode.
   - Fix `DEFAULT_PERMISSIONS` unsafe level-1 defaults (`send_message`, `install_software`, `account_change`, `publish_content`, `terminal_run` → level 2).
   - Upgrade vault master key protection toward Windows DPAPI wrapping.
3. **Core Registries & Persistent WebSocket Bridge:**
   - Establish `CapabilityRegistry` (`src/core/capabilities/`) and provider-independent `ModelAdapter` (`src/core/models/`).
   - Replace `bridge.ts`'s `laptop-engine/run.py` path and per-call 6s HTTP pings with a persistent WebSocket channel (`ws://127.0.0.1:8844/ws`) carrying `CancellationToken` support.
4. **Approved Repo Cleanup & Python Dependencies:**
   - Archive/remove approved orphaned directories (`api/`, `core_engine/`, `plugins/`, `laptop-engine/`, temp root files) and install missing `pycaw`.

### Phase 3 Exit Criteria
- `npx tsc --noEmit` passes with **0 errors**; `npm run build` passes.
- Prisma migration applies cleanly to `db/custom.db` with zero data loss.
- WebSocket handshake between Plane 1 (`:3000`) and Plane 2 (`:8844`) verified; baseline idle CPU/RAM and ping latency measured.

---

## Phase 4 — Real-Time Fast Path Execution
- Modularize `device-agent/aria_agent.py` (1,682 lines) into `jarvis-runtime/` (`app.py`, `core/`, `routers/`, `services/`).
- Eliminate `_call_local` nested self-HTTP calls in `engine_bridge.py` and replace `wait_for_state` `0.25s` polling with `asyncio.Event` notifications from `live_perception.py`.
- Isolate `comtypes` UIA onto a dedicated COM STA worker thread so concurrent FastAPI/WebSocket events never block.
- Implement deterministic **Fast Path** command dispatch (zero LLM) with real-time `TTFA` and UIA/Playwright latency measurements.

## Phase 5 — LangGraph Intelligent Path & Model Routing
- Build Python **LangGraph** `StateGraph` (`understand → plan → authorize → act → verify → recover → report`) with SQLite checkpointer (`aiosqlite`), provider-independent model adapters, HITL `interrupt()` approval nodes, and instant cancellation.
- Stream graph node transitions and token deltas over WebSocket to UI.

## Phase 6 — Research & Contextual Memory
- Refactor Research Engine into a LangGraph subgraph enforcing `verified_fact | estimate | assumption`.
- Add **Direct Chrome Web-AI Delegation (`research.web_ai_delegate`)** as a primary research path: opening `perplexity.ai` (and ChatGPT/Claude/Gemini web) directly in Chrome (`:9222` CDP or persistent profile) with zero extra API keys, extracting answers + citation URLs, applying Layer-B sanitization, and pausing cleanly on any login/CAPTCHA gate.
- Implement strict 4-category Memory Engine (`preference`, `project`, `task_history`, `knowledge`) with project-level isolation and duplicate prevention.

## Phase 7 — Builder Mode & 6-Tab JARVIS OS Shell
- Replace fragmented ARIA views with **Assistant, Research, Work, Memory, Builder, Settings**.
- Implement all 8 **Builder Mode** panels (*Architecture Explorer*, *Capability Registry*, *Tool Laboratory*, *Model Studio*, *Execution Inspector*, *Memory Inspector*, *System Monitor*, *Development Console*).

## Phase 8 — Unified Streaming Voice & Interruption
- Replace `bun`-based `mini-services/voice/` (`sessions.json`) with a Node 24 / WebSocket streaming voice pipeline feeding the shared Orchestrator with barge-in cancellation.

## Phase 9 — Production Hardening & Tauri 2 Native Packaging
- Wrap UI + sidecars in **Tauri 2** (once `rustc`/`cargo` + MSVC Build Tools are installed).
- Benchmark `TTFT`, `TTFA`, UIA/browser `p50`/`p95`, idle CPU/RAM, recovery time, and run full security & soak tests.
