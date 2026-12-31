"""Regression tests for Agent Parking Fleet Access (fail-closed)."""
from __future__ import annotations

import importlib.util
import json
import sys
import types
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
    module_name = "agent_parking_fleet_test"
    sys.modules.pop(module_name, None)
    spec = importlib.util.spec_from_file_location(module_name, ROOT / "__init__.py")
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    module._test_rpc_handlers = rpc_handlers
    return module


def make_context(tmp_path, profile_names=None, config=None):
    """Create a services-like context for _load_fleet_access."""
    if profile_names is None:
        profile_names = []
    data_dir = tmp_path / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    services = types.SimpleNamespace()
    services.data_dir = str(data_dir)
    services.profile = "default"
    services.profile_home = str(tmp_path / "profiles" / "default")
    services.profiles = types.SimpleNamespace(names=tuple(profile_names))
    if config is not None:
        (data_dir / "fleet-control.json").write_text(
            json.dumps(config), encoding="utf-8"
        )
    return services


def test_missing_config_fail_closed(plugin_module, tmp_path):
    """No config file → no access for any profile."""
    services = make_context(tmp_path, ["alpha", "beta"])
    cfg = plugin_module._load_fleet_access(services)
    assert cfg["view_profiles"] == []
    assert cfg["control_profiles"] == []
    assert cfg["include_future_view"] is False
    assert cfg["include_future_control"] is False


def test_empty_file_fail_closed(plugin_module, tmp_path):
    """Empty file → fail-closed."""
    services = make_context(tmp_path, ["alpha"])
    (Path(services.data_dir) / "fleet-control.json").write_text("", encoding="utf-8")
    cfg = plugin_module._load_fleet_access(services)
    assert cfg["view_profiles"] == []
    assert cfg["control_profiles"] == []
    assert cfg["include_future_view"] is False


def test_malformed_json_fail_closed(plugin_module, tmp_path):
    """Malformed JSON → fail-closed."""
    services = make_context(tmp_path, ["alpha"])
    (Path(services.data_dir) / "fleet-control.json").write_text("{bad json", encoding="utf-8")
    cfg = plugin_module._load_fleet_access(services)
    assert cfg["view_profiles"] == []
    assert cfg["control_profiles"] == []
    assert cfg["include_future_view"] is False


def test_non_dict_json_fail_closed(plugin_module, tmp_path):
    """Non-dict JSON (e.g. list) → fail-closed."""
    services = make_context(tmp_path, ["alpha"])
    (Path(services.data_dir) / "fleet-control.json").write_text("[1,2,3]", encoding="utf-8")
    cfg = plugin_module._load_fleet_access(services)
    assert cfg["view_profiles"] == []
    assert cfg["control_profiles"] == []
    assert cfg["include_future_view"] is False


def test_explicit_view_control_preserved(plugin_module, tmp_path):
    """Explicit config with separate View and Control → preserved."""
    config = {
        "version": 2,
        "enabled": True,
        "view_profiles": ["alpha", "beta"],
        "control_profiles": ["alpha"],
        "include_future_view": False,
        "include_future_control": False,
    }
    services = make_context(tmp_path, ["alpha", "beta"], config=config)
    cfg = plugin_module._load_fleet_access(services)
    assert "alpha" in cfg["view_profiles"]
    assert "beta" in cfg["view_profiles"]
    assert "alpha" in cfg["control_profiles"]
    assert "beta" not in cfg["control_profiles"]


def test_control_implies_view(plugin_module, tmp_path):
    """Control profiles are always added to view profiles."""
    config = {
        "version": 2,
        "enabled": True,
        "view_profiles": [],
        "control_profiles": ["alpha"],
        "include_future_view": False,
        "include_future_control": False,
    }
    services = make_context(tmp_path, ["alpha"], config=config)
    cfg = plugin_module._load_fleet_access(services)
    assert "alpha" in cfg["view_profiles"]
    assert "alpha" in cfg["control_profiles"]


def test_future_access_disabled_by_default(plugin_module, tmp_path):
    """Future access flags default to False."""
    config = {
        "version": 2,
        "enabled": True,
        "view_profiles": ["alpha"],
        "control_profiles": [],
        "include_future_view": True,
        "include_future_control": True,
    }
    services = make_context(tmp_path, ["alpha"], config=config)
    cfg = plugin_module._load_fleet_access(services)
    # Future flags should be preserved as-is from explicit config
    assert cfg["include_future_view"] is True
    assert cfg["include_future_control"] is True


