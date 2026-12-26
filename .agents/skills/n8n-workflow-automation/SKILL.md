---
name: n8n-workflow-automation
description: Best practices for building, debugging, credential management, webhook triggers, API integrations, and error recovery in n8n automation workflows.
---

# n8n Workflow Automation Skill

This skill defines integration patterns, workflow design rules, error handling strategies, and security standards for n8n automation pipelines.

---

## 1. Workflow Architecture & Best Practices

### Design Principles
- **Modular Sub-Workflows**: Split large complex workflows into smaller re-usable sub-workflows triggered via the `Execute Workflow` node.
- **Idempotency**: Ensure workflow nodes can be re-run safely without creating duplicate records or triggering duplicate actions.
- **Naming Conventions**: Name nodes clearly based on action (e.g., `Fetch User Info (HTTP)` instead of default `HTTP Request`).

---

## 2. Webhooks & API Integration

- **Webhook Triggers**: Secure incoming webhooks using header authentication or HMAC secret verification.
- **Payload Sanitization**: Parse and validate input JSON payloads in Code nodes (JavaScript/Python) before passing to downstream nodes.
- **Rate Limiting & Retries**: Enable `Retry on Fail` with exponential backoff on external HTTP Request nodes.

---

## 3. Credential Management & Security

- Never hardcode API keys, passwords, or OAuth secrets directly inside workflow node configurations.
- Use n8n Credentials store or environment variables (`process.env.MY_SECRET`) for all sensitive tokens.
- Restrict n8n instance access using environment security settings and encrypted credential storage.

---

## 4. Error Handling & Recovery

- Attach an **Error Trigger** node to capture failed executions across any node in the workflow.
- Route error notifications to Slack/Discord/Email with execution ID, node name, and stack trace.
- Implement fallback paths in HTTP nodes (`Continue On Fail: true`) to handle partial API downtime gracefully.
