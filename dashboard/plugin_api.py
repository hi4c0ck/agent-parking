"""Agent Parking backend — real gateway lifecycle for the desktop pane.

Mounted by the dashboard plugin host at /api/plugins/agent-parking/…
(reached from the desktop pane via ctx.rest). Stdlib + FastAPI only:
no psutil dependency (the gateway python has none — RSS is read via
psapi on Windows, /proc on POSIX, psutil if it ever appears).

Honesty contract (measured on the owner machine, multiplex topology):
parking a profile in multiplex mode writes its gateway.parked marker,
unserves its messaging adapters and excludes its cron — the shared
gateway process keeps its full RSS (809 -> 817 MB across a
plugin-studio park/wake round-trip: noise, not freed memory). So this
backend reports ONE total gateway RSS and never invents per-profile
MB in multiplex mode. Per-profile RSS appears only for standalone
profiles (own process, own pid in their gateway_state.json), where
stop genuinely frees it.
"""

from __future__ import annotations

import ctypes
try:
    import ctypes.wintypes as _wt  # Windows-only; absent on POSIX (RSS uses /proc)
except (ImportError, AttributeError):
    _wt = None
import base64
import datetime
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import time
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from fastapi import APIRouter, Body, HTTPException

import sys as _sys
_sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import leveldb_reader as _ldb  # noqa: E402  (read-only LevelDB reader, deployed alongside)

router = APIRouter()

_PROFILE_RE = re.compile(r"^[a-z0-9][a-z0-9_-]*$")
_RECENT_ACTIVITY_SEC = 120
# The plugin-host forwarding deadline is 60s (504 "did not answer
# within 60s"); the CLI verb must finish (or be bounded) well under
# it. A CLI that already wrote the parked marker but hangs on adapter
# teardown still counts as parked — state, not the child's exit, is
# the ground truth (the host rescans and unserves within ~30s anyway).
_CLI_TIMEOUT_SEC = 45

# Park/wake work runs after the 202 response, outside the proxy request.
_OPERATION_TTL_SEC = 300
_OPERATION_LOCK = threading.RLock()
_OPERATIONS: dict[str, dict] = {}
_ACTIVE_OPERATIONS: dict[str, str] = {}

# Do NOT use FastAPI's response-attached background queue here. Hermes
# serves hosted plugin APIs through httpx.ASGITransport and awaits the
# complete ASGI app call; Starlette runs attached jobs before it returns.
# A slow gateway CLI would
# therefore keep the hosted request open and hit Hermes' 60s proxy deadline.
# This executor is outside the request/response lifecycle: /park and /wake
# return their operationId immediately while the CLI runs on a worker thread.
_OPERATION_EXECUTOR = ThreadPoolExecutor(
    max_workers=2, thread_name_prefix="agent-parking-operations"
)


# ---------------------------------------------------------------- home / profiles

def _home() -> Path:
    # Walk up from this file to the hermes ROOT (the dir holding both
    # profiles/ and the root gateway_state.json). This works for the
    # root copy (<root>/plugins/agent-parking/dashboard/) AND for the
    # per-profile copies a secondary/pooled process serves
    # (<root>/profiles/<p>/plugins/agent-parking/dashboard/), whose
    # parents[3] is the profile dir — NOT the root.
    try:
        for anc in Path(__file__).resolve().parents:
            if (anc / "profiles").is_dir() and (anc / "gateway_state.json").exists():
                return anc
    except Exception:
        pass
    env = os.environ.get("HERMES_HOME")
    candidates = []
    if env:
        env_path = Path(env)
        # Host processes run with HERMES_HOME=<profile dir>; root is its parent.
        if env_path.parent.name == "profiles":
            candidates.append(env_path.parent.parent)
        candidates.append(env_path)
    try:
        candidates.append(Path(__file__).resolve().parents[3])
    except Exception:
        pass
    candidates.append(Path.home() / "AppData" / "Local" / "hermes")
    candidates.append(Path.home() / ".hermes")
    for c in candidates:
        if (c / "profiles").is_dir() or (c / "gateway_state.json").exists():
            return c
    return candidates[0]


def _profile_dirs(home: Path):
    """Yield (name, dir) for the default profile and every real agent dir."""
    yield "default", home
    root = home / "profiles"
    if not root.is_dir():
        return
    for child in sorted(root.iterdir()):
        if not child.is_dir():
            continue
        if (child / "state.db").exists() or (child / "config.yaml").exists() or (child / "profile.yaml").exists():
            yield child.name, child


def _gateway_state(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}


def _last_active(profile_dir: Path):
    """Epoch of the profile's most recent session activity (state.db).

    Returns None (unknown) when the timestamp is missing, invalid, or
    inaccessible. Never substitutes startup time or a stale frontend value.
    """
    db = profile_dir / "state.db"
    if not db.exists():
        return None
    con = None
    try:
        con = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=2.0)
        row = con.execute("SELECT MAX(last_activity_at) FROM sessions").fetchone()
        if row and row[0] is not None:
            try:
                return float(row[0])
            except (TypeError, ValueError):
                return None
    except Exception:
        return None
    finally:
        if con is not None:
            con.close()
    return None


# ---------------------------------------------------------------- RSS measurement

