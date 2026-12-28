"""Regression tests for asynchronous park/wake operation handling."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest
from fastapi import FastAPI

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "dashboard"))
import plugin_api as api  # noqa: E402


@pytest.fixture(autouse=True)
def reset_operation_registry():
    with api._OPERATION_LOCK:
        api._OPERATIONS.clear()
        api._ACTIVE_OPERATIONS.clear()
    yield
    with api._OPERATION_LOCK:
        api._OPERATIONS.clear()
        api._ACTIVE_OPERATIONS.clear()


class DeferredExecutor:
    """Deterministic executor for operation-registry unit tests."""
    def __init__(self):
        self.tasks = []

    def submit(self, fn, *args):
        self.tasks.append((fn, args))

    def run_next(self):
        fn, args = self.tasks.pop(0)
        fn(*args)


def test_park_returns_operation_id_before_cli_work_and_exposes_result(monkeypatch):
    monkeypatch.setattr(api, "_validate", lambda payload: ("engine-workspace", None))
    calls = []
    audits = []
    monkeypatch.setattr(api, "_park_impl", lambda payload: calls.append(payload) or {"ok": True, "verified": True})
    monkeypatch.setattr(api, "_audit_write", lambda *args: audits.append(args))

    executor = DeferredExecutor()
    monkeypatch.setattr(api, "_OPERATION_EXECUTOR", executor)
    accepted = api.park({})

    assert accepted["ok"] is True
    assert accepted["accepted"] is True
    assert accepted["status"] == "queued"
    assert calls == []  # the HTTP handler did not wait for the CLI

    queued = api.operation_status(accepted["operationId"])
    assert queued["ok"] is True
    assert queued["operation"]["status"] == "queued"

    assert len(executor.tasks) == 1
    executor.run_next()
    completed = api.operation_status(accepted["operationId"])
    assert completed["operation"]["status"] == "completed"
    assert completed["operation"]["result"] == {"ok": True, "verified": True}
    assert len(audits) == 1


def test_same_profile_request_is_deduplicated_and_opposite_action_is_rejected(monkeypatch):
    monkeypatch.setattr(api, "_validate", lambda payload: ("engine-workspace", None))
    executor = DeferredExecutor()
    monkeypatch.setattr(api, "_OPERATION_EXECUTOR", executor)

    first = api.park({})
    duplicate = api.park({})
    conflict = api.wake({})

    assert duplicate["accepted"] is True
    assert duplicate["alreadyRunning"] is True
    assert duplicate["operationId"] == first["operationId"]
    assert conflict["ok"] is False
    assert "already has a park operation" in conflict["error"]
    assert len(executor.tasks) == 1


def test_wake_operation_is_polled_and_releases_profile_lock(monkeypatch):
    monkeypatch.setattr(api, "_validate", lambda payload: ("engine-workspace", None))
    monkeypatch.setattr(api, "_wake_impl", lambda payload: {"ok": True, "verified": True})
    monkeypatch.setattr(api, "_audit_write", lambda *args: None)

    executor = DeferredExecutor()
    monkeypatch.setattr(api, "_OPERATION_EXECUTOR", executor)
    accepted = api.wake({})
    executor.run_next()

    result = api.operation_status(accepted["operationId"])
    assert result["operation"]["status"] == "completed"
    assert result["operation"]["result"]["verified"] is True
    assert "engine-workspace" not in api._ACTIVE_OPERATIONS


def test_asgi_response_returns_before_slow_operation_finishes(monkeypatch):
    """Mirror Hermes' httpx.ASGITransport hosted-plugin request path.

    If the CLI is attached to a FastAPI response background task, ASGITransport
    waits for it even after the 202 response body was emitted. The executor-backed route
    must finish the ASGI call while the CLI worker is still blocked.
    """
    monkeypatch.setattr(api, "_validate", lambda payload: ("engine-workspace", None))
    monkeypatch.setattr(api, "_audit_write", lambda *args: None)
    executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="test-park-worker")
    monkeypatch.setattr(api, "_OPERATION_EXECUTOR", executor)
    entered = threading.Event()
    release = threading.Event()

    def slow_park(_payload):
        entered.set()
        assert release.wait(4), "test did not release the slow park operation"
        return {"ok": True, "verified": True}

    monkeypatch.setattr(api, "_park_impl", slow_park)
    app = FastAPI()
    app.include_router(api.router)

    async def request_park():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://plugin-host"
        ) as client:
            return await asyncio.wait_for(
                client.post("/park", json={}), timeout=1.5
            )

    try:
        response = asyncio.run(request_park())
        assert response.status_code == 202
        accepted = response.json()
        assert accepted["accepted"] is True
        assert entered.wait(1), "worker should already be running independently of the response"
        queued = api.operation_status(accepted["operationId"])
        assert queued["operation"]["status"] in {"queued", "running"}
    finally:
        release.set()
        executor.shutdown(wait=True)

    completed = api.operation_status(accepted["operationId"])
    assert completed["operation"]["status"] == "completed"
    assert completed["operation"]["result"]["verified"] is True


def test_unknown_operation_returns_a_bounded_error():
    result = api.operation_status("missing-operation")
    assert result == {"ok": False, "error": "operation not found or expired"}

def test_audit_records_confirmed_forced_override(tmp_path, monkeypatch):
    monkeypatch.setattr(api, "_audit_path", lambda: tmp_path / "audit.jsonl")
    api._audit_write(
        "park",
        {"interrupt": True},
        {"ok": True, "verified": True, "rc": 0, "elapsedSec": 1.25, "error": None},
    )
    rows = [
        json.loads(line)
        for line in (tmp_path / "audit.jsonl").read_text(encoding="utf-8").splitlines()
    ]
    assert len(rows) == 1
    assert rows[0]["forced"] is True
    assert rows[0]["target"] == ""
    assert rows[0]["verified"] is True


def test_validate_empty_payload_uses_served_profile(monkeypatch):
    monkeypatch.setattr(api, "_served_profile_context", lambda: ("engine-workspace", None))
    name, _ = api._validate({})
    assert name == "engine-workspace"


def test_validate_target_forbidden(monkeypatch):
    monkeypatch.setattr(api, "_served_profile_context", lambda: ("engine-workspace", None))
    import pytest
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as exc:
        api._validate({"target": "other"})
    assert exc.value.status_code == 403


def test_validate_foreign_profile_forbidden(monkeypatch):
    monkeypatch.setattr(api, "_served_profile_context", lambda: ("engine-workspace", None))
    import pytest
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as exc:
        api._validate({"profile": "other"})
    assert exc.value.status_code == 403


def test_validate_own_profile_allowed(monkeypatch):
    monkeypatch.setattr(api, "_served_profile_context", lambda: ("engine-workspace", None))
    name, _ = api._validate({"profile": "engine-workspace"})
    assert name == "engine-workspace"


def test_park_guard_bulk_idle_unknown_activity(monkeypatch):
    monkeypatch.setattr(api, "_last_active", lambda home: None)
    result = api._park_guard(None, {"mode": "bulk_idle"})
    assert result is not None
    assert result["refused"] == "activity_unknown"


def test_park_guard_bulk_idle_exact_24h_blocked(monkeypatch):
    now = 100000.0
    monkeypatch.setattr(api, "_last_active", lambda home: now - 86400.0)
    result = api._park_guard(None, {"mode": "bulk_idle"}, now=now)
    assert result is not None
    assert result["refused"] == "not_idle_24h"


def test_park_guard_bulk_idle_over_24h_passes(monkeypatch):
    now = 100000.0
    monkeypatch.setattr(api, "_last_active", lambda home: now - 86401.0)
    result = api._park_guard(None, {"mode": "bulk_idle"}, now=now)
    assert result is None


def test_park_impl_returns_lifecycle_not_authorized(monkeypatch):
    monkeypatch.setattr(api, "_served_profile_context", lambda: ("engine-workspace", Path("/tmp")))
    monkeypatch.setattr(api, "_entry", lambda p: {"parked": False, "served": True})
    result = api._park_impl({})
    assert result["code"] == "lifecycle_not_authorized"


def test_wake_impl_returns_lifecycle_not_authorized(monkeypatch):
    monkeypatch.setattr(api, "_served_profile_context", lambda: ("engine-workspace", Path("/tmp")))
    monkeypatch.setattr(api, "_entry", lambda p: {"parked": True, "served": False})
    result = api._wake_impl({})
    assert result["code"] == "lifecycle_not_authorized"
