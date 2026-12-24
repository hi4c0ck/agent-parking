#!/usr/bin/env python3
"""
Apply the drive-mode environment/scene pass to agent-parking/plugin.js.

Base inspected: hi4c0ck/agent-parking master @ f9da38d3e9ee669663fff0e92016e7510b07414f
The patch is intentionally surgical: it refuses to continue if an expected
source block is missing or duplicated, makes a backup, and writes a unified diff.
"""
from pathlib import Path
import difflib
import shutil
import subprocess
import sys
from datetime import datetime

TARGET = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("plugin.js")
if not TARGET.is_file():
    raise SystemExit(f"Cannot find {TARGET}. Run from the repository root or pass the plugin.js path.")

original = TARGET.read_text(encoding="utf-8")
updated = original

def replace_once(old: str, new: str, label: str) -> None:
    global updated
    count = updated.count(old)
    if count != 1:
        raise SystemExit(f"Refusing to patch: expected exactly one {label!r} block, found {count}. No files changed.")
    updated = updated.replace(old, new, 1)

# --- 1) Add an optional scene scale anchored at the horizon.
replace_once(
'''function drawDriveScene(ctx, W, H, pal, sceneIdx, tSec, alpha, procCycle) {
  ctx.save()
  ctx.globalAlpha *= alpha
  const horizonY = H * 0.46
''',
'''function drawDriveScene(ctx, W, H, pal, sceneIdx, tSec, alpha, procCycle, sceneScale = 1) {
  ctx.save()
  ctx.globalAlpha *= alpha
  const horizonY = H * 0.46
  // Scene silhouettes travel toward/away from the vanishing line instead
  // of fading as flat stickers. Scale is anchored at the visible horizon.
  if (sceneScale !== 1) {
    const horizonX = W * 0.75
    ctx.translate(horizonX, horizonY)
    ctx.scale(sceneScale, sceneScale)
    ctx.translate(-horizonX, -horizonY)
  }
''',
"drawDriveScene signature"
)

# --- 2) Replace the old rectangle-only roadside plants with outlined vector props.
replace_once(
'''    const draw = (after, carBounds) => {
      if (after && carBounds) {
        if (vx > carBounds.left - 6 && vx < carBounds.right + 6 && vy - sz * 1.6 < carBounds.baseY) return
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
''',
'''    const draw = (after, carBounds) => {
      if (after && carBounds) {
        if (vx > carBounds.left - 6 && vx < carBounds.right + 6 && vy - sz * 1.6 < carBounds.baseY) return
      }
      const sway = Math.sin(el * 2.4 + i * 1.7) * sz * 0.035
      drawRoadsideProp(kind, vx + (kind === 0 ? sway : 0), vy, sz, alpha, i)
    }
''',
"roadside prop renderer"
)

replace_once(
'''    const kindR = driveRnd(i, 45)
    const kind = kindR < 0.3 ? 0 : kindR < 0.68 ? 1 : kindR < 0.88 ? 2 : 3
''',
'''    const kindR = driveRnd(i, 45)
    // 0 grass, 1 scrub, 2 road sign, 3 conifer, 4 rock.
    const kind = kindR < 0.27 ? 0 : kindR < 0.49 ? 1 : kindR < 0.66 ? 2 : kindR < 0.85 ? 3 : 4
''',
"roadside prop category selection"
)

