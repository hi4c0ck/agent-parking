/**
 * Agent Parking — bottom-strip packing lot for Hermes profiles ("slots").
 *
 * Disk-door plugin, one file (desktop-plugins/agent-parking/plugin.js).
 * EVERYTHING is drawn on a single canvas (like the its-in-your-head
 * portrait): header metrics + buttons, the asphalt lot with marked bays
 * and a central driving aisle, two rows of vertical pixel cars, and a
 * bubbling fuel column next to every car. Canvas mechanics mirror iiyh:
 * ResizeObserver fit, DPR-aware backing store, theme vars resolved off
 * the canvas element, rAF loop (bubbles + drive animations).
 *
 * Interactions (this round): wheel pans the lot; clicking a fuel column
 * toggles its bay — the car drives out (spot keeps the project's painted
 * circle emblem) or drives back in. Header buttons are wired too.
 *
 * BACKEND STATUS (real, since the plugin_api.py half shipped):
 * slot served/parked state, per-profile last-activity and the total
 * gateway RSS come from the Python backend (ctx.rest ->
 * /api/plugins/agent-parking/status, polled every 15s); park/wake call
 * the native `hermes -p <profile> gateway stop/start` through it and
  * only animate on a verified ok. In multiplex mode parking frees no
  * measurable RAM (shared process; measured 809->817MB WS across a
  * park/wake round-trip) — it takes that profile's bots+cron offline.
  * Per-profile MB is shown only for standalone profiles (own process).
  * Without the backend (ctx.rest missing / not in plugins.enabled),
  * toggles refuse honestly instead of animating a fake park.
  */

 // ---- Drive-mode input state (persistent across frames) ----
function parkErr(...args) { if (typeof console !== 'undefined') console.error('[agent-parking]', ...args) }
 const driveKeys = {
   left: false,
   right: false,
   accel: false,
   brake: false,
 }

 const clearDriveKeys = () => {
   driveKeys.left = false
   driveKeys.right = false
   driveKeys.accel = false
   driveKeys.brake = false
 }

import { useEffect, useRef, useState, useCallback } from 'react'
import { haptic, host, useValue } from '@hermes/plugin-sdk'
import { jsx } from 'react/jsx-runtime'

// --- Drive motion, camera, shot director, suspension (src/ modules) ---
import {
  computeDriveMotion,
  createDriveMotionState,
  DRIVE_WHEELBASE,
  DRIVE_REAR_TRACK_WIDTH,
  DRIVE_ROAD_HALF_W,
  DRIVE_LAT_MIN,
  DRIVE_LAT_MAX,
  DRIVE_LAT_START,
  LOOKAHEAD_DISTANCES,
} from '../drive/motion.js'
import {
  solveDriveCameraPose,
  CAMERA_MODE_FOLLOW,
} from '../drive/camera.js'
import {
  updateShotDirector,
  createShotDirectorState,
  resetShotDirector,
  SHOT_MODE_FOLLOW,
} from '../drive/shot-director.js'
import { updateSuspension, createSuspensionState } from '../drive/suspension.js'
import { computeRigidTransform, computeUprightSpritePose } from '../drive/car.js'
import { getDriveSceneState } from '../drive/scene-cycle.js'
import { aggregateCronStatus, cronStatusColor, getCronJobState, getCronTooltipPage } from '../shared/cron-status.js'

const ID = 'agent-parking'
const STORAGE_KEY = 'slots.v1'
const IDLE_PARK_SEC = 24 * 3600
const BAY_W = 132
const BAY_GAP = 4
const AISLE_H = 16
const HEADER_H = 24
const PAD = 8
const ZOO_STORAGE_KEY = 'zoo.v1'
const EFFECTS_STORAGE_KEY = 'fx.v1'
const DRIVE_MODE_STORAGE_KEY = 'drive-mode.v1'
// Gate-icon strip (Agnes pixel-art, 8 cells × 32px, white silhouette on
// transparent): telegram, email, discord, slack, whatsapp, signal, matrix,
// gear(generic). Loaded once into an offscreen canvas; drawParking skips
// the row until it is ready (honest, no placeholder squares).
const GATE_ICON_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAQAAAAAgCAYAAAD9qabkAAAD6ElEQVR4nO1dy27sIAzNRLPvpgv+/+uy6OZ+wa1mkQohHn7bEI40qiYh2MEPjDHT1+GI6+ff//T99fr89aD/od26l/PUa9eDRB+1vqB9Yp+xkAOFZyv6l5EeaugCtd/zMMaH+ftzBEXJG4VXiT4sYcVfT/YWPHjSjqgL5g6ghOfsj6Et0Zb6rtjnojvYaAZ4OYxVFPmcUWZ9blhkEQZChBZFsBh4G4DnmF1BaUs58VE/akZHYd4iH3Ab/00ndwZR14DYNR+mPeSdyzGThHcO6HJ22KVMRnkbrrxKeu9DCFIDaSEUb6FLwCpiyuloyCbqDOwBqaXjKLLIZeqeA8hRm5VX8/gzoSYHy6Xahj5UtiO4BqlhqK2waBQuab5j/j2iY4qwZbY6krEesJcAGAZ7BmStXNg+JWe6HXlsRMVb04D2LLEmtlz1ALUbSuRQm9RAOYDVjd97GywqajzOwPfKSN9fr1ZupnWvh1OjYm9mJSkHkTKweft7DCnC2WgrfE1WtfvcMUyDPqTpS9TKYLaHT48y3W0IG1g9wRrafY2ja2nQR+8+hb5FoVxJ4z3zbL0SMF6bkkDFFg3l97VrASBYVU8v4tod8gykroBVB0Bl7AiMMgKiREW19haRlVb/ra1TbUCcU6td7x6W/gXkY3QtIk7K2lSzNHQ1cNb+kcbX0wlQz2dI1dIfDN4iybCGvwhAaq0SAdGjDOsx1qysLL/vZOdcODEC5CoS9XmoYt1tynVrVFAPTGm27wGTj5hh/Dc6OQDqyTEt5OFUK+tKCbl6iRKL45izoeUE9rkBPWhuxXcrAT2OyvZ4gFy/cUcB0Y1P8qQXpj1nhtY+tPUkJOfj6OhKQE4YT32mllHv8cilC+Gr9jkehujOdTYkofMxmHqCUMeBKSF6L8TWUFDtyrPZwM3Ce45ZCigvrhPAFhORHECUfWCrPjDvHVGptNGqexg9J1GtR8WscroaEx4110Te+sPWAlAr0aJAuq7bGxHzOx5r4Ejvb8GL2BIAw+is3tYC5SwovcSo5Slq+/eHMbx2DaLsVqQgNsHKAWjst2sm1CwTmJpOAJqAxCi7pUJ61pNo8YSBZzRc0mBV/0HDSGhiw6LEGLs1yFWMES1MOIpVnIjLFihPlrs6kej36GKW21D+yb8KXAsjsSfXZls3PwEY5bHGE+inyvjnkSF0QqlNpuq7AJwBsiraqR1v7fEURWm8t8ueYHxR0NNPqr627on9XwAOrCv2olQJQpWaU0Q1o+F5nTxsYeYk4aifU7pD6Owa4Qcmekk3SaHXZlBvpdas+pSENw8pwBhoQqUScPVBewIiyDACD8fi+AUl8+/31oXfgQAAAABJRU5ErkJggg=='
const GATE_ICON_IDX = { telegram: 0, email: 1, discord: 2, slack: 3, whatsapp: 4, signal: 5, matrix: 6 }
// Native platform colours: each gate icon paints in its own brand hue
// (hard recognisability: tg sky-blue, gmail red, blurple, slack crimson,
// whatsapp green, signal blue, matrix magenta). Unknown -> pane accent.
const GATE_COLORS = {
  telegram: '#2aabee',
  email: '#ea4335',
  discord: '#5865f2',
  slack: '#e01e5a',
  whatsapp: '#25d366',
  signal: '#3a76f0',
  matrix: '#eb4599',
  whatsapp_cloud: '#25d366',
}

// Compact monogram for unknown platform adapters: colored square with
// the first letter of the platform id. Distinct from the gear so the
// user knows a provider exists without needing the exact icon.
function drawGateBadge(ctx, cx, cy, size, color, label) {
  const r = size / 2
  ctx.save()
  ctx.fillStyle = color || '#888'
  ctx.fillRect(cx - r, cy - r, size, size)
  ctx.strokeStyle = 'rgba(255,255,255,0.3)'
  ctx.lineWidth = 1
  ctx.strokeRect(cx - r + 0.5, cy - r + 0.5, size - 1, size - 1)
  ctx.fillStyle = '#fff'
  ctx.font = '700 ' + (size * 0.62) + 'px monospace'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const letter = (label || '?').charAt(0).toUpperCase()
  ctx.fillText(letter, cx, cy + 0.5)
  ctx.restore()
  return { x: cx - r - 2, y: cy - r - 2, w: size + 4, h: size + 4 }
}
let gateSprite = null
// Runtime tint: the strip bakes off-white, but pane themes (dark/light/wet)
// change context, so repaint silhouettes in their native platform colour
// (GATE_COLORS; accent for unknown) at render time (per-color cache;
// source-in keeps the alpha profile intact).
const gateTints = new Map()
const MAX_GATE_TINT_CACHE = 16
const MAX_PROFILE_VISUAL_CACHE = 32

function releaseCanvasResource(canvas) {
  if (!canvas || typeof canvas.width !== 'number') return
  try { canvas.width = 0; canvas.height = 0 } catch (e) {}
}

function releaseAvatarResource(entry) {
  const img = entry && (entry.img || entry.pending)
  if (!img) return
  try {
    img.onload = null
    img.onerror = null
    if (typeof img.getContext === 'function') { img.width = 0; img.height = 0 }
    else if (typeof img.removeAttribute === 'function') img.removeAttribute('src')
    if (entry) { entry.img = null; entry.pending = null }
  } catch (e) {}
}

function touchCache(cache, key, value) {
  if (cache.get(key) !== value) return
  cache.delete(key)
  cache.set(key, value)
}

function trimCache(cache, limit, release) {
  while (cache.size > limit) {
    const oldestKey = cache.keys().next().value
    const value = cache.get(oldestKey)
    cache.delete(oldestKey)
    if (release) release(value)
  }
}
function gateTinted(color) {
  if (!color || !gateSprite) return gateSprite
  let c = gateTints.get(color)
  if (c) { touchCache(gateTints, color, c); return c }
  if (!c) {
    c = document.createElement('canvas')
    c.width = 256
    c.height = 32
    const g = c.getContext('2d')
    g.drawImage(gateSprite, 0, 0)
    g.globalCompositeOperation = 'source-in'
    g.fillStyle = color
    g.fillRect(0, 0, 256, 32)
    gateTints.set(color, c)
    trimCache(gateTints, MAX_GATE_TINT_CACHE, releaseCanvasResource)
  }
  return c
}
try {
  const _gi = new Image()
  _gi.onload = () => {
    const _c = document.createElement('canvas')
    _c.width = 256
    _c.height = 32
    _c.getContext('2d').drawImage(_gi, 0, 0)
    gateSprite = _c
  }
  _gi.src = 'data:image/png;base64,' + GATE_ICON_B64
} catch (e) { /* no DOM yet: rows stay hidden until reload */ }
// Ambient critter roster: only ONE is on stage at a time (this resolution
// is too small for a herd); each walks in from behind a lot edge, roams,
// then walks back out. The ZOO toolbar button suspends the whole zoo.
const CRITTER_KINDS = [
  { kind: 'cat', speed: 13 },
  { kind: 'dog', speed: 10 },
  { kind: 'bird', speed: 21 },
  { kind: 'cat', speed: 11, fur: '#8b93a0' },
  { kind: 'bird', speed: 17 },
]
// fuel column level is a served indicator (0.85 served / 0 parked);
// per-profile RSS does not exist in multiplex mode, so no MB scale.
const COL_W = 18
const COL_H = 48
const LEAVE_MS = 1700
const ARRIVE_MS = 1250

// Car paint = the profile's ui_meta color (profile.yaml hermes-bots), so
// the car, the disc orb and the chat-list avatar share one identity color.
// Hash palette remains as fallback for unknown/future profile ids.
const PAINTS = {
  'engine-workspace': '#c40d0d',
  default: '#8a94a6',
  visionmachine: '#4bdd94',
  'plugin-studio': '#4b94dd',
  ironmate: '#dd944b',
  nmark: '#944bdd',
  tradyme: '#4bdddd',
  'media-pipeline': '#94dd4b',
  indiegamerockstar: '#dd4b94',
}
const PAINT_FALLBACK = ['#00b8cc', '#e8448c', '#f2b705', '#6cb33f', '#e8703a', '#7a5fd0', '#d8443c', '#3a8fd8']

function paintFor(id) {
  return PAINTS[id] || PAINT_FALLBACK[hashFor(id) % PAINT_FALLBACK.length]
}

function hashFor(id) {
  let h = 0
  for (let i = 0; i < id.length; i++) h += id.charCodeAt(i)
  return h
}

// Body variants (reference sprite-sheet set): length/width factors + rear
// type (0 sedan, 1 hatch, 2 pickup). Wider factors make cars chunkier and
// each silhouette more distinct at compact pane heights.
const CAR_VARIANTS = [
  { rear: 0, lenF: 1.0, widF: 1.08 },
  { rear: 1, lenF: 0.93, widF: 1.18 },
  { rear: 1, lenF: 0.88, widF: 1.28 },
  { rear: 2, lenF: 1.06, widF: 1.24 },
  { rear: 0, lenF: 1.12, widF: 1.08 },
  { rear: 1, lenF: 0.92, widF: 1.42 },
]
function variantOf(slot) {
  return CAR_VARIANTS[hashFor(slot.id) % CAR_VARIANTS.length]
}

function initialsFor(id) {
  const parts = id.split('-').filter(Boolean)
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase()
  return id.slice(0, 2).toUpperCase()
}

const nowSec = () => Math.floor(Date.now() / 1000)
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3)
const easeInQuad = (t) => t * t
const smoothstep = (a, b, t) => {
  const x = clamp((t - a) / (b - a), 0, 1)
  return x * x * (3 - 2 * x)
}

// Provisional first-run roster (real profile names on the owner box).
// The backend /status poll replaces this wholesale within seconds:
// real served/parked state, real lastActive per profile — the seed
// values below are only what paints before the first poll lands.
function seedSlots() {
  // No fake roster — real profiles come from the backend via SDK.
  return []
}

function fmtMem(mb) {
  if (!mb || mb <= 0) return '—'
  if (mb < 1024) return String(Math.round(mb)) + 'M'
  return (mb / 1024).toFixed(2).replace(/0$/, '') + 'G'
}

function fmtAge(sec) {
  const s = Math.max(0, Math.floor(sec))
  if (s < 90) return Math.max(1, s) + 's'
  if (s < 3600) return Math.floor(s / 60) + 'm'
  if (s < 86400) return Math.floor(s / 3600) + 'h'
  return Math.floor(s / 86400) + 'd'
}

function currentProfileName(value) {
  if (typeof value === 'string' && value) return value
  if (value && typeof value === 'object' && typeof value.name === 'string' && value.name) {
    return value.name
  }
  return 'default'
}

// Resolve theme colors/fonts off the canvas element (it inherits the pane's
// custom properties; document.body may not) — same door iiyh resolves accent.
// Asphalt + markings are derived from theme luminance: light grey asphalt
// with white paint on light themes, dark wet asphalt on dark themes.
function luminanceOf(color) {
  if (!color) return null
  const c = color.trim()
  let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c)
  if (m) {
    let hex = m[1]
    if (hex.length === 3) hex = hex.split('').map((ch) => ch + ch).join('')
    const n = parseInt(hex, 16)
    return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255
  }
  m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/.exec(c)
  if (m) return (0.2126 * +m[1] + 0.7152 * +m[2] + 0.0722 * +m[3]) / 255
  m = /oklch\(\s*([\d.]+)(%?)/.exec(c)
  if (m) return m[2] ? +m[1] / 100 : +m[1]
  return null
}

function resolveTheme(canvas) {
  const pick = (cs, names, fb) => {
    for (const n of names) {
      const v = cs.getPropertyValue(n).trim()
      if (v && v.length > 1) return v
    }
    return fb
  }
  try {
    const cs = getComputedStyle(canvas)
    const sec = pick(cs, ['--ui-text-secondary', '--foreground'], '#cfd6e4')
    const bgL = luminanceOf(pick(cs, ['--ui-background', '--background', '--editor-background', '--ui-bg'], ''))
    const secL = luminanceOf(sec)
    const dark = bgL !== null ? bgL < 0.5 : secL !== null ? secL > 0.5 : true
    return {
      accent: pick(cs, ['--ui-accent', '--accent', '--color-accent'], '#58c7e8'),
      sec,
      quat: pick(cs, ['--ui-text-quaternary', '--ui-text-tertiary'], '#7c8698'),
      stroke: pick(cs, ['--ui-stroke-secondary'], '#3a4356'),
      mono: pick(cs, ['--ui-font-mono'], 'ui-monospace, monospace'),
      asphalt: dark ? '#15171b' : '#b7bac0',
      mark: dark ? 'rgba(232,238,244,0.88)' : 'rgba(250,250,252,0.95)',
      wet: dark,
    }
  } catch (e) {
    return { accent: '#58c7e8', sec: '#cfd6e4', quat: '#7c8698', stroke: '#3a4356', mono: 'ui-monospace, monospace', asphalt: '#15171b', mark: 'rgba(232,238,244,0.88)', wet: true }
  }
}

// Paint shading: 3-tone mask system from the reference sprite sheet —
// base paint, shadow (darken ~28%), highlight (lighten toward white ~18%).
function shadeRGB(hex, f) {
  const n = parseInt(hex.slice(1), 16)
  let r = (n >> 16) & 255
  let g = (n >> 8) & 255
  let b = n & 255
  if (f <= 1) {
    r = Math.round(r * f)
    g = Math.round(g * f)
    b = Math.round(b * f)
  } else {
    const t = f - 1
    r = Math.round(r + (255 - r) * t)
    g = Math.round(g + (255 - g) * t)
    b = Math.round(b + (255 - b) * t)
  }
  return 'rgb(' + r + ',' + g + ',' + b + ')'
}
const CAR_OUTLINE = '#6e6e6e'
const CAR_GLASS_DARK = '#454c55'
const CAR_TIRE = '#151515'
const CAR_WINDSHIELD = '#82d8f7'

// Car body painted into a 92x44 design-space sprite (nose = +x), cached
// per profile and drawn downscaled with smoothing off — the sprite sheet's
// pixel detail survives small pane heights as chunky nearest-neighbor
// pixels instead of mushy sub-pixel lines.
function paintCarBody(ctx, slot) {
  const paint = paintFor(slot.id)
  const shadow = shadeRGB(paint, 0.72)
  const hi = shadeRGB(paint, 1.18)
  const rear = variantOf(slot).rear
  const R = (x, y, w, h, fill, alpha) => {
    ctx.save()
    if (alpha !== undefined) ctx.globalAlpha *= alpha
    ctx.fillStyle = fill
    ctx.fillRect(x, y, w, h)
    ctx.restore()
  }
  // ground shadow, then silhouette (outline pass), paint inset by 1px
  R(10, 12, 78, 26, '#000000', 0.22)
  R(9, 9, 76, 26, CAR_OUTLINE)
  R(4, 14, 8, 16, CAR_OUTLINE)
  R(82, 14, 8, 16, CAR_OUTLINE)
  R(10, 10, 74, 24, paint)
  R(5, 15, 6, 14, paint)
  R(83, 15, 6, 14, paint)
  // fender shade strips along the body edges
  R(12, 10, 70, 2, shadow, 0.85)
  R(12, 32, 70, 2, shadow, 0.85)
  // hood: panel lines converging from the windshield + center crease
  R(66, 12, 16, 2, shadow)
  R(66, 30, 16, 2, shadow)
  R(68, 21, 14, 2, hi)
  // front bumper face + headlight notches
  R(84, 15, 4, 14, shadow)
  R(86, 15, 3, 5, '#eaf6ff', 0.95)
  R(86, 24, 3, 5, '#eaf6ff', 0.95)
  // windshield: dark frame, cyan band, white diagonal shine
  R(57, 10, 12, 24, '#2b2f33')
  R(58, 11, 10, 22, CAR_WINDSHIELD)
  R(59, 28, 3, 3, '#ffffff', 0.9)
  R(61, 23, 3, 3, '#ffffff', 0.9)
  R(63, 18, 3, 3, '#ffffff', 0.9)
  // mirrors at the windshield base
  R(55, 6, 6, 3, shadow)
  R(55, 35, 6, 3, shadow)
  // side windows (charcoal) with base-color pillars
  R(42, 11, 16, 4, CAR_GLASS_DARK)
  R(42, 29, 16, 4, CAR_GLASS_DARK)
  R(48, 11, 1, 4, paint)
  R(54, 11, 1, 4, paint)
  R(48, 29, 1, 4, paint)
  R(54, 29, 1, 4, paint)
  // roof center highlight
  R(42, 16, 16, 12, hi, 0.65)
  // rear section by variant
  if (rear === 0) {
    // sedan: rear window band + trunk deck
    R(30, 10, 10, 24, '#2b2f33')
    R(31, 11, 8, 22, CAR_GLASS_DARK)
    R(28, 13, 1, 18, shadow)
  } else if (rear === 1) {
    // hatch: wide rear glass merging toward the bumper
    R(28, 10, 12, 24, '#2b2f33')
    R(29, 11, 10, 22, CAR_GLASS_DARK)
  } else {
    // pickup: cab separator + open hollow bed
    R(31, 10, 2, 24, CAR_OUTLINE)
    R(11, 11, 20, 22, shadow)
    R(13, 13, 16, 18, '#2e3237')
  }
  // rear bumper face + taillight corners
  R(5, 15, 4, 14, shadow)
  R(5, 16, 2, 4, '#8a3434', 0.9)
  R(5, 24, 2, 4, '#8a3434', 0.9)
  // wheels protruding past the outline (front by windshield, rear by glass/bed)
  R(62, 4, 9, 6, CAR_TIRE)
  R(62, 34, 9, 6, CAR_TIRE)
  R(26, 4, 9, 6, CAR_TIRE)
  R(26, 34, 9, 6, CAR_TIRE)
}

const carSpriteCache = new Map()
const carShadeCache = new Map()

// Grayscale shade map derived from the car sprite: white = rear end (faces
// the bumper-height light from the aisle), black = front/nose (faces away),
// gray = roof/sides (ambient). Used for directional light/shade on the car
// body without touching its opacity.
function carShadeMap(slot) {
  let sm = carShadeCache.get(slot.id)
  if (sm) { touchCache(carShadeCache, slot.id, sm); return sm }
  const spr = carSprite(slot)
  sm = document.createElement('canvas')
  sm.width = 200
  sm.height = 116
  const sctx = sm.getContext('2d')
  sctx.drawImage(spr, 0, 0)
  const img = sctx.getImageData(0, 0, 200, 116)
  const data = img.data
  const v = variantOf(slot)
  const halfW = 92 * v.lenF
  const halfH = 26 * v.widF
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] > 0) {
      const px = (i / 4) % 200
      const py = (i / 4 / 200) | 0
      const cx = clamp((px - 100) / halfW, -1, 1)
      const cy = clamp((py - 58) / halfH, -1, 1)
      // Light from rear (left side of sprite). Rear faces light -> bright,
      // front faces away -> dark. Roof edges get less directional effect.
      const shade = 0.5 + 0.5 * (-cx) * (1 - 0.4 * Math.abs(cy))
      const g = Math.round(clamp(shade, 0, 1) * 255)
      data[i] = g
      data[i + 1] = g
      data[i + 2] = g
      data[i + 3] = 255
    } else {
      data[i] = 0
      data[i + 1] = 0
      data[i + 2] = 0
      data[i + 3] = 0
    }
  }
  sctx.putImageData(img, 0, 0)
  carShadeCache.set(slot.id, sm)
  trimCache(carShadeCache, MAX_PROFILE_VISUAL_CACHE, releaseCanvasResource)
  return sm
}

function carSprite(slot) {
  let spr = carSpriteCache.get(slot.id)
  if (spr) { touchCache(carSpriteCache, slot.id, spr); return spr }
  const v = variantOf(slot)
  spr = document.createElement('canvas')
  spr.width = 200
  spr.height = 116
  const sctx = spr.getContext('2d')
  if (sctx) {
    sctx.translate(100, 58)
    sctx.scale(2 * v.lenF, 2 * v.widF)
    sctx.translate(-46, -22)
    paintCarBody(sctx, slot)
  }
  carSpriteCache.set(slot.id, spr)
  trimCache(carSpriteCache, MAX_PROFILE_VISUAL_CACHE, releaseCanvasResource)
  return spr
}

// Draws the cached sprite rotated nose-to-aisle; destination size keeps the
// variant's length/width factors, so wider variants (van/coupe) read wider.
// Initials stay unscaled overlays so they remain readable when compact.
function drawCar(ctx, slot, cx, cy, rot, alphaMul, lvl, mono, scale, theme) {
  const v = variantOf(slot)
  const dw = (100 * scale) / v.lenF
  const dh = (58 * scale) / v.lenF
  ctx.save()
  ctx.translate(Math.round(cx), Math.round(cy))
  ctx.rotate(rot)
  ctx.globalAlpha *= alphaMul
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(carSprite(slot), -dw / 2, -dh / 2, dw, dh)
  // Directional lighting from rear (bumper height, aisle side). Car stands
  // rear-to-light, so the trunk end catches the light. Added as pure
  // screen (light only, never darkens) so the car stays opaque and the
  // "shadow" never flickers — the nose just doesn't get the extra light.
  if (theme.wet && lvl > 0) {
    const sm = carShadeMap(slot)
    const sx = -dw / 2
    const sy = -dh / 2
    ctx.save()
    ctx.globalCompositeOperation = 'screen'
    ctx.globalAlpha = 0.45 * lvl
    ctx.drawImage(sm, sx, sy, dw, dh)
    ctx.restore()
  }
  ctx.restore()
  // initials upright on the HOOD (viewer-readable at any car rotation),
  // nudged to the car's left in DEEP translucent ink: the bay light carries
  // the state, so the lettering recedes instead of glowing on top of it
  const hoodOff = 92 * scale * v.lenF * 0.3
  const sideOff = 4
  const hx = cx + Math.cos(rot) * hoodOff + Math.sin(rot) * sideOff
  const hy = cy + Math.sin(rot) * hoodOff - Math.cos(rot) * sideOff
  ctx.save()
  ctx.globalAlpha = alphaMul
  ctx.font = '700 9px ' + mono
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = 'rgba(16,18,23,0.6)'
  ctx.fillText(initialsFor(slot.id), hx, hy)
  ctx.restore()
}

function mixHex(a, b, t) {
  const pa = parseInt(a.slice(1), 16)
  const pb = parseInt(b.slice(1), 16)
  const r = Math.round(((pa >> 16) & 255) + (((pb >> 16) & 255) - ((pa >> 16) & 255)) * t)
  const g = Math.round(((pa >> 8) & 255) + (((pb >> 8) & 255) - ((pa >> 8) & 255)) * t)
  const bl = Math.round((pa & 255) + ((pb & 255) - (pa & 255)) * t)
  return '#' + ((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1)
}

function fmtIdle(sec) {
  const s = Math.max(0, Math.floor(sec || 0))
  if (s < 60) return s + 'S'
  if (s < 3600) return Math.floor(s / 60) + 'M'
  if (s < 86400) return Math.floor(s / 3600) + 'H ' + Math.floor((s % 3600) / 60) + 'M'
  return Math.floor(s / 86400) + 'D ' + Math.floor((s % 86400) / 3600) + 'H'
}

// Wrap a profile name into at most 3 lines within availW: breaks are
// preferred at '-' separators (PLUGIN- / STUDIO), over-wide segments are
// char-split. Returns null-ish short lines if it cannot fit at this size.
function wrapNameLines(ctx, full, availW) {
  const segs = full.split('-')
  const packed = []
  let cur = ''
  for (const seg of segs) {
    const cand = cur ? cur + '-' + seg : seg
    if (!cur || ctx.measureText(cand).width <= availW) cur = cand
    else {
      packed.push(ctx.measureText(cur + '-').width <= availW ? cur + '-' : cur)
      cur = seg
    }
  }
  if (cur) packed.push(cur)
  const out = []
  for (const ln of packed) {
    if (ctx.measureText(ln).width <= availW) out.push(ln)
    else {
      const cw = Math.max(1, ctx.measureText('W').width)
      const per = Math.max(2, Math.floor(availW / cw))
      for (let i = 0; i < ln.length; i += per) out.push(ln.slice(i, i + per))
    }
  }
  return out
}

// Project name painted across the whole bay head at the LARGEST size that
// fits the slot (width-limited, up to 3 rows, height-limited): short names
// like NMARK balloon to fill the slot, hyphenated ones break at the dash.
// Soft per-letter tones + halo + worn chips + dirt, like road paint.
function drawBayName(ctx, slot, x, y, bayW, rowH, topRow, theme, lvl) {
  if (slot.placeholder) return
  const seed = hashFor(slot.id)
  const paint = paintFor(slot.id)
  ctx.save()
  // dirt blotches on the asphalt
  ctx.fillStyle = theme.wet ? 'rgba(0,0,0,0.18)' : 'rgba(70,66,60,0.16)'
  for (let i = 0; i < 3; i++) {
    const bx = x + 12 + ((seed * (i + 3)) % Math.max(12, bayW - 36))
    const by = y + 7 + ((seed * (i + 5)) % Math.max(10, rowH - 16))
    ctx.beginPath()
    ctx.ellipse(bx, by, 6 + ((i * 3) % 7), 2.5, 0, 0, Math.PI * 2)
    ctx.fill()
  }
  const full = slot.id.toUpperCase()
  const availW = Math.max(28, bayW - 20)
  const maxBlockH = Math.max(14, rowH - 14)
  let fontPx = 44
  let lines = [full]
  for (;;) {
    ctx.font = 'italic 700 ' + fontPx + 'px ' + theme.mono
    lines = wrapNameLines(ctx, full, availW)
    if (lines.length <= 3 && lines.length * (fontPx + 3) <= maxBlockH) break
    if (fontPx <= 8) break
    fontPx -= 0.5
  }
  // still overflowing at min size: last letter of last row becomes '...'
  if (lines.length > 3) {
    lines = lines.slice(0, 3)
    let last = lines[2]
    while (last.length > 3 && ctx.measureText(last.slice(0, -1) + '...').width > availW) last = last.slice(0, -1)
    lines[2] = last.slice(0, -1) + '...'
  }
  // ragged last line (shorter than first/1.8): rebalance into even rows,
  // cutting before consonants where possible
  if (lines.length >= 2) {
    const wFirst = ctx.measureText(lines[0]).width
    const wLast = ctx.measureText(lines[lines.length - 1]).width
    if (wLast > 0 && wFirst / wLast > 1.8) {
      const isCons = (ch) => /^[BCDFGHJKLMNPQRSTVWXYZ]$/i.test(ch)
      const n = lines.length
      const cuts = []
      for (let i = 1; i < n; i++) {
        let cut = Math.round((full.length * i) / n)
        let guard = 0
        while (cut < full.length && guard < 3 && !isCons(full[cut]) && full[cut] !== '-') {
          cut++
          guard++
        }
        cuts.push(cut)
      }
      const rebalanced = []
      let prev = 0
      for (const c of cuts) {
        rebalanced.push(full.slice(prev, c))
        prev = c
      }
      rebalanced.push(full.slice(prev))
      if (rebalanced.every((ln) => ctx.measureText(ln).width <= availW)) lines = rebalanced
    }
  }
  const lineH = fontPx + 3
  const blockH = lines.length * lineH
  const firstBase = topRow ? y + 5 + fontPx * 0.82 : y + rowH - 5 - (lines.length - 1) * lineH
  // underline + chevron decals under the last fully-visible row end... keep
  // it attached to the first row (top) / last row (bottom = firstBase row)
  const firstW = ctx.measureText(lines[0]).width
  ctx.fillStyle = theme.mark
  ctx.globalAlpha = 0.3
  ctx.fillRect(x + (bayW - firstW) / 2, firstBase + 2, firstW, 1.6)
  ctx.globalAlpha = 0.35
  for (let i = 0; i < 2; i++) {
    const cx0 = x + (bayW - firstW) / 2 + firstW + 6 + i * 9
    ctx.beginPath()
    ctx.moveTo(cx0, firstBase - fontPx * 0.4)
    ctx.lineTo(cx0 + 5, firstBase - fontPx * 0.4 + 3)
    ctx.lineTo(cx0, firstBase - fontPx * 0.4 + 6)
    ctx.lineTo(cx0 + 2, firstBase - fontPx * 0.4 + 3)
    ctx.closePath()
    ctx.fill()
  }
  // per-letter soft tones (halo pass, then main pass) for every row
  const soft = theme.wet ? mixHex(paint, '#cfd6e4', 0.55) : mixHex(paint, '#2c3138', 0.75)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  const drawLine = (text, baseY, alpha, seedOff) => {
    ctx.globalAlpha = alpha
    let cx = x + (bayW - ctx.measureText(text).width) / 2
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      const f = 0.82 + (((seed + seedOff) * (i + 3)) % 100) / 100 * (theme.wet ? 0.36 : 0.14)
      ctx.fillStyle = shadeRGB(soft, f)
      ctx.fillText(ch, cx, baseY)
      cx += ctx.measureText(ch).width
    }
  }
  ctx.shadowColor = rgbaOf(paint, 0.5)
  ctx.shadowBlur = 4
  // the paint reacts to the local light (lvl): an unlit bay stays dim and
  // worn (the "forgotten night lot" read — imperfect, hazy), a car's hot
  // light lifts the letters. Text is NEVER transparent — alpha is solid,
  // only the tone shifts with light.
  const haloA = theme.wet ? 0.5 : 0.35
  const mainA = theme.wet ? 0.85 : 0.95
  lines.forEach((ln, li) => drawLine(ln, firstBase + li * lineH, haloA, li * 31))
  ctx.shadowBlur = 0
  lines.forEach((ln, li) => drawLine(ln, firstBase + li * lineH, mainA, li * 31))
  // chipped paint: asphalt-colored specks eaten into the text block
  ctx.globalAlpha = 1
  ctx.fillStyle = theme.asphalt
  const widestW = Math.max.apply(null, lines.map((ln) => ctx.measureText(ln).width))
  const blockTop = firstBase - fontPx
  for (let i = 0; i < 34; i++) {
    const sxp = x + (bayW - widestW) / 2 + (((seed * (i + 11)) % 100) / 100) * widestW
    const syp = blockTop + (((seed * (i + 17)) % 100) / 100) * (blockH + 2)
    ctx.fillRect(sxp, syp, 1.6, 1.4)
  }
  ctx.restore()
  return lines.length
}

