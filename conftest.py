import sys
import types

# Stub hermes_sdk for test collection only; production __init__.py requires the real SDK.
_sdk = types.ModuleType("hermes_sdk")
class _TestPlugin:
    def rpc(self, name):
        def register(handler):
            return handler
        return register
_sdk.Plugin = _TestPlugin
sys.modules.setdefault("hermes_sdk", _sdk)
