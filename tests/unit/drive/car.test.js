// tests/unit/drive/car.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DRIVE_SPRITE_CONTACTS,
  computeRigidTransform,
  mapContact,
  computeRearFarPoint,
  computeUprightSpritePose,
} from '../../../src/drive/car.js';

test('upright sprite pose ignores screen-angle tilt and caps grade response', () => {
  const steep = computeUprightSpritePose(0.5, 0.8);
  assert.equal(steep.rot, 0);
  assert.ok(Math.abs(steep.spriteScale - 0.5) < 1e-12);

  const downhill = computeUprightSpritePose(0.5, -0.8);
  assert.equal(downhill.rot, 0);
  const flat = computeUprightSpritePose(0.5, 0);
  assert.equal(flat.rot, 0);
});

test('DRIVE_SPRITE_CONTACTS has correct dimensions', () => {
  assert.equal(DRIVE_SPRITE_CONTACTS.width, 512);
  assert.equal(DRIVE_SPRITE_CONTACTS.height, 288);
  assert.ok(DRIVE_SPRITE_CONTACTS.R);
  assert.ok(DRIVE_SPRITE_CONTACTS.F);
  assert.ok(DRIVE_SPRITE_CONTACTS.RL);
});

test('computeRigidTransform returns valid result', () => {
  const srcR = { x: 0.595 * 512, y: 0.915 * 288 };
  const srcF = { x: 0.855 * 512, y: 0.530 * 288 };
  const srcRL = { x: 0.135 * 512, y: 0.855 * 288 };
  const result = computeRigidTransform(srcR, srcF, srcRL, 100, 200, 150, 190, 200, 512, 288);
  assert.ok(Number.isFinite(result.spriteScale));
  assert.ok(Number.isFinite(result.rot));
  assert.ok(Number.isFinite(result.drawW));
  assert.ok(Number.isFinite(result.drawH));
});

test('rigid transform accepts a left-pointing projected axle without changing body scale', () => {
  const srcR = { x: 0.595 * 512, y: 0.915 * 288 };
  const srcF = { x: 0.855 * 512, y: 0.530 * 288 };
  const srcRL = { x: 0.135 * 512, y: 0.855 * 288 };

  const rightFacing = computeRigidTransform(srcR, srcF, srcRL, 220, 180, 280, 170, 190, 512, 288);
  const leftFacing = computeRigidTransform(srcR, srcF, srcRL, 220, 180, 160, 190, 190, 512, 288);

  assert.equal(rightFacing.validAxis, true);
  assert.equal(leftFacing.validAxis, true);
  assert.equal(leftFacing.px, 220);
  assert.equal(leftFacing.py, 180);
  assert.equal(leftFacing.spriteScale, rightFacing.spriteScale);
  assert.equal(leftFacing.drawW, rightFacing.drawW);
  assert.equal(leftFacing.drawH, rightFacing.drawH);
  assert.ok(Math.abs(Math.abs(leftFacing.rot - rightFacing.rot) - Math.PI) < 0.15);
});

test('degenerate projected axle keeps the rear pivot and intended body scale', () => {
  const result = computeRigidTransform(
    { x: 300, y: 260 }, { x: 430, y: 150 }, {},
    120, 210, 120, 210, 180, 512, 288
  );
  assert.equal(result.validAxis, false);
  assert.equal(result.px, 120);
  assert.equal(result.py, 210);
  assert.equal(result.spriteScale, 180 / 512);
});

test('mapContact returns finite coordinates', () => {
  const srcR = { x: 0.595 * 512, y: 0.915 * 288 };
  const result = mapContact({ x: srcR.x + 10, y: srcR.y + 5 }, srcR, 1.0, 0.1, 100, 200);
  assert.ok(Number.isFinite(result.x));
  assert.ok(Number.isFinite(result.y));
});

test('computeRearFarPoint places RL perpendicular to the axle at trackWidth', () => {
  // Straight axle along +Z: R at (0, 0), F at (0, 2.6). trackWidth 1.4.
  // axleDX = 0, axleDZ = 2.6. RL should be at (-1.4, 0) (far side = -X).
  const far = computeRearFarPoint(0, 0, 0, 2.6, 1.4);
  assert.equal(far.x, -1.4);
  assert.equal(far.z, 0);

  // Angled axle: R at (0, 0), F at (1, 2.6). trackWidth 1.4.
  // axleDX = 1, axleDZ = 2.6, length ≈ 2.782.
  // rearFarZ = 0 + (1/2.782)*1.4 ≈ 0.503
  // rearFarX = 0 - (2.6/2.782)*1.4 ≈ -1.310
  const far2 = computeRearFarPoint(0, 0, 1, 2.6, 1.4);
  assert.ok(Math.abs(far2.z - 0.503) < 0.01);
  assert.ok(Math.abs(far2.x - (-1.310)) < 0.01);

  // Offset R: R at (3, 5), F at (4, 7.6). Same axle as above, shifted.
  const far3 = computeRearFarPoint(3, 5, 4, 7.6, 1.4);
  assert.ok(Math.abs(far3.z - 5.503) < 0.01);
  assert.ok(Math.abs(far3.x - (3 - 1.310)) < 0.01);
});
test('rigid transform scale follows projected R-F wheelbase, not an unrelated width estimate', () => {
  const srcR = { x: 0.595 * 512, y: 0.915 * 288 };
  const srcF = { x: 0.855 * 512, y: 0.530 * 288 };
  const srcLen = Math.hypot(srcF.x - srcR.x, srcF.y - srcR.y);
  const shortAxis = computeRigidTransform(srcR, srcF, {}, 100, 200, 160, 180, 190, 512, 288);
  const longAxis = computeRigidTransform(srcR, srcF, {}, 100, 200, 220, 180, 190, 512, 288);
  const shortLen = Math.hypot(60, -20);
  const longLen = Math.hypot(120, -20);

  assert.ok(Math.abs(shortAxis.spriteScale - shortLen / srcLen) < 1e-12);
  assert.ok(Math.abs(longAxis.spriteScale - longLen / srcLen) < 1e-12);
  assert.ok(longAxis.spriteScale > shortAxis.spriteScale);
});

test('rigid transform pins both R and F to the projected axle when it points left', () => {
  const srcR = { x: 0.595 * 512, y: 0.915 * 288 };
  const srcF = { x: 0.855 * 512, y: 0.530 * 288 };
  const transform = computeRigidTransform(srcR, srcF, {}, 220, 180, 160, 190, 190, 512, 288);
  const mappedR = mapContact(srcR, srcR, transform.spriteScale, transform.rot, transform.px, transform.py);
  const mappedF = mapContact(srcF, srcR, transform.spriteScale, transform.rot, transform.px, transform.py);
  assert.ok(Math.abs(mappedR.x - 220) < 1e-9 && Math.abs(mappedR.y - 180) < 1e-9);
  assert.ok(Math.abs(mappedF.x - 160) < 1e-9 && Math.abs(mappedF.y - 190) < 1e-9);
});
