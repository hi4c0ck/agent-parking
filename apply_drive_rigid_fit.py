#!/usr/bin/env python3
"""Apply the rigid R/F wheelbase projection fix to agent-parking/plugin.js.

Run from the repository root on the current master (ba89e13 or later):
    python apply_drive_rigid_fit.py
The script is deliberately guarded: it refuses to overwrite a file whose
expected smooth-renderer/HUD blocks are not present exactly once.
"""
from pathlib import Path

path = Path("src/desktop/plugin.js")
if not path.is_file():
    raise SystemExit("plugin.js not found; run this script from the agent-parking repository root")

src = path.read_text(encoding="utf-8")
fn = src.find("function drawDriveCar(")
if fn < 0:
    raise SystemExit("drawDriveCar() not found; file may be from a different revision")
start_marker = "  if (spr.__smooth) {"
end_marker = "  // ASCII sprites: full strip-based drawing with physics"
start = src.find(start_marker, fn)
end = src.find(end_marker, start + len(start_marker))
if start < 0 or end < 0 or src.find(start_marker, start + 1) >= 0:
    raise SystemExit("Could not locate exactly one smooth-sprite block")

new_block = r'''  if (spr.__smooth) {
    // Calibrated source-image tire contacts (native image coordinates are 512x288).
    const RL = { u: 0.135, vBot: 0.855 }  // rear far-side tire, diagnostic only
    const R  = { u: 0.595, vBot: 0.915 }  // rear near-side tire / rigid pivot
    const F  = { u: 0.855, vBot: 0.530 }  // front near-side tire

    let debugOn = false
    try { debugOn = localStorage.getItem('ap_drive_debug') === '1' } catch (e) {}

    // Solve the sprite pose from the axle itself. Do NOT calculate its source
    // angle from normalized UV deltas: source pixels are 512x288, not square.
    // For the current R/F calibration that shortcut is off by about 16 degrees.
    const srcR = {
      x: R.u * spr.width,
      y: R.vBot * spr.height,
    }
    const srcF = {
      x: F.u * spr.width,
      y: F.vBot * spr.height,
    }
    const srcDx = srcF.x - srcR.x
    const srcDy = srcF.y - srcR.y
    const srcLen = Math.hypot(srcDx, srcDy)

    // R and F targets are projected from the same world-space road path and
    // camera. Fit both with a similarity transform: translation + rotation +
    // ONE uniform scale. This preserves the complete 3/4-view body silhouette.
    const dstDx = gFrontPx - gRearPx
    const dstDy = gFront - gRear
    const dstLen = Math.hypot(dstDx, dstDy)
    const validAxis =
      Number.isFinite(dstDx) && Number.isFinite(dstDy) &&
      dstDx > 1 && dstLen > 1 && srcLen > 1

    // Scale is derived from projected wheelbase, not viewport width clamps.
    // Therefore camera depth changes the car size naturally and consistently.
    const spriteScale = validAxis ? dstLen / srcLen : carW / spr.width
    const drawW = spr.width * spriteScale
    const drawH = spr.height * spriteScale
    const sourceAngle = Math.atan2(srcDy, srcDx)
    const targetAngle = validAxis ? Math.atan2(dstDy, dstDx) : sourceAngle
    const angleDelta = targetAngle - sourceAngle
    const rot = Math.atan2(Math.sin(angleDelta), Math.cos(angleDelta))

    // Pin source R to the rear road target. Invalid projection gets a safe,
    // unrotated fallback using the previous size estimate.
    const px = validAxis ? gRearPx : cx - drawW / 2 + R.u * drawW
    const py = gRear

    ctx.save()
    ctx.translate(px, py)
    ctx.rotate(rot)
    ctx.scale(spriteScale, spriteScale)
    ctx.drawImage(spr, -srcR.x, -srcR.y)
    ctx.restore()

    // Map diagnostic points through exactly the same transform as the sprite.
    const cA = Math.cos(rot)
    const sA = Math.sin(rot)
    const mapContact = (pt) => {
      const dx = (pt.u * spr.width - srcR.x) * spriteScale
      const dy = (pt.vBot * spr.height - srcR.y) * spriteScale
      return {
        x: px + dx * cA - dy * sA,
        y: py + dx * sA + dy * cA,
      }
    }
    const pRL = mapContact(RL)
    const pF = mapContact(F)
    const axleError = validAxis
      ? Math.hypot(pF.x - gFrontPx, pF.y - gFront)
      : NaN

    // The outer drawDrive() HUD reads these values; `rot` is local here.
    drawDriveCar.lastRenderStats = {
      rotationRad: rot,
      scale: spriteScale,
      drawW,
      drawH,
      axleError,
      roadGradeAngle,
    }

    if (debugOn) {
      const label = (x, y, text, col) => {
        ctx.font = '10px monospace'
        const w = ctx.measureText(text).width
        ctx.fillStyle = 'rgba(0,0,0,0.75)'
        ctx.fillRect(x - 2, y - 10, w + 4, 12)
        ctx.fillStyle = col
        ctx.fillText(text, x, y)
      }

      // Blue = transformed RL; green = R target/pivot; red = transformed F.
      ctx.fillStyle = '#00a2ff'; ctx.beginPath(); ctx.arc(pRL.x, pRL.y, 4, 0, 6.2832); ctx.fill()
      ctx.fillStyle = '#00ff00'; ctx.beginPath(); ctx.arc(px, py, 4, 0, 6.2832); ctx.fill()
      ctx.fillStyle = '#ff0000'; ctx.beginPath(); ctx.arc(pF.x, pF.y, 4, 0, 6.2832); ctx.fill()

      // Yellow target ring should coincide with the red F marker (sub-pixel error).
      if (validAxis) {
        ctx.strokeStyle = '#ffff00'
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.arc(gFrontPx, gFront, 7, 0, 6.2832)
        ctx.stroke()
      }

      label(pRL.x - 24, pRL.y + 4, 'RL', '#00a2ff')
      label(px + 8, py - 14, 'R', '#00ff00')
      label(pF.x + 8, pF.y - 4, 'F', '#ff0000')
      label(12, ctx.canvas.height - 10,
        `rot=${(rot * 57.3).toFixed(2)}° scale=${spriteScale.toFixed(3)} drawW=${drawW.toFixed(0)} axleErr=${Number.isFinite(axleError) ? axleError.toFixed(3) : 'n/a'}px`,
        '#ffffff')
    }

    // Balance drawDriveCar()'s outer save(); this branch returns before the
    // strip renderer, which has its own cleanup at the end of the function.
    ctx.restore()
    return drawH
  }
'''