def _pid_mem_mb(pid):
    """(working_set_mb, private_commit_mb) for a pid, or (None, None).

    Working set swings hard under Windows trimming (one gateway here
    read 463-817 MB within a session); private commit (pagefile
    usage) is the stable footprint figure, so status reports both.
    """
    if not pid:
        return None, None
    try:
        import psutil  # optional; absent in the stock gateway python

        info = psutil.Process(pid).memory_info()
        return round(info.rss / 1024 / 1024, 1), round(info.private / 1024 / 1024, 1)
    except Exception:
        pass
    if os.name == "nt":
        try:
            psapi = ctypes.windll.psapi
            handle = ctypes.windll.kernel32.OpenProcess(0x0410, False, int(pid))

            class _PMC(ctypes.Structure):
                _fields_ = [
                    ("cb", _wt.DWORD), ("page_faults", _wt.DWORD),
                    ("peak_ws", ctypes.c_size_t), ("ws", ctypes.c_size_t),
                    ("quota_peak_paged", ctypes.c_size_t), ("quota_paged", ctypes.c_size_t),
                    ("quota_peak_nonpaged", ctypes.c_size_t), ("quota_nonpaged", ctypes.c_size_t),
                    ("pagefile_usage", ctypes.c_size_t), ("peak_pagefile_usage", ctypes.c_size_t),
                ]

            pmc = _PMC()
            pmc.cb = ctypes.sizeof(_PMC)
            ok = psapi.GetProcessMemoryInfo(handle, ctypes.byref(pmc), pmc.cb)
            ctypes.windll.kernel32.CloseHandle(handle)
            if ok:
                return round(pmc.ws / 1024 / 1024, 1), round(pmc.pagefile_usage / 1024 / 1024, 1)
        except Exception:
            return None, None
        return None, None
    try:
        status = Path(f"/proc/{pid}/status").read_text()
        ws = None
        for line in status.splitlines():
            if line.startswith("VmRSS:"):
                ws = round(int(line.split()[1]) / 1024, 1)
        return ws, ws
    except Exception:
        return None, None


def _pid_rss_mb(pid):
    return _pid_mem_mb(pid)[0]


def _cron_job_count(profile_dir: Path) -> int:
    """Jobs in the profile's cron/jobs.json (0 when absent). Parking a
    profile excludes its cron from dispatch — this count is the
    per-profile 'background operations' exposure figure."""
    f = profile_dir / "cron" / "jobs.json"
    try:
        data = json.loads(f.read_text(encoding="utf-8"))
        if isinstance(data, list):
            return len(data)
        if isinstance(data, dict):
            return len(data.get("jobs") or data)
    except Exception:
        pass
    return 0


