# Agent Parking — Plugin Documentation

A bottom-strip parking-lot control pane for Hermes profiles. Each profile is a
bay with a pixel car, a fuel column by its nose, a painted name on the asphalt,
and a central driving aisle. Everything is drawn on one canvas in the
its-in-your-head portrait style (rAF loop, sprite-baked cars, theme vars resolved
off the canvas element).

This doc walks through the plugin stage by stage. Each stage has a description of
what you see and what it does, plus **media placeholders** — drop a screenshot,
video, or GIF where indicated once you capture it.

**Requirements:** Hermes Agent **1.1.2 or newer** (Plugin SDK RPC and profile-routing APIs).

---

## Stage 1 — The lot at idle

**What you see.** A dark asphalt strip with marked bays. Each occupied profile
has a pixel car parked nose-first against the back of its bay, a bubbling fuel
column beside it, and its name painted on the road under the car. An even number
of bays is always shown; when the profile count is odd, a `P` placeholder bay
keeps the layout symmetric.

**What it does.** Read-only overview: which profiles exist, which are served, and
how long each has been idle. The fuel column is a served indicator — it bubbles
while the gateway is live and the bay is empty it just sits there.

> **MEDIA — screenshot:** full pane at a typical width, showing 4–6 bays with
> cars, columns, painted names, and the toolbar at the top. Capture at the
> default 188px pane height and at a wider window so the wheel-pan state is
> optional. Save as `docs/media/stage-1-idle.png`.

---

## Stage 2 — Toolbar

**What you see.** A row of compact controls along the top-right of the pane:
`PARK IDLE >24H`, a `ZOO` toggle, an `FX` toggle, an `RLD` button
(reloads the pane's visual caches — avatars, baked car sprites and gate tints —
refreshed through the supported SDK without stopping the render loop), and a `DRIVE` button
with a small radio dot to its left.

**What it does.**
- **FX** (filled = effects on, outline = off) toggles ambient decorations —
  profile discs/orbs/icons and the fuel columns disappear from the lot.
- **ZOO** (filled = critters on, outline = off) toggles ambient critters
  (cats/dogs/birds) strolling the lot.
- **PARK IDLE >24H** bulk-parks profiles idle over 24 hours (staggered).
- **RLD** clears the pane's visual caches (avatars, baked car sprites/shades
  and gate tints). The next draw requests the profile avatar again through
  Hermes' supported `profiles.get_asset` RPC; the render loop is never stopped,
  and a missing or unavailable image falls back to the orb/glyph.
- **DRIVE** switches the pane to the driving scene (Stage 5).

Active toggles are filled with the theme accent; inactive ones are outline-only.
Hovering any control lights it up. The pointer cursor appears over all controls.

> **MEDIA — GIF:** click FX on/off (discs and columns vanish/reappear) and ZOO
> on/off (critters appear/disappear). Save as `docs/media/stage-2-toolbar.gif`.

---

## Stage 3 — Parking and waking (fuel column)

**What you see.** Clicking a fuel column starts a drive animation: the pixel car
pulls out to the right (park) or back in from the left (wake) with a turn
manoeuvre, and the bay keeps its painted profile disc throughout.

**What it does.** Park = the profile's bots and cron go offline (access control)
until explicitly woken. Wake = bring it back. In multiplex mode parking frees no
measurable RAM (measured) — its value is blocking unnecessary operations, not
memory. Standalone profiles (`gateway.standalone: true`) free their full process
RSS on stop.

> **MEDIA — video/GIF:** one full cycle — park a bay (car pulls out, column
> settles), then wake it (car drives back in). Show the state flip in the header
> analytics. Save as `docs/media/stage-3-park-wake.gif`.

---

## Stage 4 — Popup (car / empty-disc click)

**What you see.** Clicking a car (or an empty disc) opens a small pixel popup
anchored at the click point: the profile name, a memory/idle line, and three
buttons — **Park/Unpark** and **New Chat**. The first button reads
**Park** when the bay is empty.

**What you do.** Quick actions without driving the car animation: park/unpark,
and `host.newChat(profile)`. Clicking outside the popup closes it.

> **MEDIA — screenshot:** popup open on a bay, showing name/memory line and both
> buttons. Save as `docs/media/stage-4-popup.png`.

---

## Stage 5 — Drive mode

**What you see.** Header **DRIVE** switches the whole pane — header included — to
a full-window monochrome 8-bit driving scene. Only chrome left is a small
down-arrow in the top-right corner that returns to the parking lot.

**What it does.**
- **Road** enters wide from the left border under the car, crosses the centre at
  half width, tapers to the vanishing point (3/4 width, 1/3 height), landing on
  the horizon shelf at the VP; centre dashes stream toward the viewer with
  speed. Drawn continuously at every phase — no travelling crest crosses it.
- **Car** is a rear three-quarter sports car (dark rear panel with wrap
  taillights + plate, two-row spoiler wing, cabin offset right, bigger/lower
  rear wheel) pinned to the left edge. Both tyre bottoms anchor onto the road
  surface line at their own screen x, so all wheels stay on the road while the
  spring suspension flexes the bodywork between the hubs. Sprite animates in
  its-in-your-head style: discrete 12fps stepped tile wobble plus whole
  scanline-band sideways drift, damped at the planted tyres. Bumps lift the rear
  first; periodic surges/lane wander keep the cruise alive. Wing variants
  (big wing / ducktail / lower wing + roof box) cycle while driving.
