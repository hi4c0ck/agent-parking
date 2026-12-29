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


def test_lifecycle_status_unknown_profile(plugin_module, tmp_path, monkeypatch):
    ctx = make_context(tmp_path)
    result = plugin_module.lifecycle_status(ctx, {"profiles": ["nonexistent"]})
    assert result["ok"] is True
    assert "nonexistent" in result["profiles"]
    assert result["profiles"]["nonexistent"].get("error") is not None
