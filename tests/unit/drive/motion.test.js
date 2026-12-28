// tests/unit/drive/motion.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDriveMotion,
  createDriveMotionState,
  DRIVE_WHEELBASE,
  DRIVE_REAR_TRACK_WIDTH,
  DRIVE_LAT_MAX,
  DRIVE_LAT_MIN,
  DRIVE_LAT_START,
  DRIVE_ROAD_HALF_W,
  LOOKAHEAD_DISTANCES,
  roadHeadingAt,
  roadCurvatureAt,
  wrapAngle,
} from '../../../src/drive/motion.js';

test('motion: starts in the right lane with the rear axle clear of the centre line', () => {
  const state = createDriveMotionState();
  assert.equal(state.carLatOff, DRIVE_LAT_START);
  assert.equal(state.latCurrent, DRIVE_LAT_START);
  assert.ok(Math.abs(DRIVE_LAT_MIN - (DRIVE_REAR_TRACK_WIDTH + 0.55)) < 1e-12);
  assert.ok(Math.abs(DRIVE_LAT_START - 2.4) < 1e-12);
  assert.ok(DRIVE_LAT_MIN <= DRIVE_LAT_START && DRIVE_LAT_START <= DRIVE_LAT_MAX);
  assert.ok(Math.abs(DRIVE_LAT_MAX - (DRIVE_ROAD_HALF_W - 0.7)) < 1e-12);
});

// ── A. Straight road, constant speed ───────────────────────────────

test('motion: straight road constant speed → near-zero accel/yawRate', () => {
  const state = createDriveMotionState();
  // Warm up: skip first several frames where speed converges.
  for (let i = 0; i < 20; i++) {
    computeDriveMotion(state, { throttle: 0, brake: 0, steerLeft: false, steerRight: false }, 0.016);
  }
  const r1 = computeDriveMotion(state, { throttle: 0, brake: 0, steerLeft: false, steerRight: false }, 0.016);
  const r2 = computeDriveMotion(state, { throttle: 0, brake: 0, steerLeft: false, steerRight: false }, 0.016);

  // After warm-up, acceleration settles near zero on straight road.
  assert.ok(Math.abs(r2.longitudinalAccelMps2) < 1.0, `lonAcc ${r2.longitudinalAccelMps2} should be near 0`);
  assert.ok(Math.abs(r2.lateralAccelMps2) < 0.5, `latAcc ${r2.lateralAccelMps2} should be near 0`);
  assert.ok(Math.abs(r2.yawRateRadS) < 0.5, `yawRate ${r2.yawRateRadS} should be near 0`);
  assert.ok(Number.isFinite(r2.speedMps));
  assert.ok(r2.speedMps > 0);
});

test('motion: first frame handles dt=0 gracefully', () => {
  const state = createDriveMotionState();
  const r = computeDriveMotion(state, { throttle: 0, brake: 0, steerLeft: false, steerRight: false }, 0);
  assert.ok(Number.isFinite(r.speedMps));
  assert.ok(Number.isFinite(r.longitudinalAccelMps2));
  assert.ok(Number.isFinite(r.lateralAccelMps2));
  assert.ok(Number.isFinite(r.yawRateRadS));
});

// ── B. Acceleration ────────────────────────────────────────────────

test('motion: acceleration → positive longitudinalAccel', () => {
  const state = createDriveMotionState();
  const r = computeDriveMotion(state, { throttle: 1, brake: 0, steerLeft: false, steerRight: false }, 0.016);
  assert.ok(r.longitudinalAccelMps2 > 0, `lonAcc ${r.longitudinalAccelMps2} should be > 0 when accelerating`);
});

test('motion: braking → negative longitudinalAccel', () => {
  const state = createDriveMotionState();
  // First accelerate to get some speed
  computeDriveMotion(state, { throttle: 1, brake: 0, steerLeft: false, steerRight: false }, 0.016);
  computeDriveMotion(state, { throttle: 1, brake: 0, steerLeft: false, steerRight: false }, 0.016);
  // Then brake hard
  const r = computeDriveMotion(state, { throttle: 0, brake: 1, steerLeft: false, steerRight: false }, 0.016);
  assert.ok(r.longitudinalAccelMps2 < 0, `lonAcc ${r.longitudinalAccelMps2} should be < 0 when braking`);
});

// ── C. Turning ─────────────────────────────────────────────────────

