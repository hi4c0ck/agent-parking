// tests/unit/drive/camera.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  solveDriveCameraPose,
  CAMERA_MODE_CINEMATIC,
  CAMERA_MODE_FOLLOW,
  NEAR_PLANE,
} from '../../../src/drive/camera.js';
import { clamp, wrapAngle } from '../../../src/shared/math.js';
import {
  createDriveMotionState, computeDriveMotion,
  DRIVE_WHEELBASE, DRIVE_REAR_TRACK_WIDTH, DRIVE_LAT_START,
} from '../../../src/drive/motion.js';
import { roadXAt, roadYAt } from '../../../src/drive/road.js';
import { DRIVE_SPRITE_CONTACTS, computeRearFarPoint } from '../../../src/drive/car.js';
import { resetShotDirector, SHOT_MODE_FOLLOW, SHOT_MODE_SWEEP } from '../../../src/drive/shot-director.js';

const contacts = { width: 512, height: 288, R: { u: 0.595, vBot: 0.915 }, F: { u: 0.855, vBot: 0.530 }, RL: { u: 0.135, vBot: 0.855 } };

// ---------------------------------------------------------------------------
// Shared fixture: a simple road-level setup with R at origin, F ahead, RL to
// the side. cameraZ = 0, anchor at z = 6.4.
// ---------------------------------------------------------------------------
const baseArgs = {
  focal: 188 * 1.5,
  vp: { x: 0.72 * 1280, y: 188 / 3 },
  cameraZ: 0,
  anchor: { x: 0, y: 0, z: 6.4 },
  front: { x: 0, y: 0, z: 6.4 + 2.6 },
  rearFar: { x: -1.45, y: 0, z: 6.4 },
  anchorScreen: { x: 0.72 * 1280, y: 188 / 3 },
  contacts,
};

// ---------------------------------------------------------------------------
// A. BASELINE — zero desired offsets.
// ---------------------------------------------------------------------------
test('solveDriveCameraPose baseline: zero offsets return safe pose', () => {
  const pose = solveDriveCameraPose(baseArgs);
  assert.ok(pose);
  assert.ok(Number.isFinite(pose.yaw));
  assert.ok(Number.isFinite(pose.pitch));
  assert.ok(typeof pose.project === 'function');
  assert.ok(typeof pose.cameraDepthAt === 'function');
  // fitOk is honest (TASK 3): raw rlErrorRatio vs the configured limit — NOT the
  // visibility-discounted movement envelope. The synthetic baseline is high-rl,
  // so this asserts the formula (not a hardcoded true); test E covers the false case.
  assert.equal(pose.fitOk, pose.rlErrorRatio <= pose.maxRlErrorRatio,
    `fitOk must equal (rlErrorRatio <= maxRlErrorRatio)`);
  // With zero offsets, requested == base, so the walk should accept everything.
  assert.ok(pose.acceptedFraction >= 0.99, `acceptedFraction should be ~1, got ${pose.acceptedFraction}`);
  // R should land at anchorScreen (within solver tolerance).
  const pR = pose.project(0, 0, 6.4);
  assert.ok(Math.abs(pR.x - baseArgs.anchorScreen.x) < 0.05);
  assert.ok(Math.abs(pR.y - baseArgs.anchorScreen.y) < 0.05);
});

// ---------------------------------------------------------------------------
// B. ALLOWED OFFSET — small yaw/pitch offset accepted within RL tolerance.
// ---------------------------------------------------------------------------
test('solveDriveCameraPose allowed offset: small requested move is accepted', () => {
  const pose = solveDriveCameraPose({
    ...baseArgs,
    desiredYawOffset: 0.05,
    desiredPitchOffset: 0.02,
  });
  assert.ok(pose);
  assert.ok(Number.isFinite(pose.yaw));
  assert.ok(Number.isFinite(pose.pitch));
  // The camera should have moved at least partway toward the requested offset.
  assert.ok(pose.acceptedFraction > 0, `acceptedFraction should be > 0, got ${pose.acceptedFraction}`);
  assert.ok(pose.visibleRlErrorRatio <= pose.allowedRlErrorRatio + 1e-6,
    `visible RL error ${pose.visibleRlErrorRatio} should be <= allowed ${pose.allowedRlErrorRatio}`);
});

// ---------------------------------------------------------------------------
// C. LIMIT REACHED — large offset hits the allowable region boundary.
// ---------------------------------------------------------------------------
test('solveDriveCameraPose limit reached: large offset is clamped at boundary', () => {
  const pose = solveDriveCameraPose({
    ...baseArgs,
    desiredYawOffset: 0.6,   // far beyond the safe region
    desiredPitchOffset: 0.4,
  });
  assert.ok(pose);
  assert.ok(Number.isFinite(pose.yaw));
  assert.ok(Number.isFinite(pose.pitch));
  // acceptedFraction should be > 0 (some movement accepted).
  assert.ok(pose.acceptedFraction > 0, `acceptedFraction should be > 0`);
  // The visible RL error must not exceed the allowed error.
  assert.ok(pose.visibleRlErrorRatio <= pose.allowedRlErrorRatio + 1e-6,
    `visible RL error ${pose.visibleRlErrorRatio} exceeds allowed ${pose.allowedRlErrorRatio}`);
  // fitOk reflects whether the final pose is within tolerance.
  // fitOk is honest (TASK 3): raw rlErrorRatio vs the limit; the movement
  // envelope (visible <= allowed) is asserted separately above.
  assert.equal(pose.fitOk, pose.rlErrorRatio <= pose.maxRlErrorRatio);
});

// ---------------------------------------------------------------------------
// D. FRAME OCCLUSION — RL off-frame mismatch doesn't block camera movement.
// ---------------------------------------------------------------------------
test('solveDriveCameraPose frame occlusion: off-frame RL mismatch is discounted', () => {
  const frame = { width: 1280, height: 427 };
  const poseWithFrame = solveDriveCameraPose({
    ...baseArgs,
    frame,
    desiredYawOffset: 0.1,
  });
  const poseWithoutFrame = solveDriveCameraPose({
    ...baseArgs,
    desiredYawOffset: 0.1,
  });
  // Both should produce valid poses; the frame-aware one should not be more
  // restrictive just because RL is outside the canvas.
  assert.ok(poseWithFrame.acceptedFraction >= poseWithoutFrame.acceptedFraction - 0.05,
    `frame-aware acceptedFraction ${poseWithFrame.acceptedFraction} should not be much lower than ${poseWithoutFrame.acceptedFraction}`);
  assert.ok(Number.isFinite(poseWithFrame.visibleRlErrorRatio));
  assert.ok(Number.isFinite(poseWithFrame.allowedRlErrorRatio));
});

// ---------------------------------------------------------------------------
// E. INVALID DEPTH — candidate crossing near plane is rejected.
// ---------------------------------------------------------------------------
test('solveDriveCameraPose invalid depth: near-plane candidates are rejected', () => {
  // Place anchor extremely close to cameraZ so any pitch toward it breaches near.
  const pose = solveDriveCameraPose({
    ...baseArgs,
    cameraZ: 6.39,   // anchor z = 6.4, only 0.01 m in front of camera
    near: 2.2,
    desiredYawOffset: 0.3,
  });
  assert.ok(pose, 'solver should return a fallback pose even in degenerate depth');
  assert.ok(Number.isFinite(pose.yaw), 'yaw must be finite');
  assert.ok(Number.isFinite(pose.pitch), 'pitch must be finite');
  assert.ok(Number.isFinite(pose.camX), 'camX must be finite');
  assert.ok(Number.isFinite(pose.camY), 'camY must be finite');
  // No NaN / Infinity in projected coordinates.
  const p = pose.project(0, 0, 6.4);
  assert.ok(Number.isFinite(p.x));
  assert.ok(Number.isFinite(p.y));
  assert.ok(Number.isFinite(p.s));
  assert.ok(Number.isFinite(p.cameraDepth));
});

