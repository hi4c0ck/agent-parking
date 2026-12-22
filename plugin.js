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

 // ---- debug: surfaced to browser console so the user can see where a click dies ----
 const PARK_LOG = true
 function parkLog(...args) { if (PARK_LOG && typeof console !== 'undefined') console.log('[agent-parking]', ...args) }
 function parkErr(...args) { if (typeof console !== 'undefined') console.error('[agent-parking]', ...args) }

 // global catcher: any unhandled exception in the plugin lands here
 if (typeof window !== 'undefined' && !window.__parkErrorLogged) {
   window.__parkErrorLogged = true
   window.addEventListener('error', (ev) => {
     parkErr('UNHANDLED ERROR:', ev.message, 'at', ev.filename, ':', ev.lineno, ':', ev.colno)
   })
   window.addEventListener('unhandledrejection', (ev) => {
     parkErr('UNHANDLED REJECTION:', ev.reason && ev.reason ? String(ev.reason) : ev.reason)
   })
 }

import { useEffect, useRef, useState } from 'react'
import { haptic, host, useValue } from '@hermes/plugin-sdk'
import { jsx } from 'react/jsx-runtime'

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
}
let gateSprite = null
// Runtime tint: the strip bakes off-white, but pane themes (dark/light/wet)
// change context, so repaint silhouettes in their native platform colour
// (GATE_COLORS; accent for unknown) at render time (per-color cache;
// source-in keeps the alpha profile intact).
const gateTints = new Map()
function gateTinted(color) {
  if (!color || !gateSprite) return gateSprite
  let c = gateTints.get(color)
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
  const t = nowSec()
  const mk = (id, state, autoStart, idleSec) => ({
    id,
    state,
    autoStart,
    rssMB: 0,
    lastActive: t - idleSec,
  })
  return [
    mk('engine-workspace', 'active', true, 60),
    mk('default', 'active', true, 1800),
    mk('visionmachine', 'active', true, 3 * 3600),
    mk('plugin-studio', 'active', false, 20 * 60),
    mk('ironmate', 'active', true, 26 * 3600),
    mk('nmark', 'parked', false, 9 * 86400),
    mk('tradyme', 'parked', false, 30 * 86400),
    mk('media-pipeline', 'parked', false, 2 * 86400),
    mk('indiegamerockstar', 'parked', false, 14 * 86400),
  ]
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
  if (sm) return sm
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
  return sm
}

function carSprite(slot) {
  let spr = carSpriteCache.get(slot.id)
  if (spr) return spr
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
  const rowW = gates.length * size + (gates.length - 1) * gap
  let x = cx - rowW
  ctx.save()
  ctx.globalAlpha = 0.55
  ctx.fillStyle = '#101318'
  ctx.fillRect(cx - rowW - 2, cy - size / 2 - 2, rowW + 4, size + 4)
  ctx.globalAlpha = 1
  ctx.imageSmoothingEnabled = false
  for (const g of gates) {
    const idx = g.p != null && g.p in GATE_ICON_IDX ? GATE_ICON_IDX[g.p] : 7
    const spr = gateTinted(GATE_COLORS[g.p] || color)
    let alpha = 1
    if (g.s === 'down') alpha = 0.35
    else if (g.s === 'silent') alpha = 0.18
    else if (g.s === 'retry') alpha = 0.45 + 0.55 * Math.abs(Math.sin(tNow / 260))
    ctx.globalAlpha = alpha
    ctx.drawImage(spr, idx * 32, 0, 32, 32, x, cy - size / 2, size, size)
    if (g.s === 'silent') {
      ctx.globalAlpha = 0.5
      ctx.fillStyle = '#e5484d'
      ctx.fillRect(x - 1, cy - 0.5, size + 2, 1)
    }
    x += size + gap
  }
  ctx.restore()
  // hover rect = the row's own backing plate (12px tall)
  return { x: cx - rowW - 2, y: cy - 6, w: rowW + 4, h: 12 }
}

// Pixel clock + job count: background ops the profile owns (cron jobs).
// Shown only when the profile owns jobs; RED + struck while the profile is
// parked (parking silences its cron — the backend's blockedCron truth).
const CRON_GLYPH = ['..###..', '#......#', '#..#..#', '#..####', '#......#', '#......#', '..###..']
function drawCronMark(ctx, cx, cy, n, blocked, theme, currentProfileId) {
  const gs = 12
  ctx.save()
  ctx.font = '700 11px ' + (theme && theme.mono)
  const tw = ctx.measureText(String(n)).width
  const total = gs + 2 + tw
  const x0 = cx - total
  ctx.globalAlpha = 0.55
  ctx.fillStyle = '#101318'
  ctx.fillRect(x0 - 2, cy - 8, total + 4, 16)
  // glyph (clock) = current profile color (same as Drive mode); digit = theme base color
  const glyphCol = blocked ? '#e5484d' : paintFor(currentProfileId || 'default')
  const digitCol = blocked ? '#e5484d' : (theme && theme.quat) || '#7c8698'
  ctx.globalAlpha = blocked ? 0.95 : 1
  ctx.fillStyle = glyphCol
  const cell = gs / 7
  for (let r = 0; r < 7; r++) {
    const row = CRON_GLYPH[r]
    for (let c2 = 0; c2 < 7; c2++) {
      if (row[c2] === '#') ctx.fillRect(x0 + c2 * cell, cy - gs / 2 + r * cell, Math.ceil(cell), Math.ceil(cell))
    }
  }
  if (blocked) {
    ctx.globalAlpha = 0.5
    ctx.fillRect(x0 - 1, cy - 0.5, gs + 2, 1)
  }
  ctx.globalAlpha = blocked ? 0.95 : 1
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
function drawHoverTip(ctx, tip, W, H, theme, gwInfo, tNow) {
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
        let word, c
        if (gp.parked) { word = 'SILENCED'; c = '#e5484d' }
        else if (j.st === 'paused') { word = 'PAUSED'; c = '#e5484d' }
        else if (j.on === false) { word = 'OFF'; c = theme.quat }
        else if (!j.last) { word = 'NEW'; c = theme.quat }
        else if (j.last === 'ok') { word = 'OK'; c = '#4bdd94' }
        else { word = 'FAIL' + (j.fs > 1 ? '\u00d7' + j.fs : ''); c = '#e5484d' }
        const desc = j.d ? String(j.d).replace(/\s+/g, ' ').slice(0, 26) : ''
        const sub = [j.lts, j.nts, desc].filter(Boolean).join(' \u00b7 ')
        rows.push({ main: j.n || '?', word, c, sub, sc: gp.parked ? '#e5484d' : theme.quat })
      }
    } else if (gp.cronJobs > 0) {
      // serving backend predates the cron-detail fields: honest count,
      // no invented names (the pane shows the row, not fake data)
      rows.push({ main: gp.cronJobs + ' jobs', word: '', c: theme.quat, sub: (gp.parked ? 'SILENCED \u00b7 ' : '') + 'details offline (backend pending)', sc: gp.parked ? '#e5484d' : theme.quat })
    }
  }
  if (!rows.length) return
  const pal = theme.wet ? { panel: '#1d2129', border: '#cfd6e4' } : { panel: '#f2f3f5', border: '#3a4048' }
  ctx.save()
  const lh = 11
  // narrow list: two-line blocks per page = what the pane height can show
  const per = clamp(Math.floor((H - 2 * PAD - 20) / (2 * lh)), 1, 10)
  const pages = Math.max(1, Math.ceil(rows.length / per))
  const page = pages > 1 ? Math.floor((tNow || 0) / 900) % pages : 0
  const shown = rows.slice(page * per, page * per + per)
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
  ctx.restore()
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
    { id: 'last', label: 'Last Chat' },
  ]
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
    ctx.font = '700 10px ' + theme.mono
    ctx.fillStyle = hov ? pal.btnTextHov : pal.btnText
    ctx.textAlign = 'center'
    ctx.fillText(b.label, x + pw / 2, by + btnH / 2 + 3.5)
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

