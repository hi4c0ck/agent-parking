// Metric-driven FOLLOW director regression tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  updateShotDirector,
  createShotDirectorState,
  resetShotDirector,
  SHOT_MODE_FOLLOW,
  MAX_SIDE_LOOK_RAD,
  MIN_CAMERA_RANGE,
} from '../../../src/drive/shot-director.js';

test('initial director output is neutral FOLLOW', () => {
  const intent = updateShotDirector(createShotDirectorState(), { dt: 1 / 60 });
  assert.equal(intent.mode, SHOT_MODE_FOLLOW);
  assert.equal(intent.sideLookYaw, 0);
  assert.equal(intent.cameraRangeTarget, 1);
  assert.equal(intent.pitchOffset, 0);
});

test('camera intent follows road metrics, not absolute route position', () => {
  const metrics = {
    dt: 1 / 30,
    previewHeadingDelta: 0.35,
    roadCurvatureInvM: 0.025,
    yawRateRadS: 0.2,
    lateralAccelMps2: 2.5,
  };
  const a = updateShotDirector(createShotDirectorState(), { ...metrics, carZ: 10 });
  const b = updateShotDirector(createShotDirectorState(), { ...metrics, carZ: 9000 });
  assert.equal(a.sideLookYaw, b.sideLookYaw);
  assert.ok(a.sideLookYaw > 0);
  assert.ok(Math.abs(a.sideLookYaw) <= MAX_SIDE_LOOK_RAD);
  assert.equal(a.mode, SHOT_MODE_FOLLOW);
});

test('left and right curves produce mirrored bounded targets', () => {
  const base = { dt: 1 / 30, longitudinalAccelMps2: 0, roadGradeRad: 0 };
  const left = updateShotDirector(createShotDirectorState(), {
    ...base,
    previewHeadingDelta: -0.5,
    roadCurvatureInvM: -0.03,
    yawRateRadS: -0.25,
    lateralAccelMps2: -3,
  });
  const right = updateShotDirector(createShotDirectorState(), {
    ...base,
    previewHeadingDelta: 0.5,
    roadCurvatureInvM: 0.03,
    yawRateRadS: 0.25,
    lateralAccelMps2: 3,
  });
  assert.ok(left.sideLookYaw < 0);
  assert.ok(right.sideLookYaw > 0);
  assert.ok(Math.abs(left.sideLookYaw + right.sideLookYaw) < 1e-9);
  assert.ok(Math.abs(left.sideLookYaw) <= MAX_SIDE_LOOK_RAD);
});

test('acceleration, lateral load and grade affect bounded framing', () => {
  const state = createShotDirectorState();
  const calm = updateShotDirector(state, {
    dt: 1 / 60,
    longitudinalAccelMps2: 0,
    lateralAccelMps2: 0,
    roadGradeRad: 0,
  });
  const active = updateShotDirector(state, {
    dt: 1 / 60,
    longitudinalAccelMps2: 7,
    lateralAccelMps2: 8,
    roadGradeRad: 0.18,
  });
  assert.ok(active.cameraRangeTarget < calm.cameraRangeTarget);
  assert.ok(active.cameraRangeTarget >= MIN_CAMERA_RANGE);
  assert.ok(Math.abs(active.pitchOffset) <= 0.045);
});

test('range filtering avoids a one-frame zoom jump', () => {
  const state = createShotDirectorState();
  const before = updateShotDirector(state, { dt: 1 / 60 });
  const after = updateShotDirector(state, {
    dt: 1 / 60,
    longitudinalAccelMps2: 8,
    lateralAccelMps2: 10,
  });
  assert.ok(Math.abs(after.cameraRangeTarget - before.cameraRangeTarget) < 0.01);
});

test('reset restores neutral FOLLOW intent', () => {
  const state = createShotDirectorState();
  updateShotDirector(state, {
    dt: 0.1,
    previewHeadingDelta: 0.8,
    roadCurvatureInvM: 0.04,
    longitudinalAccelMps2: 5,
  });
  resetShotDirector(state);
  assert.equal(state.mode, SHOT_MODE_FOLLOW);
  assert.equal(state.sideLookYaw, 0);
  assert.equal(state.cameraRangeTarget, 1);
  assert.equal(state.pitchOffset, 0);
});