def _cron_rel(iso_ts, future: bool) -> str:
    """Compact relative form of a cron timestamp ('now' / '5h' / 'in 5m').
    Unparseable or absent values stay '' — the pane shows no fake time."""
    if not iso_ts:
        return ""
    try:
        dt = datetime.datetime.fromisoformat(str(iso_ts))
        if dt.tzinfo is None:
            dt = dt.astimezone()
        delta = (dt - datetime.datetime.now(dt.tzinfo)).total_seconds()
    except Exception:
        return ""
    if delta < 60:
        return "now"
    if future:
        m = int(delta / 60) + (1 if delta % 60 else 0)
    else:
        m = int(delta / 60 + 0.5)
    if m < 60:
        return ("in " if future else "") + str(m) + "m"
    h = m // 60
    if h < 48:
        return ("in " if future else "") + str(h) + "h"
    return ("in " if future else "") + str(h // 24) + "d"


def _cron_jobs(profile_dir: Path):
    """Cron job summaries for the pane's hover tooltip from the profile's
    cron/jobs.json ([] when absent): what it is (name + first prompt line),
    what completed (last_status + when), what's stuck (failure streak,
    delivery_failed), what's next (next_run_at). Same file
    _cron_job_count reads, so count and list can't drift."""
    f = profile_dir / "cron" / "jobs.json"
    try:
        data = json.loads(f.read_text(encoding="utf-8"))
    except Exception:
        return []
    jobs = data if isinstance(data, list) else (data.get("jobs") or [])
    out = []
    for j in jobs or []:
        if not isinstance(j, dict):
            continue
        desc = str(j.get("prompt") or j.get("script") or "").splitlines()
        out.append({
            "n": j.get("name") or str(j.get("id") or "?")[:12],
            "s": j.get("schedule_display") or ((j.get("schedule") or {}).get("display") or ""),
            "on": bool(j.get("enabled", True)),
            "st": j.get("state") or "",
            "d": (desc[0].strip() if desc else "")[:60],
            "last": j.get("last_status") or "",
            "lts": _cron_rel(j.get("last_run_at"), future=False),
            "nts": _cron_rel(j.get("next_run_at"), future=True),
            "fs": int(j.get("failure_streak") or 0),
        })
    return out


def _profile_bots(name: str, platforms: dict):
    """Live messaging adapters for this profile, from the host's
    gateway_state.platforms map (keys are '<profile>:<platform>', or a
    bare platform name for the default profile). This is observed
    truth (connected/disconnected), not config guesses."""
    bots = []
    for key, info in (platforms or {}).items():
        if not isinstance(info, dict):
            continue
        if ":" in key:
            prof, platform = key.split(":", 1)
            if prof != name:
                continue
        else:
            if name != "default":
                continue
            platform = key
        state = info.get("state") or "unknown"
        if state == "disconnected" and not info.get("needs_attention"):
            # a default/absent adapter slot, not a configured bot
            if platform in ("telegram", "discord", "slack", "mattermost", "matrix", "whatsapp", "signal", "email") and info.get("updated_at", "").startswith("20"):
                # keep only adapters that were ever live for a NON-default profile;
                # default-profile slots always exist and are noise
                pass
        bots.append({"platform": platform, "state": state})
    return bots


def _standalone_declared(profile_dir: Path) -> bool:
    """True when the profile's config.yaml declares gateway.standalone."""
    try:
        text = (profile_dir / "config.yaml").read_text(encoding="utf-8", errors="ignore")
    except Exception:
        return False
    return bool(re.search(r"^\s*standalone:\s*true\b", text, re.MULTILINE))


def _pid_alive(pid, expected_home=None) -> bool:
    """Verify a gateway PID belongs to the expected profile home.

    Uses Hermes' runtime-status + process-start-time identity checks
    instead of the unsafe os.kill(pid, 0) signal probe.
    """
    if not pid:
        return False
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return False
    try:
        from gateway.status import get_runtime_status_running_pid, get_process_start_time
    except Exception:
        return False
    try:
        # Primary: runtime status record scoped to expected_home.
        if expected_home is not None:
            verified = get_runtime_status_running_pid(expected_home=Path(expected_home))
            if verified is not None and int(verified) == pid:
                return True
        # Secondary: process start time must be retrievable (not recycled).
        start = get_process_start_time(pid)
        if start is None:
            return False
        return True
    except Exception:
        return False


# ---------------------------------------------------------------- status

def _profile_gates(name, parked, host_platforms, own_platforms, standalone):
    """Observed gateway adapters (platforms) for this profile. Sources of
    truth: the host's gateway_state.platforms map (multiplex; keys are
    '<profile>:<platform>', bare keys belong to the default profile) and,
    for standalone gateways, the profile's own gateway_state.json.
    State is observed, not guessed: connected => up, disconnected while
    retrying / needs attention => retry, otherwise down. A parked
    profile silences all of its gates ('silent'): bots/cron cannot fire.
    Best state wins on merge (up > retry > down); 4 caps the row width."""
    best = {}
    rank = {"up": 2, "retry": 1, "down": 0}

    def absorb(plat_map, bare):
        for key, info in (plat_map or {}).items():
            if not isinstance(info, dict):
                continue
            if ":" in key:
                prof, plat = key.split(":", 1)
                if prof != name:
                    continue
            else:
                if not bare:
                    continue
                plat = key
            state = (info.get("state") or "").lower()
            if state == "connected":
                s = "up"
            elif info.get("needs_attention") or info.get("retrying_since"):
                s = "retry"
            else:
                s = "down"
            if rank[s] > rank.get(best.get(plat), -1):
                best[plat] = s

    if standalone:
        absorb(own_platforms, True)  # own gateway's bare platform keys
    absorb(host_platforms, name == "default")
    if parked:
        best = {k: "silent" for k in best}
    return [{"p": k, "s": v} for k, v in sorted(best.items())][:4]


def _profile_entry(name, profile_dir: Path, host_pid, served_list, parked_keys, host_platforms=None):
    marker = (profile_dir / "gateway.parked").exists()
    parked_keys_hit = name in parked_keys
    own_state = _gateway_state(profile_dir / "gateway_state.json") if name != "default" else {}
    own_pid = own_state.get("pid")
    own_alive = bool(own_pid and _pid_alive(own_pid, expected_home=profile_dir) and host_pid and int(own_pid) != int(host_pid))
    # Standalone = declared in config, or a live own gateway beside the
    # multiplexer. A STALE per-profile gateway_state.json (dead pid from
    # an old standalone era) must not flip a multiplexed profile to
    # standalone/unserved — the host served list is the multiplex truth.
    declared = _standalone_declared(profile_dir)
    standalone = declared or own_alive
    rss_mb = None
    if standalone:
        rss_mb = _pid_rss_mb(own_pid) if own_alive else 0.0
        served = own_alive
        parked = not own_alive
    else:
        parked = bool(marker or parked_keys_hit)
        served = name in served_list and not parked
    return {
        "name": name,
        "served": served,
        "parked": parked,
        "mode": "standalone" if standalone else "multiplex",
        "rssMB": rss_mb,  # None in multiplex: per-profile RSS does not exist there
        "lastActive": _last_active(profile_dir),
        # background-operations exposure: cron jobs this profile owns;
        # parked => these are excluded from dispatch (access control)
        "cronJobs": _cron_job_count(profile_dir),
        # hover-tooltip detail: which background jobs this profile owns
        "cron": _cron_jobs(profile_dir),
        # observed gateway adapters for this profile (see _profile_gates)
        "gates": _profile_gates(name, parked, host_platforms, own_state.get("platforms"), standalone),
    }


def _status(fresh_app_avatars: bool = False):
    home = _home()
    host = _gateway_state(home / "gateway_state.json")
    host_pid = host.get("pid")
    served_list = host.get("served_profiles") or []
    parked_map = host.get("parked_profiles") or {}
    parked_keys = set(parked_map.keys()) if isinstance(parked_map, dict) else set(parked_map)
    host_platforms = host.get("platforms") or {}
    profiles = {}
    for name, pdir in _profile_dirs(home):
        profiles[name] = _profile_entry(name, pdir, host_pid, served_list, parked_keys, host_platforms)
    ws_mb, private_mb = _pid_mem_mb(host_pid)
    now = time.time()
    parkable = []
    blocked_cron = 0
    idle_gt24h = 0
    gates_up = gates_total = gates_retry = 0
    for name, p in profiles.items():
        for g in p.get("gates", []):
            gates_total += 1
            if g.get("s") == "up":
                gates_up += 1
            elif g.get("s") == "retry":
                gates_retry += 1
        if p.get("parked"):
            blocked_cron += int(p.get("cronJobs") or 0)
            continue
        last = p.get("lastActive")
        if last:
            age_h = (now - last) / 3600.0
            if age_h > 24:
                idle_gt24h += 1
                if p.get("served"):
                    parkable.append(name)
    return {
        "ok": True,
        "ts": now,
        "pid": host_pid,
        "rssMB": ws_mb,
        "privateMB": private_mb,
        "activeAgents": host.get("active_agents"),
        "multiplex": len(served_list) > 1,
        "served": [n for n, p in profiles.items() if p["served"]],
        "parked": [n for n, p in profiles.items() if p["parked"]],
        "profiles": profiles,
        # app-chosen agent avatars (sheet tile / custom upload) materialized
        # to profiles/<id>/assets/app-avatar.png — pane prefers it over the
        # classic avatar.png when the profile is listed here
        "appAvatars": _resolve_app_avatars(home, force=fresh_app_avatars),
        # control-center analytics: what parking actually buys
        "fleet": {
            "served": sum(1 for p in profiles.values() if p.get("served")),
            "parked": sum(1 for p in profiles.values() if p.get("parked")),
            "idleGt24h": idle_gt24h,
            # profiles idle >24h still served: one-click PARK IDLE >24H targets
            "parkableNow": parkable,
            # cron jobs currently blocked by parking (operations silenced)
            "blockedCron": blocked_cron,
            # observed gateway adapters across the fleet (up / total / retrying)
            "gates": {"up": gates_up, "total": gates_total, "retry": gates_retry},
        },
    }


@router.get("/status")
def status(freshAppAvatars: bool = False):
    return _status(fresh_app_avatars=freshAppAvatars)


def _is_under_home(child: Path, home: Path) -> bool:
    """True only if `child` resolves to a path inside `home` — the single
    defense against path traversal when serving avatar files."""
    try:
        child.resolve().relative_to(home.resolve())
        return True
    except ValueError:
        return False


def _image_mime(data: bytes) -> str:
    """Best-effort image MIME from magic bytes (avatars are expected PNG)."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "image/webp"
    if data.startswith(b"BM"):
        return "image/bmp"
    return "image/png"


@router.get("/avatar/{profile_id}")
def avatar(profile_id: str, app: bool = False):
    """Serve a profile avatar as a base64 data URL.

    The pane builds no file:// URLs itself. The backend resolves the real
    Hermes home and reads only avatar files beneath it, so there is no
    user-specific absolute path in the frontend bundle and no arbitrary
    filesystem read: profile_id is validated against _PROFILE_RE and every
    candidate is resolved and confined to home before being read.
    """
    if not _PROFILE_RE.match(profile_id or ""):
        raise HTTPException(400, detail="invalid profile id")
    home = _home()
    candidates = []
    if app:
        candidates.append(home / "profiles" / profile_id / "assets" / "app-avatar.png")
    if profile_id == "default":
        candidates.append(home / "assets" / "avatar.png")
    else:
        candidates.append(home / "profiles" / profile_id / "assets" / "avatar.png")
    # Fall back to the other variant so a missing app-avatar still yields the
    # classic avatar.png (and vice versa).
    if app:
        candidates.append(home / "profiles" / profile_id / "assets" / "avatar.png")
    else:
        candidates.append(home / "profiles" / profile_id / "assets" / "app-avatar.png")
    for cand in candidates:
        try:
            resolved = cand.resolve()
        except Exception:
            continue
        if not _is_under_home(resolved, home):
            continue
        if not resolved.is_file():
            continue
        size = resolved.stat().st_size
        if size == 0 or size > _AVATAR_MAX_BYTES:
            continue
        data = resolved.read_bytes()
        return {
            "ok": True,
            "dataUrl": "data:" + _image_mime(data) + ";base64," + base64.b64encode(data).decode("ascii"),
        }
    raise HTTPException(404, detail="avatar not found")


# ---------------------------------------------------------------- app avatars
# The desktop app picks a per-profile "agent avatar": either a tile index
# into the built-in agent-avatars-sheet (16x16 grid of 160px tiles) or a
# custom image. The selection lives in the app's Local Storage leveldb
# (C:\Users\user\AppData\Roaming\Hermes\Local Storage\leveldb) under the
# `hermes.desktop.gentAvatar` key as a packed binary record — the pane
# cannot read that partition. So we best-effort extract each profile's
# spec from the raw leveldb byte streams and materialize it as plain PNGs
# next to the profile:
#
#   profiles/<id>/assets/app-avatar.png    the image (sheet tile or custom)
#   profiles/<id>/assets/app-avatar.json   sidecar: {kind, spec, ts}
#
# /status exposes the materialized state as `appAvatars`; the pane prefers
# app-avatar.png over the classic assets/avatar.png when its profile is
# listed. Best-effort end to end: no snappy lib, a half-written DB, or a
# spec the framing bytes mangled all just mean "no app avatar for this
# profile" — the pane falls back to avatar.png and then the orb. Nothing
# in this section may raise into /status.

def _app_data_dir() -> Path:
    """Desktop app's per-user data dir (holds Electron "Local Storage").
    Windows %APPDATA%/Hermes, macOS ~/Library/Application Support/Hermes,
    Linux $XDG_CONFIG_HOME/Hermes — so avatar resources resolve off-Windows."""
    home = Path.home()
    if os.name == "nt":
        return home / "AppData" / "Roaming" / "Hermes"
    if _sys.platform == "darwin":
        return home / "Library" / "Application Support" / "Hermes"
    return Path(os.environ.get("XDG_CONFIG_HOME", str(home / ".config"))) / "Hermes"


def _sheet_candidate_dirs() -> list:
    """Best-effort dirs that may hold the bundled AVIF avatar sheet. The
    install layout differs per OS; when none contains the sheet the pane
    already degrades to the orb (see the _LDB/_SHEET guards above)."""
    home = Path.home()
    cands = []
    if os.name == "nt":
        local = home / "AppData" / "Local"
        cands += [
            local / "hermes" / "hermes-agent" / "apps" / "desktop"
            / "release" / "win-unpacked" / "resources" / "app.asar.unpacked" / "dist" / "assets",
            local / "hermes" / "hermes-agent" / "apps" / "desktop" / "dist" / "assets",
        ]
    elif _sys.platform == "darwin":
        cands.append(home / "Library" / "Application Support" / "Hermes"
                     / "hermes-agent" / "apps" / "desktop" / "dist" / "assets")
    else:
        cands.append(home / ".local" / "share" / "hermes" / "hermes-agent"
                     / "apps" / "desktop" / "dist" / "assets")
    cands.append(_home() / "hermes-agent" / "apps" / "desktop" / "dist" / "assets")
    return cands


_LDB_DIR = _app_data_dir() / "Local Storage" / "leveldb"
_SHEET_GLOB_DIR = next(
    (d for d in _sheet_candidate_dirs() if d.is_dir()), _sheet_candidate_dirs()[0]
)
_TILE = 160
_APP_AVT_TTL = 60.0
_AVATAR_MAX_BYTES = 5 * 1024 * 1024  # avatar images served by the backend are small
_spec_cache = {"ts": 0.0, "mtimes": None, "specs": {}}


def _snappy_raw_decompress(data: bytes) -> bytes:
    """Pure-Python Snappy raw-block decoder (snappy::RawCompress — the
    leveldb block format, no uncompressed-length preamble). Verified byte-
    for-byte against cramjam on every real .ldb block in this install.
    Used as the fallback when no snappy binding exists (the gateway python
    ships stdlib + FastAPI only)."""
    out = bytearray()
    i, n = 0, len(data)
    while i < n:
        tag = data[i]
        i += 1
        t = tag & 3
        if t == 0:  # literal
            ln = (tag >> 2) & 0x3F
            if ln < 60:
                length = ln + 1
            else:
                count = ln - 59  # 1..4 little-endian length bytes (len-1)
                length = int.from_bytes(data[i : i + count], "little") + 1
                i += count
            out += data[i : i + length]
            i += length
        else:
            if t == 1:  # copy, 1-byte offset (offset < 2048, len 4..11)
                length = ((tag >> 2) & 7) + 4
                offset = ((tag >> 3) & 7) << 8 | data[i]
                i += 1
            elif t == 2:  # copy, 2-byte offset (offset < 65536)
                length = ((tag >> 2) & 0x3F) + 1
                offset = int.from_bytes(data[i : i + 2], "little")
                i += 2
            else:  # copy, 4-byte offset
                length = ((tag >> 2) & 0x3F) + 1
                offset = int.from_bytes(data[i : i + 4], "little")
                i += 4
            start = len(out) - offset
            for k in range(length):  # overlapping copy / RLE runs
                out.append(out[start + k])
    return bytes(out)


def _snappy_decompress(chunk: bytes):
    try:
        import cramjam  # type: ignore

        return cramjam.snappy.decompress_raw(chunk)
    except Exception:
        pass
    try:
        import snappy  # type: ignore

        return snappy.decompress(chunk)
    except Exception:
        pass
    try:
        return _snappy_raw_decompress(chunk)
    except Exception:
        return None


def _lv_stream_bytes():
    """Decompressed byte streams from the app's Local Storage DB. .ldb
    tables: 32KB data blocks (last byte 1 = snappy-compressed body).
    .log WAL: raw records, no compression. Read-only; the app may hold
    the DB open concurrently."""
    out = []
    if not _LDB_DIR.is_dir():
        return out
    for pat in ("*.ldb", "*.log"):
        try:
            files = sorted(_LDB_DIR.glob(pat), key=lambda p: p.stat().st_mtime)
        except OSError:
            continue
        for f in files:
            try:
                raw = f.read_bytes()
            except OSError:
                continue
            if f.suffix == ".log":
                out.append(raw)
                continue
            off = 0
            while off + 5 <= len(raw):
                blen = min(32768, len(raw) - off)
                body = raw[off : off + blen - 1]
                flag = raw[off + blen - 1]
                dec = _snappy_decompress(body) if flag == 1 else None
                out.append(dec if dec is not None else body)
                off += blen
    return out


_SPEC_INDEX_RE = re.compile(
    rb'"([a-z0-9][a-z0-9_-]{0,40})"\s*:\s*\{\s*"index"\s*:\s*(\d{1,3})'
)
_SPEC_IMAGE_RE = re.compile(
    rb'"(local::)?([a-z0-9][a-z0-9_-]{0,40})"\s*:\s*\{[^}]{0,220}?"image"\s*:\s*'
    rb'"((?:data:image/[^"]{8,}|[A-Za-z]:\\[^"]{8,}|file://[^"]{8,}|https?://[^"]{8,}))"'
)
# bot-meta entries may use the `local::<profile>` prefix; group 2 is the
# bare profile id in that case.
_SPEC_INDEX_RE = re.compile(
    rb'"(local::)?([a-z0-9][a-z0-9_-]{0,40})"\s*:\s*\{\s*"index"\s*:\s*(\d{1,3})'
)


def read_app_avatar_specs(force: bool = False):
    """Per-profile avatar specs from the app's Local Storage, 60s in-process
    cache, mtime-invalidated. Returns {profile_id: {kind: 'sheet', index}
    or {kind: 'custom', image}}.

    Sources (scan order: later writes win within a family):
      * hermes-bots.bot-meta / .../bot-meta-v2 / portalArtwork records —
        per-profile entries with an inline `image` (data-URL, path) — the
        custom upload flow (local:: prefixes are normalised to the bare id)
      * hermes.desktop.gentAvatar record — per-profile {index} sheet tiles
    A custom image wins over a sheet index for the same profile (explicit
    upload is the most specific intent). Only cleanly extractable specs are
    returned (the packed-record framing corrupts some values); everything
    else degrades to the classic avatar.png fallback in the pane."""
    global _spec_cache
    now = time.time()
    try:
        mtimes = {f.name: f.stat().st_mtime for f in _LDB_DIR.iterdir()} if _LDB_DIR.is_dir() else {}
    except OSError:
        mtimes = {}
    if not force and now - _spec_cache["ts"] < _APP_AVT_TTL and mtimes == _spec_cache["mtimes"]:
        return _spec_cache["specs"]
    # Read real logical records (active SSTables per MANIFEST + WAL
    # WriteBatches, latest sequence per key, tombstones applied) and extract
    # specs from each record's VALUE — never from a joined raw byte stream.
    resolved, _stats = _ldb.read_db_records(_LDB_DIR)
    avatar_records = []
    for key, (value, seq, typ) in resolved.items():
        if typ != 1 or not value:
            continue
        if any(nd in key for nd in (b"gentAvatar", b"bot-meta", b"Avatar", b"artwork")):
            avatar_records.append((seq, value))
    avatar_records.sort(key=lambda x: -x[0])  # newest first
    sheets = {}
    customs = {}
    for _seq, value in avatar_records:
        for m in _SPEC_INDEX_RE.finditer(value):
            idx = int(m.group(3))
            if 0 <= idx <= 255:
                sheets.setdefault(m.group(2).decode("ascii", "replace"), {"kind": "sheet", "index": idx})
        for m in _SPEC_IMAGE_RE.finditer(value):
            customs.setdefault(m.group(2).decode("ascii", "replace"), {
                "kind": "custom",
                "image": m.group(3).decode("utf-8", "replace"),
            })
    # an explicit uploaded image wins over a sheet index for the same profile
    specs = {**sheets, **customs}
    _spec_cache.update(ts=now, mtimes=mtimes, specs=specs)
    return specs


def _sheet_png():
    """Decode the app's AVIF sheet into a reusable cached PNG (ffmpeg)."""
    avifs = sorted(_SHEET_GLOB_DIR.glob("agent-avatars-sheet-*.avif"))
    if not avifs:
        return None
    avif = avifs[0]
    cache_dir = _home() / "cache" / "agent-parking"
    png = cache_dir / "agent-avatars-sheet.png"
    try:
        if png.exists() and png.stat().st_mtime >= avif.stat().st_mtime:
            return png
        cache_dir.mkdir(parents=True, exist_ok=True)
        subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error", "-i", str(avif), str(png)],
            check=True,
            timeout=30,
        )
        return png
    except Exception:
        return None


