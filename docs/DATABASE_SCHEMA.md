# DATABASE SCHEMA — JARVIS (Rebuilt on ARIA)
**Document Status:** Draft v1.0  
**Engine:** SQLite (`db/custom.db`, WAL journal mode, `foreign_keys = ON`)  
**ORM & Migrations:** Prisma `6.11.1` (`prisma/schema.prisma`, `prisma/migrations/`)

---

## 1. Schema Evolution Strategy

The existing ARIA SQLite database (`db/custom.db`, ~6.6 MB) already contains 26 Prisma models covering conversations, encrypted memories, tasks/steps, CRM leads, outreach drafts, projects, todos, learning, evidence/run receipts, research jobs/sources/findings, skills, RAG chunks, and MCP servers.

**Core rule:** Preserve existing user data (`Conversation`, `Message`, `Memory`, `Project`, `Lead`, `ResearchJob`, etc.) using additive, non-destructive Prisma migrations.

---

## 2. Existing Models Retained (With Targeted Refinements)

- **Conversation & Messaging:** `Conversation`, `Message`
- **Sealed Memory Vault:** `Memory`, `MemoryAudit`
  - *Refinement:* Enforce the 4 canonical JARVIS memory categories (`preference`, `project`, `task_history`, `knowledge`), add optional `projectId` (for strict project-level isolation) and `dedupeHash` (duplicate prevention).
- **Tasks & Verification:** `Task`, `TaskStep`, `Evidence`, `RunReceipt`
  - *Refinement:* Align `Task.status` explicitly with the 9-state lifecycle: `pending | planning | awaiting_approval | running | verifying | recovering | completed | failed | cancelled`. Add `currentAction`, `timeoutMs`, `maxRetries`, `verificationSummary`.
- **Work & Startup Ops:** `Project`, `Todo`, `Lead`, `OutreachDraft`, `FinanceEntry`, `Report`, `Automation`, `JobRun`, `Nudge`, `LearningTopic`, `LearningLesson`
- **Research Engine:** `ResearchJob`, `ResearchSource`, `ResearchFinding`, `ResearchEvent`, `ResearchNote`
  - *Refinement:* Add `epistemicClass` (`verified_fact | estimate | assumption`) on `ResearchFinding` so research outputs distinguish verified facts from estimates/assumptions at the schema level.
- **Extensibility & Knowledge:** `Skill`, `RagChunk`, `McpServer`, `Permission`, `Activity`, `Setting`, `Integration`

---

## 3. New Models Required for JARVIS & Builder Mode

### 3.1 `ProviderConfig` (Multi-Provider AI Credentials & Routing)
Replaces env-only Azure hardcoding so Model Studio in Builder Mode can configure providers safely.
```prisma
model ProviderConfig {
  id          String   @id @default(cuid())
  slug        String   @unique // e.g. "azure-foundry", "openai", "anthropic", "gemini", "ollama"
  name        String
  kind        String   // azure_foundry | openai | anthropic | gemini | openai_compatible
  baseUrl     String?
  apiVersion  String?
  apiKeyEnc   String?  // AES-256-GCM sealed
  iv          String?
  tag         String?
  enabled     Boolean  @default(true)
  modelsJson  String?  // JSON list of discovered/configured model IDs
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
}

model ModelRoute {
  role        String   @id // fast | reasoning | vision | extract | voice
  providerId  String
  modelId     String
  fallbackProviderId String?
  fallbackModelId    String?
  temperature Float    @default(0.3)
  maxTokens   Int?
  updatedAt   DateTime @updatedAt
}
```

### 3.2 `Capability` & `CapabilityTestRun` (Modular Capability Registry)
```prisma
model Capability {
  id            String   @id // e.g. "browser.navigate", "uia.click", "fs.read"
  name          String
  description   String
  version       String   @default("1.0.0")
  category      String   // os | browser | perception | research | memory | files | dev | mcp
  permissionKey String   // maps to Permission.action
  enabled       Boolean  @default(true)
  health        String   @default("unknown") // healthy | degraded | unhealthy | unknown
  lastCheckedAt DateTime?
  lastError     String?
  schemaJson    String   // JSON Schema for input & output contracts
  source        String   @default("builtin") // builtin | plugin | mcp
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt
  testRuns      CapabilityTestRun[]
}

model CapabilityTestRun {
  id           String     @id @default(cuid())
  capabilityId String
  capability   Capability @relation(fields: [capabilityId], references: [id], onDelete: Cascade)
  passed       Boolean
  durationMs   Int
  inputJson    String?
  outputJson   String?
  error        String?
  createdAt    DateTime   @default(now())

  @@index([capabilityId, createdAt])
}
```

### 3.3 `ExecutionTrace` & `ModelCallMetric` (Persisted Observability)
Replaces volatile in-memory ring buffers (`traces.ts`, `router.ts`) with queryable SQLite telemetry for Builder Mode's Execution Inspector & System Monitor.
```prisma
model ExecutionTrace {
  id                String   @id @default(cuid())
  taskId            String?
  goal              String
  status            String   // completed | failed | needs_user | cancelled
  durationMs        Int
  ttfaMs            Int?
  modelCalls        Int      @default(0)
  actionsUsed       Int      @default(0)
  screenshotsSent   Int      @default(0)
  recoveredErrors   Int      @default(0)
  blockedInjections Int      @default(0)
  spansJson         String   // JSON array of TraceSpan
  createdAt         DateTime @default(now())

  @@index([createdAt])
  @@index([taskId])
}

model ModelCallMetric {
  id            String   @id @default(cuid())
  role          String   // fast | reasoning | vision | extract
  taskKind      String
  provider      String
  model         String
  fallbackUsed  Boolean  @default(false)
  ok            Boolean
  durationMs    Int
  inputTokens   Int      @default(0)
  outputTokens  Int      @default(0)
  errorCode     String?
  createdAt     DateTime @default(now())

  @@index([createdAt])
  @@index([role, ok])
}
```

---

## 4. SQLite Operational Policies

- **WAL Mode + Busy Timeout:** Enable `PRAGMA journal_mode = WAL;` and `PRAGMA busy_timeout = 5000;` at Prisma client startup so concurrent API requests and background tasks never collide with `SQLITE_BUSY`.
- **Retention:** Prune `ExecutionTrace` and `ModelCallMetric` beyond 30 days (configurable) to keep `db/custom.db` compact on the 512 GB SSD.
- **No Unindexed Vector Store Yet:** Keep `RagChunk` in SQLite with in-memory cosine cache; evaluate `sqlite-vec` only if chunk count exceeds ~50,000 rows.
