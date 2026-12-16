#!/usr/bin/env python3
"""Build standalone screenshot harnesses from the real plugin draw code.

Slices plugin.js (consts block + everything from PAINTS up to
ParkingPane) into self-contained pages with stub themes, seed slots,
sample critters, a demo popup, sample health flags (warn/down) and a
demo falling memory plate. Output: harness/parking-harness.html
(dark) and harness/parking-harness-light.html next to this script's
parent dir (gitignored). Screenshot at 1280x215 @2x to verify.
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
PLUGIN = ROOT / "plugin.js"
OUT = ROOT / "harness"

DARK = """{ accent:'#58c7e8', sec:'#cfd6e4', quat:'#7c8698', stroke:'#46536b', mono:'ui-monospace, monospace', asphalt:'#22252b', mark:'rgba(232,238,244,0.88)', wet:true }"""
LIGHT = """{ accent:'#0b7ea4', sec:'#232830', quat:'#5d6672', stroke:'#9aa3ae', mono:'ui-monospace, monospace', asphalt:'#b7bac0', mark:'rgba(38,43,51,0.85)', wet:false }"""

BODY_TAIL = """
const ctx = document.getElementById('c').getContext('2d')
const anims = new Map([
  ['engine-workspace', { phase:'leaving', t0:400, dur:1700, delay:0 }],
  ['nmark', { phase:'arriving', t0:825, dur:1250, delay:0 }],
])
const critters = [
  { kind:'cat', x:150, y:39, dir:1, speed:13, seed:1.7, tx:420, state:'walk', stateT:0 },
  { kind:'dog', x:760, y:169, dir:-1, speed:10, seed:4.2, tx:260, state:'scratch', stateT:2 },
  { kind:'bird', x:520, y:104, dir:1, speed:21, seed:2.9, tx:760, state:'walk', stateT:0 },
  { kind:'cat', x:980, y:169, dir:-1, speed:11, seed:6.1, tx:480, state:'sit', stateT:2, fur:'#8b93a0' },
  { kind:'bird', x:240, y:104, dir:1, speed:17, seed:8.4, tx:560, state:'peck', stateT:2 },
]
const slots = seedSlots()
if (slots.length % 2 === 1) slots.push({ id:'__p__', placeholder:true, state:'parked', autoStart:false, memMB:0, lastActive:0 })
slots[4].health = 'warn'
slots[7].health = 'down'
const popup = POPUP_JS
const falls = new Map([['nmark', { t0: 900, x: 686, y: 121, rot: -0.06, dir: 1, txt: '512M' }]])
const render = () => drawParking(ctx, 1280, 188, slots, 0, theme, 1200, anims, null, critters, new Map(), popup, null, false, falls)
render()
setTimeout(render, 1800)
"""


def make(consts: str, body: str, theme_js: str, popup_js: str, bg: str) -> str:
    tail = BODY_TAIL.replace("POPUP_JS", popup_js)
    return (
        "<!DOCTYPE html><html><head><meta charset=utf-8><style>"
        f"body{{margin:0;background:{bg}}}canvas{{display:block}}</style></head><body>\n"
        '<canvas id=c width=1280 height=188></canvas>\n<script>\n'
        + consts
        + body
        + "\nconst theme = "
        + theme_js
        + "\n"
        + tail
        + "\n</script></body></html>"
    )


def main() -> int:
    src = PLUGIN.read_text(encoding="utf-8")
    consts = src[src.index("const IDLE_PARK_SEC") : src.index("// Car paint =")]
    body = src[src.index("const PAINTS") : src.index("function ParkingPane()")]
    OUT.mkdir(exist_ok=True)
    (OUT / "parking-harness.html").write_text(
        make(consts, body, DARK, "{ id:'ironmate', x:880, y:36 }", "#0d1117"), encoding="utf-8"
    )
    (OUT / "parking-harness-light.html").write_text(
        make(consts, body, LIGHT, "{ id:'nmark', x:640, y:80 }", "#e8e9eb"), encoding="utf-8"
    )
    print(f"harnesses written to {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
