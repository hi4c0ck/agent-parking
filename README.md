# Agent Parking

**A local control centre for Hermes Agent profiles.** See which profiles are served, which are parked, how long they have been idle, which adapters and cron jobs are active, and control profile availability from a compact parking-lot pane.

Each profile is rendered as a parking bay with a pixel car, profile identity, gateway indicators and quick actions. The pane also includes a full-window 8-bit Drive mode.

> **Current repository version:** `0.3.0`  
> **Minimum Hermes version:** `1.1.2`  
> **License:** MIT  
> **Repository:** <https://github.com/hi4c0ck/agent-parking>

![Agent Parking catalogue banner](docs/media/catalogue-banner.jpg)

## What it does

- **Fleet overview:** profile roster, served/parked state, real last-activity age, adapter state, cron preview and gateway-level memory metrics.
- **Park / wake:** take a named profile's adapters and future cron dispatch offline, then bring it back.
- **Bulk idle parking:** park eligible profiles whose last recorded activity is more than 24 hours old.
- **Quick actions:** open a profile popup to park/unpark or start a new chat in that profile.
- **Serialized actions:** park/wake requests run through a FIFO queue. A status refresh does not overwrite the state of a bay while its animation/action is in progress.
- **Health feedback:** degraded or unavailable backend state is visible; unsafe actions are refused rather than represented as successful.
- **Drive mode:** animated 8-bit road scene, car suspension, changing scenery and a three-tone palette.
- **Ambient controls:** FX and ZOO toggles, visual-cache reload and horizontal lot panning when bays overflow.

The full visual walkthrough is in [docs/plugin.md](docs/plugin.md).

## Important behavior: parking is not always memory reclamation

Hermes can run profiles through one shared multiplexing gateway. In that topology, parking a profile does **not** stop the shared gateway process and does not promise to reclaim RAM. It marks the profile parked, takes its messaging adapters out of service and excludes its cron jobs from future dispatch. Work that was already dispatched may continue.

A profile configured as a separate standalone gateway has its own process. Stopping that process can release its process memory, but it uses a different, more resource-intensive topology.

