// src/drive/car.js — car sprite contacts and rigid transform helpers

// Keep the scale produced by the R/F contact fit. Shrinking it after fitting
// moves the front and far-rear wheel centres off their projected road targets.
export const DRIVE_SPRITE_SCALE_FACTOR = 1.0;

export function computeUprightSpritePose(baseScale, _roadGradeAngle) {
  const safeScale = Number.isFinite(baseScale) && baseScale > 0
    ? baseScale
    : 1e-3;
  return {
    spriteScale: safeScale * DRIVE_SPRITE_SCALE_FACTOR,
    // FOLLOW camera aligns the projected road contact triangle to the authored
    // sprite orientation. Do not add a second grade rotation in the renderer.
    rot: 0,
  };
}

export const DRIVE_SPRITE_CONTACTS = {
  width: 512,
  height: 288,
  RL: { u: 0.135, vBot: 0.855 },
  R:  { u: 0.595, vBot: 0.915 },
  F:  { u: 0.855, vBot: 0.530 },
};

/**
 * Stable rigid transform for the fixed 3/4-view sprite.
 *
 * Body scale is derived from the intended screen width, not the projected
 * R-F wheelbase. A camera yaw shortens the projected axle but must not shrink
 * the body. The signed projected axle determines orientation; negative X is
 * valid. R remains the pivot, including the degenerate-axis fallback.
 */
export function computeRigidTransform(srcR, srcF, _srcRL, gRearPx, gRear, gFrontPx, gFront, carW, sprWidth, sprHeight) {
  const srcDx = srcF.x - srcR.x;
  const srcDy = srcF.y - srcR.y;
  const srcLen = Math.hypot(srcDx, srcDy);

  const dstDx = gFrontPx - gRearPx;
  const dstDy = gFront - gRear;
  const dstLen = Number.isFinite(dstDx) && Number.isFinite(dstDy)
    ? Math.hypot(dstDx, dstDy)
    : 0;

  const validSource = Number.isFinite(srcLen) && srcLen > 1;
  const validAxis = validSource && Number.isFinite(dstLen) && dstLen > 1;
  const safeWidth = Number.isFinite(carW) && carW > 0 ? carW : sprWidth;
  // R-F is the scale reference as well as the orientation reference.
  // Its signed X component is irrelevant; only a degenerate length
  // may use the width-based fallback. This keeps both wheel contacts
  // pinned to the same camera projection.
  const spriteScale = validAxis
    ? dstLen / srcLen
    : safeWidth / Math.max(1, sprWidth);
  const drawW = sprWidth * spriteScale;
  const drawH = sprHeight * spriteScale;

  const sourceAngle = validSource ? Math.atan2(srcDy, srcDx) : 0;
  const targetAngle = validAxis ? Math.atan2(dstDy, dstDx) : sourceAngle;
  const rot = Math.atan2(
    Math.sin(targetAngle - sourceAngle),
    Math.cos(targetAngle - sourceAngle)
  );

  return {
    spriteScale,
    rot,
    px: Number.isFinite(gRearPx) ? gRearPx : 0,
    py: Number.isFinite(gRear) ? gRear : 0,
    drawW,
    drawH,
    validAxis,
    srcLen,
    dstLen,
  };
}

export function mapContact(pt, srcR, spriteScale, rot, px, py) {
  const cA = Math.cos(rot);
  const sA = Math.sin(rot);
  const dx = (pt.x - srcR.x) * spriteScale;
  const dy = (pt.y - srcR.y) * spriteScale;
  return {
    x: px + dx * cA - dy * sA,
    y: py + dx * sA + dy * cA,
  };
}

/**
 * Compute the world-space position of the far-side rear wheel (RL)
 * given the near-side rear contact (R) and front contact (F).
 *
 * The RL point is placed perpendicular to the axle (R->F direction) at
 * trackWidth from R, on the far side of the car. Returns { x, z } in
 * world metres; the screen y is roadYAt(z).
 *
 * Used by both the camera pose (rearFar anchor) and the RL tgt road
 * target drawn on screen, so both must agree on the same axle geometry.
 */
export function computeRearFarPoint(rearX, rearZ, frontX, frontZ, trackWidth) {
  const axleDX = frontX - rearX
  const axleDZ = frontZ - rearZ
  const axleLength = Math.max(1e-6, Math.hypot(axleDX, axleDZ))
  const rearFarZ = rearZ + (axleDX / axleLength) * trackWidth
  const rearFarX = rearX - (axleDZ / axleLength) * trackWidth
  return { x: rearFarX, z: rearFarZ }
}