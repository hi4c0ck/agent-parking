// Stable FOLLOW director regression tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  updateShotDirector,
  createShotDirectorState,
  resetShotDirector,
  SHOT_MODE_FOLLOW,
} from '../../../src/drive/shot-director.js';

const activeRoadMetrics = {
  dt: 1 / 30,
  previewHeadingDelta: 0.8,
  roadCurvatureInvM: 0.05,
  yawRateRadS: 0.9,
  lateralAccelMps2: 10,
  longitudinalAccelMps2: 8,
  roadGradeRad: 0.2,
};

test('FOLLOW intent remains neutral when the world-space axle already defines heading', () => {
  const state = createShotDirectorState();
  const intent = updateShotDirector(state, activeRoadMetrics);
  assert.equal(intent.mode, SHOT_MODE_FOLLOW);
  assert.equal(intent.sideLookYaw, 0);
  assert.equal(intent.sideLookYawTarget, 0);
  assert.equal(intent.cameraRangeTarget, 1);
  assert.equal(intent.pitchOffset, 0);
});

test('different frame rates and changing motion telemetry cannot create camera scene changes', () => {
  for (const dt of [1 / 30, 1 / 60]) {
    const state = createShotDirectorState();
    for (let i = 0; i < 500; i++) {
      const intent = updateShotDirector(state, { ...activeRoadMetrics, dt, previewHeadingDelta: i % 2 ? 0.9 : -0.9 });
      assert.equal(intent.mode, SHOT_MODE_FOLLOW);
      assert.equal(intent.sideLookYaw, 0);
      assert.equal(intent.cameraRangeTarget, 1);
      assert.equal(intent.pitchOffset, 0);
    }
  }
});

test('reset restores neutral FOLLOW intent', () => {
  const state = createShotDirectorState();
  updateShotDirector(state, activeRoadMetrics);
  resetShotDirector(state);
  assert.equal(state.mode, SHOT_MODE_FOLLOW);
  assert.equal(state.sideLookYaw, 0);
  assert.equal(state.cameraRangeTarget, 1);
  assert.equal(state.pitchOffset, 0);
});
