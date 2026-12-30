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

show_help() {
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
}

# ---------- HELP (before any environment resolution) ----------
if [ "$HELP" -eq 1 ]; then
  show_help
  exit 0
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

# ---------- Hermes root resolution (input form) ----------
resolve_hermes_root_input() {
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

HERMES_ROOT_INPUT="$(resolve_hermes_root_input)"

if [ -z "$HERMES_ROOT_INPUT" ]; then
  echo "error: could not resolve Hermes root" >&2
  exit 2
fi

# ---------- Path canonicalization (two representations) ----------
# HERMES_ROOT_FS: filesystem path used by Bash (mkdir, cp, cmp, etc.)
# HERMES_ROOT_PY: native path passed to Python (Windows path on Windows)
case "$OS" in
  windows)
    if ! command -v cygpath >/dev/null 2>&1; then
      echo "error: cygpath is required on Windows Git Bash" >&2
      exit 2
    fi
    HERMES_ROOT_FS="$(cygpath -au "$HERMES_ROOT_INPUT")"
    HERMES_ROOT_PY="$(cygpath -aw "$HERMES_ROOT_FS")"
    ;;
  wsl|linux|macos)
    HERMES_ROOT_FS="$HERMES_ROOT_INPUT"
    HERMES_ROOT_PY="$HERMES_ROOT_FS"
    ;;
esac

# Reject empty/unsafe roots.
case "$HERMES_ROOT_FS" in
  ""|"/"|"/." ) echo "error: unsafe Hermes root: $HERMES_ROOT_FS" >&2; exit 2 ;;
