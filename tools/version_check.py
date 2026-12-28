#!/usr/bin/env python3
"""Verify every active manifest agrees on the plugin version.

Reads:
  - package.json            top-level "version" (Node package)
  - package-lock.json       top-level "version" AND packages[""].version
  - plugin.yaml             Hermes plugin version
  - dashboard/manifest.json dashboard package "version"

Exits non-zero if any value differs. Run from the repository root.
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FILES = [
    ROOT / "package.json",
    ROOT / "package-lock.json",
    ROOT / "plugin.yaml",
    ROOT / "dashboard" / "manifest.json",
]


def _fail(msg):
    print(f"version-check: {msg}")
    sys.exit(1)


def main() -> int:
    versions = {}

    # --- package.json ---
    pkg = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    v = pkg.get("version")
    if not v:
        _fail("package.json: missing top-level version")
    versions["package.json"] = str(v)

    # --- package-lock.json (top-level + packages[""]) ---
    lock = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))
    v = lock.get("version")
    if not v:
        _fail("package-lock.json: missing top-level version")
    versions["package-lock.json (root)"] = str(v)
    root_pkg = lock.get("packages", {}).get("", {})
    v = root_pkg.get("version")
    if not v:
        _fail("package-lock.json: missing packages[\"\"].version")
    versions["package-lock.json (packages[''].version)"] = str(v)

    # --- plugin.yaml (simple "version: \"...\"", no PyYAML dep) ---
    py_text = (ROOT / "plugin.yaml").read_text(encoding="utf-8")
    v = None
    for line in py_text.splitlines():
        m = line.strip()
        if m.startswith("version:"):
            v = m.split(":", 1)[1].strip().strip('"').strip("'")
            break
    if not v:
        _fail("plugin.yaml: missing version field")
    versions["plugin.yaml"] = v

    # --- dashboard/manifest.json ---
    dman = json.loads((ROOT / "dashboard" / "manifest.json").read_text(encoding="utf-8"))
    v = dman.get("version")
    if not v:
        _fail("dashboard/manifest.json: missing version")
    versions["dashboard/manifest.json"] = str(v)

    unique = set(versions.values())
    if len(unique) != 1:
        print("version-check: MISMATCH")
        for name, val in versions.items():
            print(f"  {name}: {val}")
        _fail(f"manifest versions disagree: {sorted(unique)}")

    print(f"version-check: all manifests agree on {unique.pop()}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