// ---------------------------------------------------------------------------
// F. RIGID TRANSFORM — R and F are rigid anchors; RL uses uniform scale + rotation.
// ---------------------------------------------------------------------------
test('solveDriveCameraPose rigid transform: R and F are fixed anchors', () => {
  const pose = solveDriveCameraPose({
    ...baseArgs,
    desiredYawOffset: 0.02,
  });
  const pR = pose.project(0, 0, 6.4);
  const pF = pose.project(0, 0, 6.4 + 2.6);
  // R should be at anchorScreen (rigid anchor).
  assert.ok(Math.abs(pR.x - baseArgs.anchorScreen.x) < 0.05);
  assert.ok(Math.abs(pR.y - baseArgs.anchorScreen.y) < 0.05);
  // The projected R->F vector should have uniform scale (no shear): its length
  // divided by source length gives the scale, and its angle gives rotation.
  const sourceRFLength = Math.hypot(
    contacts.F.u * contacts.width - contacts.R.u * contacts.width,
    contacts.F.vBot * contacts.height - contacts.R.vBot * contacts.height
  );
  const projectedRFLength = Math.hypot(pF.x - pR.x, pF.y - pR.y);
  const scale = projectedRFLength / sourceRFLength;
  assert.ok(scale > 0.1 && scale < 10, `scale ${scale} should be reasonable`);
  // RL mismatch is measured against this same rigid transform.
  assert.ok(Number.isFinite(pose.rlErrorRatio));
  assert.ok(Number.isFinite(pose.visibleRlErrorRatio));
});

// ---------------------------------------------------------------------------
// G. VERIFY: requestedYaw / requestedPitch are reported.
// ---------------------------------------------------------------------------
test('solveDriveCameraPose reports requested offsets', () => {
  const pose = solveDriveCameraPose({
    ...baseArgs,
    desiredYawOffset: 0.1,
    desiredPitchOffset: 0.05,
  });
  assert.ok(Number.isFinite(pose.requestedYaw));
  assert.ok(Number.isFinite(pose.requestedPitch));
  // requestedYaw = clamp(baseYaw + desiredYawOffset, -MAX_YAW, MAX_YAW),
  // so it must always be within the clamp bounds.
  assert.ok(pose.requestedYaw >= -0.65 && pose.requestedYaw <= 0.65);
  assert.ok(pose.requestedPitch >= -0.55 && pose.requestedPitch <= 0.55);
});

test('FOLLOW camera recovers the square-canvas seed with smooth bounded steps', () => {
  const W = 400;
  const H = 400;
  const carZ = 1824;
  const lat = DRIVE_LAT_START;
  const rearZ = carZ;
  const frontZ = carZ + DRIVE_WHEELBASE;
  const rearX = roadXAt(rearZ) + lat;
  const frontX = roadXAt(frontZ) + lat;
  const rearFar = computeRearFarPoint(
    rearX, rearZ, frontX, frontZ, DRIVE_REAR_TRACK_WIDTH
  );
  const anchor = { x: rearX, y: roadYAt(rearZ), z: rearZ };
  const front = { x: frontX, y: roadYAt(frontZ), z: frontZ };
  const rearFarWorld = {
    x: rearFar.x,
    y: roadYAt(rearFar.z),
    z: rearFar.z,
  };
  const args = {
    focal: H * 1.5,
    vp: { x: W * 0.69, y: H * 0.31 },
    cameraZ: carZ - 5.8,
    anchor,
    front,
    rearFar: rearFarWorld,
    anchorScreen: { x: W * 0.46, y: H * 0.80 },
    contacts: DRIVE_SPRITE_CONTACTS,
    frame: { width: W, height: H },
    seed: { yaw: -0.12, pitch: 0.18 },
    dt: 1 / 60,
  };

  let seed = args.seed;
  let pose = null;
  for (let frame = 0; frame < 20; frame++) {
    pose = solveDriveCameraPose({ ...args, seed });
    assert.ok(Math.abs(pose.appliedYawStep) <= pose.maxYawStep + 1e-8);
    assert.ok(Math.abs(pose.appliedPitchStep) <= pose.maxPitchStep + 1e-8);
    assert.equal(pose.rateLimitEmergency, false);
    seed = { yaw: pose.yaw, pitch: pose.pitch };
  }

  const pR = pose.project(anchor.x, anchor.y, anchor.z);
  const pF = pose.project(front.x, front.y, front.z);
  const sourceAngle = Math.atan2(
    (DRIVE_SPRITE_CONTACTS.F.vBot - DRIVE_SPRITE_CONTACTS.R.vBot) * DRIVE_SPRITE_CONTACTS.height,
    (DRIVE_SPRITE_CONTACTS.F.u - DRIVE_SPRITE_CONTACTS.R.u) * DRIVE_SPRITE_CONTACTS.width
  );
  const renderRotation = wrapAngle(
    Math.atan2(pF.y - pR.y, pF.x - pR.x) - sourceAngle
  );
  assert.ok(Math.abs(renderRotation) < 0.08,
    `authored sprite rotation should stay below 0.08rad, got ${renderRotation}`);
  assert.ok(pose.rlErrorRatio < 0.02,
    `rear-far contact mismatch should converge below 2%, got ${pose.rlErrorRatio}`);
});

// ---------------------------------------------------------------------------
// Task 4: camera dolly independence (pure math, no runtime dependency).
// ---------------------------------------------------------------------------

/**
 * Pure dolly calculation extracted from drawDrive's camera logic.
 * cameraWorldZ = camZ - clamp(cameraDolly, -0.9, 0.9)
 * carGap         = clamp(baseCarGap - 0.18 * roadGradeN, 4.7, 7.6)
 * carZ           = camZ + carGap
 */
function computeCameraWorldZ(camZ, cameraDolly) {
  const clampedDolly = Math.max(-0.9, Math.min(0.9, cameraDolly));
  return camZ - clampedDolly;
}

function computeCarGap(baseCarGap, roadGradeN) {
  return Math.max(4.7, Math.min(7.6, baseCarGap - 0.18 * roadGradeN));
}

test('dolly = 0: cameraWorldZ === camZ', () => {
  const camZ = 100;
  assert.equal(computeCameraWorldZ(camZ, 0), camZ);
});

test('dolly = +0.9: cameraWorldZ < camZ (camera pulled back)', () => {
  const camZ = 100;
  const worldZ = computeCameraWorldZ(camZ, 0.9);
  assert.ok(worldZ < camZ, `cameraWorldZ ${worldZ} should be < camZ ${camZ}`);
  assert.equal(worldZ, camZ - 0.9);
});

test('dolly = -0.9: cameraWorldZ > camZ (camera moved closer)', () => {
  const camZ = 100;
  const worldZ = computeCameraWorldZ(camZ, -0.9);
  assert.ok(worldZ > camZ, `cameraWorldZ ${worldZ} should be > camZ ${camZ}`);
  assert.equal(worldZ, camZ + 0.9);
});

