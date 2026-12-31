"""Regression tests for the Agent SDK lifecycle RPC implementation."""
from __future__ import annotations

import importlib.util
import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parent.parent


@pytest.fixture
def plugin_module(monkeypatch):
    """Stub only SDK declaration registration; production still imports hermes_sdk.Plugin."""
    rpc_handlers = {}

    class TestPlugin:
        def rpc(self, name):
            def register(handler):
                rpc_handlers[name] = handler
                return handler
            return register

    import types
    sdk_module = types.ModuleType("hermes_sdk")
    sdk_module.Plugin = TestPlugin
    monkeypatch.setitem(sys.modules, "hermes_sdk", sdk_module)
    module_name = "agent_parking_test_plugin"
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
    services.process_env = lambda: {"PATH": os.environ.get("PATH", "")}
    return SimpleNamespace(services=services)


def test_sdk_rpc_names_are_registered(plugin_module):
    assert set(plugin_module._test_rpc_handlers) >= {
        "lifecycle.status", "lifecycle.submit", "fleet.access.get", "fleet.access.set"
    }


def test_lifecycle_submit_does_not_claim_success_when_state_did_not_change(
    plugin_module, tmp_path, monkeypatch
):
    ctx = make_context(tmp_path)
    plugin_module._last_active = lambda _home: None
    plugin_module._child = lambda _services, _home: ("hermes", {"PATH": ""})
    monkeypatch.setattr(
        plugin_module.subprocess, "run",
        lambda *args, **kwargs: SimpleNamespace(returncode=0),
    )
    plugin_module._wait_for_state = lambda *args, **kwargs: "unknown"

    result = plugin_module.lifecycle_submit(
        ctx, {"action": "park", "target_profile": "worker"}
    )

    assert result["ok"] is False
    assert result["verified"] is False
    assert result["code"] == "state_not_confirmed"
    assert result["observed"] == "unknown"
    assert result["returncode"] == 0


def test_lifecycle_submit_verifies_only_the_observed_target_state(
    plugin_module, tmp_path, monkeypatch
):
    ctx = make_context(tmp_path)
    plugin_module._last_active = lambda _home: None
    plugin_module._child = lambda _services, _home: ("hermes", {"PATH": ""})
    monkeypatch.setattr(
        plugin_module.subprocess, "run",
        lambda *args, **kwargs: SimpleNamespace(returncode=0),
    )
    plugin_module._wait_for_state = lambda *args, **kwargs: "parked"

    result = plugin_module.lifecycle_submit(
        ctx, {"action": "park", "target_profile": "worker"}
    )

    assert result["ok"] is True
    assert result["verified"] is True
    assert result["state"] == "parked"
    assert result["returncode"] == 0


def test_lifecycle_submit_does_not_hide_cli_failure_without_observed_state(
    plugin_module, tmp_path, monkeypatch
):
    ctx = make_context(tmp_path)
    plugin_module._last_active = lambda _home: None
    plugin_module._child = lambda _services, _home: ("hermes", {"PATH": ""})
    monkeypatch.setattr(
        plugin_module.subprocess, "run",
        lambda *args, **kwargs: SimpleNamespace(returncode=7),
    )
    plugin_module._wait_for_state = lambda *args, **kwargs: "unknown"

    result = plugin_module.lifecycle_submit(
        ctx, {"action": "park", "target_profile": "worker"}
    )

    assert result["ok"] is False
    assert result["verified"] is False
    assert result["code"] == "hermes_cli_failed"
    assert result["returncode"] == 7


def test_recent_activity_refuses_manual_park_without_interrupt(
    plugin_module, tmp_path, monkeypatch
):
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


