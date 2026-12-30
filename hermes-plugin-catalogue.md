# Hermes Plugin Catalogue — Registration Template

Copy this into the Hermes plugin catalogue (or the PR/listing that feeds it) and
fill every `{{PLACEHOLDER}}`. Delete sections that do not apply. Keep the
description natural and in English. Facts only — no marketing fluff, no
unverifiable claims.

---

## Identity

- **Name:** Agent Parking
- **Slug / id:** `agent-parking`
- **Kind:** desktop plugin (pane widget) + optional backend dashboard half
- **Version:** 0.2.2  (from `src/desktop/plugin.js` / manifest)
- **Maintainer:** hi4c0ck
- **License:** MIT
- **Repository:** https://github.com/hi4c0ck/agent-parking.git
- **Homepage / docs:** https://github.com/hi4c0ck/agent-parking#agent-parking

## One-line summary

A bottom-strip parking-lot control pane for Hermes profiles — park/wake profiles, quick-action popups, an 8-bit drive mode, and live served/parked analytics at a glance.

## Who it is for

Hermes operators juggling many profiles who need visibility into what is served/idle plus quick control over background bots and cron.

## What it does

Agent Parking is a bottom-strip parking-lot control pane for Hermes profiles.
Each profile becomes a bay with a pixel car, a fuel column, and a painted name,
so at a glance you see what is served and what is idle. Click a fuel column to
park/wake (bots and cron go offline until woken), click a car for a quick-action
popup (park/unpark, new chat), and drive the whole pane into an 8-bit driving
scene via the DRIVE button.

## Features

- **Parking/waking** per profile via fuel column or popup, with a FIFO toggle
  queue so clicks are never dropped and run sequentially.
- **Quick-action popup** on car/empty-disc click: Park/Unpark, New Chat.
- **PARK IDLE >24H** bulk-parks profiles idle over 24 hours (staggered).
- **Ambient controls:** FX (hide discs/icons/fuel columns) and ZOO (ambient
  critters) toggles.
- **Drive mode:** full-window monochrome 8-bit driving scene with animated car,
  streaming road dashes, cycling backgrounds, and a 3-tone palette (default
  art-deco gold, switchable to the profile's paint).
- **Live analytics:** served/parked state, real idle ages, total gateway
  footprint, GATE fleet and CRON-silenced chips, stale-data marker.
- **Health signs:** degraded/backend-down markers at the disc rim that block
  operations with a warning.
- **Honest backend:** park/wake animate only on a verified ok; refuse with a
  warn rather than fake a park.

## How to install

## How to install

1. Place `plugin.js` in `~/.hermes/desktop-plugins/agent-parking/`.
2. Reload desktop plugins (⌘K → Reload desktop plugins) or restart the app.
3. Optionally deploy the backend half to
   `~/.hermes/plugins/agent-parking/dashboard/` and add `agent-parking` to
   `plugins.enabled` for live analytics.

## Requirements

- Hermes Agent **1.1.2 or newer** (Plugin SDK RPC and profile-routing APIs).
- Hermes desktop runtime with plugin support (canvas + rAF).
- No Node/browser minimums (standalone canvas plugin).
- Backend (Python) only for live analytics / accurate idle ages; without it
  the pane still works with local state and refuses unsafe toggles honestly.

## Configuration

- `fleet-control.json` (opt-in): `{"enabled": true,
  "allowed_profiles": ["plugin-studio", "another-profile"]}` in the Agent
  Parking plugin data directory. `"*"` expands to all SDK roster profiles
  except `default`. The default profile cannot be parked.
- `gateway.standalone: true` in profile.yaml to free full process RSS on park
  (standalone profiles only).
- Without the backend dashboard half, live analytics are unavailable but the
  pane still works with local state and honest refusal on unsafe toggles.

## Behavior notes (honesty)

- In multiplex mode parking frees no measurable RAM (measured) — it blocks
  unnecessary operations (marker + unserve), not memory.
- Without the backend, unsafe toggles refuse with a warning instead of animating
  a fake park.
- There is no per-profile memory in multiplex mode (shared process); per-profile
  RSS appears only for standalone profiles.
- The 15s status poll keeps the last good payload and flags it stale rather than
  freezing.

## Media

- Screenshots: `docs/media/`
- GIFs / video: `docs/media/`

## Screenshots / media placeholders (for the listing)

Capture and attach:
- `stage-1-idle.png` — lot at idle with bays, cars, columns, names, toolbar.
- `stage-2-toolbar.gif` — FX/ZOO toggling (decorations and critters).
- `stage-3-park-wake.gif` — full park/wake cycle with car animation.
- `stage-4-popup.png` — popup open with both buttons.
- `stage-5-drive.mp4` — drive-mode loop (road dashes, car flex, backgrounds).
- `stage-6-analytics.png` — header chips populated + stale marker.
- `stage-7-queue.mp4` — rapid clicks serializing through the queue.
- `stage-8-health.png` — backend-down marker + blocked state + warn toast.

## Tags

`productivity, profiles, control, parking, driving, analytics`

## Changelog

- 0.2.2 — WP1 cron correctness (multi-page tooltip, job-state marker), WP2 UI
  honesty (removed inert + CUR / Last Chat controls), WP3 source cleanup
  (removed obsolete catalog/), WP4 deployment integrity (--check covers all
  deployed files; config parser handles all plugins.enabled shapes).
