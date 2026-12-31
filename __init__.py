"""Agent Parking Python plugin half. Fleet control is opt-in and target-scoped."""
from __future__ import annotations
import json, math, os, re, shutil, sqlite3, subprocess, threading, time, uuid
from pathlib import Path
from typing import Any
from hermes_sdk import Plugin

plugin = Plugin()
PROFILE_RE = re.compile(r"^[a-z0-9][a-z0-9_-]*$")
RECENT_SECONDS = 120
IDLE_SECONDS = 24 * 60 * 60
CLI_TIMEOUT = 45
AUDIT_LOCK = threading.Lock()


def _err(code: str, message: str, **extra: Any) -> dict[str, Any]:
    return {"ok": False, "code": code, "error": message, **extra}


def _root(services: Any) -> Path:
    home = Path(services.profile_home).expanduser().resolve()
    return home.parent.parent if home.parent.name == "profiles" else home


def _names(services: Any) -> set[str]:
    return {n for n in getattr(services.profiles, "names", ())
            if isinstance(n, str) and PROFILE_RE.fullmatch(n)}


def _allowlist(services: Any) -> set[str]:
    try:
        value = json.loads((Path(services.data_dir) / "fleet-control.json").read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        # No explicit fleet-control.json: allow all roster profiles by default so
        # the plugin works out of the box without manual allow-list configuration.
        return _names(services) - {"default"}
    if not isinstance(value, dict) or value.get("enabled") is not True:
        return set()
    names = value.get("allowed_profiles")
    if not isinstance(names, list):
        return set()
    if "*" in names:
        # Wildcard expands dynamically to all SDK roster names except default
        return _names(services) - {"default"}
    return {n for n in names if isinstance(n, str) and PROFILE_RE.fullmatch(n)}


# Fleet access permission helpers (version 2 schema)
FLEET_ACCESS_VERSION = 2


def _fleet_access_path(services: Any) -> Path:
    return Path(services.data_dir) / "fleet-control.json"


def _load_fleet_access(services: Any) -> dict[str, Any]:
    """Load and migrate fleet access config to version 2.

    Fail-closed by default: when no explicit config exists, no profile has
    View or Control access, and future access is disabled. Access must be
    explicitly granted.
    """
    path = _fleet_access_path(services)
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        # Missing or unreadable config: fail-closed.
        return {
            "version": FLEET_ACCESS_VERSION,
            "enabled": True,
            "view_profiles": [],
            "control_profiles": [],
            "include_future_view": False,
            "include_future_control": False,
        }
    if not isinstance(raw, dict):
        # Malformed config: fail-closed.
        return {
            "version": FLEET_ACCESS_VERSION,
            "enabled": False,
            "view_profiles": [],
            "control_profiles": [],
            "include_future_view": False,
            "include_future_control": False,
        }

    # Migration from version 1 (legacy)
    if raw.get("version") != FLEET_ACCESS_VERSION:
        legacy_names = raw.get("allowed_profiles", [])
        legacy_enabled = raw.get("enabled", False)
        if isinstance(legacy_names, list) and "*" in legacy_names:
            # Wildcard previously granted all profiles; fail-closed now.
            migrated = {
                "version": FLEET_ACCESS_VERSION,
                "enabled": False,
                "view_profiles": [],
                "control_profiles": [],
                "include_future_view": False,
                "include_future_control": False,
            }
        elif isinstance(legacy_names, list):
            migrated_names = [n for n in legacy_names
                              if isinstance(n, str) and PROFILE_RE.fullmatch(n)]
            migrated = {
                "version": FLEET_ACCESS_VERSION,
                "enabled": bool(legacy_enabled),
                "view_profiles": migrated_names,
                "control_profiles": migrated_names,
                "include_future_view": False,
                "include_future_control": False,
            }
        else:
            migrated = {
                "version": FLEET_ACCESS_VERSION,
                "enabled": False,
                "view_profiles": [],
                "control_profiles": [],
                "include_future_view": False,
                "include_future_control": False,
            }
        _save_fleet_access(services, migrated)
        return migrated

    # Version 2 format - normalize and validate.
    enabled = raw.get("enabled") is True
    view_profiles = [n for n in (raw.get("view_profiles") or [])
                     if isinstance(n, str) and PROFILE_RE.fullmatch(n)]
    control_profiles = [n for n in (raw.get("control_profiles") or [])
                       if isinstance(n, str) and PROFILE_RE.fullmatch(n)]
    # Control implies View.
    for cp in control_profiles:
        if cp not in view_profiles:
            view_profiles.append(cp)
    include_future_view = raw.get("include_future_view") is True
    include_future_control = raw.get("include_future_control") is True
    # Prune grants for profiles no longer in roster.
    roster = _names(services)
    view_profiles = [n for n in view_profiles if n in roster and n != "default"]
    control_profiles = [n for n in control_profiles if n in roster and n != "default"]
    return {
        "version": FLEET_ACCESS_VERSION,
        "enabled": enabled,
        "view_profiles": view_profiles,
        "control_profiles": control_profiles,
        "include_future_view": include_future_view,
        "include_future_control": include_future_control,
    }


def _save_fleet_access(services: Any, config: dict[str, Any]) -> None:
    """Atomically persist fleet access config."""
    path = _fleet_access_path(services)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def _has_view(services: Any, name: str) -> bool:
    if name == "default":
        return True
    if services.profile != "default":
        return False
    cfg = _load_fleet_access(services)
    if not cfg.get("enabled"):
        return False
    if name in cfg.get("view_profiles", []):
        return True
    if cfg.get("include_future_view") and name in _names(services):
        return True
    return False


def _has_control(services: Any, name: str) -> bool:
    if name == "default":
        return False
    if services.profile != "default":
        return False
    cfg = _load_fleet_access(services)
    if not cfg.get("enabled"):
        return False
    if name in cfg.get("control_profiles", []):
        return True
    if cfg.get("include_future_control") and name in _names(services):
        return True
    return False


def _target_home(services: Any, name: Any, *, require_control: bool = False) -> Path:
    if not isinstance(name, str) or not PROFILE_RE.fullmatch(name):
        raise ValueError("invalid profile name")
    if name == "default":
        raise ValueError("the default profile cannot be parked or woken")
    if name not in _names(services):
        raise ValueError("profile is not present in the Hermes SDK roster")
    if name == services.profile:
        home = Path(services.profile_home).expanduser().resolve()
    else:
        if services.profile != "default":
            raise PermissionError("fleet access is disabled or this profile is not allow-listed")
        if require_control:
            if not _has_control(services, name):
                raise PermissionError("Control permission denied for this profile")
        else:
            if not _has_view(services, name):
                raise PermissionError("View permission denied for this profile")
        profiles_root = (_root(services) / "profiles").resolve()
        home = (profiles_root / name).resolve()
        if home.parent != profiles_root:
            raise ValueError("invalid target profile path")
    if not home.is_dir():
        raise ValueError("target profile home is unavailable")
    return home


def _last_active(home: Path) -> float | None:
    db = home / "state.db"
    if not db.is_file():
        return None
    con = None
    try:
        con = sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True, timeout=1.5)
        row = con.execute("SELECT MAX(last_activity_at) FROM sessions").fetchone()
        if not row or row[0] is None:
            return None
        value = float(row[0])
        if not math.isfinite(value) or value <= 0 or value > time.time() + 5:
            return None
        return value
    except (OSError, sqlite3.Error, TypeError, ValueError):
        return None
    finally:
        if con is not None:
            con.close()