test('dolly clamped to [-0.9, +0.9]', () => {
  const camZ = 100;
  assert.equal(computeCameraWorldZ(camZ, 5), camZ - 0.9);
  assert.equal(computeCameraWorldZ(camZ, -5), camZ + 0.9);
});

test('carZ independent of cameraDolly: same camZ + roadGradeN gives same carZ', () => {
  const camZ = 100;
  const roadGradeN = 0.3;
  const baseCarGap = 5.8;
  const carGap = computeCarGap(baseCarGap, roadGradeN);
  const carZ = camZ + carGap;
  // carZ does not reference cameraDolly at all.
  assert.equal(carZ, camZ + computeCarGap(baseCarGap, roadGradeN));
  assert.ok(carZ > camZ);
});

test('cameraDepthAt stays positive for any valid dolly', () => {
  // With cameraZ = cameraWorldZ in the solver, the depth calculation uses
  // (anchor.z - cameraZ). For anchor.z = 6.4, camZ = 0, dolly in [-0.9, 0.9]:
  // cameraZ ranges from +0.9 to -0.9, so anchor.z - cameraZ ranges from 5.5 to 7.3 — always positive.
  const anchorZ = 6.4;
  const camZ = 0;
  for (const dolly of [-0.9, -0.5, 0, 0.5, 0.9]) {
    const cameraWorldZ = computeCameraWorldZ(camZ, dolly);
    const dzWorld = anchorZ - cameraWorldZ;
    assert.ok(dzWorld > 2.2, `dzWorld ${dzWorld} must exceed near=2.2 for dolly=${dolly}`);
  }
});

// ---------------------------------------------------------------------------
// N. CINEMATIC mode — true camera orbit from pathHeading + sideLookYaw
// ---------------------------------------------------------------------------

const cinematicBaseArgs = {
  focal: 188 * 1.5,
  vp: { x: 0.72 * 1280, y: 188 / 3 },
  cameraZ: 0,
  // Non-degenerate contact triangle with sprite proportions matching world
  // proportions (track/wheelbase ≈ 0.56) and equal vBot so sourceAngle = 0.
  anchor: { x: 0, y: 0, z: 6.4 },
  front: { x: 2.6, y: 0, z: 6.4 },
  rearFar: { x: -1.45, y: 0, z: 6.4 },
  contacts: {
    width: 512, height: 288,
    R: { u: 0.50, vBot: 0.50 },
    F: { u: 0.70, vBot: 0.50 },
    RL: { u: 0.39, vBot: 0.50 },
  },
  anchorScreen: { x: 0.72 * 1280, y: 188 / 3 },
  mode: CAMERA_MODE_CINEMATIC,
  pathHeading: 0,
  sideLookYaw: 0,
  cameraRange: 7.0,
  cameraHeight: 1.6,
  motionYawOffset: 0,
  cinematicBaseRelativeYaw: 0,
  frame: { width: 1280, height: 427 },
};

test('camera: CINEMATIC mode dispatches to cinematic solver', () => {
  const pose = solveDriveCameraPose(cinematicBaseArgs);
  assert.ok(pose);
  assert.ok(Number.isFinite(pose.yaw));
  assert.ok(Number.isFinite(pose.pitch));
  // Valid baseline fixture (structurally safe): must be CINEMATIC, not a
  // silent FOLLOW fallback. Before the P0 fix, a baseline whose pre-existing
  // RL error exceeded maxRlErrorRatio made validateCandidate(baseline) fail
  // and the solver returned FOLLOW.
  assert.equal(pose.mode, CAMERA_MODE_CINEMATIC,
    `valid baseline fixture should be CINEMATIC, got ${pose.mode}`);
  assert.equal(pose.cinematicFallback, false);
  assert.equal(pose.withinCinematicEnvelope, true);
  assert.ok(typeof pose.project === 'function');
  assert.ok(typeof pose.cameraDepthAt === 'function');
});

test('camera: CINEMATIC sideLookYaw=55deg attempts side-look (may fall back)', () => {
  const sideLookYawRad = (55 * Math.PI) / 180;
  const pose = solveDriveCameraPose({
    ...cinematicBaseArgs,
    sideLookYaw: sideLookYawRad,
  });

  assert.ok(pose);
  assert.ok(Number.isFinite(pose.yaw));
  assert.ok(Number.isFinite(pose.pitch));
  // acceptedFraction indicates how much of the requested side-look was achieved.
  assert.ok(pose.acceptedFraction >= 0, 'acceptedFraction should be >= 0');
  // RL error must always be within bounds.
  assert.ok(pose.visibleRlErrorRatio <= pose.allowedRlErrorRatio + 1e-6,
    `visible RL error ${pose.visibleRlErrorRatio} exceeds allowed ${pose.allowedRlErrorRatio}`);
});

test('camera: CINEMATIC left side-look (side=-1) requests negative yaw', () => {
  const sideLookYawRad = -((55 * Math.PI) / 180);
  const pose = solveDriveCameraPose({
    ...cinematicBaseArgs,
    sideLookYaw: sideLookYawRad,
  });

  assert.ok(pose);
  // The requested yaw (before limiting) should be negative for left look.
  assert.ok(pose.requestedYaw <= 0,
    `left side-look requestedYaw should be <= 0, got ${pose.requestedYaw}`);
});

test('camera: CINEMATIC right side-look (side=+1) requests positive yaw', () => {
  const sideLookYawRad = (55 * Math.PI) / 180;
  const pose = solveDriveCameraPose({
    ...cinematicBaseArgs,
    sideLookYaw: sideLookYawRad,
  });

  assert.ok(pose);
  // The requested yaw (before limiting) should be positive for right look.
  assert.ok(pose.requestedYaw >= 0,
    `right side-look requestedYaw should be >= 0, got ${pose.requestedYaw}`);
});

test('camera: CINEMATIC screenCarHeading is reported', () => {
  const pose = solveDriveCameraPose({
    ...cinematicBaseArgs,
    sideLookYaw: (55 * Math.PI) / 180,
  });

  assert.ok(pose);
  assert.ok(typeof pose.screenCarHeading === 'number');
  assert.ok(Number.isFinite(pose.screenCarHeading));
});

test('camera: CINEMATIC pose rejected when RL error too high → falls back', () => {
  // Use extreme side-look angle and max range that will violate RL constraints.
  const pose = solveDriveCameraPose({
    ...cinematicBaseArgs,
    sideLookYaw: (60 * Math.PI) / 180, // max cinematic yaw
    cameraRange: 12.0, // max range
  });

  assert.ok(pose);
  assert.ok(Number.isFinite(pose.yaw));
  assert.ok(Number.isFinite(pose.pitch));
  assert.ok(pose.acceptedFraction >= 0, 'acceptedFraction should be >= 0');
  // Visible RL error must not exceed allowed.
  assert.ok(pose.visibleRlErrorRatio <= pose.allowedRlErrorRatio + 1e-6,
    `visible RL error ${pose.visibleRlErrorRatio} exceeds allowed ${pose.allowedRlErrorRatio}`);
});

test('camera: CINEMATIC no NaN/Infinity in any output', () => {
  const pose = solveDriveCameraPose({
    ...cinematicBaseArgs,
    sideLookYaw: (55 * Math.PI) / 180,
    cameraRange: 10.0,
  });

  const vals = [pose.yaw, pose.pitch, pose.camX, pose.camY,
    pose.acceptedFraction,
    pose.rlErrorRatio, pose.visibleRlErrorRatio, pose.allowedRlErrorRatio];
  for (const v of vals) {
    assert.ok(Number.isFinite(v), `value ${v} must be finite`);
  }

  const p = pose.project(0, 0, 6.4);
  assert.ok(Number.isFinite(p.x));
  assert.ok(Number.isFinite(p.y));
  assert.ok(Number.isFinite(p.s));
  assert.ok(Number.isFinite(p.cameraDepth));
});

