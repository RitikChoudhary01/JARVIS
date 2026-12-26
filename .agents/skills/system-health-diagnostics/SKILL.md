---
name: system-health-diagnostics
description: Automated system auditing, resource monitoring (CPU/RAM/GPU), latency tracking, log analysis, health check probes, and failure self-healing for Jarvis.
---

# System Health & Diagnostics Skill

This skill defines performance monitoring, automated health probing, resource optimization, and self-healing protocols for the Jarvis ecosystem.

---

## 1. System Health Probes & Metrics

### Key Health Indicators (KHIs)
- **CPU & Memory Usage**: Monitor process RSS memory and CPU spikes via `psutil`. Threshold alert: CPU > 85% for > 30s, RAM > 80%.
- **API Latency**: Track time-to-first-token (TTFT) and total response latency across core LLM and tool calls.
- **Database & Cache Health**: Execute periodic `ping` checks on PostgreSQL/Supabase and Redis connection pools.

---

## 2. Automated Diagnostic Workflows

- **Startup Audit**:
  1. Validate environment variables & secrets presence.
  2. Verify all `.agents/skills/` directory manifests (`SKILL.md`) for YAML frontmatter compliance.
  3. Ping backend health check endpoint (`/health`).
- **Log Aggregation**: Parse error logs for recurring exception patterns (`Traceback`, `ConnectionRefusedError`, `TimeoutError`).

---

## 3. Self-Healing & Failure Recovery

- **Circuit Breaker Pattern**: Temporarily suspend failing external API integrations (e.g. n8n webhook or search API) after 3 consecutive failures, switching to local fallbacks.
- **Process Auto-Restart**: Automatically restart background sub-services (like whisper audio daemon) if heartbeat check fails.
- **Memory Garbage Collection**: Trigger explicit Python `gc.collect()` and clear CUDA cache when idle to maintain a low memory footprint.
