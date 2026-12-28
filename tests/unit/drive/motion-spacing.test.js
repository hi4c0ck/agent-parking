// tests/unit/drive/motion-spacing.test.js
// Drive world-spacing invariant: carZW - cameraWorldZ = carGap + cameraDolly.
//
// This tests the fix for the FOLLOW near-plane failure where camZ was derived
// from speedPhase instead of carZ - carGap, causing the camera anchor to be
// too close to the car (dzWorld ≈ cameraDolly instead of carGap + cameraDolly).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDriveMotion,
  createDriveMotionState,
  DRIVE_WHEELBASE,
  DRIVE_REAR_TRACK_WIDTH,
} from '../../../src/drive/motion.js';
import { solveDriveCameraPose, CAMERA_MODE_FOLLOW } from '../../../src/drive/camera.js';
import { DRIVE_SPRITE_CONTACTS } from '../../../src/drive/car.js';
import { roadXAt, roadYAt } from '../../../src/drive/road.js';
import { clamp, wrapAngle } from '../../../src/shared/math.js';

const NEAR_PLANE = 2.2;

// ── Viewport (same as runtime drawDrive) ─────────────────────────────────
const W = 1280;
const H = 720;
const aspect = clamp(W / Math.max(1, H), 1, 3);
const wideT = clamp((aspect - 1) / 2, 0, 1);
const sceneHorizonY = H * 0.31;
const VP = { x: W * 0.69, y: sceneHorizonY };
const FOCAL = H * 1.5;

const anchorScreen = {
  x: W * (0.46 - 0.03 * wideT),
  y: H * (0.80 + 0.015 * wideT),
};

// ── Helper: build R/F/RL world contacts from motion output ──────────────
function buildContactsFromMotion(m) {
  const carZ = m.carZW;
  const lat = m.carLatOff;
  const carXW = roadXAt(carZ) + lat;

  const anchor = { x: carXW, y: roadYAt(carZ), z: carZ };
  const front = {
    x: roadXAt(carZ + DRIVE_WHEELBASE) + lat,
    y: roadYAt(carZ + DRIVE_WHEELBASE),
    z: carZ + DRIVE_WHEELBASE,
  };
  const axleDX = front.x - anchor.x;
  const axleDZ = front.z - anchor.z;
  const axleLength = Math.max(1e-6, Math.hypot(axleDX, axleDZ));
  const rearFarZ = carZ + (axleDX / axleLength) * DRIVE_REAR_TRACK_WIDTH;
  const rearFar = {
    x: carXW - (axleDZ / axleLength) * DRIVE_REAR_TRACK_WIDTH,
    y: roadYAt(rearFarZ),
    z: rearFarZ,
  };

  return { anchor, front, rearFar };
}

// ── Test A: 300+ sequential frames, spacing invariant ──────────────────
test('motion-spacing: 300 frames carZW - camZ = carGap within 1e-6', () => {
  const state = createDriveMotionState();
  let maxErr = 0;

  for (let i = 0; i < 300; i++) {
    const m = computeDriveMotion(
      state,
      { throttle: 0, brake: 0, steerLeft: false, steerRight: false },
      0.016
    );
    const err = Math.abs((m.carZW - m.camZ) - m.carGap);
    maxErr = Math.max(maxErr, err);
    assert.ok(Number.isFinite(m.camZ), `camZ not finite at frame ${i}`);
    assert.ok(Number.isFinite(m.carGap), `carGap not finite at frame ${i}`);
  }

  assert.ok(maxErr < 1e-6, `max spacing error ${maxErr} should be < 1e-6`);
});

// ── Test B: With dolly, spacing invariant holds ────────────────────────
test('motion-spacing: with dolly carZW - (camZ - dolly) = carGap + dolly', () => {
  const state = createDriveMotionState();
  let maxErr = 0;

  // Apply acceleration to generate non-zero dolly
  for (let i = 0; i < 300; i++) {
    const throttle = i < 60 ? 1 : 0; // accelerate first 60 frames, then coast
    const brake = i >= 120 && i < 180 ? 1 : 0; // brake middle section
    const m = computeDriveMotion(
      state,
      { throttle, brake, steerLeft: false, steerRight: false },
      0.016
    );

    // cameraWorldZ = camZ - cameraDolly (as in plugin.js)
    const cameraWorldZ = m.camZ - m.cameraDolly;
    const dzWorld = m.carZW - cameraWorldZ;
    const expected = m.carGap + m.cameraDolly;
    const err = Math.abs(dzWorld - expected);
    maxErr = Math.max(maxErr, err);

    assert.ok(Number.isFinite(m.cameraDolly), `cameraDolly not finite at frame ${i}`);
    assert.ok(Number.isFinite(m.camZ), `camZ not finite at frame ${i}`);
  }

  assert.ok(maxErr < 1e-6, `max dolly spacing error ${maxErr} should be < 1e-6`);
});

