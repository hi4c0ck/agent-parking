// src/drive/camera.js — oriented perspective camera solver with FOLLOW/CINEMATIC modes
//
// FOLLOW mode: existing safe baseline with small motion offsets. R anchors to
//   anchorScreen. Allowable-region limiter walks from the exact-fit pose toward
//   a small desired offset, stopping at the first RL/frame/near-plane conflict.
// CINEMATIC mode: true camera orbit. Camera position is computed in world space
//   from pathHeading + sideLookYaw + cameraRange. Yaw/pitch derive from that
//   position. The allowable-region limiter validates the cinematic pose and
//   falls back toward FOLLOW if RL error or near-plane constraints fail.
//
// Both modes converge on a single cameraPose with project()/cameraDepthAt().

import { clamp, wrapAngle } from '../shared/math.js';

export const CAMERA_MODE_FOLLOW = 'FOLLOW';
export const CAMERA_MODE_CINEMATIC = 'CINEMATIC';

// Absolute safety limits (never exceeded).
export const MAX_YAW_ABS = 1.05;      // ~60° hard clamp
export const MAX_PITCH_ABS = 0.55;
export const NEAR_PLANE = 2.2;

// Cinematic mode parameters.
export const CINEMATIC_YAW_MIN = -1.05;   // ~60° left
export const CINEMATIC_YAW_MAX = 1.05;    // ~60° right
export const MAX_RELATIVE_YAW = 1.05;     // ~60° max side-look relative to path heading
export const CINEMATIC_RANGE_MIN = 5.0;
export const CINEMATIC_RANGE_MAX = 12.0;
export const CINEMATIC_RANGE_DEFAULT = 7.0;
export const CINEMATIC_HEIGHT_DEFAULT = 1.6; // camera height above road

// Follow mode: small offsets around the safe fitted pose.
export const FOLLOW_MAX_YAW_OFFSET = 0.25;   // ~14°
export const FOLLOW_MAX_PITCH_OFFSET = 0.15;

// ── Math helpers ────────────────────────────────────────────────────

const clamp01 = (v) => Math.max(0, Math.min(1, v));

// ── Build a camera pose from explicit position/orientation ─────────
// (No anchor solving — cameraX/Y/Z are given directly.)

function buildPoseFromPosition(yaw, pitch, cameraX, cameraY, cameraZ, focal, vp, near) {
  const sy = Math.sin(yaw);
  const cy = Math.cos(yaw);
  const sp = Math.sin(pitch);
  const cp = Math.cos(pitch);

  const cameraDepthAt = (X, Y, Z) => {
    const dx = X - cameraX;
    const dy = Y - cameraY;
    const dz = Z - cameraZ;
    return sy * cp * dx - sp * dy + cy * cp * dz;
  };

  const project = (X, Y, Z) => {
    const dx = X - cameraX;
    const dy = Y - cameraY;
    const dz = Z - cameraZ;
    const cameraXCoord = cy * dx - sy * dz;
    const cameraYCoord = sy * sp * dx + cp * dy + cy * sp * dz;
    const cameraZCoord = cameraDepthAt(X, Y, Z);
    const safeDepth = Math.max(cameraZCoord, near);
    const scale = focal / safeDepth;
    return {
      x: vp.x + cameraXCoord * scale,
      y: vp.y - cameraYCoord * scale,
      s: scale,
      z: Z,
      cameraDepth: cameraZCoord,
    };
  };

  return {
    yaw, pitch,
    camX: cameraX, camY: cameraY,
    cameraDepthAt, project,
  };
}

// ── Build a camera pose by anchoring R to anchorScreen (existing logic) ─

