// tests/unit/drive/rear-far-consistency.test.js
// Regression: cameraRearFar (solver rearFar anchor) and gRearFarP (RL tgt
// marker drawn on screen) must be computed from the same axle geometry.
//
// Bug: cameraRearFar was rooted at motion.carXW (car centre) while gRearP was
// rooted at roadXAt(carZ) + carLatOff (rear axle WITH lateral offset). At
// lateral movement those bases differ, so the axle vector (axleDX) differed
// and the two RL targets diverged — the solver's rearFar no longer matched
// the on-screen RL tgt, and a spurious rlError appeared.
//
// Fix: both use the shared axle geometry rooted at the rear axle:
//   rearX = roadXAt(carZ) + carLatOff
//   frontX = roadXAt(carZ + DRIVE_WHEELBASE) + frontLatOff
// via computeRearFarPoint(rearX, rearZ, frontX, frontZ, trackWidth).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeRearFarPoint } from '../../../src/drive/car.js';
import { roadXAt } from '../../../src/drive/road.js';
import { DRIVE_REAR_TRACK_WIDTH, DRIVE_WHEELBASE } from '../../../src/drive/motion.js';

// Mirror of the shared axle geometry in plugin.js drawDrive() (both camera
// pose anchors and the RL tgt marker use these exact variables).
function axleFromMotion(carZW, carXW, carLatOff, frontLatOff) {
  const rearZ = carZW;
  const frontZ = carZW + DRIVE_WHEELBASE;
  const rearX = roadXAt(rearZ) + carLatOff;
  const frontX = roadXAt(frontZ) + frontLatOff;
  const axleDX = frontX - rearX;
  const axleDZ = frontZ - rearZ;
  const axleLength = Math.max(1e-6, Math.hypot(axleDX, axleDZ));
  const rearFarZ = rearZ + (axleDX / axleLength) * DRIVE_REAR_TRACK_WIDTH;
  const rearFarX = rearX - (axleDZ / axleLength) * DRIVE_REAR_TRACK_WIDTH;
  return { rearZ, frontZ, rearX, frontX, axleDX, axleDZ, axleLength, rearFarX, rearFarZ };
}

test('rear-far: plugin axle geometry == computeRearFarPoint (drift, frontLatOff != carLatOff)', () => {
  // Lateral drift: rear at 0.8, front predicted at 0.93.
  const carZW = 100;
  const carXW = roadXAt(carZW) + 1.0; // car centre, differs from rear axle
  const carLatOff = 0.8;
  const frontLatOff = 0.93;

  const axle = axleFromMotion(carZW, carXW, carLatOff, frontLatOff);
  const far = computeRearFarPoint(
    axle.rearX,
    carZW,
    axle.frontX,
    axle.frontZ,
    DRIVE_REAR_TRACK_WIDTH
  );

  // The shared geometry and computeRearFarPoint must agree exactly.
  assert.ok(Math.abs(far.x - axle.rearFarX) < 1e-9, `far.x ${far.x} != ${axle.rearFarX}`);
  assert.ok(Math.abs(far.z - axle.rearFarZ) < 1e-9, `far.z ${far.z} != ${axle.rearFarZ}`);
});

test('rear-far: old carXW-rooted calc diverges at lateral movement; new matches computeRearFarPoint', () => {
  const carZW = 100;
  const carXW = roadXAt(carZW) + 1.0; // car centre (old cameraRear root)
  const carLatOff = 0.8;             // rear axle root
  const frontLatOff = 0.93;

  // Old cameraRearFar (rooted at carXW, axle from cameraFront.x - carXW).
  const oldAxleDX = (roadXAt(carZW + DRIVE_WHEELBASE) + frontLatOff) - carXW;
  const oldAxleDZ = DRIVE_WHEELBASE;
  const oldAxleLength = Math.max(1e-6, Math.hypot(oldAxleDX, oldAxleDZ));
  const oldFarX = carXW - (oldAxleDZ / oldAxleLength) * DRIVE_REAR_TRACK_WIDTH;

  // New cameraRearFar (rooted at rearX = roadXAt(carZ) + carLatOff).
  const axle = axleFromMotion(carZW, carXW, carLatOff, frontLatOff);
  const far = computeRearFarPoint(
    axle.rearX,
    carZW,
    axle.frontX,
    axle.frontZ,
    DRIVE_REAR_TRACK_WIDTH
  );

  // The car centre and rear axle differ, so old and new must differ.
  assert.ok(
    Math.abs(carXW - (roadXAt(carZW) + carLatOff)) > 1e-9,
    'test setup: carXW != rearX (requires lateral offset)'
  );
  assert.ok(
    Math.abs(oldFarX - axle.rearFarX) > 1e-9,
    'old carXW-rooted RL x must differ from new rear-axle RL x at lateral movement'
  );

  // And the new one equals computeRearFarPoint.
  assert.ok(Math.abs(far.x - axle.rearFarX) < 1e-9);
  assert.ok(Math.abs(far.z - axle.rearFarZ) < 1e-9);
});

test('rear-far: zero lateral offset (carXW == rearX) old and new coincide', () => {
  const carZW = 100;
  const carLatOff = 0;
  const frontLatOff = 0;
  const carXW = roadXAt(carZW) + carLatOff; // centre == rear axle when offset 0

  // Old cameraRearFar (rooted at carXW).
  const oldAxleDX = (roadXAt(carZW + DRIVE_WHEELBASE) + frontLatOff) - carXW;
  const oldAxleDZ = DRIVE_WHEELBASE;
  const oldAxleLength = Math.max(1e-6, Math.hypot(oldAxleDX, oldAxleDZ));
  const oldFarX = carXW - (oldAxleDZ / oldAxleLength) * DRIVE_REAR_TRACK_WIDTH;
  const oldFarZ = carZW + (oldAxleDX / oldAxleLength) * DRIVE_REAR_TRACK_WIDTH;

  // New cameraRearFar (rooted at rearX = roadXAt(carZ) + carLatOff).
  const axle = axleFromMotion(carZW, carXW, carLatOff, frontLatOff);
  const far = computeRearFarPoint(
    axle.rearX,
    carZW,
    axle.frontX,
    axle.frontZ,
    DRIVE_REAR_TRACK_WIDTH
  );

  // When carXW == rearX, old and new must coincide.
  assert.ok(Math.abs(oldFarX - far.x) < 1e-9, `old ${oldFarX} != new ${far.x}`);
  assert.ok(Math.abs(oldFarZ - far.z) < 1e-9, `old z ${oldFarZ} != new ${far.z}`);

  // And new equals computeRearFarPoint.
  assert.ok(Math.abs(far.x - axle.rearFarX) < 1e-9);
  assert.ok(Math.abs(far.z - axle.rearFarZ) < 1e-9);
});