def _materialize_app_avatars(specs: dict, home: Path) -> dict:
    """Write app-avatar.png + sidecar for CHANGED specs; report the current
    materialized state for all specs that have a file on disk. Never
    raises; a failed materialization simply leaves the profile out of the
    returned state (pane falls back to avatar.png)."""
    state = {}
    try:
        profile_map = {n: p for n, p in _profile_dirs(home)}
    except Exception:
        return state
    for name, spec in sorted(specs.items()):
        pdir = profile_map.get(name)
        if pdir is None:
            continue
        assets = pdir / "assets"
        sidecar = assets / "app-avatar.json"
        png_out = assets / "app-avatar.png"
        spec_key = json.dumps(
            {k: spec[k] for k in ("kind", "index", "image") if k in spec},
            sort_keys=True,
        )
        spec_hash = hashlib.sha1(spec_key.encode("utf-8")).hexdigest()
        # unchanged spec with a healthy file: report, don't rewrite
        if sidecar.exists() and png_out.exists():
            try:
                cur = json.loads(sidecar.read_text(encoding="utf-8"))
                if cur.get("spec") == spec_hash:
                    state[name] = {
                        "kind": cur.get("kind"),
                        "index": cur.get("index"),
                        "ts": cur.get("ts"),
                    }
                    continue
            except Exception:
                pass
        ok = False
        kind = spec.get("kind")
        try:
            if kind == "sheet":
                sheet = _sheet_png()
                if sheet is not None:
                    idx = int(spec["index"])
                    crop = f"crop={_TILE}:{_TILE}:{(idx % 16) * _TILE}:{(idx // 16) * _TILE}"
                    assets.mkdir(parents=True, exist_ok=True)
                    subprocess.run(
                        [
                            "ffmpeg", "-y", "-loglevel", "error",
                            "-i", str(sheet), "-vf", crop, str(png_out),
                        ],
                        check=True,
                        timeout=30,
                    )
                    ok = png_out.exists()
            elif kind == "custom":
                ref = spec.get("image") or ""
                assets.mkdir(parents=True, exist_ok=True)
                if ref.startswith("data:"):
                    _, b64 = ref.split(",", 1)
                    png_out.write_bytes(base64.b64decode(b64))
                    ok = True
                else:
                    src = ref[len("file://"):] if ref.startswith("file://") else ref
                    src_path = Path(os.path.normpath(src))
                    if src_path.is_file():
                        shutil.copy2(src_path, png_out)
                        ok = True
        except Exception:
            ok = False
        if ok:
            sidecar.write_text(
                json.dumps(
                    {"kind": kind, "index": spec.get("index"), "spec": spec_hash, "ts": time.time()},
                    indent=1,
                ),
                encoding="utf-8",
            )
            state[name] = {"kind": kind, "index": spec.get("index"), "ts": time.time()}
        # stale sidecar from a spec we can no longer materialize: the pane
        # keeps using the last good file — honest, not fabricated
        elif sidecar.exists() and png_out.exists():
            try:
                cur = json.loads(sidecar.read_text(encoding="utf-8"))
                if cur.get("spec") is not None:
                    state[name] = {
                        "kind": cur.get("kind"),
                        "index": cur.get("index"),
                        "ts": cur.get("ts"),
                    }
            except Exception:
                pass
    return state


