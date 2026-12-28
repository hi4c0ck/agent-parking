// Distance-driven scene progression regression tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DRIVE_SCENE_DISTANCE_M,
  getDriveSceneState,
} from '../../../src/drive/scene-cycle.js';

test('scene state is deterministic for the same world distance', () => {
  assert.deepEqual(getDriveSceneState(123.4), getDriveSceneState(123.4));
});

test('scene index changes only after the configured road distance', () => {
  assert.equal(getDriveSceneState(DRIVE_SCENE_DISTANCE_M - 0.001).sceneIndex, 0);
  assert.equal(getDriveSceneState(DRIVE_SCENE_DISTANCE_M).sceneIndex, 1);
  assert.equal(getDriveSceneState(DRIVE_SCENE_DISTANCE_M * 2).sceneIndex, 2);
});

test('transition is quiet until the final 8 percent of a scene and then blends monotonically', () => {
  const start = DRIVE_SCENE_DISTANCE_M * 0.92;
  assert.equal(getDriveSceneState(start - 0.001).blend, 0);
  assert.equal(getDriveSceneState(start).blend, 0);
  const mid = getDriveSceneState(DRIVE_SCENE_DISTANCE_M * 0.96).blend;
  const late = getDriveSceneState(DRIVE_SCENE_DISTANCE_M * 0.99).blend;
  const end = getDriveSceneState(DRIVE_SCENE_DISTANCE_M - 1e-6).blend;
  assert.ok(mid > 0 && mid < late && late < end);
  assert.ok(end > 0.999);
});

test('invalid and negative distances resolve to the initial scene', () => {
  assert.equal(getDriveSceneState(Number.NaN).sceneIndex, 0);
  assert.equal(getDriveSceneState(-100).sceneIndex, 0);
});
