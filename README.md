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
