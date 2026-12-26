# PERFORMANCE BOTTLENECK REPORT — ARIA Audit
**Target Repo:** `d:\DREAM PROJECT`  
**Audit Method:** Direct static code inspection of ARIA hot paths, IPC boundaries, database access, and runtime toolchain verification (no fabricated benchmarks; all latency causes cited directly from inspected files).

---

## 1. Executive Summary

ARIA feels slow and fragmented not because of one single bug, but because **every user turn traverses multiple synchronous HTTP hops, redundant database/filesystem probes, blocking LLM JSON envelopes, and polling loops** across three disconnected runtimes (`Next.js :3000`, `Bun Voice :3001`, `Python Device Agent :8844`). Furthermore, `bridge.ts` auto-launches the **wrong legacy directory** (`laptop-engine/run.py`) instead of `device-agent/aria_agent.py`.

---

## 2. Verified Architectural Bottlenecks (By Execution Path)

### B1 — Multi-Hop HTTP & Process Fragmentation
- **Observed Path:** Voice turns hit `:3001` (`mini-services/voice/index.ts`), call Azure directly or HTTP-POST to Next.js `:3000/api/chat`, which reads SQLite via Prisma, then HTTP-POSTs to Python `:8844` (`device-agent`), which inside `device-agent/agent_modules/engine_bridge.py` (`_call_local`, lines 49–58) creates a **new `httpx.AsyncClient(timeout=25.0)` per action** to make **another HTTP request back to `http://127.0.0.1:8844`**!
- **Impact:** Unnecessary TCP/HTTP serialization overhead on every internal step, broken cancellation propagation across 3 processes, and duplicate session state (`mini-services/voice/data/sessions.json` vs. Prisma `db/custom.db`).

### B2 — Pre-Planning Latency Overhead on Every Chat Turn (`src/app/api/chat/stream/route.ts` & `src/lib/aria/brain.ts`)
- **Observed Path:** Before a model token is even requested, `think()` / `chat/stream` runs `isBridgeConnected()` (`bridge.ts` lines 224–245: 10s TTL cache, `6s` ping timeout, plus up to `1.5s + 2.0s + 2.5s` sequential launch polling if down), `getPromptRagContext()`, `getMcpPromptCatalog()`, `readMemories()` (AES-256-GCM decrypt + relevance scoring), `loadEnabledSkills()`, `getRecentRelationshipContinuity()`, and `/perception/live` (capped at `900ms` race).
- **Impact:** Adds hundreds of milliseconds to multiple seconds of pre-LLM overhead on simple commands and conversational turns, and risks triggering `laptop-engine/run.py` spawn attempts when the bridge is offline.

### B3 — Wrong Legacy Agent Path & Redundant DB Reads in `bridge.ts`
- **Observed Code (`src/lib/aria/bridge.ts`):**
  - Line 53: `path.resolve(process.cwd(), 'laptop-engine', 'run.py')` launches the legacy `laptop-engine/` instead of `device-agent/`.
  - Lines 109–114: `bridgeFetch()` calls `await getSettings()` (SQLite query) on every single call and runs `bridgePing()` (`6s` timeout) before the actual request when `bridgeCache` expires or fails.
  - Lines 121–139: Iterates token candidates sequentially with `12s` timeouts per attempt.

### B4 — Monolithic JSON-Envelope Streaming Delay (`src/app/api/chat/stream/route.ts`)
- **Observed Code (`ReplyStream`, lines 46–146):** The brain prompt asks the LLM to return a structured JSON envelope (`{intent, reply, memories, plan}`) even during streaming chat. `ReplyStream` buffers tokens until it detects `{` vs plain text, locates `"reply": "`, and character-scans escape sequences—meaning **task planning (`plan[]`) cannot start executing until the entire JSON response completes**.
- **Impact:** Time-to-First-Action (`TTFA`) is blocked behind full LLM response generation instead of streaming tool/action intentions immediately.

### B5 — Polling Loops & Synchronous Blocking in Execution
- **Observed Code:**
  - `device-agent/agent_modules/engine_bridge.py` (`wait_for_state`, lines 124–136): Polls `live_perception.get_live_snapshot()` every `250ms` in an `asyncio.sleep(0.25)` busy loop instead of awaiting an event/condition variable when MSS/OpenCV captures a frame change.
  - `device-agent/agent_modules/uia_inspect.py` (`UIA_BUDGET_S = 5.5`): COM `UIAutomationCore.dll` tree walks (`MAX_DEPTH = 6`, `MAX_NODES = 250`) run synchronously; combined with `pyautogui` and `pygetwindow`, calling UIA directly on FastAPI worker threads stalls concurrent requests unless explicitly isolated to a dedicated STA/worker thread.
  - `src/lib/aria/computer-use.ts` (lines 71–664): Every turn in the reactive loop runs an LLM call (`responsesJsonTurn` or `routerJson` → `azure.ts`), even for deterministic sequences unless `batch_actions` is manually chosen by the model; additionally, `work-view.tsx` and `device-view.tsx` rely on HTTP interval polling (`3s`) instead of WebSocket push events.

### B6 — Redundant Model Roundtrips & Azure-Only Coupling (`router.ts`, `azure.ts`)
- **Observed Code:**
  - `ARIA_2_ARCHITECTURE.md` documented `AZURE_OPENAI_RESEARCH_DEPLOYMENT="o3"` returning `HTTP 410 Deprecated` before fallback; `azure.ts` is hardcoded to Azure Foundry URL patterns and `withRetry` backoff delays (`250ms–90s` timeout).
  - `router.ts` keeps telemetry in a volatile in-memory ring buffer (`500` entries), losing latency percentiles (`p50`/`p95`) and failure patterns on server restart.

### B7 — Broken / Missing Runtime Dependencies & Type Debt
- **`mini-services/voice/package.json`:** Configured for `bun --hot index.ts`, but `bun` is **not installed** on the machine (Node `v24.15.0` is installed).
- **`device-agent/requirements.txt`:** Lists `pycaw` (for audio/volume), which is **not installed** (`False` in Python 3.12 env check), and `pytesseract` relies on `C:\Program Files\Tesseract-OCR\tesseract.exe` (installed, but not on `PATH`). `faster_whisper` is **not installed** locally.
- **`next.config.ts`:** `typescript: { ignoreBuildErrors: true }` hides type regressions across 2,181-line `tools.ts` and 1,024-line `orchestrator.ts`.

---

## 3. Baseline Performance Instrumentation Plan (Phase 9 & Milestone 1)

Because ARIA lacked persistent end-to-end metrics, JARVIS will measure and store the following metrics in SQLite (`ExecutionTrace` & `PerfMetric`) on every run before claiming optimization gains:
1. **Time to First Token (`TTFT`)** — user submit → first streamed token at UI.
2. **Time to First Action (`TTFA`)** — user submit → first deterministic or planned capability execution starts (Fast Path target: `<150 ms` local dispatch without LLM).
3. **UIA / Browser Action Latency** — Python `comtypes` / Playwright execution duration (`p50`, `p95`).
4. **Screen Observation Latency** — MSS capture + OpenCV diff/dHash + optional OCR duration.
5. **Task Completion & Recovery Time** — total end-to-end task wall time and recovery overhead.
6. **Idle & Active Footprint** — Node + Python RSS memory (MB) and CPU % sampled via `psutil`.