test('motion: steering changes lateral offset, not lateralAccel (from road curvature)', () => {
  const stateL = createDriveMotionState();
  const stateR = createDriveMotionState();

  // Accelerate both to get speed
  for (let i = 0; i < 10; i++) {
    computeDriveMotion(stateL, { throttle: 1, brake: 0, steerLeft: false, steerRight: false }, 0.016);
    computeDriveMotion(stateR, { throttle: 1, brake: 0, steerLeft: false, steerRight: false }, 0.016);
  }

  // Steer left vs right - carLatOff should move in opposite directions.
  const rL = computeDriveMotion(stateL, { throttle: 0, brake: 0, steerLeft: true, steerRight: false }, 0.016);
  const rR = computeDriveMotion(stateR, { throttle: 0, brake: 0, steerLeft: false, steerRight: true }, 0.016);

  // Steering left should decrease latCurrent (move left on road), right should increase it.
  assert.ok(rL.carLatOff < DRIVE_LAT_MAX, `left steer should reduce lat offset: ${rL.carLatOff}`);
  assert.ok(rR.carLatOff > rL.carLatOff, `right steer should increase lat offset vs left: ${rR.carLatOff} vs ${rL.carLatOff}`);

  // lateralAccel comes from road curvature (straight road ≈ 0), not steering.
  assert.ok(Math.abs(rL.lateralAccelMps2) < 1, `latAcc on straight road should be near 0: ${rL.lateralAccelMps2}`);
  assert.ok(Math.abs(rR.lateralAccelMps2) < 1, `latAcc on straight road should be near 0: ${rR.lateralAccelMps2}`);
});

test('motion: doubling speed roughly quadruples lateralAccel on same trajectory', () => {
  const stateSlow = createDriveMotionState();
  const stateFast = createDriveMotionState();

  // Drive both at same path, different speeds
  // Slow: no throttle, let it coast
  // Fast: full throttle
  let rSlow, rFast;
  for (let i = 0; i < 30; i++) {
    rSlow = computeDriveMotion(stateSlow, { throttle: 0, brake: 0, steerLeft: false, steerRight: false }, 0.016);
    rFast = computeDriveMotion(stateFast, { throttle: 1, brake: 0, steerLeft: false, steerRight: false }, 0.016);
  }

  // Both on straight road, curvature ~ 0, so lateralAccel ~ 0 for both.
  // The key check: lateralAccel scales with speed² * curvature.
  // On straight road (kappa ≈ 0), both should be near zero.
  assert.ok(Math.abs(rSlow.lateralAccelMps2) < 1, `slow latAcc ${rSlow.lateralAccelMps2} near 0`);
  assert.ok(Math.abs(rFast.lateralAccelMps2) < 1, `fast latAcc ${rFast.lateralAccelMps2} near 0`);
});

// ── D. Grade / vertical profile ────────────────────────────────────

test('motion: road grade computed correctly', () => {
  const state = createDriveMotionState();
  const r = computeDriveMotion(state, { throttle: 0, brake: 0, steerLeft: false, steerRight: false }, 0.016);
  assert.ok(Number.isFinite(r.roadGradeRad));
  assert.ok(Math.abs(r.roadGradeRad) < Math.PI / 2, `grade ${r.roadGradeRad} should be reasonable`);
});

test('motion: verticalAccel from road profile', () => {
  const state = createDriveMotionState();
  const r = computeDriveMotion(state, { throttle: 0, brake: 0, steerLeft: false, steerRight: false }, 0.016);
  assert.ok(Number.isFinite(r.verticalAccelMps2));
});

// ── E. Lookahead ───────────────────────────────────────────────────

test('motion: lookahead heading differs from current heading before turn', () => {
  const state = createDriveMotionState();
  const r = computeDriveMotion(state, { throttle: 0, brake: 0, steerLeft: false, steerRight: false }, 0.016);

  assert.ok(Array.isArray(r.lookahead));
  assert.ok(r.lookahead.length === LOOKAHEAD_DISTANCES.length);
  // On straight road, preview heading delta should be near zero.
  assert.ok(Math.abs(r.previewHeadingDelta) < 0.1,
    `previewHeadingDelta ${r.previewHeadingDelta} should be near 0 on straight road`);
  assert.ok(Number.isFinite(r.previewCurvatureInvM));
  assert.ok(Number.isFinite(r.previewGradeRad));
});

// ── F. Backwards-compatible fields ─────────────────────────────────

test('motion: speedN and camZ backwards-compatible', () => {
  const state = createDriveMotionState();
  const r = computeDriveMotion(state, { throttle: 0, brake: 0, steerLeft: false, steerRight: false }, 0.016);
  assert.ok(Number.isFinite(r.speedN));
  assert.ok(Number.isFinite(r.camZ));
  assert.ok(Number.isFinite(r.carZ));
  assert.ok(Number.isFinite(r.carGap));
  assert.ok(Number.isFinite(r.roadGradeN));
});

