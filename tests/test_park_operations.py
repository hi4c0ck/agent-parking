"""Regression tests for asynchronous park/wake operation handling."""
from __future__ import annotations

from pathlib import Path
import sys

import pytest
from fastapi import BackgroundTasks

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend" / "dashboard"))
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


def run_background_tasks(background_tasks: BackgroundTasks) -> None:
    for task in background_tasks.tasks:
        task.func(*task.args, **task.kwargs)


def test_park_returns_operation_id_before_cli_work_and_exposes_result(monkeypatch):
    monkeypatch.setattr(api, "_validate", lambda payload: (payload["target"], None))
    calls = []
    audits = []
    monkeypatch.setattr(api, "_park_impl", lambda payload: calls.append(payload) or {"ok": True, "verified": True})
    monkeypatch.setattr(api, "_audit_write", lambda *args: audits.append(args))

    background = BackgroundTasks()
    accepted = api.park(background, {"target": "engine-workspace"})

    assert accepted["ok"] is True
    assert accepted["accepted"] is True
    assert accepted["status"] == "queued"
    assert calls == []  # the HTTP handler did not wait for the CLI

    queued = api.operation_status(accepted["operationId"])
    assert queued["ok"] is True
    assert queued["operation"]["status"] == "queued"

    run_background_tasks(background)
    completed = api.operation_status(accepted["operationId"])
    assert completed["operation"]["status"] == "completed"
    assert completed["operation"]["result"] == {"ok": True, "verified": True}
    assert len(audits) == 1


def test_same_profile_request_is_deduplicated_and_opposite_action_is_rejected(monkeypatch):
    monkeypatch.setattr(api, "_validate", lambda payload: (payload["target"], None))
    background = BackgroundTasks()

    first = api.park(background, {"target": "plugin-studio"})
    duplicate = api.park(BackgroundTasks(), {"target": "plugin-studio"})
    conflict = api.wake(BackgroundTasks(), {"target": "plugin-studio"})

    assert duplicate["accepted"] is True
    assert duplicate["alreadyRunning"] is True
    assert duplicate["operationId"] == first["operationId"]
    assert conflict["ok"] is False
    assert "already has a park operation" in conflict["error"]
    assert len(background.tasks) == 1


def test_wake_operation_is_polled_and_releases_profile_lock(monkeypatch):
    monkeypatch.setattr(api, "_validate", lambda payload: (payload["target"], None))
    monkeypatch.setattr(api, "_wake_impl", lambda payload: {"ok": True, "verified": True})
    monkeypatch.setattr(api, "_audit_write", lambda *args: None)

    background = BackgroundTasks()
    accepted = api.wake(background, {"target": "visionmachine"})
    run_background_tasks(background)

    result = api.operation_status(accepted["operationId"])
    assert result["operation"]["status"] == "completed"
    assert result["operation"]["result"]["verified"] is True
    assert "visionmachine" not in api._ACTIVE_OPERATIONS


def test_unknown_operation_returns_a_bounded_error():
    result = api.operation_status("missing-operation")
    assert result == {"ok": False, "error": "operation not found or expired"}
