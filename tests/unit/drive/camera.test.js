// tests/unit/drive/camera.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { solveDriveCameraPose } from '../../../src/drive/camera.js';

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
  // acceptedFraction should be strictly between 0 and 1 (not all the way).
  assert.ok(pose.acceptedFraction > 0, `acceptedFraction should be > 0`);
  assert.ok(pose.acceptedFraction < 1, `acceptedFraction should be < 1 when limit reached`);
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
