# Installation and deployment

This guide describes the supported repository deployment path for Agent Parking `0.3.0`.

## Before you start

- Hermes Agent `1.1.2` or newer.
- Hermes Desktop with Desktop plugin support.
- A Hermes home with a root `config.yaml` containing a `plugins.enabled` list.
- Node.js 20 + npm to build the bundle.
- Python 3 + PyYAML for the deployment helper's idempotent config update.
- On Windows, Git Bash with `cygpath` available.

The default Hermes root is normally:

| Platform | Default root |
|---|---|
| Windows | `%LOCALAPPDATA%\hermes` (normally `C:\Users\<user>\AppData\Local\hermes`) |
| macOS | `~/.hermes` |
| Linux | `~/.hermes` |
| WSL | `~/.hermes` inside the WSL filesystem |

`HERMES_HOME` can override the default. The deployment helper accepts either the Hermes root or a profile home. A profile path ending in `profiles/<name>` is normalized to its root.

## Build and deploy

From the repository root:

```bash
npm ci
npm run build
python -m pip install -r requirements-deploy.txt

# First inspect the planned destinations.
sh tools/deploy.sh --dry-run

# Deploy both halves and enable the Python plugin.
sh tools/deploy.sh

# Verify every managed file.
sh tools/deploy.sh --check
```

Use a custom root like this:

```bash
HERMES_HOME="$HOME/.hermes" sh tools/deploy.sh --dry-run
HERMES_HOME="$HOME/.hermes" sh tools/deploy.sh
HERMES_HOME="$HOME/.hermes" sh tools/deploy.sh --check
```

### Windows / Git Bash

Run the script inside Git Bash, not directly in PowerShell or Command Prompt. Example:

```bash
export HERMES_HOME="$LOCALAPPDATA/hermes"
export HERMES_PYTHON="python"
python -m pip install -r requirements-deploy.txt
sh tools/deploy.sh --dry-run
sh tools/deploy.sh
sh tools/deploy.sh --check
```

The script uses `cygpath` to convert paths between the Bash and native Windows representations. A plain POSIX shell without `cygpath` is not sufficient for the Windows path branch.

### macOS / Linux / WSL

```bash
export HERMES_HOME="$HOME/.hermes"
export HERMES_PYTHON="python3"
python3 -m pip install -r requirements-deploy.txt
sh tools/deploy.sh --dry-run
sh tools/deploy.sh
sh tools/deploy.sh --check
```

## Files installed

The helper writes this layout under the Hermes root:

```text
<HERMES_HOME>/
├── config.yaml                         # adds agent-parking to plugins.enabled
├── desktop-plugins/
│   └── agent-parking/
│       ├── plugin.js                   # generated Desktop bundle
│       └── car_reference.png           # copied if present in the checkout
└── plugins/
    └── agent-parking/
        ├── __init__.py                 # Agent SDK RPC entry point
        ├── plugin.yaml                 # plugin discovery manifest
        └── dashboard/
            ├── manifest.json           # dashboard API manifest
            └── plugin_api.py           # read-only status API
```

The Desktop and Python plugin halves are independently loaded from these locations. The Desktop folder is deliberately standalone. **Do not add `.hermes-package.json`** to `desktop-plugins/agent-parking/`; the deployment helper removes it.

Do not create duplicate copies under every named profile. The root plugin is the default-profile controller; the SDK routes lifecycle calls to the selected target profile.

## What the helper changes

- Copies the generated Desktop bundle and the three Python-side source/manifest files into the locations above.
- Removes `.hermes-package.json` from the Desktop plugin folder.
- Adds one `agent-parking` item to the root `plugins.enabled` list, handling empty inline, populated inline and block-style YAML list forms without reformatting the rest of the file.
- Does not install a separate service or daemon.

The helper rejects unsafe root paths and symlinked managed destinations. `--dry-run` and `--check` are read-only. `--check` returns a non-zero exit status if a managed file is absent, differs from the checkout or if the Desktop package marker is present.

## After deployment

1. Reload Desktop plugins from the Hermes command palette or restart Hermes Desktop.
2. Open the Agent Parking pane from the **default** profile to manage the fleet.
3. Open **FLEET** to review View/Control access.
4. Check that the roster, status chips and adapter/cron indicators populate.
5. Test Park/Wake with a non-critical profile first.

The dashboard half is enabled by the deployment helper in the root configuration. If it is not loaded, confirm `plugins.enabled` and inspect the Hermes plugin host logs.

## Upgrade

Pull the desired repository revision, then repeat:

```bash
npm ci
npm run build
sh tools/deploy.sh --dry-run
sh tools/deploy.sh
sh tools/deploy.sh --check
```

Reload Desktop plugins after deployment. If the helper reports a mismatch, do not edit the installed bundle by hand; rebuild and redeploy from the canonical source.

## Uninstall / rollback

The deployment helper does not currently provide an uninstall command. For removal, disable the Python plugin through Hermes plugin configuration and remove only the Agent Parking installation directories after confirming they belong to this plugin:

- `<HERMES_HOME>/desktop-plugins/agent-parking/`
- `<HERMES_HOME>/plugins/agent-parking/`

Remove the `agent-parking` entry from the root `plugins.enabled` list. Preserve the plugin data directory and `audit.jsonl` until you have decided whether to retain the local audit record. Never delete Hermes profile directories, `state.db`, session history or `gateway_state.json` as part of uninstalling Agent Parking.