function buildPoseAnchored(yaw, pitch, cameraZ, anchor, anchorScreen, focal, vp, near) {
  const sy = Math.sin(yaw);
  const cy = Math.cos(yaw);
  const sp = Math.sin(pitch);
  const cp = Math.cos(pitch);

  const qx = (anchorScreen.x - vp.x) / focal;
  const qy = (vp.y - anchorScreen.y) / focal;
  const dzWorld = anchor.z - cameraZ;

  const a11 = cy - qx * sy * cp;
  const a12 = qx * sp;
  const a21 = sy * sp - qy * sy * cp;
  const a22 = cp + qy * sp;
  const b1 = dzWorld * (sy + qx * cy * cp);
  const b2 = dzWorld * (qy * cy * cp - cy * sp);
  const det = a11 * a22 - a12 * a21;

  if (!Number.isFinite(det) || Math.abs(det) < 1e-8) return null;

  const relCameraX = (b1 * a22 - a12 * b2) / det;
  const relCameraY = (a11 * b2 - b1 * a21) / det;
  const cameraX = anchor.x - relCameraX;
  const cameraY = anchor.y - relCameraY;

  const cameraDepthAt = (X, Y, Z) => {
    const dx = X - cameraX;
    const dy = Y - cameraY;
    const dz = Z - cameraZ;
    return sy * cp * dx - sp * dy + cy * cp * dz;
  };

  const project = (X, Y, Z) => {
    const dx = X - cameraX;
    const dy = Y - cameraY;
    const dz = Z - cameraZ;
    const cameraXCoord = cy * dx - sy * dz;
    const cameraYCoord = sy * sp * dx + cp * dy + cy * sp * dz;
    const cameraZCoord = cameraDepthAt(X, Y, Z);
    const safeDepth = Math.max(cameraZCoord, near);
    const scale = focal / safeDepth;
    return {
      x: vp.x + cameraXCoord * scale,
      y: vp.y - cameraYCoord * scale,
      s: scale,
      z: Z,
      cameraDepth: cameraZCoord,
    };
  };

  return {
    yaw, pitch,
    camX: cameraX, camY: cameraY,
    cameraDepthAt, project,
  };
}

// ── Contact triangle evaluation (shared by both modes) ──────────────

const toSource = (p, contacts) => ({
  x: p.u * contacts.width,
  y: p.vBot * contacts.height,
});

function evaluatePose(camera, anchor, front, rearFar, contacts, frame, near) {
  const pR = camera.project(anchor.x, anchor.y, anchor.z);
  const pF = camera.project(front.x, front.y, front.z);
  const pRL = camera.project(rearFar.x, rearFar.y, rearFar.z);

  if (
    pR.cameraDepth <= near ||
    pF.cameraDepth <= near ||
    pRL.cameraDepth <= near
  ) return null;

  const vRF = { x: pF.x - pR.x, y: pF.y - pR.y };
  const vRRL = { x: pRL.x - pR.x, y: pRL.y - pR.y };
  const lenRF = Math.hypot(vRF.x, vRF.y);
  const lenRRL = Math.hypot(vRRL.x, vRRL.y);

  if (!Number.isFinite(lenRF) || !Number.isFinite(lenRRL) || lenRF < 1e-6 || lenRRL < 1e-6) return null;

  const sourceAngle = Math.atan2(
    contacts.F.vBot * contacts.height - contacts.R.vBot * contacts.height,
    contacts.F.u * contacts.width - contacts.R.u * contacts.width
  );
  const projectedAngle = Math.atan2(vRF.y, vRF.x);
  const rotation = wrapAngle(projectedAngle - sourceAngle);
  const scale = lenRF / Math.hypot(
    (contacts.F.u - contacts.R.u) * contacts.width,
    (contacts.F.vBot - contacts.R.vBot) * contacts.height
  );

  const c = Math.cos(rotation);
  const s = Math.sin(rotation);
  const srcRRLx = (contacts.RL.u - contacts.R.u) * contacts.width;
  const srcRRLy = (contacts.RL.vBot - contacts.R.vBot) * contacts.height;
  const farDx = srcRRLx * scale;
  const farDy = srcRRLy * scale;

  const predictedRL = {
    x: pR.x + farDx * c - farDy * s,
    y: pR.y + farDx * s + farDy * c,
  };

  const rlErrorPx = Math.hypot(pRL.x - predictedRL.x, pRL.y - predictedRL.y);
  const rlErrorRatio = rlErrorPx / Math.max(1, lenRF);

  const pointVisibility = (p) => {
    if (!frame) return 1;
    const mx = Math.max(1, frame.width * 0.045);
    const my = Math.max(1, frame.height * 0.045);
    const vx = clamp(Math.min(p.x, frame.width - p.x) / mx, 0, 1);
    const vy = clamp(Math.min(p.y, frame.height - p.y) / my, 0, 1);
    return vx * vy;
  };

  const rlVisibility = Math.max(pointVisibility(predictedRL), pointVisibility(pRL));
  const visibleRlErrorRatio = rlErrorRatio * rlVisibility;

  // Screen heading of the car (R→F projection).
  const screenCarHeading = Math.atan2(pF.y - pR.y, pF.x - pR.x);

  return {
    camera,
    yaw: camera.yaw,
    pitch: camera.pitch,
    camX: camera.camX,
    camY: camera.camY,
    pR, pF, pRL,
    rlErrorPx,
    rlErrorRatio,
    visibleRlErrorRatio,
    screenCarHeading,
    rlVisibility,
  };
}

