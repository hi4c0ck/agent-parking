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
PLUGIN = ROOT / "src/desktop/plugin.js"
OUT = ROOT / "harness"

DARK = """{ accent:'#58c7e8', sec:'#cfd6e4', quat:'#7c8698', stroke:'#46536b', mono:'ui-monospace, monospace', asphalt:'#22252b', mark:'rgba(232,238,244,0.88)', wet:true }"""
LIGHT = """{ accent:'#0b7ea4', sec:'#232830', quat:'#5d6672', stroke:'#9aa3ae', mono:'ui-monospace, monospace', asphalt:'#b7bac0', mark:'rgba(38,43,51,0.85)', wet:false }"""

BODY_TAIL = """
const ctx = document.getElementById('c').getContext('2d')
const anims = new Map([
  ['engine-workspace', { phase:'leaving', t0:400, dur:1700, delay:0 }],
  ['nmark', { phase:'arriving', t0:825, dur:1250, delay:0 }],
])
// zoo object shape (plugin.js ParkingPane): ONE critter on stage, entered
// from behind an edge; `on` is the toolbar ZOO button state.
const zoo = {
  on: true,
  seq: 3,
  spawnIn: 0,
  active: { kind:'cat', x:150, y:37, dir:1, speed:13, seed:1.7, tx:420, exitX:1279, farewell:false, state:'walk', stateT:0 },
}
const slots = seedSlots()
if (slots.length % 2 === 1) slots.push({ id:'__p__', placeholder:true, state:'parked', autoStart:false, memMB:0, lastActive:0 })
slots[4].health = 'warn'
slots[7].health = 'down'
const popup = POPUP_JS
const falls = new Map([['nmark', { t0: 900, x: 686, y: 121, rot: -0.06, dir: 1, txt: '512M' }]])
// live /status snapshot (tools/mock-live.json, embedded at build time) —
// the exact payload the backend served at capture time. FALLBACK_GW is
// the hand-crafted shape-equivalent mock for builds with no snapshot.
const LIVE_SNAPSHOT = LIVE_SNAPSHOT_JSON
const FALLBACK_GW = {
  rssMB: 812,
  privateMB: 795,
  profiles: {
    'engine-workspace': { served: true, parked: false, mode: 'multiplex', gates: [{ p: 'telegram', s: 'up' }] },
    'default': { served: true, parked: false, mode: 'multiplex', cronJobs: 2, cron: [{ n: 'sysdoc-rag-sync', s: 'every 15m', on: true, st: 'paused', last: 'ok', lts: '3d', nts: '', fs: 0, d: 'translate sysdoc RAG index' }, { n: 'cache-warm', s: 'daily 02:00', on: false, st: '', last: '', lts: '', nts: '', fs: 0, d: 'warm hot cache' }], gates: [{ p: 'email', s: 'up' }, { p: 'telegram', s: 'down' }] },
    'nmark': { served: false, parked: true, mode: 'multiplex', cronJobs: 1, cron: [{ n: 'crouton-watch', s: 'every 5m', on: true, st: 'scheduled', last: 'ok', lts: '5h', nts: 'in 5m', fs: 0, d: 'crouton watchdog (script-driven, no LLM)' }], gates: [{ p: 'telegram', s: 'silent' }] },
    'indiegamerockstar': { served: true, parked: false, mode: 'multiplex', cronJobs: 7, cron: [{ n: 'tg-autopaste', s: 'every 30m', on: true, st: 'scheduled', last: 'ok', lts: '2h', nts: 'in 30m', fs: 0, d: 'posts due queue item to TG' }, { n: 'tg-weekly-stats', s: 'every monday 9am', on: true, st: 'scheduled', last: 'ok', lts: '6d', nts: 'in 12d', fs: 0, d: 'weekly ISO stats report' }, { n: 'research-pipeline', s: 'every 360m', on: true, st: 'paused', last: 'error', lts: '3h', nts: '', fs: 2, d: 'game-research firehose pipeline' }, { n: 'tg-veto-preview', s: 'every 15m', on: true, st: 'scheduled', last: 'ok', lts: '1h', nts: 'in 15m', fs: 0, d: 'veto-preview tick' }, { n: 'git-snapshot-daily', s: 'daily 09:30', on: true, st: 'scheduled', last: 'ok', lts: '14h', nts: 'in 9h', fs: 0, d: 'repo snapshot commit' }, { n: 'x-autopost', s: 'every 15m', on: false, st: '', last: '', lts: '', nts: '', fs: 0, d: 'X cross-post glitch frames' }, { n: 'appid-sweep', s: 'every 30m', on: true, st: 'scheduled', last: '', lts: '', nts: 'in 30m', fs: 0, d: 'appid frontier sweep tick' }], gates: [{ p: 'telegram', s: 'retry' }] },
  },
  fleet: { served: 8, parked: 1, idleGt24h: 4, parkableNow: ['ironmate'], blockedCron: 1, gates: { up: 2, total: 4, retry: 1 } },
}
const gwInfo = LIVE_SNAPSHOT || FALLBACK_GW
// debug-only mock state switcher (lives in the harness build, never in the
// released pane): cycles scenario variants of the snapshot.
const cloneGw = (o) => JSON.parse(JSON.stringify(o))
const SCENARIOS = [
  { name: 'live-snapshot', gw: gwInfo },
  { name: 'all-parked', gw: (f => { for (const p of Object.values(f.profiles)) { p.parked = true; p.served = false; for (const g of p.gates || []) g.s = 'silent' } f.fleet.parked = Object.keys(f.profiles).length; f.fleet.served = 0; f.fleet.blockedCron = Object.keys(f.profiles).reduce((a, n) => a + (f.profiles[n].cronJobs || 0), 0); return f })(cloneGw(gwInfo)) },
  { name: 'gates-down', gw: (f => { for (const p of Object.values(f.profiles)) for (const g of p.gates || []) g.s = 'down'; return f })(cloneGw(gwInfo)) },
  { name: 'retry-storm', gw: (f => { for (const p of Object.values(f.profiles)) for (const g of p.gates || []) g.s = 'retry'; return f })(cloneGw(gwInfo)) },
  { name: 'no-backend', gw: null },
]
let si = 0
let gwLive = SCENARIOS[0].gw
const render = () => drawParking(ctx, 1280, 188, slots, 0, theme, 1200, anims, null, zoo.on && zoo.active ? [zoo.active] : [], new Map(), popup, null, false, falls, undefined, gwLive, zoo, null, true)
const _mb = document.getElementById('mockBtn')
if (_mb) {
  _mb.textContent = 'MOCK: ' + SCENARIOS[0].name
  _mb.addEventListener('click', () => {
    si = (si + 1) % SCENARIOS.length
    gwLive = SCENARIOS[si].gw
    _mb.textContent = 'MOCK: ' + SCENARIOS[si].name
    render()
  })
}
try {
  render()
} catch (e) {
  document.title = 'RENDER_ERR ' + e.message
  const d = document.createElement('div')
  d.textContent = 'RENDER_ERR: ' + e.message + ' @ ' + (e.stack || '').split(String.fromCharCode(10)).slice(0, 3).join(' | ')
  d.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99;background:#e5484d;color:#fff;font:12px monospace;padding:6px;white-space:pre-wrap'
  document.body.appendChild(d)
}
setTimeout(render, 1800)
// debug: re-run one frame and surface any exception (console / title)
window.__rerender = () => {
  try { render(); return 'OK' } catch (e) { document.title = 'RENDER_ERR ' + e.message; return 'ERR: ' + e.message + String.fromCharCode(10) + e.stack }
}
"""


