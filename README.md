# Agent Parking — profile control center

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

Everything this plugin reads and writes is **local to this machine** —
no third-party network calls, no telemetry, no stored credentials, and no
separate background service. Several reads reach *outside the plugin's own
data directory* (the desktop app's LevelDB, the installed avatar sheet, and
OS process memory); all of them stay on-machine, none are remote. This is
the installation-relevant behavior to review before enabling the plugin.

**Reads.**
- Hermes profile config: `config.yaml` (`gateway.standalone` declaration,
  checked per profile dir). The desktop code resolves each car's color from
  a **hardcoded `ui_meta` color map in `src/desktop/plugin.js`** — it does not parse
  `profile.yaml`'s `ui_meta` values.
- Gateway state (`gateway_state.json`) plus the hosted plugin-API state.
- Read-only session databases (`state.db` → `sessions.last_activity_at`).
- Each profile's cron-job metadata (jobs, schedule, last-run status).
- The Hermes **desktop app's Local Storage LevelDB**, read-only
  (`AppData/Roaming/Hermes/Local Storage/leveldb` on Windows; the
  equivalent Chromium/Electron Local Storage LevelDB under the active
  Hermes home elsewhere), to resolve each
  profile's selected agent avatar.
- The **desktop-installed AVIF avatar sheet** files
  (`agent-avatars-sheet-*.avif`), each profile's classic **`assets/avatar.png`**,
  and — when a profile's avatar spec is a custom upload — that **custom
  avatar image** read from a local path.
- **OS process memory** (working-set / private-commit per the gateway pid)
  to report gateway health + the total footprint.

**Writes (all local; only the audit log lives in the plugin's own data dir).**
- **Lifecycle state** — park/wake invoke the local `hermes gateway stop/start`
  CLI; in multiplex mode that writes the target profile's `gateway.parked`
  marker and re-serves / un-serves its adapters (a side effect of the CLI
  verb, not a file the plugin writes directly).
- **Avatar materialization** — `profiles/<id>/assets/app-avatar.png` +
  `app-avatar.json`, under the profile's assets, not the plugin dir.
- **Image cache** — the AVIF sheet decoded to PNG at
  `cache/agent-parking/` under the active Hermes home (e.g.
  `AppData/Local/hermes/cache/agent-parking/` on Windows,
  `~/.hermes/cache/agent-parking/` elsewhere), under the Hermes cache, not
  the plugin dir.
- **Audit** — the park/wake log at `<root>/plugins/agent-parking/audit.jsonl`
  (the only write inside the plugin's own data dir).

**Commands (local CLI only).**
- `hermes -p <profile> gateway stop` / `gateway start` for park/wake
  (subprocess, 45 s bounded; a profile active within the last 120 s is
  refused unless `interrupt` is passed).
- Optional `ffmpeg` to decode/convert the avatar sheet (AVIF → PNG).

**Network & credentials.** None. The plugin makes no third-party network
calls, sends no telemetry, and never reads or stores credentials.

**Background work.** Park/wake run on a **bounded, in-process** worker pool
(`ThreadPoolExecutor(max_workers=2)`); results are kept in memory for 5 min
then pruned. There is no separate daemon or persistent background service —
the plugin only runs while the Hermes desktop/gateway is up.

**Operational consequence of parking.** Parking takes that profile's
adapters out of service and excludes its scheduled cron jobs (its bots +
cron are offline until explicitly woken). In **multiplex mode this frees no
measurable RAM** — it is access control, not memory reclamation. Only
standalone profiles (`gateway.standalone: true`, each its own process) free
their full process RSS on stop.

## Interactions

- **Fuel column click** — park/unpark: the car drives out to the right
  (or back in from the left) with a turn manoeuvre; the bay keeps its
  painted profile disc.
- **Power icon** (disc SE rim) — gateway status at a glance, from the
  backend: filled paint glyph = served, filled + corner dot =
  standalone own-process, hollow grey = parked, blinking = park/wake
  in flight, red = gateway down. Clicking it parks/wakes directly;
  the car/disc click still opens the popup.
- **Toggle queue** — park/wake clicks are never dropped: they enqueue
  FIFO and one worker runs them strictly sequentially (backend call →
  drive animation → finalize → next). A click on a still-queued bay
  cancels its pending toggle; a click on the running bay queues its
  inverse. The 15 s status poll never flips a busy bay's state
  mid-animation.
- **Car / empty-disc click** — pixel popup: profile name + memory/idle
  line, buttons **Park/Unpark**, **New Chat** (`host.newChat(profile)`),
  **Last Chat** (`session.list` -> `host.openSession`). The first
  button reads **Park** when the bay is empty.
- **PARK IDLE >24H** — bulk-parks profiles idle over 24 h (staggered).
- **+ CUR** — adds the current profile as a new bay.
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
- `tools/build-harness.py` slices the real draw code into standalone
  dark/light harness pages under `harness/` (gitignored) for
  screenshot verification at the exact pane size (188px default).
- **Agent-side loading is intentionally absent.** Agent Parking is a
  Desktop pane plus a hosted dashboard backend
  (`dashboard/plugin_api.py`, mounted at `/api/plugins/agent-parking/…`).
  It registers no agent-side Python surface — no tools, hooks, or skills
  (the catalogue entry's `caps` are empty) — so there is no `__init__.py`
  and the agent loader correctly reports nothing to load. That is by
  design, not a gap.
- **`dashboard/` is the single canonical backend source.** `tools/deploy.sh`
  copies `dashboard/plugin_api.py`, `dashboard/leveldb_reader.py` and
  `dashboard/manifest.json` into the deployed plugin layout
  (`~/.hermes/plugins/agent-parking/dashboard/` and per-profile copies).
  There is no second hand-maintained copy of the dashboard source.
