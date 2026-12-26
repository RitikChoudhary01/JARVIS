# Skydive Continuous Laptop-Control Integration

Skydive (`jarvis_core/agents/orchestrator.py`) is the single computer-use execution loop for JARVIS.
It is reachable from the Next.js chat, the live voice room, the Python voice bridge and the task UI.

## Loop

```
observe -> decide -> authorize -> execute -> report -> (loop until goal verified)
```

- One action at a time on a fresh screen state (UIA + OCR + browser DOM).
- Safety gate: destructive/system actions (`delete_path`, `run_command`, payments, sends, logins,
  CAPTCHA/OTP/password) pause with `awaiting_approval` and ask the user before continuing.
- Real progress events only: `task.stage`, `langgraph.node`, `task.completed/failed/cancelled`,
  `task.paused/resumed/steered`. The UI status line and task cards consume these events; no
  simulated progress bars.

## Why Skydive is fast — and what JARVIS mirrors

Research notes from OpenAI's "Meet Skydive" (Dec 2026): Skydive is 17–26× faster at see→click than
classic screenshot-loop computer use. The speed comes from rebuilding the whole loop, not a single
trick:

| Skydive technique | JARVIS equivalent |
| --- | --- |
| Live continuous video of the desktop streamed to the model (no screenshot→ask→screenshot) | Task-scoped WGC/mss capture + `live_perception` watcher that refreshes semantic state on real screen changes; `node_observe` reuses the cached snapshot instead of rebuilding UIA/OCR every cycle |
| Starts acting on the first step while the user is still describing | Deterministic fast-path (`try_deterministic_fast_path`) executes common commands in <1ms with zero LLM calls; speculative micro-batches queue up to 4 tightly coupled steps per model call |
| Rebuilt real-time control stack, custom cursor speed | Tuned settle caps (`JARVIS_SETTLE_QUIET_S=0.22`, `JARVIS_SETTLE_MAX_S=1.1`), non-visual tools (volume/brightness/media/status) skip settle and new-frame waits entirely, reusable HTTP/2 model client with fast tier for `desktop_step` |
| Real-time safeguards that block/stop before an action | `node_authorize` confirmation gate plus a pre-execute stale-plan guard: if the live screen context (app/window/url/dialogs) changed while the model was deciding, the step is dropped and the task re-observes instead of acting on a stale plan |
| User input always wins | `desktop_scheduler` takeover + pause/steer endpoints; pausing/steering invalidates queued batch steps so the next action is freshly planned |
| Pauses for review on risky actions | `awaiting_approval` pause/resume for delete/run_command/power/send/payment/CAPTCHA/password with resumable snapshots |
| On-screen annotations / cursor overlay | Live Screen panel overlays real semantic vision boxes, real click/type ripple markers streamed from `execute`/`execute_result`, and the real OS cursor polled at ~9fps — all while keeping password/vault apps private |
| Streaming voice | Existing voice bridges + full-duplex barge-in is a queued future phase |

Tunables (environment): `JARVIS_SKYDIVE_MAX_CYCLES` (default 30), `JARVIS_SETTLE_QUIET_S` (0.22),
`JARVIS_SETTLE_MAX_S` (1.1).

## Routing (`choose_execution_mode`)

| Goal kind | Backend |
| --- | --- |
| Desktop apps, browser clicks, YouTube play, Settings, file ops, "scroll down" | Skydive (`skydive`) |
| Research, coding, docs, reports, multi-source analysis | Coordinator (`coordinator`) |

`/tasks/run` and WS RPC `langgraph.run` default to `mode="auto"` which calls `choose_execution_mode(goal)`.

## Pause / Approval / Resume

- When Skydive needs approval it stores a resumable snapshot in `_PAUSED_SKYDIVE[task_id]`
  (drops bulky screen state, keeps token + remaining batch) and returns
  `status="awaiting_approval"`, `requires_approval`, `approval_reason`, `pending_confirmation_tool`.
- `POST /tasks/{id}/confirm {approve: true|false, note?}` resumes the **same** task
  (`resume_skydive_task`): an approved `pending_confirmation_tool` runs exactly once; a `need_user`
  pause (CAPTCHA/login/password) resumes with a note after the user resolves it. Reject cancels.
- `POST /tasks/{id}/pause|resume|steer|cancel` and WS RPC `task.pause|resume|steer|cancel`
  control live tasks (`cancel` also cancels paused ones; `resume` refuses when confirmation is pending).

## Endpoints