// Road-sign health marker: red octagon "!" for a down backend, yellow
// warning triangle "!" for degraded. Drawn at the disc's NW rim, after
// the car, so it reads as a sign planted over the bay.
function drawSign(ctx, severity, cx, cy, s) {
  ctx.save()
  ctx.translate(cx, cy)
  // drop shadow
  ctx.fillStyle = 'rgba(0,0,0,0.35)'
  ctx.beginPath()
  ctx.arc(1.5, 2.5, s * 0.62, 0, Math.PI * 2)
  ctx.fill()
  if (severity === 'down') {
    // octagon
    ctx.beginPath()
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4 + Math.PI / 8
      const px = Math.cos(a) * s * 0.62
      const py = Math.sin(a) * s * 0.62
      if (i === 0) ctx.moveTo(px, py)
      else ctx.lineTo(px, py)
    }
    ctx.closePath()
    ctx.fillStyle = '#c62f3b'
    ctx.fill()
    ctx.strokeStyle = '#f2f4f7'
    ctx.lineWidth = 1.6
    ctx.stroke()
    ctx.fillStyle = '#ffffff'
    ctx.font = '700 ' + Math.round(s * 0.95) + 'px ui-monospace, monospace'
  } else {
    // warning triangle
    ctx.beginPath()
    ctx.moveTo(0, -s * 0.62)
    ctx.lineTo(s * 0.58, s * 0.45)
    ctx.lineTo(-s * 0.58, s * 0.45)
    ctx.closePath()
    ctx.fillStyle = '#e8b93c'
    ctx.fill()
    ctx.strokeStyle = '#23262c'
    ctx.lineWidth = 1.6
    ctx.stroke()
    ctx.fillStyle = '#23262c'
    ctx.font = '700 ' + Math.round(s * 0.85) + 'px ui-monospace, monospace'
  }
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('!', 0, s * 0.12)
  ctx.restore()
}

// (the 7x7 power glyph was removed with the lighting pass: gateway
// state now shows as the bay light — hot / dim / blinking / out)
// Bay lighting (dark theme only): two mini-bulbs on the bay's BACK edge
// (the far wall the nose points at), source low at bumper level — cones
// fall forward into the spot and light everything in them. Ground pass
// (under the car): warm cone pools + bulb pixels/halos. Car pass (over the
// car): underglow + rim on the nose side. `level` drives everything:
// 0 = out (gateway down), ~0.32 dim uniform when no car (the painted bay
// name stays readable), 1 hot directional with a car, and an oscillating
// level while a park/wake is in flight — the light under that exact bay is
// the blink indicator.
function drawBayLight(ctx, b, phase, theme) {
  if (!theme.wet || b.level <= 0 || (phase === 'car' && !b.hasCar)) return
  const warm = b.hasCar ? '255,214,150' : '206,217,233'
  const lvl = b.level
  // rear edge of the bay (aisle side, where the car's trunk sits):
  // top row => bottom, bottom row => top — opposite the nose direction
  const by = b.topRow ? b.y + b.rowH - 4 : b.y + 4
  const bxs = [b.x + b.bayW * 0.24, b.x + b.bayW * 0.76]
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  if (phase === 'ground') {
    for (const bx of bxs) {
      // cone: radial gradient falling from rear edge into the bay (toward nose)
      const fy = by + (b.topRow ? -1 : 1) * b.rowH * 0.55
      const g = ctx.createRadialGradient(bx, by, 1, bx, fy, b.rowH * 0.66)
      const a = (b.hasCar ? 0.12 : 0.06) * lvl
      g.addColorStop(0, 'rgba(' + warm + ',' + (a + 0.05 * lvl).toFixed(3) + ')')
      g.addColorStop(1, 'rgba(' + warm + ',0)')
      ctx.fillStyle = g
      ctx.fillRect(b.x + 1, b.y + 1, b.bayW - 2, b.rowH - 2)
    }
    for (const bx of bxs) {
      const h2 = ctx.createRadialGradient(bx, by, 0, bx, by, 9)
      h2.addColorStop(0, 'rgba(' + warm + ',' + (0.35 * lvl).toFixed(3) + ')')
      h2.addColorStop(1, 'rgba(' + warm + ',0)')
      ctx.fillStyle = h2
      ctx.fillRect(bx - 9, by - 9, 18, 18)
      ctx.fillStyle = 'rgba(' + warm + ',' + Math.min(1, 0.45 + 0.55 * lvl).toFixed(3) + ')'
      ctx.fillRect(bx - 1.5, by - 1, 3, 2)
    }
    // wide soft pool under a parked car: lifts the car off the dark
    // asphalt so it reads as the lot's most valuable element (volumetric
    // cue — the light seems to fill the air around the car, not just touch it)
    if (b.hasCar) {
      const p = ctx.createRadialGradient(b.carCx, b.carCy, 2, b.carCx, b.carCy, b.carWv * 1.5)
      p.addColorStop(0, 'rgba(' + warm + ',' + (0.1 * lvl).toFixed(3) + ')')
      p.addColorStop(1, 'rgba(' + warm + ',0)')
      ctx.fillStyle = p
      ctx.fillRect(b.carCx - b.carWv * 1.5, b.carCy - b.carWv * 1.5, b.carWv * 3, b.carWv * 3)
    }
  } else {
    // nose-side underglow + rim (the light source is the back edge)
    const uy = b.topRow ? b.carCy - b.carLen * 0.5 - 2 : b.carCy + b.carLen * 0.5 + 2
    const u = ctx.createRadialGradient(b.carCx, uy, 1, b.carCx, uy, b.carWv * 0.72)
    u.addColorStop(0, 'rgba(255,214,150,' + (0.16 * lvl).toFixed(3) + ')')
    u.addColorStop(1, 'rgba(255,214,150,0)')
    ctx.fillStyle = u
    ctx.fillRect(b.carCx - b.carWv * 0.72, uy - 8, b.carWv * 1.44, 16)
    const ry = b.topRow ? b.carCy - b.carLen * 0.5 : b.carCy + b.carLen * 0.5
    ctx.fillStyle = 'rgba(255,214,150,' + (0.5 * lvl).toFixed(3) + ')'
    ctx.fillRect(b.carCx - b.carWv * 0.42, ry, b.carWv * 0.84, 2)
  }
  ctx.restore()
}

// Observed gateway adapters of a bay as a compact row of 8px pixel icons,
// right-aligned at (cx, cy) [cx = the row's right edge]. States:
//   up     -> bright (adapter connected)
//   down   -> dimmed 35% (adapter disconnected)
//   retry  -> blinking (reconnecting / needs attention)
//   silent -> near-invisible + red strike (profile parked: no access)
// Icons come from the Agnes-baked strip; unknown platform => gear.
function drawGateRow(ctx, cx, cy, gates, tNow, color) {
  if (!gateSprite || !gates || !gates.length) return
  const size = 8
  const gap = 2
  const colsPerRow = 12
  const rows = Math.ceil(gates.length / colsPerRow)
  const lastRowCols = gates.length % colsPerRow || colsPerRow
  const firstRowCols = gates.length >= colsPerRow ? colsPerRow : gates.length
  // Right-align based on actual content width, not the full 12-column grid.
  const contentCols = Math.min(gates.length, colsPerRow)
  const contentW = contentCols * size + (contentCols - 1) * gap
  const rowH = rows * size + (rows - 1) * gap
  const startX = cx - contentW
  const startY = cy - rowH / 2
  let idx = 0
  ctx.save()
  try {
    ctx.globalAlpha = 0.55
    ctx.fillStyle = '#101318'
    ctx.fillRect(startX - 2, startY - 2, contentW + 4, rowH + 4)
    ctx.globalAlpha = 1
    ctx.imageSmoothingEnabled = false
    for (const g of gates) {
      const col = idx % colsPerRow
      const row = Math.floor(idx / colsPerRow)
      const gx = startX + col * (size + gap)
      const gy = startY + row * (size + gap) + size / 2
      const isKnown = g.p != null && g.p in GATE_ICON_IDX
      let alpha = 1
      if (g.s === 'down') alpha = 0.35
      else if (g.s === 'silent') alpha = 0.18
      else if (g.s === 'retry') alpha = 0.45 + 0.55 * Math.abs(Math.sin(tNow / 260))
      ctx.globalAlpha = alpha
      if (isKnown) {
        const i = GATE_ICON_IDX[g.p]
        const spr = gateTinted(GATE_COLORS[g.p] || color)
        ctx.drawImage(spr, i * 32, 0, 32, 32, gx, gy - size / 2, size, size)
      } else {
        const c = GATE_COLORS[g.p] || color
        drawGateBadge(ctx, gx + size / 2, gy, size, c, g.p)
      }
      if (g.s === 'silent') {
        ctx.globalAlpha = 0.5
        ctx.fillStyle = '#e5484d'
        ctx.fillRect(gx - 1, gy - 0.5, size + 2, 1)
      }
      idx++
    }
  } finally {
    ctx.restore()
  }
  // hover rect = the grid block
  return { x: startX - 2, y: startY - 6, w: contentW + 4, h: rowH + 12 }
}

// Pixel clock + job count: background ops the profile owns (cron jobs).
// Shown only when the profile owns jobs; RED + struck while the profile is
// parked (parking silences its cron — the backend's blockedCron truth).
const CRON_GLYPH = ['..###..', '#......#', '#..#..#', '#..####', '#......#', '#......#', '..###..']

function drawCronMark(ctx, cx, cy, n, status, theme, tNow) {
  const gs = 12
  ctx.save()
  ctx.font = '700 11px ' + (theme && theme.mono)
  const tw = ctx.measureText(String(n)).width
  const total = gs + 2 + tw
  const x0 = cx - total
  const silenced = status === 'silenced'
  const muted = (theme && theme.quat) || '#7c8698'
  const glyphCol = cronStatusColor(status, muted)
  const digitCol = status === 'idle' || status === 'unknown' ? muted : glyphCol
  // Running is deliberately brighter/pulsing; scheduled is blue, mixed amber,
  // inactive muted, and only a parked profile is red/struck through.
  const pulse = status === 'running'
    ? 0.65 + 0.35 * (0.5 + 0.5 * Math.sin((tNow || 0) / 180))
    : 1
  ctx.globalAlpha = 0.55
  ctx.fillStyle = '#101318'
  ctx.fillRect(x0 - 2, cy - 8, total + 4, 16)
  ctx.globalAlpha = (silenced ? 0.95 : 1) * pulse
  ctx.fillStyle = glyphCol
  const cell = gs / 7
  for (let r = 0; r < 7; r++) {
    const row = CRON_GLYPH[r]
    for (let c2 = 0; c2 < 7; c2++) {
      if (row[c2] === '#') ctx.fillRect(x0 + c2 * cell, cy - gs / 2 + r * cell, Math.ceil(cell), Math.ceil(cell))
    }
  }
  if (silenced) {
    ctx.globalAlpha = 0.5
    ctx.fillRect(x0 - 1, cy - 0.5, gs + 2, 1)
  }
  ctx.globalAlpha = (silenced ? 0.95 : 1) * pulse
  ctx.fillStyle = digitCol
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillText(String(n), x0 + gs + 2, cy + 0.5)
  ctx.restore()
  return { x: x0 - 2, y: cy - 8, w: total + 4, h: 16 }
}

// Hover tooltip for a bay's gate row / cron mark: a narrow pixel panel
// anchored under (or over) the hovered rect. Cron jobs render as two-line
// blocks — name + state word / 'last · next · what-it-is' — split into
// pages by the pane's usable height, auto-rotating while the pointer
// rests. Content comes from gwInfo (backend-observed truth); drawn after
// the popup so it is always on top.
function drawHoverTip(ctx, tip, W, H, theme, gwInfo, tNow, tipStart) {
  const gp = gwInfo && gwInfo.profiles ? gwInfo.profiles[tip.slotId] : null
  if (!gp) return
  const mono = theme.mono
  const rows = []
  if (tip.kind === 'gates') {
    for (const g of gp.gates || []) {
      const word = g.s === 'up' ? 'UP' : g.s === 'retry' ? 'RETRY' : g.s === 'silent' ? 'SILENT' : (g.s || '?').toUpperCase()
      rows.push({ main: (g.p || '?').toUpperCase(), word, c: g.s === 'up' ? '#4bdd94' : g.s === 'retry' ? '#e8b93c' : g.s === 'silent' ? '#e5484d' : theme.quat, sub: '', sc: theme.quat })
    }
  } else {
    const jobs = gp.cron || []
    if (jobs.length) {
      for (const j of jobs) {
        const state = getCronJobState(j, gp.parked)
        const stateMeta = {
          silenced: { word: 'SILENCED', color: '#e5484d' },
          running: { word: 'RUNNING', color: '#4bdd94' },
          scheduled: { word: 'SCHEDULED', color: '#58a6ff' },
          paused: { word: 'PAUSED', color: theme.quat },
          disabled: { word: 'OFF', color: theme.quat },
          completed: { word: 'DONE', color: theme.quat },
          unknown: { word: 'UNKNOWN', color: theme.quat },
        }[state]
        const lastStatus = String(j.last || '').toLowerCase()
        const lastLabels = {
          ok: 'OK',
          delivery_queued: 'QUEUED',
          error: 'ERROR',
          delivery_failed: 'DELIVERY FAILED',
          blocked_config: 'BLOCKED',
        }
        const lastLabel = lastStatus ? (lastLabels[lastStatus] || lastStatus.toUpperCase()) : 'never'
        const failed = ['error', 'delivery_failed', 'blocked_config'].includes(lastStatus)
        const desc = j.d ? String(j.d).replace(/\s+/g, ' ').slice(0, 26) : ''
        const sub = [
          j.s ? 'Schedule: ' + j.s : '',
          'Last: ' + lastLabel,
          j.lts ? 'At: ' + j.lts : '',
          j.nts ? 'Next: ' + j.nts : '',
          Number(j.fs) > 0 ? 'Failures: ' + j.fs : '',
          desc,
        ].filter(Boolean).join(' \u00b7 ')
        rows.push({
          main: j.n || '?',
          word: stateMeta.word,
          c: stateMeta.color,
          sub,
          sc: failed || gp.parked ? '#e5484d' : theme.quat,
        })
      }
    } else if (gp.cronJobs > 0) {
      // serving backend predates the cron-detail fields: honest count,
      // no invented names (the pane shows the row, not fake data)
      rows.push({ main: gp.cronJobs + ' jobs', word: '', c: theme.quat, sub: (gp.parked ? 'SILENCED \u00b7 ' : '') + 'details offline (backend pending)', sc: gp.parked ? '#e5484d' : theme.quat })
    }
  }
  if (!rows.length) return
  const pal = theme.wet ? { panel: '#1d2129', border: '#cfd6e4' } : { panel: '#f2f3f5', border: '#3a4048' }
  const lh = 11
  // The pane-owned hover timer is passed into this module-level renderer.
  const paging = getCronTooltipPage(rows.length, H, tNow, tipStart)
  const { perPage: per, pages, page } = paging
  const shown = rows.slice(page * per, page * per + per)
  ctx.save()
  try {
  ctx.font = '8px ' + mono
  let maxW = 0
  for (const r of shown) maxW = Math.max(maxW, ctx.measureText(r.main).width + 8 + ctx.measureText(r.word).width, ctx.measureText(r.sub).width + 8)
  ctx.font = '700 9px ' + mono
  maxW = Math.max(maxW, ctx.measureText(tip.slotId.toUpperCase()).width + 8)
  const pw = maxW + 16
  const ph = 20 + shown.length * 2 * lh + (pages > 1 ? lh : 0)
  const x = clamp(tip.x, PAD, Math.max(PAD, W - pw - PAD))
  let y = tip.y + tip.h + 4
  if (y + ph > H - PAD) y = Math.max(PAD, tip.y - ph - 4)
  ctx.fillStyle = 'rgba(0,0,0,0.4)'
  ctx.fillRect(x + 3, y + 4, pw, ph)
  ctx.fillStyle = pal.panel
  ctx.fillRect(x, y, pw, ph)
  ctx.strokeStyle = pal.border
  ctx.lineWidth = 2
  ctx.strokeRect(x + 1, y + 1, pw - 2, ph - 2)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.font = '700 9px ' + mono
  ctx.fillStyle = theme.sec
  ctx.fillText(tip.slotId.toUpperCase(), x + 8, y + 10)
  let ly = y + 20
  for (const r of shown) {
    ctx.font = '8px ' + mono
    const nw = ctx.measureText(r.main).width
    ctx.fillStyle = theme.sec
    ctx.fillText(r.main, x + 8, ly + 5)
    if (r.word) {
      ctx.font = '700 8px ' + mono
      ctx.fillStyle = r.c
      ctx.fillText(r.word, x + 8 + nw + 8, ly + 5)
    }
    if (r.sub) {
      let s = r.sub
      const avail = pw - 16
      while (s.length > 6 && ctx.measureText(s + '\u2026').width > avail) s = s.slice(0, -1)
      ctx.font = '8px ' + mono
      ctx.fillStyle = r.sc
      ctx.fillText(s + (s.length < r.sub.length ? '\u2026' : ''), x + 8, ly + 5 + lh)
    }
    ly += 2 * lh
  }
  if (pages > 1) {
    ctx.font = '8px ' + mono
    ctx.fillStyle = theme.quat
    ctx.textAlign = 'right'
    ctx.fillText('p' + (page + 1) + '/' + pages + ' \u00b7 auto', x + pw - 8, ly + 5)
    ctx.textAlign = 'left'
  }
  } finally {
    ctx.restore()
  }
}


// Pixel-style popup opened by clicking a car (or an empty disc): two-line
// title up top (name + memory/state, smaller than buttons, high contrast),
// then Park/Unpark + New Chat + Last Chat buttons. Drawn on canvas in the
// same pixel language as the lot; button rects go back via hitOut.popup.
function drawPopup(ctx, slot, px, py, theme, W, H, hoverBtn, hitOut, backendDown) {
  const pal = theme && theme.wet
    ? { panel: '#1d2129', border: '#cfd6e4', btn: '#262c36', btnHov: '#3a4656', btnBord: 'rgba(207,214,228,0.55)', btnBordHov: '#ffffff', btnText: '#cfd6e4', btnTextHov: '#ffffff' }
    : { panel: '#f2f3f5', border: '#3a4048', btn: '#ffffff', btnHov: '#d7dce3', btnBord: 'rgba(38,43,51,0.4)', btnBordHov: '#15181d', btnText: '#262b33', btnTextHov: '#15181d' }
  const labels = [
    { id: 'toggle', label: slot.state === 'active' ? 'Unpark' : 'Park' },
    { id: 'new', label: 'New Chat' },
  ]
  // Confirmed override: only for a live profile whose last activity is
  // inside the backend's recent window, and only for park (wake has no
  // guard). The click is the confirmation; nothing bypasses silently.
  if (slot.state === 'active' && nowSec() - (slot.lastActive || 0) < 120) {
    labels.push({ id: 'force', label: 'Force Park (interrupt)' })
  }
  const pw = 168
  const pad = 8
  const titleH = 30
  const btnH = 19
  const gap = 6
  const ph = pad + titleH + labels.length * (btnH + gap) - gap + pad
  const x = clamp(px, PAD, Math.max(PAD, W - pw - PAD))
  const y = clamp(py, PAD, Math.max(PAD, H - ph - PAD))
  ctx.save()
  // drop shadow + panel + 2px pixel border
  ctx.fillStyle = 'rgba(0,0,0,0.4)'
  ctx.fillRect(x + 3, y + 4, pw, ph)
  ctx.fillStyle = pal.panel
  ctx.fillRect(x, y, pw, ph)
  ctx.strokeStyle = pal.border
  ctx.lineWidth = 2
  ctx.strokeRect(x + 1, y + 1, pw - 2, ph - 2)
  // corner studs in profile paint
  ctx.fillStyle = paintFor(slot.id)
  const studs = [
    [x + 3, y + 3],
    [x + pw - 7, y + 3],
    [x + 3, y + ph - 7],
    [x + pw - 7, y + ph - 7],
  ]
  for (const [sx2, sy2] of studs) ctx.fillRect(sx2, sy2, 4, 4)
  // title: name (shrink-to-fit) + state/memory line
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.font = '700 9px ' + theme.mono
  let title = slot.id.toUpperCase()
  while (title.length > 4 && ctx.measureText(title).width > pw - pad * 2 - 8) title = title.slice(0, -2) + '…'
  ctx.fillStyle = theme.sec
  ctx.fillText(title, x + pad + 4, y + pad + 9)
  ctx.font = '8px ' + theme.mono
  const age = Math.max(0, nowSec() - (slot.lastActive || 0))
  const down = backendDown || slot.health === 'down'
  const sub = down
    ? 'BACKEND DOWN'
    : slot.state === 'active'
      ? (slot.rssMB ? fmtMem(slot.rssMB) + ' · ' : 'SERVED · ') + 'IDLE ' + fmtIdle(age)
      : 'PARKED · IDLE ' + fmtIdle(age)
  ctx.fillStyle = down ? '#e5484d' : theme.quat
  ctx.fillText(sub, x + pad + 4, y + pad + 21)
  // buttons
  const btns = []
  labels.forEach((b, i) => {
    const by = y + pad + titleH + i * (btnH + gap)
    const bx = x + pad
    const bw = pw - pad * 2
    const hov = hoverBtn === b.id
    ctx.fillStyle = hov ? pal.btnHov : pal.btn
    ctx.fillRect(bx, by, bw, btnH)
    ctx.strokeStyle = hov ? pal.btnBordHov : pal.btnBord
    ctx.lineWidth = 1
    ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, btnH - 1)
    const cx = x + pw / 2
    const cy = by + btnH / 2 + 3.5
    const pcol = hov ? pal.btnTextHov : pal.btnText
    ctx.font = '700 10px ' + theme.mono
    ctx.fillStyle = pcol
    ctx.textAlign = 'center'
    ctx.fillText(b.label, cx, cy)
    ctx.textAlign = 'left'
    btns.push({ id: b.id, x: bx, y: by, w: bw, h: btnH })
  })
  ctx.restore()
  if (hitOut) hitOut.popup = { slotId: slot.id, x, y, w: pw, h: ph, btns }
}

// Torn paper plate ("3D" / "5H" idle age): jagged-edge sticker by the
// column head, pixel-mono dark text on aged paper — absolutely readable
// on any asphalt. Slight rotation, seeded tear (stable across frames).
// (Was a per-profile MB readout; that number does not exist in
// multiplex mode, so the plate now shows real last-activity age).
function drawMemPlate(ctx, slot, x, y, theme, rot, alphaMul, txtOverride) {
  const txt = txtOverride || fmtAge(Math.max(0, nowSec() - (slot.lastActive || nowSec())))
  const w = 36
  const h = 12
  const seed = hashFor(slot.id)
  const jit = (i) => (((seed * (i + 13)) % 100) / 100 - 0.5) * 3
  ctx.save()
  ctx.globalAlpha = alphaMul === undefined ? 1 : alphaMul
  ctx.translate(x, y)
  ctx.rotate(rot === undefined ? -0.06 : rot)
  ctx.beginPath()
  let first = true
  const pt = (px, py) => {
    if (first) {
      ctx.moveTo(px, py)
      first = false
    } else ctx.lineTo(px, py)
  }
  for (let px = 0; px <= w; px += 4) pt(px, jit(px))
  for (let py = 4; py <= h; py += 4) pt(w + jit(py + 40), py)
  for (let px = w; px >= 0; px -= 4) pt(px, h + jit(px + 80))
  for (let py = h; py >= 0; py -= 4) pt(jit(py + 120), py)
  ctx.closePath()
  ctx.fillStyle = 'rgba(0,0,0,0.25)'
  ctx.save()
  ctx.translate(1.5, 2)
  ctx.fill()
  ctx.restore()
  ctx.fillStyle = '#e9e4d6'
  ctx.fill()
  ctx.strokeStyle = 'rgba(50,44,34,0.6)'
  ctx.lineWidth = 1
  ctx.stroke()
  ctx.fillStyle = '#33302a'
  ctx.font = '700 8px ' + theme.mono
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(txt, w / 2, h / 2 + 1)
  ctx.restore()
}

// Fuel column redrawn faithfully to the reference EV charger: clean grey
// body with a subtly shaded side face and top slab, recessed screen with
// level dots, glass tube with bubbling liquid, cable loop with plug
// angled at the car. No taper/canopy/plinth gimmicks.
function drawColumn(ctx, slot, x, y, tNow, theme, colH, alphaMul) {
  const active = slot.state === 'active'
  const level = active ? 0.85 : 0
  const hue = Math.round((1 - level) * 120)
  const liquid = 'hsl(' + hue + ' 85% 52%)'
  const FW = COL_W
  const ISO = 3
  const mul = alphaMul === undefined ? 1 : alphaMul
  ctx.save()
  ctx.globalAlpha = (active ? 1 : 0.6) * mul
  // ground shadow
  ctx.fillStyle = 'rgba(0,0,0,0.28)'
  ctx.beginPath()
  ctx.ellipse(x + FW / 2 + 1, y + colH + 2, FW * 0.8, 3, 0, 0, Math.PI * 2)
  ctx.fill()
  // side face (right, shaded)
  ctx.fillStyle = '#8b939e'
  ctx.beginPath()
  ctx.moveTo(x + FW, y)
  ctx.lineTo(x + FW + ISO, y - ISO)
  ctx.lineTo(x + FW + ISO, y + colH - ISO)
  ctx.lineTo(x + FW, y + colH)
  ctx.closePath()
  ctx.fill()
  // top face
  ctx.fillStyle = '#dde3ea'
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(x + ISO, y - ISO)
  ctx.lineTo(x + FW + ISO, y - ISO)
  ctx.lineTo(x + FW, y)
  ctx.closePath()
  ctx.fill()
  // front face + profile paint stripe + bottom shade strip
  ctx.fillStyle = '#b9bfc7'
  ctx.fillRect(x, y, FW, colH)
  ctx.fillStyle = paintFor(slot.id)
  ctx.fillRect(x + 1.5, y + 3, 2, colH - 7)
  ctx.fillStyle = '#7d848e'
  ctx.fillRect(x, y + colH - 3, FW, 3)
  ctx.strokeStyle = '#565d66'
  ctx.lineWidth = 1
  ctx.strokeRect(x + 0.5, y + 0.5, FW - 1, colH - 1)
  // screen inset with level dots
  const scrX = x + 5
  const scrW = FW - 9
  const scrY = y + 3
  const scrH = Math.max(6, Math.min(9, Math.round(colH * 0.16)))
  ctx.fillStyle = '#eef1f4'
  ctx.fillRect(scrX, scrY, scrW, scrH)
  ctx.strokeRect(scrX + 0.5, scrY + 0.5, scrW - 1, scrH - 1)
  const dots = Math.round(level * 3)
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = i < dots ? '#3c4148' : '#c2c8d0'
    ctx.fillRect(scrX + 1.5 + i * 3, scrY + scrH / 2 - 1, 2, 2)
  }
  // glass tube with bubbling liquid below the screen
  const tubeX = x + 4
  const tubeW = FW - 7
  const tubeY = scrY + scrH + 4
  const tubeH = Math.max(6, y + colH - 5 - tubeY)
  const botY = tubeY + tubeH
  const levelH = level * tubeH
  ctx.strokeStyle = '#565d66'
  ctx.strokeRect(tubeX + 0.5, tubeY + 0.5, tubeW - 1, tubeH - 1)
  if (levelH > 0.5) {
    ctx.save()
    ctx.beginPath()
    ctx.rect(tubeX + 1, tubeY, tubeW - 2, tubeH)
    ctx.clip()
    ctx.fillStyle = liquid
    ctx.fillRect(tubeX + 1, botY - levelH, tubeW - 2, levelH)
    const wob = Math.sin(tNow / 300 + hashFor(slot.id)) * Math.min(1.2, Math.max(0, levelH - 2))
    ctx.beginPath()
    ctx.ellipse(tubeX + tubeW / 2, clamp(botY - levelH + wob, tubeY + 2, botY - 2), tubeW / 2 - 2, 1.8, 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = '#ffffff'
    const seed = hashFor(slot.id)
    for (let i = 0; i < 6; i++) {
      const speed = 10 + ((seed * (i + 3)) % 22)
      const phase = ((seed * (i + 7)) % 100) / 100
      const yy = botY - levelH - ((phase * levelH + ((tNow / 1000) * speed) % (levelH + 4)) % (levelH + 4)) + 2
      const bx = tubeX + 2 + ((seed * (i + 5)) % Math.max(1, tubeW - 4)) + Math.sin(tNow / 400 + i * 1.7 + seed) * 1.1
      ctx.globalAlpha *= 0.35
      ctx.beginPath()
      ctx.arc(bx, yy, 0.9 + (i % 3) * 0.4, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  }
  // cable: exits right, loops down, plug angled back toward the car
  ctx.globalAlpha = (active ? 1 : 0.6) * mul
  ctx.lineCap = 'square'
  const cablePath = () => {
    ctx.beginPath()
    ctx.moveTo(x + FW + ISO, y + colH * 0.55)
    ctx.quadraticCurveTo(x + FW + ISO + 8, y + colH * 0.74, x + FW + ISO + 4, y + colH * 0.9)
    ctx.quadraticCurveTo(x + FW + ISO + 2, y + colH * 0.97, x + FW - 2, y + colH * 0.88)
  }
  ctx.strokeStyle = '#454b54'
  ctx.lineWidth = 3.5
  cablePath()
  ctx.stroke()
  ctx.strokeStyle = '#1c1e22'
  ctx.lineWidth = 1.8
  cablePath()
  ctx.stroke()
  ctx.save()
  ctx.translate(x + FW - 4, y + colH * 0.86)
  ctx.rotate(-0.5)
  ctx.fillStyle = '#1c1e22'
  ctx.fillRect(-4, -2, 8, 4)
  ctx.fillStyle = '#9aa1ab'
  ctx.fillRect(-7, -1, 3, 2)
  ctx.restore()
  ctx.restore()
  // hit rect back to the caller (body + cable zone)
  return { x: x - 3, y: y - ISO - 2, w: FW + ISO + 16, h: colH + ISO + 6 }
}


// ── Bold pixel-icon glyphs (drawn in canvas, no external image) ─────────────
// Each glyph is a small bold pattern of filled cells. Scaled to ~12px so they
// are clearly visible on any button background. Replaced the Agnes raster
// atlas: its thin line-art strokes scaled to invisible hairlines.
const ICON_PARK_IDLE = 0
const ICON_ADD_CUR = 1
const ICON_ZOO = 2
const ICON_FX = 3
const ICON_RELOAD = 4
const ICON_COMPACT = 5
const ICON_FLEET = 11
const ICON_PARK = 6
const ICON_UNPARK = 7
const ICON_NEW_CHAT = 8
const ICON_LAST_CHAT = 9
const ICON_FORCE_PARK = 10

// Bold pixel patterns ('#' = filled, ' ' = empty).
const ICON_GLYPHS = []

// Crisp vector icons drawn on a 24x24 grid, scaled to button size.
// Uses only basic canvas primitives (no roundRect/destination-out) for
// maximum compatibility with the desktop webview.
function drawIconPixel(ctx, idx, cx, cy, size, color) {
  const s = size / 24
  ctx.save()
  ctx.translate(cx - 12 * s, cy - 12 * s)
  ctx.scale(s, s)
  ctx.fillStyle = color
  ctx.strokeStyle = color
  ctx.lineWidth = 2
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  switch (idx) {
    case 0: // park-idle: clock
      ctx.beginPath(); ctx.arc(12, 12, 9, 0, Math.PI * 2); ctx.stroke()
      ctx.beginPath(); ctx.moveTo(12, 12); ctx.lineTo(12, 7); ctx.stroke()
      ctx.beginPath(); ctx.moveTo(12, 12); ctx.lineTo(15.5, 14); ctx.stroke()
      break
    case 1: // add-cur: plus
      ctx.beginPath(); ctx.moveTo(12, 5); ctx.lineTo(12, 19); ctx.stroke()
      ctx.beginPath(); ctx.moveTo(5, 12); ctx.lineTo(19, 12); ctx.stroke()
      break
    case 2: // zoo: paw print
      for (const [x, y, r] of [[7, 7, 2.2], [12, 5.5, 2.2], [17, 7, 2.2], [12, 13, 4.5]]) {
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill()
      }
      break
    case 3: // fx: 4-point sparkle
      ctx.beginPath()
      ctx.moveTo(12, 3); ctx.lineTo(13.5, 10.5); ctx.lineTo(21, 12); ctx.lineTo(13.5, 13.5)
      ctx.lineTo(12, 21); ctx.lineTo(10.5, 13.5); ctx.lineTo(3, 12); ctx.lineTo(10.5, 10.5)
      ctx.closePath(); ctx.fill()
      break
    case 4: // reload: circular arrow
      ctx.beginPath(); ctx.arc(12, 12, 8, -0.5, Math.PI * 1.6); ctx.stroke()
      ctx.beginPath(); ctx.moveTo(18.5, 5.5); ctx.lineTo(18.5, 10); ctx.lineTo(14, 10); ctx.stroke()
      break
    case 5: // compact: opposing chevrons
      ctx.beginPath(); ctx.moveTo(9, 6); ctx.lineTo(4, 12); ctx.lineTo(9, 18); ctx.stroke()
      ctx.beginPath(); ctx.moveTo(15, 6); ctx.lineTo(20, 12); ctx.lineTo(15, 18); ctx.stroke()
      break
    case 6: // park: bold P
      ctx.beginPath(); ctx.moveTo(7, 4); ctx.lineTo(7, 20); ctx.stroke()
      ctx.beginPath(); ctx.arc(12.5, 9, 5, -Math.PI / 2, Math.PI / 2); ctx.stroke()
      break
    case 7: // unpark: play triangle
      ctx.beginPath(); ctx.moveTo(8, 5); ctx.lineTo(19, 12); ctx.lineTo(8, 19); ctx.closePath(); ctx.fill()
      break
    case 8: // new-chat: speech bubble + plus
      ctx.beginPath()
      ctx.moveTo(6, 4); ctx.lineTo(18, 4); ctx.quadraticCurveTo(21, 4, 21, 7)
      ctx.lineTo(21, 14); ctx.quadraticCurveTo(21, 17, 18, 17)
      ctx.lineTo(10, 17); ctx.lineTo(7, 21); ctx.lineTo(7, 17)
      ctx.lineTo(6, 17); ctx.quadraticCurveTo(3, 17, 3, 14)
      ctx.lineTo(3, 7); ctx.quadraticCurveTo(3, 4, 6, 4)
      ctx.closePath(); ctx.fill()
      ctx.strokeStyle = 'rgba(0,0,0,0.6)'
      ctx.lineWidth = 1.5
      ctx.beginPath(); ctx.moveTo(12, 7); ctx.lineTo(12, 14); ctx.stroke()
      ctx.beginPath(); ctx.moveTo(8.5, 10.5); ctx.lineTo(15.5, 10.5); ctx.stroke()
      ctx.strokeStyle = color
      ctx.lineWidth = 2
      break
    case 9: // last-chat: clock
      ctx.beginPath(); ctx.arc(12, 12, 9, 0, Math.PI * 2); ctx.stroke()
      ctx.beginPath(); ctx.moveTo(12, 12); ctx.lineTo(12, 7); ctx.stroke()
      ctx.beginPath(); ctx.moveTo(12, 12); ctx.lineTo(16, 12); ctx.stroke()
      break
    case 10: // force-park: warning triangle
      ctx.beginPath(); ctx.moveTo(12, 3); ctx.lineTo(21, 20); ctx.lineTo(3, 20); ctx.closePath(); ctx.fill()
      ctx.strokeStyle = 'rgba(0,0,0,0.6)'
      ctx.lineWidth = 1.5
      ctx.beginPath(); ctx.moveTo(12, 9); ctx.lineTo(12, 14); ctx.stroke()
      ctx.beginPath(); ctx.arc(12, 17, 1.2, 0, Math.PI * 2); ctx.fill()
      ctx.strokeStyle = color
      ctx.lineWidth = 2
      break
    case 11: // fleet: three people
      ctx.beginPath(); ctx.arc(8, 8, 3, 0, Math.PI * 2); ctx.fill()
      ctx.beginPath(); ctx.arc(16, 8, 3, 0, Math.PI * 2); ctx.fill()
      ctx.beginPath(); ctx.arc(12, 16, 3, 0, Math.PI * 2); ctx.fill()
      break
  }
  ctx.restore()
  return true
}
function drawButton(ctx, x, y, w, label, theme, active, hovered, icon = -1) {
  const h = 18
  ctx.save()
  if (active) {
    ctx.fillStyle = theme.accent
    ctx.fillRect(x + 0.5, y + 0.5, w - 1, h - 1)
    ctx.strokeStyle = theme.stroke
    ctx.lineWidth = 1
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)
    ctx.fillStyle = theme.asphalt
  } else {
    ctx.fillStyle = theme.asphalt
    ctx.fillRect(x + 0.5, y + 0.5, w - 1, h - 1)
    ctx.strokeStyle = hovered ? theme.accent : theme.stroke
    ctx.lineWidth = hovered ? 2 : 1
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)
    if (hovered) {
      ctx.fillStyle = theme.accent
      ctx.globalAlpha = 0.25
      ctx.fillRect(x + 0.5, y + 0.5, w - 1, h - 1)
      ctx.globalAlpha = 1
    }
    ctx.fillStyle = hovered ? theme.accent : theme.sec
  }
  ctx.font = '8px ' + theme.mono
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const cx = x + w / 2
  const cy = y + h / 2 + 1
  const tcol = active ? theme.asphalt : (hovered ? theme.asphalt : theme.sec)
  if (icon >= 0 && drawIconPixel(ctx, icon, cx, cy, h * 0.66, tcol)) {
    // icon drawn; nothing else
  } else {
    ctx.fillStyle = tcol
    ctx.fillText(label, cx, cy)
  }
  ctx.restore()
  return { x, y, w, h, active }
}
// Profile glyphs: tiny 7x7 pixel icons drawn with rects (font-independent,
// on-brand for the brick graphics). Chosen per profile by id hash.
const GLYPHS = [
  ['..X.X..', '..XXX..', 'XXXXXXX', 'XX.X.XX', 'XXXXXXX', '..XXX..', '..X.X..'], // gear
  ['...X...', '..XXX..', '..XXX..', 'XXXXXXX', '.XXXXX.', 'XX...XX', 'X.....X'], // star
  ['....XXX', '...XX..', '..XXX..', '.XXXX..', '..XX...', '..XX...', '.XX....'], // bolt
  ['.XX.XX.', 'XXXXXXX', 'XXXXXXX', '.XXXXX.', '..XXX..', '...X...'], // heart
  ['.XXXXX.', 'XXXXXXX', '.XXXXX.', '.XX.XX.', '.XXXXX.', '..XXX..'], // cube
  ['...X...', '..XXX..', '..XXX..', '.XXXXX.', 'XXXXXXX', 'XX...XX', '.X...X.'], // rocket
]

