"""Agent Parking — Python agent plugin half.

Registers RPC methods that the desktop pane calls via host.requestProfile().
The controller profile (default, never parked) runs these handlers and
executes the native Hermes CLI lifecycle for target profiles.
"""

import os
import subprocess
import threading
import time
import uuid
from pathlib import Path

from hermes_constants import get_process_hermes_home

# operation tracking
_OPS: dict[str, dict] = {}
_OPS_LOCK = threading.RLock()


def _hermes_bin() -> str:
    return os.environ.get("HERMES_BIN", "hermes")


def _run_lifecycle(action: str, profile: str) -> dict:
    """Execute native Hermes CLI gateway stop/start for a target profile."""
    if profile == "default":
        return {"ok": False, "error": "cannot park/unpark the default profile"}
    if not profile or not profile.isalnum() and not all(c in "abcdefghijklmnopqrstuvwxyz0123456789_-." for c in profile):
        return {"ok": False, "error": "invalid profile name"}

    op_id = str(uuid.uuid4())
    with _OPS_LOCK:
        _OPS[op_id] = {"id": op_id, "action": action, "profile": profile, "state": "running", "started": time.time()}

    try:
        if action == "park":
            cmd = [_hermes_bin(), "-p", profile, "gateway", "stop"]
        elif action == "wake":
            cmd = [_hermes_bin(), "-p", profile, "gateway", "start"]
        else:
            return {"ok": False, "error": f"unknown action: {action}"}

        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=45, shell=False)
        ok = proc.returncode == 0
        with _OPS_LOCK:
            _OPS[op_id]["state"] = "done" if ok else "failed"
            _OPS[op_id]["returncode"] = proc.returncode
            _OPS[op_id]["stdout"] = proc.stdout[-500:] if proc.stdout else ""
            _OPS[op_id]["stderr"] = proc.stderr[-500:] if proc.stderr else ""
        return {"ok": ok, "operationId": op_id, "returncode": proc.returncode,
                "stdout": proc.stdout[-500:] if proc.stdout else "",
                "stderr": proc.stderr[-500:] if proc.stderr else ""}
    except subprocess.TimeoutExpired:
        with _OPS_LOCK:
            _OPS[op_id]["state"] = "timeout"
        return {"ok": False, "operationId": op_id, "error": "timeout"}
    except Exception as e:
        with _OPS_LOCK:
            _OPS[op_id]["state"] = "error"
            _OPS[op_id]["error"] = str(e)
        return {"ok": False, "operationId": op_id, "error": str(e)}


def register(ctx):
    """Register RPC methods for the desktop pane."""
    def lifecycle_submit(params):
        action = params.get("action")
        profile = params.get("profile")
        interrupt = params.get("interrupt", False)
        if action not in ("park", "wake"):
            return {"ok": False, "error": "invalid action"}
        if not profile:
            return {"ok": False, "error": "missing profile"}
        return _run_lifecycle(action, profile)

    def lifecycle_status(params):
        op_id = params.get("operationId")
        if op_id and op_id in _OPS:
            return {"ok": True, "operation": _OPS[op_id]}
        return {"ok": True, "operations": list(_OPS.values())[-10:]}

    ctx.register_rpc("lifecycle.submit", lifecycle_submit)
    ctx.register_rpc("lifecycle.status", lifecycle_status)