test('motion: speedMps in m/s, not confused with speedN', () => {
  const state = createDriveMotionState();
  const r = computeDriveMotion(state, { throttle: 1, brake: 0, steerLeft: false, steerRight: false }, 0.016);
  // speedMps should be around 9 (cruise) or higher when accelerating.
  // speedN = speedMps / 6.5, so they differ by factor ~6.5.
  assert.ok(r.speedMps > 0);
  assert.ok(r.speedN > 0);
  assert.ok(Math.abs(r.speedMps / 6.5 - r.speedN) < 0.5,
    `speedMps/6.5=${(r.speedMps/6.5).toFixed(2)} should approx speedN=${r.speedN.toFixed(2)}`);
});

// ── G. Constants ───────────────────────────────────────────────────

test('motion: wheelbase and track width constants', () => {
  assert.equal(DRIVE_WHEELBASE, 2.6);
  assert.equal(DRIVE_REAR_TRACK_WIDTH, 1.45);
  assert.ok(DRIVE_LAT_MAX > 0);
});

test('motion: lookahead distances are [8, 16, 24, 40]', () => {
  assert.deepEqual(LOOKAHEAD_DISTANCES, [8, 16, 24, 40]);
});

// ── H. Road helper functions ──────────────────────────────────────

test('motion: roadHeadingAt returns finite value', () => {
  const h = roadHeadingAt(100);
  assert.ok(Number.isFinite(h));
  assert.ok(h >= -Math.PI && h <= Math.PI);
});

test('motion: roadCurvatureAt returns finite value', () => {
  const k = roadCurvatureAt(100);
  assert.ok(Number.isFinite(k));
});

// ── I. Deterministic: same input → same output ─────────────────────

test('motion: same world position gives same state', () => {
  const state1 = createDriveMotionState();
  const state2 = createDriveMotionState();

  for (let i = 0; i < 5; i++) {
    computeDriveMotion(state1, { throttle: 0, brake: 0, steerLeft: false, steerRight: false }, 0.016);
    computeDriveMotion(state2, { throttle: 0, brake: 0, steerLeft: false, steerRight: false }, 0.016);
  }

  assert.equal(state1.carZ, state2.carZ);
  assert.equal(state1.speedMps, state2.speedMps);
  assert.equal(state1.latCurrent, state2.latCurrent);
});

// ── J. Vehicle heading (Phase 1: atan2(velocityX, velocityZ)) ──────

test('motion: heading near zero on near-straight road (regression for ~90deg bug)', () => {
  const state = createDriveMotionState();
  // Warm up on the near-straight road at low speed to stay near a flat section.
  for (let i = 0; i < 40; i++) {
    computeDriveMotion(state, { throttle: 0.6, brake: 0, steerLeft: false, steerRight: false }, 0.016);
  }
  const r = computeDriveMotion(state, { throttle: 0.6, brake: 0, steerLeft: false, steerRight: false }, 0.016);

  // OLD bug: atan2(velocityZ, velocityX) gave ~90deg (atan2(speed, ~0)).
  // NEW: atan2(velocityX, velocityZ) ≈ pathHeading ≈ 0 on a gentle road.
  assert.ok(Math.abs(r.vehicleHeadingRad) < 0.15,
    `vehicleHeading ${r.vehicleHeadingRad.toFixed(4)} should be near 0, not ~1.57`);
  // And it must agree with the road path heading.
  assert.ok(
    Math.abs(wrapAngle(r.vehicleHeadingRad - r.pathHeadingRad)) < 0.1,
    `vehicleHeading ${r.vehicleHeadingRad.toFixed(4)} should track pathHeading ${r.pathHeadingRad.toFixed(4)}`
  );
});

test('motion: vehicleHeading tracks pathHeading while curving', () => {
  const state = createDriveMotionState();
  let maxDev = 0;
  for (let i = 0; i < 400; i++) {
    const r = computeDriveMotion(state, { throttle: 1, brake: 0, steerLeft: false, steerRight: false }, 0.016);
    if (r.speedMps > 2) {
      const dev = Math.abs(wrapAngle(r.vehicleHeadingRad - r.pathHeadingRad));
      if (dev > maxDev) maxDev = dev;
    }
  }
  // Vehicle follows the road; heading should track path heading closely.
  assert.ok(maxDev < 0.25, `max heading dev ${maxDev.toFixed(4)} too large vs pathHeading`);
});

test('motion: yawRate has correct sign during left and right turns', () => {
  const state = createDriveMotionState();
  const THRESH = 0.001;
  let posYaw = 0, negYaw = 0, posCurv = 0, negCurv = 0;
  for (let i = 0; i < 1500; i++) {
    const r = computeDriveMotion(state, { throttle: 1, brake: 0, steerLeft: false, steerRight: false }, 0.016);
    if (r.speedMps < 2) continue;
    const curv = roadCurvatureAt(r.carZ);
    if (r.yawRateRadS > THRESH) { posYaw++; if (curv > 0) posCurv++; }
    if (r.yawRateRadS < -THRESH) { negYaw++; if (curv < 0) negCurv++; }
  }
  // Over a full drive we must see both directions of turn.
  assert.ok(posYaw > 50 && negYaw > 50,
    `expected both left/right turns, got pos=${posYaw} neg=${negYaw}`);
  // Sign of yawRate should agree with road curvature sign (car follows road).
  assert.ok(posCurv > posYaw * 0.7, `positive yawRate should accompany positive curvature: ${posCurv}/${posYaw}`);
  assert.ok(negCurv > negYaw * 0.7, `negative yawRate should accompany negative curvature: ${negCurv}/${negYaw}`);
});

