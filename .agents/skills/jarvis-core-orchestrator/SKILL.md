---
name: jarvis-core-orchestrator
description: Central control architecture for the Jarvis AI assistant, handling task planning, tool orchestration, long-term memory, voice pipeline, vision context, and multi-agent coordination.
---

# Jarvis Core Orchestrator Skill

This skill defines the primary execution loop, task decomposition framework, memory retention strategy, and multi-modal handling for the Jarvis AI Assistant system.

---

## 1. Core Architecture & Execution Loop

### Request Lifecycle
1. **Input Ingestion**: Parse incoming modalities (text chat, voice audio transcribed via Whisper, image/screenshot inputs).
2. **Intent Classification & Routing**:
   - Determine target execution mode: Direct Answer, Tool Call, Delegated Subagent Task, or Multi-Step Plan.
3. **Context Assembly**:
   - Inject System Persona & Constraints.
   - Fetch relevant context from **Short-Term Context Window** and **Long-Term Memory (RAG)**.
4. **Execution & Tool Dispatch**:
   - Execute single/multi-tool steps using strict json schema matching.
   - For complex tasks, instantiate subagent tasks with explicit exit criteria.
5. **Response Synthesis & Output Routing**:
   - Synthesize response into text chat, trigger TTS (Text-to-Speech) audio response, or update UI state.

---

## 2. Planning & Task Decomposition

### Task State Machine
- `PENDING`: Task initialized and added to queue.
- `IN_PROGRESS`: Currently being executed by primary orchestrator or subagent.
- `WAITING_USER_INPUT`: Blocked on human confirmation or decision.
- `COMPLETED`: Successfully executed with verified artifacts/logs.
- `FAILED`: Execution error encountered; fallback or retry active.

### Planning Guidelines
- Break down high-level requests into atomic sub-tasks with clear input/output contracts.
- Maintain a dynamic task graph with dependency tracking.
- Re-evaluate plans when execution feedback or tool outputs deviate from expectations.

---

## 3. Memory & State Management

### Memory Architecture
1. **Working Memory (Episodic)**:
   - Maintains current conversation history, active variables, and dynamic scratchpad.
2. **Long-Term Memory (Semantic / Vector)**:
   - Stores user preferences, recurring user facts, past code decisions, and session notes in PostgreSQL / Supabase Vector (pgvector).
3. **Structured Entity Memory**:
   - JSON key-value store for user metadata, system configs, device states, and service tokens.

### Memory Retrieval Protocol
- Query vector store before responding to queries involving past preferences, historical actions, or project context.
- Summarize long context windows when approaching token thresholds using sliding window compression.

---

## 4. Multi-Modal Pipeline (Voice & Vision)

### Voice Pipeline Integration
- **Speech-to-Text (STT)**: Integration with Faster-Whisper / OpenAI Whisper API for low-latency streaming transcription.
- **Text-to-Speech (TTS)**: Integration with ElevenLabs / Piper TTS for expressive, natural voice output.
- **Wake Word Detection**: OpenWakeWord / Porcupine trigger detection for hands-free activation.

### Vision & Screenshot Understanding
- Capture current desktop / active window screenshots on demand.
- Pass screenshot images to vision-capable models (Gemini / Claude Vision / GPT-4o) with target coordinate grids for UI element identification.
- Support OCR (Tesseract / EasyOCR) for fallback text extraction from screen regions.

---

## 5. Tool & Agent Governance

- Every tool call must specify target parameters explicitly.
- Confirm destructive actions (file deletion, system shutdown, sending external emails) with human approval.
- Maintain structured log traces for every agent decision step.
