# Agent Parking

Bottom-strip parking-lot widget for Hermes profiles (desktop plugin):
each profile is a bay with a pixel car, a bubbling fuel column by the
nose, a painted name on the asphalt, and the bay running vertically
with a central driving aisle. Everything is drawn on a single canvas
in the its-in-your-head portrait style (rAF loop, sprite-baked cars,
theme vars resolved off the canvas element).

## Interactions

- **Fuel column click** — park/unpark: the car drives out to the right
  (or back in from the left) with a turn manoeuvre; the bay keeps its
  painted profile disc.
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
- Car/disc identity colors come from `ui_meta` in each
  `profile.yaml` (`hermes-bots` color) — same color in the chat list,
  the orb, and the car paint. Real `assets/avatar.png` pictures are
  drawn into discs when loadable; orb fallback otherwise.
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

Deploy note: keep the deployed folder **standalone** (no
`.hermes-package.json` marker) — a marker makes the loader treat it as
an opt-in package half and reloads stop activating new incarnations
(see `tools/deploy.sh`).

## Status / honesty

Scaffold: slot state is real and persisted via `ctx.storage`, but

- `memMB` values are **seed fixtures**, not measured — there is no RSS
  sensor yet (needs a backend poller; seams are ready: `slot.memMB`,
  `slot.health`, `host.state.gateway`).
- Park/unpark flips persisted state + animation only; it does **not**
  spawn/stop profile gateways yet (backend seam TODO in code).

## Develop

- Canonical source is this repo (`plugin.js`).
- `tools/deploy.sh` copies `plugin.js` into
  `~/.hermes/desktop-plugins/agent-parking/` and refreshes its
  `.hermes-package.json` manifest; the app hot-reloads it
  (fallback: ⌘K -> Reload desktop plugins).
- `tools/build-harness.py` slices the real draw code into standalone
  dark/light harness pages under `harness/` (gitignored) for
  screenshot verification at the exact pane size (188px default).
