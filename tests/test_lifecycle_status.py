"""Regression tests for the Agent SDK lifecycle status RPC implementation."""
from __future__ import annotations

import importlib.util
import json
import sys
import types
from pathlib import Path
from types import SimpleNamespace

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
    module_name = "agent_parking_status_test"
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
    services = SimpleNamespace(
        profile="default",
        profile_home=default_home,
        data_dir=data_dir,
        profiles=SimpleNamespace(names=["default", "worker"]),
    )
    services.process_env = lambda: {"PATH": ""}
    return SimpleNamespace(services=services)


def test_lifecycle_status_registered(plugin_module):
    assert "lifecycle.status" in plugin_module._test_rpc_handlers


def test_lifecycle_status_authorized_target(plugin_module, tmp_path, monkeypatch):
    ctx = make_context(tmp_path)
    monkeypatch.setattr(plugin_module, "_snapshot", lambda s, n, h: {
        "state": "active", "mode": "multiplex", "lastActive": 1000,
        "cronJobs": 2, "cron": [{"n": "job1"}], "rssMB": None,
        "parked": False, "served": True, "gates": [{"p": "telegram", "s": "up"}],
        "authorized": True,
    })
    result = plugin_module.lifecycle_status(ctx, {"profiles": ["worker"]})
    assert result["ok"] is True
    assert "worker" in result["profiles"]
    assert result["profiles"]["worker"]["authorized"] is True
    assert result["profiles"]["worker"]["gates"] == [{"p": "telegram", "s": "up"}]


def test_lifecycle_status_unauthorized_target(plugin_module, tmp_path, monkeypatch):
    ctx = make_context(tmp_path)
    # Remove worker from allowlist
    (ctx.services.data_dir / "fleet-control.json").write_text(
        json.dumps({"enabled": True, "allowed_profiles": []}),
        encoding="utf-8",
    )
    snapshot_called = {"called": False}
    def track_snapshot(*a, **k):
        snapshot_called["called"] = True
        return {}
    monkeypatch.setattr(plugin_module, "_snapshot", track_snapshot)
    result = plugin_module.lifecycle_status(ctx, {"profiles": ["worker"]})
    assert result["ok"] is True
    assert "worker" in result["profiles"]
    assert result["profiles"]["worker"].get("authorized") is False
    assert snapshot_called["called"] is False


def test_lifecycle_status_no_fleet_control_defaults_fail_closed(plugin_module, tmp_path, monkeypatch):
    """Zero-config: when fleet-control.json is absent, no profiles are allowed
    (fail-closed). Access must be explicitly granted."""
    root = tmp_path / "hermes"
    default_home = root / "profiles" / "default"
    worker_home = root / "profiles" / "worker"
    default_home.mkdir(parents=True)
    worker_home.mkdir(parents=True)
    data_dir = tmp_path / "plugin-data"
    data_dir.mkdir()
    # Note: no fleet-control.json is created here.
    services = SimpleNamespace(
        profile="default",
        profile_home=default_home,
        data_dir=data_dir,
        profiles=SimpleNamespace(names=["default", "worker"]),
    )
    services.process_env = lambda: {"PATH": ""}
    ctx = SimpleNamespace(services=services)
    monkeypatch.setattr(plugin_module, "_snapshot", lambda s, n, h: {
        "state": "active", "mode": "multiplex", "lastActive": 1000,
        "cronJobs": 2, "cron": [{"n": "job1"}], "rssMB": None,
        "parked": False, "served": True, "gates": [{"p": "telegram", "s": "up"}],
        "authorized": True,
    })
    result = plugin_module.lifecycle_status(ctx, {"profiles": ["worker"]})
    assert result["ok"] is True
    # Fail-closed: _has_view returns False → PermissionError → authorized: False.
    assert "worker" in result["profiles"]
    assert result["profiles"]["worker"]["authorized"] is False


def test_lifecycle_status_unknown_profile(plugin_module, tmp_path, monkeypatch):
    ctx = make_context(tmp_path)
    result = plugin_module.lifecycle_status(ctx, {"profiles": ["nonexistent"]})
    assert result["ok"] is True
    assert "nonexistent" in result["profiles"]
    assert result["profiles"]["nonexistent"].get("error") is not None


def test_schedule_display_fallback(plugin_module):
    """Test _schedule_display fallback from schedule dict."""
    # Test schedule dict with display
    assert plugin_module._schedule_display({"schedule": {"display": "every day at 09:00"}}) == "every day at 09:00"
    # Test schedule dict with value
    assert plugin_module._schedule_display({"schedule": {"value": "30m"}}) == "30m"
    # Test schedule dict with expr
    assert plugin_module._schedule_display({"schedule": {"expr": "*/15 * * * *"}}) == "*/15 * * * *"
    # Test schedule dict with run_at
    assert plugin_module._schedule_display({"schedule": {"run_at": "2026-01-01T00:00:00"}}) == "2026-01-01T00:00:00"
    # Test schedule string
    assert plugin_module._schedule_display({"schedule": "weekly"}) == "weekly"
    # Test schedule_display direct
    assert plugin_module._schedule_display({"schedule_display": "direct"}) == "direct"
    # Test schedule empty dict
    assert plugin_module._schedule_display({"schedule": {}}) == ""
    # Test no schedule
    assert plugin_module._schedule_display({}) == ""


def test_profile_gates_multiplex_keys(plugin_module):
    """Multiplex <profile>:<platform> keys scoped to correct profile."""
    host_platforms = {
        "worker:telegram": {"state": "connected"},
        "worker:discord": {"state": "retrying"},
        "default:email": {"state": "connected"},
    }
    result = plugin_module._profile_gates("worker", False, host_platforms, {}, False)
    assert len(result) == 2
    names = {g["p"] for g in result}
    assert "telegram" in names
    assert "discord" in names
    assert "email" not in names


def test_profile_gates_default_bare_keys(plugin_module):
    """Default profile uses bare platform keys from host."""
    host_platforms = {
        "telegram": {"state": "connected"},
        "discord": {"state": "connected"},
    }
    result = plugin_module._profile_gates("default", False, host_platforms, {}, False)
    assert len(result) == 2


def test_profile_gates_standalone_bare_keys(plugin_module):
    """Standalone profile uses its own bare platform keys."""
    own_platforms = {
        "signal": {"state": "connected"},
        "matrix": {"state": "down"},
    }
    result = plugin_module._profile_gates("worker", False, {}, own_platforms, True)
    assert len(result) == 2


def test_profile_gates_parked_silences(plugin_module):
    """Parked profile gets silent for all adapters."""
    host_platforms = {
        "worker:telegram": {"state": "connected"},
        "worker:discord": {"state": "connected"},
    }
    result = plugin_module._profile_gates("worker", True, host_platforms, {}, False)
    assert len(result) == 2
    for g in result:
        assert g["s"] == "silent"


def test_profile_gates_no_limit(plugin_module):
    """No [:4] limit on gateway icons."""
    host_platforms = {}
    for i in range(21):
        host_platforms[f"worker:p{i}"] = {"state": "connected"}
    result = plugin_module._profile_gates("worker", False, host_platforms, {}, False)
    assert len(result) == 21


def test_profile_gates_unknown_state(plugin_module):
    """Unknown platform state maps to unknown."""
    host_platforms = {"worker:weird": {"state": "unknown"}}
    result = plugin_module._profile_gates("worker", False, host_platforms, {}, False)
    assert len(result) == 1
    assert result[0]["s"] == "unknown"
