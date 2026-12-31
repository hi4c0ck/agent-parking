"""Regression tests for Agent Parking lifecycle isolation."""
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
    module_name = "agent_parking_isolation_test"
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
        json.dumps({
            "version": 2,
            "enabled": True,
            "view_profiles": ["worker"],
            "control_profiles": ["worker"],
            "include_future_view": False,
            "include_future_control": False,
        }),
        encoding="utf-8",
    )

    services = types.SimpleNamespace(
        profile="default",
        profile_home=default_home,
        data_dir=data_dir,
        profiles=types.SimpleNamespace(names=["default", "worker"]),
    )
    services.process_env = lambda: {"PATH": os.environ.get("PATH", ""), "HERMES_PROFILE": "default", "HERMES_YOLO": "1", "HERMES_NON_INTERACTIVE": "1"}
    return types.SimpleNamespace(services=services)


def test_unauthorized_target_rejected(plugin_module, tmp_path, monkeypatch):
    """Target without Control permission is rejected."""
    ctx = make_context(tmp_path)
    # Remove control permission
    (Path(ctx.services.data_dir) / "fleet-control.json").write_text(
        json.dumps({"enabled": True, "view_profiles": ["worker"], "control_profiles": []}),
        encoding="utf-8",
    )
    monkeypatch.setattr(plugin_module, "_child", lambda *_args: pytest.fail("CLI must not run"))

    result = plugin_module.lifecycle_submit(
        ctx, {"action": "park", "target_profile": "worker"}
    )
    assert result["ok"] is False


def test_default_profile_rejected(plugin_module, tmp_path, monkeypatch):
    """Default profile cannot be parked or woken (self-parking)."""
    ctx = make_context(tmp_path)
    monkeypatch.setattr(plugin_module, "_child", lambda *_args: pytest.fail("CLI must not run"))

    result = plugin_module.lifecycle_submit(
        ctx, {"action": "park", "target_profile": "default"}
    )
    assert result["ok"] is False


def test_wrong_pid_rejected(plugin_module, tmp_path, monkeypatch):
    """PID identity check rejects wrong PID."""
    root = tmp_path / "hermes"
    default_home = root / "profiles" / "default"
    target_home = root / "profiles" / "worker"
    default_home.mkdir(parents=True, exist_ok=True)
    target_home.mkdir(parents=True, exist_ok=True)
    (target_home / "gateway_state.json").write_text(
        json.dumps({"pid": 101}), encoding="utf-8"
    )
    services = types.SimpleNamespace(profile_home=default_home)
    monkeypatch.setattr(plugin_module, "_standalone", lambda _home: False)
    monkeypatch.setattr(plugin_module, "_runtime_pid", lambda _home: (True, 202))  # wrong PID

    observed = plugin_module._observed_state(services, "worker", target_home)
    assert observed == "unknown"


def test_timeout_rejected_without_state(plugin_module, tmp_path, monkeypatch):
    """CLI timeout without observed state is not success."""
    ctx = make_context(tmp_path)
    monkeypatch.setattr(plugin_module, "_observed_state", lambda *_args, **_kwargs: "unknown")
    monkeypatch.setattr(plugin_module, "_last_active", lambda _home: None)
    monkeypatch.setattr(plugin_module, "_child", lambda *_args: ("hermes", {"PATH": ""}))
    monkeypatch.setattr(
        plugin_module.subprocess, "run",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            plugin_module.subprocess.TimeoutExpired("hermes", plugin_module.CLI_TIMEOUT)
        ),
    )
    monkeypatch.setattr(plugin_module, "_wait_for_state", lambda *_args, **_kwargs: "unknown")

    result = plugin_module.lifecycle_submit(
        ctx, {"action": "park", "target_profile": "worker"}
    )
    assert result["ok"] is False
    assert result["code"] == "hermes_cli_timeout"
    assert result["verified"] is False


def test_child_env_leakage_prevented(plugin_module, tmp_path, monkeypatch):
    """Child environment has HERMES_PROFILE, HERMES_YOLO, HERMES_NON_INTERACTIVE removed."""
    ctx = make_context(tmp_path)
    target_home = tmp_path / "hermes" / "profiles" / "worker"
    target_home.mkdir(parents=True, exist_ok=True)

    executable, env = plugin_module._child(ctx.services, target_home)
    assert env is not None
    assert "HERMES_PROFILE" not in env
    assert "HERMES_YOLO" not in env
    assert "HERMES_NON_INTERACTIVE" not in env
    assert env["HERMES_HOME"] == str(target_home)


def test_env_contains_only_target_context(plugin_module, tmp_path, monkeypatch):
    """Child environment HERMES_HOME points to target, not default."""
    ctx = make_context(tmp_path)
    target_home = tmp_path / "hermes" / "profiles" / "worker"
    target_home.mkdir(parents=True, exist_ok=True)

    executable, env = plugin_module._child(ctx.services, target_home)
    assert env["HERMES_HOME"] == str(target_home)
    assert env["HERMES_HOME"] != str(ctx.services.profile_home)