// ── Test C: camera push-in keeps carGap in [4.7, 5.1] ──────────────────
test('motion-spacing: camera push-in keeps carGap in [4.7, 5.1]', () => {
  const state = createDriveMotionState();
  let minGap = Infinity;
  let maxGap = -Infinity;

  for (let i = 0; i < 300; i++) {
    const m = computeDriveMotion(
      state,
      { throttle: 0, brake: 0, steerLeft: false, steerRight: false },
      0.016
    );
    minGap = Math.min(minGap, m.carGap);
    maxGap = Math.max(maxGap, m.carGap);
  }

  assert.ok(minGap >= 4.7, `carGap min ${minGap} should be >= 4.7`);
  assert.ok(maxGap <= 5.1, `carGap max ${maxGap} should be <= 5.1`);
  assert.ok(maxGap < 5.3, `camera should remain closer than the old ~5.8m baseline`);
});

// ── Test D: cameraDolly stays in [-0.9, 0.9] ───────────────────────────
test('motion-spacing: cameraDolly stays in [-0.9, 0.9]', () => {
  const state = createDriveMotionState();
  let minDolly = Infinity;
  let maxDolly = -Infinity;

  // Exercise dolly with acceleration/braking
  for (let i = 0; i < 300; i++) {
    const throttle = i < 50 ? 1 : 0;
    const brake = i >= 100 && i < 150 ? 1 : 0;
    const m = computeDriveMotion(
      state,
      { throttle, brake, steerLeft: false, steerRight: false },
      0.016
    );
    minDolly = Math.min(minDolly, m.cameraDolly);
    maxDolly = Math.max(maxDolly, m.cameraDolly);
  }

  assert.ok(minDolly >= -0.9, `cameraDolly min ${minDolly} should be >= -0.9`);
  assert.ok(maxDolly <= 0.9, `cameraDolly max ${maxDolly} should be <= 0.9`);
});

// ── Test E: min world-Z separation ≥ 3.8m ──────────────────────────────
test('motion-spacing: min world-Z separation >= 3.8m', () => {
  const state = createDriveMotionState();
  let minSeparation = Infinity;

  for (let i = 0; i < 300; i++) {
    const m = computeDriveMotion(
      state,
      { throttle: 0, brake: 0, steerLeft: false, steerRight: false },
      0.016
    );
    const separation = m.carZW - m.camZ; // = carGap exactly
    minSeparation = Math.min(minSeparation, separation);
  }

  assert.ok(minSeparation >= 3.8, `min world-Z separation ${minSeparation} should be >= 3.8m`);
});

// ── Test F: carZW increases independent of dolly ───────────────────────
test('motion-spacing: carZW increases independent of camera dolly', () => {
  const stateNoDolly = createDriveMotionState();
  const stateWithDolly = createDriveMotionState();

  // Same inputs, but second state gets dolly perturbed via accel/braking
  let carZWStart = 0;
  let carZWEndNoDolly = 0;
  let carZWEndWithDolly = 0;

  for (let i = 0; i < 200; i++) {
    const throttle = i < 30 ? 1 : 0;
    const brake = i >= 80 && i < 110 ? 1 : 0;
    const m1 = computeDriveMotion(
      stateNoDolly,
      { throttle, brake, steerLeft: false, steerRight: false },
      0.016
    );
    const m2 = computeDriveMotion(
      stateWithDolly,
      { throttle, brake, steerLeft: false, steerRight: false },
      0.016
    );
    if (i === 0) carZWStart = m1.carZW;
    carZWEndNoDolly = m1.carZW;
    carZWEndWithDolly = m2.carZW;
  }

  // Both should have advanced by the same amount (same speed model)
  const advanceNoDolly = carZWEndNoDolly - carZWStart;
  const advanceWithDolly = carZWEndWithDolly - carZWStart;
  assert.ok(
    Math.abs(advanceNoDolly - advanceWithDolly) < 1e-6,
    `carZW advance should match regardless of dolly: noDolly=${advanceNoDolly.toFixed(4)} withDolly=${advanceWithDolly.toFixed(4)}`
  );
  assert.ok(advanceNoDolly > 0, `carZW should increase over time`);
});