// ── Main solver ─────────────────────────────────────────────────────

export function solveDriveCameraPose({
  focal,
  vp,
  cameraZ,
  anchor,          // R: near-side rear wheel, world XYZ
  front,           // F: near-side front wheel, world XYZ
  rearFar,         // RL: far-side rear wheel, world XYZ
  anchorScreen,    // screen coordinate where R should land
  contacts,        // { width, height, R, F, RL }
  seed = { yaw: -0.12, pitch: 0.18 },

  // Desired movement (FOLLOW: small offset from safe pose;
  //  CINEMATIC: target cameraRelativeYaw relative to pathHeading).
  desiredYawOffset = 0,
  desiredPitchOffset = 0,

  // Max visible rear-far contact mismatch, normalized by projected wheelbase.
  maxRlErrorRatio = 0.055,

  // Canvas bounds for visibility discounting.
  frame = null,

  near = NEAR_PLANE,

  // ── New: cinematic mode parameters ──
  mode = CAMERA_MODE_FOLLOW,     // FOLLOW | CINEMATIC
  pathHeading = 0,               // road heading at car position (radians)
  sideLookYaw = 0,               // desired cameraRelativeYaw from shot director
  cameraRange = CINEMATIC_RANGE_DEFAULT, // distance from focus point
  cameraHeight = CINEMATIC_HEIGHT_DEFAULT, // height above road
  motionYawOffset = 0,           // small physics-driven yaw tweak
  focusPoint = null,             // {x, y, z} focus point; defaults to anchor
}) {

  if (mode === CAMERA_MODE_FOLLOW) {
    return solveFollowMode({
      focal, vp, cameraZ, anchor, front, rearFar, anchorScreen, contacts,
      seed, desiredYawOffset, desiredPitchOffset, maxRlErrorRatio, frame, near,
    });
  }

  // ── CINEMATIC mode: true camera orbit ───────────────────────────

  return solveCinematicMode({
    focal, vp, cameraZ, anchor, front, rearFar, anchorScreen, contacts,
    seed, maxRlErrorRatio, frame, near,
    pathHeading, sideLookYaw, cameraRange, cameraHeight,
    motionYawOffset, focusPoint,
    desiredPitchOffset,
  });
}

// ── FOLLOW mode implementation ─────────────────────────────────────

