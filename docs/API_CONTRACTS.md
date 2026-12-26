# API CONTRACTS — JARVIS (Rebuilt on ARIA)
**Document Status:** Draft v1.0  
**Transport:** Localhost HTTP/JSON + Server-Sent Events (SSE) on `127.0.0.1:3000` (Plane 1) and `127.0.0.1:8844` (Plane 2). All payloads validated with **Zod** (TypeScript) and **Pydantic v2** (Python).

---

## 1. Plane 1 — Core Backend & Builder API (`src/app/api/*`)

### 1.1 Assistant & Chat
- `POST /api/chat/stream`
  - **Request:** `{ conversationId?: string, message?: string, editMessageId?: string, regenerate?: boolean, attachments?: AttachmentRef[] }`
  - **Response (`text/event-stream`):** `token`, `plan_created`, `task_started`, `approval_required`, `done`, `error` events.
- `GET /api/conversations` | `GET /api/conversations/[id]` | `DELETE /api/conversations/[id]`

### 1.2 Task Execution Engine
- `GET /api/tasks` — List tasks filtered by status (`pending | planning | awaiting_approval | running | verifying | recovering | completed | failed | cancelled`).
- `GET /api/tasks/[id]` — Full task record, step DAG, trace spans, and `RunReceipt`.
- `POST /api/tasks/[id]/confirm` — `{ stepId: string, approved: boolean, note?: string }` (resumes `awaiting_approval` or cancels step).
- `POST /api/tasks/[id]/control` — `{ action: "pause" | "resume" | "cancel" }`.
- `POST /api/device/stop-all` — Deterministic emergency stop across all running tasks, voice turns, and Python automation sessions.

### 1.3 Memory Engine (4 Categories + Project Isolation)
- `GET /api/memory?category=&projectId=&q=` — Returns memory metadata (decrypted values only via explicit `/api/memory/reveal` after passphrase unlock).
- `POST /api/memory` — `{ category: "preference" | "project" | "task_history" | "knowledge", key: string, value: string, projectId?: string }`.
- `DELETE /api/memory/[id]` — User-controlled deletion + audit entry.
- `POST /api/rag/search` — `{ query: string, projectId?: string, sourceTypes?: string[] }`.

### 1.4 Research Engine & Direct Chrome Web-AI Delegation
- `POST /api/research` — `{ objective: string, mode: "quick" | "deep" | "market" | "competitive" | "technical" | "leads", depth: "fast" | "standard" | "thorough", backend?: "perplexity_web" | "native_search" | "auto" }`.
- `GET /api/research/[id]/events` — Live SSE/WS stream of stages, discovered sources, verified findings (`verified_fact` / `estimate` / `assumption`), and final report.
- `POST /api/research/[id]/cancel`
- **Capability `research.web_ai_delegate` (Zero-API Chrome Web-AI):**
  - **Input:** `{ target: "perplexity" | "chatgpt" | "claude" | "gemini", prompt: string, browserMode: "cdp" | "persistent", timeoutMs?: number }`
  - **Output:** `{ ok: boolean, status: "completed" | "needs_user_auth" | "needs_user_captcha" | "failed", answerText: string, citations: Array<{ title?: string, url: string }>, capturedAt: string }`

### 1.5 Builder Mode APIs (New / Consolidated)
- `GET /api/builder/architecture` — Returns live module inventory, dependency edges, and health statuses.
- `GET /api/builder/capabilities` — Lists all registered capabilities (`id`, `name`, `version`, `category`, `permissionKey`, `enabled`, `health`, `schemaJson`).
- `POST /api/builder/capabilities/[id]/toggle` — Enable/disable capability (blocks disabling core safety capabilities).
- `POST /api/builder/capabilities/[id]/test` — `{ input: Record<string, unknown>, dryRun?: boolean }` → executes capability in Tool Laboratory and records `CapabilityTestRun`.
- `GET /api/builder/models` | `POST /api/builder/models/provider` | `POST /api/builder/models/route` | `POST /api/builder/models/test` — Provider CRUD (never returns raw API keys), role routing config, live probe.
- `GET /api/builder/traces?limit=&status=` — Persisted `ExecutionTrace` + `ModelCallMetric` percentiles (`p50`, `p95`, error counts).
- `GET /api/builder/system` — Aggregated CPU, RAM, GPU (NVIDIA `nvidia-smi` if present, else graceful `null`), disk, active processes, Plane 2 bridge latency, and voice gateway health.
- `POST /api/builder/tests/run` — Runs controlled module verification suite (`unit` / `contract` / `smoke`) and streams output.

### 1.6 Safety & Permissions
- `GET /api/permissions` | `PATCH /api/permissions` — Updates permission level only if `newLevel >= floor` (locked `floor === 3` entries reject mutation with HTTP `403`).

---

## 2. Plane 2 — Windows Perception & Control Agent (`127.0.0.1:8844`)

All endpoints except `GET /ping` require `X-Aria-Token` matching the local secret.

| Group | Endpoints | Contract Notes |
|---|---|---|
| **Health** | `GET /ping`, `GET /system` | Returns agent version, CPU/RAM/disk, active modules, OCR/Playwright availability. |
| **Perception** | `GET /perception/live`, `GET /perception/screen`, `POST /perception/ocr`, `POST /perception/config`, `GET /screenshot` | Live frame-diff state (`dHash` dedupe), active window/process, `user_takeover` flag, on-demand screenshot/OCR. |
| **Windows UIA** | `POST /uia/tree`, `POST /uia/find`, `POST /uia/click`, `POST /uia/settext`, `POST /uia/press` | `comtypes` `UIAutomationCore.dll` bounded tree traversal (depth/node/time capped). |
| **Browser (CDP)** | `POST /browser/launch`, `POST /browser/navigate`, `GET /browser/elements`, `POST /browser/click`, `POST /browser/type`, `POST /browser/extract`, `POST /browser/screenshot`, `POST /browser/close` | Headed Playwright Chromium with numbered element IDs, serialized lock, and domain/action safety checks. |
| **Unified Engine** | `POST /engine/execute` | Dispatches typed actions (`inspect_desktop`, `wait_for_state`, `launch_application`, `switch_application`, `batch_actions`, etc.). |
| **Files & Sandbox** | `GET /files/list`, `POST /files/read`, `POST /files/write`, `POST /files/copy`, `POST /files/rename`, `POST /runtime/exec` | Canonicalized path protection, zero permanent delete endpoints, secret-filtered child env. |
| **Overlay HUD** | `GET /overlay/state`, `POST /overlay/show`, `POST /overlay/hide` | Click-through visual bounding box / status pill during active automation. |

---

## 3. Unified Model Adapter Interface (`src/core/models/types.ts`)

```typescript
export type ModelRole = 'fast' | 'reasoning' | 'vision' | 'extract'

export interface ModelMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | ContentPart[]
}

export interface ModelResponse {
  text: string
  model: string
  provider: string
  responseId?: string
  usage: { inputTokens: number; outputTokens: number }
  durationMs: number
}

export interface ModelAdapter {
  readonly id: string
  readonly kind: 'azure_foundry' | 'openai' | 'anthropic' | 'gemini' | 'openai_compatible'
  complete(req: ModelRequest, signal?: AbortSignal): Promise<ModelResponse>
  stream(req: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelStreamChunk>
  healthCheck(): Promise<{ ok: boolean; latencyMs: number; detail?: string }>
}
```
