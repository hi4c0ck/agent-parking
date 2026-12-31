# Environment configuration

Agent Parking has a small deployment-time environment surface. The plugin does not load a `.env` file and does not require API keys, bot tokens or third-party service credentials of its own. Hermes remains responsible for model/provider credentials and profile configuration.

## Variables used by `tools/deploy.sh`

| Variable | Purpose | Default / notes |
|---|---|---|
| `HERMES_HOME` | Selects the Hermes installation root receiving the plugin files. | Windows Git Bash: `$HOME/AppData/Local/hermes`; macOS/Linux/WSL: `$HOME/.hermes`. A `profiles/<name>` path is normalized to its root. |
| `HERMES_PYTHON` | Selects the Python executable used to update and validate the root `config.yaml`. | Preferred variable. The interpreter must be on `PATH` or an executable path and must have PyYAML installed. |
| `HERMES_PY` | Legacy alias for `HERMES_PYTHON`. | Supported for compatibility; prefer `HERMES_PYTHON`. |

The helper detects Windows Git Bash/MSYS/Cygwin, macOS, Linux and WSL. On Windows it requires `cygpath` to canonicalize the root path.

### Bash examples

macOS / Linux / WSL:

```bash
export HERMES_HOME="$HOME/.hermes"
export HERMES_PYTHON="python3"
python3 -m pip install -r requirements-deploy.txt
sh tools/deploy.sh --dry-run
```

Windows Git Bash:

```bash
export HERMES_HOME="$LOCALAPPDATA/hermes"
export HERMES_PYTHON="python"
python -m pip install -r requirements-deploy.txt
sh tools/deploy.sh --dry-run
```

The deployment script reads inherited process environment variables. It does not automatically source `.env`, `.env.local` or shell profile files.

## Runtime configuration

Runtime configuration is handled by Hermes and the plugin's own data file:

- Hermes root `config.yaml`: enables the Python plugin through `plugins.enabled`.
- Each Hermes profile's configuration: controls gateway topology and other Hermes runtime settings. Agent Parking reads the profile mode when reporting behavior; it does not rewrite `gateway.standalone`.
- Agent Parking `fleet-control.json`: per-profile View/Control grants, stored in the SDK-provided plugin data directory.
- `cron/jobs.json`: read-only source for cron preview.
- `state.db`: read-only source for profile last-activity time.

Do not put model-provider keys, messaging bot tokens or other Hermes credentials in an Agent Parking `.env` file. They belong in the relevant Hermes profile configuration/secret store.

## Development and CI environment

| Task | Runtime | Dependencies |
|---|---|---|
| Desktop build | Node.js 20 | `npm ci` (`esbuild` is a development dependency) |
| JavaScript unit tests | Node.js 20 | Node built-in test runner; no browser required |
| Python tests | Python 3.11 in CI (`.python-version`) | `requirements-dev.txt`: `pytest`, `fastapi`, `httpx`, plus deployment dependency; test `conftest.py` stubs `hermes_sdk` for collection |
| Deploy helper config update | Python 3 | `requirements-deploy.txt`: `PyYAML` |
| Version consistency | Python 3 | Standard library only |

`.nvmrc` and `.python-version` record the local toolchain defaults. No `.env.example` is supplied intentionally: there is no dotenv loader, and shipping a dotenv-shaped file that the scripts silently ignore would be misleading. Use shell `export` statements or the platform's environment-variable UI when overriding deployment paths.