def test_bulk_idle_refuses_unknown_activity(plugin_module, tmp_path, monkeypatch):
    ctx = make_context(tmp_path)
    monkeypatch.setattr(plugin_module, "_observed_state", lambda *args, **kwargs: "active")
    monkeypatch.setattr(plugin_module, "_last_active", lambda _home: None)
    monkeypatch.setattr(plugin_module, "_child", lambda *_args: pytest.fail("CLI must not run"))

    result = plugin_module.lifecycle_submit(
        ctx, {"action": "park", "target_profile": "worker", "mode": "bulk_idle"}
    )

    assert result["ok"] is False
    assert result["code"] == "activity_unknown"


def test_already_in_expected_state_is_idempotent_without_cli(
    plugin_module, tmp_path, monkeypatch
):
    ctx = make_context(tmp_path)
    plugin_module._observed_state = lambda *args, **kwargs: "parked"
    monkeypatch.setattr(
        plugin_module.subprocess, "run",
        lambda *args, **kwargs: pytest.fail("CLI must not run for an already parked profile"),
    )

    result = plugin_module.lifecycle_submit(
        ctx, {"action": "park", "target_profile": "worker"}
    )

    assert result["ok"] is True
    assert result["verified"] is True
    assert result["already"] is True
    assert result["state"] == "parked"



def test_nonzero_cli_is_not_success_even_if_target_state_is_observed(
    plugin_module, tmp_path, monkeypatch
):
    ctx = make_context(tmp_path)
    plugin_module._observed_state = lambda *args, **kwargs: "unknown"
    plugin_module._last_active = lambda _home: None
    plugin_module._child = lambda _services, _home: ("hermes", {"PATH": ""})
    monkeypatch.setattr(
        plugin_module.subprocess, "run",
        lambda *args, **kwargs: SimpleNamespace(returncode=7),
    )
    plugin_module._wait_for_state = lambda *args, **kwargs: "parked"

    result = plugin_module.lifecycle_submit(
        ctx, {"action": "park", "target_profile": "worker"}
    )

    assert result["ok"] is False
    assert result["verified"] is False
    assert result["code"] == "hermes_cli_failed"
    assert result["stateObserved"] is True
    assert result["observed"] == "parked"


def test_wait_for_state_polls_until_hermes_reports_the_expected_state(
    plugin_module, tmp_path, monkeypatch
):
    states = iter(["unknown", "parked"])
    monkeypatch.setattr(
        plugin_module, "_observed_state", lambda *args, **kwargs: next(states)
    )
    monkeypatch.setattr(plugin_module.time, "sleep", lambda _delay: None)

    result = plugin_module._wait_for_state(
        make_context(tmp_path).services, "worker", tmp_path, "parked", timeout=1
    )

    assert result == "parked"


def test_parked_marker_does_not_confirm_while_live_host_still_serves_profile(
    plugin_module, tmp_path, monkeypatch
):
    root = tmp_path / "hermes"
    default_home = root / "profiles" / "default"
    target_home = root / "profiles" / "worker"
    default_home.mkdir(parents=True)
    target_home.mkdir(parents=True)
    (target_home / "gateway.parked").touch()
    (root / "gateway_state.json").write_text(
        json.dumps({"pid": 12345, "served_profiles": ["worker"], "parked_profiles": {}}),
        encoding="utf-8",
    )
    services = SimpleNamespace(profile_home=default_home)
    monkeypatch.setattr(plugin_module, "_standalone", lambda _home: False)
    monkeypatch.setattr(plugin_module, "_pid_matches", lambda _home, _pid: True)

    observed = plugin_module._observed_state(services, "worker", target_home)

    assert observed == "active"


def test_parked_marker_confirms_after_live_host_removes_profile_from_served_set(
    plugin_module, tmp_path, monkeypatch
):
    root = tmp_path / "hermes"
    default_home = root / "profiles" / "default"
    target_home = root / "profiles" / "worker"
    default_home.mkdir(parents=True)
    target_home.mkdir(parents=True)
    (target_home / "gateway.parked").touch()
    (root / "gateway_state.json").write_text(
        json.dumps({"pid": 12345, "served_profiles": ["default"], "parked_profiles": {}}),
        encoding="utf-8",
    )
    services = SimpleNamespace(profile_home=default_home)
    monkeypatch.setattr(plugin_module, "_standalone", lambda _home: False)
    monkeypatch.setattr(plugin_module, "_pid_matches", lambda _home, _pid: True)

    observed = plugin_module._observed_state(services, "worker", target_home)

    assert observed == "parked"