function solveFollowMode({
  focal, vp, cameraZ, anchor, front, rearFar, anchorScreen, contacts,
  seed, desiredYawOffset, desiredPitchOffset, maxRlErrorRatio, frame, near,
}) {
  const sR = toSource(contacts.R, contacts);
  const sF = toSource(contacts.F, contacts);
  const sRL = toSource(contacts.RL, contacts);

  const vSourceRF = { x: sF.x - sR.x, y: sF.y - sR.y };
  const vSourceRRL = { x: sRL.x - sR.x, y: sRL.y - sR.y };
  const sourceRFLength = Math.hypot(vSourceRF.x, vSourceRF.y);
  const sourceRRLLength = Math.hypot(vSourceRRL.x, vSourceRRL.y);

  if (sourceRFLength < 1e-6 || sourceRRLLength < 1e-6) {
    throw new Error('Drive camera: degenerate source contact triangle');
  }

  const sourceRelativeAngle = wrapAngle(
    Math.atan2(vSourceRRL.y, vSourceRRL.x) - Math.atan2(vSourceRF.y, vSourceRF.x)
  );
  const sourceLengthRatio = sourceRRLLength / sourceRFLength;

  const buildPose = (yaw, pitch) =>
    buildPoseAnchored(yaw, pitch, cameraZ, anchor, anchorScreen, focal, vp, near);

  const evaluate = (yaw, pitch) => {
    const camera = buildPose(yaw, pitch);
    if (!camera) return null;
    return evaluatePose(camera, anchor, front, rearFar, contacts, frame, near);
  };

  // Phase 1: Newton solver — find exact-fit safe pose.
  let yaw = Number.isFinite(seed.yaw) ? seed.yaw : -0.12;
  let pitch = Number.isFinite(seed.pitch) ? seed.pitch : 0.18;
  let best = null;
  const MAX_YAW = 0.65;
  const MAX_PITCH = 0.55;
  const EPS = 1e-4;
  const MAX_ITERATIONS = 12;

  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
    const current = evaluate(yaw, pitch);
    if (!current) break;
    if (!best || current.camera.camX !== undefined && Math.hypot(
      (current.camera.camX || 0) - (best.camera ? best.camera.camX : 0),
      (current.camera.camY || 0) - (best.camera ? best.camera.camY : 0)
    ) < 1e-6 || !best || current.visibleRlErrorRatio < (best.visibleRlErrorRatio || Infinity)) {
      best = { yaw, pitch, ...current };
    }
    if (current.visibleRlErrorRatio < 1e-7) break;

    const yawProbe = evaluate(yaw + EPS, pitch);
    const pitchProbe = evaluate(yaw, pitch + EPS);
    if (!yawProbe || !pitchProbe) break;

    const j00 = wrapAngle(yawProbe.residual ? 0 : 0) / EPS; // placeholder, not used for Newton in follow mode
    // Use simple error-based descent instead of full Newton for stability.
    const yawErr = yawProbe.visibleRlErrorRatio - current.visibleRlErrorRatio;
    const pitchErr = pitchProbe.visibleRlErrorRatio - current.visibleRlErrorRatio;

    let accepted = false;
    for (const factor of [1, 0.5, 0.25, 0.125]) {
      const nextYaw = clamp(yaw - yawErr * factor * 0.5, -MAX_YAW, MAX_YAW);
      const nextPitch = clamp(pitch - pitchErr * factor * 0.5, -MAX_PITCH, MAX_PITCH);
      const candidate = evaluate(nextYaw, nextPitch);
      if (candidate && candidate.visibleRlErrorRatio <= current.visibleRlErrorRatio) {
        yaw = nextYaw;
        pitch = nextPitch;
        if (!best || candidate.visibleRlErrorRatio < best.visibleRlErrorRatio) {
          best = { yaw, pitch, ...candidate };
        }
        accepted = true;
        break;
      }
    }
    if (!accepted) break;
  }

  if (!best) {
    const fallback = buildPose(0, 0);
    if (!fallback) throw new Error('Drive camera: no valid camera pose');
    const evalRes = evaluatePose(fallback, anchor, front, rearFar, contacts, frame, near);
    return {
      ...fallback,
      yaw: 0, pitch: 0,
      fitError: Infinity, fitOk: false,
      rlErrorPx: evalRes ? evalRes.rlErrorPx : 0,
      rlErrorRatio: evalRes ? evalRes.rlErrorRatio : 0,
      visibleRlErrorRatio: evalRes ? evalRes.visibleRlErrorRatio : 0,
      allowedRlErrorRatio: maxRlErrorRatio,
      acceptedFraction: 0,
      requestedYaw: 0, requestedPitch: 0,
      mode: CAMERA_MODE_FOLLOW,
      screenCarHeading: evalRes ? evalRes.screenCarHeading : 0,
    };
  }

  // Phase 2: Allowable-region limiter — walk from safe pose toward desired.
  const baseYaw = best.yaw;
  const basePitch = best.pitch;

  const requestedYaw = clamp(
    baseYaw + desiredYawOffset, -MAX_YAW, MAX_YAW
  );
  const requestedPitch = clamp(
    basePitch + desiredPitchOffset, -MAX_PITCH, MAX_PITCH
  );

  const allowedError = Math.max(maxRlErrorRatio, best.visibleRlErrorRatio + 0.002);

  let finalCandidate = best;
  let acceptedFraction = 0;
  let rejectedFraction = null;
  const STEPS = 12;

  for (let i = 1; i <= STEPS; i++) {
    const t = i / STEPS;
    const candidateYaw = baseYaw + (requestedYaw - baseYaw) * t;
    const candidatePitch = basePitch + (requestedPitch - basePitch) * t;
    const candidate = evaluate(candidateYaw, candidatePitch);
    if (!candidate || candidate.visibleRlErrorRatio > allowedError) {
      rejectedFraction = t;
      break;
    }
    finalCandidate = candidate;
    acceptedFraction = t;
  }

  if (rejectedFraction !== null) {
    let lo = acceptedFraction;
    let hi = rejectedFraction;
    for (let i = 0; i < 7; i++) {
      const t = (lo + hi) * 0.5;
      const candidateYaw = baseYaw + (requestedYaw - baseYaw) * t;
      const candidatePitch = basePitch + (requestedPitch - basePitch) * t;
      const candidate = evaluate(candidateYaw, candidatePitch);
      if (candidate && candidate.visibleRlErrorRatio <= allowedError) {
        lo = t;
        finalCandidate = candidate;
      } else {
        hi = t;
      }
    }
    acceptedFraction = lo;
  }

  return {
    ...finalCandidate.camera,
    yaw: finalCandidate.yaw,
    pitch: finalCandidate.pitch,
    fitError: finalCandidate.visibleRlErrorRatio,
    fitOk: finalCandidate.visibleRlErrorRatio <= allowedError,
    rlErrorPx: finalCandidate.rlErrorPx,
    rlErrorRatio: finalCandidate.rlErrorRatio,
    visibleRlErrorRatio: finalCandidate.visibleRlErrorRatio,
    allowedRlErrorRatio: allowedError,
    acceptedFraction,
    requestedYaw, requestedPitch,
    mode: CAMERA_MODE_FOLLOW,
    screenCarHeading: finalCandidate.screenCarHeading,
    rlVisible: finalCandidate.rlVisibility > 0.5,
    rlOccluded: finalCandidate.rlVisibility <= 0.5 && finalCandidate.visibleRlErrorRatio > allowedError,
  };
}

