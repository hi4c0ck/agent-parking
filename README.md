# Agent Parking — profile control center

**Requirements:** Hermes Agent **1.1.2 or newer**.

Bottom-strip parking-lot widget for Hermes profiles (desktop plugin):
each profile is a bay with a pixel car, a bubbling fuel column by the
nose, a painted name on the asphalt, and the bay running vertically
with a central driving aisle. Everything is drawn on a single canvas
in the its-in-your-head portrait style (rAF loop, sprite-baked cars,
theme vars resolved off the canvas element).

**Full stage-by-stage documentation:** see [docs/plugin.md](docs/plugin.md) —
it covers every feature with description and media placeholders (screenshots,
GIFs, video) where to drop captures. Catalog registration template:
[hermes-plugin-catalogue.md](hermes-plugin-catalogue.md).

**Positioning:** Hermes operators juggle many profiles and lose track
of what is actually running, what is doing work, and what is safe to
quiet down. This pane is the control tower: live state analytics
(served/parked, real idle ages, total gateway footprint, stale-data
marker) plus one-click **parking = access control** — a parked
profile's bots and cron are offline, so it cannot perform background
operations until explicitly woken. In multiplex mode parking frees no
RAM (measured) — its value is *blocking unnecessary operations*, not
memory.

## Cron job preview disclosure

The dashboard displays a preview of each profile's cron jobs sourced from
`cron/jobs.json`. For each job, the first line of the `prompt` or `script`
field is shown, truncated to 60 characters. This is a read-only display
of existing job definitions — no cron data is modified or transmitted.

## Screenshots

![Agent Parking catalogue banner](docs/media/catalogue-banner.jpg)

![The parking lot overview](docs/media/parking-lot-overview.jpg)

![Profile bays detail](docs/media/profile-bays-detail.jpg)

## Installation disclosures

Agent Parking is local-only. Its dashboard reads the currently served profile's gateway state, read-only `state.db`, cron metadata and passive process-status/memory information. Cross-profile status and lifecycle operations work out of the box for every profile in the Hermes SDK roster when running as the default controller profile. Fleet permissions live in `fleet-control.json` under the Agent Parking plugin data directory of the default profile (v2 schema) or can be managed from the pane's **FLEET** dialog. Every target is checked against the Hermes SDK profile roster before it is read or controlled.

Avatars use Hermes' supported `profiles.get_asset` RPC and fall back to the built-in orb/glyph when unavailable. The plugin does not read Desktop Local Storage LevelDB, materialize avatar files, or write into other profiles. Cron previews show the first line of each job's `prompt` or `script`, truncated to 60 characters.

Park/wake invokes the native local Hermes CLI (`gateway stop` / `gateway start`) with `HERMES_HOME` scoped to the validated target, using the SDK-filtered child environment, fixed argv, `shell=False`, and a 45-second bound. Only the explicit Force Park action may request interruption. Before every bulk stop, the server re-reads `sessions.last_activity_at`; unknown ages and ages of 24 hours or less are skipped.

The audit log is stored under the SDK-provided plugin data directory, outside the installed plugin directory. There are no third-party network calls, telemetry, stored credentials, or separate background daemon. Parking takes a profile's adapters out of service and excludes future cron dispatch; work already dispatched may continue. Multiplex parking does not stop the shared gateway process or promise RAM reclamation.

### Fleet permissions (v2)

By default (no `fleet-control.json` present), all profiles in the Hermes SDK roster are accessible. Permissions can be managed from the pane's **FLEET** dialog (default profile only) or by editing `fleet-control.json` directly. The v2 schema:

```json
{
  "version": 2,
  "enabled": true,
  "view_profiles": ["plugin-studio", "another-profile"],
  "control_profiles": ["plugin-studio"],
  "include_future_view": false,
  "include_future_control": false
}
```

- **View** grants read access to status, activity, adapters, and cron previews.
- **Control** grants park/wake and implies View.
- Legacy v1 files (`allowed_profiles`) are migrated to v2 automatically on first read; `["*"]` migrates to include-future View+Control.
- Use `"enabled": false` to disable cross-profile access entirely.
- Unknown profile names are rejected; grants for removed profiles are pruned.
- The default profile itself cannot be parked or granted permissions.