def test_prune_stale_profiles(plugin_module, tmp_path):
    """Profiles no longer in roster are pruned from view/control."""
    config = {
        "version": 2,
        "enabled": True,
        "view_profiles": ["alpha", "stale_profile"],
        "control_profiles": ["alpha", "stale_profile"],
        "include_future_view": False,
        "include_future_control": False,
    }
    services = make_context(tmp_path, ["alpha"], config=config)
    cfg = plugin_module._load_fleet_access(services)
    assert "stale_profile" not in cfg["view_profiles"]
    assert "stale_profile" not in cfg["control_profiles"]
    assert "alpha" in cfg["view_profiles"]


def test_default_never_in_grants(plugin_module, tmp_path):
    """Default profile is never in view/control grant lists."""
    config = {
        "version": 2,
        "enabled": True,
        "view_profiles": ["default", "alpha"],
        "control_profiles": ["default", "alpha"],
        "include_future_view": False,
        "include_future_control": False,
    }
    services = make_context(tmp_path, ["alpha"], config=config)
    cfg = plugin_module._load_fleet_access(services)
    assert "default" not in cfg["view_profiles"]
    assert "default" not in cfg["control_profiles"]


def test_v2_string_profile_list_fails_closed(plugin_module, tmp_path):
    """A string is not interpreted as an iterable list of profile names."""
    config = {
        "version": 2, "enabled": True,
        "view_profiles": "alpha", "control_profiles": [],
        "include_future_view": True, "include_future_control": True,
    }
    services = make_context(tmp_path, ["alpha", "a", "l", "p", "h"], config=config)
    cfg = plugin_module._load_fleet_access(services)
    assert cfg["view_profiles"] == []
    assert cfg["control_profiles"] == []
    assert cfg["include_future_view"] is False
    assert cfg["include_future_control"] is False


def test_v2_invalid_profile_entry_fails_closed(plugin_module, tmp_path):
    """One malformed grant entry invalidates the whole policy."""
    config = {
        "version": 2, "enabled": True,
        "view_profiles": ["alpha", 7], "control_profiles": [],
        "include_future_view": False, "include_future_control": False,
    }
    services = make_context(tmp_path, ["alpha"], config=config)
    cfg = plugin_module._load_fleet_access(services)
    assert cfg["view_profiles"] == []
    assert cfg["control_profiles"] == []
    assert cfg["enabled"] is False


def test_unsupported_policy_version_fails_closed(plugin_module, tmp_path):
    """Unknown policy versions are not treated as legacy version 1."""
    config = {"version": 3, "enabled": True, "allowed_profiles": ["alpha"]}
    services = make_context(tmp_path, ["alpha"], config=config)
    cfg = plugin_module._load_fleet_access(services)
    assert cfg["view_profiles"] == []
    assert cfg["control_profiles"] == []
    assert cfg["enabled"] is False


def test_legacy_wildcard_migration_fails_closed(plugin_module, tmp_path):
    """Legacy wildcard access is discarded and persisted as a closed v2 policy."""
    config = {"version": 1, "enabled": True, "allowed_profiles": ["*"]}
    services = make_context(tmp_path, ["alpha", "beta"], config=config)
    cfg = plugin_module._load_fleet_access(services)
    assert cfg["view_profiles"] == []
    assert cfg["control_profiles"] == []
    assert cfg["include_future_view"] is False
    assert cfg["include_future_control"] is False
    saved = json.loads((Path(services.data_dir) / "fleet-control.json").read_text(encoding="utf-8"))
    assert saved["version"] == 2
    assert saved["enabled"] is False


def test_legacy_explicit_allowlist_migrates(plugin_module, tmp_path):
    """Explicit legacy names migrate; stale roster names are pruned."""
    config = {"version": 1, "enabled": True, "allowed_profiles": ["alpha", "stale"]}
    services = make_context(tmp_path, ["alpha"], config=config)
    cfg = plugin_module._load_fleet_access(services)
    assert cfg["view_profiles"] == ["alpha"]
    assert cfg["control_profiles"] == ["alpha"]
    assert cfg["include_future_view"] is False
    assert cfg["include_future_control"] is False


def test_future_control_implies_future_view(plugin_module, tmp_path):
    """A future profile with Control must also receive View."""
    config = {
        "version": 2, "enabled": True,
        "view_profiles": [], "control_profiles": [],
        "include_future_view": False, "include_future_control": True,
    }
    services = make_context(tmp_path, ["alpha"], config=config)
    cfg = plugin_module._load_fleet_access(services)
    assert cfg["include_future_control"] is True
    assert cfg["include_future_view"] is True


def test_fleet_access_set_future_control_implies_view(plugin_module, tmp_path):
    """The setter persists a View grant whenever future Control is enabled."""
    services = make_context(tmp_path, ["alpha"])
    ctx = types.SimpleNamespace(services=services)
    result = plugin_module.fleet_access_set(
        ctx,
        {"enabled": True, "include_future_view": False, "include_future_control": True},
    )
    assert result["ok"] is True
    assert result["permissions"]["include_future_control"] is True
    assert result["permissions"]["include_future_view"] is True