# --- 3) Replace the gas/motel/truck blocks with outlined, recognizable vector silhouettes.
replace_once(
'''  const drawRoadObject = (x, y, sz, type, alpha) => {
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
''',
'''  // Every roadside structure is built from the active four-tone palette:
  // dark mass, ink contour, accent structure and cream for lights/signs.
  // Local coordinates are 100 units wide × 60 high, with y=0 at ground.
  const drawRoadObject = (x, y, sz, type, alpha) => {
    if (!Number.isFinite(sz) || sz < 1) return
    ctx.save()
    if (alpha !== undefined) ctx.globalAlpha *= alpha
    const u = sz / 64
    ctx.translate(x - 50 * u, y)
    ctx.scale(u, u)
    ctx.lineJoin = 'miter'
    ctx.lineCap = 'square'
    const lw = Math.max(1, 1.5 / u)
    const poly = (pts, fill, stroke = pal.ink, width = lw) => {
      ctx.beginPath()
      pts.forEach(([px, py], i) => i ? ctx.lineTo(px, py) : ctx.moveTo(px, py))
      ctx.closePath()
      if (fill) { ctx.fillStyle = fill; ctx.fill() }
      if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke() }
    }
    const line = (pts, color = pal.ink, width = lw) => {
      ctx.beginPath()
      pts.forEach(([px, py], i) => i ? ctx.lineTo(px, py) : ctx.moveTo(px, py))
      ctx.strokeStyle = color
      ctx.lineWidth = width
      ctx.stroke()
    }
    const rect = (rx, ry, rw, rh, fill, stroke = pal.ink, width = lw) =>
      poly([[rx, ry], [rx + rw, ry], [rx + rw, ry + rh], [rx, ry + rh]], fill, stroke, width)
    const circle = (cx, cy, r, fill, stroke = pal.ink, width = lw) => {
      ctx.beginPath()
      ctx.arc(cx, cy, r, 0, Math.PI * 2)
      if (fill) { ctx.fillStyle = fill; ctx.fill() }
      if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke() }
    }
    ctx.fillStyle = pal.dark
    ctx.beginPath()
    ctx.ellipse(51, -2, 48, 4, 0, 0, Math.PI * 2)
    ctx.fill()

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
      // Small pull-off apron with marked bays, parked cars and a P pylon.
      poly([[2, -5], [86, -5], [100, 0], [15, 0]], pal.dark, pal.ink, lw)
      for (const px of [12, 35, 58]) line([[px, -4], [px + 12, -16]], pal.cream, lw * 0.8)
      const miniCar = (cx, cy, body) => {
        poly([[cx, cy], [cx + 4, cy - 6], [cx + 17, cy - 6], [cx + 22, cy], [cx + 22, cy + 4], [cx, cy + 4]], body)
        poly([[cx + 6, cy - 5], [cx + 9, cy - 9], [cx + 15, cy - 9], [cx + 18, cy - 5]], pal.ink, pal.ink, lw * 0.6)
        circle(cx + 5, cy + 4, 2.4, pal.ink, pal.cream, lw * 0.45)
        circle(cx + 17, cy + 4, 2.4, pal.ink, pal.cream, lw * 0.45)
      }
      miniCar(11, -19, pal.accent)
      miniCar(40, -19, pal.dark)
      line([[83, -4], [83, -43]], pal.ink, lw * 1.4)
      rect(73, -52, 20, 15, pal.accent)
      ctx.fillStyle = pal.cream
      ctx.font = 'bold 13px monospace'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText('P', 83, -44)
    }
    ctx.restore()
  }
''',
"road-object vector renderer"
)

# --- 4) Give grass/roadside object stream a deliberate, balanced mix.
replace_once(
'''  const ROAD_OBJ_TYPES = ['gas', 'motel', 'truck']
  const roadObjs = []
  const nRoadObjs = 8
''',
'''  const ROAD_OBJ_TYPES = ['gas', 'motel', 'truck', 'parking']
  const roadObjs = []
  // Five landmarks per 120m stream: recognizable, spaced-out set pieces
  // instead of a dense procession of tiny generic blocks.
  const nRoadObjs = 5
''',
"road-object roster"
)
replace_once(
'''    const type = ROAD_OBJ_TYPES[driveRnd(i, 92) * 3 | 0]
''',
'''    const type = ROAD_OBJ_TYPES[i % ROAD_OBJ_TYPES.length]
''',
"road-object type selection"
)

# --- 5) Insert shared palette-only vector primitives and the roadside flora/sign painter.
replace_once(
'''  const environmentAlpha = (rel, depth) =>
    clamp((STREAM_MAX_REL - rel) / STREAM_FADE_IN, 0, 1) *
    clamp((depth - NEAR) / STREAM_NEAR_FADE, 0, 1)
  const quad = (a, b, c2, d2, col, alpha) => {
''',
'''  const environmentAlpha = (rel, depth) =>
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
    const u = size / 34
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
    } else {
      // Low roadside rock with a cut facet.
      drawPoly([[-20, 0], [-17, -9], [-8, -15], [2, -12], [10, -17], [19, -8], [21, 0]], pal.dark, pal.ink, lw)
      drawPoly([[-8, -14], [2, -12], [10, -17], [5, -7], [-6, -6]], pal.accent, pal.ink, lw * 0.65)
      drawLine([[-15, -5], [-5, -8]], pal.cream, lw * 0.5)
    }
    ctx.restore()
  }

  const quad = (a, b, c2, d2, col, alpha) => {
''',
"vector primitives and roadside props"
)