### jarvis_core (`:8844`)

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/tasks/run` | `{goal, mode?: "auto"|"skydive"|"coordinator", task_id?, background?, confirmed_tool?}` |
| GET | `/tasks/{id}` | Unified task view: `status`, `summary`, `steps`, `requiresApproval`, `approvalReason`, `pendingConfirmationTool` |
| POST | `/tasks/{id}/confirm` | Approve / reject a paused Skydive task |
| POST | `/tasks/{id}/pause` | Pause active loop |
| POST | `/tasks/{id}/resume` | Resume a paused loop (409 if confirmation required) |
| POST | `/tasks/{id}/steer` | Push mid-task steering instruction |
| POST | `/tasks/{id}/cancel` | Cancel active or paused task |
| POST | `/voice/command` | Voice bridge (STOP/RESUME/yes/no resolve paused Skydive tasks) |
| WS | `/ws` RPC | `langgraph.run`, `task.pause`, `task.resume`, `task.steer`, `task.cancel` |

Task responses are normalized to one shape with both camelCase and snake_case fields
(`taskId`, `requiresApproval`, `approvalReason`, `pendingConfirmationTool`, `summary`, `status`, `steps`).

### Next.js (`:3000`)

| Path | Behavior |
| --- | --- |
| `POST /api/jarvis/dispatch` | Proxies to `/tasks/run` (`mode: "auto"`, background by default), returns `taskId`/`mode`/`summary` |
| `POST /api/jarvis/control` | Per-task `pause|resume|cancel|steer` or global emergency stop/reset |
| `GET /api/tasks/{id}` | DB task or fallback to live Skydive `/tasks/{id}` (status mapped to UI vocabulary) |
| `POST /api/tasks/{id}/confirm` | DB confirmation or delegates to live Skydive confirm |
| `POST /api/tasks/{id}/control` | DB control or falls back to Skydive pause/resume/cancel/steer |
| `DELETE /api/tasks/{id}` | Cancel DB or Skydive task |
| `POST /api/chat/stream` | Chat pipeline; streams `activity` events, persists a `task` message for Skydive task ids |

## Frontends

- **Chat** (`src/core/orchestrator/jarvis-chat.ts`): desktop/browser goals go over WS `langgraph.run`
  (Skydive). Live `activity` events update the status line ("looking at your screen…",
  "clicking …"). If approval is needed the reply asks for **haan / nahi**; the next message resolves
  `/tasks/{id}/confirm` for that conversation. Aborting the stream cancels the Skydive task.
- **Task UI** (`src/app/page.tsx`, `TaskCard`): the conversation shows the task card, polled from
  `/api/tasks/{id}` every 1.5s with real steps; approve/reject buttons hit `/confirm`, pause/resume/cancel
  hit `/control`.
- **Live voice** (`mini-services/voice/index.ts`): `queueWork` dispatches in the background and
  `watchTaskForVoice` polls real task state, announces approvals, and speaks the final summary once.
- **Python voice bridge** (`jarvis_core/voice_bridge.py`): STOP cancels all active + paused Skydive
  tasks; RESUME continues a paused task; "haan/yes" approves the latest paused Skydive task;
  "nahi/no" rejects it; background work runs through Skydive.

## Live Screen View & Continuous Perception

- **Continuous live perception** (`jarvis_core/perception/live_perception.py`): while a Skydive task or
  the live screen viewer is active, a ref-counted watcher reuses the task-scoped WGC/mss capture,
  wakes on meaningful screen changes (via dHash change timestamp, no polling grabs), and keeps a fresh
  semantic `ScreenState` (browser DOM / Windows UIA / WinRT OCR) cached.
- **Faster Skydive loop**: `node_observe` prefers the fresh live snapshot (also requiring it to be at
  least as new as the frame captured after the previous action settled) and only falls back to a direct
  `build_screen_state` when the cache is cold. Telemetry records `live: true|false` per observe stage.
- **Live screen view UI** (`src/components/aria/screen-live.tsx`): a floating "Live Screen" button
  (chat page + live voice stage) opens a large 540px Skydive-style monitor showing the real MJPEG
  stream, active app/window, capture backend/latency, live perception status and current Jarvis
  activity line. It auto-opens while Jarvis is thinking/running a task (unless dismissed) and hides
  the video for privacy-protected apps (password/vault).
- **Skydive-style overlays** in the Live Screen panel (toggleable with the crosshair button):
  - live semantic vision boxes (`semantic.boxes` from `/perception/live`, normalized 0..1000,
    colored by source: browser DOM emerald, Windows UIA amber, OCR sky) with labels;
  - a click/type ripple keyed on `marker` streamed in real Skydive `execute`/`execute_result` events
    (`marker` normalized 0..1000, rose ring when `ok=false`);
  - the real OS cursor arrow polled from `/perception/cursor` (~110ms) while the panel is open and
    not on a protected app (the captured video itself contains no cursor pixels).
- **Task-scoped cost**: opening the view calls `begin_watch()` + `live_perception.start()`; closing it
  releases them, capture goes idle (`running: false`, `live_perception.active: false`).

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/stream` (core) | Live MJPEG frames from `capture_manager` (wakes capture + live perception while connected) |
| GET | `/perception/live` (core) | Screen metadata + `privacy_protected` + `live_perception` status + latest `semantic` summary + `semantic.boxes` (up to 24 boxes, normalized 0..1000) |
| GET | `/perception/cursor` (core) | Live OS cursor position normalized 0..1000 to the active monitor (`{ok,x,y,inside}`) |
| WS | `perception.live` RPC | Same live payload for `perception.live` capability / fast-path |
| GET | `/api/jarvis/screen` (Next) | Streams the core MJPEG feed to the browser (no buffering, no-store) |
| GET | `/api/jarvis/screen-state` (Next) | Proxies `/perception/live` for the Live Screen panel |
| GET | `/api/jarvis/cursor` (Next) | Proxies `/perception/cursor` for the cursor overlay |

## Tests

- `jarvis_core/tests/test_skydive_integration.py` — resumable confirmation (same task, no pre-approval
  execution), CAPTCHA/need_user pause + continue, routing, response normalization, live perception
  snapshot freshness/status, real click marker events, fast-path runs without LLM/capture watchers,
  non-visual batch executes without settle wait or extra LLM cycle.
- Existing suite: `python -m pytest jarvis_core/tests -q` (23 passed).
- Type check: `node node_modules/typescript/bin/tsc --noEmit`.
