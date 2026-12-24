#!/usr/bin/env python3
"""Build the standalone animated drive page (harness/drive-animated.html).

Slices plugin.js the same way build-harness.py does (consts block + body up
to ParkingPane) and appends a deterministic 24 fps frame renderer:
window.__drawFrame(i) paints frame i at exactly i * (1000/24) ms, so a
capture loop can seek any frame. drawDrive is a pure function of tNow;
scenes auto-cycle (16 s each) and the car variant cycles (20 s).
Output: harness/drive-animated.html (gitignored, like the other harnesses).
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
PLUGIN = ROOT / "plugin.js"
OUT = ROOT / "harness" / "drive-animated.html"

# DARK theme, identical to the dark parking harness.
TAIL = """
const theme = { accent:'#58c7e8', sec:'#cfd6e4', quat:'#7c8698', stroke:'#46536b', mono:'ui-monospace, monospace', asphalt:'#22252b', mark:'rgba(232,238,244,0.88)', wet:true }
const hits = { cols:new Map(), buttons:[], cars:new Map(), popup:null }
const ctx = document.getElementById('dv').getContext('2d')
// Deterministic frame renderer: drawDrive is a pure function of tNow, so a
// video capture loop can ask for any frame i at exactly i * (1000/24) ms.
// No sceneIndex: scenes auto-cycle (16 s each), car variant cycles (20 s).
const FRAME_MS = 1000 / 24
window.__drawFrame = (i) => {
  drawDrive(ctx, 1280, 720, theme, Math.round(i * FRAME_MS), { palette:'gold', profileId:'engine-workspace', enteredAt: 0 }, hits)
  return 'ok'
}
window.__drawFrame(0)
"""


def main() -> int:
    src = PLUGIN.read_text(encoding="utf-8")
    # Same slice as build-harness.py: driveKeys steering state, then the
    # consts block — but NOT the ESM imports in between (classic <script>).
    drive_keys = src[src.index("// --- Drive-mode steering input"): src.index("import { useEffect")]
    consts = drive_keys + src[src.index("const IDLE_PARK_SEC"): src.index("// Car paint =")]
    body = src[src.index("const PAINTS"): src.index("function ParkingPane()")]
    OUT.parent.mkdir(exist_ok=True)
    page = (
        "<!DOCTYPE html><html><head><meta charset=utf-8><style>"
        "body{margin:0;background:#0d1117}canvas{display:block}</style></head><body>\n"
        '<canvas id="dv" width=1280 height=720 style="display:block"></canvas>\n'
        "<script>\n"
        + consts
        + body
        + "\n"
        + TAIL
        + "</script></body></html>"
    )
    OUT.write_text(page, encoding="utf-8")
    print(f"drive-animated.html written: {OUT.stat().st_size}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
