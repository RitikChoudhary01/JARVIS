---
name: security-sandbox-governance
description: Security standards, secret management rules, command execution sandboxing, input sanitization, and permission governance for AI agent operations.
---

# Security & Governance Skill

This skill establishes strict safety controls, privilege boundaries, input sanitization, and secret management standards for the AI assistant system.

---

## 1. Secret & Credentials Management

- **Zero Hardcoded Secrets**: Secrets (API keys, database passwords, OAuth tokens) must never be committed to git or printed in logs.
- **Environment Isolation**: Read configurations strictly from environment variables or encrypted vault stores (`python-dotenv`, HashiCorp Vault, AWS Secrets Manager).
- **Sanitized Logging**: Automatically redact API keys, Bearer tokens, and passwords from execution log streams using regex masking patterns.

---

## 2. Command Execution & Sandboxing Controls

- **Command Whitelisting**: Restrict automated shell execution to approved command prefixes.
- **Forbidden Actions**:
  - Never execute unverified destructive commands (`rm -rf /`, `Remove-Item -Recurse -Force C:\`, formatting drives).
  - Never execute network curl/wget execution pipelines directly without user inspection (`curl ... | sh`).
- **Timeout Enforcements**: Enforce strict execution timeouts (e.g. max 30 seconds for synchronous command calls).

---

## 3. Human-In-The-Loop (HITL) Gateways

Require explicit human authorization for high-risk operations:
1. Sending outbound emails or messaging contacts.
2. Modifying production databases or executing database schema drops.
3. Overwriting or deleting existing project files.
4. Performing financial or external transaction API calls.

---

## 4. Input Sanitization & Prompt Injection Protection

- Sanitize external user inputs and untrusted web scraped content before injecting into prompt templates.
- Delimit external data clearly using XML-style tags (`<user_data>`, `<scraped_content>`) to prevent prompt injection attacks.