def make(consts: str, body: str, theme_js: str, popup_js: str, bg: str, snapshot_js: str = "undefined") -> str:
    tail = BODY_TAIL.replace("POPUP_JS", popup_js).replace("LIVE_SNAPSHOT_JSON", snapshot_js)
    return (
        "<!DOCTYPE html><html><head><meta charset=utf-8><style>"
        f"body{{margin:0;background:{bg}}}canvas{{display:block}}</style></head><body>\n"
        '<canvas id=c width=1280 height=188 style="margin:14px"></canvas>\n'
        '<button id="mockBtn" style="position:fixed;top:8px;right:10px;font:11px ui-monospace,monospace;background:#0d1117;color:#e8b93c;border:1px solid #e8b93c;padding:4px 10px;cursor:pointer;z-index:10">MOCK</button>\n'
        '<div style="position:fixed;top:34px;right:10px;font:10px ui-monospace,monospace;color:#7c8698;z-index:10">DEBUG HARNESS · mock state · never released</div>\n'
        '<script>\n'
        + consts
        + body
        + "\nconst theme = "
        + theme_js
        + "\n"
        + tail
        + "\n</script></body></html>"
    )


DRIVE_TAIL = """
const theme = THEME_JS
const hits = { cols:new Map(), buttons:[], cars:new Map(), popup:null }
const configs = [
  { palette:'gold', profileId:'engine-workspace', sceneIndex:0 },
  { palette:'gold', profileId:'engine-workspace', sceneIndex:1 },
  { palette:'gold', profileId:'engine-workspace', sceneIndex:2 },
  { palette:'gold', profileId:'engine-workspace', sceneIndex:3 },
  { palette:'profile', profileId:'engine-workspace', sceneIndex:0 },
]
document.querySelectorAll('canvas.drive').forEach((cv, i) => {
  const c = cv.getContext('2d')
  // fixed tNow + enteredAt offsets: same cruise pose in every strip,
  // car variant cycles 0,1,2,0,0 across the sheet
  const enteredOffsets = [0, -20000, -40000, 0, 0]
  drawDrive(c, 1280, 188, theme, 8000, { ...configs[i], enteredAt: enteredOffsets[i] }, hits)
})
"""