def _json(path: Path) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError, TypeError):
        return {}


def _standalone(home: Path) -> bool:
    try:
        raw = (home / "config.yaml").read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return False
    return bool(re.search(r"^\s*standalone:\s*true\b", raw, re.MULTILINE))


def _runtime_pid(home: Path) -> tuple[bool, int | None]:
    """Return (known, pid) for the gateway belonging to this exact home.

    An unavailable runtime-status lookup is unknown, not evidence that the
    gateway is stopped.
    """
    try:
        from gateway.status import get_runtime_status_running_pid
    except (ImportError, AttributeError):
        return False, None
    try:
        actual = get_runtime_status_running_pid(expected_home=home.resolve())
        return True, int(actual) if actual is not None else None
    except (OSError, TypeError, ValueError):
        return False, None


def _pid_matches(home: Path, pid: Any) -> bool:
    """Passively confirm that the PID belongs to this exact Hermes home."""
    if not pid:
        return False
    known, actual = _runtime_pid(home)
    try:
        return known and actual is not None and actual == int(pid)
    except (TypeError, ValueError):
        return False


def _cron(home: Path) -> list[dict[str, Any]]:
    try:
        raw = json.loads((home / "cron" / "jobs.json").read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return []
    jobs = raw if isinstance(raw, list) else raw.get("jobs", []) if isinstance(raw, dict) else []
    result = []
    for job in jobs or []:
        if not isinstance(job, dict):
            continue
        lines = str(job.get("prompt") or job.get("script") or "").splitlines()
        name = str(job.get("name") or job.get("id") or "?")[:64]
        enabled = bool(job.get("enabled", True))
        excerpt = lines[0].strip()[:60] if lines else ""
        last_status = str(job.get("last_status") or "")
        state = str(job.get("state") or "unknown")
        try:
            failure_streak = max(0, int(job.get("failure_streak") or 0))
        except (TypeError, ValueError):
            failure_streak = 0
        result.append({
            "name": name,
            "enabled": enabled,
            "excerpt": excerpt,
            "lastStatus": last_status,
            # Desktop tooltip contract (actual Hermes cron schema)
            "n": name,
            "s": _schedule_display(job),
            "on": enabled,
            "st": state,
            "d": excerpt,
            "last": last_status,
            "lts": str(job.get("last_run_at") or "")[:20],
            "nts": str(job.get("next_run_at") or "")[:20],
            "fs": failure_streak,
        })
    return result


def _observed_state(services: Any, name: str, home: Path) -> str:
    if _standalone(home):
        known, actual = _runtime_pid(home)
        if not known:
            return "unknown"
        if actual is None:
            return "parked"
        own = _json(home / "gateway_state.json")
        try:
            recorded = int(own.get("pid"))
        except (TypeError, ValueError):
            return "unknown"
        return "active" if actual == recorded else "unknown"
    root_home = _root(services)
    root_state = _json(root_home / "gateway_state.json")
    host_live = _pid_matches(root_home, root_state.get("pid"))
    served_value = root_state.get("served_profiles") or []
    served = set(served_value) if host_live and isinstance(served_value, list) else set()
    parked_value = root_state.get("parked_profiles") or {}
    if host_live and isinstance(parked_value, dict):
        parked = set(parked_value)
    elif host_live and isinstance(parked_value, list):
        parked = set(parked_value)
    else:
        parked = set()

    if name == "default" and host_live:
        return "active"
    # Hermes writes gateway.parked before asking the live host to unserve the
    # profile. A live served_profiles entry therefore wins until teardown ends.
    if host_live and name in served:
        return "active"
    if (home / "gateway.parked").is_file() or name in parked:
        return "parked"
    return "unknown"


def _wait_for_state(services: Any, name: str, home: Path, expected: str,
                    timeout: float = 15.0) -> str:
    """Poll live Hermes state; never infer completion from the CLI return code."""
    deadline = time.monotonic() + timeout
    observed = _observed_state(services, name, home)
    while observed != expected and time.monotonic() < deadline:
        time.sleep(0.25)
        observed = _observed_state(services, name, home)
    return observed


def _snapshot(services: Any, name: str, home: Path) -> dict[str, Any]:
    root_home = _root(services)
    root_state = _json(root_home / "gateway_state.json")
    # gateway_state.json survives process exit; its profile roster is valid
    # only while the recorded PID belongs to this Hermes home.
    host_live = _pid_matches(root_home, root_state.get("pid"))
    served_value = root_state.get("served_profiles") or []
    served = set(served_value) if host_live and isinstance(served_value, list) else set()
    parked_value = root_state.get("parked_profiles") or {}
    if host_live and isinstance(parked_value, dict):
        parked = set(parked_value)
    elif host_live and isinstance(parked_value, list):
        parked = set(parked_value)
    else:
        parked = set()

    standalone = _standalone(home)
    if standalone:
        known, actual = _runtime_pid(home)
        own = _json(home / "gateway_state.json")
        try:
            recorded = int(own.get("pid"))
        except (TypeError, ValueError):
            recorded = None
        if not known:
            state = "unknown"
        elif actual is None:
            state = "parked"
        elif recorded is not None and actual == recorded:
            state = "active"
        else:
            state = "unknown"
    elif name == "default" and host_live:
        state = "active"
    elif host_live and name in served:
        state = "active"
    elif (home / "gateway.parked").is_file() or name in parked:
        state = "parked"
    else:
        state = "unknown"
    cron = _cron(home)
    parked_flag = state == "parked"
    served_flag = state == "active"
    host_platforms = root_state.get("platforms") or {}
    own_state = _json(home / "gateway_state.json")
    own_gateway_live = _pid_matches(home, own_state.get("pid"))
    # When the gateway is off (not parked, not live), keep the last-known
    # platforms visible in "down" state instead of disappearing.
    if own_gateway_live:
        own_platforms = own_state.get("platforms") or {}
    elif not parked_flag:
        own_platforms = own_state.get("platforms") or {}
    else:
        own_platforms = {}
    gates = _profile_gates(name, parked_flag, host_platforms, own_platforms, standalone, own_gateway_live)
    return {"state": state, "mode": "standalone" if standalone else "multiplex",
            "lastActive": _last_active(home), "cronJobs": len(cron), "cron": cron,
            "rssMB": None, "parked": parked_flag, "served": served_flag,
            "gates": gates, "authorized": True}


def _audit(services: Any, row: dict[str, Any]) -> None:
    try:
        directory = Path(services.data_dir)
        directory.mkdir(parents=True, exist_ok=True)
        with AUDIT_LOCK, (directory / "audit.jsonl").open("a", encoding="utf-8") as out:
            out.write(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n")
    except (AttributeError, OSError, TypeError, ValueError):
        pass


def _profile_gates(name: str, parked: bool, host_platforms: dict, own_platforms: dict, standalone: bool, own_live: bool = True) -> list[dict[str, str]]:
    best: dict[str, str] = {}
    rank = {"up": 2, "retry": 1, "down": 0}

    def absorb(plat_map, bare, force_down=False):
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
            if force_down:
                s = "down"
            else:
                state = (info.get("state") or "").lower()
                if state in ("connected", "running", "ok"):
                    s = "up"
                elif state in ("connecting", "retrying") or info.get("needs_attention") or info.get("retrying_since"):
                    s = "retry"
                elif state in ("disabled", "disconnected", "fatal", "paused"):
                    s = "down"
                elif state == "unknown":
                    s = "unknown"
                else:
                    s = "down"
            if rank.get(s, -1) > rank.get(best.get(plat), -1) or (s == "unknown" and best.get(plat) != "unknown"):
                best[plat] = s

    if standalone:
        absorb(own_platforms, True, force_down=not own_live)
    absorb(host_platforms, name == "default")
    if parked:
        best = {k: "silent" for k in best}
    return [{"p": k, "s": v} for k, v in sorted(best.items())]


def _schedule_display(job: dict) -> str:
    """Mirror Hermes _schedule_display_for_job for direct jobs.json reads."""
    sched = job.get("schedule")
    if isinstance(sched, dict):
        for key in ("display", "value", "expr", "run_at"):
            val = sched.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()[:40]
            if val is not None and not isinstance(val, (dict, list)):
                return str(val).strip()[:40]
    if isinstance(sched, str) and sched.strip():
        return sched.strip()[:40]
    for key in ("schedule_display", "schedule"):
        val = job.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()[:40]
    return ""


def _child(services: Any, home: Path) -> tuple[str | None, dict[str, str] | None]:
    process_env = getattr(services, "process_env", None)
    if callable(process_env):
        env = process_env()
    else:
        env = dict(os.environ)
    if not isinstance(env, dict):
        return None, None
    env.pop("HERMES_YOLO", None)
    env.pop("HERMES_NON_INTERACTIVE", None)
    env.pop("HERMES_PROFILE", None)
    env["HERMES_HOME"] = str(home)
    return shutil.which("hermes", path=env.get("PATH")), env


@plugin.rpc("lifecycle.status")
def lifecycle_status(ctx: Any, params: dict[str, Any] | None = None) -> dict[str, Any]:
    params = params if isinstance(params, dict) else {}
    requested = params.get("profiles")
    if not isinstance(requested, list) or len(requested) > 256:
        return _err("invalid_profile_list", "Expected a bounded list of profile names")
    snapshots: dict[str, Any] = {}
    seen: set[str] = set()
    for name in requested:
        if not isinstance(name, str) or not PROFILE_RE.fullmatch(name) or name in seen:
            continue
        seen.add(name)
        try:
            if name == "default" and ctx.services.profile == "default":
                home = Path(ctx.services.profile_home).expanduser().resolve()
            else:
                home = _target_home(ctx.services, name)
            snap = _snapshot(ctx.services, name, home)
            # Exclude profiles with missing activity data — never surface
            # unknown last-active as if it were known.
            if snap.get("lastActive") is None:
                continue
            snapshots[name] = {**snap, "authorized": True}
        except PermissionError:
            # Denied profiles are not read; missing activity is explicitly null.
            snapshots[name] = {"state": "unknown", "lastActive": None, "authorized": False}
        except (OSError, TypeError, ValueError) as exc:
            snapshots[name] = {"state": "unknown", "lastActive": None, "error": str(exc)[:120]}
    return {"ok": True, "profiles": snapshots}


@plugin.rpc("lifecycle.submit")
def lifecycle_submit(ctx: Any, params: dict[str, Any] | None = None) -> dict[str, Any]:
    params = params if isinstance(params, dict) else {}
    services = ctx.services
    action = params.get("action")
    target_profile = params.get("target_profile")
    mode, interrupt = params.get("mode", "manual"), params.get("interrupt", False)
    operation_id, started = str(uuid.uuid4()), time.monotonic()
    try:
        if action not in ("park", "wake"):
            raise ValueError("unsupported lifecycle action")
        if mode not in ("manual", "bulk_idle"):
            raise ValueError("unsupported lifecycle mode")
        if not isinstance(interrupt, bool):
            raise ValueError("interrupt must be boolean")
        if action == "wake" and (mode != "manual" or interrupt):
            raise ValueError("wake does not accept bulk or interrupt options")
        home = _target_home(services, target_profile, require_control=True)
        expected = "parked" if action == "park" else "active"
        before = _observed_state(services, target_profile, home)
        if before == expected:
            # Idempotence is safe only when Hermes already reports the target state.
            result = {"ok": True, "operationId": operation_id, "profile": target_profile,
                      "action": action, "verified": True, "state": before,
                      "already": True, "returncode": None}
        else:
            if action == "park":
                # Re-read target activity immediately before every stop. Never
                # trust a timestamp supplied by the Desktop UI.
                last = _last_active(home)
                age = None if last is None else time.time() - last
                if age is not None and (not math.isfinite(age) or age < 0):
                    age = None
                if mode == "bulk_idle":
                    if interrupt:
                        raise ValueError("bulk parking cannot interrupt active work")
                    if age is None:
                        result = _err("activity_unknown", "Bulk park skipped: activity age is unknown", refused="activity_unknown")
                        raise _Refusal(result)
                    if age <= IDLE_SECONDS:
                        result = _err("not_idle_24h", "Bulk park requires more than 24 hours of inactivity", refused="not_idle_24h")
                        raise _Refusal(result)
                elif age is not None and age < RECENT_SECONDS and not interrupt:
                    remaining = max(0, RECENT_SECONDS - int(age))
                    result = _err("recent_activity", f"Recent activity {int(age)}s ago (threshold {RECENT_SECONDS}s); wait {remaining}s or use Force Park to confirm interruption", refused="recent")
                    raise _Refusal(result)

            executable, env = _child(services, home)
            if not executable or env is None:
                result = _err("hermes_cli_unavailable",
                              "Hermes CLI was not found in the SDK child environment",
                              operationId=operation_id, profile=target_profile, verified=False)
            else:
                command = [executable, "gateway", "stop" if action == "park" else "start"]
                if action == "park" and interrupt:
                    command.append("--interrupt")
                try:
                    child = subprocess.run(command, cwd=str(home), env=env,
                                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                           stderr=subprocess.DEVNULL, shell=False, check=False,
                                           timeout=CLI_TIMEOUT)
                    observed = _wait_for_state(services, target_profile, home, expected)
                    if child.returncode != 0:
                        result = _err("hermes_cli_failed",
                                      f"Hermes CLI exited with status {child.returncode}; observed state is {observed}",
                                      operationId=operation_id, profile=target_profile,
                                      expected=expected, observed=observed,
                                      returncode=child.returncode,
                                      stateObserved=(observed == expected), verified=False)
                    elif observed == expected:
                        result = {"ok": True, "operationId": operation_id, "profile": target_profile,
                                  "action": action, "verified": True, "state": observed,
                                  "returncode": child.returncode}
                    else:
                        result = _err("state_not_confirmed",
                                      f"{action} was not confirmed: expected {expected}, observed {observed}",
                                      operationId=operation_id, profile=target_profile,
                                      expected=expected, observed=observed,
                                      returncode=child.returncode, verified=False)
                except subprocess.TimeoutExpired:
                    observed = _wait_for_state(services, target_profile, home, expected)
                    if observed == expected:
                        result = {"ok": True, "operationId": operation_id, "profile": target_profile,
                                  "action": action, "verified": True, "state": observed,
                                  "timedOut": True, "returncode": None}
                    else:
                        result = _err("hermes_cli_timeout",
                                      f"Hermes lifecycle command exceeded {CLI_TIMEOUT} seconds; observed state is {observed}",
                                      operationId=operation_id, profile=target_profile,
                                      expected=expected, observed=observed, verified=False)
                except OSError as exc:
                    result = _err("hermes_cli_spawn_failed",
                                  f"Hermes lifecycle command could not be started: {str(exc)[:120]}",
                                  operationId=operation_id, profile=target_profile, verified=False)
    except _Refusal as refusal:
        result = refusal.result
        result.update({"operationId": operation_id, "profile": target_profile})
    except PermissionError as exc:
        result = _err("fleet_access_denied", str(exc), operationId=operation_id, profile=target_profile)
    except (AttributeError, OSError, TypeError, ValueError) as exc:
        result = _err("invalid_lifecycle_request", str(exc)[:180], operationId=operation_id,
                      profile=target_profile if isinstance(target_profile, str) else None)
    _audit(services, {"ts": time.time(), "operationId": operation_id,
                      "action": action if action in ("park", "wake") else None,
                      "profile": target_profile if isinstance(target_profile, str) else None,
                      "mode": mode if mode in ("manual", "bulk_idle") else None,
                      "interrupt": interrupt is True, "ok": bool(result.get("ok")),
                      "code": result.get("code"), "returncode": result.get("returncode"),
                      "elapsedSec": round(time.monotonic() - started, 3)})
    return result


@plugin.rpc("fleet.access.get")
def fleet_access_get(ctx: Any, params: dict[str, Any] | None = None) -> dict[str, Any]:
    """Read current fleet permissions and profile roster. Only the default
    controller profile may call this."""
    services = ctx.services
    try:
        if services.profile != "default":
            return _err("fleet_access_denied", "Only the default profile may read fleet permissions")
        config = _load_fleet_access(services)
        roster = sorted(_names(services))
        return {
            "ok": True,
            "permissions": config,
            "roster": roster,
            "controller": "default",
        }
    except Exception as exc:  # noqa: BLE001
        return _err("fleet_access_error", str(exc)[:180])


@plugin.rpc("fleet.access.set")
def fleet_access_set(ctx: Any, params: dict[str, Any] | None = None) -> dict[str, Any]:
    """Validate and persist fleet access permissions. Only the default profile
    may call this. Writes are atomic and malformed input fails closed."""
    services = ctx.services
    params = params if isinstance(params, dict) else {}
    operation_id, started = str(uuid.uuid4()), time.monotonic()
    try:
        if services.profile != "default":
            return _err("fleet_access_denied", "Only the default profile may change fleet permissions")

        # Build a new v2 config from the provided permissions.
        new_config: dict[str, Any] = {
            "version": FLEET_ACCESS_VERSION,
            "enabled": params.get("enabled") is True,
            "view_profiles": [],
            "control_profiles": [],
            "include_future_view": params.get("include_future_view") is True,
            "include_future_control": params.get("include_future_control") is True,
        }

        roster = _names(services)
        raw_view = params.get("view_profiles") or []
        raw_control = params.get("control_profiles") or []
        if not isinstance(raw_view, list) or not isinstance(raw_control, list):
            return _err("invalid_fleet_request", "view_profiles and control_profiles must be lists")

        # Validate every name against the live roster.
        for name in list(raw_view) + list(raw_control):
            if not isinstance(name, str) or not PROFILE_RE.fullmatch(name):
                return _err("invalid_profile_name", f"Invalid profile name: {name!r}")
            if name == "default":
                # Default is always grantable implicitly; skip validation.
                continue
            if name not in roster:
                return _err("unknown_profile", f"Profile {name!r} is not in the Hermes SDK roster")

        # Normalize: Control implies View. Filter out 'default' — it always has access implicitly.
        view_set = {n for n in raw_view if isinstance(n, str) and PROFILE_RE.fullmatch(n) and n != "default" and n in roster}
        control_set = {n for n in raw_control if isinstance(n, str) and PROFILE_RE.fullmatch(n) and n != "default" and n in roster}
        for cp in control_set:
            view_set.add(cp)
        new_config["view_profiles"] = sorted(view_set)
        new_config["control_profiles"] = sorted(control_set)
        # Persist atomically.
        _save_fleet_access(services, new_config)

        # Audit.
        _audit(services, {
            "ts": time.time(),
            "operationId": operation_id,
            "action": "fleet_access_set",
            "profile": None,
            "ok": True,
            "view_profiles": new_config["view_profiles"],
            "control_profiles": new_config["control_profiles"],
            "include_future_view": new_config["include_future_view"],
            "include_future_control": new_config["include_future_control"],
            "elapsedSec": round(time.monotonic() - started, 3),
        })
        return {"ok": True, "permissions": _load_fleet_access(services)}
    except _Refusal as refusal:
        return refusal.result
    except PermissionError as exc:
        result = _err("fleet_access_denied", str(exc))
        _audit(services, {"ts": time.time(), "operationId": operation_id,
                          "action": "fleet_access_set", "ok": False,
                          "code": "fleet_access_denied", "elapsedSec": round(time.monotonic() - started, 3)})
        return result
    except (AttributeError, OSError, TypeError, ValueError) as exc:
        result = _err("invalid_fleet_request", str(exc)[:180])
        _audit(services, {"ts": time.time(), "operationId": operation_id,
                          "action": "fleet_access_set", "ok": False,
                          "code": "invalid_fleet_request", "elapsedSec": round(time.monotonic() - started, 3)})
        return result


class _Refusal(Exception):
    def __init__(self, result: dict[str, Any]):
        self.result = result


__all__ = ["plugin"]