function drawGlyph(ctx, glyph, cx, cy, size, color) {
  const rows = glyph.length
  const cols = glyph[0].length
  const cell = size / Math.max(rows, cols)
  const ox = cx - (cols * cell) / 2
  const oy = cy - (rows * cell) / 2
  ctx.fillStyle = color
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (glyph[r][c] === 'X') {
        ctx.fillRect(ox + c * cell, oy + r * cell, Math.max(1, cell * 0.92), Math.max(1, cell * 0.92))
      }
    }
  }
}

// Real profile avatars live at profiles/<id>/assets/avatar.png on this
// machine; loaded lazily per profile, glyph fallback when missing/blocked.
// (Path is absolute-machine specific — scaffold; derive from host later.)
// Chat-list orb identity per profile (from profiles/<id>/profile.yaml
// ui_meta.hermes-bots), hardcoded for this machine's scaffold. Used as the
// disc fallback when no avatar.png is present/loadable.
const UI_META = {
  'engine-workspace': { color: '#c40d0d', shape: 166 },
  ironmate: { color: '#dd944b' },
  'media-pipeline': { color: '#94dd4b' },
  nmark: { color: '#944bdd' },
  'plugin-studio': { color: '#4b94dd' },
  tradyme: { color: '#4bdddd' },
  visionmachine: { color: '#4bdd94' },
  indiegamerockstar: { color: '#dd4b94' },
  default: { color: '#8a94a6' },
}

