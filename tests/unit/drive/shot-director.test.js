// tests/unit/drive/shot-director.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  updateShotDirector,
  createShotDirectorState,
  SHOT_MODE_FOLLOW,
  SHOT_MODE_APPROACH,
  SHOT_MODE_SWEEP,
  SHOT_MODE_HOLD,
  SHOT_MODE_RECOVER,
  SIDE_LOOK_YAW_RAD_MIN,
  SIDE_LOOK_YAW_RAD_MAX,
  SHOT_WINDOWS,
} from '../../../src/drive/shot-director.js';

// ── G. Deterministic launch by world progress ──────────────────────

test('shot director: same carZ gives same mode (deterministic)', () => {
  const state1 = createShotDirectorState();
  const state2 = createShotDirectorState();

  const r1 = updateShotDirector(state1, 100, []);
  const r2 = updateShotDirector(state2, 100, []);

  assert.equal(r1.mode, r2.mode);
  assert.equal(r1.side, r2.side);
  assert.equal(r1.sideLookYawTarget, r2.sideLookYawTarget);
});

test('shot director: no random jumps between frames', () => {
  const state = createShotDirectorState();
  let prevMode = null;
  let transitions = 0;

  for (let z = 0; z <= 1200; z += 1) {
    const r = updateShotDirector(state, z, []);
    if (prevMode !== null && r.mode !== prevMode) {
      transitions++;
    }
    prevMode = r.mode;
  }

  // Expected transitions: FOLLOW→APPROACH→SWEEP→HOLD→RECOVER→FOLLOW for each window.
  // 6 windows × 5 transitions = 30 max. Allow some tolerance.
  assert.ok(transitions <= 40, `too many mode transitions: ${transitions}`);
});

test('shot director: same position → same mode regardless of call history', () => {
  // state1: fresh, first call at z=200 (not in any window)
  const state1 = createShotDirectorState();
  const r1 = updateShotDirector(state1, 200, []);

  // state2: progressed through the first left shot window (60-110),
  // then through recovery, ending back at FOLLOW before z=200.
  const state2 = createShotDirectorState();
  for (let z = 50; z <= 160; z += 5) {
    updateShotDirector(state2, z, []);
  }
  // state2 should be back to FOLLOW by z=160 (recovery ends at 110+12+7+14=143).
  const r2 = updateShotDirector(state2, 200, []);

  // z=200 is not in any shot window; both should be FOLLOW.
  assert.equal(r1.mode, r2.mode);
  assert.equal(r1.mode, SHOT_MODE_FOLLOW);
});

// ── H. Left side-look sequence ─────────────────────────────────────

test('shot director: left side-look follows APPROACH→SWEEP→HOLD→RECOVER→FOLLOW', () => {
  const state = createShotDirectorState();
  const modes = [];

  // Drive through the first left shot window (z=60 to 110).
  for (let z = 50; z <= 140; z += 2) {
    const r = updateShotDirector(state, z, []);
    modes.push(r.mode);
  }

  // Should see APPROACH, SWEEP, HOLD, RECOVER in sequence.
  const hasApproach = modes.includes(SHOT_MODE_APPROACH);
  const hasSweep = modes.includes(SHOT_MODE_SWEEP);
  const hasHold = modes.includes(SHOT_MODE_HOLD);
  const hasRecover = modes.includes(SHOT_MODE_RECOVER);
  const hasFollow = modes.includes(SHOT_MODE_FOLLOW);

  assert.ok(hasApproach, 'should enter APPROACH');
  assert.ok(hasSweep, 'should enter SWEEP');
  assert.ok(hasHold, 'should enter HOLD');
  assert.ok(hasRecover, 'should enter RECOVER');
  assert.ok(hasFollow, 'should return to FOLLOW');
});

test('shot director: left side-look target angle 50-60 degrees', () => {
  const state = createShotDirectorState();

  // Enter the left window at z=60.
  for (let z = 50; z <= 70; z += 1) {
    const r = updateShotDirector(state, z, []);
    if (r.mode !== SHOT_MODE_FOLLOW) {
      // sideLookYawTarget should be negative (left) and in 50-60 deg range.
      const absDeg = Math.abs(r.sideLookYawTarget * 180 / Math.PI);
      assert.ok(absDeg >= 50 && absDeg <= 60,
        `left sideLookYawTarget ${absDeg.toFixed(1)}° should be 50-60°`);
      assert.ok(r.sideLookYawTarget < 0, 'left look should have negative yaw');
      assert.equal(r.side, -1, 'left side should be -1');
      break;
    }
  }
});