def test_snapshot_ignores_stale_multiplex_gateway_state(plugin_module, tmp_path, monkeypatch):
    root = tmp_path / "hermes"
    default_home = root / "profiles" / "default"
    target_home = root / "profiles" / "worker"
    default_home.mkdir(parents=True)
    target_home.mkdir(parents=True)
    (root / "gateway_state.json").write_text(
        json.dumps({"pid": 12345, "served_profiles": ["worker"], "parked_profiles": {}}),
        encoding="utf-8",
    )
    services = SimpleNamespace(profile_home=default_home)
    monkeypatch.setattr(plugin_module, "_standalone", lambda _home: False)
    monkeypatch.setattr(plugin_module, "_pid_matches", lambda _home, _pid: False)
    monkeypatch.setattr(plugin_module, "_cron", lambda _home: [])
    monkeypatch.setattr(plugin_module, "_last_active", lambda _home: None)

    snapshot = plugin_module._snapshot(services, "worker", target_home)

    assert snapshot["state"] == "unknown"


def test_standalone_state_is_unknown_when_runtime_probe_is_unavailable(
    plugin_module, tmp_path, monkeypatch
):
    home = tmp_path / "standalone"
    home.mkdir()
    (home / "config.yaml").write_text("gateway:\n  standalone: true\n", encoding="utf-8")
    monkeypatch.setattr(plugin_module, "_runtime_pid", lambda _home: (False, None))

    observed = plugin_module._observed_state(SimpleNamespace(profile_home=home), "worker", home)
    snapshot = plugin_module._snapshot(SimpleNamespace(profile_home=home), "worker", home)

    assert observed == "unknown"
    assert snapshot["state"] == "unknown"


def test_standalone_state_requires_a_matching_live_runtime_pid(
    plugin_module, tmp_path, monkeypatch
):
    home = tmp_path / "standalone"
    home.mkdir()
    (home / "config.yaml").write_text("gateway:\n  standalone: true\n", encoding="utf-8")
    (home / "gateway_state.json").write_text(json.dumps({"pid": 101}), encoding="utf-8")
    services = SimpleNamespace(profile_home=home)
    monkeypatch.setattr(plugin_module, "_runtime_pid", lambda _home: (True, 202))

    assert plugin_module._observed_state(services, "worker", home) == "unknown"
    assert plugin_module._snapshot(services, "worker", home)["state"] == "unknown"

    monkeypatch.setattr(plugin_module, "_runtime_pid", lambda _home: (True, 101))
    assert plugin_module._observed_state(services, "worker", home) == "active"
    assert plugin_module._snapshot(services, "worker", home)["state"] == "active"


def test_standalone_state_is_parked_only_after_runtime_confirms_no_pid(
    plugin_module, tmp_path, monkeypatch
):
    home = tmp_path / "standalone"
    home.mkdir()
    (home / "config.yaml").write_text("gateway:\n  standalone: true\n", encoding="utf-8")
    monkeypatch.setattr(plugin_module, "_runtime_pid", lambda _home: (True, None))

    assert plugin_module._observed_state(SimpleNamespace(profile_home=home), "worker", home) == "parked"


def test_cli_unavailable_never_returns_verified_success(plugin_module, tmp_path, monkeypatch):
    ctx = make_context(tmp_path)
    monkeypatch.setattr(plugin_module, "_observed_state", lambda *_args, **_kwargs: "unknown")
    monkeypatch.setattr(plugin_module, "_last_active", lambda _home: None)
    monkeypatch.setattr(plugin_module, "_child", lambda *_args: (None, None))

    result = plugin_module.lifecycle_submit(ctx, {"action": "park", "target_profile": "worker"})

    assert result["ok"] is False
    assert result["verified"] is False
    assert result["code"] == "hermes_cli_unavailable"
    assert result["operationId"]
    assert result["profile"] == "worker"


