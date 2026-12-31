# Hermes Plugin Catalogue — Agent Parking

## Identity

- **Name:** Agent Parking
- **Slug / ID:** `agent-parking`
- **Kind:** Hermes Desktop pane + Hermes Agent SDK plugin + read-only dashboard status API
- **Version:** `0.2.2`
- **Maintainer:** `hi4c0ck`
- **License:** MIT
- **Repository:** <https://github.com/hi4c0ck/agent-parking>
- **Documentation:** [README](README.md), [installation](docs/INSTALLATION.md), [feature walkthrough](docs/plugin.md)

## One-line summary

A parking-lot control pane for Hermes profiles, combining live served/parked visibility, adapter and cron indicators, verified park/wake controls, quick actions and an animated 8-bit Drive mode.

## Intended users

Operators managing multiple Hermes profiles who need to see which agents are served and quiet down selected profiles without stopping the shared gateway.

## Features

- Per-profile served/parked state and last-activity age.
- Profile park/wake through Hermes' native gateway lifecycle commands.
- FIFO lifecycle request queue and verified state transitions.
- Bulk park for profiles idle more than 24 hours, with backend activity checks.
- View/Control fleet permissions, including future-profile grants.
- Read-only adapter and cron preview indicators.
- Aggregate gateway memory metric; no fabricated per-profile RAM for multiplexed profiles.
- Quick-action popup with Park/Unpark and New Chat.
- FX and ZOO controls, visual cache reload and horizontal lot pan.
- Animated 8-bit Drive mode.
- Degraded/backend-down indicators and honest refusal when the backend cannot verify an operation.

## Requirements

- Hermes Agent `1.1.2` or newer with Desktop plugin and profile-routing/RPC support.
- Default-profile controller installation for cross-profile fleet operations.
- Node.js 20 and Python 3 are needed only to build/deploy from source.

## Installation

Use the repository deployment helper from the project root:

```bash
npm ci
npm run build
python -m pip install pyyaml
sh tools/deploy.sh --dry-run
sh tools/deploy.sh
sh tools/deploy.sh --check
```

The helper deploys the standalone Desktop bundle to `desktop-plugins/agent-parking/`, the Agent SDK plugin to `plugins/agent-parking/`, the dashboard API to `plugins/agent-parking/dashboard/`, and idempotently enables the Python plugin in the Hermes root `config.yaml`.

The Desktop plugin folder must not contain `.hermes-package.json`. Reload Desktop plugins after deployment.

See [Installation and deployment](docs/INSTALLATION.md) for Windows Git Bash, macOS, Linux and WSL instructions.

## Permissions

Fleet permissions are stored in the Agent Parking plugin data directory as `fleet-control.json` (version 2):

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

View permits read-only status/activity/adapter/cron visibility. Control permits park/wake and implies View. The default profile cannot be parked. When the file is absent, the current implementation grants View and Control to all current and future non-default profiles; configure restrictive grants when least privilege is required.

## Operational notes

- In multiplex mode, parking a profile takes its adapters out of service and excludes future cron dispatch; it does not stop the shared gateway process or promise RAM reclamation.
- Already-dispatched work may continue after parking.
- The pane reports aggregate gateway memory in multiplex mode; per-profile RSS is meaningful only for a standalone profile with its own process.
- Cron previews are read-only and show the first prompt/script line, truncated to 60 characters.
- No third-party network calls, telemetry service, stored provider credentials or separate daemon.

## Media

See `docs/media/` for screenshots, GIFs and video. See [docs/plugin.md](docs/plugin.md) for the stage-by-stage feature walkthrough.

## Tags

`hermes`, `desktop`, `profiles`, `fleet-management`, `productivity`, `parking`, `analytics`