- **Backgrounds cycle** every ~16 s as local clusters rising from behind the
  horizon on the right third: tower cluster with comic diagonal shadows,
  striped synthwave sun, two-row pine cluster, aurora contour bands + stepped
  clouds. Sparse pixel tufts and speed streaks rush past on the roadside.
- **Palette (3 flat tones):** one accent fill (car, scenery silhouettes),
  near-black (road, car shadow details, tyres), cream only for tiny sparkle
  (centre dashes, lights, plate, stars). Default accent is the art-deco
  dark-goldenrod set (`#D4AF37` on `#0F172A`); toggling the radio dot off
  rebuilds the ramp from the current profile's paint.

> **MEDIA — video:** ~10 s drive-mode loop showing road dash streaming, the car
> suspension flex, background cluster cycling, and the radio palette toggle.
> Save as `docs/media/stage-5-drive.mp4`.

---

## Stage 6 — Status analytics (header chips)

**What you see.** Header metrics: per-profile served/parked state, real idle
ages, a `GW` chip with the total gateway footprint, and a `GATE` chip (live
adapter fleet up/total) plus a `CRON` chip (jobs silenced by parking) when
relevant. A stale-data marker appears when the last poll failed.

**What it does.** Live state analytics from the backend (`ctx.rest` →
`/api/plugins/agent-parking/status`, polled every 15 s). The `GW` figure is a
private commit preferred, working set swings under OS trimming; a `≈` prefix
means the last poll failed and the figure is aging — the pane→host→gateway chain
transiently fails with `gateway ensure timed out` / `Gateway starting (deadline)`;
polls retry 3x with backoff, keep the last good payload, and flag it stale
instead of silently freezing. There is no per-profile MB in multiplex mode — that
number does not exist for one shared process — so plates show idle age and the
fuel column is a served indicator. Per-profile RSS appears only for standalone
profiles.

> **MEDIA — screenshot:** header with GW/GATE/CRON chips populated, plus a
> second shot showing the stale `≈` marker after blocking the backend.
> Save as `docs/media/stage-6-analytics.png`.

---

## Stage 7 — Toggle queue (reliability)

**What you see.** Nothing different on screen normally; it is the engine behind
stages 3/4.

**What it does.** Park/wake clicks are never dropped: they enqueue FIFO and one
worker runs them strictly sequentially (backend call → drive animation →
finalize → next). A click on a still-queued bay cancels its pending toggle; a
click on the running bay queues its inverse. The 15 s status poll never flips a
busy bay's state mid-animation. Park/wake invoke the local
`hermes gateway stop|start` CLI with `HERMES_HOME` scoped to the validated target,
The invocation uses `shell=False` and a 45-second timeout. A normal completion is successful only
when the CLI exits zero and the backend observes the requested state; after a
timeout, the backend still checks the observed state before reporting success.
`PARK IDLE >24H` rechecks inactivity before every stop, skips unknown activity
ages and never parks the current profile. Manual parking of a profile active
within 120 seconds is refused unless the user explicitly confirms Force Park
(interrupt); bulk idle parking never interrupts active work.

> **MEDIA — video:** rapid double-clicks on one bay (cancel + queue) and a
> simultaneous PARK IDLE + manual wake, showing the queue serializing and the
> final states settling correctly. Save as `docs/media/stage-7-queue.mp4`.

---

## Stage 8 — Health signs

**What you see.** A yellow warning triangle (degraded) or a red octagon (backend
down) at the disc rim. When down, all operations are blocked with a warn
notification (also driven from the real `host.state.gateway` atom when the
Hermes backend drops).

**What it does.** Surfaces backend/health problems at a glance instead of
failing silently. In multiplex mode parking frees no measurable RAM — the marker
and unserve are the whole effect.

> **MEDIA — screenshot:** red octagon + blocked state with the warn toast after
> stopping the backend. Save as `docs/media/stage-8-health.png`.

---

## Visual rules (settled with the owner)

- Slot count is always even: odd profile counts get a `P` placeholder bay.
- Bay names are painted on the asphalt **under** disc/car/plate/column — the
  disc cuts a circle out of the lettering (Z-order is intentional). Names fill
  the bay width (>=80%, centred, height-guarded), wrap into up to 3 balanced
  rows (ragged last row < first/1.8 is rebalanced, cuts land before consonants),
  hyphen breaks preferred, `...` replaces the last letter on overflow.
- Memory plate (torn paper) shows only when the slot is active with `memMB > 0`.
  When memory is cleaned (parked / memMB -> 0) the plate detaches and rolls off
  the bottom of the screen; the fall triggers exactly once per loss event.
- Car/disc identity colors come from `ui_meta` in each `profile.yaml`
  (`hermes-bots` color) — same color in the chat list, the orb, and the car
  paint. Profile avatar images are requested through Hermes' supported
  `profiles.get_asset` RPC and drawn into discs when available; the pane does
  not read avatar files directly or write/materialize avatars in profile homes.
  Failed or missing avatar requests fall back to the color orb.
- Ambient critters stroll the lot with a walk -> sit -> scratch/peck ->
  walk-elsewhere state machine.