function drawOrb(ctx, slot, cx, cy, r) {
  const meta = UI_META[slot.id]
  if (!meta) return
  const col = meta.color
  const seed = meta.shape || hashFor(slot.id)
  const g = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.35, r * 0.1, cx, cy, r)
  g.addColorStop(0, shadeRGB(col, 1.35))
  g.addColorStop(0.55, col)
  g.addColorStop(1, shadeRGB(col, 0.5))
  ctx.fillStyle = g
  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = shadeRGB(col, 0.55)
  for (let i = 0; i < 5; i++) {
    const a = ((seed * (i + 3)) % 628) / 100
    const d = r * (0.25 + ((seed * (i + 7)) % 50) / 100)
    ctx.beginPath()
    ctx.arc(cx + Math.cos(a) * d, cy + Math.sin(a) * d, Math.max(1, r * 0.08), 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.fillStyle = 'rgba(255,255,255,0.5)'
  ctx.beginPath()
  ctx.ellipse(cx - r * 0.35, cy - r * 0.42, r * 0.22, r * 0.13, -0.6, 0, Math.PI * 2)
  ctx.fill()
}

const avatarCache = new Map()
// Avatar images are fetched through Hermes' supported profiles.get_asset
// Desktop RPC. The pane does not open profile files via file:// URLs or
// materialize avatar assets in profile homes. RLD drops the visual cache
// so the next draw requests the asset again; missing images use the orb.
//

function avatarImage(id, appAv) {
  const nowMs = Date.now()
  const useApp = !!(appAv && id !== 'default' && (appAv.kind === 'custom' || appAv.kind === 'sheet'))
  const key = id + (useApp ? '@app' : '')
  let e = avatarCache.get(key)
  if (e) {
    touchCache(avatarCache, key, e)
    if (e.ready) return e.img
    // settled failure past its backoff window: re-issue the load below
    if (e.failed && !e.pending && nowMs >= (e.retryAt || 0)) e.failed = false
    else return null
  } else {
    e = { img: null, pending: null, ready: false, failed: false, retryAt: 0, logged: false }
    avatarCache.set(key, e)
  }
  if (!e.pending) {
    // Fetch avatar bytes through the supported Desktop SDK RPC. The dashboard
    // API does not serve avatar files; failures fall back to the color orb.
    e.pending = true
    fetchAvatarDataUrl(id, useApp).then((dataUrl) => {
      if (avatarCache.get(key) !== e) return
      e.pending = null
      if (!dataUrl) {
        e.failed = true
        e.retryAt = Date.now() + 4000
        // Missing avatar is expected (fallback to orb) — don't spam console
        return
      }
      const img = new Image()
      e.pending = img
      img.onload = () => {
        if (avatarCache.get(key) !== e) { img.onload = null; img.onerror = null; img.removeAttribute('src'); return }
        const iw = img.naturalWidth || img.width || 1
        const ih = img.naturalHeight || img.height || 1
        const scale = Math.min(1, 128 / Math.max(iw, ih))
        const thumb = document.createElement('canvas')
        thumb.width = Math.max(1, Math.round(iw * scale))
        thumb.height = Math.max(1, Math.round(ih * scale))
        const tctx = thumb.getContext('2d')
        if (!tctx) { e.failed = true; e.pending = null; return }
        tctx.drawImage(img, 0, 0, thumb.width, thumb.height)
        e.img = thumb
        e.ready = true
        img.onload = null
        img.onerror = null
        img.removeAttribute('src')
        e.pending = null
      }
      img.onerror = () => {
        if (avatarCache.get(key) !== e) { img.onload = null; img.onerror = null; img.removeAttribute('src'); return }
        e.failed = true
        e.retryAt = Date.now() + 4000
        // Image decode failure — log once
        if (!e.logged) { e.logged = true; parkErr('avatar decode failed:', id) }
        img.onload = null
        img.onerror = null
        img.removeAttribute('src')
        e.pending = null
      }
      img.src = dataUrl
    }).catch(() => {
      if (avatarCache.get(key) !== e) return
      e.pending = null
      e.failed = true
      e.retryAt = Date.now() + 4000
    })
  }
  trimCache(avatarCache, MAX_PROFILE_VISUAL_CACHE, releaseAvatarResource)
  return null
}

async function fetchAvatarDataUrl(id, useApp) {
  try {
    if (typeof host.request === 'function') {
      const result = await host.request('profiles.get_asset', { name: id, asset: 'avatar' })
      if (result && result.found && result.data) return result.data
    }
  } catch (e) {
    // RPC unavailable — fall back to orb
  }
  return null
}

function pruneProfileVisualCaches(slots) {
  const keep = new Set()
  for (const slot of Array.isArray(slots) ? slots : []) {
    if (slot && slot.id && !slot.placeholder) {
      keep.add(slot.id)
      keep.add(slot.id + '@app') // app-avatar variant may be cached alongside
    }
  }
  const prune = (cache, release) => {
    for (const [id, value] of cache) {
      if (keep.has(id)) continue
      cache.delete(id)
      release(value)
    }
    trimCache(cache, MAX_PROFILE_VISUAL_CACHE, release)
  }
  prune(carSpriteCache, releaseCanvasResource)
  prune(carShadeCache, releaseCanvasResource)
  prune(avatarCache, releaseAvatarResource)
}

// Toolbar RELOAD (RLD): drop ALL decoded/baked visual state so the next
// frames re-read avatar.png (and re-bake car sprites/shades/gate tints)
// from disk. Pure invalidation — the rAF render loop is never stopped or
// touched; cache misses simply re-enter the lazy loaders (a missing
// avatar falls back to orb/glyph for a few frames, then pops in). This
// also clears latched load FAILURES, so a transient file problem
// self-heals on the next press instead of waiting for the 4 s backoff.
function invalidateVisualCaches() {
  for (const v of avatarCache.values()) releaseAvatarResource(v)
  avatarCache.clear()
  for (const v of carSpriteCache.values()) releaseCanvasResource(v)
  carSpriteCache.clear()
  for (const v of carShadeCache.values()) releaseCanvasResource(v)
  carShadeCache.clear()
  for (const v of gateTints.values()) releaseCanvasResource(v)
  gateTints.clear()
}

function rgbaOf(hex, a) {
  const n = parseInt(hex.slice(1), 16)
  return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')'
}

// Painted profile disc on the asphalt — a SOFT BLURRED disc (radial
// falloff, gently breathing) in neutral tones, same radius for every bay
// (caller derives r from row height). White outline. Content priority:
// real avatar image > chat-list orb > pixel glyph; parity placeholder
// slots (odd profile count) show a plain 'P'.
function drawDisc(ctx, slot, cx, cy, r, showIcon, theme, tNow, glyphAlphaMul, appAv) {
  const wet = !theme || theme.wet
  const tones = wet ? ['#3a4048', '#2f3540'] : ['#c6cbd2', '#aeb4bd']
  const pulse = 1 + 0.045 * Math.sin((tNow || 0) / 900 + (hashFor(slot.id) % 7))
  const rp = r * pulse
  ctx.save()
  // blurred neutral gradient disc (bleeds slightly past the ring when pulsing)
  const g = ctx.createRadialGradient(cx, cy, r * 0.15, cx, cy, rp)
  g.addColorStop(0, rgbaOf(tones[0], 0.95))
  g.addColorStop(0.68, rgbaOf(tones[1], 0.72))
  g.addColorStop(1, rgbaOf(tones[1], 0))
  ctx.globalAlpha = 0.9
  ctx.fillStyle = g
  ctx.beginPath()
  ctx.arc(cx, cy, rp, 0, Math.PI * 2)
  ctx.fill()
  ctx.globalAlpha = 1
  // content, clipped to the disc
  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.clip()
  if (slot.placeholder) {
    ctx.fillStyle = wet ? '#e8eef4' : '#2c3138'
    ctx.font = '700 ' + Math.round(r * 0.85) + 'px ' + (theme ? theme.mono : 'monospace')
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('P', cx, cy + 1)
  } else {
    const img = avatarImage(slot.id, appAv && appAv[slot.id])
    if (img) {
      const iw = img.naturalWidth || img.width
      const ih = img.naturalHeight || img.height
      const s = Math.max((r * 2) / iw, (r * 2) / ih)
      ctx.globalAlpha = 0.3 * (glyphAlphaMul === undefined ? 1 : glyphAlphaMul)
      ctx.drawImage(img, cx - (iw * s) / 2, cy - (ih * s) / 2, iw * s, ih * s)
      ctx.globalAlpha = 1
    } else if (UI_META[slot.id]) {
      drawOrb(ctx, slot, cx, cy, r)
    } else if (showIcon) {
      ctx.globalAlpha = 0.95 * (glyphAlphaMul === undefined ? 1 : glyphAlphaMul)
      drawGlyph(ctx, GLYPHS[hashFor(slot.id) % GLYPHS.length], cx, cy, r * 1.25, wet ? '#ffffff' : '#262b33')
    }
  }
  ctx.restore()
  // white outline
  ctx.save()
  ctx.globalAlpha = 0.9
  ctx.strokeStyle = theme ? theme.mark : '#e8eef4'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.stroke()
  ctx.restore()
}

// Ambient critter: tiny side-view pixel cat/dog/bird with a little state
// machine (walk -> sit -> scratch/peck -> walk elsewhere). Pure rects —
// the cost inside the existing rAF loop is negligible.
function drawCritter(ctx, c, tNow) {
  const fur =
    c.fur || (c.kind === 'cat' ? '#c9853f' : c.kind === 'dog' ? '#8a6a4a' : '#dfe6ea')
  const dark = '#3a3f46'
  const bob = c.kind === 'bird' ? Math.abs(Math.sin(tNow / 180 + c.seed)) * 2 : 0
  const swing = Math.sin(tNow / 110 + c.seed * 7)
  const sitting = c.state === 'sit' || c.state === 'scratch'
  ctx.save()
  ctx.translate(c.x, c.y - bob)
  ctx.scale(c.dir * 1.6, 1.6)

  if (c.kind === 'bird') {
    if (c.state === 'peck') {
      // head-down peck cycle
      const peck = Math.max(0, Math.sin(tNow / 160 + c.seed))
      ctx.save()
      ctx.translate(2, 2)
      ctx.rotate(peck * 0.55)
      ctx.fillStyle = fur
      ctx.fillRect(-2, -5, 9, 5)
      ctx.fillRect(6, -4, 4, 4)
      ctx.fillStyle = '#e8a33d'
      ctx.fillRect(9, -3, 3, 2)
      ctx.restore()
      ctx.fillStyle = dark
      ctx.fillRect(-3, 2, 2, 2)
      ctx.fillRect(1, 2, 2, 2)
    } else {
      ctx.fillStyle = dark
      ctx.fillRect(-5, 2, 2, swing > 0 ? 3 : 2)
      ctx.fillRect(2, 2, 2, swing > 0 ? 2 : 3)
      ctx.fillStyle = fur
      ctx.fillRect(-7, -3, 12, 5)
      ctx.fillRect(4, -6, 5, 5)
      ctx.fillStyle = '#e8a33d'
      ctx.fillRect(8, -4, 3, 2)
      ctx.save()
      ctx.translate(-1, -3)
      ctx.rotate(Math.sin(tNow / 90 + c.seed) * 0.6)
      ctx.fillStyle = shadeRGB(fur, 0.8)
      ctx.fillRect(-6, -1, 7, 2)
      ctx.restore()
    }
    ctx.restore()
    return
  }

  if (sitting) {
    // sitting pose (dog/cat): haunches down, front legs straight
    if (c.kind === 'dog') {
      ctx.fillStyle = shadeRGB(fur, 0.85)
      ctx.fillRect(-6, 0, 7, 4) // haunch
      ctx.fillRect(-3, -6, 8, 7) // upright body
      ctx.fillRect(10, 2, 4, 2) // front paw forward
      ctx.fillStyle = fur
      ctx.fillRect(3, -9, 5, 5) // head
      ctx.fillStyle = dark
      ctx.fillRect(3, -9, 2, 4) // floppy ear
      ctx.fillRect(4, 1, 2, 4) // straight front leg
      ctx.fillRect(7, -3, 3, 2) // snout
      if (c.state === 'scratch') {
        // hind leg up at the ear, oscillating
        const sx2 = 1 + Math.sin(tNow / 60) * 1.4
        ctx.fillRect(sx2, -6, 2, 4)
      }
      ctx.fillStyle = fur
      ctx.fillRect(-9, 3, 4, 2) // tail on the ground
    } else {
      // cat sit: upright, tail curled around the front paws
      ctx.fillStyle = fur
      ctx.fillRect(-4, -6, 8, 8) // upright body
      ctx.fillRect(-1, -9, 5, 5) // head
      ctx.fillRect(-1, -11, 2, 2) // ears
      ctx.fillRect(3, -11, 2, 2)
      ctx.fillRect(0, 2, 2, 3) // front legs
      ctx.fillRect(3, 2, 2, 3)
      ctx.fillRect(-6, 4, 10, 2) // tail curled around front
      if (c.state === 'scratch') {
        const sx2 = 3 + Math.sin(tNow / 55) * 1.2
        ctx.fillRect(sx2, -6, 2, 3) // paw at the cheek
      }
    }
    ctx.restore()
    return
  }

  // walking pose
  ctx.fillStyle = dark
  ctx.fillRect(-5, 2, 2, swing > 0 ? 3 : 2)
  ctx.fillRect(2, 2, 2, swing > 0 ? 2 : 3)
  ctx.fillStyle = fur
  ctx.fillRect(-7, -3, 12, 5)
  ctx.fillRect(4, -6, 5, 5)
  if (c.kind === 'cat') {
    ctx.fillRect(4, -8, 2, 2)
    ctx.fillRect(7, -8, 2, 2)
  } else {
    ctx.fillStyle = dark
    ctx.fillRect(3, -6, 2, 4)
    ctx.fillStyle = fur
    ctx.fillRect(8, -3, 3, 2)
  }
  ctx.save()
  ctx.translate(-7, -2)
  ctx.rotate(-0.7 + Math.sin(tNow / 200 + c.seed) * 0.45)
  ctx.fillStyle = fur
  ctx.fillRect(-5, -1, 5, 2)
  ctx.restore()
  ctx.restore()
}


function drawParking(ctx, W, H, slots, scrollX, theme, tNow, anims, hitOut, creatures, fades, popup, hoverBtn, backendDown, plateFalls, driveUi, gwInfo, zoo, tip, tipStart, effectsOn, compactOn = false) {
  const mono = theme.mono
  const activeSlots = slots.filter((s) => s.state === 'active')
  if (hitOut) {
    hitOut.cols = new Map()
    hitOut.buttons = []
    hitOut.gates = new Map()
    hitOut.crons = new Map()
  }

  // ---- header: title, metric bricks, buttons (clicks wired by caller)
  ctx.save()
  ctx.font = '700 10px ' + mono
  ctx.textBaseline = 'middle'
  try { ctx.letterSpacing = '2px' } catch (e) {}
  ctx.fillStyle = theme.sec
  ctx.textAlign = 'left'
  ctx.fillText('PARKING', PAD, HEADER_H / 2 + 4)
  try { ctx.letterSpacing = '0px' } catch (e) {}
  let hx = PAD + 64
  const chip = (label, value) => {
    ctx.font = '8px ' + mono
    const lw = ctx.measureText(label).width
    ctx.font = '600 10px ' + mono
    const vw = ctx.measureText(value).width
    const w = lw + vw + 16
    ctx.strokeStyle = theme.stroke
    ctx.strokeRect(hx + 0.5, 4.5, w - 1, 17)
    ctx.fillStyle = theme.quat
    ctx.font = '8px ' + mono
    ctx.fillText(label, hx + 6, 13.5)
    ctx.fillStyle = theme.sec
    ctx.font = '600 10px ' + mono
    ctx.fillText(value, hx + 10 + lw, 13.5)
    hx += w + 6
  }
  // /status is nested under globalMetrics on the lifecycle-roster wrapper.
  // Read the actual backend sample here; the old root-level lookup always
  // missed it and rendered an em dash even when RSS/private memory existed.
  const globalMetrics = gwInfo && gwInfo.globalMetrics ? gwInfo.globalMetrics : gwInfo
  const memoryMB = globalMetrics && Number.isFinite(globalMetrics.privateMB) && globalMetrics.privateMB > 0
    ? globalMetrics.privateMB
    : globalMetrics && Number.isFinite(globalMetrics.rssMB) && globalMetrics.rssMB > 0
      ? globalMetrics.rssMB
      : null
  const gwVal = memoryMB !== null
    ? (globalMetrics.staleAt ? '≈' : '') + fmtMem(memoryMB)
    : '—'
  const realSlots = slots.filter((s) => s && !s.placeholder)
  const parkedCount = realSlots.filter((s) => s.state === 'parked').length
  if (compactOn) {
    // Keep gateway memory and parked/total visible in the compact strip.
    const compactStat = (label, value) => {
      ctx.font = '7px ' + mono
      const labelWidth = ctx.measureText(label).width
      ctx.font = '600 8px ' + mono
      const valueWidth = ctx.measureText(value).width
      ctx.fillStyle = theme.quat
      ctx.fillText(label, hx, 13.5)
      ctx.fillStyle = theme.sec
      ctx.fillText(value, hx + labelWidth + 3, 13.5)
      hx += labelWidth + valueWidth + 12
    }
    compactStat('GW', gwVal)
    compactStat('PARK', parkedCount + '/' + realSlots.length)
  } else {
    chip('GW', gwVal)
    chip('ON', activeSlots.length + '/' + realSlots.length)
    // GATE = observed live adapters fleet-wide (up/total) — shown only when
    // the fleet actually has tracked gateways; CRON = jobs silenced by
    // parking, shown only when non-zero (honest, no permanent clutter).
    const fleet = globalMetrics && globalMetrics.fleet
    if (fleet && fleet.gates && fleet.gates.total > 0) chip('GATE', fleet.gates.up + '/' + fleet.gates.total)
    if (fleet && fleet.blockedCron > 0) chip('CRON', '\u2715' + fleet.blockedCron)
  }
  // Tight icon-sized toolbar buttons (solidly visible, 22px).
  const S = 22
  const btnIdle = drawButton(ctx, W - PAD - S, 4, S, 'PARK IDLE >24H', theme, false, hoverBtn === 'parkIdle', ICON_PARK_IDLE)
  // ZOO button: suspends ambient critters. Filled = on, outline = off.
  const zooOn = !!(zoo && zoo.on)
  const btnZooW = S
  const btnZoo = compactOn ? null : drawButton(ctx, W - PAD - S - 6 - S - 6 - btnZooW, 4, btnZooW, 'ZOO', theme, zooOn, hoverBtn === 'zoo', ICON_ZOO)
  // FX button: hides profile discs/orbs/icons + fuel columns. Filled = effects on.
  const btnFxW = S
  const btnFx = compactOn ? null : drawButton(ctx, W - PAD - S - 6 - S - 6 - btnZooW - 6 - btnFxW, 4, btnFxW, 'FX', theme, effectsOn, hoverBtn === 'fx', ICON_FX)
  // DRIVE button: pixel spoiler-car glyph; the dot at its left is a radio
  // toggle for the drive palette source — filled dark-goldenrod yellow by
  // default (art-deco gold palette on), profile paint when toggled off.
  const driveUiX = driveUi || { palette: 'gold', profileId: 'default' }
  const driveBtnW = 76
  const driveBtnX = compactOn ? 0 : W - PAD - S - 6 - S - 6 - btnZooW - 6 - btnFxW - 6 - driveBtnW
  // RLD = reload visual caches (avatars / baked car sprites / tints) from
  // disk without stopping the render loop (invalidateVisualCaches).
  const btnReloadW = S
  const btnReloadX = compactOn ? W - PAD - 2 * S - 6 : driveBtnX - 6 - btnReloadW
  const btnReload = drawButton(ctx, btnReloadX, 4, btnReloadW, 'RLD', theme, false, hoverBtn === 'reload', ICON_RELOAD)
  // CMP/FULL: toggle compact mode — hides lot geometry, keeps header +
  // metrics + toolbar buttons. Persisted to localStorage.
  const btnCompactW = S
  const btnCompactX = compactOn ? W - PAD - 3 * S - 12 : driveBtnX - 6 - btnReloadW - 6 - btnCompactW
  const btnCompact = drawButton(ctx, btnCompactX, 4, btnCompactW, compactOn ? 'FULL' : 'CMP', theme, compactOn, hoverBtn === 'compact', ICON_COMPACT)
  // FLEET: opens the fleet permissions dialog (only the default controller profile may save).
  const btnFleetW = S
  const btnFleetX = compactOn ? W - PAD - 4 * S - 18 : btnCompactX - 6 - btnFleetW
  const btnFleet = drawButton(ctx, btnFleetX, 4, btnFleetW, 'FLEET', theme, false, hoverBtn === 'fleet', ICON_FLEET)
  const btnDrive = compactOn ? null : drawButton(ctx, driveBtnX, 4, driveBtnW, '', theme, false, hoverBtn === 'drive')
  const radioRect = { x: driveBtnX + 2, y: 4.5, w: 16, h: 17 }
  const radioCx = driveBtnX + 10
  const radioCy = 13
  const radioCol = driveUiX.palette === 'gold' ? '#D4AF37' : paintFor(driveUiX.profileId || 'default')
  if (!compactOn) {
  ctx.save()
  ctx.strokeStyle = radioCol
  ctx.lineWidth = 1.4
  ctx.beginPath()
  ctx.arc(radioCx, radioCy, 4.6, 0, Math.PI * 2)
  ctx.stroke()
  ctx.fillStyle = radioCol
  ctx.beginPath()
  ctx.arc(radioCx, radioCy, 2.7, 0, Math.PI * 2)
  ctx.fill()
  // tiny side-view spoiler car glyph (rear wing left, nose right)
  const gx = driveBtnX + 22
  ctx.fillStyle = theme.sec
  ctx.fillRect(gx, 8, 3, 2)
  ctx.fillRect(gx + 1, 10, 2, 3)
  ctx.fillRect(gx + 6, 10, 7, 2)
  ctx.fillRect(gx, 12, 20, 3)
  ctx.fillRect(gx + 17, 13, 3, 2)
  ctx.fillStyle = theme.quat
  ctx.fillRect(gx + 3, 15, 3, 3)
  ctx.fillRect(gx + 14, 15, 3, 3)
  ctx.font = '700 7px ' + mono
  ctx.fillStyle = theme.sec
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillText('DRIVE', driveBtnX + 46, 12.5)
  ctx.restore()
  }
  if (hitOut) {
    if (!compactOn) {
      hitOut.buttons.push(
        { id: 'drivePalette', rect: radioRect, label: 'DRIVE palette' },
        { id: 'drive', rect: btnDrive, label: 'DRIVE' },
        { id: 'zoo', rect: btnZoo, label: 'ZOO effects' },
        { id: 'fx', rect: btnFx, label: 'FX mode' }
      )
    }
    hitOut.buttons.push(
      { id: 'reload', rect: btnReload, label: 'Reload caches' },
      { id: 'parkIdle', rect: btnIdle, label: 'PARK IDLE >24H' },
      { id: 'compact', rect: btnCompact, label: compactOn ? 'Full view' : 'Compact' },
      { id: 'fleet', rect: btnFleet, label: 'Fleet Access' }
    )
  }
    ctx.restore()
    if (compactOn) return 0

  // ---- lot geometry (cars scale with the row height; no per-bay UI text)
  const lotY = HEADER_H + 2
  const lotH = Math.max(60, H - lotY - PAD)
  const rowH = (lotH - AISLE_H - BAY_GAP) / 2
  const carLen = Math.max(18, rowH - 16)
  const carScale = carLen / 92
  const colH = clamp(carLen * 0.4, 13, 22)
  const laneY = lotY + rowH + BAY_GAP / 2 + AISLE_H / 2
  if (hitOut) hitOut.geom = { laneY, lotY, lotH }

  // asphalt ground (theme-aware: light grey on light themes, wet dark on dark)
  ctx.save()
  ctx.fillStyle = theme.asphalt
  ctx.fillRect(PAD, lotY, W - PAD * 2, lotH)
  if (theme.wet) {
    ctx.fillStyle = 'rgba(255,255,255,0.05)'
    for (let i = 0; i < 9; i++) {
      const sx = PAD + ((i * 173 + 40) % Math.max(1, W - PAD * 2 - 160))
      const sy = lotY + 6 + ((i * 89) % Math.max(1, lotH - 16))
      ctx.fillRect(sx, sy, 50 + ((i * 37) % 90), 3)
    }
    ctx.beginPath()
    ctx.ellipse(PAD + (W - PAD * 2) * 0.3, lotY + lotH * 0.4, 60, 9, 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.beginPath()
    ctx.ellipse(PAD + (W - PAD * 2) * 0.72, lotY + lotH * 0.68, 44, 7, 0, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()

  const cols = Math.max(1, Math.ceil(slots.length / 2))
  const availW = Math.max(BAY_W, W - PAD * 2)
  const naturalW = cols * BAY_W + (cols - 1) * BAY_GAP
  // Stretch bays to fill a wide pane; scroll only when the lot outgrows it.
  const fitW = 148
  const bayW = naturalW < availW ? fitW : BAY_W
  const totalW = cols * bayW + (cols - 1) * BAY_GAP
  const lotStartX = PAD + Math.max(0, (availW - totalW) / 2)
  const maxScroll = Math.max(0, totalW - availW)

  // white markings: bay dividers, lot/aisle edges, dashed centerline
  ctx.save()
  ctx.strokeStyle = theme.mark
  ctx.lineWidth = 1
  ctx.globalAlpha = theme.wet ? 0.4 : 0.55
  for (let c = 0; c <= cols; c++) {
    const lx = lotStartX + c * (bayW + BAY_GAP) - BAY_GAP / 2 - scrollX
    if (lx < PAD - 2 || lx > W - PAD + 2) continue
    ctx.beginPath()
    ctx.moveTo(lx, lotY)
    ctx.lineTo(lx, laneY - AISLE_H / 2)
    ctx.moveTo(lx, laneY + AISLE_H / 2)
    ctx.lineTo(lx, lotY + lotH)
    ctx.stroke()
  }
  ctx.globalAlpha = 0.9
  ctx.beginPath()
  ctx.moveTo(lotStartX, lotY + 0.5)
  ctx.lineTo(lotStartX + totalW, lotY + 0.5)
  ctx.moveTo(lotStartX, lotY + lotH - 0.5)
  ctx.lineTo(lotStartX + totalW, lotY + lotH - 0.5)
  ctx.moveTo(PAD, laneY - AISLE_H / 2 + 0.5)
  ctx.lineTo(W - PAD, laneY - AISLE_H / 2 + 0.5)
  ctx.moveTo(PAD, laneY + AISLE_H / 2 - 0.5)
  ctx.lineTo(W - PAD, laneY + AISLE_H / 2 - 0.5)
  ctx.stroke()
  ctx.globalAlpha = theme.wet ? 0.55 : 0.75
  ctx.setLineDash([10, 8])
  ctx.beginPath()
  ctx.moveTo(PAD, laneY + 0.5)
  ctx.lineTo(W - PAD, laneY + 0.5)
  ctx.stroke()
  ctx.setLineDash([])
  ctx.restore()

  // depth vignette (dark theme): the lot's outer edges fall off into dark,
  // the aisle stays the lit middle — a cheap volumetric cue that pushes the
  // cars (and their cones) forward as the lot's most valuable elements
  if (theme.wet) {
    const vg = ctx.createLinearGradient(0, lotY, 0, lotY + lotH)
    vg.addColorStop(0, 'rgba(0,0,0,0.42)')
    vg.addColorStop(0.5, 'rgba(0,0,0,0)')
    vg.addColorStop(1, 'rgba(0,0,0,0.42)')
    ctx.fillStyle = vg
    ctx.fillRect(PAD, lotY, W - PAD * 2, lotH)
  }

  // standing lanterns along the aisle (every OTHER bay divider): ambient
  // light balance so the bay cones don't carry the whole night. Posts are
  // drawn before the cars, so driving cars pass over them. Dark theme:
  // warm pool + lit head; light theme: bare grey posts, no glow.
  // More dither than solid: skip dividers, dim the pool.
  for (let c = 0; c <= cols; c += 2) {
    const lx = lotStartX + c * (bayW + BAY_GAP) - BAY_GAP / 2 - scrollX
    if (lx < PAD - 6 || lx > W - PAD + 6) continue
    if (theme.wet) {
      ctx.save()
      ctx.globalCompositeOperation = 'lighter'
      const lg = ctx.createRadialGradient(lx, laneY, 1, lx, laneY, 22)
      lg.addColorStop(0, 'rgba(255,198,120,0.12)')
      lg.addColorStop(1, 'rgba(255,198,120,0)')
      ctx.fillStyle = lg
      ctx.fillRect(lx - 22, laneY - 22, 44, 44)
      ctx.restore()
    }
    ctx.save()
    ctx.globalAlpha = theme.wet ? 0.5 : 0.6
    // post spans the lane; dark on wet asphalt so it reads against both
    // the asphalt and the white centerline
    ctx.fillStyle = theme.wet ? '#5a6070' : '#9a9da3'
    ctx.fillRect(lx - 1.5, laneY - 7, 3, 14)
    ctx.fillStyle = theme.wet ? '#2c3038' : '#8a8d93'
    ctx.fillRect(lx - 2.5, laneY + 6, 5, 2)
    // lit lamp head — smaller, dimmer
    ctx.fillStyle = theme.wet ? '#ffd68a' : '#c9ccd2'
    ctx.fillRect(lx - 2, laneY - 7, 4, 3)
    ctx.restore()
  }

  const lerp = (a, b, t) => a + (b - a) * t
  const lightQueue = []
  const carQueue = []
  const inAnim = (slot) => {
    const a = anims ? anims.get(slot.id) : undefined
    if (!a) return null
    const p = (tNow - a.t0 - (a.delay || 0)) / a.dur
    if (p < 0) return { phase: a.phase, p: 0, pending: true }
    return { phase: a.phase, p: clamp(p, 0, 1), pending: false }
  }
  // Drive-out: reverse from the bay onto the lane, turn right, exit right.
  const leavingPose = (p, g) => {
    if (p < 0.38) {
      const u = easeOutCubic(p / 0.38)
      return { x: g.bayCx, y: lerp(g.bayCy, g.laneY, u), rot: g.rotPark, visible: true }
    }
    const u = (p - 0.38) / 0.62
    return {
      x: lerp(g.bayCx, g.W + 90, easeInQuad(u)),
      y: g.laneY,
      rot: g.rotPark * (1 - smoothstep(0, 0.45, u)),
      visible: true,
    }
  }
  // Drive-in: from the left along the lane, turn into the bay, park.
  const arrivingPose = (p, g) => {
    if (p < 0.5) {
      const u = p * 2
      const e = u * u * (3 - 2 * u)
      return { x: lerp(-90, g.bayCx, e), y: g.laneY, rot: 0, visible: true }
    }
    const u = easeOutCubic((p - 0.5) * 2)
    return { x: g.bayCx, y: lerp(g.laneY, g.bayCy, u), rot: g.rotPark * u, visible: true }
  }

  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i]
    const col = Math.floor(i / 2)
    const row = i % 2
    const x = lotStartX + col * (bayW + BAY_GAP) - scrollX
    const topRow = row === 0
    const y = topRow ? lotY : laneY + AISLE_H / 2
    if (x + bayW < PAD || x > W - PAD) continue

    // parked nose points AWAY from the aisle (drove in forward from the lane)
    const rotPark = topRow ? -Math.PI / 2 : Math.PI / 2
    const v = variantOf(slot)
    const carWv = (44 * carScale * v.widF) / v.lenF
    const carCx = x + bayW / 2 - 20
    const carCy = topRow ? y + 10 + carLen / 2 : y + rowH - 10 - carLen / 2
    const anim = inAnim(slot)
    // gateway-observed profile data + in-flight flag (drive the bay lighting)
    const gp = gwInfo && gwInfo.profiles ? gwInfo.profiles[slot.id] : null
    const pending = !!anim || (gwInfo && gwInfo.pendingIds ? gwInfo.pendingIds.has(slot.id) : false)
    const geom = { bayCx: carCx, bayCy: carCy, laneY, rotPark, W }

    // car pose + bay light level, computed BEFORE the painted name so the
    // name can react to the local light ("forgotten lot" read): dim & worn
    // when the bay is unlit, lifted & legible when its car's light is hot.
    const fade0 = fades ? fades.get(slot.id) : undefined
    let pose = {
      x: carCx,
      y: carCy,
      rot: rotPark,
      visible:
        (slot.state === 'active' && !(fade0 && fade0.to === 0.6)) ||
        (slot.state === 'parked' && fade0 && fade0.to === 1),
    }
    if (anim && !anim.pending) {
      pose = anim.phase === 'leaving' ? leavingPose(anim.p, geom) : arrivingPose(anim.p, geom)
    } else if (anim && anim.pending) {
      pose.visible = anim.phase !== 'arriving'
    }
    const hasCar = pose.visible
    let lvl
    if ((backendDown || slot.health === 'down') && !anim) lvl = 0
    else if (pending) {
      const base = 0.2 + 0.8 * (0.5 + 0.5 * Math.sin(tNow / 180))
      // smooth the light up as the car arrives so it doesn't snap bright at stop
      if (anim && anim.phase === 'arriving' && !anim.pending) lvl = lerp(base, 1, anim.p)
      else lvl = base
    } else lvl = hasCar ? 1 : 0.32
    const bayLight = { x, y, bayW, rowH, topRow, carCx, carCy, carWv, carLen, hasCar, level: lvl }
    lightQueue.push({ bayLight, theme, hasCar, lvl, slot })
    if (pose.visible) {
      carQueue.push({ slot, x: pose.x, y: pose.y, rot: pose.rot, lvl, bayCx: bayLight.carCx, bayCy: bayLight.carCy })
    }

    // hit rect for popup: car box when present, disc box when parked-empty
    if (hitOut && hitOut.cars && !slot.placeholder) {
      const tall = slot.state === 'active' || anim
      const hw = tall ? carWv + 10 : 30
      const hh = tall ? carLen / 2 + 8 : 30
      hitOut.cars.set(slot.id, { x: carCx - hw, y: carCy - hh, w: hw * 2, h: hh * 2 })
    }
    // ground light first (base layer on asphalt, under everything)
    if (theme.wet && !slot.placeholder) drawBayLight(ctx, bayLight, 'ground', theme)
    // name painted on the asphalt UNDER disc/car/plate/column (zone = whole bay)
    // — its brightness now tracks the bay light level (abandoned-lot haze)
    const nameLines = drawBayName(ctx, slot, x, y, bayW, rowH, topRow, theme, lvl)
    // painted profile disc on the asphalt (uniform radius; blur disc +
    // avatar/orb/glyph content; fade-in after a drive-out to avoid pops)
    const fadeP = fade0 ? clamp((tNow - fade0.t0) / 350, 0, 1) : 1
    const colAlphaMul = fade0 ? fade0.from + (fade0.to - fade0.from) * fadeP : 1
    const glyphAlphaMul = slot.state === 'parked' && fade0 && fade0.to === 0.6 ? fadeP : 1
    // FX toggle: hides profile discs/orbs/icons + fuel columns
    if (effectsOn) drawDisc(ctx, slot, carCx, carCy, clamp(rowH * 0.36, 11, 26), slot.state === 'parked' && !anim, theme, tNow, glyphAlphaMul, gwInfo && gwInfo.appAvatars)

    // concrete wheel stops at the bay head
    ctx.save()
    const stopY = topRow ? y + 2 : y + rowH - 6
    const hw = Math.max(5, carWv * 0.4)
    ctx.fillStyle = '#848b93'
    ctx.fillRect(carCx - carWv / 2 - hw - 2, stopY, hw, 4)
    ctx.fillRect(carCx + carWv / 2 + 2, stopY, hw, 4)
    ctx.fillStyle = 'rgba(255,255,255,0.18)'
    ctx.fillRect(carCx - carWv / 2 - hw - 2, stopY, hw, 1)
    ctx.fillRect(carCx + carWv / 2 + 2, stopY, hw, 1)
    ctx.restore()

    // the car (or its drive-out / drive-in animation pose). Just-finalized
    // fades cover the one-frame window where React state still lags the
    // deleted animation: just-left cars must stay gone, just-arrived cars
    // must stay visible (no one-frame blink at completion). Pose + light
    // level are precomputed above so the painted name already reacts.
    // In the dark theme the car body (the profile's "agent icon") recedes
    // via deep opacity so the LIGHT, not the paint, carries the value.
    if (pose.visible) {
      drawCar(ctx, slot, pose.x, pose.y, pose.rot, theme.wet ? 0.8 : 1, lvl, mono, carScale, theme)
    }
    // road-sign health marker (down backend / degraded profile)
    if (!slot.placeholder) {
      const sev = backendDown || slot.health === 'down' ? 'down' : slot.health === 'warn' ? 'warn' : null
      if (sev) {
        const rr = clamp(rowH * 0.36, 11, 26)
        drawSign(ctx, sev, carCx - rr * 0.78, carCy - rr * 0.78, clamp(rowH * 0.3, 12, 20))
      }
    }
    // receding fuel column: smaller, set back from the nose, slightly
    // transparent — keeps the bay uncluttered (dirty-picture fix)
    // (the power-status icon is gone: the bay lighting IS the state blink)
    if (!slot.placeholder) {
      const colX = carCx + carWv / 2 + 18
      const colY = topRow ? y + 8 : y + rowH - 8 - colH - 6
      const colRect = effectsOn ? drawColumn(ctx, slot, colX, colY, tNow, theme, colH, colAlphaMul * 0.92) : null
      if (hitOut && colRect) hitOut.cols.set(slot.id, colRect)
      const fall = plateFalls ? plateFalls.get(slot.id) : undefined
      const showPlate = slot.state === 'active' && (slot.lastActive || 0) > 0
      if (showPlate && !fall) {
        // last-activity age plate (3D / 5H) sideways: docked LEFT of the
        // car, centered on its midline — never on the car or the right
        // side's fuel column
        const px = Math.max(PAD, carCx - carWv / 2 - 46)
        const py = carCy - 6
        drawMemPlate(ctx, slot, px, py, theme)
        if (hitOut && hitOut.plates) hitOut.plates.set(slot.id, { x: px, y: py, txt: fmtAge(Math.max(0, nowSec() - (slot.lastActive || nowSec()))) })
      }
      if (fall) {
        const p = clamp((tNow - fall.t0) / 750, 0, 1)
        const fx = fall.x + fall.dir * p * p * 70
        const fy = fall.y + p * p * 260 - p * 30
        drawMemPlate(ctx, slot, fx, fy, theme, fall.rot + fall.dir * p * Math.PI * 3, 1 - p * 0.25, fall.txt)
      }
    }

    // gate + cron corner marks (gp/pending computed at the top of the bay
    // loop; the power-status icon was replaced by the bay lighting)
    if (!slot.placeholder) {
      // gate row: observed adapters in the bay's aisle-side left corner
      // (top row => bay bottom, bottom row => bay top), left-aligned, so it
      // never collides with car / wheel-stops / bay light. up bright /
      // down dimmed / retry blinking / silent struck-through.
      const gates = gp && gp.gates && gp.gates.length ? gp.gates : null
      const gy = topRow ? y + rowH - 9 : y + 9
      if (gates) {
        const n = gates.length
        const grect = drawGateRow(ctx, x + 6 + n * 8 + (n - 1) * 2, gy, gates, tNow, theme.accent)
        if (grect && hitOut) hitOut.gates.set(slot.id, grect)
      }
      // cron jobs this profile owns (parking silences them): right corner,
      // opposite vertical edge from the gate row (gates at outer edge,
      // cron at inner edge) — geometric distinction, never collides.
      const cj = gp && gp.cronJobs ? gp.cronJobs : 0
      if (cj > 0) {
        let cronX, cronY
        if (nameLines === 1) {
          // рядом с бензоколонкой (не на ней): левый край крона на отступе
          // справа от колонки, по вертикали — центр колонки. Двигаются вместе.
          const colX = carCx + carWv / 2 + 18
          const colY = topRow ? y + 8 : y + rowH - 8 - colH - 6
          const cw = 12 + 2 + ctx.measureText(String(cj)).width + 4 // gs+2+tw+4 = ширина крона
          cronX = colX + COL_W + 10 + cw // cx так, что левый край = colX + COL_W + 8
          cronY = colY + colH / 2
          // если не влезает по правой границе baie — fallback в угол
          if (cronX + cw / 2 + 2 > x + BAY_W - 4) {
            cronX = x + BAY_W - 8
            cronY = topRow ? y + 9 : y + rowH - 9
          }
        } else {
          // 2+ строки на асфальте — крон в углу baie (как было)
          cronX = x + BAY_W - 8
          cronY = topRow ? y + 9 : y + rowH - 9
        }
        const crect = drawCronMark(ctx, cronX, cronY, cj, aggregateCronStatus(gp && gp.cron, gp && gp.parked), theme, tNow)
        if (crect && hitOut) hitOut.crons.set(slot.id, crect)
      }

    }
  }

  // ==== Lighting pass: all shadows first, then all lights, so shadows from
  // each source are computed jointly and never fall on another source's lit
  // area. Order: car shadows → cars → car underglow/rim. (Ground cones are
  // drawn per-slot in the bay loop, before names/discs.)
  if (theme.wet) {
    for (const cq of carQueue) {
      const v = variantOf(cq.slot)
      const dw = (100 * carScale) / v.lenF
      const dh = (58 * carScale) / v.lenF
      // shadow on the GROUND at bay position (not glued to the car body),
      // no rotation — a flat blob on the asphalt under the car.
      // Only while parked, not during drive-out/drive-in.
      if (cq.slot.state === 'parked') {
        ctx.save()
        ctx.translate(Math.round(cq.bayCx), Math.round(cq.bayCy))
        ctx.globalAlpha = 0.4 * (cq.lvl || 0.5)
        ctx.fillStyle = '#000000'
        ctx.beginPath()
        ctx.ellipse(0, dh * 0.45, dw * 0.55, dh * 0.18, 0, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }
    }
    for (const cq of carQueue) drawCar(ctx, cq.slot, cq.x, cq.y, cq.rot, theme.wet ? 0.8 : 1, cq.lvl, mono, carScale, theme)
    for (const lq of lightQueue) if (lq.hasCar) drawBayLight(ctx, lq.bayLight, 'car', theme)
  }

  // ambient critters strolling the lot (top sidewalk, bottom sidewalk, aisle)
  if (creatures) {
    for (const c of creatures) drawCritter(ctx, c, tNow)
  }

  if (slots.length === 0) {
    ctx.save()
    ctx.font = '10px ' + mono
    ctx.fillStyle = theme.quat
    ctx.textAlign = 'left'
    ctx.fillText('PARKING · no bays yet', PAD + 4, lotY + 20)
    ctx.restore()
  }
  if (popup) {
    const pSlot = popup.slot || slots.find((s) => s.id === popup.id)
    if (pSlot) drawPopup(ctx, pSlot, popup.x, popup.y, theme, W, H, hoverBtn, hitOut, backendDown)
  }
  // hover tooltip on top of everything (gate row / cron mark details)
  if (tip) drawHoverTip(ctx, tip, W, H, theme, gwInfo, tNow, tipStart)
  return maxScroll

}

// ================= DRIVE MODE =================
// Full-window monochrome 8-bit scene replacing the whole lot (header too):
// a spoiler car pinned to the left edge races toward an unreachable
// vanishing point (3/4 width, 1/3 height) while background scenes cycle
// (city / synthwave sun / forest / clouds+aurora). Everything is derived
// from ONE accent ramped toward black — content reads by contour, tones
// only posterised bands. Default palette is the art-deco dark-goldenrod
// set (#D4AF37 accent on #0F172A ink); the header radio dot toggles it
// off onto the current profile's paint. Only exit: the small down-arrow
// in the top-right corner (driveExitRect).
const DRIVE_STORAGE_KEY = 'drive.v1'
const COMPACT_STORAGE_KEY = 'compact.v1'
const DRIVE_VARIANT_MS = 20000
const DRIVE_GOLD = { accent: '#D4AF37', deep: '#D4AF37', ink: '#0F172A', slate: '#0F172A', cream: '#F8F1E1', pale: '#F8F1E1', dark: '#070A12' }

function hexShade(hex, f) {
  const n = parseInt(hex.slice(1), 16)
  let r = (n >> 16) & 255
  let g = (n >> 8) & 255
  let b = n & 255
  if (f <= 1) {
    r = Math.round(r * f); g = Math.round(g * f); b = Math.round(b * f)
  } else {
    const t = Math.min(1, f - 1)
    r = Math.round(r + (255 - r) * t); g = Math.round(g + (255 - g) * t); b = Math.round(b + (255 - b) * t)
  }
  return '#' + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)
}

function drivePaletteFor(mode, profileId) {
  // Three flat tones only: main accent fill, ink dark, near-black road/
  // shadow tone, plus cream reserved for tiny sparkle (dashes, lights).
  if (mode === 'gold') return { ...DRIVE_GOLD }
  const base = paintFor(profileId || 'default')
  const ink = mixHex('#05070c', base, 0.3)
  return {
    accent: hexShade(base, 1.18),
    deep: hexShade(base, 1.18),
    ink,
    slate: ink,
    cream: mixHex(base, '#ffffff', 0.92),
    pale: mixHex(base, '#ffffff', 0.92),
    dark: mixHex('#030406', base, 0.16),
  }
}

const driveExitRect = (W) => ({ x: W - 28, y: 6, w: 22, h: 18 })
// Procedural cycle seed mixed into driveRnd so scenes shift slightly
// every cycle (placement, density, spacing) without changing their look.
// pc=0 default keeps all existing call sites identical.
let _driveProcPC = 0
const driveRnd = (i, k) => {
  const x = Math.sin((i + _driveProcPC * 0.13) * 127.1 + k * 311.7 + _driveProcPC * 5.7) * 43758.5453
  return x - Math.floor(x)
}
const fract = (v) => v - Math.floor(v)
const snap3 = (v) => Math.round(v / 3) * 3

function pxRect(ctx, x, y, w, h, col, alpha) {
  ctx.save()
  if (alpha !== undefined) ctx.globalAlpha *= alpha
  ctx.fillStyle = col
  ctx.fillRect(Math.round(x), Math.round(y), Math.max(1, Math.round(w)), Math.max(1, Math.round(h)))
  ctx.restore()
}

  // F40 pixel model copied fully from the owner reference
  // (f40-car-only.html, 160x66); border-connected K flood-removed as
  // background at embed time, car pixels untouched. Palette mapping:
  // Y=accent body, S=accent shade, K=dark, W=cream, '.'=transparent.
  const DRIVE_CAR_MATRIX = [
    "................................................................................................................................................................",
    ".................................................................YYYYYYYYYYYYY..................................................................................",
    "............................................YYYYYYYYYYYYYYYYYYYYYYSSSSSSSSSSSYYYYYYYY...........................................................................",
    "...................YYYYYYYYYYYYYYYYYYYYYYYYYYSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSYYYYYYYY..........................................................................",
    "...........YYYYYYYYYYYYYYYYYYYSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSYYYYYYYY..........................................................................",
    ".........YYSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSS..............YYYYYYYY.........................................................................",
    "........YYSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSS...................................YYYYYYYY.........................................................................",
    "........YSSSSSSSSSS...........................................SSSSSSSSSSSSSSSSSSYYYYYYYY........................................................................",
    ".......YYSSSSSSSSS..................................SSSSSSSSSSKKKKKSSSKKKSSSYYYSYYYYYYYYS.......................................................................",
    ".......YSSSSSSSSSS.................................SSSSSSKKKKKKKKKKKKKKKKKKKKKKKSYYYYYYYYSSSSSSYYSSYY..SSSSSSSSSSS..............................................",
    ".......YSSSSSSSSSS..............................SSSSSSKKKKKKKKKKKKKKKKSSSKKKKKKKSYYYYYYYYYSYYYYYYYYYYYYYYYYYYYYYYYYSSS..........................................",
    "......YYSSSSSSSSS............................SSSSSSSKKKKKKKKKKKKKKKKSSSSSKKKKKKKSYYYYYYYYYSKKKKKKKYYYYYYYYYYYYYYYYYYYYYSS.......................................",
    "......YSSSSSSSSS...........................SSSSSSSSKKKKKKKKKKKKKSSSSSSSSSSSKKKKKKSYYYYYYYYYKKKKKKKSSYYYYYYYYYSSSSSKKKKSSSS......................................",
    ".....YYSSSSSSSSS..........................SSSSSKKKKKKKKKKKKKSKKSSSSSSSSSSKKKKKKKKSYYYYYYYYYSKKKKKKKKSYYYYYYYSKKKSSSSKKKKKSSS....................................",
    ".....YYSSSSSSSSS.......................SSSSKKKKKKKKKKKKKKKSSSSKSSSSSSSSSSKKKKKKKKSYYYYYYYYYYSKKKKKKSYYYYYYYYSKKKKSSSSSSSKKKSS...................................",
    ".....YSSSSSSSSSY......................SSSSSSSKKKKKKKKKKSSSSSKKKSSSSSSSSKKKKKKKKKKKYYYYYYYYYYYSKKKKSYYYYYYYYYSSSKKS.......SKKSS..................................",
    ".....YSSSSSSSSSY....................SSSSSSKKKKKKKKKSSSSSSSSSSKKSSSKKSSKKKKKKKKKKKKYYYYYYYYYYYSKKKSYYYYYYYYYSYYYSKKS.......SKKSSS................................",
    "....YYSSSSSSSSSY..............SSSSSSSSSSSSYYSSSSYYYYYYYYYYSSSSSSSSSSSSKKKKKKKKKKKKYYYYYYYYYYYYKKSYYYYYYYYYSKSYYYSKS........SKKKSS...............................",
    "....YSSSSSSSSSSYYS...SSSSSYYYYSSYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYSSSSSSKKKKKKYYYYYYYYYYYYKKSYYYYYYYYSKKKSYYYKKSSS......SKKSSS..............................",
    "....YSSSSSSYYYYYYSSSSSSYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYSSSKKKYYYYYYYYYYYYYYYYYYYYYYSSKKKKSSYKKKSSSSSSSSSSSSSSSS............................",
    "....YSSYYYYYYYSSSSSSYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYSKKKKKSKKKKKSSSSSSSSSSSSKKSS......SSSSSS...............",
    "...YYYYSSSSYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYSKKKKKKKKKKSSSSSSSSSSSSSSSKSSS....SSSSSSS..............",
    "...YYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYSSSSSSSKKKKKKKKKKKKKSSSSSSYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYSSKKKKKKKKKKSKSSSSSSSSSSSSSKKSSS...SSSSSSS..............",
    "...YYYYYYYYYYYYYYYYYYYYSSSKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKSSSYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYSSSKKKKSSKKKKSSKKKSSSSSSKSSKKSS..SSSSSSSS..............",
    "...YYYYYYYYYYYSSSSSSKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKSSSSSYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYSSSSSSSKKSSSSSKKKSSKKSSSYYSSSSYY..............",
    "..YYYYYYKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKSSSKKKKKKKKKKKSYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYSSSSKKKSSKSKKKSSYSKSSYYYYYY...........",
    "..YYYSKKKKKKKKKKKSKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKSSSKKKKKKSSSKKKSYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYSSYYYYYSYYSSSSYYSSKKSSYYYYYYYYY........",
    "..YYYSKKSSSKKKKKSSSKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKSSSSSKKKKKSYYYKKKSYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYSKKSSSYYYYYYYYYYYYYYSKKKYYYYYYYYYY......",
    "..YYSSKSYYYSKKKSSSSSKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKSSSSSSSSKKYYYYYSKKKYYYYYYSSYSYSSYYYYYYYYYYYYYYYYYYYYYYYYSKKSSSKKKSSSYYYYYYYYYSKKYYYYYYSSYY......",
    "..YYSKKYYYYYKKKSSSSSKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKSSSSSSSSKKYYYYYYSSKYYYYYYSSSSSSSYYYYYYYYYYYYYYYYYYYYYYYYYSSSSSSSSYYYYYYYYYYYYSKKYYYYYSKKKYY.....",
    "..YYSKSYYWYYSKSSSSSSKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKSSSSSSSSKSYYWWYYSSKSYYYYYYSYSSSKYYYYYYYYYYYYSKKKYYYYYYYYYSSSYYYYYYYYYYYYYYYYYYSKSYYYSSKKKSYY....",
    ".YYYSKSYWWWYSKSSSSSSKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKSSSSSSSSSSYYWWYYSKKSYYYYYYSYSSSKYYYYYYYYYYYSKKKKKKSYYYYYYYSYYYYYYYYYYYYYYYYYYYSKSYYYSKSSSKSYY...",
    ".YYYSKSYYWYYSKSSSSSSKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKSSSSSSSKSYYYYYYSKKSYYYYYYSYSSSKSYYYYYYYYYSKKKKKKKSYYYYYYYSYYYYYYYYYYYYYYYYYYYSKSYYYSKSKKKSYY...",
    ".YYYSKKYYYYYSKKSSSSSKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKSSSSSSKKKSYYYYYSSKKSYYYYYSSSKSKSYYYYYYYYSKKKKKKKKKSYYYYYYSYYYYYYYYYYYYYYYYYYYSKSYYSSKSSKKSYY...",
    ".YYYSKKSYYYSKKKKSSSSKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKSYYYSKKKKSYYYYYSSSKKKSYYYYYYYYSKKSSSSKKKKSYYYYYYYYYYYYYYYYYYYYYYYYYSKSYYSKSSSSKSYY...",
    ".YYYSKKKSSSKKKKKKKKKKKKKKKKKKKKKKKKKKKKSSSSKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKSSSKKKKKSYSYYYSSSKSKSYYYYYYYSKKSSKKKSKKKSYYYYYYYYYYYYYYYYYYYYYYYYYSKSYSSSSSSSKSYYYS.",
    ".YKYSKKKKKKKKKKKKKKKKKKKSSSSSSSSSSSSSSSSSSYSSSSSSSSSSSSKKKKKKKKKKKKKKKKKKKKKKKKKKKKKSSYYYYYSYSSSSYYYYYYYKKSSSSSKSSKKKSYYYYYYYSYYYYYYYYYYYYYYYYSKSYSSSSSSSKKSYYS.",
    "..KYSSKKKKSSSSSSSSSSSSSSSSYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYSSSSSSKKKKKKKKKKKKSSKYYYYYKYSSSSYYYYYYYKKSSKSSKKKKKKSYYYYYYYSYYYYYYYYYYYYYYYYSKSSSSSSSSSKKSYYS.",
    "..SYYSSSSSYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYSSSSYSKYYYYYKSYSSSYYYYYYKKKKKKSKSKKKKKSYYYYYYYYYYYYYYYYYYYYYSSSKKKKKSSSSSSKKKSSS.",
    "..SYYYYYYYYYYYYYYYYYSSSYYYSSSSSSSSSSSSSKKKKKKKKKKKKKKSSSSSYYYYYYYYYYYYYYYYYYYYYYYYYYSKYYYYYYYYYYYYYYYYYKKSKKSKKSSKSKKSSYYYYYYYYYYSSSSSSYYYSSSSSKSYSSSYSSSKKSYYS.",
    "..KSSSSSSSSSSSSSSSSSKKKKKKKSSSSSSSSKKKKKKKKKKKKKKKKKKKKKKSSSSSSSSSSSSSSSSSSSYYYYYYYYSKYYYYYYYYYYYYYYYYSKKSKSKKSSSSSSKKSYYSSYSSSSSSSSSYYYYYYYYYSKSYSSYYSSSKKSYYS.",
    ".SKKKKKKKKSKKKSSSSSSSYYYYYYYYYYYYYYSSSSSSSYYYYYYYYYYYYSSSSSSSSSSSSSSSSKKKKKKSSSSSSSSSKSSYYYYYYYYYYYYYYSKKSSSSSSSKSKKKKKKKSSSSSSYYYYYYYYYYYYYYYSKYYSSSSYSSKKSYYS.",
    ".SKKYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYSSSSSSSSKKKKKKKSSSKKKSSSSSKKKSSSSSSSKSSKKKKYYYYYYYYYYYYYYYYYYYYYYYSKYYKSSKYYSKKKYYS.",
    ".YYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYSSSSSSYYYSSSSSKKSSSKSSSSSSSKKKKYYYYYYYYYYYYYYYYYYYYYYYSKYYKSSKYYSKKKYYS.",
    ".YYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYSKKKSKSSSSSSSKKKKYYSKYYYYYYYYYYYYYYYYYYYSKYYKSSSSSKKKKKYS.",
    ".YYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYSSYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYSKKKSSSSSSSSSKKKKYYSKSYYYYYYYYYYYYYYYYYSKKYYKSYYSSKKKKKYS.",
    ".YYYYYSYYYSSYYYYYYYYYYYYYYYYYYYYYYSKKKKKKKKKKKYYYYYYYYYYYYYYYYYYYYYYYYYYYSSYYYYYYYYYYYYSYYYYYYYYYYYYYSSSKSYYYSSSSSSKKKSYYSSSSSYYYYYYYYYYYYYYYSKKKKKKKYYYKKKKKKS.",
    ".YYYYYKSSSSSYYYYYYYYYYYYYYYYYYYYYSKSSSSKKSSSSKKKYYYYYYYYYYYYYYYYYYYYYYYYYKKSSSSKYYYYYYYSYYYYYYYYYYYYYSSSSYYYYSSSSSSKKSSYYSSSYYYYYYYYYYYYYYYYYSKYKKKKKSYYKKKKKKS.",
    ".YYYYYKSSSSSYYYYYYYYYYYYYYSSSYYYSSSSKKSSKSKKSSKKYYYYSSSSSYYYYYYYYYYYYYYYYKSSSSSKYYYYYYYSYYYYYYYYYYYYYSSSSYYSSSSSSSSKKSSYYSSYYYYYYYYYYYYYYSSSSSYYKKKKKKYYKKKKK...",
    "..YYYYSSSSSSYYSKKKKKKKKKKKKKKSSYSSSSKKSSKSKKSSKSYYSKKKKSSSSSSSSSSSSSSSYYYKSSSSSKYYYYYYYSYYYYYYYYYYYYYKKKKSSSYYSSSSSKKKSYYSSYYYYYYYSSSSSYYYYYYYYYKKKKKKKKKKKKS...",
    "..YYYYYYYYYYYYSSSKKKKKKKKKKKKKKSSSSSKKSKKSKKSKKKSYSSKKKKKKKKKKKKKKKKKKSYYSSSSSSSYYYYYYYSYYYYYYYYYYYYYKKKKSSKSYYSYSSKKKKYYSYYYYYYYYYYYYYYYYYYYYYYKKKKKKKKKKK.....",
    "..YYYYYYYYYYYYSSSKKKKKKKKKKKKKKKSSKKSSKKKKSSKKKKSSSSSKKKKKKKKKKKKKKKKKKKYYYYYYYYYYYYYYYSYYYYYYYYYYYYYKKKKSSKSYYSYYYKKKSYYYYYYYYYYYYYYYYYYYYYYYYYKKKKKKKKK.......",
    "..YYYYYYYYYYYSSSSSKKKKKKKKKKKKKKYYSKKKSSKSSSKKKKKSSSSKKKKKKKKKKKKKKKKKKKSYYYYYYYYYYYYYYSYYYYYYYYYYYYSKKSKSSSYYSSYYSKKKKYYYYYYYYYYYYYYYYYYYYYYSSSKKKKKKKK........",
    "..YYYYYYYYYYYSSSSSKKKKKKKKKKKKKKSYYYYSYYYYKKKKKKKKSSSKKKKKKKKKKKKKKKKKKKKYYYYYYYYYYYYYYSYYYYYYYYYYYYSKKSKSYSSSKSYSSKKKKYYYYYYYYYYYYYYYYYSSSS..SKKKKKKKK.........",
    "...YYYYYYYKKKKKSSSKKKKSKKKKKKKKKKSSSSSSSSKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKYYYYYYYYYYYYSYYYYYYYYYYYYSKKSKSYYYSKSYSSKKKKKYYYYYYYYYYYYYY..........................",
    "......KKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKYYYYYYYYYSSSYYYYYYYYYYYKKKKKSYYYSSSYSSKKKKYYYYYYYYYY...............................",
    "........KKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKYYYYYYYYYKKKKKKSYYYSYYYYKKKKYYYYYSSS.................................",
    "..........KKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKSSSYYYYSKKKKKKSKYYSYYYSSKSYYYY......................................",
    "..................KKKKKKKKKKKKKKKKKKKKKKKKKKK...............KKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKSSSSKKKKSSSKYYSYYYSSKSYY........................................",
    "...................KKKKKKKKKKKKKKKKKKKKKKKKK..................................SSSSSSSSKKKKKKKKKKKKKKKKKKKKKSYYYYYYKKSSSS........................................",
    "....................KKKKKKKKKKKKKKKKKKKKKKK..............................................KKKKKKKKKKKKKKKKKKSYYYSYKKK............................................",
    ".....................KKKKKKKKKKKKKKKKKKKKK...............................................KKKKKKKKKKKKKKKKKKKYYYYKKKK............................................",
    "......................KKKKKKKKKKKKKKKKKKK.................................................KKKKKKKKKKKKKKKKKKKKKKKKK.............................................",
    "...........................................................................................KKKKKKKKKKKKKKKKKKKKKKKK.............................................",
    "...........................................................................................KKKKKKKKKKKKKKKKKKKKKKK..............................................",
    "............................................................................................KKKKKKKKKKKKKKKKKKKKK...............................................",
    "................................................................................................KKKKKKKKKKKKKKK.................................................",
    "................................................................................................................................................................"
  ]  // Wheel contact points (rim centres in the model, vBot on the
  // tyre/shadow bottom at those columns; clean-image low rear-3/4 model).
  const DRIVE_CAR_WHEELS = [
    { u: 0.700, vBot: 0.971 },
    { u: 0.950, vBot: 0.765 },
  ]
  const DRIVE_CAR_IMAGE_PATH = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAgAAAAEgCAYAAADCPMtRAAEAAElEQVR42uy9d5wcV5k1fO6t0Lkn5zzKkpUsybYsG0vOgG2MsUwyOZuwGHZZYIMk0sLy7QJLMGFZcrIxtjHgbEkOkiwr58manGd6OneFe78/bnV1dc8oYbMvZuv8drE06ulQXVVPOs85gAsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4cOHChQsXLly4+HNA3EPgwoV7rZ8B3D1sLly4cOHCxSsSnLwMib5bKLhw4cKFCxd/jdiyZQvlXAR7zjnhnJMtW7bQM8ZzQkDI+cd1zjm59957Jc455ZzT7J8Lf5b9f+u9uHDhAu4IwIULF39uDc852bFjh7Rx40a+Y8cOMj4+zo8fP26357du3coJIXO26x988MG1RcVF/18wEFQ55xScE0oIQCmISAQ4Abj4P84ZB2eccfFXcFWREE8kJ797371v/8U3vxm9kPf9ve99T1m4cOF5jRHGx8f5HXfcYbrftgsXbgLgwsX/+Yp+69atZMeOHWTTpk3G2R57772bpaaGT3zf6/cvYQbjHJxycHDTNHXTrJZkeR5nLHfRk9ylT0BhNwJEDoBs9BePJdAyGgghzypeZUYihHFGOCjhhICDE87AQEAYZyZnnBt+n8+Ynpn5ypVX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'
  let _driveCarImgData = null
  let _driveCarLoadTried = false
  ;(() => {
    if (_driveCarLoadTried) return
    _driveCarLoadTried = true
    const img = new Image()
    img.src = DRIVE_CAR_IMAGE_PATH
    img.onload = () => {
      const sourceW = img.naturalWidth || img.width
      const sourceH = img.naturalHeight || img.height
      const downsample = Math.min(1, 1024 / Math.max(sourceW, sourceH))
      const c = document.createElement('canvas')
      c.width = Math.max(1, Math.round(sourceW * downsample))
      c.height = Math.max(1, Math.round(sourceH * downsample))
      const ctx = c.getContext('2d')
      ctx.drawImage(img, 0, 0, c.width, c.height)
      _driveCarImgData = ctx.getImageData(0, 0, c.width, c.height)
      c.width = 0; c.height = 0
      img.onload = null
      img.onerror = null
      img.removeAttribute('src')
    }
    img.onerror = (e) => { console.warn('[drive] failed to load external car image, falling back to procedural sprite', e) }
  })()

  // Wheel contact points for the external car image (approx; adjust u/vBot if needed).
  // Both wheels near the bottom of the sprite (vBot ~0.95) so front isn't lifted.
  const DRIVE_CAR_WHEELS_EXT = [
    { u: 0.589, vBot: 0.93 },   // rear wheel contact (auto-detected, bottom of wheel)
    { u: 0.201, vBot: 0.93 },   // front wheel contact (auto-detected, bottom of wheel)
  ]

  // Cache for the built sprite (avoid rebuilding every frame - memory leak fix)
  let _cachedSpr = null
  let _cachedPalKey = null

  // Palette-tint the image pixels map each pixel's luminance to one of the
  // palette tones (dark/shade/accent/cream) so the car reads like the
  // procedural sprite instead of a raw photo.
  function buildDriveCarSprite(pal, variant, tiltDeg) {
    if (_driveCarImgData) {
      const palKey = pal.accent + pal.dark + pal.cream
      if (_cachedSpr && _cachedPalKey === palKey) return _cachedSpr
      const src = _driveCarImgData.data
      const W = _driveCarImgData.width
      const H = _driveCarImgData.height
      const spr = document.createElement('canvas')
      spr.width = W
      spr.height = H
      const c = spr.getContext('2d')
      const img = c.createImageData(W, H)
      const d = img.data
      const rgb = (h) => [parseInt(h.slice(1,3),16), parseInt(h.slice(3,5),16), parseInt(h.slice(5,7),16)]
      const acc = rgb(pal.accent)
      const dk = rgb(pal.dark)
      const cr = rgb(pal.cream)
      const shd = acc.map((v,i) => Math.round(v*0.55 + dk[i]*0.45))
      // Luminance thresholds: dark < 0.3, shade 0.3-0.6, accent 0.6-0.85, cream > 0.85
      for (let i = 0; i < src.length; i += 4) {
        const a = src[i+3]
        if (a < 128) { d[i+3] = 0; continue }  // transparent
        const r = src[i], g = src[i+1], b = src[i+2]
        const lum = (r*0.299 + g*0.587 + b*0.114) / 255
        let col
        if (lum < 0.25) col = dk
        else if (lum < 0.45) col = shd
        else if (lum < 0.75) col = acc
        else col = cr
        d[i] = col[0]; d[i+1] = col[1]; d[i+2] = col[2]; d[i+3] = 255
      }
      c.putImageData(img, 0, 0)
      if (_cachedSpr) { _cachedSpr.width = 0; _cachedSpr.height = 0 }
      spr.__wheels = DRIVE_CAR_WHEELS_EXT
      spr.__smooth = true   // external image: smooth scaling
      _cachedSpr = spr
      _cachedPalKey = palKey
      return spr
    }
    // Fallback: build from ASCII matrix (original procedural sprite).
    const fallbackPalKey = 'fallback:' + pal.accent + pal.dark + pal.cream
    if (_cachedSpr && _cachedPalKey === fallbackPalKey) return _cachedSpr
    const ROWS = DRIVE_CAR_MATRIX.length
    const COLS = DRIVE_CAR_MATRIX[0].length
    const spr = document.createElement('canvas')
    spr.width = COLS
    spr.height = ROWS
    const c = spr.getContext('2d')
    const img = c.createImageData(COLS, ROWS)
    const rgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]
    const acc = rgb(pal.accent)
    const dk = rgb(pal.dark)
    const cr = rgb(pal.cream)
    const shd = acc.map((v, i) => Math.round(v * 0.55 + dk[i] * 0.45))
    const LUT = { Y: acc, S: shd, K: dk, W: cr }
    const d = img.data
    for (let y = 0; y < ROWS; y++) {
      const row = DRIVE_CAR_MATRIX[y]
      for (let x = 0; x < COLS; x++) {
        const col = LUT[row[x]]
        if (!col) continue
        const i = (y * COLS + x) * 4
        d[i] = col[0]
        d[i + 1] = col[1]
        d[i + 2] = col[2]
        d[i + 3] = 255
      }
    }
    c.putImageData(img, 0, 0)
    spr.__wheels = DRIVE_CAR_WHEELS
    spr.__smooth = false  // ASCII sprite: pixelated
    if (_cachedSpr) { _cachedSpr.width = 0; _cachedSpr.height = 0 }
    _cachedSpr = spr
    _cachedPalKey = fallbackPalKey
    return spr
  }
function drawDriveCar(ctx, pal, variant, cx, baseY, carW, tSec, bumpPx, pitchPx, speedN, tiltDeg, groundAtX, el, frontEdgeSeek, rearEdgeSeek, gRear, gFront, narrowFactor = 1.0, gRearPx = 0, gFrontPx = 0, curveX = 0, roadGradeAngle = 0, gRearFarPx = 0, gRearFarPy = 0, cameraYaw = 0, cameraPitch = 0, cameraFitError = NaN) {
  const spr = buildDriveCarSprite(pal, variant, tiltDeg)
  const carWn = carW * narrowFactor  // narrowed width
  const scale = carWn / spr.width
  const carH = carW * (spr.height / spr.width)  // height unchanged (not narrowed)
  const left = cx - carWn / 2
  ctx.save()
  ctx.imageSmoothingEnabled = spr.__smooth !== undefined ? spr.__smooth : false
  const strip = Math.max(2, Math.round(4 / Math.max(0.5, scale)))
  // Wheels from sprite metadata (contact points / axle model).
  const wheels = spr.__wheels && spr.__wheels.length === 2 ? spr.__wheels : [{ u: 0.700, vBot: 0.971 }, { u: 0.950, vBot: 0.765 }]
  const rearW = wheels[0]
  const frontW = wheels[1]
  // --- Independent pivots: rear and front wheel contact points on screen
  // (horizontal, for drift/steering). Rear pivot stays at 0.700.
  const pivotRearX = left + rearW.u * carWn
  const pivotFrontX = left + frontW.u * carWn
  const pivotSpanX = Math.max(1, Math.abs(pivotFrontX - pivotRearX))
  // --- Vertical road-contact: gRear/gFront are passed from drawDrive,
  //   computed in world space (z-anchored) where project/roadYAt are in scope.
  //   No screen-x fallback, no front-pivot fly-up, no vertical jitter.
  const pitch = Math.atan2(gFront - gRear, Math.max(1, Math.abs(pivotSpanX)))
  // Clamp axle pitch so road curves/slopes don't shear car strips into each other.
  const pitchClamped = clamp(pitch, -0.25, 0.25)
  // Lift the whole car when the rear anchor pushes down (pitch < 0): keeps
  // the rear overhang from slamming into the floor on steep descents.
  const yLift = pitch < 0 ? Math.abs(pitch) * 50 : 0
  // --- Drift: front pivot can slide laterally relative to rear pivot,
  // independent of forward motion — two pivots run on independent purposes.
  // Drift is smoothed over time so strips don't jitter/cross each other.
  const driftPh = el * 0.9
  const driftAngle = Math.sin(driftPh) * 0.14 + Math.sin(driftPh * 2.1 + 1) * 0.06
  const rawDriftLat = Math.tan(driftAngle) * pivotSpanX * 0.55
  drawDriveCar.driftLatSmooth = drawDriveCar.driftLatSmooth ?? 0
  drawDriveCar.driftLatSmooth += (rawDriftLat - drawDriveCar.driftLatSmooth) * 0.15
  const driftLat = drawDriveCar.driftLatSmooth
  // --- Distance from each pivot to the nearest road edge (for telemetry only;
  //   the whole-car edge pull is computed in drawDrive and passed as edgeSeek).
  const roadHalfScreen = Math.max(24, carW * 0.42)
  const pivotEdgeDist = (pivotX) => Math.max(0, Math.min(
    pivotX - (cx - roadHalfScreen),
    (cx + roadHalfScreen) - pivotX
  ))
  const rearEdgeDist = pivotEdgeDist(pivotRearX)
  const frontEdgeDist = pivotEdgeDist(pivotFrontX)
  // Independent pivots: front pulled to right edge stronger, rear chases
  // with weaker attraction — creates drift/stretch between axles.
  // (frontEdgeSeek / rearEdgeSeek consumed below: rear anchors car center,
  // front slides body strips toward edge — no whole-car double counting.)
  // Store last pivot telemetry on the sprite for the road painter to read.
  // (Removed: __pivot was dead telemetry consumed only by the old debug overlay.)
  // --- Springs live at the wheels: hubs barely move, bodywork between/above compresses.
  const wheelMask = (u) => clamp(Math.min(Math.abs(u - rearW.u), Math.abs(u - frontW.u)) / 0.14, 0, 1)
  // Vertical stretch/collapse of the rear overhang + spoiler, aligned to physics:
  // going up hill (pitch > 0) stretches the rear down; pushing down (pitch < 0)
  // collapses the massive spoiler part toward the road.
  const rearStretch = spr.__smooth ? 1.0 : (pitchClamped > 0 ? (1 + Math.abs(pitchClamped) * 3.0) : (1 - Math.abs(pitchClamped) * 0.6))
  const destH = carH
  const springDyAt = (u) => {
    let dy = (bumpPx * (0.3 + 0.7 * (1 - u) * (1 - u)) - pitchPx * (u - 0.4)) * 0.0 // rigid matrix: no strip shear
    dy *= 0.12 + 0.88 * wheelMask(u)
    return Math.round(dy)
  }
  // Single-piece authored 3/4 sprite. R is the ground anchor; body rotation
  // follows only a tightly bounded vertical road-grade signal, never the
  // screen-space R->F chord (which swings with bends and perspective).
  // Debug points (RL/R/F) are computed THROUGH the same transform.
  if (spr.__smooth) {
    // Use shared DRIVE_SPRITE_CONTACTS for consistent calibration.
    const { R, F } = DRIVE_SPRITE_CONTACTS

    // Rigid transform using shared DRIVE_SPRITE_CONTACTS.
    const srcR = { x: R.u * spr.width, y: R.vBot * spr.height }
    const srcF = { x: F.u * spr.width, y: F.vBot * spr.height }

    const transform = computeRigidTransform(
      srcR, srcF, null,
      gRearPx, gRear, gFrontPx, gFront,
      carW, spr.width, spr.height
    )

    // Keep the 3/4 sprite compact; carW does not control this smooth-sprite
    // path. Scale from the axle, capped at -18%; rotation only from the
    // bounded road-grade signal (never the screen-angle chord).
    const pose = computeUprightSpritePose(transform.spriteScale, roadGradeAngle)
    const spriteScale = pose.spriteScale
    const rot = pose.rot
    const drawW = spr.width * spriteScale
    const drawH = spr.height * spriteScale
    const validAxis = Number.isFinite(transform.dstLen) && transform.dstLen > 1
    const px = validAxis ? transform.px : cx - drawW / 2 + R.u * drawW
    // R is the hard ground anchor. Suspension must not lift the contact point.
    const py = gRear

    // One uniform scale and one rotation. No affine/shear transform.
    ctx.save()
    ctx.translate(px, py)
    ctx.rotate(rot)
    ctx.scale(spriteScale, spriteScale)
    ctx.drawImage(spr, -srcR.x, -srcR.y)
    ctx.restore()

    // Balance drawDriveCar()'s outer save(); this branch returns before the
    // strip renderer, which has its own cleanup at the end of the function.
    ctx.restore()
    return drawH
  }
  // ASCII sprites: full strip-based drawing with physics
  const contactAt = (u) => {
    const t = clamp((u - rearW.u) / Math.max(0.05, frontW.u - rearW.u), -0.25, 1.25)
    return { cv: rearW.vBot + (frontW.vBot - rearW.vBot) * t,
             gy: gRear + (gFront - gRear) * t }
  }
  // Contact shadow: grounds the elevated sprite on the asphalt.
  const midC = contactAt(0.62)
  ctx.save()
  ctx.globalAlpha = 0.42
  ctx.fillStyle = pal.dark
  ctx.beginPath()
  ctx.ellipse(left + 0.6 * carW, midC.gy + carH * 0.04, carW * 0.44, carH * 0.085, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
  // Strip painter: whole vertical strips follow the spring (dy from springDyAt,
  // pinned near hubs), anchored on the tyre-contact line. Drift shifts strips
  // between pivots toward the front slide. The rear overhang stretches/collapses
  // vertically based on pitch physics.
  let prevDriftX = 0
  for (let sx = 0; sx < spr.width; sx += strip) {
    const stw = Math.min(strip, spr.width - sx)
    const u = (sx + stw / 2) / spr.width
    const cA = contactAt(u)
    const cv = cA.cv
    const gy = cA.gy
    const dy = springDyAt(u)
    // Drift: each strip slides by an interpolated seek between rear and
    // front — rear strips move by rearEdgeSeek, front strips by
    // frontEdgeSeek. The stretch between axles is frontEdgeSeek - rearEdgeSeek.
    // Both pivots move; rear is no longer frozen at driftT=0.
    // Rear body strips now also move by rearEdgeSeek (not frozen at 0).
    // Front moves by frontEdgeSeek. Stretch = frontEdgeSeek - rearEdgeSeek.
    const driftT = clamp((u - rearW.u) / Math.max(0.05, frontW.u - rearW.u), 0, 1)
    const stripSeek = rearEdgeSeek + (frontEdgeSeek - rearEdgeSeek) * driftT
    let rawDriftX = stripSeek + driftLat * driftT
    if (sx > 0) {
      const maxStep = strip * scale * 0.5
      rawDriftX = prevDriftX + clamp(rawDriftX - prevDriftX, -maxStep, maxStep)
    }
    prevDriftX = rawDriftX
    const driftX = rawDriftX
    // Stretch: rear overhang (incl. spoiler) vertical scale from pitch physics.
    let dh = destH
    if (u <= rearW.u + 0.17) dh = destH * rearStretch
    const drawY = gy + dy - cv * dh + 7 + 11 * clamp((rearW.u - u) / Math.max(0.05, rearW.u), 0, 1) - yLift
    ctx.drawImage(spr, sx, 0, stw, spr.height,
      Math.round(left + sx * scale + driftX),
      Math.round(drawY),
      Math.ceil(stw * scale) + 1,
      dh)
  }
  ctx.restore()
  return carH
}

function drawDriveScene(ctx, W, H, pal, sceneIdx, tSec, alpha, procCycle, horizonY = H * 0.46, verticalOffset = 0) {
  ctx.save()
  ctx.globalAlpha *= alpha

  // The whole distant scene moves through the horizon plane (vertical
  // translate), not a zoom toward the vanishing point.
  ctx.translate(0, verticalOffset)
  // Procedural cycle seed: keeps each scene's look but shifts internal
  // placement/density every cycle so the road never repeats exactly.
  const pc = procCycle || 0
  _driveProcPC = pc
  if (sceneIdx === 0) {
    // CITY: one local cluster of towers rising behind the horizon at the
    // right third (around the vanishing point), not a full-width wall.
    // Flat accent silhouettes, big diagonal comic shadows, punched windows.
    const clusterX0 = W * 0.63
    const clusterX1 = W * 0.93
    let bx = clusterX0
    let bi = 0
    while (bx < clusterX1 - 14) {
      const bw = 20 + driveRnd(bi, 1) * 24
      const bh = H * (0.13 + driveRnd(bi, 2) * 0.25)
      const by = horizonY - bh
      pxRect(ctx, bx, by, bw, bh, pal.accent)
      ctx.strokeStyle = pal.ink
      ctx.lineWidth = 1.5
      ctx.strokeRect(
        Math.round(bx) + 0.5,
        Math.round(by) + 0.5,
        Math.max(1, Math.round(bw) - 1),
        Math.max(1, Math.round(bh) - 1)
      )
      // Roof cap and a visible side plane.
      ctx.fillStyle = pal.dark
      ctx.beginPath()
      ctx.moveTo(bx + bw, by)
      ctx.lineTo(bx + bw + 5, by + 4)
      ctx.lineTo(bx + bw + 5, by + bh)
      ctx.lineTo(bx + bw, by + bh)
      ctx.closePath()
      ctx.fill()
      ctx.strokeStyle = pal.ink
      ctx.stroke()
      // stepped setback crown on taller towers
      if (bh > H * 0.26) pxRect(ctx, bx + bw * 0.22, by - H * 0.05, bw * 0.56, H * 0.05, pal.accent)
      // big diagonal shadow across the face (black-cloak comic style)
      ctx.fillStyle = pal.dark
      ctx.globalAlpha *= 0.5
      ctx.beginPath()
      ctx.moveTo(bx, by + bh * 0.3)
      ctx.lineTo(bx + bw * 0.65, by)
      ctx.lineTo(bx + bw, by + bh * 0.5)
      ctx.lineTo(bx + bw * 0.35, by + bh)
      ctx.lineTo(bx, by + bh)
      ctx.closePath()
      ctx.fill()
      ctx.globalAlpha /= 0.5
      // antenna spike with accent tip on some towers
      if (driveRnd(bi, 4) > 0.55) {
        pxRect(ctx, bx + bw * 0.45, by - H * 0.08, 2, H * 0.08, pal.accent)
        pxRect(ctx, bx + bw * 0.45 - 1, by - H * 0.08, 4, 2, pal.cream, 0.9)
      }
      // punched dark windows, a few cream-lit, deterministic flicker
      const bucket = Math.floor(tSec / 4)
      for (let wy = by + 6; wy < horizonY - 5; wy += 7) {
        for (let wx = bx + 4; wx < bx + bw - 4; wx += 6) {
          const rv = driveRnd(bi * 31 + wx, wy + bucket * 7)
          if (rv > 0.93) pxRect(ctx, wx, wy, 3, 3, pal.cream, 0.95)
          else if (rv > 0.45) pxRect(ctx, wx, wy, 3, 3, pal.dark, 0.9)
        }
      }
      bx += bw + 6 + driveRnd(bi, 5) * 12
      bi++
    }
    // (no foreground rooftop row: cluster base melts into the far hill)
  } else if (sceneIdx === 1) {
    // SUN: synthwave striped disc, nearly static (slow rise/set breath)
    const cx = W * 0.68
    const r = H * 0.17
    const cy = horizonY - r * 1.08 + Math.sin(tSec * 0.05) * r * 0.35
    for (let yy = Math.floor(cy - r); yy < cy + r; yy += 3) {
      const dy = (yy - cy) / r
      if (Math.abs(dy) > 1) continue
      // stripes: gaps start just below centre and widen toward the base
      const band = Math.floor((yy - (cy - r)) / 3)
      if (dy > -0.3 && band % 4 === 0) continue
      if (dy > 0.1 && band % 3 === 0) continue
      if (dy > 0.5 && band % 2 === 0) continue
      const chord = r * Math.sqrt(1 - dy * dy)
      pxRect(ctx, cx - chord, yy, chord * 2, 3, pal.accent, 0.98)
    }
  } else if (sceneIdx === 2) {
    // FOREST: one local pine cluster on a small rise at the right horizon,
    // two depth rows (accent back row, dark front row), slow drift inside
    // the cluster range only.
    const pine = (tx, baseY, th, tw, col, alpha) => {
      ctx.save()
      ctx.globalAlpha *= alpha

      for (let tier = 0; tier < 3; tier++) {
        const halfW = tw * (0.24 + tier * 0.16)
        const topY = baseY - th * (1 - tier * 0.27)
        const bottomY = baseY - th * (0.42 - tier * 0.18)

        ctx.beginPath()
        ctx.moveTo(tx, topY)
        ctx.lineTo(tx - halfW, bottomY)
        ctx.lineTo(tx + halfW, bottomY)
        ctx.closePath()

        ctx.fillStyle = col
        ctx.fill()
        ctx.strokeStyle = pal.ink
        ctx.lineWidth = 1.35
        ctx.stroke()

        // Inner branch contour.
        ctx.beginPath()
        ctx.moveTo(tx - halfW * 0.45, bottomY - 2)
        ctx.lineTo(tx, bottomY - th * 0.12)
        ctx.lineTo(tx + halfW * 0.45, bottomY - 2)
        ctx.strokeStyle = pal.accent
        ctx.lineWidth = 1
        ctx.stroke()
      }

      ctx.fillStyle = pal.dark
      ctx.fillRect(tx - 2, baseY - 5, 4, 6)

      ctx.restore()
    }
    const clusterX0 = W * 0.64
    const clusterX1 = W * 0.93
    // back row: accent, smaller, slight rise of the ground line
    {
      let ti = 200
      let tx = clusterX0
      while (tx < clusterX1) {
        const th = H * (0.22 + driveRnd(ti, 9) * 0.12)
        const tw2 = 20 + driveRnd(ti, 10) * 12
        const rise = Math.sin(((tx - clusterX0) / Math.max(1, clusterX1 - clusterX0)) * Math.PI) * H * 0.02
        pine(tx, horizonY + 2 - rise, th, tw2, pal.accent, 0.9)
        tx += tw2 * 1.05 + driveRnd(ti, 11) * 8
        ti++
      }
    }
    // front row: dark, larger, offset between the back row
    {
      let ti = 300
      let tx = clusterX0 + 14
      while (tx < clusterX1) {
        const th = H * (0.14 + driveRnd(ti, 9) * 0.09)
        const tw2 = 22 + driveRnd(ti, 10) * 12
        const rise = Math.sin(((tx - clusterX0) / Math.max(1, clusterX1 - clusterX0)) * Math.PI) * H * 0.025
        pine(tx, horizonY + 4 - rise, th, tw2, pal.dark, 1)
        tx += tw2 * 1.1 + driveRnd(ti, 11) * 10
        ti++
      }
    }
  } else {
    // CLOUDS / AURORA: localised to the right sky — aurora contour bands
    // fade in from mid-frame, three stepped cloud blobs drift slowly
    // across the right portion only.
    const auroraX0 = W * 0.5
    for (let k = 0; k < 3; k++) {
      for (let x = auroraX0; x < W; x += 6) {
        const edgeFade = clamp((x - auroraX0) / (W * 0.1), 0, 1)
        if (driveRnd(Math.floor(x / 6), k * 13 + Math.floor(tSec * 2)) > 0.5) continue
        const yy = H * (0.13 + k * 0.055) + Math.sin(x * 0.008 + tSec * (0.5 + k * 0.17) + k * 2.1) * H * 0.028 + Math.sin(x * 0.021 - tSec * 0.8) * 2
        pxRect(ctx, x, yy, 6, 3, pal.accent, (0.9 - k * 0.2) * edgeFade)
      }
    }
    for (let i = 0; i < 3; i++) {
      const cw = 52 + driveRnd(i, 21) * 64
      const span = W * 0.62 + cw
      const cx = W * 0.52 + fract(driveRnd(i, 22) - tSec * 0.005 * (0.6 + driveRnd(i, 23))) * span - cw * 0.4
      const cy = H * (0.05 + driveRnd(i, 24) * 0.08)
      const ch = Math.max(5, H * 0.045)
      // stepped blob: one flat accent layer + bright top contour
      pxRect(ctx, cx + cw * 0.18, cy - ch * 0.8, cw * 0.64, ch * 0.8, pal.accent, 0.18)
      pxRect(ctx, cx, cy, cw, ch, pal.accent, 0.18)
      pxRect(ctx, cx + cw * 0.12, cy + ch, cw * 0.76, ch * 0.6, pal.accent, 0.18)
      pxRect(ctx, cx + cw * 0.18, cy - ch * 0.8, cw * 0.64, 2, pal.accent, 0.85)
    }
  }
  _driveProcPC = 0
  ctx.restore()
}

const DRIVE_SPRITE_CONTACTS = {
  width: 512,
  height: 288,
  RL: { u: 0.135, vBot: 0.855 },
  R:  { u: 0.595, vBot: 0.915 },
  F:  { u: 0.855, vBot: 0.530 },
}

/*\n * agent-parking — oriented perspective camera solver\n *\n * Inline this helper in plugin.js before drawDrive().\n * Camera basis uses world axes X=lateral, Y=up, Z=forward.\n *\n * It solves yaw/pitch so the projected road contact triangle R-F-RL\n * is similar to the calibrated sprite contact triangle. This allows the\n * car sprite to stay a rigid image (uniform scale + rotation only).\n */



const ROAD_OBJ_TYPES = Object.freeze(['gas', 'motel', 'truck', 'parking'])
const ROAD_OBJECT_SCALE = Object.freeze({ gas: 4.6, motel: 4.7, truck: 5.7, parking: 4.3 })
const ROAD_OBJECT_SHOULDER = Object.freeze({ gas: 2.25, motel: 2.45, truck: 1.65, parking: 1.75 })
const ROAD_OBJECT_YAW = Object.freeze({ gas: 0.62, motel: 0.42, truck: 0.12, parking: 0 })
const ROAD_OBJECT_MAX_HEIGHT = Object.freeze({ gas: 0.40, motel: 0.36, truck: 0.25, parking: 0.28 })
const ROAD_OBJECT_EVENT_SPACING = 128
const ROAD_OBJECT_SPAWN_CHANCE = 0.45

function drawDrive(ctx, W, H, theme, tNow, opts, hitOut) {
  const o = opts || {}
  const pal = drivePaletteFor(o.palette || 'gold', o.profileId || 'default')
  const tSec = tNow / 1000
  const el = Math.max(0, (tNow - (o.enteredAt || 0)) / 1000)
  const hs = Math.max(0.4, H / 188)

  // --- Lazy-initialised drive state objects (persist across frames) ---
  if (!drawDrive.motionState) drawDrive.motionState = createDriveMotionState()
  if (!drawDrive.shotState) drawDrive.shotState = createShotDirectorState()
  if (!drawDrive.suspensionState) drawDrive.suspensionState = createSuspensionState()

  const motionState = drawDrive.motionState
  const shotState = drawDrive.shotState
  const suspensionState = drawDrive.suspensionState
  // --- hit-test target collections: reset in place (no per-frame allocations)
  if (hitOut) {
    hitOut.cols ??= new Map()
    hitOut.buttons ??= []
    hitOut.cars ??= new Map()
    hitOut.cols.clear()
    hitOut.cars.clear()
    hitOut.buttons.length = 0
    hitOut.popup = null
    hitOut.driveExit = driveExitRect(W)
  }

  // Responsive composition: target range is 3:1 .. 1:1.
  const aspect = clamp(W / Math.max(1, H), 1, 3)
  const wideT = clamp((aspect - 1) / 2, 0, 1)

  // The actual horizon is the camera's vanishing line. Keep the distant
  // scene attached to the road projection; do not paint a second ground plane.
  let sceneHorizonY = H * 0.25
  let VP = { x: W * 0.50, y: sceneHorizonY }
  let FOCAL = H * (1.7 + 0.9 * wideT)

  // Keep the road functions available before calculating speed and grade.
  const roadYAt = (z) =>
    2.1 * Math.sin(z * 0.021) +
    1.05 * Math.sin(z * 0.047 + 1.7) +
    0.45 * Math.sin(z * 0.11 + 0.6)

  const roadXAt = (z) =>
    5.0 * Math.sin(z * 0.0085 + 0.4) +
    2.2 * Math.sin(z * 0.021 + 2.1)

  const nowTs = tNow
  const dtDrive = drawDrive.lastTs
    ? clamp((nowTs - drawDrive.lastTs) / 1000, 0, 0.1)
    : 0
  drawDrive.lastTs = nowTs

  // --- Unified vehicle/world motion (src/drive/motion.js) ---
  const driveInput = {
    throttle: driveKeys.accel && !driveKeys.brake ? 1 : 0,
    brake: driveKeys.brake ? 1 : 0,
    steerLeft: driveKeys.left,
    steerRight: driveKeys.right,
  }
  const motion = computeDriveMotion(motionState, driveInput, dtDrive)

  // Backwards-compatible fields for existing render code.
  drawDrive.speedN = motion.speedN
  drawDrive.speedPhase = motion.speedPhase
  drawDrive.latCurrent = motionState.latCurrent
  drawDrive.latTarget = motionState.latTarget

  const speedN = motion.speedN
  const carZ = motion.carZW
  const carGap = motion.carGap
  // Aspect ratio sets the base chase distance; acceleration adds the live dolly.
  const cameraGap = clamp(carGap + 5.1 - 7.0 * wideT, 5.0, 10.0)
  const camZ = carZ - cameraGap - motion.cameraDolly
  const roadGradeRad = motion.roadGradeRad
  const roadGradeN = motion.roadGradeN
  const carLatOff = motion.carLatOff
  const carXW = motion.carXW
  const cameraWorldZ = camZ

  // Front-axle lateral offset prediction: while the car is drifting laterally
  // (steering into/out of a lane change), the front axle arrives at frontZ
  // later than the rear axle, so its lateral position should be predicted
  // ahead by lateralVelocity × travel time over the wheelbase. This keeps
  // the car body orientation aligned with the actual trajectory instead of
  // the road centreline chord.
  const frontTravelTime =
    DRIVE_WHEELBASE / Math.max(motion.speedMps, 2.5);

  const frontLatOff = clamp(
    carLatOff + motion.lateralVelocityMps * frontTravelTime,
    DRIVE_LAT_MIN,
    DRIVE_LAT_MAX
  );

  // Camera distance is fixed during the stability pass.

  // Keep the projection reference stable. Current road tangent, elevation
  // and axle direction are represented by the world-space contact points;
  // moving VP with preview heading/grade would steer the camera a second time.
  VP = { x: W * 0.50, y: H * 0.25 }
  sceneHorizonY = VP.y
  FOCAL = H * (1.7 + 0.9 * wideT)

  // --- Suspension from road profile (src/drive/suspension.js) ---
  const susp = updateSuspension(
    suspensionState,
    motion.verticalAccelMps2,
    dtDrive
  )
  const heavePx = susp.heavePx
  const pitchPx = susp.suspensionPitchPx
  // Road polygons are projected from world-space centreline, elevation and
  // lane edges; no screen-space replacement for the road is drawn.
    // --- proper pseudo-3D road geometry (like a racing game): analytic
  // centreline + elevation in world metres, pinhole projection with
  // principal point at the vanishing point. Segments are painted
  // far -> near, so hills occlude correctly by construction.
  const roadHalfW = 4.1
  // --- Steering: ArrowLeft/ArrowRight (or A/D) moves the car laterally
  // across the lane; smooth lerp keeps it from snapping. dt from last frame.
  const steerSpeed = 1.6 // world metres per second of target drift
  const steerLerp = 7.0  // how fast current lat catches up to target
  const laneMargin = 0.55
  const latMin = laneMargin
  const latMax = roadHalfW - laneMargin
  const latStart = latMax

  // --- Axle geometry shared by the camera pose anchors and the RL road target.
  // R = near-side rear wheel contact, F = front wheel contact. Both use the
  // same lateral offsets so the axle vector is identical between the camera
  // pose (rearFar anchor) and the RL tgt marker drawn on screen. Previously
  // cameraRear used motion.carXW (car centre) while gRearP used
  // roadXAt(carZ) + carLatOff (rear axle with lateral offset), so at lateral
  // movement the two RL targets diverged and the solver's rearFar disagreed
  // with the on-screen RL tgt.
  const rearZ = carZ
  const frontZ = carZ + DRIVE_WHEELBASE
  const rearX = roadXAt(rearZ) + carLatOff
  const frontX = roadXAt(frontZ) + frontLatOff
  const axleDX = frontX - rearX
  const axleDZ = frontZ - rearZ
  const axleLength = Math.max(1e-6, Math.hypot(axleDX, axleDZ))

  // Rear axle is perpendicular to the actual R->F direction.
  const rearFarZ = rearZ + (axleDX / axleLength) * DRIVE_REAR_TRACK_WIDTH
  const rearFarX = rearX - (axleDZ / axleLength) * DRIVE_REAR_TRACK_WIDTH

  const cameraRear = {
    x: rearX,
    y: roadYAt(rearZ),
    z: rearZ,
  }
  // Camera follows the road axis; R/F/RL remain the car's true wheel contacts.
  // This lets the vehicle travel across the road instead of dragging the whole
  // camera sideways with the rear wheel.
  const cameraRoadAnchor = {
    x: roadXAt(rearZ) + DRIVE_LAT_START,
    y: roadYAt(rearZ),
    z: rearZ,
  }

  const cameraFront = {
    x: frontX,
    y: roadYAt(frontZ),
    z: frontZ,
  }

  const cameraRearFar = {
    x: rearFarX,
    y: roadYAt(rearFarZ),
    z: rearFarZ,
  }

  // R is the near-side rear wheel, not the vehicle centre. Keep the car
  // in the lower-left foreground; smooth gaze/zoom motion happens in VP and FOCAL.
  const anchorScreen = {
    x: W * 0.595,
    y: H * 0.80,
  }

  // FOLLOW is geometry-led. No preview yaw, synthetic pitch or dynamic zoom:
  // the current R/F/RL contacts already encode the car's actual direction.
  const shotIntent = updateShotDirector(shotState, motion)

    const cameraPose = solveDriveCameraPose({
      focal: FOCAL,
      vp: VP,
      cameraZ: cameraWorldZ,
      anchor: cameraRear,
      cameraAnchor: cameraRoadAnchor,
      snapToFit: drawDrive.cameraNeedsInitialFit === true,
      front: cameraFront,
      rearFar: cameraRearFar,
      anchorScreen: anchorScreen,
      contacts: DRIVE_SPRITE_CONTACTS,

      mode: CAMERA_MODE_FOLLOW,
      desiredYawOffset: 0,
      // ~1.15° less downward pitch. FOLLOW still clips this against its
      // existing R/F/RL movement envelope; no contact point is moved.
      desiredPitchOffset: -0.02,
      maxRlErrorRatio: drawDrive.cameraErrorLimit,

      frame: { width: W, height: H },
      dt: dtDrive,

      seed: {
        yaw: Number.isFinite(drawDrive.cameraYaw)
          ? drawDrive.cameraYaw
          : -0.12,
        pitch: Number.isFinite(drawDrive.cameraPitch)
          ? drawDrive.cameraPitch
          : 0.18,
      },
    })

    drawDrive.cameraYaw = cameraPose.yaw
    drawDrive.cameraNeedsInitialFit = false
    drawDrive.cameraPitch = cameraPose.pitch
    drawDrive.cameraFitError = cameraPose.fitError
    drawDrive.cameraMode = cameraPose.mode

  drawDrive.shotMode = shotIntent.mode
  drawDrive.shotPhase = shotIntent.phase
  drawDrive.shotSide = shotIntent.side

  const camX = cameraPose.camX
  const camY = cameraPose.camY
  const cameraYaw = cameraPose.yaw
  const cameraPitch = cameraPose.pitch
  const cameraDepthAt = cameraPose.cameraDepthAt
  const cameraFitError = cameraPose.fitError
  const project = cameraPose.project

  // Actual camera relative yaw computed from actual camera position,
  // not from the shot director target. Works for both FOLLOW and CINEMATIC.
  const actualCameraRelativeYaw = (() => {
    const wa = (a) => Math.atan2(Math.sin(a), Math.cos(a))
    return wa(cameraYaw - motion.pathHeadingRad)
  })()
  drawDrive.cameraRelativeYaw = cameraPose.cameraRelativeYaw
    ? cameraPose.cameraRelativeYaw
    : actualCameraRelativeYaw
  const screenCarHeadingDeg = (cameraPose.screenCarHeading || 0) * 180 / Math.PI

  // --- Background composition and spatial scene transition.
  const skyDarkAmt = [0.72, 0.58, 0.82, 0.66]
  const sceneState = getDriveSceneState(carZ)
  const procCycle = sceneState.cycle
  const scenePhase = sceneState.phase

  const hasManualScene =
    Number.isInteger(o.sceneIndex) && o.sceneIndex >= 0

  const sceneIdx = hasManualScene
    ? o.sceneIndex % 4
    : sceneState.sceneIndex

  const nextScene = (sceneIdx + 1) % 4

  const sceneBlend = hasManualScene ? 0 : sceneState.blend

  const skyCol = mixHex(pal.accent, pal.dark, skyDarkAmt[sceneIdx])

  const nextSkyCol = mixHex(pal.accent, pal.dark, skyDarkAmt[nextScene])

  // Ground plane plus sky plane.
  pxRect(ctx, 0, 0, W, H, pal.accent)
  pxRect(ctx, 0, 0, W, sceneHorizonY + 2, skyCol)

  // New sky is revealed upwards from the horizon.
  // This is a spatial wipe, not a global fade.
  if (sceneBlend > 0) {
    ctx.save()
    const revealH = sceneHorizonY * sceneBlend

    ctx.beginPath()
    ctx.rect(
      0,
      sceneHorizonY - revealH,
      W,
      revealH + 2
    )
    ctx.clip()

    pxRect(ctx, 0, 0, W, sceneHorizonY + 2, nextSkyCol)
    ctx.restore()
  }

  if (sceneBlend <= 0.001) {
    drawDriveScene(
      ctx, W, H, pal, sceneIdx, tSec, 1,
      procCycle, sceneHorizonY, 0
    )
  } else {
    // Crossfade at a fixed horizon. No vertical scene translation,
    // which previously made every transition look like a sudden camera move.
    drawDriveScene(
      ctx, W, H, pal, sceneIdx, tSec, 1 - sceneBlend,
      procCycle, sceneHorizonY, 0
    )
    drawDriveScene(
      ctx, W, H, pal, nextScene, tSec, sceneBlend,
      procCycle + 1, sceneHorizonY, 0
    )
  }


  // One world-locked stream for both grass and roadside objects.
  // rel spans behind the camera (-12m) through the far scene (+108m);
  // dividing by the SAME span keeps zAbs fixed while camZ advances.
  const NEAR = 2.2
  const STREAM_SPAN = 120
  const STREAM_MIN_REL = -12
  const STREAM_MAX_REL = STREAM_MIN_REL + STREAM_SPAN
  const STREAM_FADE_IN = 34
  const STREAM_NEAR_FADE = 1.0
  const carDepth = cameraDepthAt(carXW, roadYAt(carZ), carZ)
  const environmentAlpha = (rel, depth) =>
    clamp((STREAM_MAX_REL - rel) / STREAM_FADE_IN, 0, 1) *
    clamp((depth - NEAR) / STREAM_NEAR_FADE, 0, 1)

  // Shared crisp vector primitives. No colors are introduced here:
  // every shape is composed strictly from the active drive palette.
  const drawPoly = (pts, fill, stroke = pal.ink, width = 1.5) => {
    ctx.beginPath()
    pts.forEach(([px, py], i) => i ? ctx.lineTo(px, py) : ctx.moveTo(px, py))
    ctx.closePath()
    if (fill) { ctx.fillStyle = fill; ctx.fill() }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke() }
  }
  const drawLine = (pts, color = pal.ink, width = 1.5) => {
    ctx.beginPath()
    pts.forEach(([px, py], i) => i ? ctx.lineTo(px, py) : ctx.moveTo(px, py))
    ctx.strokeStyle = color
    ctx.lineWidth = width
    ctx.stroke()
  }
  const drawCircle = (x, y, r, fill, stroke = pal.ink, width = 1.5) => {
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    if (fill) { ctx.fillStyle = fill; ctx.fill() }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke() }
  }
  const drawRoadsideProp = (kind, x, y, size, alpha, seed) => {
    if (!Number.isFinite(size) || size < 1) return
    ctx.save()
    if (alpha !== undefined) ctx.globalAlpha *= alpha
    // Per-type scale so conifers stand well above grass and rocks:
    // grass 0.45, scrub 0.75, sign 1.15, conifer 1.7, rock 0.65
    const propScale = [0.45, 0.75, 1.15, 1.7, 0.65, 1.45][kind] || 1
    const u = (size * propScale) / 34
    ctx.translate(x, y)
    ctx.scale(u, u)
    const lw = Math.max(0.9, 1.35 / u)
    if (kind === 0) {
      // Grass: distinct tapered blades, not vertical rectangles.
      const sway = Math.sin(el * 2.4 + seed * 1.7) * 2
      drawPoly([[-2, 0], [-13 + sway, -18], [-10 + sway, -21], [1, 0]], pal.dark, pal.ink, lw)
      drawPoly([[0, 0], [-2, -25], [2, -31], [4, 0]], pal.accent, pal.ink, lw)
      drawPoly([[3, 0], [10 + sway, -20], [14 + sway, -23], [7, 0]], pal.dark, pal.ink, lw)
      drawPoly([[5, 0], [17, -12], [20, -14], [9, 0]], pal.accent, pal.ink, lw)
      drawLine([[-7, -12], [-3, -5]], pal.cream, lw * 0.6)
    } else if (kind === 1) {
      // Scrub: irregular crown made from overlapping lobes.
      drawPoly([[-19, 0], [-18, -10], [-12, -17], [-5, -15], [0, -23], [8, -17], [15, -18], [21, -8], [19, 0]], pal.dark, pal.ink, lw)
      drawCircle(-10, -13, 7, pal.accent, pal.ink, lw * 0.75)
      drawCircle(2, -17, 8, pal.dark, pal.ink, lw * 0.75)
      drawCircle(13, -11, 7, pal.accent, pal.ink, lw * 0.75)
      drawLine([[-12, -13], [-8, -16], [-5, -15]], pal.cream, lw * 0.55)
    } else if (kind === 2) {
      // Road sign: post, bordered plate, and a curve/arrow glyph.
      drawPoly([[-2, 0], [-2, -31], [2, -31], [2, 0]], pal.dark, pal.ink, lw)
      drawPoly([[-14, -38], [11, -38], [14, -24], [-11, -24]], pal.accent, pal.ink, lw)
      drawLine([[-6, -32], [4, -32], [4, -28]], pal.cream, lw)
      drawLine([[4, -28], [0, -30], [4, -28], [7, -31]], pal.cream, lw * 0.8)
    } else if (kind === 3) {
      // Conifer: tiered crown, visible trunk and alternating inner contour.
      drawPoly([[-3, 0], [-3, -12], [3, -12], [3, 0]], pal.dark, pal.ink, lw)
      drawPoly([[-17, -9], [-10, -19], [-14, -19], [-7, -29], [-10, -29], [0, -42], [10, -29], [7, -29], [14, -19], [10, -19], [18, -9]], pal.dark, pal.ink, lw)
      drawLine([[-10, -19], [0, -22], [10, -19]], pal.accent, lw * 0.8)
      drawLine([[-7, -29], [0, -32], [7, -29]], pal.cream, lw * 0.55)
    } else if (kind === 4) {
      // Low roadside rock with a cut facet.
      drawPoly([[-20, 0], [-17, -9], [-8, -15], [2, -12], [10, -17], [19, -8], [21, 0]], pal.dark, pal.ink, lw)
      drawPoly([[-8, -14], [2, -12], [10, -17], [5, -7], [-6, -6]], pal.accent, pal.ink, lw * 0.65)
      drawLine([[-15, -5], [-5, -8]], pal.cream, lw * 0.5)
    } else {
      // Deciduous tree: trunk, irregular crown, separate contour masses.
      drawPoly([[-3, 0], [-3, -23], [3, -23], [3, 0]], pal.dark, pal.ink, lw)
      drawCircle(-11, -23, 10, pal.accent, pal.ink, lw * 0.75)
      drawCircle(0, -31, 13, pal.dark, pal.ink, lw * 0.75)
      drawCircle(12, -23, 11, pal.accent, pal.ink, lw * 0.75)
      drawCircle(1, -17, 9, pal.dark, pal.ink, lw * 0.7)
      drawLine([[-13, -23], [-8, -27], [-4, -26]], pal.cream, lw * 0.55)
      drawLine([[2, -32], [7, -28], [11, -27]], pal.accent, lw * 0.7)
    }
    ctx.restore()
  }

  const quad = (a, b, c2, d2, col, alpha) => {
    ctx.save()
    if (alpha !== undefined) ctx.globalAlpha *= alpha
    ctx.fillStyle = col
    ctx.beginPath()
    ctx.moveTo(a.x, a.y)
    ctx.lineTo(b.x, b.y)
    ctx.lineTo(c2.x, c2.y)
    ctx.lineTo(d2.x, d2.y)
    ctx.closePath()
    ctx.fill()
    ctx.restore()
  }
  // Roadside objects: world items at fixed lateral offsets, built once
  // per frame and z-sorted INTO the segment painter below (correct
  // occlusion by construction). Nearer-than-car items pass after the car.
  const tufts = []
  for (let i = 0; i < 12; i++) {
    if (driveRnd(i, 46) > 0.42) continue
    const rel = fract(i / 12 + driveRnd(i, 41) * 0.02 - camZ / STREAM_SPAN) * STREAM_SPAN + STREAM_MIN_REL
    const zAbs = camZ + rel
    const side = driveRnd(i, 43) > 0.5 ? 1 : -1
    const lat = roadHalfW + 0.5 + driveRnd(i, 48) * 1.8
    const P = project(roadXAt(zAbs) + side * lat, roadYAt(zAbs), zAbs)
    if (!P || P.cameraDepth <= NEAR || P.x < -300 || P.x > W + 300 || P.y > H + 20 || P.y < -20) continue
    const vx = P.x
    const vy = P.y
    const sz = (0.5 + driveRnd(i, 47) * 0.45) * P.s
    const alpha = environmentAlpha(rel, P.cameraDepth)
    const kindR = driveRnd(i, 45)
    // 0 grass, 1 scrub, 2 road sign, 3 conifer, 4 rock.
    const kind =
      kindR < 0.26 ? 0 :
      kindR < 0.45 ? 1 :
      kindR < 0.63 ? 2 :
      kindR < 0.80 ? 3 :
      kindR < 0.91 ? 4 : 5
    const draw = (after, carBounds) => {
      if (after && carBounds) {
        if (vx > carBounds.left - 6 && vx < carBounds.right + 6 && vy - sz * 1.6 < carBounds.baseY) return
      }
      const sway = Math.sin(el * 2.4 + i * 1.7) * sz * 0.035
      drawRoadsideProp(kind, vx + (kind === 0 ? sway : 0), vy, sz, alpha, i)
    }
    tufts.push({ zAbs, afterCar: P.cameraDepth < carDepth, draw })
  }
  tufts.sort((a, b) => b.zAbs - a.zAbs)
  // Large roadside landmarks are rare world events, not a continuous stream.
  // A 128m cell has a 45% chance of one landmark; empty cells stay empty.
  const roadObjs = []
  const firstObjectCell = Math.floor((camZ + STREAM_MIN_REL) / ROAD_OBJECT_EVENT_SPACING) - 1
  const lastObjectCell = Math.floor((camZ + STREAM_MAX_REL) / ROAD_OBJECT_EVENT_SPACING) + 1
  for (let cell = firstObjectCell; cell <= lastObjectCell; cell++) {
    if (driveRnd(cell, 91) >= ROAD_OBJECT_SPAWN_CHANCE) continue
    const zAbs = (cell + 0.20 + driveRnd(cell, 95) * 0.60) * ROAD_OBJECT_EVENT_SPACING
    const rel = zAbs - camZ
    if (rel < STREAM_MIN_REL || rel > STREAM_MAX_REL) continue
    const type = ROAD_OBJ_TYPES[Math.floor(driveRnd(cell, 92) * ROAD_OBJ_TYPES.length)]
    const side = driveRnd(cell, 94) > 0.5 ? 1 : -1
    // The frontage anchor is the road-facing edge; the footprint extends outward.
    const lat = roadHalfW + ROAD_OBJECT_SHOULDER[type] + driveRnd(cell, 93) * 0.4
    const P = project(roadXAt(zAbs) + side * lat, roadYAt(zAbs), zAbs)
    if (!P || P.cameraDepth <= NEAR) continue
    roadObjs.push({
      zAbs, type, lat, side, seed: cell,
      alphaBase: clamp((STREAM_MAX_REL - rel) / STREAM_FADE_IN, 0, 1),
      afterCar: P.cameraDepth < carDepth,
    })
  }
  roadObjs.sort((a, b) => b.zAbs - a.zAbs)
  let roadObjIdx = 0
  // Every roadside structure is built from the active four-tone palette:
  // dark mass, ink contour, accent structure and cream for lights/signs.
  // Local coordinates are 100 units wide × 60 high, with y=0 at ground.
  const drawRoadObject = (obj, alpha, centerP) => {
    const type = obj.type
    const P = centerP
    if (!P || !Number.isFinite(P.s)) return
    const worldScale = ROAD_OBJECT_SCALE[type] || 4.0
    const sz = worldScale * P.s
    if (!Number.isFinite(sz) || sz < 1 || !Number.isFinite(worldScale) || worldScale <= 0) return
    // The frontage follows the road tangent; depth extends outward from the shoulder.

    const dxDz =
      roadXAt(obj.zAbs + 0.5) -
      roadXAt(obj.zAbs - 0.5)

    ctx.save()
    if (alpha !== undefined) ctx.globalAlpha *= alpha

    ctx.lineJoin = 'miter'
    ctx.lineCap = 'square'

    // Keep approximately the same screen-space outline thickness
    // as the previous scaled Canvas drawing.
    const lw = Math.max(1.25, Math.min(5, sz / 64))

    // Rotate a local facade basis around the object centre. Positive yaw
    // turns its frontage toward the road; the depth axis still points outward.
    const frontageYaw = ROAD_OBJECT_YAW[type] || 0
    const yawSin = Math.sin(frontageYaw)
    const yawCos = Math.cos(frontageYaw)
    const tangentLength = Math.hypot(1, dxDz)
    const tangentX = dxDz / tangentLength
    const tangentZ = 1 / tangentLength
    const outwardX = obj.side / tangentLength
    const outwardZ = -obj.side * dxDz / tangentLength
    const facadeX = tangentX * yawCos - outwardX * yawSin
    const facadeZ = tangentZ * yawCos - outwardZ * yawSin
    const depthX = tangentX * yawSin + outwardX * yawCos
    const depthZ = tangentZ * yawSin + outwardZ * yawCos
    const objectCenterX = roadXAt(obj.zAbs) + obj.side * obj.lat
    const localToWorld = (localX, localY, localDepth = 0) => {
      const alongRoad = (localX - 50) * worldScale / 64
      const outward = localDepth * worldScale / 64
      const x = objectCenterX + alongRoad * facadeX + outward * depthX
      const z = obj.zAbs + alongRoad * facadeZ + outward * depthZ
      return [x, roadYAt(z) - localY * worldScale / 64, z]
    }

    const poly = (pts, fill, stroke = pal.ink, width = lw) => {
      const world = pts.map(([x, y, depth = 0]) => localToWorld(x, y, depth))
      const clipped = clipNear(world)

      if (clipped.length < 3) return

      const projected = clipped.map(([x, y, z]) => project(x, y, z))
      if (projected.some(p =>
        !p || !Number.isFinite(p.x) || !Number.isFinite(p.y)
      )) return

      ctx.beginPath()
      projected.forEach((p, i) => {
        if (i === 0) ctx.moveTo(p.x, p.y)
        else ctx.lineTo(p.x, p.y)
      })
      ctx.closePath()

      if (fill) {
        ctx.fillStyle = fill
        ctx.fill()
      }

      if (stroke) {
        ctx.strokeStyle = stroke
        ctx.lineWidth = width
        ctx.stroke()
      }
    }

    // Extruded backing faces turn the large landmarks into simple 2.5D volumes.
    // Positive local depth always points away from the road, on either side.
    const drawVolumeBacking = () => {
      if (type === 'gas') {
        const d = 28
        poly([[79, -14, 0], [79, -14, d], [79, -45, d], [79, -45, 0]], pal.dark, pal.ink, lw)
        poly([[10, -45, 0], [79, -45, 0], [79, -45, d], [10, -45, d]], pal.accent, pal.ink, lw)
      } else if (type === 'motel') {
        const d = 36
        poly([[93, -9, 0], [93, -9, d], [93, -35, d], [93, -35, 0]], pal.dark, pal.ink, lw)
        poly([[7, -38, 0], [93, -38, 0], [93, -38, d], [7, -38, d]], pal.accent, pal.ink, lw)
      } else if (type === 'truck') {
        const d = 15
        poly([[65, -14, 0], [65, -14, d], [65, -39, d], [65, -39, 0]], pal.dark, pal.ink, lw)
        poly([[3, -39, 0], [65, -39, 0], [65, -39, d], [3, -39, d]], pal.accent, pal.ink, lw)
      }
    }
    drawVolumeBacking()

    const clipWorldSegment = (a, b) => {
      const da = cameraDepthAt(a[0], a[1], a[2]) - NEAR
      const db = cameraDepthAt(b[0], b[1], b[2]) - NEAR

      if (da < 0 && db < 0) return null

      let A = a
      let B = b

      if (da < 0) {
        const t = da / (da - db)
        A = a.map((v, i) => v + (b[i] - v) * t)
      } else if (db < 0) {
        const t = da / (da - db)
        B = a.map((v, i) => v + (b[i] - v) * t)
      }

      return [A, B]
    }

    const line = (pts, color = pal.ink, width = lw) => {
      ctx.beginPath()

      for (let i = 1; i < pts.length; i++) {
        const a = localToWorld(...pts[i - 1])
        const b = localToWorld(...pts[i])
        const clipped = clipWorldSegment(a, b)

        if (!clipped) continue

        const pa = project(...clipped[0])
        const pb = project(...clipped[1])

        if (!pa || !pb) continue

        ctx.moveTo(pa.x, pa.y)
        ctx.lineTo(pb.x, pb.y)
      }

      ctx.strokeStyle = color
      ctx.lineWidth = width
      ctx.stroke()
    }

    const rect = (rx, ry, rw, rh, fill, stroke = pal.ink, width = lw) =>
      poly(
        [
          [rx, ry],
          [rx + rw, ry],
          [rx + rw, ry + rh],
          [rx, ry + rh],
        ],
        fill,
        stroke,
        width
      )

    const ellipse = (
      cx, cy, rx, ry,
      fill,
      stroke = pal.ink,
      width = lw
    ) => {
      const pts = []

      for (let i = 0; i < 24; i++) {
        const a = i / 24 * Math.PI * 2
        pts.push([
          cx + Math.cos(a) * rx,
          cy + Math.sin(a) * ry,
        ])
      }

      poly(pts, fill, stroke, width)
    }

    const circle = (cx, cy, r, fill, stroke = pal.ink, width = lw) =>
      ellipse(cx, cy, r, r, fill, stroke, width)

    // Ground footprint: a thin plane extending outward from the road-facing wall.
    if (type !== 'parking') {
      const footprintDepth = type === 'gas' ? 28 : type === 'motel' ? 36 : 15
      poly([[3, 0, 0], [97, 0, 0], [97, 0, footprintDepth], [3, 0, footprintDepth]], pal.dark, null, lw)
    }

    if (type === 'gas') {
      // Service shop behind a broad canopy; pumps and hoses sit in front.
      poly([[10, -14], [10, -34], [24, -45], [66, -45], [79, -34], [79, -14]], pal.dark)
      poly([[13, -35], [25, -44], [65, -44], [75, -35]], pal.accent, pal.ink, lw)
      rect(20, -32, 13, 12, pal.ink)
      rect(37, -32, 14, 12, pal.accent)
      rect(55, -32, 13, 12, pal.ink)
      line([[20, -20], [68, -20]], pal.accent, lw)
      // Canopy roof and fascia.
      poly([[3, -48], [68, -48], [96, -39], [30, -39]], pal.accent, pal.ink, lw * 1.25)
      line([[30, -39], [96, -39]], pal.cream, lw)
      line([[24, -39], [24, -8]], pal.ink, lw * 1.4)
      line([[79, -39], [79, -8]], pal.ink, lw * 1.4)
      // Two pump islands with cream display windows.
      for (const px of [42, 59]) {
        rect(px, -29, 8, 20, pal.dark)
        rect(px + 1.5, -26, 5, 6, pal.cream, pal.ink, lw * 0.65)
        line([[px + 7, -23], [px + 11, -20], [px + 10, -11]], pal.cream, lw * 0.8)
        line([[px + 2, -7], [px + 10, -7]], pal.ink, lw)
      }
      // A small vertical price pylon makes it read as a fuel stop at distance.
      line([[88, -7], [88, -44]], pal.ink, lw * 1.4)
      rect(79, -49, 18, 12, pal.dark)
      line([[82, -45], [94, -45]], pal.cream, lw)
      line([[82, -41], [91, -41]], pal.accent, lw)
      rect(14, -8, 63, 3, pal.accent, pal.ink, lw * 0.7)
    } else if (type === 'motel') {
      // Long low room wing, angled return wall, roof cap and repeating doors.
      poly([[7, -9], [7, -35], [67, -35], [93, -20], [93, -9]], pal.dark)
      poly([[4, -38], [65, -38], [96, -21], [31, -21]], pal.accent, pal.ink, lw * 1.2)
      line([[7, -35], [67, -35], [93, -20]], pal.cream, lw * 0.75)
      for (const px of [15, 32, 49, 66]) {
        rect(px, -29, 10, 13, pal.ink, pal.ink, lw * 0.6)
        rect(px + 2, -27, 6, 6, pal.cream, pal.ink, lw * 0.5)
        line([[px + 8, -15], [px + 8, -9]], pal.accent, lw * 0.8)
      }
      rect(76, -24, 11, 12, pal.ink, pal.ink, lw * 0.6)
      line([[79, -21], [84, -21], [84, -13]], pal.cream, lw * 0.75)
      // Walkway/veranda posts and a simple illuminated roadside MOTEL blade.
      line([[9, -11], [91, -11]], pal.accent, lw * 1.2)
      for (const px of [12, 29, 46, 63, 80]) line([[px, -11], [px, -20]], pal.ink, lw)
      line([[96, -2], [96, -47]], pal.ink, lw * 1.4)
      poly([[82, -48], [99, -48], [99, -34], [82, -34]], pal.dark, pal.ink, lw)
      line([[85, -44], [96, -44]], pal.cream, lw)
      line([[85, -40], [93, -40]], pal.accent, lw)
      line([[85, -36], [96, -36]], pal.cream, lw)
    } else if (type === 'truck') {
      // Articulated truck: trailer box, tractor cab, glazing, grille and wheels.
      poly([[3, -39], [65, -39], [65, -14], [3, -14]], pal.dark)
      line([[8, -34], [60, -34]], pal.accent, lw)
      line([[8, -19], [60, -19]], pal.accent, lw * 0.7)
      for (const px of [17, 31, 45]) line([[px, -32], [px, -20]], pal.ink, lw * 0.7)
      poly([[65, -29], [82, -29], [97, -15], [97, -8], [65, -8]], pal.accent)
      poly([[77, -27], [83, -27], [92, -17], [77, -17]], pal.ink, pal.ink, lw * 0.6)
      line([[80, -26], [85, -26], [92, -18]], pal.cream, lw * 0.8)
      rect(89, -14, 7, 5, pal.dark)
      line([[94, -17], [98, -17]], pal.cream, lw)
      for (const px of [16, 54, 78, 91]) {
        circle(px, -8, 6, pal.ink, pal.ink, lw)
        circle(px, -8, 2.2, pal.cream, pal.dark, lw * 0.55)
      }
      line([[4, -12], [97, -12]], pal.ink, lw)
    } else { // parking / rest area
      // Sign pylon only. Apron is drawn separately as a world surface.
      line([[83, -4], [83, -43]], pal.ink, lw * 1.4)
      rect(73, -52, 20, 15, pal.accent)
      // Vector letter P.
      line(
        [
          [80, -41],
          [80, -50],
          [87, -50],
          [92, -47],
          [92, -44],
          [87, -41],
          [80, -41],
        ],
        pal.cream,
        lw * 1.1
      )
    }
    ctx.restore()
  }
  // Approximate world-height multipliers for each landmark.
  // The actual screen size is still determined by perspective (P.s).

  let tuftIdx = 0
  // Near-plane clipping in WORLD space: quads crossing the camera plane
  // are clipped at dz=NEAR before projection. (Clamping dz bent geometry
  // behind the camera into arcs sweeping the viewport — owner diagnosis.)
  const clipNear = (pts) => {
    const out = []
    for (let i = 0; i < pts.length; i++) {
      const cur = pts[i]
      const prev = pts[(i + pts.length - 1) % pts.length]
      const dc = cameraDepthAt(cur[0], cur[1], cur[2]) - NEAR
      const dp = cameraDepthAt(prev[0], prev[1], prev[2]) - NEAR
      if ((dc >= 0) !== (dp >= 0)) {
        const t = dp / (dp - dc)
        out.push([prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t, prev[2] + (cur[2] - prev[2]) * t])
      }
      if (dc >= 0) out.push(cur)
    }
    return out
  }
  const quadW = (wpts, col) => {
    const cp = clipNear(wpts)
    if (cp.length < 3) return
    ctx.save()
    ctx.fillStyle = col
    ctx.beginPath()
    cp.forEach(([X, Y, Z], i) => {
      const p = project(X, Y, Z)
      if (i) ctx.lineTo(p.x, p.y)
      else ctx.moveTo(p.x, p.y)
    })
    ctx.closePath()
    ctx.fill()
    ctx.restore()
  }
  const drawParkingApron = (obj, alpha = 1) => {
    const side = obj.side
    const z0 = obj.zAbs - 9
    const z1 = obj.zAbs + 9
    const taper = 3.5
    const inner = roadHalfW - 0.18
    const outer = roadHalfW + 9.0
    const point = (z, lateral) => [
      roadXAt(z) + side * lateral,
      roadYAt(z) + 0.015,
      z,
    ]
    ctx.save()
    ctx.globalAlpha *= clamp(alpha, 0, 1)
    quadW([point(z0, inner), point(z1, inner), point(z1 - taper, outer), point(z0 + taper, outer)], pal.dark)
    // Painted bay separators: thin transverse markings, projected with the apron.
    for (const z of [obj.zAbs - 4.5, obj.zAbs, obj.zAbs + 4.5]) {
      const w = 0.10
      quadW([
        point(z - w, inner + 0.8), point(z + w, inner + 0.8),
        point(z + w, outer - 0.8), point(z - w, outer - 0.8),
      ], pal.cream)
    }
    ctx.restore()
  }
  const canvasW = W
  {
    const segLen = 3
    const drawDist = 220
    const zTop = Math.ceil((camZ + drawDist) / segLen) * segLen // world-anchored grid (dashes stream toward camera)
    for (let z = zTop; z > camZ - 2; z -= segLen) {
      const z1 = z
      const z0 = z - segLen
      const ov = 0.18 // overlap: AA fringes blend over same colour (no transverse seams)
      const W = (zz, lat) => [roadXAt(zz) + lat, roadYAt(zz), zz]
      const L0 = W(z0 - ov, -roadHalfW), R0 = W(z0 - ov, roadHalfW), L1 = W(z1 + ov, -roadHalfW), R1 = W(z1 + ov, roadHalfW)
      const nearSampleZ = z0 - ov
  const nearSampleDepth = Math.max(
    cameraDepthAt(
      roadXAt(nearSampleZ),
      roadYAt(nearSampleZ),
      nearSampleZ
    ),
    2.2
  )
  const latExt = clamp(8000 * nearSampleDepth / FOCAL - 20, 0, 170)
      quadW([W(z1 + ov, -roadHalfW - latExt), L1, L0, W(z0 - ov, -roadHalfW - latExt)], pal.accent)
      quadW([R1, W(z1 + ov, roadHalfW + latExt), W(z0 - ov, roadHalfW + latExt), R0], pal.accent)
      quadW([L1, R1, R0, L0], pal.dark)
      const e0 = W(z0 - ov, -roadHalfW + 0.18), e1 = W(z1 + ov, -roadHalfW + 0.18), e2 = W(z1 + ov, roadHalfW - 0.18), e3 = W(z0 - ov, roadHalfW - 0.18)
      quadW([L1, e1, e0, L0], pal.accent)
      quadW([e3, e2, R1, R0], pal.accent)
      if (Math.floor(z0 / segLen) % 2 === 0) {
        const c0 = W(z0 - ov, -0.09), c1 = W(z1 + ov, -0.09), c2 = W(z1 + ov, 0.09), c3 = W(z0 - ov, 0.09)
        quadW([c1, c2, c3, c0], pal.cream)
      }
      while (tuftIdx < tufts.length && tufts[tuftIdx].zAbs > z0) {
        const tuft = tufts[tuftIdx++]
        if (!tuft.afterCar) tuft.draw(false)
      }
      while (roadObjIdx < roadObjs.length && roadObjs[roadObjIdx].zAbs > z0) {
        const obj = roadObjs[roadObjIdx++]
        if (obj.afterCar) continue
        const P = project(
          roadXAt(obj.zAbs) + obj.side * obj.lat,
          roadYAt(obj.zAbs),
          obj.zAbs
        )
        if (!P || P.cameraDepth <= NEAR) continue
        if (P.x < -300 || P.x > canvasW + 300 || P.y < -20 || P.y > H + 20) continue
            const alpha = obj.alphaBase * clamp((P.cameraDepth - NEAR) / STREAM_NEAR_FADE, 0, 1)
        if (obj.type === 'parking') drawParkingApron(obj, alpha)
        drawRoadObject(obj, alpha, P)
      }
    }
  }

  // Aprons are already drawn once in the z-sorted segment painter,
  // immediately before their corresponding parking signs.

  // --- speed streaks (right / bottom field, before the car)
  for (let i = 0; i < 10; i++) {
    const ph = fract(drawDrive.speedPhase * (0.35 + driveRnd(i, 51) * 0.4) * 0.85 + driveRnd(i, 52))
    const sx = W * (1.05 - ph * 1.25)
    const sy = H * (0.48 + driveRnd(i, 53) * 0.5)
    const len = (6 + ph * 26) * speedN * hs
    pxRect(ctx, sx, sy + ph * H * 0.07, len, 3, driveRnd(i, 54) > 0.5 ? pal.cream : pal.accent, (1 - ph) * 0.35)
  }

  // --- sparse echo dashes dissolving the right field (reference texture)
  for (let ey = 12; ey < H - 8; ey += 9) {
    for (let ex = W * 0.45; ex < W - 8; ex += 13) {
      if (fract(Math.sin(ex * 12.9898 + ey * 78.233) * 43758.5453) > 0.982) pxRect(ctx, ex, ey, 3, 2, pal.dark, 0.35)
    }
  }

  // --- the car: pinned left (rear may bleed offscreen), >= 1/3 of the
  // default pane width, variant cycling while the mode runs
  const variant = Math.floor(el / (DRIVE_VARIANT_MS / 1000)) % 3

  // ==== Single entry point: all car calculations in one deterministic place.
  //   No conflicting pulls between axles, camera, and road — one state object,
  //   computed once per frame, consumed by the draw call below.
  const car = (() => {
    // ---- Screen footprint (camX/camY/project computed above, before tufts).
    const carGroundP = project(carXW, roadYAt(carZ), carZ)
    const carScale = carGroundP ? carGroundP.s : FOCAL / 6.4
    const isNarrow = W < 600
    const carW = clamp(
      2.1 * carScale,
      W / 3,
      W * 0.46
    )
    // Lateral position changes screen position, not the physical width of the car.
    const narrowFactor = 1.0
    const carCx = carGroundP ? carGroundP.x : W * (isNarrow ? 0.45 : 0.3)
    const roadPitchDeg = Math.atan((roadYAt(carZ + 3.2) - roadYAt(carZ - 3.2)) / 6.4) * (180 / Math.PI)
    const carBaseY = clamp(carGroundP ? carGroundP.y : H * 0.8, H * 0.55, H * 1.05) - heavePx * 0.12

    // ---- Edge seek: independent front/rear attraction to right road edge.
    const roadRightEdgeP = project(roadXAt(carZ) + roadHalfW, roadYAt(carZ), carZ)
    const roadRightEdgeX = roadRightEdgeP ? roadRightEdgeP.x : carCx + carW / 2
    // Car position determined by world space (carLatOff near right edge).
    // carCxAdj = carCx: no screen-space adjustment. Camera follows car.
    const carCxAdj = carCx
    // Edge seek: computed from gap between pivots and right road edge.
    // Used ONLY for strip drift (visual stretch), not car positioning.
    const frontPivotScreenX = carCx + 0.45 * carW
    const rearPivotScreenX = carCx + 0.20 * carW
    const frontGap = roadRightEdgeX - frontPivotScreenX
    const rearGap = roadRightEdgeX - rearPivotScreenX
    const frontEdgeSeek = clamp(frontGap - carW * 0.10, 0, carW * 0.8) * 0.7
    const rearEdgeSeek = clamp(rearGap - carW * 0.30, 0, carW * 0.8) * 0.4

    // ---- Ground contact at axles (world-space, z-anchored).
    const wheelbase = 2.6

    const rearZ = carZ
    const frontZ = carZ + wheelbase

    const rearX = roadXAt(rearZ) + carLatOff
    const frontX = roadXAt(frontZ) + frontLatOff

    const rearY = roadYAt(rearZ)
    const frontY = roadYAt(frontZ)

    // Actual road contact.
    const gRearP = project(rearX, rearY, rearZ)
    const gFrontP = project(frontX, frontY, frontZ)

    // Far-side rear wheel road target (diagnostic anchor for RL marker).
    // Uses the same rearX/frontX/axle geometry computed above so the RL tgt
    // marker on screen matches the solver's rearFar anchor exactly.
    const axleDX = frontX - rearX
    const axleDZ = frontZ - rearZ
    const axleLength = Math.max(1e-6, Math.hypot(axleDX, axleDZ))
    const rearFarZ = rearZ + (axleDX / axleLength) * DRIVE_REAR_TRACK_WIDTH
    const rearFarX = rearX - (axleDZ / axleLength) * DRIVE_REAR_TRACK_WIDTH
    const gRearFarP = project(
      rearFarX,
      roadYAt(rearFarZ),
      rearFarZ
    )

    const gRear = gRearP ? gRearP.y : carBaseY
    const gFront = gFrontP ? gFrontP.y : carBaseY

    // Reference: identical camera, X and Z, but flat longitudinal profile.
    const flatFrontP = project(frontX, rearY, frontZ)

    const screenAngle = (a, b) => Math.atan2(b.y - a.y, b.x - a.x)

    const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a))

    const actualAngle = screenAngle(gRearP, gFrontP)
    const flatAngle = screenAngle(gRearP, flatFrontP)

    // Only the real road grade remains (perspective removed).
    const roadGradeAngle = wrapAngle(actualAngle - flatAngle)

    // CurveX: 2nd difference of centerline x (road curvature) for turn/roll reaction.
    const cx0 = roadXAt(carZ)
    const cx1 = roadXAt(carZ + wheelbase)
    const cx2 = roadXAt(carZ + wheelbase * 2)
    const curveX = (cx2 - cx1) - (cx1 - cx0)

    // ---- groundAtX: road surface screen-y at screen x (for wheel contact).
    const groundAtX = (x) => {
      let bestErr = 1e9
      let bestY = carBaseY
      for (let z = carZ - 2.6; z <= carZ + 3.4; z += 0.25) {
        const P = project(roadXAt(z) + carLatOff, roadYAt(z), z)
        if (!P) continue
        const err = Math.abs(P.x - x)
        if (err < bestErr) { bestErr = err; bestY = P.y }
      }
      return bestY
    }

    return { carW, carCx, carCxAdj, carBaseY, gRear, gFront, roadPitchDeg,
             frontEdgeSeek, rearEdgeSeek, groundAtX,
             roadRightEdgeX, narrowFactor,
             gRearPx: gRearP ? gRearP.x : 0, gFrontPx: gFrontP ? gFrontP.x : 0,
             curveX, roadGradeAngle,
            gRearFarPx: gRearFarP ? gRearFarP.x : 0, gRearFarPy: gRearFarP ? gRearFarP.y : 0 }
  })()

  const { carW, carCx, carCxAdj, carBaseY, gRear, gFront, roadPitchDeg,
          frontEdgeSeek, rearEdgeSeek, groundAtX,
          roadRightEdgeX, narrowFactor, gRearPx, gFrontPx, curveX, roadGradeAngle,
          gRearFarPx, gRearFarPy } = car

  const carH = carW * (DRIVE_CAR_MATRIX.length / DRIVE_CAR_MATRIX[0].length)
  const tuftCarGuard = {
    left: carCx - carW / 2,
    right: carCx + carW / 2,
    baseY: carBaseY,
  }

  // Continue the road and shoulders in world space through the near field.
  // No screen-space trapezoid: foreground remains attached to road X/Y/Z.
  {
    const zA = camZ + 0.6
    const zB = camZ + 3.2
    const atP = (zz, lat) => [roadXAt(zz) + lat, roadYAt(zz), zz]
    const nearSampleDepth = Math.max(cameraDepthAt(roadXAt(zA), roadYAt(zA), zA), 2.2)
    const latExt = clamp(8000 * nearSampleDepth / FOCAL - 20, 0, 170)
    const seam = 0.02

    // Shoulders first, asphalt overlapping their inner edges to prevent AA gaps.
    quadW([
      atP(zB, -roadHalfW - latExt), atP(zB, -roadHalfW + seam),
      atP(zA, -roadHalfW + seam), atP(zA, -roadHalfW - latExt),
    ], pal.accent)
    quadW([
      atP(zB, roadHalfW - seam), atP(zB, roadHalfW + latExt),
      atP(zA, roadHalfW + latExt), atP(zA, roadHalfW - seam),
    ], pal.accent)
    quadW([
      atP(zB, -roadHalfW - seam), atP(zB, roadHalfW + seam),
      atP(zA, roadHalfW + seam), atP(zA, -roadHalfW - seam),
    ], pal.dark)
    quadW([
      atP(zB, -roadHalfW), atP(zB, -roadHalfW + 0.18),
      atP(zA, -roadHalfW + 0.18), atP(zA, -roadHalfW),
    ], pal.accent)
    quadW([
      atP(zB, roadHalfW - 0.18), atP(zB, roadHalfW),
      atP(zA, roadHalfW), atP(zA, roadHalfW - 0.18),
    ], pal.accent)
  }

  drawDriveCar(ctx, pal, variant, carCxAdj, carBaseY, carW,
    tSec, heavePx, pitchPx, speedN, 0,
    groundAtX, el,
    frontEdgeSeek, rearEdgeSeek,
    gRear, gFront, narrowFactor,
    gRearPx, gFrontPx, curveX,
    roadGradeAngle,
    gRearFarPx, gRearFarPy, cameraYaw, cameraPitch, cameraFitError
  )

  // (Debug overlay removed: ap_drive_debug/localStorage-gated graphics and
  //  lastRenderStats telemetry were dead production code — no debug rendering
  //  path remains in drawDrive.)
  // Road objects that passed the camera — draw after the car so they occlude correctly
  for (const obj of roadObjs) {
    if (!obj.afterCar) continue
    const P = project(
      roadXAt(obj.zAbs) + obj.side * obj.lat,
      roadYAt(obj.zAbs),
      obj.zAbs
    )
    if (!P || P.cameraDepth <= NEAR) continue
    if (P.x < -300 || P.x > canvasW + 300 || P.y < -20 || P.y > H + 20) continue
    const alpha = obj.alphaBase * clamp((P.cameraDepth - NEAR) / STREAM_NEAR_FADE, 0, 1)
    if (obj.type === 'parking') drawParkingApron(obj, alpha)
    drawRoadObject(obj, alpha, P)
  }
  // --- sparse echo dashes dissolving the right field (reference texture)
  for (let ey = 12; ey < H - 8; ey += 9) {
    for (let ex = W * 0.45; ex < W - 8; ex += 13) {
      if (fract(Math.sin(ex * 12.9898 + ey * 78.233) * 43758.5453) > 0.982) pxRect(ctx, ex, ey, 3, 2, pal.dark, 0.35)
    }
  }

  // --- the ONLY chrome left in drive mode: small down-arrow, top-right
  const er = driveExitRect(W)
  const hov = !!o.hoverExit
  pxRect(ctx, er.x, er.y, er.w, er.h, pal.ink, 0.65)
  ctx.save()
  ctx.strokeStyle = hov ? pal.accent : pal.cream
  ctx.lineWidth = 1.4
  ctx.strokeRect(er.x + 0.5, er.y + 0.5, er.w - 1, er.h - 1)
  ctx.restore()
  const acx = er.x + er.w / 2
  const acol = hov ? pal.accent : pal.cream
  const aw = [10, 8, 6, 4, 2]
  aw.forEach((wdt, i) => pxRect(ctx, acx - wdt / 2, er.y + 4 + i * 2, wdt, 2, acol))
  return er
}