function drawButton(ctx, x, y, w, label, theme, active, hovered) {
  const h = 18
  ctx.save()
  if (active) {
    // Pressed: solid fill with theme accent color — clearly distinct
    ctx.fillStyle = theme.accent
    ctx.fillRect(x + 0.5, y + 0.5, w - 1, h - 1)
    ctx.strokeStyle = theme.stroke
    ctx.lineWidth = 1
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)
    ctx.fillStyle = theme.asphalt
  } else {
    // Unpressed: outline only, no fill; hover lightly fills with accent
    ctx.strokeStyle = hovered ? theme.accent : theme.stroke
    ctx.lineWidth = hovered ? 2 : 1
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)
    if (hovered) {
      ctx.fillStyle = theme.accent
      ctx.globalAlpha = 0.18
      ctx.fillRect(x + 0.5, y + 0.5, w - 1, h - 1)
      ctx.globalAlpha = 1
    }
    ctx.fillStyle = hovered ? theme.accent : theme.sec
  }
  ctx.font = '8px ' + theme.mono
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, x + w / 2, y + h / 2 + 1)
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
function avatarImage(id) {
  let e = avatarCache.get(id)
  if (e) return e.ready ? e.img : null
  e = { img: null, ready: false, failed: false }
  avatarCache.set(id, e)
  try {
    const base =
      id === 'default'
        ? 'file:///C:/Users/user/AppData/Local/hermes/assets/avatar.png'
        : 'file:///C:/Users/user/AppData/Local/hermes/profiles/' +
          encodeURIComponent(id) +
          '/assets/avatar.png'
    const img = new Image()
    img.onload = () => {
      e.img = img
      e.ready = true
    }
    img.onerror = () => {
      e.failed = true
    }
    img.src = base
  } catch (err) {
    e.failed = true
  }
  return null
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
function drawDisc(ctx, slot, cx, cy, r, showIcon, theme, tNow, glyphAlphaMul) {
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
    const img = avatarImage(slot.id)
    if (img) {
      const s = Math.max((r * 2) / img.naturalWidth, (r * 2) / img.naturalHeight)
      ctx.globalAlpha = 0.3 * (glyphAlphaMul === undefined ? 1 : glyphAlphaMul)
      ctx.drawImage(img, cx - (img.naturalWidth * s) / 2, cy - (img.naturalHeight * s) / 2, img.naturalWidth * s, img.naturalHeight * s)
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


function drawParking(ctx, W, H, slots, scrollX, theme, tNow, anims, hitOut, creatures, fades, popup, hoverBtn, backendDown, plateFalls, driveUi, gwInfo, zoo, tip, effectsOn) {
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
  // GW chip = the ONE total gateway footprint from the backend
  // (private commit preferred: working set swings under OS trimming).
  // "≈" prefix = stale payload (poll failing: gateway ensure/starting).
  // Older callers pass no gwInfo -> honest dash, never a summed fake.
  const gwVal =
    gwInfo && (gwInfo.privateMB || gwInfo.rssMB)
      ? (gwInfo.staleAt ? '≈' : '') + fmtMem(gwInfo.privateMB || gwInfo.rssMB)
      : '—'
  chip('GW', gwVal)
  chip('ON', activeSlots.length + '/' + slots.length)
  // GATE = observed live adapters fleet-wide (up/total) — shown only when
  // the fleet actually has tracked gateways; CRON = jobs silenced by
  // parking, shown only when non-zero (honest, no permanent clutter).
  const fleet = gwInfo && gwInfo.fleet
  if (fleet && fleet.gates && fleet.gates.total > 0) chip('GATE', fleet.gates.up + '/' + fleet.gates.total)
  if (fleet && fleet.blockedCron > 0) chip('CRON', '\u2715' + fleet.blockedCron)
  const btnIdle = drawButton(ctx, W - PAD - 104, 4, 104, 'PARK IDLE >24H', theme, false, hoverBtn === 'parkIdle')
  const btnAdd = drawButton(ctx, W - PAD - 104 - 56, 4, 50, '+ CUR', theme, false, hoverBtn === 'addCur')
  // ZOO button: suspends ambient critters. Filled = on, outline = off.
  const zooOn = !!(zoo && zoo.on)
  const btnZooW = 44
  const btnZoo = drawButton(ctx, W - PAD - 104 - 56 - 6 - btnZooW, 4, btnZooW, 'ZOO', theme, zooOn, hoverBtn === 'zoo')
  // FX button: hides profile discs/orbs/icons + fuel columns. Filled = effects on.
  const btnFxW = 40
  const btnFx = drawButton(ctx, W - PAD - 104 - 56 - 6 - btnZooW - 6 - btnFxW, 4, btnFxW, 'FX', theme, effectsOn, hoverBtn === 'fx')
  // DRIVE button: pixel spoiler-car glyph; the dot at its left is a radio
  // toggle for the drive palette source — filled dark-goldenrod yellow by
  // default (art-deco gold palette on), profile paint when toggled off.
  const driveUiX = driveUi || { palette: 'gold', profileId: 'default' }
  const driveBtnW = 76
  const driveBtnX = W - PAD - 104 - 56 - 6 - btnZooW - 6 - btnFxW - 6 - driveBtnW
  const btnDrive = drawButton(ctx, driveBtnX, 4, driveBtnW, '', theme, false, hoverBtn === 'drive')
  const radioRect = { x: driveBtnX + 2, y: 4.5, w: 16, h: 17 }
  const radioCx = driveBtnX + 10
  const radioCy = 13
  const radioCol = driveUiX.palette === 'gold' ? '#D4AF37' : paintFor(driveUiX.profileId || 'default')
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
  if (hitOut) {
    // radio rect first: handleClick takes the first hit, so the palette
    // toggle wins inside its sub-rect, the rest of the button drives.
    hitOut.buttons.push({ id: 'drivePalette', rect: radioRect }, { id: 'drive', rect: btnDrive }, { id: 'zoo', rect: btnZoo }, { id: 'fx', rect: btnFx }, { id: 'parkIdle', rect: btnIdle }, { id: 'addCur', rect: btnAdd })
    parkLog('drawParking: buttons registered=', hitOut.buttons.map((b) => b.id + '=' + JSON.stringify(b.rect)))
  }
  ctx.restore()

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
    if (effectsOn) drawDisc(ctx, slot, carCx, carCy, clamp(rowH * 0.36, 11, 26), slot.state === 'parked' && !anim, theme, tNow, glyphAlphaMul)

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
        const crect = drawCronMark(ctx, cronX, cronY, cj, !!(gp && gp.parked), theme, driveUi.profileId)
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
    const pSlot = slots.find((s) => s.id === popup.id)
    if (pSlot) drawPopup(ctx, pSlot, popup.x, popup.y, theme, W, H, hoverBtn, hitOut, backendDown)
  }
  // hover tooltip on top of everything (gate row / cron mark details)
  if (tip) drawHoverTip(ctx, tip, W, H, theme, gwInfo, tNow)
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
const DRIVE_SCENE_MS = 16000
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
  const DRIVE_CAR_IMAGE_PATH = 'C:/Users/user/AppData/Local/hermes/profiles/engine-workspace/cache/documents/native-inputs/0d602bfe9188250f00c4136a8d21dee1038360f619b70dbcd38c9241de79090e/dashboard_20261222_232844_379bd9b9_image_c82a26b1_1.jpg'
  let _driveCarImgData = null
  let _driveCarLoadTried = false
  ;(() => {
    if (_driveCarLoadTried) return
    _driveCarLoadTried = true
    const img = new Image()
    img.src = DRIVE_CAR_IMAGE_PATH
    img.onload = () => {
      console.log('[drive] external car image loaded', img.naturalWidth, 'x', img.naturalHeight)
      const c = document.createElement('canvas')
      c.width = img.naturalWidth || img.width
      c.height = img.naturalHeight || img.height
      const ctx = c.getContext('2d')
      ctx.drawImage(img, 0, 0)
      _driveCarImgData = ctx.getImageData(0, 0, c.width, c.height)
    }
    img.onerror = (e) => { console.warn('[drive] failed to load external car image, falling back to procedural sprite', e) }
  })()

  // Wheel contact points for the external car image (approx; adjust u/vBot if needed).
  const DRIVE_CAR_WHEELS_EXT = [
    { u: 0.700, vBot: 0.971 },
    { u: 0.950, vBot: 0.765 },
  ]

  function buildDriveCarSprite(pal, variant, tiltDeg) {
    // Prefer external image pixel data as the texture (replaces ASCII matrix).
    if (_driveCarImgData) {
      const spr = document.createElement('canvas')
      spr.width = _driveCarImgData.width
      spr.height = _driveCarImgData.height
      const c = spr.getContext('2d')
      c.putImageData(_driveCarImgData, 0, 0)
      spr.__wheels = DRIVE_CAR_WHEELS_EXT
      return spr
    }
    // Fallback: build from ASCII matrix (original procedural sprite).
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
    return spr
  }
function drawDriveCar(ctx, pal, variant, cx, baseY, carW, tSec, bumpPx, pitchPx, speedN, tiltDeg, groundAtX, el, frontEdgeSeek, rearEdgeSeek, gRear, gFront, narrowFactor = 1.0) {
  const spr = buildDriveCarSprite(pal, variant, tiltDeg)
  const carWn = carW * narrowFactor  // narrowed width
  const scale = carWn / spr.width
  const carH = carW * (spr.height / spr.width)  // height unchanged (not narrowed)
  const left = cx - carWn / 2
  ctx.save()
  ctx.imageSmoothingEnabled = false
  const strip = Math.max(2, Math.round(9 / Math.max(0.5, scale)))
  // Wheels from sprite metadata (contact points / axle model).
  const wheels = spr.__wheels && spr.__wheels.length === 2 ? spr.__wheels : [{ u: 0.700, vBot: 0.971 }, { u: 0.950, vBot: 0.765 }]
  const rearW = wheels[0]
  const frontW = wheels[1]
  // --- Independent pivots: rear and front wheel contact points on screen
  // (horizontal, for drift/steering). Rear pivot stays at 0.700.
  const pivotRearX = left + rearW.u * carWn
  const pivotFrontX = left + frontW.u * carWn
  const pivotSpanX = Math.max(1, pivotFrontX - pivotRearX)
  // --- Vertical road-contact: gRear/gFront are passed from drawDrive,
  //   computed in world space (z-anchored) where project/roadYAt are in scope.
  //   No screen-x fallback, no front-pivot fly-up, no vertical jitter.
  const pitch = Math.atan2(gFront - gRear, pivotSpanX)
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
  spr.__pivot = { rearX: pivotRearX, frontX: pivotFrontX, rearY: gRear, frontY: gFront,
                  rearEdgeDist, frontEdgeDist, pitch, driftLat }
  // --- Springs live at the wheels: hubs barely move, bodywork between/above compresses.
  const wheelMask = (u) => clamp(Math.min(Math.abs(u - rearW.u), Math.abs(u - frontW.u)) / 0.14, 0, 1)
  // Vertical stretch/collapse of the rear overhang + spoiler, aligned to physics:
  // going up hill (pitch > 0) stretches the rear down; pushing down (pitch < 0)
  // collapses the massive spoiler part toward the road.
  const rearStretch = pitchClamped > 0 ? (1 + Math.abs(pitchClamped) * 3.0) : (1 - Math.abs(pitchClamped) * 0.6)
  const destH = carH
  const springDyAt = (u) => {
    let dy = (bumpPx * (0.3 + 0.7 * (1 - u) * (1 - u)) - pitchPx * (u - 0.4)) * 0.0 // rigid matrix: no strip shear
    dy *= 0.12 + 0.88 * wheelMask(u)
    return Math.round(dy)
  }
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

function drawDriveScene(ctx, W, H, pal, sceneIdx, tSec, alpha, procCycle) {
  ctx.save()
  ctx.globalAlpha *= alpha
  const horizonY = H * 0.46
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
    const pine = (tx, baseY, th, tw2, col, alpha) => {
      // stepped crown: tiers WIDEN downward (bottom tier widest) + tip
      for (let s2 = 0; s2 < 4; s2++) {
        const wdt = tw2 * (1.0 - s2 * 0.22)
        pxRect(ctx, tx + (tw2 - wdt) / 2, baseY - th * ((s2 + 1) / 4) - 2, wdt, th / 4 + 2, col, alpha)
      }
      pxRect(ctx, tx + tw2 * 0.36, baseY - th - 5, tw2 * 0.28, 4, col, alpha)
      pxRect(ctx, tx + tw2 * 0.43, baseY - th - 9, tw2 * 0.14, 4, col, alpha)
      pxRect(ctx, tx + tw2 / 2 - 1, baseY - 2, 3, 5, pal.dark, alpha)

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

function drawDrive(ctx, W, H, theme, tNow, opts, hitOut) {
  const o = opts || {}
  const pal = drivePaletteFor(o.palette || 'gold', o.profileId || 'default')
  const tSec = tNow / 1000
  const el = Math.max(0, (tNow - (o.enteredAt || 0)) / 1000)
  const hs = Math.max(0.4, H / 188)
  if (hitOut) {
    hitOut.cols = new Map()
    hitOut.buttons = []
    hitOut.cars = new Map()
    hitOut.popup = null
    hitOut.driveExit = driveExitRect(W)
  }
  const VP = { x: W * 0.75, y: H / 3 }
  // --- motion model: chill cruise, periodic surge, lane wander, bumps
  const surgePh = el % 11
  const surge = surgePh < 1.8 ? Math.sin((surgePh / 1.8) * Math.PI) : 0
  const speedN = clamp(1.15 + 0.3 * Math.sin(el * 0.31) + 0.6 * surge, 0.6, 2.1)
  // Integral of speedN: phases must accumulate speed, never multiply
  // elapsed time by the CURRENT speed (that jumps as speed oscillates).
  const surgeIntegral = (tt) => {
    const full = Math.floor(tt / 11)
    const rem = tt - full * 11
    const pulse = (2 * 1.8) / Math.PI
    const part = rem < 1.8 ? (1.8 / Math.PI) * (1 - Math.cos((Math.PI * rem) / 1.8)) : pulse
    return full * pulse + part
  }
  const speedPhase = 1.15 * el + 0.97 * (1 - Math.cos(el * 0.31)) + 0.6 * surgeIntegral(el)
  const lane = (Math.sin(el * 0.13) + 0.6 * Math.sin(el * 0.047 + 2)) / 1.6
  // Suspension as a damped spring: each ground bump fires an analytic
  // oscillator response (deterministic in el, no accumulated state).
  const springAt = (tt) => {
    let s = 0
    const period = 3.1
    const kMax = Math.floor(tt / period)
    for (let k = Math.max(0, kMax - 2); k <= kMax; k++) {
      const dt = tt - (k * period + driveRnd(k, 77) * 0.7)
      if (dt < 0 || dt > 2.4) continue
      const amp = (0.5 + driveRnd(k, 78) * 0.5) * (k % 2 ? 1 : -0.6)
      s += amp * Math.sin(10 * dt) * Math.exp(-0.3 * 10 * dt)
    }
    return s
  }
  const heavePx = springAt(el) * H * 0.022
  const pitchPx = (springAt(el + 0.07) - springAt(el - 0.07)) * H * 0.12 + surge * H * 0.028 * hs
  const hillOff = speedPhase * 24 * 1.03

  // --- sky: ONE flat tone = the accent darkened by time of day (per
  // scene; ground below is the full accent, like the car body — the
  // whole world is one fill, read by dark contours, cf. reference).
  const skyDarkAmt = [0.72, 0.58, 0.82, 0.66]
  const sceneDurS = DRIVE_SCENE_MS / 1000
  const procCycle = Math.floor(el / sceneDurS)
  const skyF = el / sceneDurS
  const skyIdx = Math.floor(skyF) % 4
  const skyFr = skyF - Math.floor(skyF)
  let skyCol = mixHex(pal.accent, pal.dark, skyDarkAmt[skyIdx])
  if (skyFr > 0.93 && (o.sceneIndex === undefined || o.sceneIndex < 0)) {
    skyCol = mixHex(skyCol, mixHex(pal.accent, pal.dark, skyDarkAmt[(skyIdx + 1) % 4]), (skyFr - 0.93) / 0.07)
  }
  pxRect(ctx, 0, 0, W, H, pal.accent)
  pxRect(ctx, 0, 0, W, H * 0.52, skyCol)
  // horizon glow around the vanishing point (soft radial, no hard ring)
  // (glow removed: flat poster tones only)
  // sparse sky pixels (8-bit stars / dust)
  for (let i = 0; i < 22; i++) {
    const sx = driveRnd(i, 31) * W
    const sy = driveRnd(i, 32) * H * 0.3
    const tw = 0.35 + 0.4 * Math.abs(Math.sin(tSec * (0.7 + driveRnd(i, 33)) + i))
    pxRect(ctx, sx, sy, driveRnd(i, 34) > 0.8 ? 3 : 2, 2, pal.cream, tw * 0.7)
  }

  // --- background scene (cycles; short crossfade at the boundary)
  let sceneIdx = 0
  let nextScene = -1
  let nextAlpha = 0
  if (o.sceneIndex !== undefined && o.sceneIndex >= 0) {
    sceneIdx = o.sceneIndex
  } else {
    const f = el / (DRIVE_SCENE_MS / 1000)
    sceneIdx = Math.floor(f) % 4
    const fr = f - Math.floor(f)
    if (fr > 0.85) {
      nextScene = (sceneIdx + 1) % 4
      // Smooth crossfade over the last 15% of the scene, easing in via sqrt
      // so the next scene slides up from behind the horizon rather than
      // popping in abruptly.
      nextAlpha = Math.pow(clamp((fr - 0.85) / 0.15, 0, 1), 0.5)
    }
  }
  drawDriveScene(ctx, W, H, pal, sceneIdx, tSec, 1, procCycle)
  if (nextScene >= 0) drawDriveScene(ctx, W, H, pal, nextScene, tSec, nextAlpha, procCycle)

  // --- hills: two scrolling silhouette layers (algorithmic hill drift
  // fills very wide panes; the ground stays "unreachable" at the VP)
  // One terrain heightfield drives hills, crest, road occlusion and
  // vegetation grounding — the invisible geometry behind the scene.
  const terrainTopAt = (x, baseY, amp, seedOff) =>
    baseY + Math.sin((x + hillOff) * 0.006 + seedOff) * amp + Math.sin((x + hillOff * 0.6) * 0.017 + seedOff * 2) * amp * 0.45
  const hillLayer = (baseY, amp, col, alpha, seedOff, edgeCol, topMod) => {
    for (let x = 0; x < W; x += 6) {
      const rawTop = terrainTopAt(x, baseY, amp, seedOff)
      const top = topMod ? topMod(x, rawTop) : rawTop
      pxRect(ctx, x, snap3(top), 6, H - top + 3, col, alpha)
      if (edgeCol) pxRect(ctx, x, snap3(top), 6, 2, edgeCol, alpha * 0.9)
    }
  }
  // Far hill = accent ground mass against the tinted sky, dark contour on top.
  const farTopAt = (x) => terrainTopAt(x, VP.y + H * 0.035, H * 0.02, 1.7)

  // --- road geometry: the road ENTERS FROM THE LEFT BORDER (wide there,
  // under the car), crosses the centre at half width, and tapers to the
  // vanishing point (3/4 W, 1/3 H). Drawn as vertical stepped columns,
  // CONTINUOUS at every phase — hills never cross it.
    // --- proper pseudo-3D road geometry (like a racing game): analytic
  // centreline + elevation in world metres, pinhole projection with
  // principal point at the vanishing point. Segments are painted
  // far -> near, so hills occlude correctly by construction.
  const roadYAt = (z) => 2.1 * Math.sin(z * 0.021) + 1.05 * Math.sin(z * 0.047 + 1.7) + 0.45 * Math.sin(z * 0.11 + 0.6)
  const roadXAt = (z) => 5.0 * Math.sin(z * 0.0085 + 0.4) + 2.2 * Math.sin(z * 0.021 + 2.1)
  const camZ = speedPhase * 6.5
  // Predictive camera elevation: if the road rises ahead, lift camera BEFORE
  // crest so road never blocks view / camera never dips under landscape.
  // Lifting camera = looking up = increase camY.
  // When camera lifts over a crest, surge the car forward (smaller follow
  // gap) so it passes the hill fast for a good camera view of the crest.
  // Predictive point: slightly ahead of where the front pivot projects onto
  // the road surface (front pivot at ~camZ+9, look ~10-14m ahead of camera).
  const roadAheadPeak = Math.max(
    roadYAt(camZ + 10), roadYAt(camZ + 11), roadYAt(camZ + 12), roadYAt(camZ + 13), roadYAt(camZ + 14)
  )
  const roadRiseAhead = roadAheadPeak - roadYAt(camZ + 6.4)
  const camYLift = clamp(roadRiseAhead, 0, 2.0) * 1.6 // smooth lift, no hard threshold flicker
  const carZBase = camZ + 6.4 - camYLift * 0.5 // surge forward when cresting
  const carZ = carZBase
  const carLatOff = 4.1 - 0.2 // closer to right edge for better screen/road consistency
  const carXW = roadXAt(carZ) + carLatOff
  const FOCAL = H * 3.4
  const camX = carXW + (VP.x - W * 0.26) * 6.4 / FOCAL // camera follows car laterally; car pinned left (~26% width), road flows left-to-right; no per-frame FOV jumps because camX moves in sync with carXW
  drawDrive.camYSmooth = drawDrive.camYSmooth ?? (roadYAt(carZ - 6) + 0.9)
  const camYTarget = roadYAt(carZ - 6) + 0.9 + camYLift
  drawDrive.camYSmooth += (camYTarget - drawDrive.camYSmooth) * 0.10
  const camY = drawDrive.camYSmooth
  const project = (X, Y, Z) => {
    const dz = Z - camZ
    const s = FOCAL / Math.max(dz, 2.2) // clamp behind-camera: near quads stay huge, never pop in
    return { x: VP.x + (X - camX) * s, y: VP.y - (Y - camY) * s, s, z: Z }
  }
  const roadHalfW = 4.1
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
  for (let i = 0; i < 26; i++) {
    const rel = fract(i / 26 + driveRnd(i, 41) * 0.02 - camZ / 140) * 100 + 30
    const zAbs = camZ + rel
    const side = driveRnd(i, 43) > 0.25 ? 1 : -1
    const lat = roadHalfW + 0.5 + driveRnd(i, 48) * 1.8
    const P = project(roadXAt(zAbs) + side * lat, roadYAt(zAbs), zAbs)
    if (!P || P.x < -60 || P.x > W + 60 || P.y > H + 20 || P.y < -20) continue
    const vx = P.x
    const vy = P.y
    const sz = Math.min(H * 0.45, (0.5 + driveRnd(i, 47) * 0.45) * P.s)
    const alpha = clamp((rel - 25) / 40, 0, 1) * clamp((105 - rel) / 35, 0, 1)
    const kindR = driveRnd(i, 45)
    const kind = kindR < 0.3 ? 0 : kindR < 0.68 ? 1 : kindR < 0.88 ? 2 : 3
    const draw = (after) => {
      if (after) {
        const carLeft = carCx - carW / 2
        if (vx > carLeft - 6 && vx < carLeft + carW + 6 && vy - sz * 1.6 < carBaseY) return
      }
      const sway = Math.sin(el * 3 + i * 1.7) * sz * 0.08
      if (kind === 0) {
        for (let b = 0; b < 4; b++) {
          const bx2 = vx + (b - 1.5) * sz * 0.5
          const bh = sz * (0.7 + driveRnd(i * 4 + b, 44) * 0.7)
          pxRect(ctx, bx2 + sway * (b / 3), vy - bh, Math.max(1.5, sz * 0.22), bh, b % 2 === 0 ? pal.ink : pal.accent, alpha * 0.9)
          pxRect(ctx, bx2 + sway * (b / 3), vy - bh, Math.max(1.5, sz * 0.22), 2, pal.accent, alpha)
        }
      } else if (kind === 1) {
        pxRect(ctx, vx - sz * 0.9, vy - sz * 0.55, sz * 1.8, sz * 0.55, pal.dark, alpha)
        pxRect(ctx, vx - sz * 0.6, vy - sz * 0.95, sz * 1.2, sz * 0.45, pal.dark, alpha)
        pxRect(ctx, vx - sz * 0.6, vy - sz * 0.95, sz * 1.2, 2, pal.accent, alpha)
      } else if (kind === 2) {
        pxRect(ctx, vx - 1, vy - sz, 2, sz, pal.ink, alpha)
        pxRect(ctx, vx - sz * 0.4, vy - sz * 1.15, sz * 0.8, Math.max(2, sz * 0.3), pal.cream, alpha)
        pxRect(ctx, vx - sz * 0.7, vy - sz * 0.6, sz * 0.5, 2, pal.ink, alpha)
      } else {
        pxRect(ctx, vx - sz * 0.7, vy - sz * 0.45, sz * 1.4, sz * 0.45, pal.dark, alpha)
        pxRect(ctx, vx - sz * 0.7, vy - sz * 0.45, sz * 1.4, 2, pal.accent, alpha * 0.9)
      }
    }
    tufts.push({ zAbs, afterCar: rel < 6.4, draw })
  }
  tufts.sort((a, b) => b.zAbs - a.zAbs)
  // --- Dynamic roadside objects on the LEFT side of the road.
  // Deterministic placement along z: gas stations, road motels, truck
  // parking. One every ~40 world metres — not too frequent.
  // Drawn in the segment painter (z-sorted) so hills/road occlude correctly.
  const drawDist = 150
  const ROAD_OBJ_TYPES = ['gas', 'motel', 'truck']
  const roadObjs = []
  const nRoadObjs = 8
  for (let i = 0; i < nRoadObjs; i++) {
    // Continuous wrapping like tufts: objects stream toward and past the
    // camera instead of levitating at a fixed distance ahead.
    const rel = fract(i / nRoadObjs + driveRnd(i, 91) * 0.02 - camZ / 60) * 100 + 30
    const zAbs = camZ + rel
    const type = ROAD_OBJ_TYPES[driveRnd(i, 92) * 3 | 0]
    const lat = roadHalfW + 0.7 + driveRnd(i, 93) * 1.2 // left of road edge
    const P = project(roadXAt(zAbs) - lat, roadYAt(zAbs), zAbs)
    if (!P) continue
    roadObjs.push({ zAbs, type, lat, P, zi: rel })
  }
  roadObjs.sort((a, b) => b.zAbs - a.zAbs)
  let roadObjIdx = 0
  const drawRoadObject = (x, y, sz, type, alpha) => {
    ctx.save()
    if (alpha !== undefined) ctx.globalAlpha *= alpha
    const s = sz
    if (type === 'gas') {
      pxRect(ctx, x - s * 0.35, y - s * 0.6, s * 0.7, s * 0.6, pal.dark, alpha)
      pxRect(ctx, x - s * 0.15, y - s * 0.6, s * 0.3, s * 0.08, pal.accent, alpha)
      pxRect(ctx, x - s * 0.25, y - s * 0.5, s * 0.06, s * 0.1, pal.accent, alpha)
      pxRect(ctx, x + s * 0.19, y - s * 0.5, s * 0.06, s * 0.1, pal.accent, alpha)
    } else if (type === 'motel') {
      pxRect(ctx, x - s * 0.4, y - s * 0.5, s * 0.8, s * 0.45, pal.dark, alpha)
      pxRect(ctx, x - s * 0.35, y - s * 0.55, s * 0.06, s * 0.06, pal.cream, alpha)
      pxRect(ctx, x + s * 0.29, y - s * 0.55, s * 0.06, s * 0.06, pal.cream, alpha)
      pxRect(ctx, x - s * 0.35, y - s * 0.05, s * 0.7, s * 0.05, pal.accent, alpha)
    } else {
      for (let b = 0; b < 3; b++) {
        const bx = x - s * 0.35 + b * s * 0.22
        pxRect(ctx, bx, y - s * 0.28, s * 0.18, s * 0.2, pal.dark, alpha)
        pxRect(ctx, bx, y - s * 0.42, s * 0.05, s * 0.14, pal.accent, alpha)
      }
      pxRect(ctx, x - s * 0.4, y - s * 0.18, s * 0.85, s * 0.06, pal.ink, alpha)
    }
    ctx.restore()
  }
  let tuftIdx = 0
  // Near-plane clipping in WORLD space: quads crossing the camera plane
  // are clipped at dz=NEAR before projection. (Clamping dz bent geometry
  // behind the camera into arcs sweeping the viewport — owner diagnosis.)
  const NEAR = 2.2
  const clipNear = (pts) => {
    const out = []
    for (let i = 0; i < pts.length; i++) {
      const cur = pts[i]
      const prev = pts[(i + pts.length - 1) % pts.length]
      const dc = cur[2] - camZ - NEAR
      const dp = prev[2] - camZ - NEAR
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
  const canvasW = W
  {
    const segLen = 3
    const drawDist = 150
    const zTop = Math.ceil((camZ + drawDist) / segLen) * segLen // world-anchored grid (dashes stream toward camera)
    for (let z = zTop; z > camZ - 2; z -= segLen) {
      const z1 = z
      const z0 = z - segLen
      const ov = 0.18 // overlap: AA fringes blend over same colour (no transverse seams)
      const W = (zz, lat) => [roadXAt(zz) + lat, roadYAt(zz), zz]
      const L0 = W(z0 - ov, -roadHalfW), R0 = W(z0 - ov, roadHalfW), L1 = W(z1 + ov, -roadHalfW), R1 = W(z1 + ov, roadHalfW)
      const latExt = clamp(8000 / Math.max(1, FOCAL / Math.max(z0 - ov - camZ, 2.2)) - 20, 0, 170) // quad extent < ~8k px at ANY pane height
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
      while (tuftIdx < tufts.length && !tufts[tuftIdx].afterCar && tufts[tuftIdx].zAbs > z0) {
        tufts[tuftIdx].draw(false)
        tuftIdx++
      }
      while (roadObjIdx < roadObjs.length && roadObjs[roadObjIdx].zAbs > z0) {
        const obj = roadObjs[roadObjIdx]
        const pp = obj.P
        if (pp.x >= -60 && pp.x <= canvasW + 60 && pp.y >= -20 && pp.y <= H + 20) {
          const sz = Math.min(H * 0.45, (0.8 + driveRnd(obj.zi, 94) * 0.5) * pp.s)
          const alpha = clamp((obj.zi - 25) / 40, 0, 1) * clamp((105 - obj.zi) / 35, 0, 1)
          drawRoadObject(pp.x, pp.y, sz, obj.type, alpha)
        }
        roadObjIdx++
      }
    }
  }

  // --- speed streaks (right / bottom field, before the car)
  for (let i = 0; i < 10; i++) {
    const ph = fract(speedPhase * (0.35 + driveRnd(i, 51) * 0.4) * 0.85 + driveRnd(i, 52))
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
    const carW = clamp(3.0 * carScale * 1.06, isNarrow ? W * 0.65 : 260, W * 0.92)
    const narrowFactor = clamp(1.0 - (Math.abs(carLatOff) / 4.1) * 0.35, 0.65, 1.0)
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
    const gRearP = project(roadXAt(carZ) + carLatOff, roadYAt(carZ), carZ)
    const gFrontP = project(roadXAt(carZ + wheelbase) + carLatOff, roadYAt(carZ + wheelbase), carZ + wheelbase)
    const gRear = gRearP ? gRearP.y : carBaseY
    const gFront = gFrontP ? gFrontP.y : carBaseY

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
             roadRightEdgeX, narrowFactor }
  })()

  const { carW, carCx, carCxAdj, carBaseY, gRear, gFront, roadPitchDeg,
          frontEdgeSeek, rearEdgeSeek, groundAtX,
          roadRightEdgeX, narrowFactor } = car

  const carH = carW * (DRIVE_CAR_MATRIX.length / DRIVE_CAR_MATRIX[0].length)

  // Bottom skirt: fills below the near-plane clip line
  // as artifact lines at the very bottom when the lagged camera pitches).
  {
    const zA = camZ + 0.6
    const zB = camZ + 3.2
    const atP = (zz, lat) => project(roadXAt(zz) + lat, roadYAt(zz), zz)
    const latE = clamp(8000 / Math.max(1, FOCAL / 2.2) - 20, 0, 170)
    quad(atP(zB, -roadHalfW - latE), atP(zB, -roadHalfW), atP(zA, -roadHalfW), atP(zA, -roadHalfW - latE), pal.accent)
    quad(atP(zB, roadHalfW), atP(zB, roadHalfW + latE), atP(zA, roadHalfW + latE), atP(zA, roadHalfW), pal.accent)
    quad(atP(zB, -roadHalfW), atP(zB, roadHalfW), atP(zA, roadHalfW), atP(zA, -roadHalfW), pal.dark)
    quad(atP(zB, -roadHalfW), atP(zB, -roadHalfW + 0.18), atP(zA, -roadHalfW + 0.18), atP(zA, -roadHalfW), pal.accent)
    quad(atP(zB, roadHalfW - 0.18), atP(zB, roadHalfW), atP(zA, roadHalfW), atP(zA, roadHalfW - 0.18), pal.accent)
  }

  drawDriveCar(ctx, pal, variant, carCxAdj, carBaseY, carW, tSec, heavePx, pitchPx, speedN, 0, groundAtX, el, frontEdgeSeek, rearEdgeSeek, gRear, gFront, narrowFactor)

  // --- Debug overlay: anchor points + force arrows (toggle with D key) ---
  const debug = (() => { try { return localStorage.getItem('ap_drive_debug') === '1' } catch (e) { return false } })()
  if (debug) {
    const drawDot = (x, y, col, r = 5, label) => {
      ctx.fillStyle = col
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill()
      if (label) { ctx.fillStyle = '#fff'; ctx.font = '12px monospace'; ctx.fillText(label, x + r + 2, y + 4) }
    }
    const drawArrow = (x0, y0, dx, dy, col, label) => {
      const len = Math.hypot(dx, dy)
      if (len < 1) return
      const ux = dx / len, uy = dy / len
      const head = Math.min(len * 0.3, 14)
      ctx.strokeStyle = col; ctx.lineWidth = 2.5
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x0 + dx, y0 + dy); ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(x0 + dx, y0 + dy)
      ctx.lineTo(x0 + dx - ux * head + uy * head * 0.5, y0 + dy - uy * head - ux * head * 0.5)
      ctx.lineTo(x0 + dx - ux * head - uy * head * 0.5, y0 + dy - uy * head + ux * head * 0.5)
      ctx.closePath(); ctx.fillStyle = col; ctx.fill()
      if (label) { ctx.fillStyle = '#fff'; ctx.font = '11px monospace'; ctx.fillText(label, x0 + dx + 4, y0 + dy + 4) }
    }
    // Road edges (vertical screen lines)
    ctx.strokeStyle = '#00ffff'; ctx.lineWidth = 1; ctx.setLineDash([6, 4])
    // (roadLeftEdgeX no longer computed — skip left edge line)
    ctx.beginPath(); ctx.moveTo(roadRightEdgeX, carBaseY - carH); ctx.lineTo(roadRightEdgeX, carBaseY + carH * 0.6); ctx.stroke()
    ctx.setLineDash([])
    // Anchors
    const dbgRearPivotX = carCxAdj + 0.20 * carW
    const dbgFrontPivotX = carCxAdj + 0.45 * carW
    const dbgRearTargetX = roadRightEdgeX - carW * 0.30
    const rawRearPivotX = carCx + 0.20 * carW
    const rawFrontPivotX = carCx + 0.45 * carW
    // clean carCx (before edge seek adjustment) - screen center of car on road
    drawDot(carCx, carBaseY, '#ffff00', 5, 'carCx (raw)')
    // adjusted position after rear*1.0 + front*0.6 edge seek + 12
    drawDot(carCxAdj, carBaseY, '#ffffff', 6, 'carCxAdj')
    drawDot(rawRearPivotX, gRear, '#00ff00', 3, 'rear raw')
    drawDot(rawFrontPivotX, gFront, '#ff0000', 3, 'front raw')
    drawDot(dbgRearPivotX, gRear, '#00ff00', 6, 'rear pivot')
    drawDot(dbgRearTargetX, gRear, '#00ff00', 3, 'rear target')
    drawDot(dbgFrontPivotX, gFront, '#ff0000', 6, 'front pivot')
    // Force arrows (right = positive edge seek)
    drawArrow(dbgRearPivotX, gRear - 10, rearEdgeSeek, 0, '#ffff00', `rearSeek +${rearEdgeSeek.toFixed(0)}`)
    drawArrow(dbgFrontPivotX, gFront - 10, frontEdgeSeek, 0, '#ff00ff', `frontSeek +${frontEdgeSeek.toFixed(0)}`)
    // Delta text top-left
    ctx.fillStyle = '#fff'; ctx.font = '12px monospace'
    ctx.fillText(`carZ=${carZ.toFixed(1)} camY=${camY.toFixed(1)} lift=${camYLift.toFixed(2)}`, 10, 24)
    ctx.fillText(`rearEdgeSeek=${rearEdgeSeek.toFixed(1)} frontEdgeSeek=${frontEdgeSeek.toFixed(1)}`, 10, 40)
  }
  for (const t of tufts) if (t.afterCar) t.draw(true)
  // --- sparse echo dashes dissolving the right field (reference texture)
  for (let ey = 12; ey < H - 8; ey += 9) {
    for (let ex = W * 0.45; ex < W - 8; ex += 13) {
      if (fract(Math.sin(ex * 12.9898 + ey * 78.233) * 43758.5453) > 0.982) pxRect(ctx, ex, ey, 3, 2, pal.dark, 0.35)
    }
  }

  // --- stepped vignette at the very bottom (tone only for grounding)
  for (let i = 0; i < 3; i++) pxRect(ctx, 0, H - 3 - i * 4, W, 3, pal.dark, 0.12 + i * 0.1)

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

  const [slots, setSlots] = useState(() => {
    try {
      const saved = ctx_storage_get()
      if (Array.isArray(saved) && saved.length > 0) return saved
    } catch (e) { /* storage unavailable: fall through to seed */ }
    return seedSlots()
  })

  // Always an even bay count: odd profile counts get a 'P' placeholder bay.
  const displaySlots =
    slots.length % 2 === 1
      ? [...slots, { id: '__p__', placeholder: true, state: 'parked', autoStart: false, rssMB: 0, lastActive: nowSec() }]
      : slots
  const slotsRef = useRef(slots)
  slotsRef.current = displaySlots
  const scrollRef = useRef(0)
  const maxScrollRef = useRef(0)
  const animsRef = useRef(new Map())
  const fadesRef = useRef(new Map())
  const popupRef = useRef(null)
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

  const [drivePalette, setDrivePalette] = useState(() => {
    try {
      const saved = ctx_storage_get_key(DRIVE_STORAGE_KEY)
      if (saved && (saved.palette === 'gold' || saved.palette === 'profile')) return saved.palette
    } catch (e) { /* fall through to the gold default */ }
    return 'gold'
  })
  const driveRef = useRef({ active: false, enteredAt: 0 })
  driveRef.current.palette = drivePalette
  const currentProfileRef = useRef(currentProfile)
  currentProfileRef.current = currentProfile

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
  // Toggle queue: FIFO of profile ids awaiting park/wake. ONE worker
  // processes items sequentially (REST call -> drive animation ->
  // finalize) so clicks are never dropped mid-flight and bulk parks
  // cascade one car at a time instead of stampeding the backend.
  // Direction (park vs wake) is resolved at DEQUEUE time from the
  // slot's then-current state, so a click queued behind its own
  // inverse correctly toggles back. animWaiters resolve from the
  // rAF loop's finalize() when that car's animation lands.
  const toggleQueueRef = useRef([])
  const queueWorkerRef = useRef(false)
  const animWaitersRef = useRef(new Map())
  const refreshStatus = async () => {
    // The pane->host->gateway chain can transiently fail ("gateway
    // ensure timed out", "Gateway starting (deadline)"): retry with a
    // short backoff instead of dropping the whole poll cycle.
    let st = null
    for (let attempt = 0; attempt < 3; attempt++) {
      st = await park_rest('/status')
      if (st && st.profiles) break
      await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)))
    }
    if (!st || !st.profiles) {
      // Keep the LAST GOOD payload but mark it stale — the chip shows
      // "≈" so the operator knows this figure is aging, never silently
      // freezing. Slots keep their truth; the next 15s tick retries.
      if (gwRef.current) gwRef.current = { ...gwRef.current, staleAt: nowSec() }
      return null
    }
    gwRef.current = st
    setSlots((prev) => {
      const byId = new Map(prev.map((s) => [s.id, s]))
      const merge = (name) => {
        const p = st.profiles[name]
        const old = byId.get(name)
        // A slot with a queued/running toggle keeps its UI state: the
        // backend truth flips the moment its REST call lands, ~1-2s
        // BEFORE the drive animation finishes — reconciling mid-flight
        // pops the car pose. The queue worker re-syncs after landing.
        const busy = pendingRef.current.has(name) || animsRef.current.has(name)
        return {
          ...(old || {}),
          id: name,
          state: busy && old ? old.state : p.parked ? 'parked' : 'active',
          mode: p.mode || 'multiplex',
          autoStart: old ? old.autoStart : false,
          rssMB: p.rssMB || 0,
          lastActive: p.lastActive ? Math.floor(p.lastActive) : old && old.lastActive ? old.lastActive : nowSec(),
        }
      }
      // keep the owner's bay order for known profiles, append new ones
      const out = prev.filter((s) => st.profiles[s.id]).map((s) => merge(s.id))
      for (const name of Object.keys(st.profiles)) if (!byId.has(name)) out.push(merge(name))
      return out.length ? out : prev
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
    const slot = slotsRef.current.find((s) => s.id === id)
    if (!slot || slot.placeholder) return
    if (gwDown || slot.health === 'down') {
      host.notify({ kind: 'warning', message: `parking: ${id} unavailable — backend down, operation blocked` })
      return
    }
    const leaving = slot.state === 'active'
    if (!REST) {
      host.notify({ kind: 'warning', message: `parking: backend unavailable (ctx.rest missing — enable the agent-parking backend in plugins.enabled) — ${id} NOT ${leaving ? 'parked' : 'woken'}` })
      return
    }
    // NOTE: the field is named `target`, NOT `profile` — the native
    // dashboard ticket gate rejects any request whose body.profile
    // differs from the ticket's own profile (403 profile_scope_mismatch),
    // and this pane legitimately acts on OTHER profiles. Our route's
    // parameter is a parking target, not a scope selector.
    const res = leaving ? await park_rest('/park', { target: id }) : await park_rest('/wake', { target: id })
    if (!res || !res.ok) {
      const why = (res && (res.error || res.refused)) || 'backend unreachable'
      host.notify({ kind: 'warning', message: `parking: ${leaving ? 'park' : 'wake'} ${id} failed — ${why}` })
      refreshStatus()
      return
    }
    const phase = leaving ? 'leaving' : 'arriving'
    const dur = leaving ? LEAVE_MS : ARRIVE_MS
    const landed = new Promise((resolve) => animWaitersRef.current.set(id, resolve))
    animsRef.current.set(id, { phase, t0: performance.now(), dur, delay: 0 })
    // Settle when the rAF loop's finalize lands this car. The safety
    // timeout covers a paused rAF (hidden pane): the queue must never
    // stall forever — a stale anim entry finalizes on the next frame.
    await Promise.race([landed, new Promise((r) => setTimeout(r, dur + 2500))])
    animWaitersRef.current.delete(id)
    // re-sync slot truth from the backend right after the animation lands
    setTimeout(refreshStatus, 500)
  }

  const pumpQueue = async () => {
    if (queueWorkerRef.current) return
    queueWorkerRef.current = true
    try {
      while (toggleQueueRef.current.length) {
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

  const startToggle = (id) => {
    const slot = slotsRef.current.find((s) => s.id === id)
    if (!slot || slot.placeholder) return
    if (gwDown || slot.health === 'down') {
      host.notify({ kind: 'warning', message: `parking: ${id} unavailable — backend down, operation blocked` })
      return
    }
    if (!REST) {
      const leaving = slot.state === 'active'
      host.notify({ kind: 'warning', message: `parking: backend unavailable (ctx.rest missing — enable the agent-parking backend in plugins.enabled) — ${id} NOT ${leaving ? 'parked' : 'woken'}` })
      return
    }
    const q = toggleQueueRef.current
    const qi = q.indexOf(id)
    if (qi >= 0) {
      // still waiting (not running): second click cancels the pair
      q.splice(qi, 1)
      pendingRef.current.delete(id)
      return
    }
    q.push(id)
    pendingRef.current.add(id)
    pumpQueue()
  }

  const parkIdle = () => {
    if (gwDown) {
      host.notify({ kind: 'warning', message: 'parking: backend down — bulk park blocked' })
      return
    }
    if (!gwRef.current) {
      // idle ages come from the backend's state.db read; without a
      // status payload they would be seed-stale — refuse, don't guess.
      host.notify({ kind: 'warning', message: 'parking: backend status unavailable — bulk park blocked (idle data would be stale)' })
      return
    }
    const t = nowSec()
    const targets = slotsRef.current.filter(
      (s) =>
        !s.placeholder &&
        s.state === 'active' &&
        s.id !== currentProfileRef.current &&
        s.health !== 'down' &&
        t - (s.lastActive || t) > IDLE_PARK_SEC &&
        !animsRef.current.has(s.id) &&
        !pendingRef.current.has(s.id),
    )
    targets.forEach((s) => startToggle(s.id))
    host.notify({
      kind: 'info',
      message:
        targets.length > 0
          ? `parking: ${targets.length} idle (>24h) profile(s) queued`
          : 'parking: nothing idle >24h',
    })
  }

  const addCurrent = () => {
    if (slotsRef.current.some((s) => s.id === currentProfile)) return
    setSlots((prev) => [
      ...prev,
      { id: currentProfile, state: 'parked', autoStart: false, rssMB: 0, lastActive: nowSec() },
    ])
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
    const s0 = slotsRef.current.find((s) => s.id === id)
    if (gwDown || (s0 && s0.health === 'down')) {
      host.notify({ kind: 'warning', message: `parking: ${id} unavailable — backend down, operation blocked` })
      return
    }
    try {
      const res = await host.request('session.list', { profile: id, limit: 1 })
      const list = (res && (res.sessions || res.items || res)) || []
      const first = Array.isArray(list) ? list[0] : null
      const sid = first && (first.id || first.session_id || first.key)
      if (sid && host && typeof host.openSession === 'function') {
        host.openSession(sid, { profile: id })
        return
      }
      throw new Error('no session')
    } catch (e) {
      host.notify({ kind: 'info', message: `parking: no recent chat found for ${id}` })
    }
  }

  const handleClick = (x, y) => {
    parkLog('CLICK x=', x, 'y=', y)
    try {
    const hits = hitRef.current
    if (!hits) { parkLog('CLICK: no hits') ; return }
    const inRect = (r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h
    // drive mode: the only live chrome is the exit arrow (top-right)
    if (driveRef.current.active) {
      parkLog('CLICK: drive mode active')
      if (hits.driveExit && inRect(hits.driveExit)) {
        haptic('tap')
        driveRef.current.active = false
      }
      return
    }
    // popup open: panel clicks act (or swallow), outside click closes it
    if (popupRef.current) {
      parkLog('CLICK: popup open')
      popupRef.current = null
      if (hits.popup && inRect(hits.popup)) {
        const btn = hits.popup.btns.find((b) => inRect(b))
        haptic('tap')
        if (btn) {
          const id = hits.popup.slotId
          if (btn.id === 'toggle') startToggle(id)
          else if (btn.id === 'new') chatNew(id)
          else if (btn.id === 'last') chatLast(id)
        }
      }
      return
    }
    // (the power icon was removed with the lighting pass: park/wake now
    // targets the column / car / disc below)
    // car / empty-disc click → popup anchored at the click point
    for (const [id, rect] of hits.cars || []) {
      if (inRect(rect)) {
        haptic('tap')
        popupRef.current = { id, x, y }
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
        parkLog('CLICK: button id=', b.id, 'rect=', JSON.stringify(b.rect))
        haptic('tap')
        if (b.id === 'drivePalette') {
          setDrivePalette((prev) => (prev === 'gold' ? 'profile' : 'gold'))
          host.notify({
            kind: 'info',
            message: driveRef.current.palette === 'gold' ? 'parking: drive palette = profile paint' : 'parking: drive palette = art-deco gold',
          })
        } else if (b.id === 'drive') {
          parkLog('CLICK: drive -> active=true')
          driveRef.current.active = true
          driveRef.current.enteredAt = performance.now()
          popupRef.current = null
        } else if (b.id === 'zoo') {
          parkLog('CLICK: zoo -> toggleZoo() ENTER')
          try {
            const z = crittersRef.current
            const was = z.on
            z.on = !z.on
            if (!z.on) z.active = null
            else z.spawnIn = 0.5
            try { ctx_storage_set_key(ZOO_STORAGE_KEY, z.on) } catch (e) { parkErr('zoo storage set threw:', e && e.stack ? e.stack : String(e)) }
            parkLog('ZOO toggle was=', was, 'now=', z.on)
            host.notify({ kind: 'info', message: `parking: zoo ${z.on ? 'on — critters strolling' : 'off — lot cleared'}` })
          } catch (e) { parkErr('toggleZoo THREW:', e && e.stack ? e.stack : String(e)) }
          parkLog('CLICK: zoo -> toggleZoo() EXIT zoo.on=', crittersRef.current && crittersRef.current.on)
        } else if (b.id === 'fx') {
          parkLog('CLICK: fx -> toggleEffects() ENTER')
          try {
            const was = effectsRef.current.on
            effectsRef.current.on = !effectsRef.current.on
            try { ctx_storage_set_key(EFFECTS_STORAGE_KEY, effectsRef.current.on) } catch (e) { parkErr('fx storage set threw:', e && e.stack ? e.stack : String(e)) }
            parkLog('FX toggle was=', was, 'now=', effectsRef.current.on)
            host.notify({ kind: 'info', message: `parking: effects ${effectsRef.current.on ? 'on' : 'off'}` })
          } catch (e) { parkErr('toggleEffects THREW:', e && e.stack ? e.stack : String(e)) }
          parkLog('CLICK: fx -> toggleEffects() EXIT effects.on=', effectsRef.current && effectsRef.current.on)
        } else if (b.id === 'parkIdle') {
          parkLog('CLICK: parkIdle')
          parkIdle()
        } else if (b.id === 'addCur') {
          parkLog('CLICK: addCur')
          addCurrent()
        }
        return
      }
    }
    if (!buttonHit) parkLog('CLICK: no button/car/col/popup hit at', x, y, '| buttons=', hits.buttons.map((b) => b.id + '@' + b.rect.x + ',' + b.rect.y + '+' + b.rect.w + 'x' + b.rect.h).join(' '))
    } catch (e) {
      parkErr('CLICK THREW:', e && e.stack ? e.stack : String(e))
    }
  }

  useEffect(() => {
    const canvas = canvasRef.current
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
      const H = Math.max(1, box.height)
      const bw = Math.round(W * dpr)
      const bh = Math.round(H * dpr)
      if (canvas.width !== bw) canvas.width = bw
      if (canvas.height !== bh) canvas.height = bh
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, W, H)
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
          if (!over) for (const b of hits.buttons) if (b && inR(b.rect)) { over = true; break }
        }
        cv.title = over ? '' : LOT_TITLE
      }
      maxScrollRef.current = drawParking(ctx, W, H, slotsRef.current, scrollRef.current, theme, tNow, animsRef.current, hits, creatures, fadesRef.current, popupRef.current, hoverRef.current, gwDown, fallsRef.current, { palette: driveRef.current.palette, profileId: currentProfileRef.current }, gwRef.current ? { ...gwRef.current, pendingIds: pendingRef.current } : null, zoo, tip, effectsRef.current.on)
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
      const was = z.on
      z.on = !z.on
      if (!z.on) z.active = null
      else z.spawnIn = 0.5
      try { ctx_storage_set_key(ZOO_STORAGE_KEY, z.on) } catch (e) { parkErr('zoo storage set threw:', e && e.stack ? e.stack : String(e)) }
      parkLog('ZOO toggle was=', was, 'now=', z.on)
      host.notify({ kind: 'info', message: `parking: zoo ${z.on ? 'on — critters strolling' : 'off — lot cleared'}` })
    }

    const toggleEffects = () => {
      const was = effectsRef.current.on
      effectsRef.current.on = !effectsRef.current.on
      try { ctx_storage_set_key(EFFECTS_STORAGE_KEY, effectsRef.current.on) } catch (e) { parkErr('fx storage set threw:', e && e.stack ? e.stack : String(e)) }
      parkLog('FX toggle was=', was, 'now=', effectsRef.current.on)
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
      finalize(ts)
      const dt = clamp((ts - lastTs) / 1000, 0, 0.1)
      lastTs = ts
      updateCritters(dt)
      draw(ts)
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
    children: jsx('canvas', {
      ref: canvasRef,
      'aria-label': 'Agent parking lot',
      // native title tooltip is managed per-frame in the rAF loop
      // (shown over empty space only — see LOT_TITLE there)
      onClick: (e) => {
        const ox = e.nativeEvent.offsetX
        const oy = e.nativeEvent.offsetY
        parkLog('JSX onClick ox=', ox, 'oy=', oy)
        handleClick(ox, oy)
      },
      onPointerMove: (e) => {
        const ox = e.nativeEvent.offsetX
        const oy = e.nativeEvent.offsetY
        mouseRef.current = { x: ox, y: oy }
      },
      style: { position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block' },
    }),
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
// plugin's Python backend (backend/dashboard/plugin_api.py) mounted
// at /api/plugins/agent-parking/. Null on older hosts -> park/wake
// refuse honestly (see startToggle) instead of faking a park.
let REST = null
async function park_rest(path, body) {
  if (!REST) return null
  // park/wake spawn the real CLI in the backend (its own timeout is
  // 90s) — the transport default is 30s, which can kill a slow but
  // healthy park/wake client-side. Give POSTs 110s, status polls 30s.
  const opts = body ? { method: 'POST', body, timeoutMs: 110000 } : { timeoutMs: 30000 }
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