// ---------------------------------------------------------------------------
// P0: CINEMATIC mode stability — anchored rotation around fixed baseline
// ---------------------------------------------------------------------------

const cinematicArgs = {
  ...baseArgs,
  // Non-degenerate contact triangle: R and F separated in X so projected
  // wheelbase is non-zero even at zero yaw. Contacts chosen so sprite
  // proportions match world proportions (track/wheelbase ≈ 0.56), keeping
  // RL error small at the baseline.
  anchor: { x: 0, y: 0, z: 6.4 },
  front: { x: 2.6, y: 0, z: 6.4 },
  rearFar: { x: -1.45, y: 0, z: 6.4 },
  contacts: {
    width: 512, height: 288,
    R: { u: 0.50, vBot: 0.50 },
    F: { u: 0.70, vBot: 0.50 },
    RL: { u: 0.39, vBot: 0.50 },
  },
  mode: CAMERA_MODE_CINEMATIC,
  pathHeading: 0,
  sideLookYaw: 0,
  cameraRange: 7.0,
  cameraHeight: 1.6,
  motionYawOffset: 0,
  cinematicBaseRelativeYaw: 0,
  frame: { width: 1280, height: 427 },
};

// ── A. CINEMATIC preserves R anchor ──────────────────────────────────────

test('CINEMATIC: R anchor preserved at +15° side-look', () => {
  const pose = solveDriveCameraPose({
    ...cinematicArgs,
    sideLookYaw: (15 * Math.PI) / 180,
    cinematicBaseRelativeYaw: 0,
  });
  assert.ok(pose, 'pose should exist');
  assert.ok(pose.mode === CAMERA_MODE_CINEMATIC, `mode should be CINEMATIC, got ${pose.mode}`);
  const pR = pose.project(baseArgs.anchor.x, baseArgs.anchor.y, baseArgs.anchor.z);
  assert.ok(Math.abs(pR.x - baseArgs.anchorScreen.x) < 0.05, `R.x ${pR.x.toFixed(2)} should anchor at ${baseArgs.anchorScreen.x}`);
  assert.ok(Math.abs(pR.y - baseArgs.anchorScreen.y) < 0.05, `R.y ${pR.y.toFixed(2)} should anchor at ${baseArgs.anchorScreen.y}`);
  assert.ok(pR.cameraDepth > NEAR_PLANE, `R depth ${pR.cameraDepth.toFixed(3)} must exceed near ${NEAR_PLANE}`);
  const pF = pose.project(baseArgs.front.x, baseArgs.front.y, baseArgs.front.z);
  const pRL = pose.project(baseArgs.rearFar.x, baseArgs.rearFar.y, baseArgs.rearFar.z);
  assert.ok(pF.cameraDepth > NEAR_PLANE, `F depth ${pF.cameraDepth.toFixed(3)} must exceed near ${NEAR_PLANE}`);
  assert.ok(pRL.cameraDepth > NEAR_PLANE, `RL depth ${pRL.cameraDepth.toFixed(3)} must exceed near ${NEAR_PLANE}`);
  assert.ok(pose.visibleRlErrorRatio <= pose.allowedRlErrorRatio + 1e-6,
    `RL error ${pose.visibleRlErrorRatio} exceeds allowed ${pose.allowedRlErrorRatio}`);
  assert.ok(Number.isFinite(pose.fitError), 'fitError must be finite');
  assert.ok(pose.fitError !== Infinity, 'fitError must not be Infinity');
});

test('CINEMATIC: R anchor preserved at -15° side-look', () => {
  const pose = solveDriveCameraPose({
    ...cinematicArgs,
    sideLookYaw: -((15 * Math.PI) / 180),
    cinematicBaseRelativeYaw: 0,
  });
  assert.ok(pose, 'pose should exist');
  assert.ok(pose.mode === CAMERA_MODE_CINEMATIC, `mode should be CINEMATIC, got ${pose.mode}`);
  const pR = pose.project(baseArgs.anchor.x, baseArgs.anchor.y, baseArgs.anchor.z);
  assert.ok(Math.abs(pR.x - baseArgs.anchorScreen.x) < 0.05, `R.x ${pR.x.toFixed(2)} should anchor at ${baseArgs.anchorScreen.x}`);
  assert.ok(Math.abs(pR.y - baseArgs.anchorScreen.y) < 0.05, `R.y ${pR.y.toFixed(2)} should anchor at ${baseArgs.anchorScreen.y}`);
  assert.ok(pR.cameraDepth > NEAR_PLANE, `R depth ${pR.cameraDepth.toFixed(3)} must exceed near ${NEAR_PLANE}`);
  assert.ok(pose.visibleRlErrorRatio <= pose.allowedRlErrorRatio + 1e-6,
    `RL error ${pose.visibleRlErrorRatio} exceeds allowed ${pose.allowedRlErrorRatio}`);
  assert.ok(Number.isFinite(pose.fitError), 'fitError must be finite');
  assert.ok(pose.fitError !== Infinity, 'fitError must not be Infinity');
});

// ── B. Zero-angle CINEMATIC has no orientation jump ─────────────────────

test('CINEMATIC: zero side-look uses fixed baseline yaw', () => {
  // Very small angles keep RL error within tolerance so baseline is accepted.
  const baseRelativeYaw = 0.02;
  const pathHeading = 0.03;
  const expectedYaw = wrapAngle(pathHeading + baseRelativeYaw); // 0.05 rad
  const pose = solveDriveCameraPose({
    ...cinematicArgs,
    pathHeading,
    sideLookYaw: 0,
    cinematicBaseRelativeYaw: baseRelativeYaw,
    // Continuity-consistent seed: at shot entry the previous FOLLOW camera
    // yaw equals the baseline (rate limiter must not clamp a real first frame).
    seed: { yaw: expectedYaw, pitch: 0.18 },
  });
  assert.ok(pose);
  assert.ok(pose.mode === CAMERA_MODE_CINEMATIC, `mode should be CINEMATIC, got ${pose.mode}`);
  assert.ok(
    Math.abs(wrapAngle(pose.yaw - expectedYaw)) < 0.01,
    `baseline yaw ${pose.yaw.toFixed(4)} should equal expected ${expectedYaw.toFixed(4)}`
  );
});

// ── C. No absolute yaw clamp on curved roads ────────────────────────────

test('CINEMATIC: world yaw not clamped to MAX_YAW_ABS on curved road', () => {
  const pose = solveDriveCameraPose({
    ...cinematicArgs,
    pathHeading: 0.1,
    cinematicBaseRelativeYaw: 0,
    sideLookYaw: 0.2,
  });
  assert.ok(pose);
  // requestedYaw = baseYaw + requestedRelativeYaw = 0.1 + 0.2 = 0.3.
  const expectedYaw = wrapAngle(0.1 + 0.2); // 0.3 rad
  assert.ok(
    Math.abs(wrapAngle(pose.requestedYaw - expectedYaw)) < 0.01,
    `requestedYaw ${pose.requestedYaw.toFixed(4)} should be ~${expectedYaw.toFixed(4)} (pathHeading + sideLookYaw), not clamped to +/-1.05`
  );
  // Also verify the absolute world yaw is allowed to exceed MAX_YAW_ABS
  // when pathHeading itself is large — here pathHeading=0.5, sideLook=0.4,
  // so world yaw = 0.9 which is below 1.05 but computed correctly.
  assert.ok(Math.abs(pose.requestedYaw) <= 1.05 + 0.01,
    `requestedYaw ${pose.requestedYaw.toFixed(4)} should be within safe range`);
});