esac
# Reject symlink at root.
if [ -L "$HERMES_ROOT_FS" ]; then
  echo "error: Hermes root must not be a symlink: $HERMES_ROOT_FS" >&2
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
  # Accept command names via PATH, or explicit filesystem paths.
  if ! command -v "$HERMES_PY" >/dev/null 2>&1; then
    echo "error: specified Python interpreter not found: $HERMES_PY" >&2
    exit 2
  fi
  # If it's an explicit path, verify it's executable.
  case "$HERMES_PY" in
    */*|*\\*)
      if [ ! -x "$HERMES_PY" ]; then
        echo "error: specified Python interpreter not executable: $HERMES_PY" >&2
        exit 2
      fi
      ;;
  esac
fi

ROOT="$(cd "$(dirname "$0")/.." && (pwd -W 2>/dev/null || pwd))"

DEST="$HERMES_ROOT_FS/desktop-plugins/agent-parking"
BACKEND_DEST="$HERMES_ROOT_FS/plugins/agent-parking/dashboard"

# ---------- symlink protection for managed destinations ----------
check_no_symlink() {
  # Check a path and all its existing ancestors up to HERMES_ROOT_FS.
  p="$1"
  while [ "$p" != "$HERMES_ROOT_FS" ] && [ "$p" != "/" ] && [ -n "$p" ]; do
    if [ -L "$p" ]; then
      echo "error: symlinked managed path (not allowed): $p" >&2
      exit 2
    fi
    p="$(dirname "$p")"
  done
}

# Validate source files exist.
for f in desktop/plugin.js dashboard/plugin_api.py dashboard/manifest.json plugin.yaml; do
  if [ ! -f "$ROOT/$f" ]; then
    echo "error: missing source file: $ROOT/$f" >&2
    exit 2
  fi
done

run() {
  # run() is a no-op in read-only modes.
  if [ "$DRY_RUN" -eq 1 ] || [ "$CHECK" -eq 1 ]; then
    echo "[read-only] $*"
    return 0
  fi
  "$@"
}

# ---------- DRY-RUN ----------
if [ "$DRY_RUN" -eq 1 ]; then
  echo "OS: $OS"
  echo "Hermes root: $HERMES_ROOT_FS"
  echo "Python: $HERMES_PY"
  echo "Source root: $ROOT"
  echo "Desktop destination: $DEST"
  echo "Root backend destination: $BACKEND_DEST"
  echo "Planned configuration changes: insert agent-parking into plugins.enabled (idempotent)."
  echo "No filesystem changes performed."
  exit 0
fi

# ---------- CHECK ----------
if [ "$CHECK" -eq 1 ]; then
  rc=0
  # Symlink safety.
  check_no_symlink "$DEST"
  check_no_symlink "$BACKEND_DEST"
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
  for f in plugin_api.py manifest.json; do
    if [ -f "$BACKEND_DEST/$f" ] && cmp -s "$ROOT/dashboard/$f" "$BACKEND_DEST/$f"; then
      echo "backend $f: OK"
    else
      echo "backend $f: MISMATCH or missing ($BACKEND_DEST/$f)" >&2
      rc=1
    fi
  done
  # Per-profile backend check removed: only root-level backend is deployed.
  # Python plugin half + manifest
  for f in __init__.py plugin.yaml; do
    pd="$HERMES_ROOT_FS/plugins/agent-parking/$f"
    if [ -f "$pd" ] && cmp -s "$ROOT/$f" "$pd"; then
      echo "plugin $f: OK"
    else
      echo "plugin $f: MISMATCH or missing ($pd)" >&2
      rc=1
    fi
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
echo "Hermes root: $HERMES_ROOT_FS"
echo "Python: $HERMES_PY"

# Symlink safety for managed destinations.
check_no_symlink "$DEST"
check_no_symlink "$BACKEND_DEST"

# Desktop plugin
mkdir -p "$DEST"
cp "$ROOT/desktop/plugin.js" "$DEST/plugin.js"
cp "$ROOT/car_reference.png" "$DEST/car_reference.png" 2>/dev/null || true
rm -f "$DEST/.hermes-package.json"
echo "deployed: $ROOT/desktop/plugin.js -> $DEST/plugin.js (bundled, standalone, no package marker)"

# Backend
mkdir -p "$BACKEND_DEST"
cp "$ROOT/dashboard/plugin_api.py" "$BACKEND_DEST/plugin_api.py"
cp "$ROOT/dashboard/manifest.json" "$BACKEND_DEST/manifest.json"
echo "deployed backend: $ROOT/dashboard -> $BACKEND_DEST (needs plugins.enabled: agent-parking)"

# Python plugin half (SDK RPC entry point)
cp "$ROOT/__init__.py" "$HERMES_ROOT_FS/plugins/agent-parking/__init__.py"
echo "deployed plugin: $ROOT/__init__.py -> $HERMES_ROOT_FS/plugins/agent-parking/__init__.py"

# Plugin manifest (required for Hermes plugin discovery)
cp "$ROOT/plugin.yaml" "$HERMES_ROOT_FS/plugins/agent-parking/plugin.yaml"
echo "deployed manifest: $ROOT/plugin.yaml -> $HERMES_ROOT_FS/plugins/agent-parking/plugin.yaml"

# Idempotent enable (Python) — uses HERMES_ROOT_PY (native path for Python).
# Handles every reasonable plugins.enabled YAML shape without reformatting
# the rest of the file: empty inline [], non-empty inline [a, b], and a
# block-style list. Only inserts when agent-parking is not already present
# in that specific block (not a top-level grep across the whole file).
export HERMES_ROOT_PY
"$HERMES_PY" - <<'PYEOF'
import re, pathlib, sys, os
try:
    import yaml
except ImportError:
    print("error: PyYAML required for config update", file=sys.stderr)
    sys.exit(1)
root = pathlib.Path(os.environ["HERMES_ROOT_PY"])
cfgs = []
if (root / "config.yaml").exists():
    cfgs.append(root / "config.yaml")

def find_enabled_block(lines):
    """Locate the plugins.enabled mapping and its list form.

    Returns ('block', plugins_idx, enabled_idx, indent) or
    ('inline', plugins_idx, enabled_idx, indent, items, content) or None.
    """
    plugins_idx = None
    for i, l in enumerate(lines):
        if re.match(r"^plugins:\s*$", l):
            plugins_idx = i
            break
    if plugins_idx is None:
        return None
    for j in range(plugins_idx + 1, min(plugins_idx + 16, len(lines))):
        m = re.match(r"^(\s*)enabled:\s*\[(.*?)\]\s*$", lines[j])
        if m:
            items = [x.strip().strip('\'"') for x in m.group(2).split(",") if x.strip()]
            return ("inline", plugins_idx, j, m.group(1), items, m.group(2))
        m = re.match(r"^(\s*)enabled:\s*$", lines[j])
        if m:
            return ("block", plugins_idx, j, m.group(1) + "  ")
    return None

changed_any = False
for cfg in cfgs:
    text = cfg.read_text(encoding="utf-8")
    lines = text.splitlines(keepends=True)
    blk = find_enabled_block(lines)
    if blk is None:
        print(f"error: {cfg}: no plugins.enabled block", file=sys.stderr)
        sys.exit(1)
    if blk[0] == "block":
        _, _, enabled_idx, base_indent = blk
        item_re = re.compile(r"^(\s*)-\s*agent-parking\s*$")
        existing = False
        j = enabled_idx + 1
        while j < len(lines):
            if item_re.match(lines[j]):
                existing = True
                break
            if lines[j].strip() and not lines[j].startswith(" "):
                break
            j += 1
        if existing:
            continue
        lines.insert(enabled_idx + 1, f"{base_indent}- agent-parking\n")
        changed_any = True
    else:  # inline
        _, _, enabled_idx, indent, items, content = blk
        if "agent-parking" in items:
            continue
        new_content = (content + ", agent-parking") if content else "agent-parking"
        lines[enabled_idx] = f"{indent}enabled: [{new_content}]\n"
        changed_any = True
    # validate before writing
    new = "".join(lines)
    yaml.safe_load(new)
    cfg.write_text(new, encoding="utf-8")
    print(f"enabled agent-parking in {cfg.parent.name}")

if not changed_any:
    print("no configuration changes required")
    sys.exit(0)
PYEOF
echo "deployment complete"