function ParkingPane() {
  // Defensive: older hosts may lack the profile atom (iiyh guards the same
  // way for viewport); the hook still runs every render, value may be undefined.
  let profileValue
  try {
    profileValue = useValue(host.state.profile)
  } catch (e) {
    profileValue = undefined
  }
  const currentProfile = currentProfileName(profileValue)
  let gatewayValue = undefined
  try {
    gatewayValue = useValue(host.state.gateway)
  } catch (e) {
    gatewayValue = undefined
  }
  const gwDown =
    gatewayValue === false ||
    (gatewayValue &&
      typeof gatewayValue === 'object' &&
      (gatewayValue.connected === false || gatewayValue.state === 'down' || gatewayValue.state === 'error'))

  // Do not hydrate stale profile identities or activity from local storage.
  const [slots, setSlots] = useState(() => [])

  // Always an even bay count: odd profile counts get a 'P' placeholder bay.
  const displaySlots =
    slots.length % 2 === 1
      ? [...slots, { id: '__p__', placeholder: true, state: 'parked', autoStart: false, rssMB: 0, lastActive: nowSec() }]
      : slots
  const slotsRef = useRef(slots)
  const forceRef = useRef(new Map()) // profile -> true when an explicit interrupt was confirmed
  const modeRef = useRef(new Map()) // profile -> 'bulk_idle' | 'manual'
  slotsRef.current = displaySlots
  const scrollRef = useRef(0)
  const maxScrollRef = useRef(0)
  const animsRef = useRef(new Map())
  const fadesRef = useRef(new Map())
  const popupRef = useRef(null)
  const tipStartRef = useRef(0)
  // Tracks the currently hovered bay-target (kind+slotId) so a fresh hover
  // restarts the tooltip pagination at page 0 (see drawHoverTip). cron/gate
  // tooltips are hover-only, so this — not tipStartRef's car-click default —
  // is what drives the auto-rotation page index.
  const lastTipRef = useRef(null)
  const fallsRef = useRef(new Map())
  const mouseRef = useRef(null)
  const hoverRef = useRef(null)
  const hitRef = useRef(null)
  const canvasRef = useRef(null)
  // Ambient critters: a ZOO state object, not a herd — at this
  // resolution only ONE critter is on stage at a time. It walks in
  // from behind a lot edge ("из-за угла"), roams, then walks back out;
  // the next one enters after a pause. The toolbar ZOO button flips
  // `on` (persisted) and suspends the whole zoo; `active` is the single
  // critter or null while the spawn timer counts down.
  const crittersRef = useRef(null)
  if (!crittersRef.current) {
    let on = true
    try {
      const saved = ctx_storage_get_key(ZOO_STORAGE_KEY)
      if (saved === false || saved === '0') on = false
    } catch (e) { /* default: zoo on */ }
    crittersRef.current = { on, active: null, spawnIn: 1.5, seq: 0 }
  }
  // Effects toggle: hides profile discs/orbs/icons + fuel columns.
  // Default ON — everything visible. Persisted like zoo.
  const effectsRef = useRef(null)
  if (!effectsRef.current) {
    let on = true
    try {
      const saved = ctx_storage_get_key(EFFECTS_STORAGE_KEY)
      if (saved === false || saved === '0') on = false
    } catch (e) { /* default: effects on */ }
    effectsRef.current = { on }
  }
  // Compact mode: hides lot geometry (cars/columns/creatures/popup),
  // keeps header + metrics + toolbar buttons. Persisted like zoo/effects.
  // The pane height is statically registered by Hermes, so this only
  // hides contents — the reserved strip must be resized manually.
  const compactRef = useRef(null)
  // Fleet Access dialog state (React, DOM overlay).
  const [fleetAccess, setFleetAccess] = useState(null) // null = closed, object = open with data
  const [fleetSaving, setFleetSaving] = useState(false)
  const [fleetError, setFleetError] = useState('')
  if (!compactRef.current) {
    let on = false
    try {
      const saved = ctx_storage_get_key(COMPACT_STORAGE_KEY)
      on = saved === true || saved === '1'
    } catch (e) {
      /* Default: full parking lot. */
    }
    compactRef.current = { on }
  }

  const [drivePalette, setDrivePalette] = useState(() => {
    try {
      const saved = ctx_storage_get_key(DRIVE_STORAGE_KEY)
      if (saved && (saved.palette === 'gold' || saved.palette === 'profile')) return saved.palette
    } catch (e) { /* fall through to the gold default */ }
    return 'gold'
  })
  const driveRef = useRef({ active: false, enteredAt: 0 })
  try {
    const saved = ctx_storage_get_key(DRIVE_MODE_STORAGE_KEY)
    console.log('[agent-parking] drive-mode storage read:', saved, typeof saved)
    if (saved === true || saved === '1' || saved === 1) {
      driveRef.current.active = true
      driveRef.current.enteredAt = performance.now()
    }
  } catch (e) { console.log('[agent-parking] drive-mode storage read error:', e); /* default: drive off */ }
  driveRef.current.palette = drivePalette
  const currentProfileRef = useRef(currentProfile)
  currentProfileRef.current = currentProfile

  // --- Drive-mode keyboard input (registered per-component lifecycle) ---
  // Handlers close over driveKeys (module-level) and driveRef (component ref),
  // so they are stable across renders and safe to register once with capture.
  const driveKeyDown = useCallback((e) => {
    if (!driveRef.current.active) return
    const active = document.activeElement
    if (active && (
      active.tagName === 'INPUT' ||
      active.tagName === 'TEXTAREA' ||
      active.tagName === 'SELECT' ||
      active.isContentEditable
    )) return
    const code = e.code
    if (code === 'ArrowLeft' || code === 'KeyA') {
      driveKeys.left = true
      e.preventDefault()
      e.stopPropagation()
    }
    if (code === 'ArrowRight' || code === 'KeyD') {
      driveKeys.right = true
      e.preventDefault()
      e.stopPropagation()
    }
    if (code === 'ArrowUp' || code === 'KeyW') {
      driveKeys.accel = true
      e.preventDefault()
      e.stopPropagation()
    }
    if (code === 'ArrowDown' || code === 'KeyS') {
      driveKeys.brake = true
      e.preventDefault()
      e.stopPropagation()
    }
  }, [])

  const driveKeyUp = useCallback((e) => {
    const code = e.code
    if (code === 'ArrowLeft' || code === 'KeyA') driveKeys.left = false
    if (code === 'ArrowRight' || code === 'KeyD') driveKeys.right = false
    if (code === 'ArrowUp' || code === 'KeyW') driveKeys.accel = false
    if (code === 'ArrowDown' || code === 'KeyS') driveKeys.brake = false
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    window.addEventListener('keydown', driveKeyDown, true)
    window.addEventListener('keyup', driveKeyUp, true)
    // Drop stuck key state on window/pane hide: a held key that never fires
    // keyup would otherwise keep driving after focus loss. Registered and
    // removed together with the key handlers (no module-level listeners).
    const onBlur = () => clearDriveKeys()
    const onVisibility = () => { if (document.hidden) clearDriveKeys() }
    window.addEventListener('blur', onBlur)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('keydown', driveKeyDown, true)
      window.removeEventListener('keyup', driveKeyUp, true)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [driveKeyDown, driveKeyUp])

  // Offscreen canvases and decoded avatar images are global caches.
  // Prune deleted profile ids, and release all backing stores on unmount.
  useEffect(() => { pruneProfileVisualCaches(slots) }, [slots])
  useEffect(() => () => pruneProfileVisualCaches([]), [])

  useEffect(() => {
    try { ctx_storage_set_key(DRIVE_STORAGE_KEY, { palette: drivePalette }) } catch (e) { /* in-memory only */ }
  }, [drivePalette])

  useEffect(() => {
    try { ctx_storage_set(slots) } catch (e) { /* degrade: in-memory only */ }
  }, [slots])

  // ---- real backend (plugin_api.py via ctx.rest) --------------------
  // gwRef holds the last /status payload (canvas reads it every frame;
  // React state only reconciles slots on the 15s poll cadence).
  const gwRef = useRef(null)
  const pendingRef = useRef(new Set())
  const aliveRef = useRef(true)
  const timersRef = useRef(new Set()) // delayed timers: retry backoff, post-toggle refresh
  const sleeperResolversRef = useRef(new Set()) // sleeps aborted on unmount
  // Delayed timers must not outlive the pane: `later` schedules a refresh
  // that cleanup cancels, `sleep` resolves immediately so an in-flight
  // refreshStatus/runToggle cannot continue after unmount.
  const later = (fn, ms) => {
    const id = setTimeout(() => { timersRef.current.delete(id); fn() }, ms)
    timersRef.current.add(id)
    return id
  }
  const sleep = (ms) => new Promise((resolve) => {
    if (!aliveRef.current) { resolve(); return }
    const id = setTimeout(() => {
      timersRef.current.delete(id)
      sleeperResolversRef.current.delete(resolve)
      resolve()
    }, ms)
    timersRef.current.add(id)
    sleeperResolversRef.current.add(resolve)
  })
  // Single lifecycle cleanup for deferred work: cancel every pending
  // timer/retry, drop the toggle queue, settle animation waiters and stop
  // the queue worker so nothing calls setState/notify on an unmounted pane.
  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      for (const id of timersRef.current) clearTimeout(id)
      timersRef.current.clear()
      for (const resolve of sleeperResolversRef.current) resolve()
      sleeperResolversRef.current.clear()
      toggleQueueRef.current = []
      queueWorkerRef.current = false
      for (const [, resolve] of animWaitersRef.current) resolve()
      animWaitersRef.current.clear()
    }
  }, [])
  // Toggle queue: FIFO of profile ids awaiting park/wake. ONE worker
  // processes items sequentially (REST call -> drive animation ->
  // finalize) so clicks are never dropped mid-flight and bulk parks
  // cascade one car at a time instead of stampeding the backend.
  // Direction (park vs wake) is resolved at DEQUEUE time from the
  // slot's then-current state, so a click queued behind its own
  // inverse correctly toggles back. animWaiters resolve from the
  // rAF loop's finalize() when that car's animation lands.
  // SDK roster: keep the original active-source profile inventory.
  // The default profile is the fleet controller when available, but it is
  // not a prerequisite for discovering or drawing the roster.
  const controllerRouteRef = useRef(null)
  const routesByProfileRef = useRef(new Map())
  const sourceConnectionRef = useRef(null)
  const controllerRouteErrorRef = useRef('')
  const rosterErrorRef = useRef('')
  const statusErrorRef = useRef('')
  const loadSdkRoster = async () => {
    if (
      typeof host.profiles?.list !== 'function' ||
      typeof host.profileRoutes !== 'function'
    ) {
      throw new Error('Hermes 1.1.2 profile routing API unavailable')
    }
    const connectionId = host.state?.connectionId?.get?.()
    if (typeof connectionId !== 'string' || !connectionId.trim()) {
      throw new Error('Active Hermes connection unavailable; refusing unscoped routing')
    }
    const [result, routes] = await Promise.all([
      host.profiles.list({ connectionId }),
      host.profileRoutes(connectionId),
    ])
    if (!result || !Array.isArray(result.profiles)) {
      throw new Error('Invalid profiles.list response')
    }
    if (!Array.isArray(routes)) {
      throw new Error('Invalid profileRoutes response')
    }
    const matches = routes.filter((route) =>
      route && route.connectionId === connectionId && route.targetProfile === 'default'
    )
    const direct = matches.filter((route) => route.profile === 'default')
    const controller =
      direct.length === 1
        ? direct[0]
        : direct.length === 0 && matches.length === 1
          ? matches[0]
          : null
    controllerRouteRef.current = controller
    sourceConnectionRef.current = connectionId
    // Index routes by profile name so runToggle can route to the target
    // profile's own route instead of the hardcoded 'default' controller route.
    routesByProfileRef.current = new Map()
    for (const r of (routes || [])) {
      if (r && typeof r.profile === 'string') {
        routesByProfileRef.current.set(r.profile, r)
      }
    }
    controllerRouteErrorRef.current = controller
      ? ''
      : `No unique default lifecycle controller on connection ${connectionId}`
    // In a multiplexed setup the desktop host may report `name: 'default'` for every
    // served profile (the connection rides the default controller). Derive the real
    // profile name from the profile's path (which is unique per profile) so the roster
    // keeps distinct, server-addressable ids instead of collapsing to 'default'.
    const profileNameFromPath = (p) => {
      const path = String((p && p.path) || '')
      const m = path.match(/[\\\\/]profiles[\\\\/]+([^\\\\/]+)[\\\\/]*$/i)
      if (m && m[1]) return m[1]
      return 'default'
    }
    const _rosterResult = result.profiles
      .map((p) => {
        if (!p) return null
        const realName =
          (typeof p.name === 'string' && p.name && p.name !== 'default')
            ? p.name
            : profileNameFromPath(p)
        if (!/^[a-z0-9][a-z0-9_-]*$/.test(realName)) return null
        return { id: realName, displayName: p.display_name || realName, model: p.model || '', provider: p.provider || '', hasAvatar: Boolean(p.has_avatar) }
      })
      .filter(Boolean)
    // STAGE 2: roster result
    try {
      // roster loaded
    } catch (e) {}
    return _rosterResult
  }
  const toggleQueueRef = useRef([])
  const queueWorkerRef = useRef(false)
  const animWaitersRef = useRef(new Map())
  const refreshStatus = async () => {
    let roster = []
    try { roster = await loadSdkRoster() } catch (e) {
      const reason = (e && e.message) ? String(e.message) : String(e)
      if (rosterErrorRef.current !== reason) {
        rosterErrorRef.current = reason
        host.notify({ kind: 'warning', message: `parking: profile roster unavailable — ${reason}` })
      }
      if (gwRef.current && gwRef.current.globalMetrics) {
        gwRef.current = { ...gwRef.current, globalMetrics: {
          ...gwRef.current.globalMetrics,
          staleAt: gwRef.current.globalMetrics.staleAt || nowSec(),
        } }
      }
      return null
    }
    rosterErrorRef.current = ''
    if (!aliveRef.current) return null
    let snapshots = {}
    let lifecycleStatusError = ''
    const route = controllerRouteRef.current
    if (!route || typeof host.requestProfile !== 'function') {
      lifecycleStatusError = controllerRouteErrorRef.current || 'Lifecycle controller unavailable'
    } else {
      try {
        const response = await host.requestProfile(
          route,
          'plugin.agent-parking.lifecycle.status',
          { profiles: roster.map((p) => p.id) },
          20000,
          { spawnPriority: 'background' }
        )
        if (response && response.ok === true && response.profiles && typeof response.profiles === 'object') {
          snapshots = response.profiles
        } else {
          lifecycleStatusError = (response && (response.error || response.code)) || 'Lifecycle status returned no profile states'
        }
      } catch (e) {
        lifecycleStatusError = (e && e.message) ? String(e.message) : String(e)
      }
    }
    if (lifecycleStatusError) {
      if (statusErrorRef.current !== lifecycleStatusError) {
        statusErrorRef.current = lifecycleStatusError
        host.notify({ kind: 'warning', message: `parking: lifecycle status unavailable — ${lifecycleStatusError}` })
      }
    } else statusErrorRef.current = ''
    const st = await park_rest('/status')
    // Merge lifecycle snapshots into gwRef so per-profile data (gates, cron,
    // cronJobs, parked/served) is available for all authorized profiles.
    // REST /status is scoped to the default backend only and must not
    // overwrite the fleet roster.
    const prevGw = gwRef.current || {}
    const prevProfiles = (prevGw.profiles && typeof prevGw.profiles === 'object') ? prevGw.profiles : {}
    const mergedProfiles = { ...prevProfiles }
    for (const [pid, snap] of Object.entries(snapshots || {})) {
      const s = snap || {}
      mergedProfiles[pid] = {
        ...(mergedProfiles[pid] || {}),
        parked: s.parked === true,
        served: s.served === true,
        state: s.state || 'unknown',
        mode: s.mode || 'unknown',
        lastActive: Number.isFinite(s.lastActive) ? s.lastActive : (mergedProfiles[pid] && mergedProfiles[pid].lastActive),
        cron: Array.isArray(s.cron) ? s.cron : (mergedProfiles[pid] && mergedProfiles[pid].cron) || [],
        cronJobs: Number.isFinite(s.cronJobs) ? s.cronJobs : (mergedProfiles[pid] && mergedProfiles[pid].cronJobs) || 0,
        gates: Array.isArray(s.gates) ? s.gates : (mergedProfiles[pid] && mergedProfiles[pid].gates) || [],
        authorized: s.authorized === true,
        rssMB: Number.isFinite(s.rssMB) ? s.rssMB : (mergedProfiles[pid] && mergedProfiles[pid].rssMB),
      }
    }
    const nextGw = { ...prevGw, profiles: mergedProfiles }
    // Keep the last gateway-wide memory sample on transport failures and mark
    // that sample stale; a successful /status call refreshes it.
    if (st && st.ok === true) {
      nextGw.globalMetrics = { ...st, staleAt: null }
    } else if (prevGw.globalMetrics) {
      nextGw.globalMetrics = { ...prevGw.globalMetrics, staleAt: prevGw.globalMetrics.staleAt || nowSec() }
    }
    gwRef.current = nextGw
    const local = st && st.profiles ? (st.profiles[currentProfile] || {}) : {}
    setSlots((prev) => {
      const byId = new Map(prev.map((s) => [s.id, s]))
      return roster.map((row) => {
        const p = snapshots[row.id] || {}
        const hasSnapshot = Object.prototype.hasOwnProperty.call(snapshots, row.id)
        const localProfile = st && st.profiles ? st.profiles[row.id] : null
        const localState = localProfile
          ? (localProfile.parked ? 'parked' : (localProfile.served ? 'active' : 'unknown'))
          : 'unknown'
        const statusError = p.error || (p.authorized === false
          ? 'Fleet access is disabled or this profile is not in the default controller allow-list'
          : (!hasSnapshot ? lifecycleStatusError : null))
        const old = byId.get(row.id)
        const busy = pendingRef.current.has(row.id) || animsRef.current.has(row.id)
        const lastValue = Number.isFinite(p.lastActive) ? p.lastActive : (localProfile && localProfile.lastActive)
        const lastActive = Number.isFinite(lastValue) && lastValue > 0 ? Math.floor(lastValue) : null
        return { ...(old || {}), id: row.id, displayName: row.displayName,
          state: busy && old ? old.state : (p.state === 'active' || p.state === 'parked' ? p.state : localState),
          mode: p.mode || (localProfile && localProfile.mode) || 'unknown', autoStart: false,
          rssMB: row.id === currentProfile ? (local.rssMB || 0) : 0,
          lastActive, hasAvatar: row.hasAvatar,
          cron: Array.isArray(p.cron) ? p.cron : ((localProfile && localProfile.cron) || []),
          cronJobs: Number.isFinite(p.cronJobs) ? p.cronJobs : ((localProfile && localProfile.cronJobs) || 0),
          authorized: p.authorized === true || Boolean(localProfile),
          statusError: typeof statusError === 'string' ? statusError : null }
      })
    })
    return st
  }
  useEffect(() => {
    refreshStatus()
    const iv = setInterval(refreshStatus, 15000)
    return () => clearInterval(iv)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Park/wake queue: clicks ENQUEUE instead of being dropped while a
  // REST call (up to ~45s) or animation is in flight. One worker runs
  // strictly sequentially: native lifecycle via the backend
  // (hermes -p <profile> gateway stop/start) -> drive animation ->
  // finalize -> next. A second click on a still-QUEUED id cancels it
  // (park+unpark pair nets to zero); a click on the RUNNING id queues
  // its inverse, resolved from fresh state when dequeued.
  const runToggle = async (id) => {
    if (id === 'default') {
      host.notify({ kind: 'warning', message: 'parking: the default profile cannot be parked or woken' })
      return
    }
    const slot = slotsRef.current.find((s) => s.id === id)
    if (!slot || slot.placeholder) return
    if (gwDown || slot.health === 'down') {
      host.notify({ kind: 'warning', message: `parking: ${id} unavailable — backend down` })
      return
    }
    if (slot.state !== 'active' && slot.state !== 'parked') {
      host.notify({ kind: 'warning', message: `parking: ${id} is not controllable — ${slot.statusError || 'state is unknown; refusing lifecycle action'}` })
      refreshStatus()
      return
    }
    const leaving = slot.state === 'active'
    const force = forceRef.current.get(id) === true
    forceRef.current.delete(id)
    const mode = modeRef.current.get(id) || 'manual'
    modeRef.current.delete(id)
    // Route through the default controller's own route (the RPC handler is
    // registered in the default profile's plugin). The operation target is
    // passed as target_profile so Hermes's routing layer cannot overwrite it.
    const route = controllerRouteRef.current
    if (!route || typeof host.requestProfile !== 'function') {
      host.notify({ kind: 'warning', message: `parking: lifecycle controller unavailable — ${id} was not changed` })
      return
    }
    let res = null
    try {
      res = await host.requestProfile(route, 'plugin.agent-parking.lifecycle.submit',
        { action: leaving ? 'park' : 'wake', target_profile: id, interrupt: force, mode },
        75000, { spawnPriority: 'foreground' })
    } catch (e) {
      res = { ok: false, error: (e && e.message) ? String(e.message) : String(e) }
    }
    if (!aliveRef.current) return
    if (res?.ok !== true || res?.verified !== true) {
      const why = res?.error || res?.code || 'target state was not verified'
      host.notify({ kind: 'warning', message: `parking: ${leaving ? 'park' : 'wake'} ${id} failed — ${why}` })
      refreshStatus()
      return
    }
    const phase = leaving ? 'leaving' : 'arriving'
    const dur = leaving ? LEAVE_MS : ARRIVE_MS
    const landed = new Promise((resolve) => animWaitersRef.current.set(id, resolve))
    animsRef.current.set(id, { phase, t0: performance.now(), dur, delay: 0 })
    await Promise.race([landed, sleep(dur + 2500)])
    animWaitersRef.current.delete(id)
    if (!aliveRef.current) return
    later(refreshStatus, 500)
  }

  const pumpQueue = async () => {
    if (!aliveRef.current) return
    if (queueWorkerRef.current) return
    queueWorkerRef.current = true
    try {
      while (aliveRef.current && toggleQueueRef.current.length) {
        const id = toggleQueueRef.current.shift()
        try {
          await runToggle(id)
        } catch (e) {
          /* runToggle notifies on its own failures; a throw must never stall the queue */
        }
        if (!toggleQueueRef.current.includes(id)) pendingRef.current.delete(id)
      }
    } finally {
      queueWorkerRef.current = false
    }
  }

  const startToggle = (id, opts) => {
    if (!aliveRef.current) return
    const slot = slotsRef.current.find((s) => s.id === id)
    if (!slot || slot.placeholder) return
    if (gwDown || slot.health === 'down') {
      host.notify({ kind: 'warning', message: `parking: ${id} unavailable — backend down, operation blocked` })
      return
    }
    if (typeof host.requestProfile !== 'function' || !controllerRouteRef.current) {
      host.notify({ kind: 'warning', message: `parking: source-qualified lifecycle controller unavailable — ${id} was not changed` })
      return
    }
    if (slot.state !== 'active' && slot.state !== 'parked') {
      host.notify({ kind: 'warning', message: `parking: ${id} is not controllable — ${slot.statusError || 'state is unknown; refusing lifecycle action'}` })
      return
    }
    const q = toggleQueueRef.current
    const qi = q.indexOf(id)
    if (qi >= 0) {
      // still waiting (not running): second click cancels the pair
      q.splice(qi, 1)
      pendingRef.current.delete(id)
      forceRef.current.delete(id)
      modeRef.current.delete(id)
      return
    }
    if (opts && opts.interrupt) forceRef.current.set(id, true)
    if (opts && opts.mode) modeRef.current.set(id, opts.mode)
    q.push(id)
    pendingRef.current.add(id)
    pumpQueue()
  }

  const parkIdle = () => {
    const now = nowSec()
    const candidates = slotsRef.current.filter((slot) => slot && !slot.placeholder && slot.id !== 'default' &&
      slot.state === 'active' && Number.isFinite(slot.lastActive) && now - slot.lastActive > 24 * 60 * 60 &&
      !pendingRef.current.has(slot.id))
    if (!candidates.length) {
      host.notify({ kind: 'info', message: 'parking: no profiles have a verified idle age greater than 24 hours' })
      return
    }
    for (const slot of candidates) startToggle(slot.id, { mode: 'bulk_idle' })
    host.notify({ kind: 'info', message: `parking: queued ${candidates.length} verified idle profile(s); the server will recheck each age before stopping` })
  }

  const openFleetAccess = async () => {
    if (typeof host.requestProfile !== 'function') {
      host.notify({ kind: 'warning', message: 'parking: fleet controller unavailable' })
      return
    }
    const route = controllerRouteRef.current
    if (!route) {
      host.notify({ kind: 'warning', message: 'parking: fleet controller route not resolved — install Agent Parking in the default profile first' })
      setFleetAccess(null)
      setFleetError('fleet controller route not resolved (install in default)')
      return
    }
    setFleetError('')
    setFleetSaving(false)
    try {
      const res = await host.requestProfile(route, 'plugin.agent-parking.fleet.access.get', {}, 15000)
      if (res && res.ok) {
        const p = res.permissions
        setFleetAccess({
          permissions: p,
          roster: res.roster,
          controller: res.controller,
          draft: {
            view: new Set(p.view_profiles || []),
            control: new Set(p.control_profiles || []),
            futureView: !!p.include_future_view,
            futureControl: !!p.include_future_control,
          },
        })
      } else {
        setFleetAccess(null)
        setFleetError(res && res.error ? String(res.error) : (res && res.code ? String(res.code) : 'fleet access read failed'))
      }
    } catch (e) {
      setFleetAccess(null)
      setFleetError(String((e && (e.message || e)) || 'fleet access read failed').slice(0, 200))
    }
  }

  const saveFleetAccess = async () => {
    if (!fleetAccess || fleetSaving) return
    setFleetSaving(true)
    setFleetError('')
    try {
      const res = await host.requestProfile(controllerRouteRef.current,
        'plugin.agent-parking.fleet.access.set',
        { enabled: true, view_profiles: Array.from(fleetAccess.draft.view), control_profiles: Array.from(fleetAccess.draft.control),
          include_future_view: fleetAccess.draft.futureView, include_future_control: fleetAccess.draft.futureControl },
        15000)
      if (res && res.ok) {
        const p = res.permissions
        setFleetAccess({
          permissions: p,
          roster: fleetAccess.roster,
          controller: fleetAccess.controller,
          draft: {
            view: new Set(p.view_profiles || []),
            control: new Set(p.control_profiles || []),
            futureView: !!p.include_future_view,
            futureControl: !!p.include_future_control,
          },
        })
        host.notify({ kind: 'info', message: 'parking: fleet permissions saved' })
        refreshStatus()
      } else {
        setFleetError(res && (res.error || res.code) ? String(res.error || res.code) : 'fleet access save failed')
      }
    } catch (e) {
      setFleetError(String((e && (e.message || e)) || 'fleet access save failed').slice(0, 200))
    } finally {
      setFleetSaving(false)
    }
  }

  const chatNew = (id) => {
    const s0 = slotsRef.current.find((s) => s.id === id)
    if (gwDown || (s0 && s0.health === 'down')) {
      host.notify({ kind: 'warning', message: `parking: ${id} unavailable — backend down, operation blocked` })
      return
    }
    try {
      if (host && typeof host.newChat === 'function') {
        host.newChat(id)
        return
      }
    } catch (e) {
      /* fall through to notify */
    }
    host.notify({ kind: 'info', message: `parking: new chat for ${id} (host.newChat unavailable)` })
  }

  const chatLast = async (id) => {
    host.notify({ kind: 'info', message: `parking: session access removed (no session API)` })
  }

  const handleClick = (x, y) => {
      try {
      const hits = hitRef.current
      if (!hits) return
    const inRect = (r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h
    // drive mode: the only live chrome is the exit arrow (top-right)
    if (driveRef.current.active) {
          if (hits.driveExit && inRect(hits.driveExit)) {
      haptic('tap')
      driveRef.current.active = false
      drawDrive.cameraFocused = false
      clearDriveKeys()
      try { ctx_storage_set_key(DRIVE_MODE_STORAGE_KEY, false) } catch (e) { parkErr('drive mode storage set threw:', e && e.stack ? e.stack : String(e)) }
      }
      return
    }
    // popup open: panel clicks act (or swallow), outside click closes it
    if (popupRef.current) {
          const popup = popupRef.current
      const insidePopup = hits.popup && inRect(hits.popup)

      popupRef.current = null

      if (insidePopup) {
        const btn = hits.popup.btns.find((b) => inRect(b))
        haptic('tap')
        if (btn) {
          const id = popup.slot ? popup.slot.id : popup.id
          if (btn.id === 'toggle') startToggle(id)
          else if (btn.id === 'new') chatNew(id)
          else if (btn.id === 'force') startToggle(id, { interrupt: true })
        }
      }

      // Outside click only dismisses the popup.
      // Never forward the same click to underlying controls.
      return
    }
    // (the power icon was removed with the lighting pass: park/wake now
    // targets the column / car / disc below)
    // car / empty-disc click → popup anchored at the click point
    for (const [id, rect] of hits.cars || []) {
      if (inRect(rect)) {
        haptic('tap')
        const displayed = slotsRef.current.find((slot) => slot.id === id)
        popupRef.current = displayed ? { id, slot: { ...displayed }, x, y } : { id, x, y }
        tipStartRef.current = performance.now()
        return
      }
    }
    for (const [id, rect] of hits.cols) {
      if (inRect(rect)) {
        haptic('tap')
        startToggle(id)
        return
      }
    }
    let buttonHit = false
        for (const b of hits.buttons) {
          if (inRect(b.rect)) {
            buttonHit = true
            haptic('tap')
            if (b.id === 'drivePalette') {
              setDrivePalette((prev) => (prev === 'gold' ? 'profile' : 'gold'))
              host.notify({
                kind: 'info',
                message: driveRef.current.palette === 'gold' ? 'parking: drive palette = profile paint' : 'parking: drive palette = art-deco gold',
              })
            } else if (b.id === 'drive') {
              clearDriveKeys()
              // Every Drive entry starts from the same world-space start point.
              drawDrive.motionState = createDriveMotionState()
              drawDrive.suspensionState = createSuspensionState()
              drawDrive.latTarget = DRIVE_LAT_START
              drawDrive.latCurrent = DRIVE_LAT_START
              drawDrive.lastTs = performance.now()
              drawDrive.speedPhase = 0
              drawDrive.speedN = 1.15
              drawDrive.cameraDolly = 0
              drawDrive.cameraErrorLimit = 0.035
              drawDrive.cameraNeedsInitialFit = true
              drawDrive.cameraYaw = -0.12
              drawDrive.cameraPitch = 0.18
              if (drawDrive.shotState) resetShotDirector(drawDrive.shotState)
              drawDrive.shotMode = SHOT_MODE_FOLLOW
              drawDrive.cameraFocused = false
              driveRef.current.active = true
              driveRef.current.enteredAt = performance.now()
              popupRef.current = null
              try { 
    ctx_storage_set_key(DRIVE_MODE_STORAGE_KEY, true)
    console.log('[agent-parking] drive-mode storage set: true')
  } catch (e) { parkErr('drive mode storage set threw:', e && e.stack ? e.stack : String(e)) }
              // Give the scene focus so keyboard commands reach the drive controls.
              const cv = canvasRef.current
              if (cv) { cv.focus({ preventScroll: true }); drawDrive.cameraFocused = true }
            } else if (b.id === 'zoo') {
              try {
                const z = crittersRef.current
                const was = z.on
                z.on = !z.on
                if (!z.on) z.active = null
                else z.spawnIn = 0.5
                try { ctx_storage_set_key(ZOO_STORAGE_KEY, z.on) } catch (e) { parkErr('zoo storage set threw:', e && e.stack ? e.stack : String(e)) }
                host.notify({ kind: 'info', message: `parking: zoo ${z.on ? 'on — critters strolling' : 'off — lot cleared'}` })
              } catch (e) { parkErr('toggleZoo THREW:', e && e.stack ? e.stack : String(e)) }
            } else if (b.id === 'fx') {
              try {
                const was = effectsRef.current.on
                effectsRef.current.on = !effectsRef.current.on
                try { ctx_storage_set_key(EFFECTS_STORAGE_KEY, effectsRef.current.on) } catch (e) { parkErr('fx storage set threw:', e && e.stack ? e.stack : String(e)) }
                host.notify({ kind: 'info', message: `parking: effects ${effectsRef.current.on ? 'on' : 'off'}` })
              } catch (e) { parkErr('toggleEffects THREW:', e && e.stack ? e.stack : String(e)) }
            } else if (b.id === 'reload') {
              try {
                invalidateVisualCaches()
                refreshStatus()
                host.notify({ kind: 'info', message: 'parking: visual caches + app avatar sources reloaded — icons re-read from disk, render kept' })
              } catch (e) { parkErr('reload visual caches THREW:', e && e.stack ? e.stack : String(e)) }
            } else if (b.id === 'parkIdle') {
              parkIdle()
            } else if (b.id === 'compact') {
              compactRef.current.on = !compactRef.current.on
              try {
                ctx_storage_set_key(COMPACT_STORAGE_KEY, compactRef.current.on)
              } catch (e) {
                parkErr('compact storage failed:', e)
              }
              if (compactRef.current.on) {
                popupRef.current = null
              }
              host.notify({ kind: 'info', message: `parking: compact mode ${compactRef.current.on ? 'on (lot hidden)' : 'off (full lot)'}` })
            } else if (b.id === 'fleet') {
              openFleetAccess()
            }
            return
          }
        }
        } catch (e) {
          parkErr('CLICK THREW:', e && e.stack ? e.stack : String(e))
        }
      }

  useEffect(() => {
    const canvas = canvasRef.current
    const cv = canvas
    if (!canvas || !canvas.getContext) return undefined
    const ctx = canvas.getContext('2d')
    if (!ctx) return undefined
    const dpr = Math.min(2, (typeof devicePixelRatio !== 'undefined' ? devicePixelRatio : 1) || 1)
    let theme = resolveTheme(canvas)
    const hits = { cols: new Map(), buttons: [], cars: new Map(), popup: null, plates: new Map(), gates: new Map(), crons: new Map() }
    hitRef.current = hits
    // overall lot hint (the native title tooltip) — shown over EMPTY space
    // only; specific targets get their own info and suppress it (per-frame)
    const LOT_TITLE = 'AGENT PARKING · click a fuel column to park / wake a profile (wheel pans) · DRIVE button opens the drive scene'

    const draw = (tNow) => {
      const box = canvas.getBoundingClientRect()
      const W = Math.max(1, box.width)
      const H = compactRef.current && compactRef.current.on ? 26 : Math.max(1, box.height)
      const bw = Math.round(W * dpr)
      const bh = Math.round(H * dpr)
      if (compactRef.current && compactRef.current.on) { canvas.style.height = '26px'; canvas.style.minHeight = '26px' } else { canvas.style.height = '100%'; canvas.style.minHeight = '' }
      if (canvas.width !== bw) canvas.width = bw
      if (canvas.height !== bh) canvas.height = bh
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-over'
      ctx.clearRect(0, 0, W, H)
      const prevHover = hoverRef.current
      hoverRef.current = null
      // park event: a visible age plate whose slot just parked
      // detaches and rolls off screen
      for (const s of slotsRef.current) {
        const show = !s.placeholder && s.state === 'active' && (s.lastActive || 0) > 0
        if (!show && hits.plates && hits.plates.has(s.id) && !fallsRef.current.has(s.id)) {
          const pp = hits.plates.get(s.id)
          fallsRef.current.set(s.id, { t0: tNow, x: pp.x, y: pp.y, rot: -0.06, dir: hashFor(s.id) % 2 ? 1 : -1, txt: pp.txt || fmtAge(Math.max(0, nowSec() - (s.lastActive || nowSec()))) })
          hits.plates.delete(s.id)
        }
      }
      for (const [id, f] of Array.from(fallsRef.current.entries())) {
        if (tNow - f.t0 > 850) fallsRef.current.delete(id)
      }
      if (driveRef.current.active) {
        const er = driveExitRect(W)
        const m = mouseRef.current
        const hov = !!(m && m.x >= er.x && m.x <= er.x + er.w && m.y >= er.y && m.y <= er.y + er.h)
        drawDrive(ctx, W, H, theme, tNow, { palette: driveRef.current.palette, profileId: currentProfileRef.current, enteredAt: driveRef.current.enteredAt, hoverExit: hov }, hits)
        return
      }
      const zoo = crittersRef.current
      const creatures = zoo && zoo.on && zoo.active ? [zoo.active] : []
      // bay-side hover targets (gate row / cron mark) registered last frame
      let tip = null
      const m2 = mouseRef.current
      if (m2 && (hits.gates || hits.crons)) {
        for (const kind of ['gates', 'crons']) {
          const map = hits[kind]
          if (!map || !map.size) continue
          for (const [slotId, r] of map) {
            if (m2.x >= r.x && m2.x <= r.x + r.w && m2.y >= r.y && m2.y <= r.y + r.h) {
              tip = { kind, slotId, x: r.x, y: r.y, w: r.w, h: r.h }
              break
            }
          }
          if (tip) break
        }
      }
      // Restart the tooltip pagination whenever a NEW target is hovered, so
      // the first page (most recent jobs) is shown immediately instead of a
      // random auto-rotation page based on wall-clock time.
      const tipKey = tip ? (tip.kind + ':' + tip.slotId) : null
      if (tipKey && tipKey !== lastTipRef.current) {
        tipStartRef.current = tNow
      }
      lastTipRef.current = tipKey
      // specific targets (icon rows, columns, cars, buttons, popup) own
      // their hover info — suppress the overall hint over them
      const cv = canvasRef.current
      if (cv) {
        const inR = (r) => !!(m2 && r && m2.x >= r.x && m2.x <= r.x + r.w && m2.y >= r.y && m2.y <= r.y + r.h)
        let over = !!tip || !!hoverRef.current || driveRef.current.active
        if (!over) {
          for (const map of [hits.cols, hits.cars, hits.gates, hits.crons]) {
            if (over) break
            if (!map || !map.size) continue
            for (const r of map.values()) if (inR(r)) { over = true; break }
          }
          if (!over && inR(hits.popup)) over = true
        }
        let btnLabel = ''
        if (!over) for (const b of hits.buttons) if (b && inR(b.rect)) { over = true; btnLabel = b.label || ''; break }
        cv.title = over ? btnLabel : LOT_TITLE
      }
      maxScrollRef.current = drawParking(ctx, W, H, slotsRef.current, scrollRef.current, theme, tNow, animsRef.current, hits, creatures, fadesRef.current, popupRef.current, prevHover, gwDown, fallsRef.current, { palette: driveRef.current.palette, profileId: currentProfileRef.current }, gwRef.current ? { ...gwRef.current, pendingIds: pendingRef.current } : null, zoo, tip, tipStartRef.current, effectsRef.current.on, compactRef.current.on)
      // Hover detection runs AFTER drawParking so it uses freshly rebuilt
      // hit targets (fixes laggy hover during pane resize).
      hoverRef.current = null
      if (mouseRef.current) {
        const m = mouseRef.current
        if (popupRef.current && hits.popup) {
          for (const b of hits.popup.btns) {
            if (m.x >= b.x && m.x <= b.x + b.w && m.y >= b.y && m.y <= b.y + b.h) { hoverRef.current = b.id; break }
          }
        }
        if (!hoverRef.current && hits.buttons) {
          for (const b of hits.buttons) {
            if (m.x >= b.rect.x && m.x <= b.rect.x + b.rect.w && m.y >= b.rect.y && m.y <= b.rect.y + b.h) { hoverRef.current = b.id; break }
          }
        }
      }
      // pointer cursor over clickable toolbar buttons (and popup buttons)
      if (cv && !driveRef.current.active && m2) {
        let cur = 'default'
        for (const b of hits.buttons) {
          const r = b.rect
          if (m2.x >= r.x && m2.x <= r.x + r.w && m2.y >= r.y && m2.y <= r.y + r.h) { cur = 'pointer'; break }
        }
        if (cur === 'default' && hits.popup) {
          for (const b of hits.popup.btns) if (m2.x >= b.x && m2.x <= b.x + b.w && m2.y >= b.y && m2.y <= b.y + b.h) { cur = 'pointer'; break }
        }
        cv.style.cursor = cur
      } else if (cv) {
        cv.style.cursor = 'default'
      }
    }

    const finalize = (tNow) => {
      const anims = animsRef.current
      for (const [id, a] of Array.from(anims.entries())) {
        if (tNow - a.t0 - (a.delay || 0) >= a.dur) {
          anims.delete(id)
          // crossfade disc glyph + column alpha instead of popping state
          fadesRef.current.set(id, {
            t0: tNow,
            from: a.phase === 'leaving' ? 1 : 0.6,
            to: a.phase === 'leaving' ? 0.6 : 1,
          })
          setSlots((prev) =>
            prev.map((s) =>
              s.id === id
                ? a.phase === 'leaving'
                  ? { ...s, state: 'parked' }
                  : { ...s, state: 'active', lastActive: nowSec() }
                : s,
            ),
          )
          // release the toggle queue worker waiting on this landing
          const resolveAnim = animWaitersRef.current.get(id)
          if (resolveAnim) {
            animWaitersRef.current.delete(id)
            resolveAnim()
          }
        }
      }
      for (const [id, f] of Array.from(fadesRef.current.entries())) {
        if (tNow - f.t0 > 450) fadesRef.current.delete(id)
      }
    }

    const toggleZoo = () => {
          const z = crittersRef.current
          z.on = !z.on
      if (!z.on) z.active = null
      else z.spawnIn = 0.5
      try { ctx_storage_set_key(ZOO_STORAGE_KEY, z.on) } catch (e) { parkErr('zoo storage set threw:', e && e.stack ? e.stack : String(e)) }
            host.notify({ kind: 'info', message: `parking: zoo ${z.on ? 'on — critters strolling' : 'off — lot cleared'}` })
    }

    const toggleEffects = () => {
          effectsRef.current.on = !effectsRef.current.on
      try { ctx_storage_set_key(EFFECTS_STORAGE_KEY, effectsRef.current.on) } catch (e) { parkErr('fx storage set threw:', e && e.stack ? e.stack : String(e)) }
            host.notify({ kind: 'info', message: `parking: effects ${effectsRef.current.on ? 'on' : 'off'}` })
    }

    const updateCritters = (dt) => {
      const zoo = crittersRef.current
      if (!zoo || !zoo.on) {
        if (zoo) zoo.active = null
        return
      }
      const box = canvas.getBoundingClientRect()
      const W = Math.max(1, box.width)
      const geom = (hitRef.current && hitRef.current.geom) || { laneY: 100, lotY: 30, lotH: 140 }
      const loX = PAD + 16
      const hiX = Math.max(loX + 10, W - PAD - 16)
      if (!zoo.active) {
        // spawn timer: one critter at a time, entering from behind an edge
        zoo.spawnIn -= dt
        if (zoo.spawnIn > 0) return
        const spec = CRITTER_KINDS[zoo.seq % CRITTER_KINDS.length]
        zoo.seq += 1
        const fromLeft = zoo.seq % 2 === 0
        const roamW = Math.max(10, (hiX - loX - 60) * 0.5)
        zoo.active = {
          kind: spec.kind,
          fur: spec.fur,
          x: fromLeft ? loX - 24 : hiX + 24, // off-stage, behind the lot corner
          y: 0,
          dir: fromLeft ? 1 : -1,
          speed: spec.speed * (0.9 + Math.random() * 0.3),
          seed: (zoo.seq * 1.31) % 9,
          // roam briefly in-lot, then farewell-walk off the far edge
          tx: fromLeft ? loX + 30 + Math.random() * roamW : hiX - 30 - Math.random() * roamW,
          exitX: fromLeft ? hiX + 24 : loX - 24,
          farewell: false,
          state: 'walk',
          stateT: 0,
        }
        return
      }
      const c = zoo.active
      if (c.kind === 'bird') c.y = geom.laneY + Math.sin(performance.now() / 700 + c.seed) * 7
      else if (c.kind === 'cat') c.y = geom.lotY + 11
      else c.y = geom.lotY + geom.lotH - 11
      c.stateT -= dt
      if (c.state === 'walk') {
        const dx = c.tx - c.x
        c.dir = dx >= 0 ? 1 : -1
        c.x += c.dir * c.speed * dt
        if (Math.abs(dx) < 5) {
          if (c.farewell) {
            // left the lot — despawn, schedule the next entrance
            zoo.active = null
            zoo.spawnIn = 4 + Math.random() * 8
          } else {
            c.state = c.kind === 'bird' ? 'peck' : 'sit'
            c.stateT = 1.5 + Math.random() * 2
          }
        }
        // failsafe: never run past the off-stage spawn/exit margin
        if (c.x < loX - 28) c.x = loX - 28
        if (c.x > hiX + 28) c.x = hiX + 28
      } else if (c.state === 'sit') {
        if (c.stateT <= 0) {
          c.state = 'scratch'
          c.stateT = 1.2 + Math.random() * 1.4
        }
      } else {
        // scratch / peck done — farewell: walk off the far edge
        if (!c.farewell) {
          c.farewell = true
          c.tx = c.exitX
          c.state = 'walk'
          c.stateT = 0
        }
      }
    }

    let raf = 0
    let running = true
    let lastTs = 0
    const loop = (ts) => {
      if (!running) return
      raf = requestAnimationFrame(loop)
      try {
        finalize(ts)
        const dt = clamp((ts - lastTs) / 1000, 0, 0.1)
        lastTs = ts
        updateCritters(dt)
        draw(ts)
      } catch (e) {
        const msg = (e && e.stack) ? e.stack : String(e)
        try { if (cv) cv.title = msg.slice(0, 200) } catch (_) {}
      }
    }

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      theme = resolveTheme(canvas)
      draw(performance.now())
    }) : null
    if (ro) ro.observe(canvas)

    const onWheel = (e) => {
      e.preventDefault()
      if (driveRef.current.active) return
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      scrollRef.current = clamp(scrollRef.current + d, 0, maxScrollRef.current)
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })

    raf = requestAnimationFrame(loop)
    return () => {
      running = false
      cancelAnimationFrame(raf)
      if (ro) ro.disconnect()
      canvas.removeEventListener('wheel', onWheel)
    }
  }, [])

  return jsx('div', {
    style: { position: 'relative', width: '100%', height: '100%' },
    children: [
      jsx('canvas', {
        ref: canvasRef,
        tabIndex: 0,
        'aria-label': 'Agent parking lot',
        // native title tooltip is managed per-frame in the rAF loop
        // (shown over empty space only — see LOT_TITLE there)
        onClick: (e) => {
                const ox = e.nativeEvent.offsetX
                const oy = e.nativeEvent.offsetY
                handleClick(ox, oy)
              },
        onPointerDown: (e) => {
          const cv = canvasRef.current
          if (cv) { cv.focus({ preventScroll: true }); drawDrive.cameraFocused = true }
        },
        onPointerMove: (e) => {
          const ox = e.nativeEvent.offsetX
          const oy = e.nativeEvent.offsetY
          mouseRef.current = { x: ox, y: oy }
        },
        style: { position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block' },
      }),
      fleetAccess ? jsx('div', {
        style: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' },
        onClick: (e) => { if (e.target === e.currentTarget) setFleetAccess(null) },
        children: jsx('div', {
          style: { background: '#1a1a1a', color: '#eee', padding: '16px', borderRadius: '8px', maxWidth: '520px', width: '90%', maxHeight: '80vh', overflow: 'auto', fontFamily: 'monospace' },
          children: [
            jsx('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }, children: [
              jsx('h3', { style: { margin: 0 }, children: 'Fleet Access' }),
              jsx('button', { onClick: () => setFleetAccess(null), style: { background: 'transparent', color: '#eee', border: 'none', cursor: 'pointer', fontSize: '18px' }, children: '×' }),
            ]}),
            jsx('div', { style: { fontSize: '12px', marginBottom: '8px', color: '#aaa' }, children: 'Controller: default' }),
            (fleetAccess.roster || []).filter((p) => p !== 'default').map((p) => {
              const v = fleetAccess.draft.view.has(p)
              const c = fleetAccess.draft.control.has(p)
              return jsx('div', { key: p, style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 0', borderBottom: '1px solid #333' }, children: [
                jsx('span', { style: { flex: 1 }, children: p }),
                jsx('label', { children: [jsx('input', { type: 'checkbox', checked: v, onChange: () => {
                  const d = fleetAccess.draft
                  const nv = new Set(d.view)
                  if (nv.has(p)) nv.delete(p); else nv.add(p)
                  // Control implies View: if removing View, also remove Control
                  const nc = new Set(d.control)
                  if (!nv.has(p)) nc.delete(p)
                  setFleetAccess({ ...fleetAccess, draft: { ...d, view: nv, control: nc } })
                } }), ' View'] }),
                jsx('label', { children: [jsx('input', { type: 'checkbox', checked: c, onChange: () => {
                  const d = fleetAccess.draft
                  const nc = new Set(d.control)
                  if (nc.has(p)) nc.delete(p); else nc.add(p)
                  const nv = new Set(d.view)
                  nc.forEach((x) => nv.add(x))
                  setFleetAccess({ ...fleetAccess, draft: { ...d, view: nv, control: nc } })
                } }), ' Control'] }),
              ]})
            }),
            jsx('div', { style: { marginTop: '12px', display: 'flex', gap: '12px', fontSize: '12px' }, children: [
              jsx('label', { children: [jsx('input', { type: 'checkbox', checked: fleetAccess.draft.futureView, onChange: (e) => {
                const d = fleetAccess.draft
                setFleetAccess({ ...fleetAccess, draft: { ...d, futureView: e.target.checked } })
              } }), ' Future profiles get View'] }),
              jsx('label', { children: [jsx('input', { type: 'checkbox', checked: fleetAccess.draft.futureControl, onChange: (e) => {
                const d = fleetAccess.draft
                setFleetAccess({ ...fleetAccess, draft: { ...d, futureControl: e.target.checked } })
              } }), ' Future profiles get Control'] }),
            ]}),
            fleetError ? jsx('div', { style: { color: '#f88', marginTop: '8px', fontSize: '12px' }, children: fleetError }) : null,
            jsx('div', { style: { marginTop: '12px', display: 'flex', gap: '8px', justifyContent: 'flex-end' }, children: [
              jsx('button', { onClick: () => setFleetAccess(null), style: { padding: '6px 12px', cursor: 'pointer' }, children: 'Close' }),
              jsx('button', { onClick: saveFleetAccess, disabled: fleetSaving, style: { padding: '6px 12px', cursor: fleetSaving ? 'wait' : 'pointer', background: '#4a9', color: '#fff', border: 'none', borderRadius: '4px' }, children: fleetSaving ? 'Saving…' : 'Save' }),
            ]}),
          ],
        }),
      }) : null,
    ],
  })
}