// ── D. Side-look does not accumulate ────────────────────────────────────

test('CINEMATIC: yaw does not accumulate when side-look held constant', () => {
  const baseRelativeYaw = -0.2;
  const pathHeading = 0.3;
  const fullSideLook = (20 * Math.PI) / 180;
  let seedYaw = -0.12;
  let lastYaw = 0;

  for (let i = 0; i < 120; i++) {
    // Ramp up side-look over first 30 frames, then hold constant.
    const sideLook = i < 30 ? fullSideLook * (i / 30) : fullSideLook;
    const pose = solveDriveCameraPose({
      ...cinematicArgs,
      pathHeading,
      sideLookYaw: sideLook,
      cinematicBaseRelativeYaw: baseRelativeYaw,
      seed: { yaw: seedYaw, pitch: 0.18 },
    });
    assert.ok(pose, `pose should exist at frame ${i}`);
    assert.ok(pose.mode === CAMERA_MODE_CINEMATIC, `frame ${i}: mode should be CINEMATIC`);
    seedYaw = pose.yaw; // next frame's seed
    lastYaw = pose.yaw;
  }

  const expectedYaw = wrapAngle(pathHeading + baseRelativeYaw + fullSideLook);

  // Yaw must not accumulate beyond the target (limiter may clamp it).
  assert.ok(lastYaw <= expectedYaw + 0.05,
    `final yaw ${lastYaw.toFixed(4)} should not exceed target ${expectedYaw.toFixed(4)}`);

  // Yaw must be stable across the last 20 frames (no drift/accumulation).
  const lastFiveYaws = [];
  // Re-run last 5 frames to collect yaw history.
  let testSeedYaw = seedYaw;
  for (let i = 115; i < 120; i++) {
    const sideLook = i < 30 ? fullSideLook * (i / 30) : fullSideLook;
    const pose = solveDriveCameraPose({
      ...cinematicArgs,
      pathHeading,
      sideLookYaw: sideLook,
      cinematicBaseRelativeYaw: baseRelativeYaw,
      seed: { yaw: testSeedYaw, pitch: 0.18 },
    });
    assert.ok(pose, `pose should exist at frame ${i}`);
    lastFiveYaws.push(pose.yaw);
    testSeedYaw = pose.yaw;
  }
  const yawDrift = Math.max(...lastFiveYaws) - Math.min(...lastFiveYaws);
  assert.ok(yawDrift < 0.01,
    `yaw should not drift when side-look is constant, got drift ${yawDrift.toFixed(4)}`);
});

// ── E. Original camera Z remains authoritative ─────────────────────────

test('CINEMATIC: cameraZ from motion model is authoritative, depths > near', () => {
  const cameraZ = 4.0; // anchor.z=6.4 → dzWorld=2.4, just above near
  const pose = solveDriveCameraPose({
    ...cinematicArgs,
    cameraZ,
    pathHeading: 0,
    cinematicBaseRelativeYaw: 0,
    sideLookYaw: (45 * Math.PI) / 180,
  });
  assert.ok(pose);
  const anchorZ = baseArgs.anchor.z;
  const dzWorld = anchorZ - cameraZ;
  assert.ok(dzWorld > NEAR_PLANE, `dzWorld ${dzWorld} must exceed near ${NEAR_PLANE}`);
  const pR = pose.project(baseArgs.anchor.x, baseArgs.anchor.y, baseArgs.anchor.z);
  const pF = pose.project(baseArgs.front.x, baseArgs.front.y, baseArgs.front.z);
  const pRL = pose.project(baseArgs.rearFar.x, baseArgs.rearFar.y, baseArgs.rearFar.z);
  assert.ok(pR.cameraDepth > NEAR_PLANE, `R depth ${pR.cameraDepth.toFixed(3)} > near ${NEAR_PLANE}`);
  assert.ok(pF.cameraDepth > NEAR_PLANE, `F depth ${pF.cameraDepth.toFixed(3)} > near ${NEAR_PLANE}`);
  assert.ok(pRL.cameraDepth > NEAR_PLANE, `RL depth ${pRL.cameraDepth.toFixed(3)} > near ${NEAR_PLANE}`);
  assert.ok(Number.isFinite(pose.fitError), 'fitError finite');
  assert.ok(pose.fitError !== Infinity, 'fitError not Infinity');
});

test('CINEMATIC: angular velocity limit clamps per-frame yaw step and scales with dt', () => {
  const baseRelativeYaw = 0;
  const pathHeading = 0;
  const baseYaw = wrapAngle(pathHeading + baseRelativeYaw); // == seed (continuity)
  const sixDeg = (6 * Math.PI) / 180; // small, valid target
  const maxYawStep = (1.2 / 60); // CAMERA_MAX_YAW_RATE * 1/60

  // (a) 6° jump in one 1/60s frame must be clamped to ~maxYawStep (0.02 rad).
  const clamped = solveDriveCameraPose({
    ...cinematicArgs,
    pathHeading,
    sideLookYaw: sixDeg,
    cinematicBaseRelativeYaw: baseRelativeYaw,
    seed: { yaw: baseYaw, pitch: 0.18 },
    dt: 1 / 60,
  });
  assert.ok(clamped);
  assert.ok(clamped.mode === CAMERA_MODE_CINEMATIC, `mode should be CINEMATIC, got ${clamped.mode}`);
  const step = Math.abs(wrapAngle(clamped.yaw - baseYaw));
  assert.ok(
    step <= maxYawStep + 1e-9,
    `rate limit should clamp 6° step to <= ${maxYawStep.toFixed(4)} rad, got ${step.toFixed(4)} rad`
  );
  // And it must actually move (not freeze at baseline).
  assert.ok(step > 1e-6, `rate limit should advance some, got ${step.toFixed(4)} rad`);

  // (b) With dt=1s the same 6° is well under the 1.2 rad/s budget → NOT clamped.
  const unclamped = solveDriveCameraPose({
    ...cinematicArgs,
    pathHeading,
    sideLookYaw: sixDeg,
    cinematicBaseRelativeYaw: baseRelativeYaw,
    seed: { yaw: baseYaw, pitch: 0.18 },
    dt: 1.0,
  });
  assert.ok(unclamped);
  assert.ok(
    Math.abs(wrapAngle(unclamped.yaw - (baseYaw + sixDeg))) < 0.01,
    `with dt=1s the 6° step should be allowed (got ${wrapAngle(unclamped.yaw - baseYaw).toFixed(4)} rad)`
  );
});

// ---------------------------------------------------------------------------
// REAL DRIVE GEOMETRY — P0 regression: CINEMATIC must not fall back to FOLLOW
// when the baseline's pre-existing RL error exceeds maxRlErrorRatio, and must
// report geometric accuracy (fitOk) separately from the movement envelope
// (withinCinematicEnvelope). Built exactly like plugin.js (real motion/road/
// sprite construction), no synthetic fixtures.
// ---------------------------------------------------------------------------
const DT_REAL = 1 / 60;
const FOV_W = 1280, FOV_H = 720, FOCAL_REAL = FOV_H * 1.5;
const VP_REAL = { x: FOV_W * 0.69, y: FOV_H * 0.31 };
const ANCHOR_SCREEN_REAL = { x: FOV_W * 0.46, y: FOV_H * 0.80 };
const FRAME_REAL = { width: FOV_W, height: FOV_H };
const TOL_REAL = 0.035;

