// src/drive/car.js — car sprite contacts and rigid transform helpers

export const DRIVE_SPRITE_CONTACTS = {
  width: 512,
  height: 288,
  RL: { u: 0.135, vBot: 0.855 },
  R:  { u: 0.595, vBot: 0.915 },
  F:  { u: 0.855, vBot: 0.530 },
};

/**
 * Compute rigid transform parameters for the car sprite.
 * Returns { spriteScale, rot, px, py, drawW, drawH } or null if degenerate.
 */
export function computeRigidTransform(srcR, srcF, srcRL, gRearPx, gRear, gFrontPx, gFront, carW, sprWidth, sprHeight) {
  const srcDx = srcF.x - srcR.x;
  const srcDy = srcF.y - srcR.y;
  const srcLen = Math.hypot(srcDx, srcDy);

  const dstDx = gFrontPx - gRearPx;
  const dstDy = gFront - gRear;
  const dstLen = Math.hypot(dstDx, dstDy);

  const validAxis =
    Number.isFinite(dstDx) && Number.isFinite(dstDy) &&
    dstDx > 1 && dstLen > 1 && srcLen > 1;

  const spriteScale = validAxis ? dstLen / srcLen : carW / sprWidth;
  const drawW = sprWidth * spriteScale;
  const drawH = sprHeight * spriteScale;

  const sourceAngle = Math.atan2(srcDy, srcDx);
  const targetAngle = validAxis ? Math.atan2(dstDy, dstDx) : sourceAngle;
  const rot = Math.atan2(Math.sin(targetAngle - sourceAngle), Math.cos(targetAngle - sourceAngle));

  const px = validAxis ? gRearPx : 0;
  const py = gRear;

  return { spriteScale, rot, px, py, drawW, drawH, validAxis, srcLen, dstLen };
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