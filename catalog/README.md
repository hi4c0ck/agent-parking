# Agent Parking

**Requirements:** Hermes Agent **1.1.2 or newer**.

A desktop parking-lot control pane for Hermes profiles.

## Scope and local data

Cross-profile status and lifecycle operations are disabled by default. The operator must explicitly enable `fleet-control.json` in the default profile's Agent Parking plugin data directory and list each permitted profile. Every target is also checked against the Hermes SDK profile roster. The default profile cannot be parked.

Lifecycle commands use the native Hermes CLI with `HERMES_HOME` scoped to the validated target. The child environment comes from `Services.process_env()`; YOLO and non-interactive flags are removed. Commands use fixed argv, `shell=False`, and a 45-second timeout. Force Park is a separate explicit UI action. Before every bulk stop, the server re-reads `sessions.last_activity_at`; unknown ages and ages of 24 hours or less are skipped.

The dashboard reads only the served profile unless an explicit fleet allow-list authorizes a target. Session databases are opened read-only. Cron previews show the first line of each job's `prompt` or `script`, truncated to 60 characters. Avatars use Hermes' supported `profiles.get_asset` RPC and fall back to the built-in orb/glyph. No Desktop Local Storage LevelDB reads, avatar materialization, or writes to other profiles occur.

Lifecycle state is changed by the native Hermes CLI. Parking takes the target's adapters out of service and excludes future cron dispatch; work already dispatched can continue. Multiplex parking does not stop the shared gateway or promise RAM reclamation. The audit log is stored under the SDK plugin data directory, outside the installed package. No third-party network calls, telemetry, or stored credentials.