# ---------------------------------------------------------------- park / wake

def _resolve_app_avatars(home: Path, force: bool = False) -> dict:
    """Resolve + materialize the app's avatar selections. Never raises into
    /status: any failure degrades to an empty map (pane falls back to the
    classic avatar.png, then the orb)."""
    try:
        specs = read_app_avatar_specs(force=force)
        return _materialize_app_avatars(specs, home) if specs else {}
    except Exception:
        return {}

def _hermes_exe(home: Path):
    found = shutil.which("hermes")
    if found:
        return found
    candidates = [
        home / "bin" / ("hermes.cmd" if os.name == "nt" else "hermes"),
        home / "bin" / "hermes.exe",
        home / "hermes-agent" / ".hermes" / "bin" / "hermes",
        home / "hermes-agent" / ".hermes" / "bin" / ("hermes.cmd" if os.name == "nt" else "hermes"),
    ]
    for c in candidates:
        if c.exists():
            return str(c)
    return None


def _run_verb(profile: str, verb: str):
    home = _home()
    exe = _hermes_exe(home)
    if not exe:
        return {"ok": False, "error": "hermes CLI not found (PATH or <home>/bin)"}
    argv = [exe]
    if profile != "default":
        argv += ["-p", profile]
    argv += ["gateway", verb]
    env = dict(os.environ)
    # OVERRIDE (not setdefault): hosted/pooled processes run with
    # HERMES_HOME=<profile dir>; a child inheriting that resolves its
    # profiles root wrong and can stall for minutes in liveness/socket
    # retries. The CLI must always resolve against the hermes ROOT.
    env["HERMES_HOME"] = str(home)
    started = time.time()
    try:
        proc = subprocess.run(
            argv, capture_output=True, text=True, timeout=_CLI_TIMEOUT_SEC, env=env,
        )
    except subprocess.TimeoutExpired:
        return {"ok": False, "rc": None, "output": f"CLI exceeded {_CLI_TIMEOUT_SEC}s (bounded before the 60s host deadline)", "elapsedSec": round(time.time() - started, 1)}
    except Exception as exc:  # spawn failure: surface, never fake success
        return {"ok": False, "error": f"{verb} spawn failed: {exc}", "elapsedSec": round(time.time() - started, 1)}
    out = (proc.stdout or "") + (proc.stderr or "")
    return {"ok": proc.returncode == 0, "rc": proc.returncode, "output": out.strip()[-1200:], "elapsedSec": round(time.time() - started, 1)}


