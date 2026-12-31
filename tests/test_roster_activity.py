"""Regression tests for Agent Parking roster and activity safety."""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import types
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent


@pytest.fixture
def plugin_module(monkeypatch):
    rpc_handlers = {}

    class TestPlugin:
        def rpc(self, name):
            def register(handler):
                rpc_handlers[name] = handler
                return handler
            return register

    sdk_module = types.ModuleType("hermes_sdk")
    sdk_module.Plugin = TestPlugin
    monkeypatch.setitem(sys.modules, "hermes_sdk", sdk_module)
    module_name = "agent_parking_roster_test"
    sys.modules.pop(module_name, None)
    spec = importlib.util.spec_from_file_location(module_name, ROOT / "__init__.py")
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    module._test_rpc_handlers = rpc_handlers
    return module


def make_context(tmp_path):
    root = tmp_path / "hermes"
    default_home = root / "profiles" / "default"
    worker_home = root / "profiles" / "worker"
    default_home.mkdir(parents=True)
    worker_home.mkdir(parents=True)
    data_dir = tmp_path / "plugin-data"
    data_dir.mkdir()

    (data_dir / "fleet-control.json").write_text(
        json.dumps({"enabled": True, "allowed_profiles": ["worker"]}),
        encoding="utf-8",
    )

    services = types.SimpleNamespace(
        profile="default",
        profile_home=default_home,
        data_dir=data_dir,
        profiles=types.SimpleNamespace(names=["default", "worker"]),
    )
    services.process_env = lambda: {"PATH": os.environ.get("PATH", "")}
    return types.SimpleNamespace(services=services)


def test_lifecycle_status_excludes_missing_activity(plugin_module, tmp_path, monkeypatch):
    """Profiles with None lastActive are excluded from status response."""
    ctx = make_context(tmp_path)
    plugin_module._last_active = lambda _home: None
    plugin_module._target_home = lambda _svc, name: tmp_path / "hermes" / "profiles" / name
    monkeypatch.setattr(plugin_module, "_standalone", lambda _home: False)
    monkeypatch.setattr(plugin_module, "_pid_matches", lambda _home, _pid: False)
    monkeypatch.setattr(plugin_module, "_cron", lambda _home: [])
    monkeypatch.setattr(plugin_module, "_json", lambda _p: {})

    result = plugin_module.lifecycle_status(ctx, {"profiles": ["worker"]})
    assert result["ok"] is True
    assert "worker" not in result["profiles"]


def test_lifecycle_status_starts_empty_each_call(plugin_module, tmp_path, monkeypatch):
    """Roster refresh starts empty — no stale entries reused."""
    ctx = make_context(tmp_path)
    calls = []

    def fake_snapshot(svc, name, home):
        calls.append(name)
        return {
            "state": "active", "lastActive": time.time(), "cronJobs": 0,
            "cron": [], "rssMB": None, "parked": False, "served": True,
            "gates": [], "authorized": True,
        }

    monkeypatch.setattr(plugin_module, "_snapshot", fake_snapshot)
    plugin_module._target_home = lambda _svc, name: tmp_path / "hermes" / "profiles" / name

    result1 = plugin_module.lifecycle_status(ctx, {"profiles": ["worker"]})
    assert "worker" in result1["profiles"]

    # Second call with different profile list — first call's entries must not persist.
    result2 = plugin_module.lifecycle_status(ctx, {"profiles": ["other"]})
    assert "other" in result2["profiles"]
    assert "worker" not in result2["profiles"]
    # Each call evaluates snapshots fresh (not cached from previous call).
    assert calls.count("other") == 1


def test_bulk_idle_refuses_unknown_activity(plugin_module, tmp_path, monkeypatch):
    """Bulk idle refuses when activity age is unknown."""
    ctx = make_context(tmp_path)
    monkeypatch.setattr(plugin_module, "_observed_state", lambda *args, **kwargs: "active")
    monkeypatch.setattr(plugin_module, "_last_active", lambda _home: None)
    monkeypatch.setattr(plugin_module, "_child", lambda *_args: pytest.fail("CLI must not run"))

    result = plugin_module.lifecycle_submit(
        ctx, {"action": "park", "target_profile": "worker", "mode": "bulk_idle"}
    )
    assert result["ok"] is False
    assert result["code"] == "activity_unknown"


def test_bulk_idle_refuses_under_24h(plugin_module, tmp_path, monkeypatch):
    """Bulk idle refuses when profile active < 24h ago."""
    ctx = make_context(tmp_path)
    monkeypatch.setattr(plugin_module, "_observed_state", lambda *args, **kwargs: "active")
    monkeypatch.setattr(plugin_module, "_last_active", lambda _home: __import__("time").time() - 3600)
    monkeypatch.setattr(plugin_module, "_child", lambda *_args: pytest.fail("CLI must not run"))

    result = plugin_module.lifecycle_submit(
        ctx, {"action": "park", "target_profile": "worker", "mode": "bulk_idle"}
    )
    assert result["ok"] is False
    assert result["code"] == "not_idle_24h"


def test_bulk_idle_refuses_interrupt(plugin_module, tmp_path, monkeypatch):
    """Bulk idle mode cannot use interrupt."""
    ctx = make_context(tmp_path)
    monkeypatch.setattr(plugin_module, "_observed_state", lambda *args, **kwargs: "active")
    monkeypatch.setattr(plugin_module, "_last_active", lambda _home: __import__("time").time() - 86400 * 2)
    monkeypatch.setattr(plugin_module, "_child", lambda *_args: pytest.fail("CLI must not run"))

    result = plugin_module.lifecycle_submit(
        ctx, {"action": "park", "target_profile": "worker", "mode": "bulk_idle", "interrupt": True}
    )
    assert result["ok"] is False
    assert result["code"] == "ValueError" or "interrupt" in str(result).lower() or result.get("code") == "invalid"


def test_manual_recent_activity_refused_without_interrupt(plugin_module, tmp_path, monkeypatch):
    """Manual park with recent activity (<120s) refused unless interrupt=True."""
    ctx = make_context(tmp_path)
    monkeypatch.setattr(plugin_module, "_observed_state", lambda *args, **kwargs: "active")
    monkeypatch.setattr(plugin_module, "_last_active", lambda _home: __import__("time").time() - 10)
    monkeypatch.setattr(plugin_module, "_child", lambda *_args: pytest.fail("CLI must not run"))

    result = plugin_module.lifecycle_submit(
        ctx, {"action": "park", "target_profile": "worker"}
    )
    assert result["ok"] is False
    assert result["code"] == "recent_activity"
    assert result["refused"] == "recent"


def test_force_park_interrupts_recent_activity(plugin_module, tmp_path, monkeypatch):
    """Force Park (interrupt=True) overrides 120s protection."""
    ctx = make_context(tmp_path)
    monkeypatch.setattr(plugin_module, "_observed_state", lambda *args, **kwargs: "active")
    monkeypatch.setattr(plugin_module, "_last_active", lambda _home: __import__("time").time() - 10)
    monkeypatch.setattr(plugin_module, "_child", lambda *_args: ("hermes", {"PATH": ""}))
    monkeypatch.setattr(plugin_module.subprocess, "run", lambda *a, **k: types.SimpleNamespace(returncode=0))
    monkeypatch.setattr(plugin_module, "_wait_for_state", lambda *a, **k: "parked")

    result = plugin_module.lifecycle_submit(
        ctx, {"action": "park", "target_profile": "worker", "interrupt": True}
    )
    assert result["ok"] is True
    assert result["verified"] is True
