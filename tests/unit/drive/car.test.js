// tests/unit/drive/car.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DRIVE_SPRITE_CONTACTS, computeRigidTransform, mapContact, computeRearFarPoint } from '../../../src/drive/car.js';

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