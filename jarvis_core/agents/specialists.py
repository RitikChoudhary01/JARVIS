"""Dynamic Specialized Multi-Agent System & Coordinator.

Only activates agents required by the task:
  Planner, Research, Browser, Computer, Coding, Document, Verification, Recovery.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import json
from pathlib import Path
from typing import Any, Awaitable, Callable
import uuid

from jarvis_core.control.scheduler import cancellation_registry, emergency_stop_manager
from jarvis_core.tools.registry import tool_registry

from .learning import auto_improver
from .memory import persistent_memory
from .orchestrator import run_skydive_task, try_deterministic_fast_path
from .router import model_router


@dataclass
class AgentProfile:
    name: str
    role: str
    capabilities: list[str]
    deterministic: bool = False


AGENT_REGISTRY: dict[str, AgentProfile] = {
    "planner": AgentProfile("planner", "Task decomposition, dependencies, risk analysis", ["plan", "decompose"]),
    "research": AgentProfile("research", "Live web search, URL extraction, feature comparisons", ["web_search", "fetch_url"]),
    "browser": AgentProfile("browser", "Main Chrome DOM interaction & tab workflows", ["browser_navigate", "browser_click", "browser_type"]),
    "computer": AgentProfile("computer", "Native Windows UIA & Win32 desktop control", ["launch_application", "uia_click", "type_text"]),
    "coding": AgentProfile("coding", "Repository inspection, code editing, tests", ["list_files", "read_file", "write_file", "run_command"]),
    "document": AgentProfile("document", "Professional reports, markdown docs, file organization", ["write_file", "create_folder", "move_path"]),
    "verification": AgentProfile("verification", "Independent verification of files, tests, and state", ["read_file", "observe_screen"], deterministic=True),
    "recovery": AgentProfile("recovery", "Failure diagnosis and alternative strategy replanning", ["discover", "replan"]),
}


class PlannerAgent:
    async def plan(self, objective: str) -> dict[str, Any]:
        if try_deterministic_fast_path(objective):
            return {
                "subtasks": [{"id": "s1", "agent": "computer", "goal": objective, "parallel_group": 1}],
                "fast_path": True,
            }

        tools_brief = [t["name"] for t in tool_registry.list_all(available_only=True)[:48]]
        lessons = auto_improver.recall_lessons(objective, limit=4)
        system = (
            "You are JARVIS Planner Agent. Decompose the objective into minimal, concrete subtasks.\n"
            "Available specialist agents:\n"
            "- research: web search + fetching URLs + comparing technologies (preferred for online research)\n"
            "- browser: interactive Chrome/YouTube tasks (keep all steps inside Chrome as ONE subtask so state stays continuous)\n"
            "- computer: interactive native Windows app & laptop hardware control tasks (volume, brightness, settings, Notepad, Calculator—keep as ONE subtask)\n"
            "- coding: inspecting/writing code and running commands\n"
            "- document: writing formatted reports/documents using gathered context and saving to Documents or workspace\n"
            "IMPORTANT: Never split a single app workflow (like 'open Notepad, write X, and save it') into separate subtasks—keep it as ONE 'computer' or 'browser' subtask.\n"
            "Preserve full intent: when the user leaves something open-ended (e.g. 'play any song for me'), pick a real well-known song name (like 'Kesariya') or instruct the browser agent to click an actual music video—never literally search 'any song'.\n"
            "Assign parallel_group integers (same number = run concurrently; dependent steps like document after research get higher parallel_group).\n"
            'Return STRICT JSON: {"subtasks":[{"id":"s1","agent":"research|browser|computer|coding|document","goal":"...","parallel_group":1,"risk":"low|high"}]}'
        )
        res = await model_router.complete_json(
            system=system,
            user=json.dumps({"objective": objective, "available_tools": tools_brief, "learned_rules": [l["better_rule"] for l in lessons]}),
            tier="reasoning",
        )
        subtasks = res.get("subtasks") or [{"id": "s1", "agent": "computer", "goal": objective, "parallel_group": 1}]
        return {"subtasks": subtasks, "meta": res.get("_meta")}


class ResearchAgent:
    async def run(self, goal: str, urls: list[str] | None = None) -> dict[str, Any]:
        clean_goal = goal.strip()[:160]
        # Parallel multi-angle query expansion (<1ms overhead) so technical/market topics gather diverse evidence fast
        queries = [
            clean_goal,
            f"{clean_goal} benchmarks comparison pros cons",
            f"{clean_goal} open source github architecture 2025 2026",
        ]
        search_runs = await asyncio.gather(
            *[tool_registry.invoke("web_search", {"query": q, "max_results": 5}) for q in queries],
            return_exceptions=True,
        )

        found_urls = list(urls or [])
        seen_urls = set(found_urls)
        domain_counts: dict[str, int] = {}
        search_snippets: list[dict[str, Any]] = []
        from urllib.parse import urlparse

        for run_res in search_runs:
            if not isinstance(run_res, dict):
                continue
            for item in run_res.get("results") or []:
                u = str(item.get("url") or "").strip()
                if not u:
                    continue
                dom = urlparse(u).netloc.lower()
                if dom and domain_counts.get(dom, 0) >= 2:
                    continue
                search_snippets.append(item)
                if u not in seen_urls:
                    seen_urls.add(u)
                    found_urls.append(u)
                    if dom:
                        domain_counts[dom] = domain_counts.get(dom, 0) + 1

        # Fetch top 6 authoritative diverse URLs concurrently
        target_urls = found_urls[:6]
        fetch_tasks = [tool_registry.invoke("fetch_url", {"url": u}) for u in target_urls]
        fetched = await asyncio.gather(*fetch_tasks, return_exceptions=True) if fetch_tasks else []

        evidence: list[dict[str, Any]] = []
        for idx, res in enumerate(fetched):
            if isinstance(res, dict) and res.get("ok") and str(res.get("text") or "").strip():
                evidence.append({"url": res.get("url") or target_urls[idx], "excerpt": str(res.get("text") or "")[:3600]})

        system = (
            "You are JARVIS Principal Research Analyst. Synthesize accurate, evidence-backed analysis, "
            "structured comparisons, metrics, strengths, trade-offs, and practical recommendations strictly from the gathered search results and page excerpts.\n"
            "Never fabricate URLs, benchmarks, or citations."
        )
        res = await model_router.complete_json(
            system=system,
            user=json.dumps({"goal": goal, "search_results": search_snippets[:12], "page_excerpts": evidence}, ensure_ascii=False)
            + '\nReturn STRICT JSON: {"summary":"...","recommendation":"...","items":[{"name":"...","features":["..."],"pros":["..."],"cons":["..."],"metrics":"..."}],"sources":["https://..."]}',
            tier="general",
        )
        return {"ok": True, "agent": "research", "evidence_count": len(evidence), "sources_searched": len(search_snippets), **res}


class DocumentAgent:
    async def run(self, goal: str, *, context: list[dict[str, Any]]) -> dict[str, Any]:
        docs_dir = Path.home() / "Documents"
        default_dir = docs_dir if docs_dir.is_dir() else Path("storage/workspace/documents")
        system = (
            "You are JARVIS Document Agent. Produce a clean, well-structured Markdown report from the shared research context "
            "and choose a clear filename.\n"
            f"Default directory when user says 'Documents': {default_dir}\n"
            'Return STRICT JSON: {"filename":"report.md","directory":"...","markdown":"# Title\\n..."}'
        )
        res = await model_router.complete_json(
            system=system,
            user=json.dumps({"goal": goal, "shared_context": context})[:14000],
            tier="general",
        )
        fname = str(res.get("filename") or "jarvis_report.md").strip()
        if not fname.endswith((".md", ".txt")):
            fname += ".md"
        target_dir = Path(str(res.get("directory") or default_dir)).expanduser()
        target_path = target_dir / Path(fname).name
        md = str(res.get("markdown") or res.get("summary") or "Empty report").strip()

        w_res = await tool_registry.invoke("write_file", {"path": str(target_path), "content": md})
        return {
            "ok": bool(w_res.get("ok")),
            "agent": "document",
            "path": str(target_path),
            "created_files": [str(target_path)] if w_res.get("ok") else [],
            "summary": f"Saved report to {target_path}" if w_res.get("ok") else str(w_res.get("error")),
        }


class CodingAgent:
    async def run(self, goal: str, *, context: list[dict[str, Any]]) -> dict[str, Any]:
        files = await tool_registry.invoke("list_files", {"path": "."})
        system = (
            "You are JARVIS Coding Agent. Plan minimal file edits or read/write actions to accomplish the coding goal.\n"
            'Return STRICT JSON: {"action":"read|write|report","path":"...","content":"...","summary":"..."}'
        )
        res = await model_router.complete_json(
            system=system,
            user=json.dumps({"goal": goal, "workspace_files": (files.get("items") or [])[:40], "context": context}),
            tier="coding",
        )
        act = str(res.get("action") or "report")
        created: list[str] = []
        if act == "write" and res.get("path"):
            w = await tool_registry.invoke("write_file", {"path": str(res["path"]), "content": str(res.get("content") or "")})
            if w.get("ok"):
                created.append(str(res["path"]))
            return {"ok": bool(w.get("ok")), "agent": "coding", "created_files": created, **w}
        if act == "read" and res.get("path"):
            r = await tool_registry.invoke("read_file", {"path": str(res["path"])})
            return {"ok": bool(r.get("ok")), "agent": "coding", **r}
        return {"ok": True, "agent": "coding", "summary": str(res.get("summary") or "Completed coding analysis")}


class VerificationAgent:
    async def verify(
        self,
        *,
        objective: str,
        results: list[dict[str, Any]],
        expected_files: list[str] | None = None,
    ) -> dict[str, Any]:
        checks: list[dict[str, Any]] = []
        all_ok = True
        all_files = list(expected_files or [])
        for r in results:
            for f in r.get("created_files") or []:
                if f not in all_files:
                    all_files.append(f)

        for path in all_files:
            r = await tool_registry.invoke("read_file", {"path": path, "max_chars": 400})
            exists = bool(r.get("ok")) and bool(str(r.get("content") or "").strip())
            checks.append({"check": "file_exists_nonempty", "path": path, "passed": exists})
            if not exists:
                all_ok = False
        for item in results:
            ok = bool(item.get("ok") or item.get("status") == "completed")
            checks.append({"check": f"subtask:{item.get('agent', 'step')}", "passed": ok})
            if not ok:
                all_ok = False
        return {"ok": all_ok, "verified": all_ok, "checks": checks, "verified_files": all_files}


class RecoveryAgent:
    async def diagnose_and_replan(self, *, goal: str, error: str) -> dict[str, Any]:
        # Strictly exclude confirm-permission tools (run_command, delete_path) so recovery never bypasses safety gates
        safe_tools = [t["name"] for t in tool_registry.discover(goal, limit=12) if t.get("permission") != "confirm"]
        system = (
            "You are JARVIS Recovery Agent. Diagnose why the previous step failed and suggest 1 safe alternative goal/strategy.\n"
            "STRICT SAFETY RULE: NEVER suggest shell commands, `run_command`, `delete_path`, or bypassing approval/confirmation steps.\n"
            'Return STRICT JSON: {"diagnosis":"...","alternative_agent":"research|browser|computer|document","alternative_goal":"...","suggested_tools":["..."]}'
        )
        return await model_router.complete_json(
            system=system,
            user=json.dumps({"goal": goal, "error": error, "safe_tools": safe_tools}),
            tier="reasoning",
        )


class MultiAgentCoordinator:
    """Dynamically activates specialists, shares context, recovers from failures, and verifies outcomes."""

    def __init__(self) -> None:
        self.planner = PlannerAgent()
        self.researcher = ResearchAgent()
        self.documenter = DocumentAgent()
        self.coder = CodingAgent()
        self.verifier = VerificationAgent()
        self.recovery = RecoveryAgent()

    async def execute_objective(
        self,
        *,
        objective: str,
        task_id: str | None = None,
        emit: Callable[[str, dict[str, Any]], Awaitable[None]] | None = None,
    ) -> dict[str, Any]:
        tid = task_id or f"task-{uuid.uuid4().hex[:8]}"
        token = cancellation_registry.create(tid)
        try:
            plan_res = await self.planner.plan(objective)
            subtasks = plan_res.get("subtasks") or []
            persistent_memory.save_task(task_id=tid, objective=objective, status="running", plan=subtasks)

            if emit:
                await emit(
                    "coordinator.plan",
                    {"task_id": tid, "taskId": tid, "subtasks": subtasks, "data": {"task_id": tid, "taskId": tid, "node": "coordinator.plan", "subtasks": subtasks}},
                )

            groups: dict[int, list[dict[str, Any]]] = {}
            for st in subtasks:
                grp = int(st.get("parallel_group") or 1)
                groups.setdefault(grp, []).append(st)

            results: list[dict[str, Any]] = []
            shared_context: list[dict[str, Any]] = []

            for grp in sorted(groups.keys()):
                while token.is_paused and not token.is_cancelled and not emergency_stop_manager.is_latched():
                    await asyncio.sleep(0.05)
                if token.is_cancelled or emergency_stop_manager.is_latched():
                    return {
                        "task_id": tid,
                        "objective": objective,
                        "status": "cancelled",
                        "plan": subtasks,
                        "results": results,
                        "verification": {"ok": False, "verified": False, "checks": []},
                    }

                steer_override = token.pop_steer()
                if steer_override:
                    out = await run_skydive_task(goal=steer_override, task_id=f"{tid}-steer", emit=emit)
                    results.append({"agent": "computer", "ok": out.get("status") == "completed", "steered": True, **out})
                    break

                batch = groups[grp]

                async def _dispatch_sub(agent_name: str, sub_goal: str, sub_id: str) -> dict[str, Any]:
                    if agent_name == "research":
                        return await self.researcher.run(sub_goal)
                    if agent_name == "document":
                        return await self.documenter.run(sub_goal, context=shared_context)
                    if agent_name == "coding":
                        return await self.coder.run(sub_goal, context=shared_context)
                    out = await run_skydive_task(goal=sub_goal, task_id=f"{tid}-{sub_id}", emit=emit)
                    return {"agent": agent_name, "ok": out.get("status") == "completed", **out}

                async def _run_with_recovery(sub: dict[str, Any]) -> dict[str, Any]:
                    agent = str(sub.get("agent") or "computer").lower()
                    sub_goal = str(sub.get("goal") or objective)
                    sub_id = str(sub.get("id") or "s")
                    try:
                        r = await _dispatch_sub(agent, sub_goal, sub_id)
                    except Exception as exc:
                        r = {"agent": agent, "ok": False, "error": str(exc)}

                    if not r.get("ok") and not token.is_cancelled and not emergency_stop_manager.is_latched():
                        try:
                            rec = await self.recovery.diagnose_and_replan(goal=sub_goal, error=str(r.get("error") or r.get("final_summary") or "failed"))
                            alt_agent = str(rec.get("alternative_agent") or agent)
                            alt_goal = str(rec.get("alternative_goal") or sub_goal)
                            r_retry = await _dispatch_sub(alt_agent, alt_goal, f"{sub_id}-rec")
                            r_retry["recovered_from"] = r.get("error") or "initial_failure"
                            r_retry["diagnosis"] = rec.get("diagnosis", "")
                            return r_retry
                        except Exception:
                            pass
                    return r

                grp_results = await asyncio.gather(*[_run_with_recovery(s) for s in batch])
                for gr in grp_results:
                    results.append(gr)
                    shared_context.append({k: v for k, v in gr.items() if k in {"agent", "ok", "summary", "items", "sources", "path", "final_summary"}})

            ver = await self.verifier.verify(objective=objective, results=results)
            status = "completed" if ver["verified"] else "failed"
            persistent_memory.save_task(
                task_id=tid,
                objective=objective,
                status=status,
                plan=subtasks,
                results=results,
                verified=ver["verified"],
            )
            flat_actions = [a for r in results for a in (r.get("completed_actions") or [])]
            flat_errs = [str(r.get("recovered_from") or r.get("error") or "") for r in results if r.get("recovered_from") or r.get("error")]
            auto_improver.record_task_outcome(
                objective=objective,
                status=status,
                completed_actions=flat_actions,
                errors=flat_errs,
            )
            if emit:
                try:
                    await emit(
                        "task.completed" if status == "completed" else "task.failed",
                        {"task_id": tid, "taskId": tid, "status": status, "summary": str(ver.get("summary") or "")[:400], "completed_actions": flat_actions},
                    )
                except Exception:
                    pass
            return {
                "task_id": tid,
                "taskId": tid,
                "objective": objective,
                "status": status,
                "plan": subtasks,
                "results": results,
                "verification": ver,
            }
        finally:
            cancellation_registry.release(tid)


coordinator = MultiAgentCoordinator()