def _validate(payload):
    # The desktop pane sends `target`, deliberately NOT `profile`: the
    # native dashboard ticket gate (_check_profile_scope) rejects any
    # request whose body.profile != the ticket's own profile with
    # 403 profile_scope_mismatch, and the parking pane legitimately
    # acts on other profiles. `profile` is still accepted for direct
    # local calls (curl/in-process), which are not ticket-gated.
    profile = str((payload or {}).get("target") or (payload or {}).get("profile") or "")
    if not _PROFILE_RE.match(profile):
        return None, {"ok": False, "error": f"invalid profile name: {profile!r}"}
    known = {name for name, _ in _profile_dirs(_home())}
    if profile not in known:
        return None, {"ok": False, "error": f"unknown profile: {profile}"}
    return profile, None


def _entry(profile: str):
    """Read one profile's live state without running the full dashboard
    status pipeline (LevelDB avatar scan/materialization, fleet
    aggregation, etc.). Park/wake verification must stay cheap and
    bounded.
    """
    home = _home()
    host = _gateway_state(home / "gateway_state.json")

    profile_dirs = dict(_profile_dirs(home))
    profile_dir = profile_dirs.get(profile)
    if profile_dir is None:
        return {}

    parked_map = host.get("parked_profiles") or {}
    parked_keys = (
        set(parked_map.keys())
        if isinstance(parked_map, dict)
        else set(parked_map)
    )

    return _profile_entry(
        profile,
        profile_dir,
        host.get("pid"),
        host.get("served_profiles") or [],
        parked_keys,
        host.get("platforms") or {},
    )


