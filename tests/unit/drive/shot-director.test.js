// tests/unit/drive/shot-director.test.js
// Shot director: effective side-look interpolation across FOLLOW → APPROACH → SWEEP → HOLD → RECOVER → FOLLOW.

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
  SHOT_WINDOWS,
  SHOT_CYCLE_LENGTH,
  APPROACH_DIST_M,
  HOLD_DIST_M,
  RECOVER_DIST_M,
} from '../../../src/drive/shot-director.js';

const DEG = Math.PI / 180;

// First shot window: zStart=60, side=-1 (left), lookYawDeg=55
const firstWindow = SHOT_WINDOWS[0];
const peakTargetRad = (firstWindow.lookYawDeg * DEG) * firstWindow.side; // negative for left

// Helper: advance the shot director by calling updateShotDirector at each z.
function advanceTo(state, targetZ, step = 0.5) {
  let z = state.stateEnterZ || 0;
  // If we're in FOLLOW and haven't entered the window yet, jump to window start.
  if (state.mode === SHOT_MODE_FOLLOW && z < firstWindow.zStart) {
    z = firstWindow.zStart;
    // Force a call at zStart to trigger entry
    updateShotDirector(state, z, [{ distance: 0, heading: 0, curvature: 0, grade: 0 }]);
  }
  while (z < targetZ) {
    z = Math.min(z + step, targetZ);
    updateShotDirector(state, z, [{ distance: 0, heading: 0, curvature: 0, grade: 0 }]);
  }
  return updateShotDirector(state, targetZ, [{ distance: 0, heading: 0, curvature: 0, grade: 0 }]);
}

test('shot-director: initial state is FOLLOW with zero target', () => {
  const state = createShotDirectorState();
  const intent = updateShotDirector(state, 0, []);
  assert.equal(intent.mode, SHOT_MODE_FOLLOW);
  assert.equal(intent.sideLookYaw, 0);
  assert.equal(intent.sideLookYawTarget, 0);
  assert.equal(intent.phase, 0);
});

test('shot-director: APPROACH phase 0 → effective yaw 0', () => {
  const state = createShotDirectorState();
  // Enter the window at zStart
  const intent = advanceTo(state, firstWindow.zStart);
  assert.equal(intent.mode, SHOT_MODE_APPROACH, `expected APPROACH, got ${intent.mode}`);
  assert.equal(intent.phase, 0, `phase should be 0 at window start, got ${intent.phase}`);
  assert.ok(Math.abs(intent.sideLookYaw) < 1e-10, `effective yaw should be 0 at APPROACH phase 0, got ${intent.sideLookYaw}`);
  assert.equal(intent.side, firstWindow.side);
  assert.equal(intent.sideLookYawTarget, peakTargetRad);
});

test('shot-director: APPROACH phase 0.5 → effective yaw is half peak', () => {
  const state = createShotDirectorState();
  const midZ = firstWindow.zStart + APPROACH_DIST_M * 0.5; // z=66
  const intent = advanceTo(state, midZ);
  assert.equal(intent.mode, SHOT_MODE_APPROACH, `expected APPROACH, got ${intent.mode}`);
  assert.ok(Math.abs(intent.phase - 0.5) < 0.01, `phase should be ~0.5, got ${intent.phase}`);
  const expected = peakTargetRad * 0.5; // smoothstep01(0.5) = 0.5
  assert.ok(
    Math.abs(intent.sideLookYaw - expected) < 0.01,
    `effective yaw ${intent.sideLookYaw.toFixed(4)} should be ~half peak ${expected.toFixed(4)}`
  );
  // Target stays at full peak
  assert.equal(intent.sideLookYawTarget, peakTargetRad);
});

test('shot-director: APPROACH phase 1 → SWEEP starts, full peak angle', () => {
  const state = createShotDirectorState();
  const sweepZ = firstWindow.zStart + APPROACH_DIST_M; // z=72
  const intent = advanceTo(state, sweepZ);
  assert.equal(intent.mode, SHOT_MODE_SWEEP, `expected SWEEP, got ${intent.mode}`);
  assert.equal(intent.phase, 0, `SWEEP phase should reset to 0`);
  assert.ok(
    Math.abs(intent.sideLookYaw - peakTargetRad) < 0.01,
    `SWEEP effective yaw ${intent.sideLookYaw.toFixed(4)} should equal peak ${peakTargetRad.toFixed(4)}`
  );
});

