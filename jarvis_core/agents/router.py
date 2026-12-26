"""Provider-Independent Multi-AI Model Router with persistent HTTP/2 pooling & fallback."""

from __future__ import annotations

from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import time
from typing import Any

import httpx

ROOT_ENV = Path(__file__).resolve().parents[2] / ".env"


def load_env_once() -> None:
    if os.environ.get("AZURE_OPENAI_API_KEY") or os.environ.get("OPENAI_API_KEY"):
        return
    if not ROOT_ENV.is_file():
        return
    try:
        for line in ROOT_ENV.read_text(encoding="utf-8").splitlines():
            s = line.strip()
            if not s or s.startswith("#") or "=" not in s:
                continue
            k, v = s.split("=", 1)
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k and k not in os.environ:
                os.environ[k] = v
    except Exception:
        pass


@dataclass
class ModelRoute:
    tier: str  # fast | general | reasoning | vision | coding
    provider: str  # azure | openai | local
    model: str
    url: str
    headers: dict[str, str]
    timeout_s: float = 25.0


class ModelRouter:
    """Routes requests to fast/general/reasoning/vision/local models with fallback & TTFT telemetry."""

    def __init__(self) -> None:
        self._client: httpx.AsyncClient | None = None

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            self._client = httpx.AsyncClient(timeout=45.0, limits=httpx.Limits(max_connections=20, max_keepalive_connections=10))
        return self._client

    async def aclose(self) -> None:
        if self._client and not self._client.is_closed:
            await self._client.aclose()

    def configured_routes(self) -> dict[str, list[ModelRoute]]:
        load_env_once()
        routes: dict[str, list[ModelRoute]] = {"fast": [], "general": [], "reasoning": [], "vision": [], "coding": []}

        azure_ep = (os.environ.get("AZURE_OPENAI_ENDPOINT") or os.environ.get("AZURE_OPENAI_BASE_URL") or "").strip().rstrip("/")
        azure_key = (os.environ.get("AZURE_OPENAI_API_KEY") or "").strip()
        api_ver = (os.environ.get("AZURE_OPENAI_API_VERSION") or "2025-04-01-preview").strip()

        def _azure_route(tier: str, model_name: str, timeout_s: float) -> ModelRoute:
            url = (
                f"{azure_ep}/chat/completions"
                if azure_ep.endswith("/openai/v1")
                else f"{azure_ep}/openai/deployments/{model_name}/chat/completions?api-version={api_ver}"
            )
            return ModelRoute(
                tier=tier,
                provider="azure",
                model=model_name,
                url=url,
                headers={"Content-Type": "application/json", "api-key": azure_key},
                timeout_s=timeout_s,
            )

        if azure_ep and azure_key:
            default_m = (os.environ.get("AZURE_OPENAI_MODEL") or "gpt-4.1-mini").strip()
            fast_m = (os.environ.get("ARIA_MODEL_FAST") or default_m).strip()
            gen_m = (os.environ.get("ARIA_MODEL_GENERAL") or default_m).strip()
            reas_m = (os.environ.get("ARIA_MODEL_REASONING") or gen_m).strip()
            vis_m = (os.environ.get("ARIA_MODEL_VISION") or gen_m).strip()
            routes["fast"].append(_azure_route("fast", fast_m, 15.0))
            routes["general"].append(_azure_route("general", gen_m, 25.0))
            routes["reasoning"].append(_azure_route("reasoning", reas_m, 40.0))
            routes["coding"].append(_azure_route("coding", reas_m, 40.0))
            routes["vision"].append(_azure_route("vision", vis_m, 30.0))

        openai_key = (os.environ.get("OPENAI_API_KEY") or "").strip()
        if openai_key:
            base = (os.environ.get("OPENAI_BASE_URL") or "https://api.openai.com/v1").rstrip("/")
            m = os.environ.get("OPENAI_MODEL", "gpt-4.1-mini").strip()
            hdrs = {"Content-Type": "application/json", "Authorization": f"Bearer {openai_key}"}
            for tier in routes:
                routes[tier].append(ModelRoute(tier=tier, provider="openai", model=m, url=f"{base}/chat/completions", headers=hdrs))

        local_base = (os.environ.get("LOCAL_LLM_BASE_URL") or "").strip().rstrip("/")
        if local_base:
            lm = os.environ.get("LOCAL_LLM_MODEL", "qwen2.5:7b").strip()
            hdrs = {"Content-Type": "application/json"}
            for tier in ("fast", "general", "coding"):
                routes[tier].append(ModelRoute(tier=tier, provider="local", model=lm, url=f"{local_base}/chat/completions", headers=hdrs, timeout_s=20.0))

        return routes

    def select_tier(self, *, task_kind: str = "general", needs_vision: bool = False) -> str:
        if needs_vision:
            return "vision"
        if task_kind in ("fast", "routing", "desktop_step"):
            return "fast"
        if task_kind in ("plan", "reasoning", "verify", "recovery"):
            return "reasoning"
        if task_kind in ("coding", "debug"):
            return "coding"
        return "general"

    async def complete_json(
        self,
        *,
        system: str,
        user: str,
        tier: str = "fast",
        image_b64: str = "",
        temperature: float = 0.1,
        max_tokens: int | None = None,
        vision_detail: str = "auto",
    ) -> dict[str, Any]:
        """Execute JSON completion with automatic route fallback and latency measurement."""
        all_routes = self.configured_routes()
        candidates = list(all_routes.get(tier) or []) + [r for r in all_routes.get("general", []) if r not in (all_routes.get(tier) or [])]
        if not candidates:
            raise RuntimeError("No AI model provider configured in environment.")

        detail = vision_detail if vision_detail in {"low", "high", "auto"} else "auto"
        user_content: Any = (
            [
                {"type": "text", "text": user},
                {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{image_b64}", "detail": detail}},
            ]
            if image_b64
            else user
        )
        token_cap = max_tokens if max_tokens is not None else (520 if tier == "fast" else None)

        client = self._get_client()
        last_err = ""
        for route in candidates:
            t0 = time.perf_counter()
            try:
                body: dict[str, Any] = {
                    "model": route.model,
                    "messages": [
                        {"role": "system", "content": system},
                        {"role": "user", "content": user_content},
                    ],
                    "temperature": temperature,
                    "response_format": {"type": "json_object"},
                }
                if token_cap:
                    body["max_tokens"] = token_cap
                resp = await client.post(
                    route.url,
                    headers=route.headers,
                    timeout=route.timeout_s,
                    json=body,
                )
                if resp.status_code >= 400:
                    last_err = f"{route.provider}/{route.model} HTTP {resp.status_code}: {resp.text[:160]}"
                    continue
                data = resp.json()
                text = data.get("choices", [{}])[0].get("message", {}).get("content", "{}")
                m = re.search(r"\{[\s\S]*\}", text)
                parsed = json.loads(m.group(0) if m else text)
                if isinstance(parsed, dict):
                    parsed["_meta"] = {
                        "provider": route.provider,
                        "model": route.model,
                        "tier": route.tier,
                        "latency_ms": round((time.perf_counter() - t0) * 1000.0, 2),
                    }
                return parsed
            except Exception as exc:
                last_err = f"{route.provider}/{route.model}: {exc}"
                continue
        raise RuntimeError(f"All model routes failed: {last_err}")


model_router = ModelRouter()