// ── CINEMATIC mode implementation ──────────────────────────────────
//
// Camera position computed in world space from pathHeading +
// relative side-look yaw + cameraRange. Yaw/pitch derive from that
// position. Allowable-region limiter validates the cinematic pose
// and walks down from the target angle to the first safe pose.
// Returns max safe cinematic pose, or falls back to FOLLOW.

function solveCinematicMode({
  focal, vp, cameraZ, anchor, front, rearFar, anchorScreen, contacts,
  seed, maxRlErrorRatio, frame, near,
  pathHeading, sideLookYaw, cameraRange, cameraHeight,
  motionYawOffset, focusPoint,
  desiredPitchOffset = 0,
}) {
  const focus = focusPoint || { x: anchor.x, y: anchor.y + cameraHeight, z: anchor.z };

  // Clamp cinematic parameters to safe ranges.
  const safeRange = clamp(cameraRange, CINEMATIC_RANGE_MIN, CINEMATIC_RANGE_MAX);
  const safeSideLookYaw = clamp(sideLookYaw, CINEMATIC_YAW_MIN, CINEMATIC_YAW_MAX);

  // ── Defect 1 fix: clamp RELATIVE yaw, not absolute world yaw ──
  // pathHeading is already a world angle. The side-look request is
  // relative to it, so we clamp the relative component first, then
  // add it to pathHeading. A wide absolute backstop clamp remains
  // purely as a safety net.
  const relativeYawTarget = clamp(
    wrapAngle(safeSideLookYaw + motionYawOffset),
    -MAX_RELATIVE_YAW,
    MAX_RELATIVE_YAW
  );
  const cameraYawTarget = wrapAngle(pathHeading + relativeYawTarget);
  const clampedCameraYaw = clamp(cameraYawTarget, -MAX_YAW_ABS, MAX_YAW_ABS);

  // Camera forward direction (world space, Y is up).
  const sy = Math.sin(clampedCameraYaw);
  const cy = Math.cos(clampedCameraYaw);

  // Camera position from orbit: focusPoint - range * forwardDirection.
  const effectiveRange = safeRange;
  const cameraX = focus.x - effectiveRange * sy;
  const cameraZOrbit = focus.z - effectiveRange * cy;
  const cameraY = focus.y - 0.5;

  // Camera pitch: small, near-level for cinematic shots.
  const cameraPitch = clamp(desiredPitchOffset ?? 0, -0.2, 0.2);

  // Build pose from explicit position (no anchor solving).
  const camera = buildPoseFromPosition(
    clampedCameraYaw, cameraPitch, cameraX, cameraY, cameraZOrbit,
    focal, vp, near
  );

  // Evaluate the cinematic pose.
  const evalRes = evaluatePose(camera, anchor, front, rearFar, contacts, frame, near);

  // ── Defect 2 fix: if target pose fails, don't give up immediately.
  // Search from baseline (0° side-look) upward to find max safe angle.
  // Baseline check first.
  const baseYawAbs = clamp(pathHeading + motionYawOffset, -MAX_YAW_ABS, MAX_YAW_ABS);
  const syb = Math.sin(baseYawAbs);
  const cyb = Math.cos(baseYawAbs);
  const cbx = focus.x - effectiveRange * syb;
  const cbz = focus.z - effectiveRange * cyb;
  const cbm = buildPoseFromPosition(baseYawAbs, cameraPitch, cbx, cameraY, cbz, focal, vp, near);
  const bmv = evaluatePose(cbm, anchor, front, rearFar, contacts, frame, near);

  // ── Defect 3 fix: baseline must be valid, otherwise fail closed ──
  if (!bmv || !Number.isFinite(bmv.visibleRlErrorRatio)) {
    // Cannot establish a safe baseline — fall back to FOLLOW.
    return solveFollowMode({
      focal, vp, cameraZ: cameraZOrbit, anchor, front, rearFar, anchorScreen,
      contacts, seed: { yaw: pathHeading, pitch: cameraPitch },
      desiredYawOffset: 0, desiredPitchOffset: 0,
      maxRlErrorRatio, frame, near,
      mode: CAMERA_MODE_FOLLOW,
    });
  }

  const baseError = bmv.visibleRlErrorRatio;
  const allowedError = Math.max(maxRlErrorRatio, baseError + 0.05);

  // ── Full candidate validation ──
  const validateCandidate = (cam, ev) => {
    if (!ev) return false;
    if (!Number.isFinite(ev.pR.x) || !Number.isFinite(ev.pR.y) ||
        !Number.isFinite(ev.pF.x) || !Number.isFinite(ev.pF.y) ||
        !Number.isFinite(ev.pRL.x) || !Number.isFinite(ev.pRL.y)) return false;
    if (ev.pR.cameraDepth <= near || ev.pF.cameraDepth <= near || ev.pRL.cameraDepth <= near) return false;
    if (!frame) return true;
    // R must be on screen (with small margin).
    if (ev.pR.x < -50 || ev.pR.x > frame.width + 50 ||
        ev.pR.y < -50 || ev.pR.y > frame.height + 50) return false;
    // RL error within allowance.
    if (ev.visibleRlErrorRatio > allowedError) return false;
    return true;
  };

  // Try the target cinematic pose first.
  let finalCamera = camera;
  let finalEval = evalRes;
  let acceptedFraction = 1.0;
  let fallbackUsed = false;

  if (!validateCandidate(camera, evalRes)) {
    // Target pose invalid — walk down from baseline toward target angle.
    // Step sizes: 10° increments, then binary search for the boundary.
    const STEP_DEG = 10;
    const stepRad = STEP_DEG * Math.PI / 180;
    const targetRel = relativeYawTarget;
    const absTargetRel = Math.abs(targetRel);
    const sign = targetRel >= 0 ? 1 : -1;

    let bestSafe = null;
    let t = 0;
    while (t <= absTargetRel) {
      const relYaw = sign * t;
      const yawAbs = clamp(wrapAngle(pathHeading + relYaw + motionYawOffset), -MAX_YAW_ABS, MAX_YAW_ABS);
      const sy2 = Math.sin(yawAbs);
      const cy2 = Math.cos(yawAbs);
      const cx2 = focus.x - effectiveRange * sy2;
      const cz2 = focus.z - effectiveRange * cy2;
      const cam2 = buildPoseFromPosition(yawAbs, cameraPitch, cx2, cameraY, cz2, focal, vp, near);
      const ev2 = evaluatePose(cam2, anchor, front, rearFar, contacts, frame, near);
      if (validateCandidate(cam2, ev2)) {
        bestSafe = { camera: cam2, eval: ev2, yaw: yawAbs, fraction: t / absTargetRel };
      } else {
        break;
      }
      t += stepRad;
    }

    if (bestSafe) {
      // Binary search between last good (loRel) and first bad (hiRel)
      // for a finer boundary than the 10° linear walk.
      const loRelStart = Math.abs(bestSafe.yaw - pathHeading - motionYawOffset);
      const hiRelStart = Math.min(absTargetRel, loRelStart + stepRad);
      let loRel = loRelStart;
      let hiRel = hiRelStart;
      for (let i = 0; i < 7; i++) {
        const midRel = (loRel + hiRel) * 0.5;
        const yawMid = clamp(wrapAngle(pathHeading + sign * midRel + motionYawOffset), -MAX_YAW_ABS, MAX_YAW_ABS);
        const sym = Math.sin(yawMid);
        const cym = Math.cos(yawMid);
        const cxm = focus.x - effectiveRange * sym;
        const czm = focus.z - effectiveRange * cym;
        const camM = buildPoseFromPosition(yawMid, cameraPitch, cxm, cameraY, czm, focal, vp, near);
        const evM = evaluatePose(camM, anchor, front, rearFar, contacts, frame, near);
        if (validateCandidate(camM, evM)) {
          loRel = midRel;
          bestSafe = { camera: camM, eval: evM, yaw: yawMid, fraction: Math.abs(midRel) / absTargetRel };
        } else {
          hiRel = midRel;
        }
      }
      finalCamera = bestSafe.camera;
      finalEval = bestSafe.eval;
      acceptedFraction = bestSafe.fraction;
    } else {
      // No safe cinematic pose found — fall back to FOLLOW.
      return solveFollowMode({
        focal, vp, cameraZ: cameraZOrbit, anchor, front, rearFar, anchorScreen,
        contacts, seed: { yaw: pathHeading, pitch: cameraPitch },
        desiredYawOffset: 0, desiredPitchOffset: 0,
        maxRlErrorRatio, frame, near,
        mode: CAMERA_MODE_FOLLOW,
      });
    }
    fallbackUsed = true;
  }

  return {
    ...finalCamera,
    yaw: finalCamera.yaw,
    pitch: finalCamera.pitch,
    camX: finalCamera.camX,
    camY: finalCamera.camY,
    fitError: finalEval.visibleRlErrorRatio,
    fitOk: finalEval.visibleRlErrorRatio <= allowedError,
    rlErrorPx: finalEval.rlErrorPx,
    rlErrorRatio: finalEval.rlErrorRatio,
    visibleRlErrorRatio: finalEval.visibleRlErrorRatio,
    allowedRlErrorRatio: allowedError,
    acceptedFraction,
    requestedYaw: clampedCameraYaw,
    requestedPitch: cameraPitch,
    mode: CAMERA_MODE_CINEMATIC,
    cameraRelativeYaw: wrapAngle(finalCamera.yaw - pathHeading),
    screenCarHeading: finalEval.screenCarHeading,
    cinematicFallback: fallbackUsed,
  };
}