test('shot-director: HOLD keeps full peak angle', () => {
  const state = createShotDirectorState();
  // z=84: SWEEP phase=1 → HOLD phase=0
  const holdEnterZ = firstWindow.zStart + APPROACH_DIST_M + APPROACH_DIST_M; // z=84
  let intent = advanceTo(state, holdEnterZ);
  assert.equal(intent.mode, SHOT_MODE_HOLD, `expected HOLD, got ${intent.mode}`);
  assert.ok(
    Math.abs(intent.sideLookYaw - peakTargetRad) < 0.01,
    `HOLD effective yaw ${intent.sideLookYaw.toFixed(4)} should equal peak ${peakTargetRad.toFixed(4)}`
  );

  // Mid-HOLD: still full peak
  const midHoldZ = holdEnterZ + HOLD_DIST_M * 0.5; // z=87.5
  intent = advanceTo(state, midHoldZ);
  assert.equal(intent.mode, SHOT_MODE_HOLD);
  assert.ok(
    Math.abs(intent.sideLookYaw - peakTargetRad) < 0.01,
    `mid-HOLD effective yaw should still be peak, got ${intent.sideLookYaw.toFixed(4)}`
  );
});

test('shot-director: RECOVER phase 0.5 → half peak angle', () => {
  const state = createShotDirectorState();
  const holdEnterZ = firstWindow.zStart + APPROACH_DIST_M + APPROACH_DIST_M; // z=84
  const recoverEnterZ = holdEnterZ + HOLD_DIST_M; // z=91
  advanceTo(state, recoverEnterZ);
  assert.equal(state.mode, SHOT_MODE_RECOVER);

  const midRecoverZ = recoverEnterZ + RECOVER_DIST_M * 0.5; // z=98
  const intent = advanceTo(state, midRecoverZ);
  assert.equal(intent.mode, SHOT_MODE_RECOVER);
  assert.ok(Math.abs(intent.phase - 0.5) < 0.01, `RECOVER phase should be ~0.5, got ${intent.phase}`);
  const expected = peakTargetRad * (1 - 0.5); // smoothstep01(0.5)=0.5, 1-0.5=0.5
  assert.ok(
    Math.abs(intent.sideLookYaw - expected) < 0.01,
    `RECOVER effective yaw ${intent.sideLookYaw.toFixed(4)} should be ~half peak ${expected.toFixed(4)}`
  );
});

test('shot-director: FOLLOW after recovery → effective yaw 0', () => {
  const state = createShotDirectorState();
  const recoverEnterZ = firstWindow.zStart + APPROACH_DIST_M + APPROACH_DIST_M + HOLD_DIST_M; // z=91
  const followZ = recoverEnterZ + RECOVER_DIST_M; // z=105
  const intent = advanceTo(state, followZ);
  assert.equal(intent.mode, SHOT_MODE_FOLLOW, `expected FOLLOW, got ${intent.mode}`);
  assert.equal(intent.sideLookYaw, 0, `FOLLOW effective yaw should be 0, got ${intent.sideLookYaw}`);
  assert.equal(intent.sideLookYawTarget, 0);
  assert.equal(intent.side, 0);
});

test('shot-director: positive side-look (right) follows same sequence mirrored', () => {
  const secondWindow = SHOT_WINDOWS[1]; // zStart=220, side=+1, lookYawDeg=55
  const peakRad = (secondWindow.lookYawDeg * DEG) * secondWindow.side; // positive

  const state = createShotDirectorState();
  // Jump to second window start
  let z = secondWindow.zStart;
  updateShotDirector(state, z, [{ distance: 0, heading: 0, curvature: 0, grade: 0 }]);
  assert.equal(state.mode, SHOT_MODE_APPROACH);
  assert.equal(state.side, +1);
  assert.equal(state.sideLookYawTarget, peakRad);

  // APPROACH phase 0.5 → half peak (positive)
  const midZ = secondWindow.zStart + APPROACH_DIST_M * 0.5;
  const intent = updateShotDirector(state, midZ, [{ distance: 0, heading: 0, curvature: 0, grade: 0 }]);
  assert.equal(intent.mode, SHOT_MODE_APPROACH);
  const expected = peakRad * 0.5;
  assert.ok(
    Math.abs(intent.sideLookYaw - expected) < 0.01,
    `positive APPROACH effective yaw ${intent.sideLookYaw.toFixed(4)} should be ~${expected.toFixed(4)}`
  );
  assert.ok(intent.sideLookYaw > 0, `right side-look effective yaw should be positive`);
});

