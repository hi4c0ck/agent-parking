"""inspect_app_avatars.py — READ-ONLY diagnostic for app-avatar extractions.

Reads the real LevelDB (CURRENT -> MANIFEST + WAL, SSTables) via
leveldb_reader, extracts per-profile avatar selections from each logical
record's VALUE (never a raw byte stream), and reports:

  * --report                  per-profile table + read statistics (no writes)
  * --preview-sheet ID:IDX    crop tile IDX from the real AVIF sheet to a
                              TEMP png and verify it (160x160, non-empty,
                              decodable). Does NOT touch any profile's
                              app-avatar.png / app-avatar.json.

Statuses: FOUND | NO_COMMITTED_SELECTION | CORRUPT_RECORD |
          UNSUPPORTED_ENCODING | MATERIALIZATION_FAILED (post-materialize).

Nothing here writes to the LevelDB or to profile assets. Stdlib-only
(pure-python snappy inside leveldb_reader); no third-party deps needed.

Usage:
    python tools/inspect_app_avatars.py --report
    python tools/inspect_app_avatars.py --preview-sheet engine-workspace:166
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend" / "dashboard"))
import leveldb_reader as L  # noqa: E402

DEFAULT_LDB = Path.home() / "AppData" / "Roaming" / "Hermes" / "Local Storage" / "leveldb"
SHEET_DIR = (
    Path.home()
    / "AppData" / "Local" / "hermes" / "hermes-agent" / "apps" / "desktop" / "release"
    / "win-unpacked" / "resources" / "app.asar.unpacked" / "dist" / "assets"
)
TILE = 160

# Same patterns the plugin uses, applied per-record VALUE (not a raw stream).
_SPEC_INDEX_RE = re.compile(
    rb'"(local::)?([a-z0-9][a-z0-9_-]{0,40})"\s*:\s*\{\s*"index"\s*:\s*(\d{1,3})'
)
_SPEC_IMAGE_RE = re.compile(
    rb'"(local::)?([a-z0-9][a-z0-9_-]{0,40})"\s*:\s*\{[^}]{0,220}?"image"\s*:\s*'
    rb'"((?:data:image/[^"]{8,}|[A-Za-z]:\\[^"]{8,}|file://[^"]{8,}|https?://[^"]{8,}))"'
)
_AVATAR_NEEDLES = (b"gentAvatar", b"bot-meta", b"Avatar", b"artwork")

_SUPPORTED_IMAGE = (b"data:image/png", b"data:image/jpeg", b"data:image/webp",
                  b"data:image/gif", b"data:image/avif", b"data:image/bmp")


def _extract(resolved):
    """Return {profile: {kind,index|image,seq}} using per-record regex + latest seq."""
    sheets, customs = {}, {}  # name -> (seq, spec)
    for key, (value, seq, typ) in resolved.items():
        if typ != L.kTypeValue or not value:
            continue
        if not any(nd in key for nd in _AVATAR_NEEDLES):
            continue
        for m in _SPEC_INDEX_RE.finditer(value):
            idx = int(m.group(3))
            if 0 <= idx <= 255:
                name = m.group(2).decode("ascii", "replace")
                if name not in sheets or seq > sheets[name][0]:
                    sheets[name] = (seq, {"kind": "sheet", "index": idx})
        for m in _SPEC_IMAGE_RE.finditer(value):
            name = m.group(2).decode("ascii", "replace")
            if name not in customs or seq > customs[name][0]:
                customs[name] = (seq, {"kind": "custom", "image": m.group(3).decode("utf-8", "replace")})
    out = {}
    for name in set(sheets) | set(customs):
        if name in customs:
            out[name] = customs[name][1]  # custom > sheet
        else:
            out[name] = sheets[name][1]
    return out


def _status(name, specs, resolved):
    if name in specs:
        return "FOUND"
    # does the profile appear at all (color-only / no committed selection)?
    appears = False
    corrupt = False
    unsupported = False
    for key, (value, seq, typ) in resolved.items():
        if typ != L.kTypeValue or not value:
            continue
        if not any(nd in key for nd in _AVATAR_NEEDLES):
            continue
        if name.encode() in value:
            appears = True
            if b'"image"' in value and b'"index"' not in value:
                # has an image key but no supported image -> unsupported
                unsupported = True
    if unsupported:
        return "UNSUPPORTED_ENCODING"
    if appears:
        return "NO_COMMITTED_SELECTION"
    return "NO_COMMITTED_SELECTION"


def _report(ldb: Path):
    resolved, stats = L.read_db_records(ldb)
    specs = _extract(resolved)
    print("== App avatar extraction report (READ-ONLY) ==")
    print(f"ldb: {ldb}")
    print(f"resolved logical keys: {len(resolved)}")
    print()
    hdr = f"{'profile_id':24s} {'custom':>12s} {'sheet':>8s} {'source':>8s} {'seq':>8s}  status"
    print(hdr)
    print("-" * len(hdr))
    all_profiles = set(specs) | set(_profile_names(resolved))
    for name in sorted(all_profiles):
        spec = specs.get(name)
        custom = ""
        sheet = ""
        if spec:
            if spec["kind"] == "custom":
                custom = f"yes({len(spec['image'])}b)"
                sheet = "-"
                source = "custom"
            else:
                custom = "-"
                sheet = str(spec["index"])
                source = "sheet"
            seq = next((s for n, (s, sp) in _extract_seq(resolved).items() if n == name), 0)
        else:
            source = "-"
            seq = 0
        status = _status(name, specs, resolved)
        print(f"{name:24s} {custom:>12s} {sheet:>8s} {source:>8s} {seq:>8d}  {status}")
    print()
    print("== Read statistics =")
    for k in sorted(stats):
        print(f"  {k}: {stats[k]}")
    # manifest path vs recovery scan (#2): on-disk .ldb in the MANIFEST active
    # set vs only visible via the recovery scan (not deleted).
    try:
        minfo = L.read_manifest(ldb)
        active_nums = set(int(n) for n in (minfo.get("active") or {}).keys())
        on_disk = {int(p.stem.split(".")[-1]) for p in ldb.glob("*.ldb")
                   if p.stem.split(".")[-1].isdigit()}
        deleted = set(int(n) for n in (minfo.get("deleted") or []))
        recovery_extras = on_disk - active_nums - deleted
        print(f"  manifest path: active={len(active_nums)} on_disk={len(on_disk)} "
              f"deleted={len(deleted)} recovery_extras={len(recovery_extras)} "
              f"({'manifest sufficient' if not recovery_extras else 'recovery scan used'})")
    except Exception as e:  # noqa: BLE001
        print(f"  manifest path: ERROR ({e})")
    print()
    sheets_recovered = sorted({sp["index"] for sp in specs.values() if sp["kind"] == "sheet"})
    print("sheet indices recovered:", sheets_recovered or "NONE")
    no_committed = sorted(n for n in all_profiles if n not in specs)
    print("profiles with NO committed selection (fallback):", no_committed or "NONE")


def _extract_seq(resolved):
    out = {}
    for key, (value, seq, typ) in resolved.items():
        if typ != L.kTypeValue or not value:
            continue
        if not any(nd in key for nd in _AVATAR_NEEDLES):
            continue
        for m in _SPEC_INDEX_RE.finditer(value):
            idx = int(m.group(3))
            if 0 <= idx <= 255:
                n = m.group(2).decode("ascii", "replace")
                if n not in out or seq > out[n][0]:
                    out[n] = (seq, {"kind": "sheet", "index": idx})
        for m in _SPEC_IMAGE_RE.finditer(value):
            n = m.group(2).decode("ascii", "replace")
            if n not in out or seq > out[n][0]:
                out[n] = (seq, {"kind": "custom", "image": m.group(3).decode("utf-8", "replace")})
    return out


def _profile_names(resolved):
    names = set()
    for key, (value, seq, typ) in resolved.items():
        if typ != L.kTypeValue or not value:
            continue
        if not any(nd in key for nd in _AVATAR_NEEDLES):
            continue
        for m in _SPEC_INDEX_RE.finditer(value) or _SPEC_IMAGE_RE.finditer(value):
            names.add(m.group(2).decode("ascii", "replace"))
    return names


def _preview_sheet(profile_tile: str):
    if ":" not in profile_tile:
        print("usage: --preview-sheet <profile>:<tile_index>", file=sys.stderr)
        return 2
    _profile, idx_s = profile_tile.rsplit(":", 1)
    idx = int(idx_s)
    if not (0 <= idx <= 255):
        print("tile index must be 0..255", file=sys.stderr)
        return 2
    avifs = sorted(SHEET_DIR.glob("agent-avatars-sheet-*.avif"))
    if not avifs:
        print(f"No agent-avatars-sheet-*.avif in {SHEET_DIR}", file=sys.stderr)
        return 2
    avif = avifs[0]
    row, col = divmod(idx, 16)
    out = Path(tempfile.gettempdir()) / f"avatar-tile-{profile_tile.replace(':','-')}.png"
    crop = f"crop={TILE}:{TILE}:{col*TILE}:{row*TILE}"
    print(f"sheet: {avif}")
    print(f"tile {idx} (row={row} col={col}) -> {out}")
    r = subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(avif),
                        "-vf", crop, str(out)], capture_output=True, text=True)
    if r.returncode != 0 or not out.exists():
        print("ffmpeg crop failed:", r.stderr[:300], file=sys.stderr)
        return 1
    # verify: exists, 160x160, non-empty, decodable
    size = out.stat().st_size
    pr = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0",
                         "-show_entries", "stream=width,height", "-of", "csv=p=0", str(out)],
                        capture_output=True, text=True)
    dims = pr.stdout.strip()
    dr = subprocess.run(["ffmpeg", "-v", "error", "-i", str(out), "-f", "null", "-"],
                        capture_output=True, text=True)
    ok_dims = dims == f"{TILE},{TILE}"
    ok_decode = dr.returncode == 0
    print(f"  bytes: {size}")
    print(f"  dimensions: {dims} (expect {TILE}x{TILE}) -> {'OK' if ok_dims else 'MISMATCH'}")
    print(f"  decodes cleanly: {'YES' if ok_decode else 'NO'}")
    print(f"  non-empty: {'YES' if size > 0 else 'NO'}")
    if ok_dims and ok_decode and size > 0:
        print(f"RESULT: OK — tile {idx} verified (saved to {out}, no profile file touched)")
        return 0
    print("RESULT: FAIL", file=sys.stderr)
    return 1


def main(argv=None):
    ap = argparse.ArgumentParser(description="Read-only app avatar extraction diagnostic")
    ap.add_argument("--report", action="store_true", help="per-profile table + read stats")
    ap.add_argument("--preview-sheet", metavar="PROFILE:TILE", help="crop+verify a sheet tile to a temp png")
    ap.add_argument("--db", default=str(DEFAULT_LDB), help="leveldb dir (default: Hermes Local Storage)")
    args = ap.parse_args(argv)
    ldb = Path(args.db)
    if not ldb.is_dir():
        print(f"leveldb dir not found: {ldb}", file=sys.stderr)
        return 2
    if args.preview_sheet:
        return _preview_sheet(args.preview_sheet)
    if args.report:
        _report(ldb)
        return 0
    ap.print_help()
    return 2


if __name__ == "__main__":
    raise SystemExit(main())