# TESTING STRATEGY — JARVIS (Rebuilt on ARIA)
**Document Status:** Draft v1.0  
**Principle:** Mocks are strictly limited to isolated unit tests and explicitly labeled provider stubs. Every milestone requires verified end-to-end execution against real SQLite, real Node/Python runtimes, and real Windows/Playwright targets.

---

## 1. Test Pyramid & Tooling

| Level | Scope | Tools | Target Frequency |
|---|---|---|---|
| **Static & Type Checks** | Strict TypeScript (`tsc --noEmit`), ESLint, Python `ruff` + `mypy` | `tsc`, `eslint`, `ruff` | Every change / pre-commit |
| **Unit Tests** | Safety Layer A/B rules, secret redaction, Zod schemas, ModelRouter fallback & circuit breaker, DAG dependency scheduler, memory deduplication & vault crypto | `vitest` (or `node --test`) + `pytest` | Every PR / task |
| **Contract & Integration Tests** | Next.js API routes ↔ SQLite/Prisma; Plane 1 ↔ Plane 2 (`device-agent`) HTTP/auth contract; Capability Registry invocation & permission gates | `vitest` + `pytest` (`httpx` / `TestClient`) | Every milestone |
| **Live Automation & E2E Tests** | Real Playwright browser interaction, real Windows UIA (`Notepad` / `Explorer`), live Perception frame-diff/OCR, UI 6-tab navigation & Builder Mode flows | Playwright + `device-agent` live suite | Every milestone (from M3 onward) |
| **Security & Regression Checks** | Path traversal (`8.3`, symlinks), prompt injection payloads, level-3 locked floor checks, child-process env secret leak checks, `next build` | Custom security test suite | Every milestone |

---

## 2. Mandatory Acceptance Gates Per Milestone

Before any milestone is declared complete:
1. **Clean Boot:** Plane 1 (`:3000`) and Plane 2 (`:8844`) start without unhandled exceptions.
2. **Database Integrity:** `prisma migrate status` reports clean schema; read/write/migration verified on SQLite.
3. **Failure Handling:** Simulated provider failure (`410`/`404`/timeout), invalid tool input, and permission denial (`level 2` pause / `level 3` block) behave deterministically.
4. **Resource Measurement:** Idle CPU % and RSS memory of Node + Python processes measured and recorded in the milestone status report.
5. **No Silent Stubs:** Any unconfigured provider/hardware reports honest `unconfigured` or `unavailable` status rather than synthetic success.

---

## 3. Existing Verification Assets to Preserve & Upgrade

- `scratch/eval_aria2.mjs` (referenced in `ARIA_2_TEST_REPORT.md`) and `tests/` should be formalized into `tests/e2e/` and `tests/integration/` with deterministic pass/fail exit codes rather than living in `scratch/`.
- Fix `next.config.ts` (`ignoreBuildErrors: false`) so `npm run build` acts as a real type + bundle gate.