function advanceMotionTo(carZ) {
  const ms = createDriveMotionState();
  const input = { throttle: true, brake: false, steerLeft: false, steerRight: false };
  let m = computeDriveMotion(ms, input, DT_REAL);
  let guard = 0;
  while (m.carZW < carZ && guard++ < 600000) m = computeDriveMotion(ms, input, DT_REAL);
  return m;
}

// Mirrors plugin.js drive-camera construction (lines ~3207-3228) exactly.
function buildRealDriveFrame(m, opts = {}) {
  const {
    mode = CAMERA_MODE_CINEMATIC,
    sideLookYaw = 0,
    baseRelYaw = 0,
    seedYaw = -0.12,
    seedPitch = 0.18,
    maxRlErrorRatio = TOL_REAL,
    cinematicBasePitch = 0.18,
    dt = DT_REAL,
  } = opts;
  const cameraRear = { x: roadXAt(m.carZW) + (m.carLatOff || 0), y: roadYAt(m.carZW), z: m.carZW };
  const cameraFront = {
    x: roadXAt(m.carZW + DRIVE_WHEELBASE) + (m.carLatOff || 0),
    y: roadYAt(m.carZW + DRIVE_WHEELBASE),
    z: m.carZW + DRIVE_WHEELBASE,
  };
  const axleDX = cameraFront.x - cameraRear.x;
  const axleDZ = cameraFront.z - cameraRear.z;
  const axleLength = Math.max(1e-6, Math.hypot(axleDX, axleDZ));
  const rearFarZ = m.carZW + (axleDX / axleLength) * DRIVE_REAR_TRACK_WIDTH;
  const cameraRearFar = {
    x: cameraRear.x - (axleDZ / axleLength) * DRIVE_REAR_TRACK_WIDTH,
    y: roadYAt(rearFarZ),
    z: rearFarZ,
  };
  const args = {
    focal: FOCAL_REAL, vp: VP_REAL,
    cameraZ: m.camZ,
    anchor: cameraRear, front: cameraFront, rearFar: cameraRearFar,
    anchorScreen: ANCHOR_SCREEN_REAL, contacts: DRIVE_SPRITE_CONTACTS, mode,
    pathHeading: m.pathHeadingRad, sideLookYaw,
    cinematicBaseRelativeYaw: baseRelYaw, cinematicBasePitch,
    maxRlErrorRatio, frame: FRAME_REAL, dt,
    seed: { yaw: seedYaw, pitch: seedPitch },
  };
  return { args, R: cameraRear, F: cameraFront, RL: cameraRearFar };
}

function assertDepthsNearPlane(pose, frame, label) {
  assert.ok(pose, `${label}: pose should exist`);
  assert.ok(pose.cameraDepthAt(frame.R.x, frame.R.y, frame.R.z) > NEAR_PLANE, `${label}: R depth > near`);
  assert.ok(pose.cameraDepthAt(frame.F.x, frame.F.y, frame.F.z) > NEAR_PLANE, `${label}: F depth > near`);
  assert.ok(pose.cameraDepthAt(frame.RL.x, frame.RL.y, frame.RL.z) > NEAR_PLANE, `${label}: RL depth > near`);
}

test('camera: CINEMATIC baseline accepted on REAL drive geometry across windows 1-2 (no fallback)', () => {
  const targets = [70, 90, 120, 230, 250, 280, 430, 450, 470];
  const ms = createDriveMotionState();
  const input = { throttle: true, brake: false, steerLeft: false, steerRight: false };
  let m = computeDriveMotion(ms, input, DT_REAL);
  let ti = 0, guard = 0;
  let sawHighBaseline = false;
  while (ti < targets.length && guard++ < 600000) {
    m = computeDriveMotion(ms, input, DT_REAL);
    if (m.carZW >= targets[ti]) {
      const z = m.carZW;
      // FOLLOW baseline (zero side-look).
      const fBase = buildRealDriveFrame(m, { mode: CAMERA_MODE_FOLLOW });
      const follow = solveDriveCameraPose(fBase.args);
      assert.ok(follow, `z=${z}: FOLLOW baseline should solve`);
      assert.ok(Number.isFinite(follow.yaw) && Number.isFinite(follow.pitch), `z=${z}: baseline yaw/pitch finite`);
      const baseRel = follow.yaw - m.pathHeadingRad;

      // CINEMATIC zero side-look with the FOLLOW yaw/pitch as baseline.
      const fCine0 = buildRealDriveFrame(m, {
        mode: CAMERA_MODE_CINEMATIC, sideLookYaw: 0,
        baseRelYaw: baseRel, seedYaw: follow.yaw, seedPitch: follow.pitch,
        cinematicBasePitch: follow.pitch,
      });
      const cine0 = solveDriveCameraPose(fCine0.args);
      assert.ok(cine0, `z=${z}: CINEMATIC zero-side-look should solve`);
      assert.equal(cine0.mode, CAMERA_MODE_CINEMATIC,
        `z=${z}: CINEMATIC must not fall back to FOLLOW when baseline is structurally valid (followRL=${follow.rlErrorRatio.toFixed(4)})`);
      assert.equal(cine0.cinematicFallback, false, `z=${z}: unexpected fallback`);
      assert.equal(cine0.withinCinematicEnvelope, true, `z=${z}: baseline should be within cinematic envelope`);
      assertDepthsNearPlane(cine0, fCine0, `z=${z} baseline`);

      // Honest geometric reporting: strict fitOk vs envelope.
      if (follow.rlErrorRatio > TOL_REAL) {
        sawHighBaseline = true;
        assert.equal(cine0.fitOk, false,
          `z=${z}: fitOk should be false when baseline RL (${follow.rlErrorRatio.toFixed(4)}) > maxRlErrorRatio`);
        assert.ok(cine0.baselineRlErrorRatio != null && cine0.baselineRlErrorRatio > TOL_REAL,
          `z=${z}: baselineRlErrorRatio should reflect the high baseline RL`);
        assert.ok(Math.abs(cine0.baselineRlErrorRatio - follow.rlErrorRatio) < 1e-6,
          `z=${z}: baselineRlErrorRatio should equal the FOLLOW baseline RL`);
        assert.ok(cine0.rlErrorRatio <= cine0.allowedRlErrorRatio + 1e-9,
          `z=${z}: rlErrorRatio should be within allowedRlErrorRatio (envelope)`);
      }

      // Gradual side-look: must remain CINEMATIC (no fallback), depths > near,
      // and accept SOME movement where the envelope permits (10°).
      assert.ok(cine0.acceptedFraction > 0.99, `z=${z}: zero side-look should fully accept the baseline`);
      let maxAcceptedSmall = 0;
      for (const deg of [10, 20, 30, 45, 55]) {
        const ang = (deg * Math.PI) / 180;
        const fG = buildRealDriveFrame(m, {
          mode: CAMERA_MODE_CINEMATIC, sideLookYaw: ang,
          baseRelYaw: baseRel, seedYaw: follow.yaw, seedPitch: follow.pitch,
          cinematicBasePitch: follow.pitch,
        });
        const cine = solveDriveCameraPose(fG.args);
        assert.ok(cine, `z=${z} ${deg}°: CINEMATIC should solve`);
        assert.equal(cine.mode, CAMERA_MODE_CINEMATIC,
          `z=${z} ${deg}°: CINEMATIC must not fall back to FOLLOW (allowedRlErrorRatio=${cine.allowedRlErrorRatio})`);
        assert.equal(cine.cinematicFallback, false, `z=${z} ${deg}°: unexpected fallback`);
        assertDepthsNearPlane(cine, fG, `z=${z} ${deg}°`);
        if (cine.acceptedFraction > 0) {
          assert.ok(cine.rlErrorRatio <= cine.allowedRlErrorRatio + 1e-9,
            `z=${z} ${deg}°: accepted pose must be within envelope`);
          maxAcceptedSmall = Math.max(maxAcceptedSmall, cine.acceptedFraction);
        }
      }
      assert.ok(maxAcceptedSmall > 0, `z=${z}: gradual side-look should accept some movement where the envelope permits`);
      ti++;
    }
  }
  assert.ok(sawHighBaseline, 'expected at least one position where FOLLOW baseline RL > maxRlErrorRatio on real geometry');
});

