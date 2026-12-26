---
name: research-technical-analysis
description: Standards for web research, documentation analysis, codebase search, technical synthesis, and automated markdown report generation.
---

# Technical Research & Analysis Skill

This skill provides methodologies for technical research, source evaluation, codebase inspection, and structured documentation generation.

---

## 1. Multi-Step Research Workflow

```
1. Problem Definition -> 2. Broad Search -> 3. Source Filtering 
  -> 4. Deep Inspection -> 5. Cross-Verification -> 6. Report Synthesis
```

### Search Guidelines
- Formulate specific, domain-targeted queries rather than vague terms.
- Prioritize authoritative primary documentation (official API specs, GitHub repos, technical RFCs).
- Verify information across at least two independent sources before drawing conclusions on technical capabilities or bugs.

---

## 2. Codebase & Local Inspection

- Use ripgrep (`grep_search`) for exact symbol and pattern searches.
- Inspect file structures using `list_dir` before modifying or referencing code paths.
- Always check authoritative original sources rather than inferring function signatures from partial snippets.

---

## 3. Technical Synthesis & Report Generation

### Markdown Report Structure
- Every research synthesis artifact should include:
  - **Executive Summary**: High-level key findings.
  - **Architecture / Flow Diagram**: Visual mermaid diagram or ASCII representation.
  - **Detailed Analysis**: Comparison tables, code snippets, trade-offs.
  - **Actionable Recommendations**: Clear, prioritized next steps.
  - **Source References**: Links to consulted documentation and source code files.
