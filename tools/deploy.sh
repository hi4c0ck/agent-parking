#!/bin/sh
# Deploy the bundled desktop plugin (desktop/plugin.js, generated from
# src/desktop/plugin.js by tools/build.mjs) into the Hermes desktop
# plugins dir (the loader hot-reloads it from there), plus the Python
# backend (dashboard/) into ~/.hermes/plugins/agent-parking/
# where the dashboard plugin host mounts it at /api/plugins/agent-parking/
# (reached from the pane via ctx.rest). The backend only imports when
# "agent-parking" is in plugins.enabled in config.yaml.
#
# No .hermes-package.json marker on purpose: the loader treats a folder
# carrying that marker as a unified package's desktop half, which ships
# opt-in (defaultEnabled=false) — reloads then never activate the new
# incarnation and the stale one keeps running. A plain standalone folder
# (plugin.js only) activates on every load/reload. The marker must NOT
# be added just because a backend now exists: the two halves live in
# separate trees (desktop-plugins/ vs plugins/) and enablement is
# independent (desktop toggle vs plugins.enabled allow-list).
set -eu
ROOT="$(cd "$(dirname "$0")/.." && (pwd -W 2>/dev/null || pwd))"
# Python with PyYAML for the idempotent enable step below (the system
# python3 may lack it; the Hermes venv always has it).
HERMES_PY="${HERMES_PY:-$HOME/AppData/Local/hermes/hermes-agent/venv/Scripts/python.exe}"
[ -x "$HERMES_PY" ] || HERMES_PY=python3
DEST="$HOME/AppData/Local/hermes/desktop-plugins/agent-parking"
mkdir -p "$DEST"
DEST="$(cd "$DEST" && (pwd -W 2>/dev/null || pwd))"
cp "$ROOT/desktop/plugin.js" "$DEST/plugin.js"
cp "$ROOT/car_reference.png" "$DEST/car_reference.png" 2>/dev/null || true
rm -f "$DEST/.hermes-package.json"
echo "deployed: $ROOT/desktop/plugin.js -> $DEST/plugin.js (bundled, standalone, no package marker)"
BACKEND_DEST="$HOME/AppData/Local/hermes/plugins/agent-parking/dashboard"
mkdir -p "$BACKEND_DEST"
BACKEND_DEST="$(cd "$BACKEND_DEST" && (pwd -W 2>/dev/null || pwd))"
cp "$ROOT/dashboard/plugin_api.py" "$BACKEND_DEST/plugin_api.py"
cp "$ROOT/dashboard/leveldb_reader.py" "$BACKEND_DEST/leveldb_reader.py"
cp "$ROOT/dashboard/manifest.json" "$BACKEND_DEST/manifest.json"
echo "deployed backend: $ROOT/dashboard -> $BACKEND_DEST (needs plugins.enabled: agent-parking)"
# Per-profile copies (PLG-3): ctx.rest from a pane focused on profile P
# is served by P's own dashboard/pooled process, which discovers and
# gates plugins under P's home only (plugins/agent-parking/dashboard/
# + P's plugins.enabled). The root copy alone 404s ("Plugin not found")
# for every secondary profile — same install shape as
# hermes-mobile-app-connector on this machine.
for prof in "$HOME/AppData/Local/hermes/profiles/"*/; do
  [ -d "$prof" ] || continue
  PD="$prof""plugins/agent-parking/dashboard"
  mkdir -p "$PD"
  PD="$(cd "$PD" && (pwd -W 2>/dev/null || pwd))"
  cp "$ROOT/dashboard/plugin_api.py" "$PD/plugin_api.py"
  cp "$ROOT/dashboard/leveldb_reader.py" "$PD/leveldb_reader.py"
  cp "$ROOT/dashboard/manifest.json" "$PD/manifest.json"
  echo "deployed backend copy: $PD (needs agent-parking in that profile's plugins.enabled)"
done
# Idempotent enable: a NEW profile (or a restored config) without
# agent-parking in plugins.enabled would 404 again (PLG-3: each
# profile's pooled process gates plugins by its OWN config). Insert
# the entry where missing, validating YAML before every write.
"$HERMES_PY" - <<'PYEOF' || echo "WARN: could not verify/insert plugins.enabled entries"
import re, pathlib, sys
try:
    import yaml
except ImportError:
    sys.exit(1)
root = pathlib.Path.home() / "AppData" / "Local" / "hermes" / "profiles"
for cfg in sorted(root.glob("*/config.yaml")):
    text = cfg.read_text(encoding="utf-8")
    if re.search(r"^\s*-\s*agent-parking\s*$", text, re.M):
        continue
    lines = text.splitlines(keepends=True)
    idx = indent = None
    for i, l in enumerate(lines):
        if re.match(r"^plugins:\s*$", l):
            for j in range(i + 1, min(i + 16, len(lines))):
                m = re.match(r"^(\s*)enabled:\s*$", lines[j])
                if m:
                    idx, indent = j, m.group(1) + "  "
                    break
            break
    if idx is None:
        print(f"skip {cfg.parent.name}: no plugins.enabled block"); continue
    lines.insert(idx + 1, f"{indent}- agent-parking\n")
    new = "".join(lines)
    yaml.safe_load(new)
    cfg.write_text(new, encoding="utf-8")
    print(f"enabled agent-parking in {cfg.parent.name}")
PYEOF
