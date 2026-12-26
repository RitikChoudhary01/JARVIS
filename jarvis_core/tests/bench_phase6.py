"""Live Windows & ModelRouter Latency Benchmark for JARVIS Core."""

from __future__ import annotations

import asyncio
from pathlib import Path
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from jarvis_core.agents.router import model_router
from jarvis_core.control.win32_input import launch_application, set_window_state
from jarvis_core.perception.capture import capture_manager
from jarvis_core.perception.screen_state import build_screen_state


async def main() -> None:
    capture_manager.start(1, prefer_wgc=True)
    await asyncio.sleep(0.25)
    snap = capture_manager.snapshot_metadata(False)

    t0 = time.perf_counter()
    llm_res = await model_router.complete_json(
        system="Return strict JSON: {\"ok\": true}",
        user="ping",
        tier="fast",
    )
    llm_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    la = launch_application("notepad")
    await asyncio.sleep(0.45)
    st = await build_screen_state(allow_ocr_fallback=False, refresh_capture=False)
    cl = set_window_state("notepad", state="close")

    capture_manager.stop()
    await model_router.aclose()

    print({
        "wgc_capture_ms": snap["capture_latency_ms"],
        "dpi_scale": snap["dpi_scale"],
        "llm_meta": llm_res.get("_meta"),
        "llm_roundtrip_ms": llm_ms,
        "notepad_launch": la.get("ok"),
        "notepad_app": st.application,
        "notepad_uia_source": st.perception_source,
        "notepad_uia_elements": len(st.visible_elements),
        "notepad_perception_ms": st.perception_ms,
        "notepad_closed": cl.get("ok"),
    })


if __name__ == "__main__":
    asyncio.run(main())
