// tests/unit/drive/motion.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeDriveMotion } from '../../../src/drive/motion.js';

test('computeDriveMotion returns finite values', () => {
  const state = { speedPhase: 0, lastTs: null };
  const result = computeDriveMotion(state, { el: 5, tNow: 1000, aspect: 3 });
  assert.ok(Number.isFinite(result.camZ));
  assert.ok(Number.isFinite(result.carZ));
  assert.ok(Number.isFinite(result.speedN));
  assert.ok(Number.isFinite(result.carGap));
  assert.ok(Number.isFinite(result.roadGradeN));
});

test('computeDriveMotion updates state', () => {
  const state = { speedPhase: 0, lastTs: null };
  computeDriveMotion(state, { el: 5, tNow: 1000, aspect: 3 });
  assert.ok(Number.isFinite(state.speedPhase));
  assert.equal(state.lastTs, 1000);
});

test('computeDriveMotion second frame uses dt', () => {
  const state = { speedPhase: 0, lastTs: null };
  computeDriveMotion(state, { el: 5, tNow: 1000, aspect: 3 });
  const r2 = computeDriveMotion(state, { el: 5.1, tNow: 1016, aspect: 3 });
  assert.ok(Number.isFinite(r2.camZ));
  assert.ok(r2.camZ !== 0); // moved
});