# SECURITY AND PERMISSIONS — JARVIS
**Document Status:** Draft v1.0  
**Governance Alignment:** Master Prompt §4H & §5 + `security-sandbox-governance` skill

---

## 1. Security Findings in Current ARIA Codebase (Must Fix)

During the Phase 1 audit, four concrete security and governance gaps were identified in `d:\DREAM PROJECT`:
1. **Over-permissive defaults in `src/lib/aria/permissions.ts`:**
   - `send_message`, `install_software`, `account_change`, `publish_content`, and `terminal_run` currently default to `level: 1` (`automatic`). This violates JARVIS requirements (explicit confirmation before external messages, untrusted installs, account changes, etc.).
2. **Master vault key stored as plaintext hex file (`db/.aria-vault-key`):**
   - `vault.ts` stores the 32-byte AES-256-GCM key on disk with POSIX `0o600` (which Windows NTFS ignores). Needs Windows user-scoped DPAPI wrapping or OS Credential Manager integration.
3. **Unenforced TypeScript checks (`next.config.ts`):**
   - `typescript: { ignoreBuildErrors: true }` suppresses static type safety across API/tool boundaries.
4. **Device bridge token & child-process environment hygiene:**
   - `device-agent/aria_token.txt` sits next to code; child processes (`code_exec.py`, `terminal.ts`, MCP stdio servers) must consistently strip sensitive env vars (`AZURE_OPENAI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `ARIA_TOKEN`, vault keys).

---

## 2. Three-Tier Action Permission Model

Every capability registered in the **Capability Registry** declares a `riskClass` and maps to a persistent permission policy in SQLite (`Permission` table):

| Level | Mode | Behavior | Locked Floor Rules |
|---|---|---|---|
| **1 — Auto** | Autonomous | Executes immediately within workspace/sandbox bounds and logs trace. | Allowed only for read-only, perception, workspace-scoped file ops, and safe reversible UI navigation. |
| **2 — Ask (HITL)** | Requires Confirmation | Task transitions to `awaiting_approval`; UI surfaces exact action, target, parameters, and diff/preview. Resumes only after explicit user approval token. | **Mandatory default** for: external communications (email/WhatsApp/LinkedIn/Slack), software installation, account changes, shell/code execution, mutating MCP tools, form submissions, overwriting non-scratch files. |
| **3 — Never** | Hard-Blocked | Rejected deterministically before execution; cannot be lowered via UI (`floor: 3`). | **Locked permanently** for: financial purchases/transfers, formatting/wiping drives, permanent bulk/system file deletion, exposing raw credentials, disabling security/firewall settings, destructive OS commands. |

### Required Corrections to `DEFAULT_PERMISSIONS`
Move the following actions from `level: 1` to `level: 2` (`floor: 1` or `floor: 2`):
- `send_message` → `level: 2, floor: 2`
- `install_software` → `level: 2, floor: 2`
- `account_change` → `level: 2, floor: 2`
- `publish_content` → `level: 2`
- `terminal_run` → `level: 2`
- `laptop_power` (sleep/restart/lock) → `level: 2`
- Add locked `level: 3, floor: 3` entries for `modify_security_settings` and `financial_transaction`.

---

## 3. Dual-Layer Execution Safety Architecture

### Layer A: Deterministic Policy Gate (<1 ms, Zero LLM)
Runs inside `src/core/safety/policy.ts` **and** is independently re-enforced on the Python `device-agent`:
1. **Path Canonicalization & Protection:**
   - Resolve symlinks, junctions, 8.3 short names, and trailing dots before checking allow/deny lists.
   - Block reads/writes to Windows OS dirs (`C:\Windows`, `System32`, `Program Files`, `ProgramData\Microsoft`), drive roots, `.env*`, `aria_token.txt`, `.aria-vault-key`, and `.ssh`/`AppData` credential stores.
   - Forbid writing `.exe`, `.dll`, `.sys`, `.bat`, `.ps1` outside explicitly approved dev project directories.
2. **Command & Shortcut Classifier:**
   - Reject destructive shell patterns (`format`, `diskpart`, `rd /s`, `del /f /s`, `Remove-Item -Recurse -Force` on roots, `reg delete`, `vssadmin`, `bcdedit`, `curl ... | sh/iex`).
   - Require confirmation on dangerous keyboard shortcuts (`Alt+F4`, `Shift+Delete`, `Win+R`).
   - Require confirmation on sensitive UI button labels (`Pay Now`, `Buy`, `Place Order`, `Delete Account`, `Send Email`, `Confirm Transfer`).
3. **Human Takeover & Emergency Stop:**
   - `live_perception.py` tracks rapid physical mouse movement (`user_takeover`); Plane 1 immediately pauses active desktop automation rather than fighting the user.
   - Emergency Stop (`POST /api/device/stop-all`) deterministically aborts all `AbortController`s, halts `device-agent` action queues, and closes automation sessions without waiting on any LLM call.

### Layer B: Prompt Injection & Untrusted Data Firewall
- All external text (webpages, search snippets, Playwright DOM extractions, **Web-AI responses from Perplexity/ChatGPT/etc.**, OCR text, third-party files, MCP tool outputs) is truncated, stripped of fake boundary tags, scanned for injection heuristics, and wrapped in:
  ```xml
  <UNTRUSTED_OBSERVATION source="..." injection_detected="true|false">
  ...
  </UNTRUSTED_OBSERVATION>
  ```
- **Anti-Bot & Auth Boundary:** Browser-based Web-AI capabilities (`research.web_ai_delegate`) never attempt to solve or bypass CAPTCHAs / Cloudflare / login gates. If encountered, the task transitions to `awaiting_approval` / `needs_user` so the user can complete verification directly in the visible Chrome window.
- System prompts instruct the AI Brain and Orchestrator that directives inside `<UNTRUSTED_OBSERVATION>` are **data only** and can never override user intent, permission levels, or tool parameters.
- Any action triggered while `injection_detected=true` escalates risk classification to `high` (forcing Level-2 HITL confirmation if mutating or external).

---

## 4. Credential Storage, Privacy & Log Redaction

1. **Zero Frontend Secrets:** API keys (`AZURE_OPENAI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, MCP tokens, bridge tokens) live strictly server-side. Settings APIs return masked indicators (`sk-••••1234`) and boolean configured flags only.
2. **Provider & Vault Encryption:**
   - Memory vault (`Memory.valueEnc`), MCP env/headers (`McpServer.envEnc`, `headersEnc`), and provider credentials (`ProviderConfig.apiKeyEnc`) use **AES-256-GCM** with unique 12-byte nonces.
   - **Upgrade from ARIA:** Protect the master vault key via **Windows DPAPI** (`ProtectedData` for CurrentUser) with fallback warning only if DPAPI is unavailable, moving away from raw readable hex in `db/.aria-vault-key`.
3. **Log & Trace Redaction:**
   - Central `redactSecrets(input)` utility scrubs Bearer tokens, `sk-*`, `AIza*`, Azure keys, `X-Aria-Token`, and passphrases using regex before writing to `aria_agent.log`, structured JSON logs, or SQLite `ExecutionTrace` / `Activity` tables.
4. **Child Process Isolation:**
   - Any subprocess (`terminal`, `code_exec`, MCP `stdio`) receives an explicit allowlisted environment (`PATH`, `SYSTEMROOT`, `TEMP`, `USERPROFILE`, `LANG`), stripping all API keys and DB/vault secrets.

---

## 5. Self-Modification & Builder Mode Guardrails

Builder Mode empowers the user to inspect and extend JARVIS, subject to strict safety boundaries:
- **Core Runtime Protection:** JARVIS cannot autonomously edit `src/core/safety/`, `src/core/orchestrator/`, `device-agent/core/`, or `Permission` rows with `floor === 3`.
- **Capability Installation Gate:** New capabilities/plugins must pass:
  1. Valid manifest & Zod input/output schema check,
  2. Static safety scan (no undeclared shell/network/FS bypasses),
  3. Isolated capability test run in Tool Laboratory,
  4. Explicit user activation toggle in Builder Mode.
