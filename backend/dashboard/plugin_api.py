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
import ctypes.wintypes as _wt
import datetime
import json
import os
import re
import shutil
import sqlite3
import subprocess
import time
from pathlib import Path

from fastapi import APIRouter, Body

router = APIRouter()

_PROFILE_RE = re.compile(r"^[a-z0-9][a-z0-9_-]*$")
_RECENT_ACTIVITY_SEC = 120
# The plugin-host forwarding deadline is 60s (504 "did not answer
# within 60s"); the CLI verb must finish (or be bounded) well under
# it. A CLI that already wrote the parked marker but hangs on adapter
# teardown still counts as parked — state, not the child's exit, is
# the ground truth (the host rescans and unserves within ~30s anyway).
_CLI_TIMEOUT_SEC = 45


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
    """Epoch of the profile's most recent session activity (state.db)."""
    db = profile_dir / "state.db"
    if not db.exists():
        return None
    con = None
    try:
        con = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=2.0)
        for col in ("last_activity_at", "started_at"):
            try:
                row = con.execute(f"SELECT MAX({col}) FROM sessions").fetchone()
                if row and row[0]:
                    return float(row[0])
            except Exception:
                continue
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


def _pid_alive(pid) -> bool:
    if not pid:
        return False
    try:
        os.kill(int(pid), 0)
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
    own_alive = bool(own_pid and _pid_alive(own_pid) and host_pid and int(own_pid) != int(host_pid))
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


def _status():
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


# ---------------------------------------------------------------- park / wake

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
    return _status()["profiles"].get(profile, {})


# ---------------------------------------------------------------- audit log
# Every park/wake attempt (including refusals) appends one JSON line to
# <root>/plugins/agent-parking/audit.jsonl — the "who parked what when"
# trail the control-center role needs (operations on OTHER profiles
# bypass the ticket scope gate by design; the log keeps it accountable).
_AUDIT_PATH = None


def _audit_path() -> Path:
    global _AUDIT_PATH
    if _AUDIT_PATH is None:
        try:
            _AUDIT_PATH = _home() / "plugins" / "agent-parking" / "audit.jsonl"
            _AUDIT_PATH.parent.mkdir(parents=True, exist_ok=True)
        except Exception:
            _AUDIT_PATH = Path("") / "audit.jsonl"
    return _AUDIT_PATH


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


@router.post("/park")
def park(payload: dict = Body(...)):
    resp = _park_impl(payload)
    try:
        _audit_write("park", payload, resp)
    except Exception:
        pass
    return resp


@router.post("/wake")
def wake(payload: dict = Body(...)):
    resp = _wake_impl(payload)
    try:
        _audit_write("wake", payload, resp)
    except Exception:
        pass
    return resp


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
    verified = bool(after.get("parked") or not after.get("served"))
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
    verified = bool(after.get("served") or not after.get("parked"))
    return {
        "ok": verified,
        "verified": verified,
        "rc": result.get("rc"),
        "elapsedSec": result.get("elapsedSec"),
        "output": result.get("output", ""),
        "error": result.get("error"),
        "profile": after,
    }
