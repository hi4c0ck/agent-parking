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

if [ "$DRY_RUN" -eq 1 ] && [ "$CHECK" -eq 1 ]; then
  echo "error: --dry-run and --check are mutually exclusive" >&2
  exit 2
fi

# ---------- platform detection ----------
case "$(uname -s 2>/dev/null || echo unknown)" in
  MINGW*|MSYS*|CYGWIN*) OS=windows ;;
  Darwin*) OS=macos ;;
  Linux*)
    if grep -qEi "(Microsoft|WSL)" /proc/version 2>/dev/null; then OS=wsl; else OS=linux; fi
    ;;
  *) echo "error: unsupported platform: $(uname -s)" >&2; exit 2 ;;
esac

# ---------- Hermes root resolution ----------
resolve_hermes_root() {
  if [ -n "${HERMES_HOME:-}" ]; then
    hp="$HERMES_HOME"
    if [ "$(basename "$(dirname "$hp")" 2>/dev/null)" = "profiles" ]; then
      echo "$(dirname "$(dirname "$hp")")"
      return
    fi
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
  esac
}

HERMES_ROOT="$(resolve_hermes_root)"

# Canonicalize to a native (Windows) path on Windows so Python's pathlib
# can resolve it (Git Bash /tmp paths are not valid Win32 paths).
case "$OS" in
  windows|wsl) HERMES_ROOT="$(cd "$HERMES_ROOT" 2>/dev/null && (pwd -W 2>/dev/null || pwd))" ;;
esac

if [ -z "$HERMES_ROOT" ]; then
  echo "error: could not resolve Hermes root" >&2
  exit 2
fi
case "$HERMES_ROOT" in
  ""|"/"|"/." ) echo "error: unsafe Hermes root: $HERMES_ROOT" >&2; exit 2 ;;
esac
if [ -L "$HERMES_ROOT" ]; then
  echo "error: Hermes root must not be a symlink: $HERMES_ROOT" >&2
  exit 2
fi

# ---------- Python selection ----------
PY_SPECIFIED=0
if [ -n "${HERMES_PYTHON:-}" ]; then
  HERMES_PY="$HERMES_PYTHON"
  PY_SPECIFIED=1
elif [ -n "${HERMES_PY:-}" ]; then
  PY_SPECIFIED=1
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
if [ "$PY_SPECIFIED" -eq 1 ]; then
  if [ ! -x "$HERMES_PY" ]; then
    echo "error: specified Python interpreter not executable: $HERMES_PY" >&2
    exit 2
  fi
fi

ROOT="$(cd "$(dirname "$0")/.." && (pwd -W 2>/dev/null || pwd))"

DEST="$HERMES_ROOT/desktop-plugins/agent-parking"
BACKEND_DEST="$HERMES_ROOT/plugins/agent-parking/dashboard"

run() {
  # run() is a no-op in read-only modes.
  if [ "$DRY_RUN" -eq 1 ] || [ "$CHECK" -eq 1 ]; then
    echo "[read-only] $*"
    return 0
  fi
  "$@"
}

# Validate source files exist.
for f in desktop/plugin.js dashboard/plugin_api.py dashboard/leveldb_reader.py dashboard/manifest.json; do
  if [ ! -f "$ROOT/$f" ]; then
    echo "error: missing source file: $ROOT/$f" >&2
    exit 2
  fi
done

# ---------- HELP ----------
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

# ---------- DRY-RUN ----------
if [ "$DRY_RUN" -eq 1 ]; then
  echo "OS: $OS"
  echo "Hermes root: $HERMES_ROOT"
  echo "Python: $HERMES_PY"
  echo "Source root: $ROOT"
  echo "Desktop destination: $DEST"
  echo "Root backend destination: $BACKEND_DEST"
  echo "Per-profile backend destinations:"
  for prof in "$HERMES_ROOT"/profiles/*/; do
    [ -d "$prof" ] || continue
    echo "  ${prof}plugins/agent-parking/dashboard"
  done
  echo "Planned configuration changes: insert agent-parking into plugins.enabled (idempotent)."
  echo "No filesystem changes performed."
  exit 0
fi

# ---------- CHECK ----------
if [ "$CHECK" -eq 1 ]; then
  rc=0
  # Desktop bundle
  if [ -f "$DEST/plugin.js" ] && cmp -s "$ROOT/desktop/plugin.js" "$DEST/plugin.js"; then
    echo "desktop bundle: OK (matches source)"
  else
    echo "desktop bundle: MISMATCH or missing ($DEST/plugin.js)" >&2
    rc=1
  fi
  if [ -e "$DEST/.hermes-package.json" ]; then
    echo "desktop marker: UNEXPECTED .hermes-package.json present ($DEST/.hermes-package.json)" >&2
    rc=1
  else
    echo "desktop marker: OK (absent)"
  fi
  # Root backend
  for f in plugin_api.py leveldb_reader.py manifest.json; do
    if [ -f "$BACKEND_DEST/$f" ] && cmp -s "$ROOT/dashboard/$f" "$BACKEND_DEST/$f"; then
      echo "backend $f: OK"
    else
      echo "backend $f: MISMATCH or missing ($BACKEND_DEST/$f)" >&2
      rc=1
    fi
  done
  # Per-profile backends
  for prof in "$HERMES_ROOT"/profiles/*/; do
    [ -d "$prof" ] || continue
    PD="${prof}plugins/agent-parking/dashboard"
    for f in plugin_api.py leveldb_reader.py manifest.json; do
      if [ -f "$PD/$f" ] && cmp -s "$ROOT/dashboard/$f" "$PD/$f"; then
        : # ok
      else
        echo "profile backend $f: MISMATCH or missing ($PD/$f)" >&2
        rc=1
      fi
    done
  done
  if [ "$rc" -ne 0 ]; then
    echo "check FAILED" >&2
  else
    echo "check OK"
  fi
  exit "$rc"