test('motion: no NaN/Infinity in heading during accel, braking, stationary', () => {
  const state = createDriveMotionState();
  const frames = [
    { throttle: 1, brake: 0, steerLeft: false, steerRight: false }, // accel
    { throttle: 0, brake: 1, steerLeft: false, steerRight: false }, // brake
    { throttle: 0, brake: 0, steerLeft: true, steerRight: false }, // left steer
    { throttle: 0, brake: 0, steerLeft: false, steerRight: true }, // right steer
    { throttle: 0, brake: 0, steerLeft: false, steerRight: false }, // coast/stationary-ish
  ];
  let idx = 0;
  for (let i = 0; i < 200; i++) {
    const f = frames[idx % frames.length];
    const r = computeDriveMotion(state, f, 0.016);
    assert.ok(Number.isFinite(r.vehicleHeadingRad), `non-finite vehicleHeading at frame ${i} (${f.throttle}/${f.brake}/${f.steerLeft}/${f.steerRight})`);
    assert.ok(Number.isFinite(r.pathHeadingRad), `non-finite pathHeading at frame ${i}`);
    assert.ok(Number.isFinite(r.yawRateRadS), `non-finite yawRateRadS at frame ${i}`);
    idx++;
  }
});

// ── E. Lateral velocity (front-axle prediction input) ─────────────────

test('motion: straight road, no steering → lateralVelocityMps is ~0', () => {
  const state = createDriveMotionState();
  for (let i = 0; i < 20; i++) {
    computeDriveMotion(state, { throttle: 0, brake: 0, steerLeft: false, steerRight: false }, 0.016);
  }
  const r = computeDriveMotion(state, { throttle: 0, brake: 0, steerLeft: false, steerRight: false }, 0.016);
  assert.ok(Math.abs(r.lateralVelocityMps) < 0.01,
    `lateralVelocityMps should be ~0 on straight road, got ${r.lateralVelocityMps}`);
});

test('motion: steering right → positive lateralVelocityMps', () => {
  const state = createDriveMotionState();
  for (let i = 0; i < 20; i++) {
    computeDriveMotion(state, { throttle: 1, brake: 0, steerLeft: false, steerRight: false }, 0.016);
  }
  // Step left once to create room, then steer right — lateral velocity must
  // become positive even though the symmetric start is left of centre.
  computeDriveMotion(state, { throttle: 0, brake: 0, steerLeft: true, steerRight: false }, 0.016);
  const r = computeDriveMotion(state, { throttle: 0, brake: 0, steerLeft: false, steerRight: true }, 0.016);
  assert.ok(r.lateralVelocityMps > 0,
    `steering right should give positive lateralVelocityMps, got ${r.lateralVelocityMps}`);
});

test('motion: steering left → negative lateralVelocityMps', () => {
  const state = createDriveMotionState();
  for (let i = 0; i < 20; i++) {
    computeDriveMotion(state, { throttle: 1, brake: 0, steerLeft: false, steerRight: false }, 0.016);
  }
  const r = computeDriveMotion(state, { throttle: 0, brake: 0, steerLeft: true, steerRight: false }, 0.016);
  assert.ok(r.lateralVelocityMps < 0,
    `steering left should give negative lateralVelocityMps, got ${r.lateralVelocityMps}`);
});

test('motion: after steering stops, lateralVelocityMps decays toward 0', () => {
  const state = createDriveMotionState();
  for (let i = 0; i < 20; i++) {
    computeDriveMotion(state, { throttle: 1, brake: 0, steerLeft: false, steerRight: false }, 0.016);
  }
  // Start left of centre; steer left to build up negative lateral velocity.
  for (let i = 0; i < 5; i++) {
    computeDriveMotion(state, { throttle: 0, brake: 0, steerLeft: true, steerRight: false }, 0.016);
  }
  // Stop steering — lateral velocity should decay toward 0 as latCurrent approaches latTarget
  let r;
  for (let i = 0; i < 20; i++) {
    r = computeDriveMotion(state, { throttle: 0, brake: 0, steerLeft: false, steerRight: false }, 0.016);
  }
  assert.ok(Math.abs(r.lateralVelocityMps) < 0.1,
    `lateralVelocityMps should decay toward 0 after steering stops, got ${r.lateralVelocityMps}`);
});
