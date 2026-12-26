"""Quick example demonstrating JARVIS Core (:8844) health, screen state, and batch execution."""

from __future__ import annotations

import json
import httpx

CORE_URL = "http://127.0.0.1:8844"


def main() -> None:
    with httpx.Client(base_url=CORE_URL, timeout=15.0) as client:
        # 1. Check JARVIS Core status & loaded MCP servers
        ping = client.get("/ping").json()
        print("Ping:", json.dumps({
            "ok": ping.get("ok"),
            "capture_backend": ping.get("capture_backend"),
            "tools_count": ping.get("tools_count"),
            "agents": ping.get("agents"),
        }, indent=2))

        # 2. Read semantic ScreenState (UIA / DOM / OCR) without raw screenshots
        screen = client.get("/screen-state?ocr=false").json()
        st = screen.get("screen_state", {})
        print("Active window:", st.get("active_window"), "| App:", st.get("application"))

        # 3. Run safe headless system checks concurrently via 4-lane batch API
        batch = client.post(
            "/tasks/run-batch",
            json={
                "goals": ["check cpu usage", "check battery status"],
                "mode": "auto",
                "background": False,
            },
        ).json()
        print("Batch ok:", batch.get("ok"), "| Results:", len(batch.get("results", [])))


if __name__ == "__main__":
    main()