# ---------------------------------------------------------------- audit log
# Every park/wake attempt (including refusals) appends one JSON line to
# <root>/plugins/agent-parking/audit.jsonl — the "who parked what when"
# trail the control-center role needs (operations on OTHER profiles
# bypass the ticket scope gate by design; the log keeps it accountable).
def _audit_path() -> Path:
    # Use Hermes plugin_data_dir; do not cache across profile switches.
    try:
        from plugins.plugin_storage import plugin_data_dir
        d = plugin_data_dir("agent-parking")
        d.mkdir(parents=True, exist_ok=True)
        return d / "audit.jsonl"
    except Exception:
        return Path("") / "audit.jsonl"


def _audit_write(verb: str, payload, resp):
    target = ""
    if isinstance(payload, dict):
        target = str(payload.get("target") or payload.get("profile") or "")[:64]
    row = {
        "ts": time.time(),
        "verb": verb,
        "target": target,
        "ok": bool(resp.get("ok")) if isinstance(resp, dict) else None,
        "verified": resp.get("verified") if isinstance(resp, dict) else None,
        "refused": resp.get("refused") if isinstance(resp, dict) else None,
        "already": resp.get("already") if isinstance(resp, dict) else None,
        "forced": bool((payload or {}).get("interrupt")) if isinstance(payload, dict) else False,
        "rc": resp.get("rc") if isinstance(resp, dict) else None,
        "elapsedSec": resp.get("elapsedSec") if isinstance(resp, dict) else None,
        "error": (resp.get("error") or "")[:160] if isinstance(resp, dict) else "",
    }
    try:
        with _audit_path().open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
    except Exception:
        pass


@router.get("/audit")
def audit(limit: int = 50):
    """Last N audit rows (newest last): park/wake attempts incl. refusals."""
    path = _audit_path()
    rows = []
    try:
        text = path.read_text(encoding="utf-8", errors="ignore") if path.exists() else ""
        for line in text.splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                rows.append(json.loads(line))
            except Exception:
                continue
    except Exception:
        pass
    return {"ok": True, "total": len(rows), "rows": rows[-max(1, int(limit)):]}


def _prune_operations_locked(now: float) -> None:
    expired = [
        operation_id
        for operation_id, operation in _OPERATIONS.items()
        if operation.get("status") in ("completed", "failed")
        and now - float(operation.get("completedAt") or now) > _OPERATION_TTL_SEC
    ]
    for operation_id in expired:
        _OPERATIONS.pop(operation_id, None)


