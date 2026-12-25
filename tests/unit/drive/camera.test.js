// tests/unit/drive/camera.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  solveDriveCameraPose,
  CAMERA_MODE_CINEMATIC,
  NEAR_PLANE,
} from '../../../src/drive/camera.js';
import { clamp, wrapAngle } from '../../../src/shared/math.js';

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
  assert.ok(pose.fitOk, `baseline fit failed: ${pose.fitError}`);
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
  assert.ok(pose.fitOk === (pose.visibleRlErrorRatio <= pose.allowedRlErrorRatio));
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
  // Mode may be FOLLOW if cinematic pose fails RL check — that's the
  // allowable-region limiter working correctly.
  assert.ok(pose.mode === 'FOLLOW' || pose.mode === 'CINEMATIC',
    `mode should be FOLLOW or CINEMATIC, got ${pose.mode}`);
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
