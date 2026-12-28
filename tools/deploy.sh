#!/bin/sh
# Deploy the bundled desktop plugin (desktop/plugin.js, generated from
# src/desktop/plugin.js by tools/build.mjs) into the Hermes desktop
# plugins dir (the loader hot-reloads it from there), plus the Python
# backend (dashboard/) into the Hermes plugins dir, where the dashboard
# plugin host mounts it at /api/plugins/agent-parking/
# (reached from the pane via ctx.rest). The backend only imports when
# "agent-parking" is in plugins.enabled in config.yaml.
#
# Cross-platform: honours HERMES_HOME (root or profile dir) and
# HERMES_PYTHON/HERMES_PY; falls back to platform-appropriate defaults.
# Supports --help, --dry-run, --check.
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

# ---------- argument parsing ----------
DRY_RUN=0
CHECK=0
HELP=0
for arg in "$@"; do
  case "$arg" in
    --help|-h) HELP=1 ;;
    --dry-run) DRY_RUN=1 ;;
    --check) CHECK=1 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

if [ "$HELP" -eq 1 ]; then
  cat <<'EOF'
Usage: tools/deploy.sh [--help] [--dry-run] [--check]

Deploy the Agent Parking desktop plugin and backend into a Hermes home.

Options:
  --help     Show this help and exit.
  --dry-run  Print the actions that would be taken without performing them.
  --check    Verify that the deployed files match the source; exit non-zero
             on any difference.

Environment:
  HERMES_HOME     Hermes root directory (the dir holding profiles/ and
                  gateway_state.json) or a profile dir. Defaults to a
                  platform-appropriate location.
  HERMES_PYTHON   Python interpreter with PyYAML (preferred over HERMES_PY).
  HERMES_PY       Legacy alias for HERMES_PYTHON.
EOF
  exit 0
fi

# ---------- platform detection ----------
case "$(uname -s 2>/dev/null || echo unknown)" in
  MINGW*|MSYS*|CYGWIN*) OS=windows ;;
  Darwin*) OS=macos ;;
  Linux*)
    if grep -qEi "(Microsoft|WSL)" /proc/version 2>/dev/null; then OS=wsl; else OS=linux; fi
    ;;
  *) OS=unknown ;;
esac

# ---------- Hermes root resolution ----------
# Resolve the Hermes root (the dir holding profiles/ and gateway_state.json),
# honouring HERMES_HOME (root or profile dir) like the backend's _home().
resolve_hermes_root() {
  if [ -n "${HERMES_HOME:-}" ]; then
    hp="$HERMES_HOME"
    # If it's a profile dir whose parent is "profiles", root is grandparent.
    if [ "$(basename "$(dirname "$hp")" 2>/dev/null)" = "profiles" ]; then
      echo "$(dirname "$(dirname "$hp")")"
      return
    fi
    # If HERMES_HOME itself holds profiles/, it's already the root.
    if [ -d "$hp/profiles" ]; then
      echo "$hp"
      return
    fi
    echo "$hp"
    return
  fi
  case "$OS" in
    windows) echo "$HOME/AppData/Local/hermes" ;;
    wsl)     echo "$HOME/.hermes" ;;
    macos)   echo "$HOME/.hermes" ;;
    linux)   echo "$HOME/.hermes" ;;
    *)       echo "$HOME/.hermes" ;;
  esac
}

HERMES_ROOT="$(resolve_hermes_root)"

# ---------- Python selection ----------
if [ -n "${HERMES_PYTHON:-}" ]; then
  HERMES_PY="$HERMES_PYTHON"
elif [ -n "${HERMES_PY:-}" ]; then
  : # keep legacy
else
  if command -v python3 >/dev/null 2>&1; then
    HERMES_PY=python3
  elif command -v python >/dev/null 2>&1; then
    HERMES_PY=python
  else
    HERMES_PY=python3
  fi
fi
[ -x "$HERMES_PY" ] 2>/dev/null || true

ROOT="$(cd "$(dirname "$0")/.." && (pwd -W 2>/dev/null || pwd))"
DEST="$HERMES_ROOT/desktop-plugins/agent-parking"
BACKEND_DEST="$HERMES_ROOT/plugins/agent-parking/dashboard"

run() {
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "[dry-run] $*"
  else
    "$@"
  fi
}

