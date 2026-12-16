#!/bin/sh
# Deploy the canonical plugin.js from this repo into the Hermes desktop
# plugins dir (the loader hot-reloads it from there).
#
# No .hermes-package.json marker on purpose: the loader treats a folder
# carrying that marker as a unified package's desktop half, which ships
# opt-in (defaultEnabled=false) — reloads then never activate the new
# incarnation and the stale one keeps running. A plain standalone folder
# (plugin.js only) activates on every load/reload.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && (pwd -W 2>/dev/null || pwd))"
DEST="$HOME/AppData/Local/hermes/desktop-plugins/agent-parking"
mkdir -p "$DEST"
DEST="$(cd "$DEST" && (pwd -W 2>/dev/null || pwd))"
cp "$ROOT/plugin.js" "$DEST/plugin.js"
rm -f "$DEST/.hermes-package.json"
echo "deployed: $ROOT/plugin.js -> $DEST/plugin.js (standalone, no package marker)"