// ── I. Right side-look sequence ────────────────────────────────────

test('shot director: right side-look follows same sequence in opposite direction', () => {
  const state = createShotDirectorState();
  const modes = [];

  // Drive through the first right shot window (z=220 to 270).
  for (let z = 210; z <= 290; z += 2) {
    const r = updateShotDirector(state, z, []);
    modes.push(r.mode);
  }

  assert.ok(modes.includes(SHOT_MODE_APPROACH), 'should enter APPROACH for right look');
  assert.ok(modes.includes(SHOT_MODE_SWEEP), 'should enter SWEEP for right look');
  assert.ok(modes.includes(SHOT_MODE_HOLD), 'should enter HOLD for right look');
  assert.ok(modes.includes(SHOT_MODE_RECOVER), 'should enter RECOVER for right look');
});

test('shot director: right side-look target angle 50-60 degrees, positive yaw', () => {
  const state = createShotDirectorState();

  // Enter the right window at z=220.
  for (let z = 210; z <= 230; z += 1) {
    const r = updateShotDirector(state, z, []);
    if (r.mode !== SHOT_MODE_FOLLOW) {
      const absDeg = Math.abs(r.sideLookYawTarget * 180 / Math.PI);
      assert.ok(absDeg >= 50 && absDeg <= 60,
        `right sideLookYawTarget ${absDeg.toFixed(1)}° should be 50-60°`);
      assert.ok(r.sideLookYawTarget > 0, 'right look should have positive yaw');
      assert.equal(r.side, 1, 'right side should be +1');
      break;
    }
  }
});

// ── J. Repeatability ───────────────────────────────────────────────

test('shot director: same world position gives same shot phase', () => {
  const state1 = createShotDirectorState();
  const state2 = createShotDirectorState();

  // Drive both to z=100 (inside first left window).
  for (let i = 0; i < 10; i++) {
    updateShotDirector(state1, 50 + i * 5, []);
    updateShotDirector(state2, 50 + i * 5, []);
  }

  const r1 = updateShotDirector(state1, 100, []);
  const r2 = updateShotDirector(state2, 100, []);

  assert.equal(r1.mode, r2.mode);
  assert.equal(r1.phase, r2.phase);
  assert.equal(r1.sideLookYawTarget, r2.sideLookYawTarget);
});

// ── K. Side direction correctness ──────────────────────────────────

test('shot director: left orbit has negative side, right orbit has positive side', () => {
  const stateL = createShotDirectorState();
  const stateR = createShotDirectorState();

  // Left window at z=60-110
  for (let z = 50; z <= 100; z += 1) {
    const r = updateShotDirector(stateL, z, []);
    if (r.side !== 0) {
      assert.equal(r.side, -1, 'left window should have side=-1');
      break;
    }
  }

  // Right window at z=220-270
  for (let z = 210; z <= 260; z += 1) {
    const r = updateShotDirector(stateR, z, []);
    if (r.side !== 0) {
      assert.equal(r.side, 1, 'right window should have side=+1');
      break;
    }
  }
});

// ── L. Shot window coverage ────────────────────────────────────────

test('shot director: at least one left and one right side-look window', () => {
  const sides = new Set(SHOT_WINDOWS.map(w => w.side));
  assert.ok(sides.has(-1), 'at least one left side-look window');
  assert.ok(sides.has(1), 'at least one right side-look window');
});

test('shot director: all window look angles in 50-60 degree range', () => {
  for (const w of SHOT_WINDOWS) {
    const deg = Math.abs(w.lookYawDeg);
    assert.ok(deg >= 50 && deg <= 60,
      `window z=${w.zStart}-${w.zEnd} lookYawDeg=${w.lookYawDeg} should be 50-60`);
  }
});

// ── M. State constants ─────────────────────────────────────────────

test('shot director: side-look yaw rad range constants', () => {
  const minDeg = SIDE_LOOK_YAW_RAD_MIN * 180 / Math.PI;
  const maxDeg = SIDE_LOOK_YAW_RAD_MAX * 180 / Math.PI;
  assert.ok(minDeg >= 49 && minDeg <= 51, `SIDE_LOOK_YAW_RAD_MIN should be ~50°, got ${minDeg}`);
  assert.ok(maxDeg >= 59 && maxDeg <= 61, `SIDE_LOOK_YAW_RAD_MAX should be ~60°, got ${maxDeg}`);
});