def make_drive(consts: str, body: str, theme_js: str, bg: str) -> str:
    tail = DRIVE_TAIL.replace("THEME_JS", theme_js)
    canvases = "\n".join(
        f'<div style="color:#888;font:12px monospace;padding:6px 0 2px">{label}</div><canvas class="drive" width=1280 height=188></canvas>'
        for label in ["1 CITY · GOLD (variant0)", "2 SUN · GOLD (variant1)", "3 FOREST · GOLD (variant2)", "4 CLOUDS/AURORA · GOLD", "5 CITY · PROFILE (engine-workspace red)"]
    )
    return (
        "<!DOCTYPE html><html><head><meta charset=utf-8><style>"
        f"body{{margin:0;background:{bg}}}canvas{{display:block}}</style></head><body>\n"
        + canvases
        + "\n<script>\n"
        + consts
        + body
        + "\n"
        + tail
        + "\n</script></body></html>"
    )


def main() -> int:
    src = PLUGIN.read_text(encoding="utf-8")
    # Slice 1: top-level driveKeys steering state (used by drawDrive),
    # stopping before the ESM import block — imports break the classic
    # <script> tag the harnesses build. Slice 2: the consts block.
    drive_keys = src[src.index("// ---- Drive-mode input state"): src.index("import { useEffect")]
    consts = drive_keys + src[src.index("const IDLE_PARK_SEC"): src.index("// Car paint =")]
    body = src[src.index("const PAINTS") : src.index("function ParkingPane()")]
    OUT.mkdir(exist_ok=True)
    snap = ROOT / "tools" / "mock-live.json"
    snapshot_js = snap.read_text(encoding="utf-8") if snap.exists() else "undefined"
    (OUT / "parking-harness.html").write_text(
        make(consts, body, DARK, "{ id:'ironmate', x:880, y:36 }", "#0d1117", snapshot_js), encoding="utf-8"
    )
    (OUT / "parking-harness-light.html").write_text(
        make(consts, body, LIGHT, "{ id:'nmark', x:640, y:80 }", "#e8e9eb", snapshot_js), encoding="utf-8"
    )
    (OUT / "drive-harness.html").write_text(
        make_drive(consts, body, DARK, "#0d1117"), encoding="utf-8"
    )
    print(f"harnesses written to {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())