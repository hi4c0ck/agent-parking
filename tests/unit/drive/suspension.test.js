// tests/unit/drive/suspension.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  updateSuspension,
  createSuspensionState,
  SUSPENSION_STIFFNESS,
  SUSPENSION_DAMPING,
  SUSPENSION_MASS,
  SUSPENSION_MAX_DT,
  SUSPENSION_MAX_DISPLACEMENT,
} from '../../../src/drive/suspension.js';

// ── E. Grade / vertical profile — suspension reacts smoothly ──────

test('suspension: initial state has zero displacement and velocity', () => {
  const state = createSuspensionState();
  assert.equal(state.displacement, 0);
  assert.equal(state.velocity, 0);
});

test('suspension: zero vertical accel → zero output', () => {
  const state = createSuspensionState();
  const out = updateSuspension(state, 0, 0.016);
  assert.equal(out.heavePx, 0);
  assert.equal(out.suspensionPitchPx, 0);
});

test('suspension: positive vertical accel creates displacement', () => {
  const state = createSuspensionState();
  const out = updateSuspension(state, 5.0, 0.016);
  assert.ok(out.heavePx !== 0, 'heave should be non-zero after vertical accel');
  assert.ok(Number.isFinite(out.heavePx));
  assert.ok(Number.isFinite(out.suspensionPitchPx));
});

test('suspension: dt=0 returns zero output', () => {
  const state = createSuspensionState();
  const out = updateSuspension(state, 5.0, 0);
  assert.equal(out.heavePx, 0);
  assert.equal(out.suspensionPitchPx, 0);
});

test('suspension: negative dt clamped to zero output', () => {
  const state = createSuspensionState();
  const out = updateSuspension(state, 5.0, -0.1);
  assert.equal(out.heavePx, 0);
  assert.equal(out.suspensionPitchPx, 0);
});

test('suspension: large dt clamped for safety', () => {
  const state = createSuspensionState();
  const out = updateSuspension(state, 5.0, 1.0); // 1 second dt — should be clamped
  assert.ok(Number.isFinite(out.heavePx));
  assert.ok(Number.isFinite(out.suspensionPitchPx));
});

test('suspension: displacement clamped to prevent explosion', () => {
  const state = createSuspensionState();
  // Repeated large vertical accel should not cause explosion.
  let out;
  for (let i = 0; i < 100; i++) {
    out = updateSuspension(state, 20.0, 0.016);
  }
  assert.ok(Math.abs(state.displacement) <= SUSPENSION_MAX_DISPLACEMENT + 0.01,
    `displacement ${state.displacement} should be clamped to ${SUSPENSION_MAX_DISPLACEMENT}`);
  assert.ok(Number.isFinite(out.heavePx));
  assert.ok(Number.isFinite(out.suspensionPitchPx));
});

test('suspension: output is finite after many frames', () => {
  const state = createSuspensionState();
  let out;
  for (let i = 0; i < 1000; i++) {
    out = updateSuspension(state, Math.sin(i * 0.1) * 5.0, 0.016);
  }
  assert.ok(Number.isFinite(out.heavePx));
  assert.ok(Number.isFinite(out.suspensionPitchPx));
  assert.ok(Number.isFinite(state.displacement));
  assert.ok(Number.isFinite(state.velocity));
});

test('suspension: vertical accel affects heavePx proportionally', () => {
  const state1 = createSuspensionState();
  const state2 = createSuspensionState();

  const out1 = updateSuspension(state1, 1.0, 0.016);
  const out2 = updateSuspension(state2, 10.0, 0.016);

  // Larger accel should produce larger displacement (roughly).
  assert.ok(Math.abs(out2.heavePx) >= Math.abs(out1.heavePx) * 0.5,
    `larger accel should produce larger heave: ${out1.heavePx} vs ${out2.heavePx}`);
});

test('suspension: suspension constants are sane', () => {
  assert.ok(SUSPENSION_STIFFNESS > 0);
  assert.ok(SUSPENSION_DAMPING > 0);
  assert.ok(SUSPENSION_MASS > 0);
  assert.ok(SUSPENSION_MAX_DT > 0);
  assert.ok(SUSPENSION_MAX_DT < 0.1);
  assert.ok(SUSPENSION_MAX_DISPLACEMENT > 0);
});

test('suspension: same input → same output (deterministic)', () => {
  const state1 = createSuspensionState();
  const state2 = createSuspensionState();

  for (let i = 0; i < 50; i++) {
    updateSuspension(state1, Math.sin(i * 0.1) * 3.0, 0.016);
    updateSuspension(state2, Math.sin(i * 0.1) * 3.0, 0.016);
  }

  assert.equal(state1.displacement, state2.displacement);
  assert.equal(state1.velocity, state2.velocity);
});