fi

# ---------- NORMAL DEPLOYMENT ----------
echo "OS: $OS"
echo "Hermes root: $HERMES_ROOT"
echo "Python: $HERMES_PY"

# Desktop plugin
mkdir -p "$DEST"
DEST="$(cd "$DEST" && (pwd -W 2>/dev/null || pwd))"
cp "$ROOT/desktop/plugin.js" "$DEST/plugin.js"
cp "$ROOT/car_reference.png" "$DEST/car_reference.png" 2>/dev/null || true
rm -f "$DEST/.hermes-package.json"
echo "deployed: $ROOT/desktop/plugin.js -> $DEST/plugin.js (bundled, standalone, no package marker)"

# Backend
mkdir -p "$BACKEND_DEST"
BACKEND_DEST="$(cd "$BACKEND_DEST" && (pwd -W 2>/dev/null || pwd))"
cp "$ROOT/dashboard/plugin_api.py" "$BACKEND_DEST/plugin_api.py"
cp "$ROOT/dashboard/leveldb_reader.py" "$BACKEND_DEST/leveldb_reader.py"
cp "$ROOT/dashboard/manifest.json" "$BACKEND_DEST/manifest.json"
echo "deployed backend: $ROOT/dashboard -> $BACKEND_DEST (needs plugins.enabled: agent-parking)"

# Per-profile copies
for prof in "$HERMES_ROOT"/profiles/*/; do
  [ -d "$prof" ] || continue
  PD="${prof}plugins/agent-parking/dashboard"
  mkdir -p "$PD"
  PD="$(cd "$PD" && (pwd -W 2>/dev/null || pwd))"
  cp "$ROOT/dashboard/plugin_api.py" "$PD/plugin_api.py"
  cp "$ROOT/dashboard/leveldb_reader.py" "$PD/leveldb_reader.py"
  cp "$ROOT/dashboard/manifest.json" "$PD/manifest.json"
  echo "deployed backend copy: $PD (needs agent-parking in that profile's plugins.enabled)"
done

# Idempotent enable (Python)
export HERMES_ROOT
"$HERMES_PY" - <<'PYEOF'
import re, pathlib, sys, os
try:
    import yaml
except ImportError:
    print("error: PyYAML required for config update", file=sys.stderr)
    sys.exit(1)
root = pathlib.Path(os.environ["HERMES_ROOT"])
cfgs = []
if (root / "config.yaml").exists():
    cfgs.append(root / "config.yaml")
profiles_dir = root / "profiles"
if profiles_dir.is_dir():
    for c in sorted(profiles_dir.glob("*/config.yaml")):
        cfgs.append(c)
# Only modify configs that actually need changes.
needs_change = []
for cfg in cfgs:
    if not cfg.exists():
        continue
    text = cfg.read_text(encoding="utf-8")
    if re.search(r"^\s*-\s*agent-parking\s*$", text, re.M):
        continue
    needs_change.append(cfg)
if not needs_change:
    print("no configuration changes required")
    sys.exit(0)
for cfg in needs_change:
    text = cfg.read_text(encoding="utf-8")
    lines = text.splitlines(keepends=True)
    idx = indent = None
    inline_empty = False
    for i, l in enumerate(lines):
        if re.match(r"^plugins:\s*$", l):
            for j in range(i + 1, min(i + 16, len(lines))):
                m = re.match(r"^(\s*)enabled:\s*\[\s*\]\s*$", lines[j])
                if m:
                    idx, indent, inline_empty = j, m.group(1) + "  ", True
                    break
                m = re.match(r"^(\s*)enabled:\s*$", lines[j])
                if m:
                    idx, indent = j, m.group(1) + "  "
                    break
            break
    if idx is None:
        print(f"error: {cfg}: no plugins.enabled block", file=sys.stderr)
        sys.exit(1)
    if inline_empty:
        lines[idx] = lines[idx].split("enabled:")[0] + "enabled:\n"
        lines.insert(idx + 1, f"{indent}- agent-parking\n")
    else:
        lines.insert(idx + 1, f"{indent}- agent-parking\n")
    new = "".join(lines)
    yaml.safe_load(new)
    cfg.write_text(new, encoding="utf-8")
    print(f"enabled agent-parking in {cfg.parent.name}")
PYEOF
echo "deployment complete"