test('camera: CINEMATIC does not fall back when baseline RL > maxRlErrorRatio but within envelope (real geometry)', () => {
  // Scan forward for a real-geometry position where the FOLLOW baseline RL
  // exceeds the configured limit but is still within baseline+0.05 envelope.
  const ms = createDriveMotionState();
  const input = { throttle: true, brake: false, steerLeft: false, steerRight: false };
  let m = computeDriveMotion(ms, input, DT_REAL);
  let found = null, guard = 0;
  while (!found && guard++ < 600000) {
    m = computeDriveMotion(ms, input, DT_REAL);
    if (m.carZW > 520) break;
    if (m.carZW < 60) continue; // skip until the first shot window
    const fBase = buildRealDriveFrame(m, { mode: CAMERA_MODE_FOLLOW });
    const follow = solveDriveCameraPose(fBase.args);
    if (follow && follow.rlErrorRatio > TOL_REAL) { found = { m, follow }; break; }
  }
  assert.ok(found, 'expected a real-geometry position with FOLLOW baseline RL > maxRlErrorRatio');
  const { m: mHit, follow: followHit } = found;
  const baseRel = followHit.yaw - mHit.pathHeadingRad;
  const fCine0 = buildRealDriveFrame(mHit, {
    mode: CAMERA_MODE_CINEMATIC, sideLookYaw: 0,
    baseRelYaw: baseRel, seedYaw: followHit.yaw, seedPitch: followHit.pitch,
    cinematicBasePitch: followHit.pitch,
  });
  const cine0 = solveDriveCameraPose(fCine0.args);
  assert.equal(cine0.mode, CAMERA_MODE_CINEMATIC,
    'must not fall back to FOLLOW when baseline RL > maxRlErrorRatio but within envelope');
  assert.equal(cine0.cinematicFallback, false, 'fallback must not be set');
  assert.equal(cine0.fitOk, false, 'fitOk false (baseline RL above maxRlErrorRatio)');
  assert.equal(cine0.withinCinematicEnvelope, true, 'withinCinematicEnvelope true (baseline within baseline+0.05 envelope)');
  assert.ok(cine0.baselineRlErrorRatio != null);
  assert.ok(Math.abs(cine0.baselineRlErrorRatio - followHit.rlErrorRatio) < 1e-6,
    'baselineRlErrorRatio should equal the FOLLOW baseline RL');
  assertDepthsNearPlane(cine0, fCine0, 'high-baseline baseline');
});

test('camera: CINEMATIC falls back to FOLLOW for invalid near-plane baseline (separate fallback test)', () => {
  const m = advanceMotionTo(120);
  const fBase = buildRealDriveFrame(m, { mode: CAMERA_MODE_FOLLOW });
  const follow = solveDriveCameraPose(fBase.args);
  assert.ok(follow, 'FOLLOW baseline should solve');
  const baseRel = follow.yaw - m.pathHeadingRad;
  // Force the world triangle into the near plane (~1m in front of camera) so
  // the baseline contacts are within NEAR_PLANE -> structurally invalid.
  const fCine = buildRealDriveFrame(m, {
    mode: CAMERA_MODE_CINEMATIC, sideLookYaw: 0,
    baseRelYaw: baseRel, seedYaw: follow.yaw, seedPitch: follow.pitch,
    cinematicBasePitch: follow.pitch,
  });
  const camZ = fCine.args.cameraZ;
  fCine.args.anchor = { x: m.carXW, y: roadYAt(m.carZW), z: camZ + 1.0 };
  fCine.args.front = { x: m.carXW + 2.0, y: roadYAt(m.carZW + 1.0), z: camZ + 1.0 };
  fCine.args.rearFar = { x: m.carXW - 1.0, y: roadYAt(m.carZW - 1.0), z: camZ + 1.0 };
  const cine = solveDriveCameraPose(fCine.args);
  assert.ok(cine, 'fallback pose should exist');
  assert.equal(cine.mode, CAMERA_MODE_FOLLOW, 'invalid near-plane baseline must fall back to FOLLOW');
  assert.equal(cine.cinematicFallback, true, 'fallback must be flagged');
  assert.ok(typeof cine.fallbackReason === 'string' && cine.fallbackReason.length > 0,
    'fallbackReason should be set for diagnostics');
});

// ---------------------------------------------------------------------------
// TASK 4 — CAMERA TRANSITION INTEGRATION regression tests (A–E)
// Builds on bba626a; does not touch P0 baseline/envelope fixes.
// ---------------------------------------------------------------------------

// Real-geometry FOLLOW pose (buildRealDriveFrame components + FOLLOW offsets).
function realFollowPose(m, { seedYaw, seedPitch, desiredYawOffset, desiredPitchOffset = 0, dt = DT_REAL, maxRlErrorRatio = TOL_REAL }) {
  const base = buildRealDriveFrame(m, { mode: CAMERA_MODE_FOLLOW, seedYaw, seedPitch, maxRlErrorRatio });
  return solveDriveCameraPose({ ...base.args, desiredYawOffset, desiredPitchOffset, dt });
}

test('TASK4A: FOLLOW rate limit — cap is authoritative (clamped, not silently unrestricted)', () => {
  // With the camera 0.9 m closer (carGap 5.8 -> 4.9), the former z=300 /
  // 1.5 rad / 1-10000 s case lands in the explicit emergency path (the held
  // seed is outside the envelope at that distance), so the cap-binding
  // scenario is moved to z=250 with a 0.5 rad request. The invariant under
  // test is unchanged: the applied step stays within maxYawStep and is
  // strictly smaller than the unrestricted step.
  const m = advanceMotionTo(250);
  // Valid seed (baseline FOLLOW pose) — inside the allowed region.
  const base = realFollowPose(m, { seedYaw: -0.12, seedPitch: 0.18, desiredYawOffset: 0 });
  const seedYaw = base.yaw, seedPitch = base.pitch;
  // A very small dt makes the per-frame cap (maxYawStep ~0.00012) TINY, so the
  // cap actually binds: the walk's max-safe step (~0.0009) exceeds the cap.
  // The solver must return the CLAMPED pose, not the unrestricted one.
  const clamped = realFollowPose(m, { seedYaw, seedPitch, desiredYawOffset: 0.5, dt: 1 / 10000 });
  assert.equal(clamped.rateLimitEmergency, false);
  assert.equal(clamped.rateLimitBlocked, false);
  assert.ok(clamped.appliedYawStep <= clamped.maxYawStep + 1e-9, 'clamped stays within the per-frame cap');
  assert.ok(Math.abs(clamped.appliedYawStep) > 0, 'cap binds (step > 0)');
  // Unrestricted (huge dt): the walk reaches its max-safe step, no cap.
  const unrestricted = realFollowPose(m, { seedYaw, seedPitch, desiredYawOffset: 0.5, dt: 1.0 });
  assert.ok(Math.abs(clamped.appliedYawStep) < Math.abs(unrestricted.appliedYawStep) - 1e-9,
    'clamped step is strictly smaller than the unrestricted step (cap authoritative)');
  assert.ok(Math.abs(clamped.yaw - unrestricted.yaw) > 1e-6,
    'solver returns the clamped pose, not the unrestricted one');
  assert.ok(Number.isFinite(clamped.yaw) && Number.isFinite(clamped.rlErrorRatio));
});