test('shot-director: sideLookYawTarget never overwritten by interpolation', () => {
  const state = createShotDirectorState();
  const z = firstWindow.zStart;
  updateShotDirector(state, z, [{ distance: 0, heading: 0, curvature: 0, grade: 0 }]);
  // Mid-APPROACH: target stays at peak even though effective is interpolated
  const midZ = firstWindow.zStart + APPROACH_DIST_M * 0.3;
  const intent = updateShotDirector(state, midZ, [{ distance: 0, heading: 0, curvature: 0, grade: 0 }]);
  assert.equal(intent.sideLookYawTarget, peakTargetRad);
  // Effective should be less than target during APPROACH
  assert.ok(Math.abs(intent.sideLookYaw) < Math.abs(peakTargetRad));
  assert.ok(Math.sign(intent.sideLookYaw) === Math.sign(peakTargetRad));
});

// ── Scheduler regression: all six absolute windows must fire in one pass ──

test('shot director: scheduler fires all six windows at 60/220/420/620/860/1060', () => {
  const state = createShotDirectorState();
  const lookahead = [{ distance: 0, heading: 0, curvature: 0, grade: 0 }];
  const STEP = 0.25;
  const triggers = [];        // carZ entering APPROACH
  const completions = [];     // carZ returning to FOLLOW after RECOVER
  const modeLog = [];         // every mode change

  let prevMode = state.mode;
  for (let z = 0; z <= 1200 + 1e-9; z += STEP) {
    const intent = updateShotDirector(state, z, lookahead);
    if (intent.mode !== prevMode) {
      modeLog.push({ z, from: prevMode, to: intent.mode });
      if (intent.mode === SHOT_MODE_APPROACH) triggers.push(z);
      if (intent.mode === SHOT_MODE_FOLLOW && prevMode === SHOT_MODE_RECOVER) completions.push(z);
    }
    prevMode = intent.mode;
  }

  const expected = [60, 220, 420, 620, 860, 1060];
  assert.equal(
    triggers.length, 6,
    `expected 6 APPROACH triggers, got ${triggers.length}: [${triggers.join(', ')}]`
  );
  for (let i = 0; i < 6; i++) {
    assert.ok(
      Math.abs(triggers[i] - expected[i]) <= STEP,
      `trigger ${i} at ${triggers[i].toFixed(2)} expected ~${expected[i]} (tolerance ${STEP})`
    );
  }

  // Every shot must complete: 6 RECOVER→FOLLOW returns.
  assert.equal(
    completions.length, 6,
    `expected 6 completions to FOLLOW, got ${completions.length}: [${completions.join(', ')}]`
  );

  // No duplicate triggers (each window exactly once) and no stuck states:
  // final mode must be FOLLOW after the last shot recovers.
  assert.equal(state.mode, SHOT_MODE_FOLLOW, `final mode should be FOLLOW, got ${state.mode}`);

  // Each APPROACH must be followed by SWEEP→HOLD→RECOVER→FOLLOW in order.
  // Walk modeLog and verify 6 complete state cycles.
  const cycles = [];
  let cur = null;
  for (const e of modeLog) {
    if (e.to === SHOT_MODE_APPROACH && e.from === SHOT_MODE_FOLLOW) {
      cur = { approachZ: e.z, path: ['APPROACH'] };
      cycles.push(cur);
    } else if (cur) {
      if (e.to === SHOT_MODE_SWEEP || e.to === SHOT_MODE_HOLD || e.to === SHOT_MODE_RECOVER || e.to === SHOT_MODE_FOLLOW) {
        cur.path.push(e.to);
      }
      if (e.to === SHOT_MODE_FOLLOW && cur.path.includes('RECOVER')) {
        cur.done = true;
        cur = null;
      }
    }
  }
  assert.equal(cycles.length, 6, `expected 6 complete shot cycles, got ${cycles.length}`);
  for (const c of cycles) {
    assert.ok(
      c.path.includes('SWEEP') && c.path.includes('HOLD') && c.path.includes('RECOVER'),
      `shot at ${c.approachZ} path missing SWEEP/HOLD/RECOVER: ${c.path.join('→')}`
    );
  }
});

// ── Repeating cycles: three full cycles (0..3600m) ─────────────────────