src = src[:start] + new_block + src[end:]

old_hud = """    ctx.fillText(`grade=${(roadGradeAngle * 57.2958).toFixed(2)}° rot=${(rot * 57.2958).toFixed(2)}°`, 10, 72)"""
new_hud = """    const renderStats = drawDriveCar.lastRenderStats
    const renderRot = renderStats && Number.isFinite(renderStats.rotationRad)
      ? `${(renderStats.rotationRad * 57.2958).toFixed(2)}°`
      : '--'
    const renderWidth = renderStats && Number.isFinite(renderStats.drawW)
      ? renderStats.drawW.toFixed(0)
      : '--'
    ctx.fillText(`grade=${(roadGradeAngle * 57.2958).toFixed(2)}° pose=${renderRot} drawW=${renderWidth}px`, 10, 72)"""
if src.count(old_hud) != 1:
    raise SystemExit("Expected outer HUD line not found exactly once; refusing partial update")
src = src.replace(old_hud, new_hud, 1)

# Avoid stale stats when the procedural/ASCII fallback is active.
needle = "  const spr = buildDriveCarSprite(pal, variant, tiltDeg)\n"
if src.count(needle) != 1:
    raise SystemExit("Expected drawDriveCar() sprite initialization not found exactly once")
src = src.replace(needle, needle + "  drawDriveCar.lastRenderStats = null\n", 1)

path.write_text(src, encoding="utf-8")
print("Updated plugin.js: rigid R/F wheelbase fit, projected uniform scale, target diagnostics, HUD scope fix, Canvas restore.")