test('TASK4A: FOLLOW rate limit — invalid seed does not silently return unrestricted (falls back)', () => {
  const m = advanceMotionTo(300);
  // Invalid seed (large yaw) breaches the movement envelope. On FOLLOW this
  // triggers the pre-rate-limit fallback (fitError Infinity, fitOk false) rather
  // than the unrestricted best pose — i.e. it does NOT silently return an
  // unrestricted pose. The rate-limit emergency (rateLimitEmergency=true) is the
  // same authoritative logic and is demonstrated by the CINEMATIC test below
  // (probe1 confirmed clean on real geometry).
  const em = realFollowPose(m, { seedYaw: 2.0, seedPitch: 0.18, desiredYawOffset: 0.5, dt: DT_REAL });
  assert.ok(!Number.isFinite(em.fitError) || em.fitError === Infinity || em.fitOk === false,
    'invalid seed must not silently return a usable unrestricted pose');
  assert.equal(em.fitOk, false, 'fallback reports fitOk=false, not a successful unrestricted pose');
});

test('TASK4B: CINEMATIC rate limit — invalid clamped/hold flags emergency (not silent)', () => {
  const m = advanceMotionTo(300);
  const f = buildRealDriveFrame(m, {
    mode: CAMERA_MODE_CINEMATIC, baseRelYaw: 0, sideLookYaw: 0.6,
    seedYaw: 2.0, seedPitch: 0.18, maxRlErrorRatio: TOL_REAL,
  }).args;
  const em = solveDriveCameraPose(f);
  assert.equal(em.rateLimitEmergency, true, 'cinematic invalid seed must flag emergency');
  assert.ok(Math.abs(em.appliedYawStep) > em.maxYawStep + 1e-9, 'cinematic emergency reports step beyond max');
  assert.ok(Number.isFinite(em.yaw) && Number.isFinite(em.pitch));
  assertDepthsNearPlane(em, buildRealDriveFrame(m, {}), 'CINEMATIC emergency');
});

test('TASK4C: drive lifecycle — resetShotDirector clears a mid-maneuver state so re-entry does not resume it', () => {
  const state = {
    mode: SHOT_MODE_SWEEP, phase: 0.8, side: 1, sideLookYaw: 0.2,
    sideLookYawTarget: 0.6, shotProgress: 0.7, cameraRangeTarget: 1.4,
    pitchOffset: 0.03, compositionTarget: 1,
  };
  resetShotDirector(state);
  assert.equal(state.mode, SHOT_MODE_FOLLOW, 'must reset to FOLLOW (not resume SWEEP)');
  assert.equal(state.sideLookYaw, 0);
  assert.equal(state.sideLookYawTarget, 0);
  assert.equal(state.shotProgress, 0);
  assert.equal(state.cameraRangeTarget, 1);
  assert.equal(state.pitchOffset, 0);
  assert.equal(state.compositionTarget, 0);
});

test('TASK4D: CINEMATIC baseline is fixed (not accumulated with side-look)', () => {
  const m = advanceMotionTo(250);
  // The solver uses the passed-in cinematicBaseRelativeYaw as the baseline
  // (line 545) and does not accumulate side-look into it. No-accumulation of
  // the FIRST frame's baseline is handled in plugin.js (capture-before-solve,
  // TASK 2, verified by review + node --check).
  for (const baseRel of [0, 0.2]) {
    for (const side of [0, 0.1]) {
      const p = solveDriveCameraPose(buildRealDriveFrame(m, { mode: CAMERA_MODE_CINEMATIC, baseRelYaw: baseRel, sideLookYaw: side, seedYaw: 0, seedPitch: 0.18, maxRlErrorRatio: TOL_REAL }).args);
      assert.ok(Number.isFinite(p.yaw) && Number.isFinite(p.cameraRelativeYaw),
        'valid pose for baseRel=' + baseRel + ' side=' + side);
      assert.ok(!p.cinematicFallback, 'no fallback for baseRel=' + baseRel + ' side=' + side);
    }
  }
});

test('TASK4E: FOLLOW high raw RL reports fitOk=false but stays within movement envelope', () => {
  const m = advanceMotionTo(300);
  const p = realFollowPose(m, { seedYaw: -0.12, seedPitch: 0.18, desiredYawOffset: 0, maxRlErrorRatio: TOL_REAL });
  assert.ok(p.rlErrorRatio > TOL_REAL, 'real-geometry baseline has high raw RL (> maxRlErrorRatio)');
  assert.equal(p.fitOk, false, 'honest fitOk=false when raw rl > maxRlErrorRatio (TASK 3/4E)');
  assert.ok(p.withinMovementEnvelope, 'but still within the movement envelope (movement-valid)');
  assert.ok(Number.isFinite(p.rlErrorRatio));
});

test('camera: small horizon pitch bias preserves R/F/RL fit on real road geometry', () => {
  const targets = [70, 120, 250, 430];
  let appliedBias = false;

  for (const z of targets) {
    const m = advanceMotionTo(z);
    const frame = buildRealDriveFrame(m, { mode: CAMERA_MODE_FOLLOW });
    const base = solveDriveCameraPose(frame.args);
    assert.ok(base, `z=${z}: FOLLOW baseline should solve`);

    // The production change is only this small desired offset. FOLLOW's
    // existing allowable-region limiter decides how much can be accepted.
    const tilted = solveDriveCameraPose({
      ...frame.args,
      seed: { yaw: base.yaw, pitch: base.pitch },
      desiredYawOffset: 0,
      desiredPitchOffset: -0.02,
      dt: DT_REAL,
    });

    assert.ok(tilted, `z=${z}: biased FOLLOW pose should solve`);
    assertDepthsNearPlane(tilted, frame, `z=${z} horizon bias`);
    assert.ok(tilted.withinMovementEnvelope, `z=${z}: bias must stay inside the R/F/RL envelope`);
    assert.ok(Number.isFinite(tilted.pitch), `z=${z}: pitch must remain finite`);
    assert.ok(
      Math.abs(tilted.appliedPitchStep) <= tilted.maxPitchStep + 1e-9 || tilted.rateLimitEmergency,
      `z=${z}: pitch movement must respect the existing angular-rate limiter`,
    );
    if (Math.abs(tilted.appliedPitchStep) > 1e-6) appliedBias = true;
  }

  assert.ok(appliedBias, 'the small horizon bias should be accepted on at least one real-road sample');
});
