#!/bin/sh
# Deploy the canonical plugin.js from this repo into the Hermes desktop
# plugins dir (the loader hot-reloads it from there) and refresh the
# .hermes-package.json manifest, mirroring the its-in-your-head layout.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && (pwd -W 2>/dev/null || pwd))"
DEST="$HOME/AppData/Local/hermes/desktop-plugins/agent-parking"
mkdir -p "$DEST"
DEST="$(cd "$DEST" && (pwd -W 2>/dev/null || pwd))"
cp "$ROOT/plugin.js" "$DEST/plugin.js"
python3 - "$ROOT" "$DEST" <<'PY'
import json, pathlib, sys, time
root, dest = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
mtime_ms = (root / "plugin.js").stat().st_mtime * 1000
manifest = {
    "package": "agent-parking",
    "source": str(root),
    "sourceMtimeMs": mtime_ms,
}
(dest / ".hermes-package.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
print(f"manifest -> {dest / '.hermes-package.json'}")
PY
echo "deployed: $ROOT/plugin.js -> $DEST/plugin.js"