def test_cli_timeout_is_success_only_when_live_state_is_confirmed(
    plugin_module, tmp_path, monkeypatch
):
    ctx = make_context(tmp_path)
    monkeypatch.setattr(plugin_module, "_observed_state", lambda *_args, **_kwargs: "unknown")
    monkeypatch.setattr(plugin_module, "_last_active", lambda _home: None)
    monkeypatch.setattr(plugin_module, "_child", lambda *_args: ("hermes", {"PATH": ""}))
    monkeypatch.setattr(
        plugin_module.subprocess,
        "run",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            plugin_module.subprocess.TimeoutExpired("hermes", plugin_module.CLI_TIMEOUT)
        ),
    )
    monkeypatch.setattr(plugin_module, "_wait_for_state", lambda *_args, **_kwargs: "parked")

    result = plugin_module.lifecycle_submit(ctx, {"action": "park", "target_profile": "worker"})

    assert result["ok"] is True
    assert result["verified"] is True
    assert result["timedOut"] is True
    assert result["state"] == "parked"


def test_cli_timeout_without_observed_state_is_not_success(
    plugin_module, tmp_path, monkeypatch
):
    ctx = make_context(tmp_path)
    monkeypatch.setattr(plugin_module, "_observed_state", lambda *_args, **_kwargs: "unknown")
    monkeypatch.setattr(plugin_module, "_last_active", lambda _home: None)
    monkeypatch.setattr(plugin_module, "_child", lambda *_args: ("hermes", {"PATH": ""}))
    monkeypatch.setattr(
        plugin_module.subprocess,
        "run",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            plugin_module.subprocess.TimeoutExpired("hermes", plugin_module.CLI_TIMEOUT)
        ),
    )
    monkeypatch.setattr(plugin_module, "_wait_for_state", lambda *_args, **_kwargs: "unknown")

    result = plugin_module.lifecycle_submit(ctx, {"action": "park", "target_profile": "worker"})

    assert result["ok"] is False
    assert result["verified"] is False
    assert result["code"] == "hermes_cli_timeout"
    assert result["observed"] == "unknown"


def test_transport_profile_does_not_override_target_profile(plugin_module, tmp_path, monkeypatch):
    ctx = make_context(tmp_path)
    plugin_module._last_active = lambda _home: None
    plugin_module._child = lambda _services, _home: ("hermes", {"PATH": ""})
    monkeypatch.setattr(
        plugin_module.subprocess, "run",
        lambda *args, **kwargs: SimpleNamespace(returncode=0),
    )
    plugin_module._wait_for_state = lambda *args, **kwargs: "parked"

    result = plugin_module.lifecycle_submit(
        ctx, {"action": "park", "profile": "default", "target_profile": "worker"}
    )

    assert result["ok"] is True
    assert result["profile"] == "worker"


def test_missing_target_profile_is_rejected(plugin_module, tmp_path, monkeypatch):
    ctx = make_context(tmp_path)
    monkeypatch.setattr(plugin_module, "_child", lambda *_args: pytest.fail("CLI must not run"))

    result = plugin_module.lifecycle_submit(
        ctx, {"action": "park", "profile": "default"}
    )

    assert result["ok"] is False


def test_default_target_is_rejected(plugin_module, tmp_path, monkeypatch):
    ctx = make_context(tmp_path)
    monkeypatch.setattr(plugin_module, "_child", lambda *_args: pytest.fail("CLI must not run"))

    result = plugin_module.lifecycle_submit(
        ctx, {"action": "park", "target_profile": "default"}
    )

    assert result["ok"] is False