**Installation requirement:** the agent-side component must be installed in the `default` profile for fleet management to work. Installing Agent Parking from a non-default profile does not automatically provision the default controller — open **FLEET** from the default profile (or verify the default profile route exists) before relying on cross-profile access. An absent file allows all roster profiles. Setting `"enabled": false` denies all cross-profile access, and an omitted target is also denied. The default profile itself cannot be parked.

## Interactions

- **Fuel column click** — park/unpark: the car drives out to the right
  (or back in from the left) with a turn manoeuvre; the bay keeps its
  painted profile disc.
- **Gateway status** — expressed by bay lighting (served = lit bay,
  parked = dimmed bay). No separate power glyph.
- **Gateway adapter icons** — per-profile row of observed gateway
  adapters (telegram, discord, etc.) with states: up (connected),
  down (disconnected), retry (needs attention), silent (parked).
  Up to 12 columns per row (more rows as needed).
- **Cron count glyph** — appears when the profile has background cron
  jobs; hover shows job name, schedule, status, and last/next run.
- **Toggle queue** — park/wake clicks are never dropped: they enqueue
  FIFO and one worker runs them strictly sequentially (backend call →
  drive animation → finalize → next). A click on a still-queued bay
  cancels its pending toggle; a click on the running bay queues its
  inverse. The 15 s status poll never flips a busy bay's state
  mid-animation.
- **Car / empty-disc click** — pixel popup: profile name + memory/idle
  line, buttons **Park/Unpark** and **New Chat** (`host.newChat(profile)`).
  The first button reads **Park** when the bay is empty.
- **PARK IDLE >24H** — bulk-parks profiles idle over 24 h (staggered).
- **Wheel** — pans the lot horizontally when bays overflow.
- **Health signs** — yellow warning triangle (degraded) / red octagon
  (backend down) at the disc rim. When down, all operations are
  blocked with a warn notification (also drives from the real
  `host.state.gateway` atom when the Hermes backend drops).

## Visual rules (settled with the owner)

- Slot count is always even: odd profile counts get a `P` placeholder bay.
- Bay names are painted on the asphalt **under** disc/car/plate/column —
  the disc cuts a circle out of the lettering (Z-order is intentional).
  Names fill the bay width (>=80%, centred, height-guarded), wrap into
  up to 3 balanced rows (ragged last row < first/1.8 is rebalanced,
  cuts land before consonants), hyphen breaks preferred, `...`
  replaces the last letter on overflow.
- Memory plate (torn paper) shows only when the slot is active with
  `memMB > 0`. When memory is cleaned (parked / memMB -> 0) the plate
  detaches and rolls off the bottom of the screen; the fall triggers
  exactly once per loss event.
- Car/disc identity colors come from the hardcoded `ui_meta` color map in
  `src/desktop/plugin.js` (the `hermes-bots` fallback colors, resolved by `paintFor`) —
  the pane does **not** parse each `profile.yaml`'s `ui_meta` values. Same
  color in the chat list, the orb, and the car paint. Real
  `assets/avatar.png` pictures are drawn into discs when loadable; orb
  fallback otherwise.
- Ambient critters (cats/dog/birds) stroll the lot with a
  walk -> sit -> scratch/peck -> walk-elsewhere state machine.

## Drive mode

Header **DRIVE** button (spoiler-car glyph; the dot at its left is a radio
toggle) switches the whole pane — header included — to a full-window
monochrome 8-bit driving scene. Only chrome left is the small down-arrow
in the top-right corner, which returns to the parking lot.

- **Palette (3 flat tones):** one accent fill (car, scenery silhouettes),
  near-black (road, car shadow details, tyres), cream only for tiny
  sparkle (centre dashes, lights, plate, stars). Default accent is the
  art-deco dark-goldenrod set (`#D4AF37` on `#0F172A`); toggling the
  radio dot off rebuilds the ramp from the current profile's paint.
- **Road** enters wide from the **left border** under the car, crosses
  the centre at half width and tapers to the vanishing point
  (3/4 width, 1/3 height), landing on the horizon shelf at the VP;
  centre dashes stream toward the viewer with speed. The road is
  drawn **continuous at every phase** — no travelling crest crosses
  it (hills stay behind the road columns).