test('shot director: three cycles — 18 triggers, odd cycles invert, no dupes/stuck', () => {
  const state = createShotDirectorState();
  const lookahead = [{ distance: 0, heading: 0, curvature: 0, grade: 0 }];
  const STEP = 0.25;
  const MAX_Z = 3600;

  const triggers = [];   // { z, side } on entering APPROACH
  const completions = []; // carZ returning to FOLLOW after RECOVER
  let prevMode = state.mode;

  for (let z = 0; z <= MAX_Z + 1e-9; z += STEP) {
    const intent = updateShotDirector(state, z, lookahead);
    if (intent.mode !== prevMode) {
      if (intent.mode === SHOT_MODE_APPROACH) triggers.push({ z, side: intent.side });
      if (intent.mode === SHOT_MODE_FOLLOW && prevMode === SHOT_MODE_RECOVER) completions.push(z);
    }
    prevMode = intent.mode;
  }

  // Expected absolute trigger positions for 3 cycles.
  const expectedZ = [];
  const expectedSide = [];
  for (let cycle = 0; cycle < 3; cycle++) {
    const sign = cycle % 2 === 0 ? 1 : -1; // odd cycles invert
    for (const w of SHOT_WINDOWS) {
      expectedZ.push(cycle * SHOT_CYCLE_LENGTH + w.zStart);
      expectedSide.push(w.side * sign);
    }
  }

  assert.equal(
    triggers.length, 18,
    `expected 18 triggers over 3 cycles, got ${triggers.length}: [${triggers.map(t => t.z.toFixed(1)).join(', ')}]`
  );

  // Positions and sides match the pattern (within one step).
  for (let i = 0; i < 18; i++) {
    assert.ok(
      Math.abs(triggers[i].z - expectedZ[i]) <= STEP,
      `trigger ${i} at ${triggers[i].z.toFixed(2)} expected ~${expectedZ[i].toFixed(1)}`
    );
    assert.ok(
      Math.sign(triggers[i].side) === Math.sign(expectedSide[i]),
      `trigger ${i} side ${triggers[i].side} expected ~${expectedSide[i]}`
    );
  }

  // All 18 shots complete back to FOLLOW; final mode FOLLOW.
  assert.equal(
    completions.length, 18,
    `expected 18 completions, got ${completions.length}`
  );
  assert.equal(state.mode, SHOT_MODE_FOLLOW, `final mode should be FOLLOW, got ${state.mode}`);

  // Cycle boundary: carZ=1200 roll-over must not leave a stuck state and must
  // not double-trigger. Verify the 7th trigger (cycle1 window1) is at 1260.
  const cycle1First = triggers.find(t => t.z >= 1200);
  assert.ok(cycle1First, 'expected a trigger in cycle 1');
  assert.ok(
    Math.abs(cycle1First.z - 1260) <= STEP,
    `cycle-1 first trigger at ${cycle1First.z.toFixed(2)} expected ~1260 (no reset/dup at boundary)`
  );

  // No duplicate triggers: all trigger z-values distinct.
  const zSet = new Set(triggers.map(t => Math.round(t.z)));
  assert.equal(zSet.size, triggers.length, `duplicate triggers detected: ${triggers.length} triggers, ${zSet.size} unique z`);

  // Odd cycle (cycle 1) sides must be inverted vs cycle 0 for the same window index.
  for (let w = 0; w < SHOT_WINDOWS.length; w++) {
    const c0 = triggers[w];                  // cycle 0, window w
    const c1 = triggers[6 + w];              // cycle 1, window w
    assert.ok(
      Math.sign(c0.side) !== Math.sign(c1.side),
      `window ${w}: cycle0 side ${c0.side} should invert in cycle1 side ${c1.side}`
    );
  }
});

test('shot director: three cycles still complete with larger 2m steps (no window skips)', () => {
  const state = createShotDirectorState();
  const lookahead = [{ distance: 0, heading: 0, curvature: 0, grade: 0 }];
  const STEP = 2.0;
  const triggers = [];
  let prevMode = state.mode;
  for (let z = 0; z <= 3600 + 1e-9; z += STEP) {
    const intent = updateShotDirector(state, z, lookahead);
    if (intent.mode !== prevMode && intent.mode === SHOT_MODE_APPROACH) triggers.push(z);
    prevMode = intent.mode;
  }
  // 18 windows over 3 cycles; 2m steps must not skip any (windows are ~50m wide).
  assert.equal(triggers.length, 18, `expected 18 triggers at 2m steps, got ${triggers.length}`);
  // Every trigger within 2m of its expected window start.
  expectedZLoop: for (let cycle = 0; cycle < 3; cycle++) {
    for (const w of SHOT_WINDOWS) {
      const exp = cycle * SHOT_CYCLE_LENGTH + w.zStart;
      const got = triggers.find(t => Math.abs(t - exp) <= STEP);
      assert.ok(got !== undefined, `missing/near-miss trigger near ${exp} at 2m steps`);
    }
  }
});