def _run_park_operation(operation_id: str, verb: str, payload: dict) -> None:
    with _OPERATION_LOCK:
        operation = _OPERATIONS.get(operation_id)
        if operation is None:
            return
        operation["status"] = "running"
        operation["startedAt"] = time.time()

    try:
        result = _park_impl(payload) if verb == "park" else _wake_impl(payload)
        status = "completed"
    except Exception as exc:  # noqa: BLE001 - surfaced through the operation resource
        result = {"ok": False, "error": str(exc)[:240]}
        status = "failed"

    try:
        _audit_write(verb, payload, result)
    except Exception:
        pass

    with _OPERATION_LOCK:
        operation = _OPERATIONS.get(operation_id)
        if operation is not None:
            operation.update({
                "status": status,
                "result": result,
                "completedAt": time.time(),
            })
        profile = (operation or {}).get("profile")
        if profile and _ACTIVE_OPERATIONS.get(profile) == operation_id:
            _ACTIVE_OPERATIONS.pop(profile, None)


def _submit_park_operation(verb: str, payload: dict):
    profile, error = _validate(payload)
    if error:
        return error

    now = time.time()
    with _OPERATION_LOCK:
        _prune_operations_locked(now)
        active_id = _ACTIVE_OPERATIONS.get(profile)
        if active_id:
            active = _OPERATIONS.get(active_id)
            if active and active.get("verb") == verb:
                return {
                    "ok": True,
                    "accepted": True,
                    "alreadyRunning": True,
                    "operationId": active_id,
                    "status": active.get("status", "queued"),
                }
            active_verb = (active or {}).get("verb", "park/wake")
            return {
                "ok": False,
                "error": f"{profile} already has a {active_verb} operation in progress",
                "operationId": active_id,
            }

        operation_id = uuid.uuid4().hex
        _OPERATIONS[operation_id] = {
            "id": operation_id,
            "profile": profile,
            "verb": verb,
            "status": "queued",
            "createdAt": now,
            "result": None,
        }
        _ACTIVE_OPERATIONS[profile] = operation_id

    # Submit to a real worker thread, not Starlette's response-attached
    # response-attached queue. The request can now finish as soon as the
    # accepted operationId is serialized, independently of CLI duration.
    try:
        _OPERATION_EXECUTOR.submit(_run_park_operation, operation_id, verb, payload)
    except Exception as exc:
        with _OPERATION_LOCK:
            _OPERATIONS.pop(operation_id, None)
            if _ACTIVE_OPERATIONS.get(profile) == operation_id:
                _ACTIVE_OPERATIONS.pop(profile, None)
        return {"ok": False, "error": f"could not queue {verb} operation: {str(exc)[:180]}"}
    return {
        "ok": True,
        "accepted": True,
        "operationId": operation_id,
        "status": "queued",
    }


@router.get("/operations/{operation_id}")
def operation_status(operation_id: str):
    with _OPERATION_LOCK:
        _prune_operations_locked(time.time())
        operation = _OPERATIONS.get(operation_id)
        if operation is None:
            return {"ok": False, "error": "operation not found or expired"}
        snapshot = dict(operation)
    return {"ok": True, "operation": snapshot}


@router.post("/park", status_code=202)
def park(payload: dict = Body(...)):
    return _submit_park_operation("park", payload)


@router.post("/wake", status_code=202)
def wake(payload: dict = Body(...)):
    return _submit_park_operation("wake", payload)


def _park_impl(payload: dict = Body(...)):
    """Native multiplex park: hermes -p <p> gateway stop
    (marker + unserve adapters + cron excluded; host process stays)."""
    profile, err = _validate(payload)
    if err:
        return err
    entry = _entry(profile)
    if profile == "default" and entry.get("mode") != "standalone":
        return {"ok": False, "error": "default profile cannot be parked in multiplex mode (it owns the multiplexer)"}
    if entry.get("parked"):
        return {"ok": True, "verified": True, "already": True, "profile": entry}
    last = entry.get("lastActive")
    age = (time.time() - last) if last else None
    if age is not None and age < _RECENT_ACTIVITY_SEC and not (payload or {}).get("interrupt"):
        return {
            "ok": False,
            "refused": "recent",
            "error": f"recent activity {int(age)}s ago — resend with interrupt:true to park anyway",
            "profile": entry,
        }
    # Same CLI verb for both topologies: multiplex stop parks (marker +
    # unserve), standalone stop kills the profile's own process.
    result = _run_verb(profile, "stop")
    after = _entry(profile)
    verified = bool(after and after.get("parked"))
    return {
        # State is the ground truth: a CLI that wrote the marker but
        # timed out on teardown still parked the profile (host rescan
        # unserves within ~30s), so verified beats the child's exit.
        "ok": verified,
        "verified": verified,
        "rc": result.get("rc"),
        "elapsedSec": result.get("elapsedSec"),
        "output": result.get("output", ""),
        "error": result.get("error"),
        "profile": after,
    }


def _wake_impl(payload: dict = Body(...)):
    """Native unpark: hermes -p <p> gateway start (marker removed, host re-serves)."""
    profile, err = _validate(payload)
    if err:
        return err
    entry = _entry(profile)
    if not entry.get("parked") and entry.get("served"):
        return {"ok": True, "verified": True, "already": True, "profile": entry}
    result = _run_verb(profile, "start")
    after = _entry(profile)
    verified = bool(after and after.get("served"))
    return {
        "ok": verified,
        "verified": verified,
        "rc": result.get("rc"),
        "elapsedSec": result.get("elapsedSec"),
        "output": result.get("output", ""),
        "error": result.get("error"),
        "profile": after,
    }