- **Car** is a rear three-quarter sports car (dark rear panel with
  wrap taillights + plate, two-row spoiler wing, cabin offset right,
  bigger/lower rear wheel) pinned to the left edge, built from the
  authored polygon reference with the front stretched past the front
  hub (proper hood overhang, no flattened snout). Both tyre bottoms
  are anchored onto the road surface line at their own screen x
  (contact-line metadata from the sprite), so all wheels stay on the
  road while the spring suspension flexes the bodywork between the
  hubs. The sprite is drawn as a grid of blocks with its-in-your-head
  style animation: discrete 12fps stepped tile wobble plus whole
  scanline-band sideways drift, damped at the planted tyres. Bumps
  lift the rear first, periodic surges/lane wander keep the cruise
  alive. Wing variants (big wing / ducktail / lower wing + roof box)
  cycle while driving.
- **Backgrounds cycle** every ~16 s as **local clusters** rising from
  behind the horizon on the right third: tower cluster with comic
  diagonal shadows, striped synthwave sun, two-row pine cluster,
  aurora contour bands + stepped clouds. Sparse pixel tufts and speed
  streaks rush past on the roadside.

Deploy note: keep the deployed **desktop** folder **standalone** (no
`.hermes-package.json` marker) — a marker makes the loader treat it as
an opt-in package half and reloads stop activating new incarnations
(see `tools/deploy.sh`). The Python backend half lives separately in
`~/.hermes/plugins/agent-parking/dashboard/` (manifest + `plugin_api.py`)
and only imports when `agent-parking` is in `plugins.enabled`.

## Status / honesty

Real backend (`dashboard/plugin_api.py`, mounted at
`/api/plugins/agent-parking/`, reached via `ctx.rest`, polled every
15 s):

- Slot served/parked state, per-profile last-activity (state.db
  `sessions.last_activity_at`) and the **total gateway footprint**
  (header `GW` chip: private commit preferred, working set swings
  under OS trimming; a `≈` prefix means the last poll failed and the
  figure is aging — the pane->host->gateway chain transiently fails
  with `gateway ensure timed out` / `Gateway starting (deadline)`;
  polls retry 3x with backoff, keep the last good payload and flag it
  stale instead of silently freezing). There is no
  per-profile MB in multiplex mode — that number does not exist for
  one shared process — so plates show idle age and the fuel column is
  a served indicator. Per-profile RSS appears only for standalone
  profiles (own process).
- Park/wake call the native `hermes -p <profile> gateway stop/start`
  and animate only on a verified ok; without the backend the toggle
  refuses with a warn instead of faking a park. `PARK IDLE >24H`
  uses the real last-activity ages and never parks the current
  profile; the backend additionally refuses profiles active within
  120 s unless `interrupt` is passed.
- **Measured multiplex effect (owner machine):** parking
  `plugin-studio` moved the gateway working set 809 -> 817 MB
  (noise) — parking frees no measurable RAM in multiplex mode; it
  takes that profile's bots + cron offline (marker + unserve).
  Standalone profiles (`gateway.standalone: true`) free their full
  process RSS on stop, at the cost of one process per awake profile.

## Develop

- Canonical authoring source is `src/desktop/plugin.js` in this repo;
  `tools/build.mjs` bundles it into `desktop/plugin.js` (the generated
  runtime artifact — never edit it by hand; rebuild after source changes).
- `tools/deploy.sh` copies the bundle into
  `~/.hermes/desktop-plugins/agent-parking/` (as `plugin.js`) and
  removes any `.hermes-package.json` marker on purpose — a plain
  standalone folder activates on every load/reload (the app hot-reloads
  it; fallback: ⌘K -> Reload desktop plugins).
- `tools/deploy.sh` also deploys the agent-side Python half (`__init__.py`,
  which registers `lifecycle.status` and `lifecycle.submit` RPCs) and the
  plugin manifest (`plugin.yaml`) into `~/.hermes/plugins/agent-parking/`,
  plus the dashboard backend (`plugin_api.py`, `manifest.json`) into the
  `dashboard/` subdirectory. `leveldb_reader.py` is not part of this tree.
- The harness pages under `harness/` (gitignored) are used for screenshot
  verification at the exact pane size (188 px default).