# --- 6) Replace crossfade with a horizon-anchored spatial handoff.
replace_once(
'''  const skyDarkAmt = [0.72, 0.58, 0.82, 0.66]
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
''',
'''  const skyDarkAmt = [0.72, 0.58, 0.82, 0.66]
  const sceneDurS = DRIVE_SCENE_MS / 1000
  const sceneClock = el / sceneDurS
  const procCycle = Math.floor(sceneClock)
  const scenePhase = fract(sceneClock)
  const hasManualScene = Number.isInteger(o.sceneIndex) && o.sceneIndex >= 0
  const sceneIdx = hasManualScene ? o.sceneIndex % 4 : procCycle % 4
  const nextScene = (sceneIdx + 1) % 4
  // Last 20% of the cycle is a spatial transition, not an opacity crossfade.
  // The old scene collapses into the horizon while the next grows out of it.
  const sceneBlend = hasManualScene ? 0 : smoothstep(0.80, 1, scenePhase)
  const nextSkyIdx = (sceneIdx + 1) % 4
  const skyCol = mixHex(pal.accent, pal.dark, skyDarkAmt[sceneIdx])
  const nextSkyCol = mixHex(pal.accent, pal.dark, skyDarkAmt[nextSkyIdx])
  const sceneHorizonY = H * 0.46

  pxRect(ctx, 0, 0, W, H, pal.accent)
  pxRect(ctx, 0, 0, W, sceneHorizonY + 2, skyCol)
  if (sceneBlend > 0) {
    // Reveal the incoming sky upward from the horizon line; no global fade.
    ctx.save()
    const revealH = sceneHorizonY * sceneBlend
    ctx.beginPath()
    ctx.rect(0, sceneHorizonY - revealH, W, revealH + 2)
    ctx.clip()
    pxRect(ctx, 0, 0, W, sceneHorizonY + 2, nextSkyCol)
    ctx.restore()
  }

  // Sparse sky pixels remain palette-locked while the sky plane rolls over.
  for (let i = 0; i < 22; i++) {
    const sx = driveRnd(i, 31) * W
    const sy = driveRnd(i, 32) * H * 0.3
    const tw = 0.35 + 0.4 * Math.abs(Math.sin(tSec * (0.7 + driveRnd(i, 33)) + i))
    pxRect(ctx, sx, sy, driveRnd(i, 34) > 0.8 ? 3 : 2, 2, pal.cream, tw * 0.7)
  }

  // Background landmarks move in depth around the horizon anchor.
  if (sceneBlend <= 0.001) {
    drawDriveScene(ctx, W, H, pal, sceneIdx, tSec, 1, procCycle, 1)
  } else {
    const outgoingScale = Math.max(0.001, 1 - sceneBlend)
    const incomingScale = Math.max(0.001, sceneBlend)
    drawDriveScene(ctx, W, H, pal, sceneIdx, tSec, 1, procCycle, outgoingScale)
    if (sceneBlend > 0.005) {
      drawDriveScene(ctx, W, H, pal, nextScene, tSec, 1, procCycle + 1, incomingScale)
    }
  }
''',
"sky and scene transition"
)

# Save a timestamped backup and a standard unified patch beside the target.
stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
backup = TARGET.with_name(TARGET.name + f".bak-{stamp}")
shutil.copy2(TARGET, backup)
TARGET.write_text(updated, encoding="utf-8")

patch_path = TARGET.with_name("drive-environment-vectors-horizon-transition.patch")
diff = difflib.unified_diff(
    original.splitlines(True),
    updated.splitlines(True),
    fromfile=f"a/{TARGET.as_posix()}",
    tofile=f"b/{TARGET.as_posix()}",
)
patch_path.write_text("".join(diff), encoding="utf-8")

print(f"Updated: {TARGET}")
print(f"Backup:  {backup}")
print(f"Patch:   {patch_path}")

# Syntax validation when Node.js is available. Write to a temp file and check it.
try:
    import tempfile
    tmp = tempfile.NamedTemporaryFile(suffix=".js", delete=False, mode="w", encoding="utf-8")
    tmp.write(updated)
    tmp.close()
    proc = subprocess.run(["node", "--check", tmp.name], capture_output=True, text=True, check=False)
    if proc.returncode == 0:
        print("JavaScript syntax: OK")
    else:
        print("Node syntax check did not pass:")
        print(proc.stderr.strip() or proc.stdout.strip())
        raise SystemExit(proc.returncode)
except FileNotFoundError:
    print("Node.js not found; skipped JavaScript syntax check.")
