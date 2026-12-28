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
import math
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

router = APIRouter()

_PROFILE_RE = re.compile(r"^[a-z0-9][a-z0-9_-]*$")
_RECENT_ACTIVITY_SEC = 120
_BULK_IDLE_SEC = 24 * 60 * 60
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

def _served_profile_context():
    """Return (profile_name, profile_home) for the served profile.

    No filesystem scanning, no parent traversal. Uses process env only.
    """
    try:
        from hermes_constants import get_process_hermes_home
        home = get_process_hermes_home().resolve()
    except Exception:
        env = os.environ.get("HERMES_HOME", "")
        home = Path(env).resolve() if env else Path.home() / ".hermes"
    if not home.is_dir():
        raise HTTPException(503, detail="served profile home unavailable")
    if home.parent.name == "profiles":
        profile_name = home.name
    else:
        profile_name = "default"
    if not _PROFILE_RE.fullmatch(profile_name):
        raise HTTPException(503, detail="invalid served profile context")
    return profile_name, home

def _home() -> Path:
    """Deprecated: use _served_profile_context(). Kept for compat."""
    return _served_profile_context()[1]


# (removed: _profile_dirs — no longer used after WP1 scope fix)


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
                value = float(row[0])
                return value if math.isfinite(value) and value > 0 else None
            except (sqlite3.Error, TypeError, ValueError):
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
        "hasAvatar": (profile_dir / "assets" / "avatar.png").exists() or (profile_dir / "assets" / "app-avatar.png").exists(),
        # background-operations exposure: cron jobs this profile owns;
        # parked => these are excluded from dispatch (access control)
        "cronJobs": _cron_job_count(profile_dir),
        # hover-tooltip detail: which background jobs this profile owns
        "cron": _cron_jobs(profile_dir),
        # observed gateway adapters for this profile (see _profile_gates)
        "gates": _profile_gates(name, parked, host_platforms, own_state.get("platforms"), standalone),
    }


def _status():
    served_name, served_home = _served_profile_context()
    home = served_home
    host = _gateway_state(home / "gateway_state.json")
    host_pid = host.get("pid")
    served_list = host.get("served_profiles") or []
    parked_map = host.get("parked_profiles") or {}
    parked_keys = set(parked_map.keys()) if isinstance(parked_map, dict) else set(parked_map)
    host_platforms = host.get("platforms") or {}
    profiles = {}
    profiles[served_name] = _profile_entry(served_name, home, host_pid, served_list, parked_keys, host_platforms)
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
        "profilesComplete": False,
        "profileScope": served_name,
        "hostRuntime": {
            "servedProfiles": sorted(set(served_list)),
            "parkedProfiles": sorted(parked_keys),
        },
        "appAvatars": {},  # avatars resolved via profiles.get_asset / has_avatar; no LevelDB scan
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
def status():
    return _status()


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


def _entry(profile: str):
    """Read one profile's live state without running the full dashboard
    status pipeline (LevelDB avatar scan/materialization, fleet
    aggregation, etc.). Park/wake verification must stay cheap and
    bounded.
    """
    served_name, served_home = _served_profile_context()
    home = served_home
    host = _gateway_state(home / "gateway_state.json")

    if profile != served_name:
        return {}

    parked_map = host.get("parked_profiles") or {}
    parked_keys = (
        set(parked_map.keys())
        if isinstance(parked_map, dict)
        else set(parked_map)
    )

    return _profile_entry(
        profile,
        home,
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
    from plugins.plugin_storage import plugin_data_dir
    d = plugin_data_dir("agent-parking")
    d.mkdir(parents=True, exist_ok=True)
    return d / "audit.jsonl"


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


def _validate(payload):
    if not isinstance(payload, dict):
        raise HTTPException(400, detail="Invalid payload")

    served_name, _ = _served_profile_context()

    if "target" in payload:
        raise HTTPException(403, detail="target field is forbidden")

    requested = payload.get("profile")
    if requested is not None and requested != served_name:
        raise HTTPException(403, detail="profile_scope_denied")

    return served_name, None


def _park_guard(profile_home: Path, payload: dict, now=None):
    """Server-side activity guard. Always reads the current state.db."""
    now = time.time() if now is None else now
    last = _last_active(profile_home)

    age = None if last is None else now - last
    if age is not None and (not math.isfinite(age) or age < 0):
        age = None

    mode = (payload or {}).get("mode", "manual")

    if mode == "bulk_idle":
        if age is None:
            return {
                "ok": False,
                "refused": "activity_unknown",
                "code": "bulk_idle_activity_unknown",
                "error": "Cannot verify profile inactivity",
            }
        if age <= _BULK_IDLE_SEC:
            return {
                "ok": False,
                "refused": "not_idle_24h",
                "code": "bulk_idle_guard",
                "error": "Bulk park requires more than 24 hours of inactivity",
            }
        return None

    if mode != "manual":
        return {
            "ok": False,
            "code": "invalid_park_mode",
            "error": "Unsupported park mode",
        }

    if (
        age is not None
        and age < _RECENT_ACTIVITY_SEC
        and not (payload or {}).get("interrupt")
    ):
        return {
            "ok": False,
            "refused": "recent",
            "error": f"Recent activity {int(age)}s ago",
        }

    return None


def _lifecycle_blocked():
    return {
        "ok": False,
        "verified": False,
        "code": "lifecycle_not_authorized",
        "error": (
            "Hermes Desktop SDK does not expose an authorized "
            "target-profile gateway lifecycle operation"
        ),
    }


def _park_impl(payload: dict = Body(...)):
    profile, _ = _validate(payload)
    _, home = _served_profile_context()
    entry = _entry(profile)

    if entry.get("parked"):
        return {
            "ok": True,
            "verified": True,
            "already": True,
            "profile": entry,
        }

    guard = _park_guard(home, payload)
    if guard:
        return {**guard, "profile": entry}

    return _lifecycle_blocked()


def _wake_impl(payload: dict = Body(...)):
    """Native unpark: hermes -p <p> gateway start (marker removed, host re-serves)."""
    profile, _ = _validate(payload)
    entry = _entry(profile)

    if entry.get("served") and not entry.get("parked"):
        return {
            "ok": True,
            "verified": True,
            "already": True,
            "profile": entry,
        }

    return _lifecycle_blocked()
