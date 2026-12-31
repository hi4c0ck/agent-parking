# Architecture

## Runtime pieces

Agent Parking is a local Hermes extension split across the Desktop plugin loader and Hermes' Python plugin host.

```text
Hermes Desktop
  └── desktop-plugins/agent-parking/plugin.js
       ├── profile roster / route discovery via Plugin SDK
       ├── parking-lot canvas and Drive mode renderer
       ├── 15-second status polling
       └── lifecycle / fleet RPC requests
                │
                ▼
Hermes Plugin SDK host (default profile controller)
  └── plugins/agent-parking/__init__.py
       ├── lifecycle.status
       ├── lifecycle.submit
       ├── fleet.access.get
       ├── fleet.access.set
       ├── roster / permission validation
       ├── target profile resolution
       ├── bounded Hermes CLI invocation
       └── local JSONL audit trail
                │
                ├── target profile state.db (read-only activity query)
                ├── target profile cron/jobs.json (read-only preview)
                └── Hermes gateway CLI (park / wake)

Hermes dashboard plugin host
  └── plugins/agent-parking/dashboard/
       ├── manifest.json
       └── plugin_api.py
            └── GET /api/plugins/agent-parking/status
```

The Python SDK plugin owns lifecycle operations. The dashboard API is deliberately read-only and serves aggregated live status/metrics to the Desktop pane.

## Desktop client

`src/desktop/plugin.js` owns the pane integration. It uses Hermes SDK facilities for profile enumeration, profile routing, notifications, new chat and asset retrieval. The canvas renderer draws the parking lot and Drive mode. `desktop/plugin.js` is the generated runtime bundle.

The UI complements the SDK roster with backend state. It does not scan arbitrary directories and assume that every folder is an active profile.

## Python RPC plugin

`__init__.py` registers these RPC methods:

| RPC | Purpose |
|---|---|
| `lifecycle.status` | Return verified target-profile status snapshots |
| `lifecycle.submit` | Submit a park or wake action and verify the resulting Hermes state |
| `fleet.access.get` | Read the current fleet View/Control policy |
| `fleet.access.set` | Validate and persist a new fleet policy |

The plugin validates names against the Hermes SDK profile roster, disallows `default` as a park/wake target, resolves a target home under the configured Hermes root, and checks Control authorization before cross-profile mutation.

Lifecycle operations invoke the local Hermes CLI with a fixed argv, a target-specific `HERMES_HOME`, an SDK-filtered environment, no shell, and a bounded execution timeout. Completion is determined from observed Hermes gateway state rather than trusting a process exit code by itself.

## Dashboard status API

`dashboard/plugin_api.py` exposes `GET /status`, mounted by Hermes under `/api/plugins/agent-parking/status`. It provides:

- current gateway process identity and aggregate memory footprint;
- served and parked profile summaries;
- per-profile last activity and cron preview;
- adapter/gateway status indicators;
- fleet totals used by the header chips.

The API reads profile activity from `state.db` using a read-only connection and reads cron definitions from `cron/jobs.json`. It does not execute cron jobs or mutate their definitions.

## State and data sources

| Data | Source | Access |
|---|---|---|
| Profile roster | Hermes Plugin SDK | SDK API |
| Route descriptors | Hermes Desktop Plugin SDK | SDK API |
| Served/parked state | Hermes `gateway_state.json`, parked markers and runtime status | Read-only observation; CLI for lifecycle changes |
| Last activity | Profile `state.db`, `sessions.last_activity_at` | Read-only SQLite |
| Cron preview | Profile `cron/jobs.json` | Read-only JSON |
| Adapter state | Hermes gateway platform status | Read-only status projection |
| Avatar | Hermes `profiles.get_asset` RPC | Supported SDK RPC |
| Fleet policy | Agent Parking plugin data directory `fleet-control.json` | Local JSON read/write |
| Lifecycle audit | Agent Parking plugin data directory `audit.jsonl` | Append-only JSONL |

## Fleet authorization

The default profile is the controller for cross-profile fleet operations. Non-default profiles do not receive cross-profile authority by virtue of loading the pane themselves. The target must exist in the SDK roster, must not be `default`, and must pass the configured Control permission.

Version 2 policy separates View and Control grants. Control implies View, including when future-profile Control is enabled. The file can include explicit profile lists and independent flags for future profiles. The FLEET dialog is the preferred editor. When the file is absent or unreadable, the implementation returns empty View/Control grants and disables future access. Malformed or unsupported schemas fail closed. Legacy version 1 named-profile grants are migrated only when structurally valid; legacy wildcard grants are discarded. New profiles receive no access unless the corresponding future-access flag is explicitly enabled.

## Lifecycle semantics

For multiplexed profiles, `gateway stop` / `gateway start` are profile-level operations coordinated by the shared host gateway. Parking removes the profile from service and suppresses future cron dispatch; it does not terminate the shared host process.

For a standalone profile with its own gateway process, stopping that gateway can release that process' memory. The UI distinguishes the modes and does not attribute shared-process RSS to an individual multiplexed profile.

## Polling and UI consistency

- Status is polled approximately every 15 seconds.
- Poll failures preserve the last known successful payload and mark it stale.
- Lifecycle actions use a FIFO queue so rapid interactions execute sequentially.
- A bay undergoing a lifecycle action is protected from being overwritten by ordinary polling until that action settles.
- Animation is tied to a verified lifecycle result; the UI does not claim a park/wake merely because a click occurred.

## Repository source map

See the root README for the full tree. The main boundaries are `src/desktop`, `src/drive`, `src/integration`, `src/parking`, `src/shared`, `__init__.py`, `dashboard/plugin_api.py`, and `tools/`.