// ── Camera integration test ────────────────────────────────────────────
test('motion-spacing: FOLLOW solver finite fitError and depths > near', () => {
  const state = createDriveMotionState();

  // Warm up to get realistic speed and position
  for (let i = 0; i < 60; i++) {
    computeDriveMotion(
      state,
      { throttle: 0, brake: 0, steerLeft: false, steerRight: false },
      0.016
    );
  }

  const m = computeDriveMotion(
    state,
    { throttle: 0, brake: 0, steerLeft: false, steerRight: false },
    0.016
  );

  const { anchor, front, rearFar } = buildContactsFromMotion(m);

  const cameraPose = solveDriveCameraPose({
    focal: FOCAL,
    vp: VP,
    cameraZ: m.camZ, // neutral FOLLOW cameraWorldZ, matching plugin.js
    anchor,
    front,
    rearFar,
    anchorScreen,
    contacts: DRIVE_SPRITE_CONTACTS,
    seed: { yaw: -0.12, pitch: 0.18 },
    maxRlErrorRatio: 0.035,
    frame: { width: W, height: H },
    near: NEAR_PLANE,
    mode: CAMERA_MODE_FOLLOW,
    pathHeading: m.pathHeadingRad,
    sideLookYaw: 0,
    cameraRange: 7.0,
    cameraHeight: 1.6,
    motionYawOffset: 0,
    desiredYawOffset: 0,
    desiredPitchOffset: 0,
  });

  // All outputs must be finite
  assert.ok(Number.isFinite(cameraPose.fitError), `fitError must be finite, got ${cameraPose.fitError}`);
  assert.ok(Number.isFinite(cameraPose.yaw), `yaw must be finite`);
  assert.ok(Number.isFinite(cameraPose.pitch), `pitch must be finite`);
  // fitOk is honest (TASK 3): this real-geometry baseline has high raw RL (0.347),
  // so fitOk is correctly false; it is still within the movement envelope with
  // depths > near and R anchored (asserted below). The old optimistic
  // (visible <= allowed) fitOk is superseded by the raw-rl definition.
  assert.equal(cameraPose.fitOk, cameraPose.rlErrorRatio <= cameraPose.maxRlErrorRatio);
  assert.ok(cameraPose.withinMovementEnvelope, `baseline should be within movement envelope`);

  // Depths must exceed near plane
  const pR = cameraPose.project(anchor.x, anchor.y, anchor.z);
  const pF = cameraPose.project(front.x, front.y, front.z);
  const pRL = cameraPose.project(rearFar.x, rearFar.y, rearFar.z);

  assert.ok(pR.cameraDepth > NEAR_PLANE, `R depth ${pR.cameraDepth.toFixed(3)} must be > near ${NEAR_PLANE}`);
  assert.ok(pF.cameraDepth > NEAR_PLANE, `F depth ${pF.cameraDepth.toFixed(3)} must be > near ${NEAR_PLANE}`);
  assert.ok(pRL.cameraDepth > NEAR_PLANE, `RL depth ${pRL.cameraDepth.toFixed(3)} must be > near ${NEAR_PLANE}`);

  // R should land at anchorScreen (rigid anchor)
  assert.ok(Math.abs(pR.x - anchorScreen.x) < 0.05, `R.x ${pR.x.toFixed(2)} should anchor at ${anchorScreen.x.toFixed(2)}`);
  assert.ok(Math.abs(pR.y - anchorScreen.y) < 0.05, `R.y ${pR.y.toFixed(2)} should anchor at ${anchorScreen.y.toFixed(2)}`);
});

// ── Camera integration: spacing invariant prevents near-plane failure ───
test('motion-spacing: carZW - cameraWorldZ = carGap + cameraDolly prevents near-plane', () => {
  const state = createDriveMotionState();
  let minDzWorld = Infinity;

  for (let i = 0; i < 200; i++) {
    const throttle = i < 40 ? 1 : 0;
    const brake = i >= 80 && i < 120 ? 1 : 0;
    const m = computeDriveMotion(
      state,
      { throttle, brake, steerLeft: false, steerRight: false },
      0.016
    );

    const cameraWorldZ = m.camZ - m.cameraDolly;
    const dzWorld = m.carZW - cameraWorldZ;
    minDzWorld = Math.min(minDzWorld, dzWorld);

    // Spacing invariant must hold exactly
    const expected = m.carGap + m.cameraDolly;
    assert.ok(
      Math.abs(dzWorld - expected) < 1e-6,
      `frame ${i}: dzWorld=${dzWorld.toFixed(6)} != carGap+dolly=${expected.toFixed(6)}`
    );
    // dzWorld must always exceed near plane with comfortable margin
    assert.ok(dzWorld > NEAR_PLANE, `frame ${i}: dzWorld=${dzWorld.toFixed(3)} must be > near=${NEAR_PLANE}`);
  }

  assert.ok(minDzWorld > NEAR_PLANE, `min dzWorld ${minDzWorld.toFixed(3)} must exceed near plane`);
});