// ctx.storage is bound in register() (module-level so the useState
// initializer + effect can reach it without prop drilling; same pattern
// as iiyh's module-level persistence handles).
let STORAGE = null
function ctx_storage_get() {
  return STORAGE ? STORAGE.get(STORAGE_KEY) : undefined
}
function ctx_storage_set(v) {
  if (STORAGE) STORAGE.set(STORAGE_KEY, v)
}
function ctx_storage_get_key(k) {
  return STORAGE ? STORAGE.get(k) : undefined
}
function ctx_storage_set_key(k, v) {
  if (STORAGE) STORAGE.set(k, v)
}

// ctx.rest is bound in register() alongside storage: it reaches this
// plugin's Python backend (dashboard/plugin_api.py) mounted
// at /api/plugins/agent-parking/. Null on older hosts -> park/wake
// refuse honestly (see startToggle) instead of faking a park.
let REST = null
async function park_rest(path, body) {
  if (!REST) return null
  // Park/wake now return an operation ID immediately. Keep submission and
  // operation polls short; only ordinary status reads use the longer budget.
  const opts = body
    ? { method: 'POST', body, timeoutMs: 10000 }
    : path.startsWith('/operations/') ? { timeoutMs: 10000 } : { timeoutMs: 30000 }
  try {
    const res = await REST(path, opts)
    const data = res && typeof res.json === 'function' ? await res.json() : res
    if (!data || typeof data !== 'object') return null
    // FastAPI error bodies ({detail: ...}) surface as a failed reply,
    // never as a status payload (which carries `profiles`).
    if (data.detail && !data.profiles && data.ok === undefined) {
      return { ok: false, error: typeof data.detail === 'string' ? data.detail : 'backend error' }
    }
    return data
  } catch (e) {
    // Surface the real transport error (timeout / 403 detail / bridge
    // unavailable) instead of collapsing it to a generic unreachable —
    // the pane's failure toast shows this text verbatim.
    return { ok: false, error: (e && e.message ? String(e.message) : String(e)).slice(0, 220) }
  }
}

export default {
  id: ID, // must match the folder name: desktop-plugins/agent-parking/
  name: 'Agent Parking',
  defaultEnabled: true,
  register(ctx) {
    STORAGE = ctx.storage || null
    REST = ctx && typeof ctx.rest === 'function' ? ctx.rest : null
    ctx.register({
      id: 'agent-parking',
      area: 'panes',
      title: 'Agent Parking',
      data: {
        placement: 'main',
        dock: { pane: 'workspace', pos: 'bottom' }, // strip under the conversation (iiyh owner slot)
        height: '188px',
      },
      render: () => jsx(ParkingPane, {}),
    })
  },
}

// harness/debug: expose the drive renderer so the standalone screenshot
// harnesses can bundle just the drive code (additive; deploy uses default export)
export { drawDrive };
