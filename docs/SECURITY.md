# Security and privacy

## Design intent

Agent Parking is a local Hermes extension. It does not run a separate daemon, make third-party API calls, send telemetry, or store provider credentials. It uses Hermes' existing profile, plugin, gateway and Desktop SDK facilities.

## Data access

- **Profile discovery:** Hermes Plugin SDK roster only. Profile folder names are not treated as an authoritative roster.
- **Activity:** `state.db` is opened read-only for `sessions.last_activity_at`.
- **Cron preview:** `cron/jobs.json` is read-only. Only the first line of `prompt` or `script`, truncated to 60 characters, is shown.
- **Avatars:** resolved through Hermes' `profiles.get_asset` RPC; no LevelDB scraping or avatar-file materialization.
- **Gateway state:** passive reads of gateway status/state files and process memory information to report the shared gateway footprint.
- **Fleet permissions:** `fleet-control.json` under the SDK plugin data directory.
- **Audit:** local `audit.jsonl` under the SDK plugin data directory.

## Lifecycle command boundary

The Python SDK plugin validates target profile identifiers against the SDK roster, rejects the default profile as a target, resolves the target home, checks Control permission for cross-profile actions, and invokes the Hermes CLI using a fixed argument vector, `shell=False`, the SDK-filtered process environment and a bounded timeout.

Bulk idle parking re-reads last-activity data before acting. Unknown timestamps are not treated as proof of idleness. The default activity guard is 120 seconds; the explicit Force Park path is the only one intended to request interruption.

## Fleet policy

Fleet policy is an authorization boundary, not a convenience filter:

- View grants read-only visibility.
- Control grants lifecycle operations and implies View.
- Future-profile access is controlled separately for View and Control.
- The default profile is excluded as a target regardless of policy.
- Cross-profile control is performed by the default-profile controller.

**Default policy is fail-closed:** when `fleet-control.json` is absent or unreadable, no non-default profile receives View or Control and future access is disabled. Malformed or unsupported schemas grant no access. Version 2 profile lists must be arrays of valid profile names and future-access flags must be booleans; malformed field types fail closed rather than being partially interpreted. Control implies View, including for future profiles. Legacy version 1 named-profile grants are migrated only when structurally valid, and the legacy wildcard `*` is discarded. Operators must explicitly grant permissions through the FLEET dialog or a valid version 2 policy.

## Installation integrity

The Desktop plugin and Python backend are installed into separate Hermes plugin trees. The Desktop folder must remain standalone and must not contain `.hermes-package.json`. The deployment helper rejects symlinked managed destination paths and offers read-only `--dry-run` and `--check` modes.

## Operational safety

Parking a multiplexed profile does not shut down the shared gateway process. It removes the target profile from service and suppresses future cron dispatch; already-dispatched work may continue. The UI reports only the shared gateway memory footprint in multiplex mode.

Audit records are useful for accountability but are not a tamper-proof security ledger. The local user and processes with access to the Hermes data directory can read or modify them. Apply the host's normal filesystem permissions and backup policy.

## Reporting a security issue

Do not publish provider credentials, bot tokens, profile database contents, private prompts, session transcripts or raw audit records in a public issue. Provide a minimal reproduction, affected version, operating system and redacted logs instead.
