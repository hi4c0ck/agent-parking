#!/usr/bin/env python3
"""Build the standalone animated drive harness (harness/drive-animated.html).

The plugin now externalizes its drive code to ESM modules (src/drive/*,
src/shared/*), so a classic <script> harness can no longer slice plugin.js
directly. Instead we bundle just the drive renderer with esbuild into a self
contained IIFE (DriveGlobal.drawDrive) and load it from the page with a tiny
`require` stub for the externalized react / @hermes/plugin-sdk (the renderer is
pure canvas and never touches them). drawDrive is a pure function of tNow, so a
capture loop can seek any frame i at exactly i * (1000/24) ms.

Output: harness/drive-animated.html + harness/_drive_bundle.js (both gitignored).
"""
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
PLUGIN = ROOT / "src/desktop/plugin.js"
ENTRY = ROOT / "harness" / "_drive_entry.mjs"
BUNDLE = ROOT / "harness" / "_drive_bundle.js"
OUT = ROOT / "harness" / "drive-animated.html"


def _find_esbuild() -> str:
    """Locate a working esbuild: prefer the platform exe (the JS-API spawn is
    flaky under Node 24 on Windows), fall back to the .bin shim."""
    for cand in (
        ROOT / "node_modules/@esbuild/win32-x64/esbuild.exe",
        ROOT / "node_modules/@esbuild/win32-x64/bin/esbuild",
        ROOT / "node_modules/.bin/esbuild",
    ):
        if cand.exists():
            return str(cand)
    raise SystemExit("esbuild not found — run `node node_modules/esbuild/install.js` first")


def _ensure_drawdrive_export() -> None:
    """drawDrive is an internal top-level function in plugin.js; the IIFE bundle
    only re-exports named exports, so make it one. Additive + harmless (the
    deployed plugin still uses the default export)."""
    text = PLUGIN.read_text(encoding="utf-8")
    if "export { drawDrive }" in text:
        return
    with PLUGIN.open("a", encoding="utf-8") as f:
        f.write("\n// harness/debug: expose the drive renderer so the standalone screenshot\n"
                "// harnesses can bundle just the drive code (additive; deploy uses default export)\n"
                "export { drawDrive };\n")


def _bundle(esbuild: str) -> None:
    subprocess.run(
        [esbuild, str(ENTRY), "--bundle", "--format=iife", "--global-name=DriveGlobal",
         "--platform=browser",
         "--external:react", "--external:react/jsx-runtime", "--external:@hermes/plugin-sdk",
         f"--outfile={BUNDLE}"],
        check=True, cwd=ROOT,
    )


def main() -> int:
    _ensure_drawdrive_export()
    ENTRY.write_text('export { drawDrive } from "../src/desktop/plugin.js";\n', encoding="utf-8")
    esbuild = _find_esbuild()
    _bundle(esbuild)
    OUT.parent.mkdir(exist_ok=True)
    page = """<!DOCTYPE html><html><head><meta charset=utf-8><style>body{margin:0;background:#0d1117}canvas{display:block}</style></head><body>
<canvas id="dv" width=1280 height=720 style="display:block"></canvas>
<script>
// external stubs: the drive renderer is pure canvas and never touches react /
// @hermes/plugin-sdk; the IIFE's top-level module code just needs them to exist
window.require = (n) => {
  if (n === 'react' || n === 'react/jsx-runtime' || n === '@hermes/plugin-sdk') return {};
  throw new Error('unexpected external: ' + n);
};
</script>
<script src="_drive_bundle.js"></script>
<script>
const theme = { accent:'#58c7e8', sec:'#cfd6e4', quat:'#7c8698', stroke:'#46536b', mono:'ui-monospace, monospace', asphalt:'#22252b', mark:'rgba(232,238,244,0.88)', wet:true };
const hits = { cols:new Map(), buttons:[], cars:new Map(), popup:null };
const ctx = document.getElementById('dv').getContext('2d');
// Deterministic frame renderer: drawDrive is a pure function of tNow, so a
// video capture loop can ask for any frame i at exactly i * (1000/24) ms.
const FRAME_MS = 1000 / 24
window.__drawFrame = (i) => { DriveGlobal.drawDrive(ctx, 1280, 720, theme, Math.round(i * FRAME_MS), { palette:'gold', profileId:'engine-workspace', enteredAt: 0 }, hits); return 'ok' }
window.__drawFrame(0)
</script>
</body></html>
"""
    OUT.write_text(page, encoding="utf-8")
    print(f"drive-animated.html written: {OUT.stat().st_size} (bundle {BUNDLE.stat().st_size})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
