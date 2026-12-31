# Operations and troubleshooting

## Health checks

Start with the three layers independently:

1. **Desktop plugin:** is the pane loaded and does its canvas render?
2. **Agent SDK plugin:** can Hermes discover `agent-parking` and answer the lifecycle/fleet RPCs from the default profile?
3. **Dashboard API:** does `/api/plugins/agent-parking/status` return a current status payload?

A working Desktop pane does not prove that the Python or dashboard halves loaded. Conversely, a healthy Python backend does not prove that the Desktop bundle reloaded.

After deployment:

```bash
sh tools/deploy.sh --check
```

Then inspect the root Hermes `config.yaml` and ensure `agent-parking` appears once under `plugins.enabled`.

## Profile roster and default controller

Cross-profile operations should be initiated from the default-profile controller. Check that:

- Hermes reports the target as a real profile in its SDK roster;
- the target is not `default`;
- the default profile has Control permission for the target;
- the target profile home exists;
- the Hermes CLI is discoverable in the plugin process' filtered `PATH`.

The default profile is intentionally not a park/wake target. Fleet permissions do not override this rule.

## Stale status / backend unavailable

The Desktop client polls status approximately every 15 seconds. It keeps the last good payload when a poll fails and shows a stale indication rather than replacing real data with fabricated values.

Check, in order:

1. `tools/deploy.sh --check`.
2. Presence of `plugins/agent-parking/dashboard/plugin_api.py` and `manifest.json` under the Hermes root.
3. Presence of `agent-parking` in root `plugins.enabled`.
4. Hermes dashboard/plugin-host logs for import or route-mount errors.
5. Hermes gateway status if the failure is broader than Agent Parking.

A missing dashboard backend should degrade analytics. It must not be treated as confirmation that a lifecycle action succeeded.

## Park / wake refused

A refused action should leave the bay unchanged and surface a warning. Common causes include:

- target profile is not in the SDK roster;
- target is `default`;
- caller is not the default fleet controller;
- View exists but Control does not;
- recent profile activity is within the 120-second safety window;
- Hermes CLI cannot be found in the SDK-filtered environment;
- gateway state cannot be verified before the lifecycle timeout.

The bulk `PARK IDLE >24H` action re-reads last-activity times and skips unknown ages and profiles at or below 24 hours. The backend also protects profiles with recent activity unless the explicit Force Park action requests interruption.

## Memory and multiplexing

In multiplex mode, all served profiles share one gateway process. Agent Parking reports the aggregate gateway footprint. It does not claim that parking one profile frees its share of RAM, because no meaningful per-profile process memory exists in that topology.

Parking a multiplexed profile:

- marks that profile parked;
- takes its adapters out of service;
- excludes its cron jobs from subsequent dispatch;
- leaves the shared gateway process and other profiles running.

Already-dispatched work may continue. A standalone profile has a separate gateway process and can release that process' RSS when stopped, but it adds process and operational overhead.

## `runtime_retired`

`runtime_retired` is a Hermes session/runtime-authority refusal. It means the RPC reached a runtime authority that has already been retired. In that state, the lifecycle handler may not have been entered at all; this is not evidence that the requested park or wake completed.

Recommended response:

1. Stop retrying the same action from the stale Desktop chat/session.
2. Open a fresh chat or reconnect the Desktop client.
3. From an external terminal, inspect `hermes gateway status --deep` and the target profile's `hermes -p <profile> gateway status --deep`.
4. If the profile-level recovery does not restore service, plan a shared-gateway restart from the default Hermes home. A `hermes gateway restart --all` operation affects gateway processes across profiles and may interrupt live work; use it only when that impact is acceptable.
5. Verify the default gateway and target profile are serving before opening another lifecycle action.

Do not attempt to repair `runtime_retired` by deleting `state.db`, session history, profile directories, gateway ownership files or parked markers. Preserve those until Hermes runtime ownership has been diagnosed. Capture the gateway logs and the exact CLI output if the error persists.

## Desktop plugin reload issues

- The installed Desktop plugin folder must be `desktop-plugins/agent-parking/` with `plugin.js`.
- The folder must not contain `.hermes-package.json`.
- Rebuild from `src/desktop/plugin.js`, redeploy, then reload Desktop plugins.
- Do not edit the generated `desktop/plugin.js` by hand.

## Audit trail

Lifecycle attempts append JSON Lines to `audit.jsonl` in the SDK-provided Agent Parking plugin data directory. Keep this file when investigating an uncertain park/wake result. It can help distinguish a handler-side attempt from an RPC rejected before the plugin handler started, although an absent line alone does not prove the handler was never entered (for example, the process could be interrupted before the append).