echo "OS: $OS"
echo "Hermes root: $HERMES_ROOT"
echo "Python: $HERMES_PY"

# ---------- desktop plugin ----------
mkdir -p "$DEST" 2>/dev/null || true
DEST="$(cd "$DEST" 2>/dev/null && (pwd -W 2>/dev/null || pwd))" 2>/dev/null || DEST="$HERMES_ROOT/desktop-plugins/agent-parking"
if [ "$CHECK" -eq 1 ]; then
  if [ -f "$DEST/plugin.js" ] && cmp -s "$ROOT/desktop/plugin.js" "$DEST/plugin.js"; then
    echo "desktop bundle: OK (matches source)"
  else
    echo "desktop bundle: MISMATCH or missing" >&2
    exit 1
  fi
else
  run mkdir -p "$DEST"
  run cp "$ROOT/desktop/plugin.js" "$DEST/plugin.js"
  run cp "$ROOT/car_reference.png" "$DEST/car_reference.png" 2>/dev/null || true
  run rm -f "$DEST/.hermes-package.json"
  echo "deployed: $ROOT/desktop/plugin.js -> $DEST/plugin.js (bundled, standalone, no package marker)"
fi

# ---------- backend ----------
run mkdir -p "$BACKEND_DEST"
BACKEND_DEST="$(cd "$BACKEND_DEST" 2>/dev/null && (pwd -W 2>/dev/null || pwd))" 2>/dev/null || BACKEND_DEST="$HERMES_ROOT/plugins/agent-parking/dashboard"

if [ "$CHECK" -eq 1 ]; then
  for f in plugin_api.py leveldb_reader.py manifest.json; do
    if [ -f "$BACKEND_DEST/$f" ] && cmp -s "$ROOT/dashboard/$f" "$BACKEND_DEST/$f"; then
      echo "backend $f: OK"
    else
      echo "backend $f: MISMATCH or missing" >&2
      exit 1
    fi
  done
else
  run cp "$ROOT/dashboard/plugin_api.py" "$BACKEND_DEST/plugin_api.py"
  run cp "$ROOT/dashboard/leveldb_reader.py" "$BACKEND_DEST/leveldb_reader.py"
  run cp "$ROOT/dashboard/manifest.json" "$BACKEND_DEST/manifest.json"
  echo "deployed backend: $ROOT/dashboard -> $BACKEND_DEST (needs plugins.enabled: agent-parking)"
fi

# ---------- per-profile copies ----------
if [ "$CHECK" -ne 1 ]; then
  for prof in "$HERMES_ROOT"/profiles/*/; do
    [ -d "$prof" ] || continue
    PD="${prof}plugins/agent-parking/dashboard"
    run mkdir -p "$PD"
    PD="$(cd "$PD" 2>/dev/null && (pwd -W 2>/dev/null || pwd))" 2>/dev/null || PD="${prof}plugins/agent-parking/dashboard"
    run cp "$ROOT/dashboard/plugin_api.py" "$PD/plugin_api.py"
    run cp "$ROOT/dashboard/leveldb_reader.py" "$PD/leveldb_reader.py"
    run cp "$ROOT/dashboard/manifest.json" "$PD/manifest.json"
    echo "deployed backend copy: $PD (needs agent-parking in that profile's plugins.enabled)"
  done
fi

# ---------- idempotent enable (Python) ----------
if [ "$CHECK" -ne 1 ]; then
  run "$HERMES_PY" - <<'PYEOF' || echo "WARN: could not verify/insert plugins.enabled entries"
import re, pathlib, sys
try:
    import yaml
except ImportError:
    sys.exit(1)
root = pathlib.Path(__import__("os").environ.get("HERMES_HOME", "")).expanduser() if __import__("os").environ.get("HERMES_HOME") else None
# Fall back to the same resolution as the shell above.
if root is None or not root.exists():
    import platform
    home = pathlib.Path.home()
    if platform.system() == "Windows":
        root = home / "AppData" / "Local" / "hermes"
    else:
        root = home / ".hermes"
# If HERMES_HOME pointed at a profile dir, walk up.
if (root / "profiles").is_dir() is False and (root.parent.name == "profiles"):
    root = root.parent.parent
for cfg in sorted(root.glob("profiles/*/config.yaml")) + ([root / "config.yaml"] if (root / "config.yaml").exists() else []):
    if not cfg.exists():
        continue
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
fi
