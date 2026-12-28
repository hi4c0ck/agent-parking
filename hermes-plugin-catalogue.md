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
- **Version:** {{VERSION}}  (from `src/desktop/plugin.js` / manifest)
- **Maintainer:** {{MAINTAINER}}
- **License:** {{LICENSE}}
- **Repository:** {{REPO_URL}}
- **Homepage / docs:** {{DOCS_URL}}

## One-line summary

{{One sentence, max ~120 chars: what a user gets in one line.}}

## What it does

Agent Parking is a bottom-strip parking-lot control pane for Hermes profiles.
Each profile becomes a bay with a pixel car, a fuel column, and a painted name,
so at a glance you see what is served and what is idle. Click a fuel column to
park/wake (bots and cron go offline until woken), click a car for a quick-action
popup (park/unpark, new chat, last chat), and drive the whole pane into an 8-bit
driving scene via the DRIVE button.

## Who it is for

{{Target users: Hermes operators juggling many profiles / power users who need
visibility + quick control over many profiles.}}

## Features

- **Parking/waking** per profile via fuel column or popup, with a FIFO toggle
  queue so clicks are never dropped and run sequentially.
- **Quick-action popup** on car/empty-disc click: Park/Unpark, New Chat, Last
  Chat.
- **Bulk park idle >24h** and **add current profile as a bay**.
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

{{Step-by-step for the catalogue platform: where the file lives, how the
desktop plugin is loaded, whether the backend dashboard half is required, and
how to enable it.}}

Example for a Hermes desktop plugin:
1. Place `plugin.js` in `~/.hermes/desktop-plugins/agent-parking/`.
2. Reload desktop plugins (⌘K → Reload desktop plugins) or restart the app.
3. Optionally deploy the backend half to
   `~/.hermes/plugins/agent-parking/dashboard/` and add `agent-parking` to
   `plugins.enabled` for live analytics.

## Requirements

- Hermes Agent **1.1.2 or newer** (Plugin SDK RPC and profile-routing APIs).
- Hermes desktop runtime with plugin support (canvas + rAF).
- {{Node/browser minimums, if any.}}
- {{Backend (Python) only for live analytics / accurate idle ages; without it the
  pane still works with local state and refuses unsafe toggles honestly.}}

## Configuration

{{Config keys, env vars, profile.yaml fields, and defaults. E.g.:
- `gateway.standalone: true` in profile.yaml to free full process RSS on park.
- Whether the backend dashboard half is enabled.
- Any theme/palette preferences.}}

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

- Screenshots: {{links or folder}}
- GIFs / video: {{links or folder}}

## Screenshots / media placeholders (for the listing)

Capture and attach:
- `stage-1-idle.png` — lot at idle with bays, cars, columns, names, toolbar.
- `stage-2-toolbar.gif` — FX/ZOO toggling (decorations and critters).
- `stage-3-park-wake.gif` — full park/wake cycle with car animation.
- `stage-4-popup.png` — popup open with all three buttons.
- `stage-5-drive.mp4` — drive-mode loop (road dashes, car flex, backgrounds).
- `stage-6-analytics.png` — header chips populated + stale marker.
- `stage-7-queue.mp4` — rapid clicks serializing through the queue.
- `stage-8-health.png` — backend-down marker + blocked state + warn toast.

## Tags

`{{tags: productivity, profiles, control, parking, driving, analytics}}`

## Changelog

- {{VERSION}} — {{summary}}