Agent Parking reports one total gateway footprint in multiplex mode. It does not invent a per-profile RAM number when all profiles share one process. See [Operations and troubleshooting](docs/OPERATIONS.md#memory-and-multiplexing).

## Requirements

### Runtime

- Hermes Agent **1.1.2 or newer** with the Desktop plugin runtime and Plugin SDK profile-routing/RPC APIs.
- The Agent Parking Python plugin must be installed in the Hermes root home and enabled for the **default profile**, which acts as the cross-profile controller.
- Node.js 20 and npm are required only to build and test the repository.
- Python 3 is required by the deployment helper. PyYAML is required when the helper updates `plugins.enabled` in `config.yaml`.

The project does not require a separate database, service, daemon, cloud account, or third-party API.

## Installation

The recommended path is the repository deployment helper. It installs the desktop and Python pieces into their separate Hermes plugin locations and enables the Python plugin in the root `config.yaml`.

```bash
git clone https://github.com/hi4c0ck/agent-parking.git
cd agent-parking

# Build the generated Desktop runtime bundle.
npm ci
npm run build

# Needed by tools/deploy.sh when it edits Hermes config.yaml.
python -m pip install -r requirements-deploy.txt

# Inspect the target first, then deploy.
sh tools/deploy.sh --dry-run
sh tools/deploy.sh

# Confirm deployed files match this checkout.
sh tools/deploy.sh --check
```

After deployment, reload Desktop plugins from Hermes' command palette (or restart Desktop). The pane should appear in the Desktop plugin area.

### Select a non-default Hermes home

`tools/deploy.sh` uses the normal Hermes home for the current OS unless `HERMES_HOME` is set. For a custom location:

```bash
HERMES_HOME="$HOME/.hermes" sh tools/deploy.sh --dry-run
HERMES_HOME="$HOME/.hermes" sh tools/deploy.sh
```

On Windows, run the helper from **Git Bash**. It uses `cygpath` to translate Windows paths. Set `HERMES_HOME` to the Hermes root (normally `%LOCALAPPDATA%/hermes`), not to a profile's subfolder. If you do pass `.../profiles/<name>`, the helper normalizes it back to the root.

See [Installation](docs/INSTALLATION.md) and [Environment configuration](docs/ENVIRONMENT.md) for platform-specific commands and the exact installation layout.

## Two independently loaded plugin halves

Agent Parking consists of three runtime pieces which live in two Hermes plugin trees:

| Piece | Repository source | Installed location | Responsibility |
|---|---|---|---|
| Desktop pane | `desktop/plugin.js` (built from `src/desktop/plugin.js`) | `HERMES_HOME/desktop-plugins/agent-parking/plugin.js` | Canvas UI, profile roster, visual state, quick actions and lifecycle RPC client |
| Agent SDK plugin | `__init__.py`, `plugin.yaml` | `HERMES_HOME/plugins/agent-parking/` | Lifecycle and fleet-access RPC methods; invokes the local Hermes CLI for park/wake |
| Dashboard API | `dashboard/plugin_api.py`, `dashboard/manifest.json` | `HERMES_HOME/plugins/agent-parking/dashboard/` | Read-only status/metrics API used by the pane |

These locations are intentionally separate. The deployed Desktop directory must remain a **standalone plugin folder**: do not add `.hermes-package.json` to it. The deployment script removes that marker because it changes how Hermes Desktop treats the directory and can prevent a new plugin incarnation from activating on reload.

The helper enables `agent-parking` in the root `config.yaml` under `plugins.enabled`. Do not manually copy the Python plugin into every named profile. Cross-profile control is performed by the default-profile controller against profiles in the Hermes SDK roster.

## Fleet permissions

Fleet permissions are stored in `fleet-control.json` in the Agent Parking plugin data directory. They can be managed through the **FLEET** dialog from the default-profile pane or edited directly.

Example version 2 configuration:

```json
{
  "version": 2,
  "enabled": true,
  "view_profiles": ["work", "research"],
  "control_profiles": ["work"],
  "include_future_view": false,
  "include_future_control": false
}
```

- **View** permits status, activity, adapter and cron-preview reads.
- **Control** permits park/wake and implies View.
- `include_future_*` controls whether newly created profiles receive the corresponding permission.
- The `default` profile is never a park/wake target.
- Legacy version 1 `allowed_profiles` files are migrated to version 2 on read; wildcard grants and malformed legacy policies fail closed.

**Default access is fail-closed:** when `fleet-control.json` is absent or unreadable, no non-default profile receives View or Control and future-profile access is disabled. Malformed or unsupported policies grant no access. Explicitly grant permissions through the FLEET dialog or a valid version 2 file; Control implies View, including for future-profile grants. Legacy version 1 named-profile grants are migrated only when structurally valid; the legacy wildcard `*` is discarded. A non-default profile is never a fleet controller for other profiles.

## User interface

| Control | Behavior |
|---|---|
| Fuel column | Park or wake the profile in that bay |
| Car / profile disc | Open the quick-action popup |
| Park / Unpark | Toggle the selected profile from the popup |
| New Chat | Open a new chat in the selected profile |
| PARK IDLE >24H | Queue eligible profiles idle for more than 24 hours |
| FX | Toggle ambient visual effects |
| ZOO | Toggle ambient animals |
| RLD | Reload visual caches without stopping the render loop |
| DRIVE | Enter the full-window 8-bit driving scene |
| Mouse wheel | Pan the lot horizontally when there are more bays than fit |

More detail, screenshots and staged media: [Plugin walkthrough](docs/plugin.md).

## Data, privacy and safety

Agent Parking is designed to operate locally inside Hermes:

- No third-party network calls, telemetry service or separate background daemon.
- The profile roster comes from the Hermes Plugin SDK; the plugin does not discover arbitrary folders and treat them as profiles.
- Profile activity is read from the profile's `state.db` using a read-only SQLite connection.
- Cron previews read `cron/jobs.json` and show only the first line of the prompt/script, truncated to 60 characters. Cron definitions are not changed.
- Avatars use Hermes' supported `profiles.get_asset` RPC. The plugin does not inspect Desktop Local Storage LevelDB or materialize avatar files.
- Lifecycle calls use a validated profile name, a fixed CLI argument list, `shell=False`, the SDK-filtered process environment and a bounded timeout.
- A local JSONL audit trail records lifecycle attempts under the SDK-provided plugin data directory.

See [Security and privacy](docs/SECURITY.md) for the trust boundaries and [Architecture](docs/ARCHITECTURE.md) for the data flow.

## Development

```bash
# Install JavaScript development dependencies.
npm ci

# Run JavaScript unit tests.
npm run test:unit

# Check that package, lockfile, Hermes and dashboard versions agree.
npm run version:check

# Build desktop/plugin.js from src/desktop/plugin.js.
npm run build

# Run Python backend/lifecycle tests (Python 3.11 in CI).
python -m pip install -r requirements-dev.txt
python -m pytest --rootdir=tests --import-mode=importlib -q tests
```

`src/desktop/plugin.js` is the canonical Desktop authoring source. `desktop/plugin.js` is generated; never edit it manually. Rebuild after source changes and commit the generated bundle. The CI build job checks that the committed bundle is current.

See [Development and testing](docs/DEVELOPMENT.md) and [Contributing](CONTRIBUTING.md).

## Repository layout

```text
.
├── __init__.py                  # Hermes Plugin SDK RPC entry point
├── plugin.yaml                  # Hermes plugin manifest
├── dashboard/
│   ├── manifest.json            # Hidden dashboard API plugin manifest
│   └── plugin_api.py            # Read-only status API
├── src/
│   ├── desktop/plugin.js        # Desktop pane source (canonical)
│   ├── drive/                   # Drive mode scene, car, camera and motion
│   ├── integration/             # Backend polling and serialized toggle queue
│   ├── parking/                 # Bay layout and state helpers
│   ├── shared/                  # Shared formatting, colors and math
│   └── ui/                      # Pane entry component
├── desktop/plugin.js            # Generated Desktop runtime bundle
├── docs/                        # Installation, architecture and feature docs
├── tests/                       # Python lifecycle and JavaScript unit tests
└── tools/
    ├── build.mjs                # esbuild bundler
    ├── deploy.sh                # Cross-platform deployment helper
    ├── run-unit-tests.mjs       # Node test discovery/runner
    └── version_check.py         # Cross-manifest version check
```

## Troubleshooting

- **Pane is missing:** verify the Desktop half exists at `desktop-plugins/agent-parking/plugin.js`, reload Desktop plugins, and check that the deployed folder does not contain `.hermes-package.json`.
- **No live analytics:** confirm the Python plugin is deployed under the Hermes root, `agent-parking` appears in the root `plugins.enabled` list, and the dashboard API plugin is present in `plugins/agent-parking/dashboard/`.
- **Profiles are missing:** confirm the Desktop SDK can list them and that the Hermes version supports the profile roster and routing APIs.
- **Cross-profile controls are denied:** open the pane from the default profile and check the FLEET dialog's View/Control grants. The default profile cannot be parked.
- **A bay shows stale data:** the UI keeps the last successful status snapshot and marks it stale after polling failures. Check Hermes gateway health and the Python/dashboard plugin load before treating the displayed numbers as current.
- **`runtime_retired`:** this is a Hermes runtime/session-authority refusal, not a successful or failed park result from the Agent Parking handler. Reconnect Desktop or open a fresh chat, then inspect Hermes gateway status/logs. Do not delete `state.db`, session files or profile folders as a first-line repair.

The operator runbook is [docs/OPERATIONS.md](docs/OPERATIONS.md).

## Versioning and releases

The version must match across:

- `package.json`
- `package-lock.json` (top-level and `packages[""]`)
- `plugin.yaml`
- `dashboard/manifest.json`

Run `npm run version:check` before release. The generated `desktop/plugin.js` must also match `src/desktop/plugin.js` after a build.

## License

MIT. See [LICENSE](LICENSE).
