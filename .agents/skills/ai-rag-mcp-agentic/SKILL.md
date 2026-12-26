---
name: ai-rag-mcp-agentic
description: Architectural patterns for multi-agent systems, Model Context Protocol (MCP) integrations, structured function calling, RAG vector pipelines, and prompt engineering.
---

# AI, Multi-Agent & RAG Architecture Skill

This skill defines standards for multi-agent handoffs, Model Context Protocol (MCP) tool integration, retrieval-augmented generation (RAG), and prompt engineering.

---

## 1. Multi-Agent System Architecture

### Agent Roles & Hand-offs
- **Orchestrator Agent**: Primary entry point. Responsible for routing tasks, managing shared state, and deciding hand-offs.
- **Specialized Subagents**: Single-domain agents (e.g., Code Execution Agent, Web Search Agent, Infrastructure Agent).
- **Hand-off Contract**: When delegating work to a subagent, provide:
  1. Clear goal description & input context.
  2. Available tools & permission scope.
  3. Explicit exit condition & expected artifact format.

---

## 2. Model Context Protocol (MCP) Integration

- **Protocol Standard**: Use standard MCP servers (stdio or SSE transport) for exposing system capabilities, external database connectors, and third-party APIs.
- **Tool Discovery**: Dynamically inspect tool schemas exposed by MCP servers and map them into the LLM function calling schema.
- **Error Recovery**: Handle MCP connection drops gracefully by attempting auto-reconnect or falling back to local tools.

---

## 3. Retrieval-Augmented Generation (RAG) & Vector Pipeline

```
Document Ingestion -> Text Chunking (RecursiveCharacterTextSplitter) 
  -> Embedding Generation (OpenAI / Cohere / HuggingFace) 
  -> Vector DB Storage (pgvector / Qdrant / Chroma)
  -> Hybrid Search (Vector + Full-Text BM25) -> Reranking (Cohere Rerank)
  -> LLM Context Window
```

### RAG Best Practices
- **Chunking**: Use semantic or recursive chunking (500–1000 tokens with 10–20% overlap).
- **Hybrid Retrieval**: Combine dense vector similarity search with sparse keyword search (BM25) for high precision.
- **Reranking**: Apply cross-encoder reranking on top retrieve candidates before context window injection to reduce hallucinations.

---

## 4. Function Calling & Prompt Engineering

- **Structured Output**: Enforce JSON schema responses using Pydantic or native instructor/function calling APIs.
- **System Prompting**:
  - Assign clear role identity and explicit negative constraints ("Do NOT execute commands without verification").
  - Provide Few-Shot examples for complex edge cases.
  - Structure prompts using Markdown headers (`# Identity`, `# Context`, `# Guidelines`, `# Constraints`).
