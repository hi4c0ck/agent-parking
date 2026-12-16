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
 * SCAFFOLD STATUS: slot state is real and persisted via ctx.storage, but
 * parking does not spawn/stop profile gateways yet (backend seam TODO),
 * and memMB values are seed demo numbers until a metrics backend exists.
 */

import { useEffect, useRef, useState } from 'react'
import { haptic, host, useValue } from '@hermes/plugin-sdk'
import { jsx } from 'react/jsx-runtime'

const ID = 'agent-parking'
const STORAGE_KEY = 'slots.v1'
const IDLE_PARK_SEC = 24 * 3600
const BAY_W = 132
const BAY_GAP = 6
const AISLE_H = 22
const HEADER_H = 24
const PAD = 8
const MEM_FULL_MB = 1024 // fuel column: red at >= 1 GB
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

// Demo seed (first run only; afterwards ctx.storage owns the list).
// TODO(backend): seed from the real profile list once a profiles RPC exists.
function seedSlots() {
  const t = nowSec()
  const mk = (id, state, autoStart, memMB, idleSec) => ({
    id,
    state,
    autoStart,
    memMB,
    lastActive: t - idleSec,
  })
  return [
    mk('engine-workspace', 'active', true, 412, 60),
    mk('default', 'active', true, 256, 1800),
    mk('visionmachine', 'active', true, 688, 3 * 3600),
    mk('plugin-studio', 'active', false, 96, 20 * 60),
    mk('ironmate', 'active', true, 1048, 26 * 3600),
    mk('nmark', 'parked', false, 0, 9 * 86400),
    mk('tradyme', 'parked', false, 0, 30 * 86400),
    mk('media-pipeline', 'parked', false, 0, 2 * 86400),
    mk('indiegamerockstar', 'parked', false, 0, 14 * 86400),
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
      asphalt: dark ? '#22252b' : '#b7bac0',
      mark: dark ? 'rgba(232,238,244,0.88)' : 'rgba(250,250,252,0.95)',
      wet: dark,
    }
  } catch (e) {
    return { accent: '#58c7e8', sec: '#cfd6e4', quat: '#7c8698', stroke: '#3a4356', mono: 'ui-monospace, monospace', asphalt: '#22252b', mark: 'rgba(232,238,244,0.88)', wet: true }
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
function drawCar(ctx, slot, cx, cy, rot, alphaMul, mono, scale) {
  const v = variantOf(slot)
  const dw = (100 * scale) / v.lenF
  const dh = (58 * scale) / v.lenF
  ctx.save()
  ctx.translate(Math.round(cx), Math.round(cy))
  ctx.rotate(rot)
  ctx.globalAlpha *= alphaMul
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(carSprite(slot), -dw / 2, -dh / 2, dw, dh)
  ctx.restore()
  // initials upright on the HOOD (viewer-readable at any car rotation)
  const hoodOff = 92 * scale * v.lenF * 0.3
  const hx = cx + Math.cos(rot) * hoodOff
  const hy = cy + Math.sin(rot) * hoodOff
  ctx.save()
  ctx.globalAlpha = alphaMul
  ctx.font = '700 9px ' + mono
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = 'rgba(0,0,0,0.45)'
  ctx.fillText(initialsFor(slot.id), hx + 1, hy + 1)
  ctx.fillStyle = '#ffffff'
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
function drawBayName(ctx, slot, x, y, bayW, rowH, topRow, theme) {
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
  ctx.shadowBlur = 5
  lines.forEach((ln, li) => drawLine(ln, firstBase + li * lineH, theme.wet ? 0.55 : 0.35, li * 31))
  ctx.shadowBlur = 0
  lines.forEach((ln, li) => drawLine(ln, firstBase + li * lineH, theme.wet ? 0.85 : 0.95, li * 31))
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
      ? fmtMem(slot.memMB) + ' · IDLE ' + fmtIdle(age)
      : 'PARKED · ' + fmtIdle(age)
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

// Torn paper memory plate ("0.9G" / "412M"): jagged-edge sticker by the
// column head, pixel-mono dark text on aged paper — absolutely readable
// on any asphalt. Slight rotation, seeded tear (stable across frames).
function drawMemPlate(ctx, slot, x, y, theme, rot, alphaMul, txtOverride) {
  const txt = txtOverride || fmtMem(slot.memMB || 0)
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
  const level = active ? clamp((slot.memMB || 0) / MEM_FULL_MB, 0, 1) : 0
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

function drawButton(ctx, x, y, w, label, theme) {
  const h = 16
  ctx.save()
  ctx.strokeStyle = theme.stroke
  ctx.lineWidth = 1
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)
  ctx.fillStyle = theme.sec
  ctx.font = '8px ' + theme.mono
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, x + w / 2, y + h / 2 + 1)
  ctx.restore()
  return { x, y, w, h }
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
      ctx.drawImage(img, cx - (img.naturalWidth * s) / 2, cy - (img.naturalHeight * s) / 2, img.naturalWidth * s, img.naturalHeight * s)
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


function drawParking(ctx, W, H, slots, scrollX, theme, tNow, anims, hitOut, creatures, fades, popup, hoverBtn, backendDown, plateFalls) {
  const mono = theme.mono
  const activeSlots = slots.filter((s) => s.state === 'active')
  const totalMem = activeSlots.reduce((sum, s) => sum + (s.memMB || 0), 0)
  if (hitOut) {
    hitOut.cols = new Map()
    hitOut.buttons = []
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
    ctx.strokeRect(hx + 0.5, 4.5, w - 1, 15)
    ctx.fillStyle = theme.quat
    ctx.font = '8px ' + mono
    ctx.fillText(label, hx + 6, 12.5)
    ctx.fillStyle = theme.sec
    ctx.font = '600 10px ' + mono
    ctx.fillText(value, hx + 10 + lw, 12.5)
    hx += w + 6
  }
  chip('MEM', fmtMem(totalMem))
  chip('ON', activeSlots.length + '/' + slots.length)
  const btnIdle = drawButton(ctx, W - PAD - 104, 4, 104, 'PARK IDLE >24H', theme)
  const btnAdd = drawButton(ctx, W - PAD - 104 - 56, 4, 50, '+ CUR', theme)
  if (hitOut) {
    hitOut.buttons.push({ id: 'parkIdle', rect: btnIdle }, { id: 'addCur', rect: btnAdd })
  }
  ctx.restore()

  // ---- lot geometry (cars scale with the row height; no per-bay UI text)
  const lotY = HEADER_H + 4
  const lotH = Math.max(60, H - lotY - PAD)
  const rowH = (lotH - AISLE_H - BAY_GAP) / 2
  const carLen = Math.max(18, rowH - 16)
  const carScale = carLen / 92
  const colH = clamp(carLen * 0.52, 16, 30)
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
  ctx.globalAlpha = 0.55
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
  ctx.globalAlpha = 0.75
  ctx.setLineDash([10, 8])
  ctx.beginPath()
  ctx.moveTo(PAD, laneY + 0.5)
  ctx.lineTo(W - PAD, laneY + 0.5)
  ctx.stroke()
  ctx.setLineDash([])
  ctx.restore()

  const lerp = (a, b, t) => a + (b - a) * t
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
    const geom = { bayCx: carCx, bayCy: carCy, laneY, rotPark, W }

    // hit rect for popup: car box when present, disc box when parked-empty
    if (hitOut && hitOut.cars && !slot.placeholder) {
      const tall = slot.state === 'active' || anim
      const hw = tall ? carWv + 10 : 30
      const hh = tall ? carLen / 2 + 8 : 30
      hitOut.cars.set(slot.id, { x: carCx - hw, y: carCy - hh, w: hw * 2, h: hh * 2 })
    }
    // name painted on the asphalt UNDER disc/car/plate/column (zone = whole bay)
    drawBayName(ctx, slot, x, y, bayW, rowH, topRow, theme)
    // painted profile disc on the asphalt (uniform radius; blur disc +
    // avatar/orb/glyph content; fade-in after a drive-out to avoid pops)
    const fade = fades ? fades.get(slot.id) : undefined
    const fadeP = fade ? clamp((tNow - fade.t0) / 350, 0, 1) : 1
    const colAlphaMul = fade ? fade.from + (fade.to - fade.from) * fadeP : 1
    const glyphAlphaMul = slot.state === 'parked' && fade && fade.to === 0.6 ? fadeP : 1
    drawDisc(ctx, slot, carCx, carCy, clamp(rowH * 0.36, 11, 26), slot.state === 'parked' && !anim, theme, tNow, glyphAlphaMul)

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
    // must stay visible (no one-frame blink at completion).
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
    if (pose.visible) {
      drawCar(ctx, slot, pose.x, pose.y, pose.rot, 1, mono, carScale)
    }
    // road-sign health marker (down backend / degraded profile)
    if (!slot.placeholder) {
      const sev = backendDown || slot.health === 'down' ? 'down' : slot.health === 'warn' ? 'warn' : null
      if (sev) {
        const rr = clamp(rowH * 0.36, 11, 26)
        drawSign(ctx, sev, carCx - rr * 0.78, carCy - rr * 0.78, clamp(rowH * 0.3, 12, 20))
      }
    }

    // small isometric fuel column anchored at the bay HEAD beside the nose
    // (click = park / wake); stands toward the outer edge of its row
    if (!slot.placeholder) {
      const colX = carCx + carWv / 2 + 14
      const colY = topRow ? y + 10 : y + rowH - 10 - colH - 6
      const colRect = drawColumn(ctx, slot, colX, colY, tNow, theme, colH, colAlphaMul)
      if (hitOut) hitOut.cols.set(slot.id, colRect)
      const fall = plateFalls ? plateFalls.get(slot.id) : undefined
      const showPlate = slot.state === 'active' && (slot.memMB || 0) > 0
      if (showPlate && !fall) {
        const px = colX - 38
        const py = topRow ? colY + colH - 12 : colY - 14
        drawMemPlate(ctx, slot, px, py, theme)
        if (hitOut && hitOut.plates) hitOut.plates.set(slot.id, { x: px, y: py, memMB: slot.memMB })
      }
      if (fall) {
        const p = clamp((tNow - fall.t0) / 750, 0, 1)
        const fx = fall.x + fall.dir * p * p * 70
        const fy = fall.y + p * p * 260 - p * 30
        drawMemPlate(ctx, slot, fx, fy, theme, fall.rot + fall.dir * p * Math.PI * 3, 1 - p * 0.25, fall.txt)
      }
    }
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
  return maxScroll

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
      ? [...slots, { id: '__p__', placeholder: true, state: 'parked', autoStart: false, memMB: 0, lastActive: nowSec() }]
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
  const crittersRef = useRef(null)
  if (!crittersRef.current) {
    crittersRef.current = [
      { kind: 'cat', x: 140, y: 0, dir: 1, speed: 13, seed: 1.7, tx: 420, state: 'walk', stateT: 0 },
      { kind: 'dog', x: 640, y: 0, dir: -1, speed: 10, seed: 4.2, tx: 260, state: 'walk', stateT: 0 },
      { kind: 'bird', x: 320, y: 0, dir: 1, speed: 21, seed: 2.9, tx: 760, state: 'walk', stateT: 0 },
      { kind: 'cat', x: 900, y: 0, dir: -1, speed: 11, seed: 6.1, tx: 480, state: 'walk', stateT: 0, fur: '#8b93a0' },
      { kind: 'bird', x: 180, y: 0, dir: 1, speed: 17, seed: 8.4, tx: 560, state: 'walk', stateT: 0 },
    ]
  }

  useEffect(() => {
    try { ctx_storage_set(slots) } catch (e) { /* degrade: in-memory only */ }
  }, [slots])

  // TODO(backend): park/wake should spawn/stop the profile gateway
  // (host.request / ctx.rest). Scaffold animates + flips persisted state.
  const startToggle = (id, delay) => {
    const anims = animsRef.current
    if (anims.has(id)) return
    const slot = slotsRef.current.find((s) => s.id === id)
    if (!slot) return
    if (gwDown || slot.health === 'down') {
      host.notify({ kind: 'warn', message: `parking: ${id} unavailable — backend down, operation blocked` })
      return
    }
    const phase = slot.state === 'active' ? 'leaving' : 'arriving'
    anims.set(id, { phase, t0: performance.now(), dur: phase === 'leaving' ? LEAVE_MS : ARRIVE_MS, delay: delay || 0 })
  }

  const parkIdle = () => {
    if (gwDown) {
      host.notify({ kind: 'warn', message: 'parking: backend down — bulk park blocked' })
      return
    }
    const t = nowSec()
    const targets = slotsRef.current.filter(
      (s) => s.state === 'active' && s.health !== 'down' && t - (s.lastActive || t) > IDLE_PARK_SEC && !animsRef.current.has(s.id),
    )
    targets.forEach((s, i) => startToggle(s.id, i * 140))
    host.notify({
      kind: 'info',
      message:
        targets.length > 0
          ? `parking: ${targets.length} idle (>24h) profile(s) driving out`
          : 'parking: nothing idle >24h',
    })
  }

  const addCurrent = () => {
    if (slotsRef.current.some((s) => s.id === currentProfile)) return
    setSlots((prev) => [
      ...prev,
      { id: currentProfile, state: 'parked', autoStart: false, memMB: 0, lastActive: nowSec() },
    ])
  }

  const chatNew = (id) => {
    const s0 = slotsRef.current.find((s) => s.id === id)
    if (gwDown || (s0 && s0.health === 'down')) {
      host.notify({ kind: 'warn', message: `parking: ${id} unavailable — backend down, operation blocked` })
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
      host.notify({ kind: 'warn', message: `parking: ${id} unavailable — backend down, operation blocked` })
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
    const hits = hitRef.current
    if (!hits) return
    const inRect = (r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h
    // popup open: panel clicks act (or swallow), outside click closes it
    if (popupRef.current) {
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
    for (const b of hits.buttons) {
      if (inRect(b.rect)) {
        haptic('tap')
        if (b.id === 'parkIdle') parkIdle()
        else if (b.id === 'addCur') addCurrent()
        return
      }
    }
  }

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !canvas.getContext) return undefined
    const ctx = canvas.getContext('2d')
    if (!ctx) return undefined
    const dpr = Math.min(2, (typeof devicePixelRatio !== 'undefined' ? devicePixelRatio : 1) || 1)
    let theme = resolveTheme(canvas)
    const hits = { cols: new Map(), buttons: [], cars: new Map(), popup: null, plates: new Map() }
    hitRef.current = hits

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
      if (popupRef.current && hits.popup && mouseRef.current) {
        const m = mouseRef.current
        for (const b of hits.popup.btns) {
          if (m.x >= b.x && m.x <= b.x + b.w && m.y >= b.y && m.y <= b.y + b.h) hoverRef.current = b.id
        }
      }
      // memory-cleaned event: a visible plate whose slot just lost its
      // value (parked / memMB -> 0) detaches and rolls off screen
      for (const s of slotsRef.current) {
        const show = !s.placeholder && s.state === 'active' && (s.memMB || 0) > 0
        if (!show && hits.plates && hits.plates.has(s.id) && !fallsRef.current.has(s.id)) {
          const pp = hits.plates.get(s.id)
          fallsRef.current.set(s.id, { t0: tNow, x: pp.x, y: pp.y, rot: -0.06, dir: hashFor(s.id) % 2 ? 1 : -1, txt: fmtMem(pp.memMB || 0) })
          hits.plates.delete(s.id)
        }
      }
      for (const [id, f] of Array.from(fallsRef.current.entries())) {
        if (tNow - f.t0 > 850) fallsRef.current.delete(id)
      }
      maxScrollRef.current = drawParking(ctx, W, H, slotsRef.current, scrollRef.current, theme, tNow, animsRef.current, hits, crittersRef.current, fadesRef.current, popupRef.current, hoverRef.current, gwDown, fallsRef.current)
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
        }
      }
      for (const [id, f] of Array.from(fadesRef.current.entries())) {
        if (tNow - f.t0 > 450) fadesRef.current.delete(id)
      }
    }

    const updateCritters = (dt) => {
      const list = crittersRef.current
      if (!list) return
      const box = canvas.getBoundingClientRect()
      const W = Math.max(1, box.width)
      const geom = (hitRef.current && hitRef.current.geom) || { laneY: 100, lotY: 30, lotH: 140 }
      const loX = PAD + 16
      const hiX = Math.max(loX + 10, W - PAD - 16)
      for (const c of list) {
        if (c.kind === 'bird') c.y = geom.laneY + Math.sin(performance.now() / 700 + c.seed) * 7
        else if (c.kind === 'cat') c.y = geom.lotY + 11
        else c.y = geom.lotY + geom.lotH - 11
        c.stateT -= dt
        if (c.state === 'walk') {
          const dx = c.tx - c.x
          c.dir = dx >= 0 ? 1 : -1
          c.x += c.dir * c.speed * dt
          if (Math.abs(dx) < 5) {
            c.state = 'sit'
            c.stateT = 2 + Math.random() * 2.5
          }
          if (c.x < loX) { c.x = loX; c.tx = hiX }
          if (c.x > hiX) { c.x = hiX; c.tx = loX }
        } else if (c.state === 'sit') {
          if (c.stateT <= 0) {
            c.state = c.kind === 'bird' ? 'peck' : 'scratch'
            c.stateT = 1.2 + Math.random() * 1.4
          }
        } else {
          // scratch / peck done -> pick a random new destination
          if (c.stateT <= 0) {
            c.tx = loX + Math.random() * (hiX - loX)
            c.state = 'walk'
          }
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
      title: 'AGENT PARKING · click a fuel column to park / wake a profile (wheel pans)',
      onClick: (e) => handleClick(e.nativeEvent.offsetX, e.nativeEvent.offsetY),
      onPointerMove: (e) => {
        mouseRef.current = { x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY }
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

export default {
  id: ID, // must match the folder name: desktop-plugins/agent-parking/
  name: 'Agent Parking',
  defaultEnabled: true,
  register(ctx) {
    STORAGE = ctx.storage || null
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
