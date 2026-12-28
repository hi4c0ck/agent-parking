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

// Camera angular velocity limits (Phase 2.5). Per-frame yaw/pitch change is
// clamped to maxRate * dt along the shortest angular path, and the pose is
// rebuilt with the smoothed angles so project()/cameraDepthAt() stay consistent.
export const CAMERA_MAX_YAW_RATE = 1.2;      // rad/s (~69°/s)
export const CAMERA_MAX_PITCH_RATE = 1.6;    // rad/s
export const CAMERA_DT_DEFAULT = 1 / 60;

// Interpolate from prev to desired along the shortest angular path, bounded
// to a max absolute step. Returns the clamped angle.
const limitAngularStep = (prev, desired, maxStep) => {
  const delta = wrapAngle(desired - prev);
  const clamped = clamp(delta, -maxStep, maxStep);
  return wrapAngle(prev + clamped);
};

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
  cameraAnchor = anchor, // Optional stable road-relative camera pivot.
  snapToFit = false,      // One-time fit on entry, before Drive is shown.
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
  cameraRange = CINEMATIC_RANGE_DEFAULT, // distance from focus point (unused — kept for API compat)
  cameraHeight = CINEMATIC_HEIGHT_DEFAULT, // height above road (unused — kept for API compat)
  motionYawOffset = 0,           // small physics-driven yaw tweak (unused in CINEMATIC — baseline already carries orientation)
  focusPoint = null,             // {x, y, z} focus point; defaults to anchor (unused — kept for API compat)
  cinematicBaseRelativeYaw = null, // fixed relative yaw at shot start; preserved throughout the shot
  cinematicBasePitch = null,     // fixed relative pitch at shot start (Phase 2.2); defaults to seed pitch
  dt = CAMERA_DT_DEFAULT,       // frame delta (s) for angular-velocity limiting (Phase 2.5)
}) {

  if (mode === CAMERA_MODE_FOLLOW) {
    return solveFollowMode({
      focal, vp, cameraZ, anchor, cameraAnchor, snapToFit, front, rearFar, anchorScreen, contacts,
      seed, desiredYawOffset, desiredPitchOffset, maxRlErrorRatio, frame, near,
      dt,
    });
  }

  // ── CINEMATIC mode: anchored rotation around fixed baseline ─────────

  return solveCinematicMode({
    focal, vp, cameraZ, anchor, front, rearFar, anchorScreen, contacts,
    seed, maxRlErrorRatio, frame, near,
    pathHeading, sideLookYaw,
    cinematicBaseRelativeYaw,
    cinematicBasePitch,
    dt,
  });
}

// ── FOLLOW mode implementation ─────────────────────────────────────

function solveFollowMode({
  focal, vp, cameraZ, anchor, cameraAnchor = anchor, snapToFit = false, front, rearFar, anchorScreen, contacts,
  seed, desiredYawOffset, desiredPitchOffset, maxRlErrorRatio, frame, near,
  dt,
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
    buildPoseAnchored(yaw, pitch, cameraZ, cameraAnchor, anchorScreen, focal, vp, near);

  const evaluate = (yaw, pitch) => {
    const camera = buildPose(yaw, pitch);
    if (!camera) return null;
    return evaluatePose(camera, anchor, front, rearFar, contacts, frame, near);
  };

  // Phase 1: bounded finite-difference descent — fit the projected contact
    // triangle before applying camera intent. Road-relative Drive uses the RAW
    // R/F/RL triangle error; legacy R-anchored callers retain visibility weighting.
    const seedYaw = Number.isFinite(seed?.yaw) ? seed.yaw : -0.12;
    const seedPitch = Number.isFinite(seed?.pitch) ? seed.pitch : 0.18;
    let yaw = seedYaw;
        let pitch = seedPitch;
        let best = null;
        const MAX_YAW = 0.65;
    const MAX_PITCH = 0.55;
    const EPS = 1e-4;
    const MAX_ITERATIONS = 12;
          const MAX_GRADIENT_STEP_RAD = 0.08;
    const roadRelativeCamera = cameraAnchor !== anchor;
    const cameraObjective = (candidate) => roadRelativeCamera
      ? candidate.rlErrorRatio
      : candidate.visibleRlErrorRatio;

    // Recover from a stale/locally trapped seed with a bounded coarse fit scan.
    // This is only used by Drive's road-relative camera, never legacy callers.
    if (roadRelativeCamera && snapToFit) {
      let scanBest = null;
      for (let yi = 0; yi <= 12; yi++) {
        const scanYaw = -MAX_YAW + yi * (2 * MAX_YAW / 12);
        for (let pi = 0; pi <= 10; pi++) {
          const scanPitch = -MAX_PITCH + pi * (2 * MAX_PITCH / 10);
          const candidate = evaluate(scanYaw, scanPitch);
          if (candidate && (!scanBest || candidate.rlErrorRatio < scanBest.rlErrorRatio)) {
            scanBest = { yaw: scanYaw, pitch: scanPitch, ...candidate };
          }
        }
      }
      if (scanBest) {
        yaw = scanBest.yaw;
        pitch = scanBest.pitch;
        best = scanBest;
      }
    }

    for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
      const current = evaluate(yaw, pitch);
      if (!current) break;
      if (!best || cameraObjective(current) < cameraObjective(best)) {
        best = { yaw, pitch, ...current };
      }
      if (cameraObjective(current) < 1e-7) break;

      // Central finite differences in error/radian, with a bounded step.
      const yawLo = Math.max(-MAX_YAW, yaw - EPS);
      const yawHi = Math.min(MAX_YAW, yaw + EPS);
      const pitchLo = Math.max(-MAX_PITCH, pitch - EPS);
      const pitchHi = Math.min(MAX_PITCH, pitch + EPS);
      const yawMinus = yawLo < yaw ? evaluate(yawLo, pitch) : null;
      const yawPlus = yawHi > yaw ? evaluate(yawHi, pitch) : null;
      const pitchMinus = pitchLo < pitch ? evaluate(yaw, pitchLo) : null;
      const pitchPlus = pitchHi > pitch ? evaluate(yaw, pitchHi) : null;
      const derivative = (minus, plus, lo, centerAngle, hi, centerError) => {
        if (minus && plus) return (cameraObjective(plus) - cameraObjective(minus)) / (hi - lo);
        if (plus) return (cameraObjective(plus) - centerError) / (hi - centerAngle);
        if (minus) return (centerError - cameraObjective(minus)) / (centerAngle - lo);
        return NaN;
      };
      const gradYaw = derivative(yawMinus, yawPlus, yawLo, yaw, yawHi, cameraObjective(current));
      const gradPitch = derivative(pitchMinus, pitchPlus, pitchLo, pitch, pitchHi, cameraObjective(current));
      const gradLength = Math.hypot(gradYaw, gradPitch);
      if (!Number.isFinite(gradLength) || gradLength < 1e-8) break;

      let accepted = false;
      for (const factor of [1, 0.5, 0.25, 0.125, 0.0625]) {
        const step = MAX_GRADIENT_STEP_RAD * factor;
        const nextYaw = clamp(yaw - (gradYaw / gradLength) * step, -MAX_YAW, MAX_YAW);
        const nextPitch = clamp(pitch - (gradPitch / gradLength) * step, -MAX_PITCH, MAX_PITCH);
        const candidate = evaluate(nextYaw, nextPitch);
        if (candidate && cameraObjective(candidate) < cameraObjective(current) - 1e-9) {
          yaw = nextYaw;
          pitch = nextPitch;
          if (!best || cameraObjective(candidate) < cameraObjective(best)) {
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
  // When entering FOLLOW with a stale camera seed, the old pose can already
  // have a large RL mismatch. Permit a rate-limited step that does not make
  // that mismatch worse; otherwise corrective steps are rejected and the
  // solver jumps to the unrestricted best pose (rateLimitEmergency).
  const seedEvaluation = evaluate(seedYaw, seedPitch);
  const seedMovementError = seedEvaluation &&
    Number.isFinite(roadRelativeCamera ? seedEvaluation.rlErrorRatio : seedEvaluation.visibleRlErrorRatio)
    ? (roadRelativeCamera ? seedEvaluation.rlErrorRatio : seedEvaluation.visibleRlErrorRatio)
    : (roadRelativeCamera ? best.rlErrorRatio : best.visibleRlErrorRatio);
  const rateLimitEnvelope = Math.max(allowedError, seedMovementError + (roadRelativeCamera ? 0.05 : 0.002));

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

  // ── Stable camera tracking ──────────────────────────────────────
  const maxYawStep = CAMERA_MAX_YAW_RATE * dt;
  const maxPitchStep = CAMERA_MAX_PITCH_RATE * dt;
  let finalCand = finalCandidate;
  let rateLimitBlocked = false;
  let rateLimitEmergency = false;

  if (snapToFit) {
    // The first Drive frame is not visible yet; initialise to the solved fit.
  } else if (roadRelativeCamera) {
    // A damped follower with a structural safety gate. RL fit may improve over
    // several frames; treating every temporary mismatch as a veto caused bounce.
    const trackingAlpha = dt > 0 ? 1 - Math.exp(-dt / 0.12) : 0;
    const dampedYawTarget = wrapAngle(
      seedYaw + wrapAngle(finalCandidate.yaw - seedYaw) * trackingAlpha
    );
    const dampedPitchTarget =
      seedPitch + (finalCandidate.pitch - seedPitch) * trackingAlpha;
    const clampedYaw = limitAngularStep(seedYaw, dampedYawTarget, maxYawStep);
    const clampedPitch = limitAngularStep(seedPitch, dampedPitchTarget, maxPitchStep);
    const clampOk = (cand) => cand != null &&
      Number.isFinite(cand.rlErrorRatio) &&
      cand.pR.cameraDepth > near && cand.pF.cameraDepth > near && cand.pRL.cameraDepth > near &&
      (!frame || (cand.pR.x >= -50 && cand.pR.x <= frame.width + 50 &&
        cand.pR.y >= -50 && cand.pR.y <= frame.height + 50));

    if (clampedYaw !== finalCandidate.yaw || clampedPitch !== finalCandidate.pitch) {
      const clampedCand = evaluate(clampedYaw, clampedPitch);
      if (clampOk(clampedCand)) {
        finalCand = clampedCand;
      } else {
        const holdCand = evaluate(seedYaw, seedPitch);
        if (!clampOk(holdCand)) {
          // Never teleport to the unrestricted optimum when the seed is stale.
          // Search only the already rate-limited arc for the first safe pose.
          let recoveryCand = null;
          for (let i = 1; i <= 12; i++) {
            const t = i / 12;
            const yaw = wrapAngle(seedYaw + wrapAngle(clampedYaw - seedYaw) * t);
            const pitch = seedPitch + (clampedPitch - seedPitch) * t;
            const probe = evaluate(yaw, pitch);
            if (clampOk(probe)) {
              recoveryCand = probe;
              break;
            }
          }
          if (recoveryCand) {
            finalCand = recoveryCand;
          } else {
            const holdCamera = buildPose(seedYaw, seedPitch);
            if (holdCamera) {
              finalCand = {
                camera: holdCamera,
                yaw: seedYaw,
                pitch: seedPitch,
                rlErrorPx: Infinity,
                rlErrorRatio: Infinity,
                visibleRlErrorRatio: Infinity,
                screenCarHeading: 0,
                rlVisibility: 0,
              };
              rateLimitBlocked = true;
            } else {
              finalCand = finalCandidate;
              rateLimitEmergency = true;
            }
          }
        } else {
          let lo = 0;
          let hi = 1;
          finalCand = holdCand;
          for (let i = 0; i < 10; i++) {
            const t = (lo + hi) * 0.5;
            const yaw = wrapAngle(seedYaw + wrapAngle(clampedYaw - seedYaw) * t);
            const pitch = seedPitch + (clampedPitch - seedPitch) * t;
            const probe = evaluate(yaw, pitch);
            if (clampOk(probe)) {
              lo = t;
              finalCand = probe;
            } else {
              hi = t;
            }
          }
          rateLimitBlocked = lo < 1e-4;
        }
      }
    }
  } else {
    // Preserve the established FOLLOW contract for callers anchored at R.
    const clampOk = (cand) =>
      cand != null &&
      Number.isFinite(cand.rlErrorRatio) &&
      cand.visibleRlErrorRatio <= rateLimitEnvelope;
    const clampedYaw = limitAngularStep(seedYaw, finalCandidate.yaw, maxYawStep);
    const clampedPitch = limitAngularStep(seedPitch, finalCandidate.pitch, maxPitchStep);
    const rateLimited = clampedYaw !== finalCandidate.yaw || clampedPitch !== finalCandidate.pitch;

    if (rateLimited) {
      const clampedCand = evaluate(clampedYaw, clampedPitch);
      if (clampOk(clampedCand)) {
        finalCand = clampedCand;
      } else {
        const holdCand = evaluate(seedYaw, seedPitch);
        if (clampOk(holdCand)) {
          finalCand = holdCand;
          rateLimitBlocked = true;
        } else {
          finalCand = finalCandidate;
          rateLimitEmergency = true;
        }
      }
    }
  }

  const appliedYawStep = finalCand.yaw - seedYaw;
  const appliedPitchStep = finalCand.pitch - seedPitch;

  return {
    ...finalCand.camera,
    initialFitApplied: snapToFit,
    yaw: finalCand.yaw,
    pitch: finalCand.pitch,
    fitError: finalCand.visibleRlErrorRatio,
    // fitOk is RAW geometric quality vs the configured limit.
    fitOk: finalCand.rlErrorRatio <= maxRlErrorRatio,
    // Rate-limited recovery is reported independently from strict geometric fit.
    withinMovementEnvelope: finalCand.rlErrorRatio <= rateLimitEnvelope,
    rlErrorPx: finalCand.rlErrorPx,
    rlErrorRatio: finalCand.rlErrorRatio,
    visibleRlErrorRatio: finalCand.visibleRlErrorRatio,
    allowedRlErrorRatio: rateLimitEnvelope,
    maxRlErrorRatio,
    acceptedFraction,
    requestedYaw, requestedPitch,
    mode: CAMERA_MODE_FOLLOW,
    screenCarHeading: finalCand.screenCarHeading,
    rlVisible: finalCand.rlVisibility > 0.5,
    rlOccluded: finalCand.rlVisibility <= 0.5 && finalCand.visibleRlErrorRatio > allowedError,
    rateLimitBlocked,
    rateLimitEmergency,
    appliedYawStep,
    appliedPitchStep,
    maxYawStep,
    maxPitchStep,
  };
}

// ── CINEMATIC mode implementation ──────────────────────────────────
//
// Cinematic camera is an anchored rotation around a FIXED baseline.
// The baseline (relative yaw at shot start) is captured once when the
// shot begins and never recalculated per frame. All poses are built
// with buildPoseAnchored() using the original cameraZ from the motion
// model — no orbit-derived Z, no double motionYawOffset, no absolute
// world-yaw clamp.
//
// Returns max safe cinematic pose, or falls back to FOLLOW.

function solveCinematicMode({
  focal, vp, cameraZ, anchor, front, rearFar, anchorScreen, contacts,
  seed, maxRlErrorRatio, frame, near,
  pathHeading, sideLookYaw,
  cinematicBaseRelativeYaw,
  cinematicBasePitch,
  dt,
}) {
  const NEAR = near;

  const fallbackSeedYaw = Number.isFinite(seed?.yaw) ? seed.yaw : -0.12;
  const fallbackSeedPitch = Number.isFinite(seed?.pitch) ? seed.pitch : 0.18;

  // Fixed shot baseline: relative yaw captured at shot start, preserved throughout.
  const baseRelativeYaw = Number.isFinite(cinematicBaseRelativeYaw)
    ? wrapAngle(cinematicBaseRelativeYaw)
    : wrapAngle(fallbackSeedYaw - pathHeading);

  const baseYaw = wrapAngle(pathHeading + baseRelativeYaw);
  // Phase 2.2: capture the shot pitch once; default to seed pitch when absent.
  const basePitchSource = Number.isFinite(cinematicBasePitch)
    ? cinematicBasePitch
    : fallbackSeedPitch;
  const basePitch = clamp(basePitchSource, -MAX_PITCH_ABS, MAX_PITCH_ABS);

  // Requested side-look: clamp the RELATIVE angle only. World yaw wraps naturally.
  const requestedRelativeYaw = clamp(
    wrapAngle(sideLookYaw),
    -MAX_RELATIVE_YAW,
    MAX_RELATIVE_YAW
  );
  const targetYaw = wrapAngle(baseYaw + requestedRelativeYaw);

  // Single anchored pose builder — cameraZ comes from the motion model.
  // Optional pitch override (default: fixed shot basePitch) for rate limiting.
  const buildCinematicPose = (yaw, pitch = basePitch) =>
    buildPoseAnchored(yaw, pitch, cameraZ, anchor, anchorScreen, focal, vp, NEAR);

  const evaluateCandidateAt = (yaw, pitch = basePitch) => {
    const camera = buildCinematicPose(yaw, pitch);
    if (!camera) return null;
    const evaluation = evaluatePose(
      camera,
      anchor,
      front,
      rearFar,
      contacts,
      frame,
      NEAR
    );

    if (!evaluation) return null;

    return { camera, evaluation, yaw, pitch };
  };

  // ── Baseline pose ────────────────────────────────────────────────
  const baseline = evaluateCandidateAt(baseYaw);
  if (!baseline) {
    // Cannot establish a safe baseline — fail closed to FOLLOW with the
    // original cameraZ (never an orbit-derived Z).
    return {
      ...solveFollowMode({
        focal, vp, cameraZ,
        anchor, front, rearFar, anchorScreen, contacts,
        seed,
        desiredYawOffset: 0,
        desiredPitchOffset: 0,
        maxRlErrorRatio, frame, near,
        mode: CAMERA_MODE_FOLLOW,
      }),
      cinematicFallback: true,
      fallbackReason: 'baseline_unbuildable',
      baselineRlErrorRatio: null,
      allowedRlErrorRatio: maxRlErrorRatio,
      withinCinematicEnvelope: false,
    };
  }

  // Movement envelope (NOT a geometric-quality declaration): allow the camera
  // to move while increasing the pre-existing baseline RL error by at most
  // CINEMATIC_RL_HEADROOM. The baseline is accepted when structurally valid
  // (construction, near plane, finite projections, R in frame) even if its
  // pre-existing RL error already exceeds maxRlErrorRatio.
  const baselineError = baseline.evaluation.rlErrorRatio;
  const CINEMATIC_RL_HEADROOM = 0.05;
  const allowedError = Math.max(maxRlErrorRatio, baselineError + CINEMATIC_RL_HEADROOM);

  const validateCandidate = (candidate) => {
    if (!candidate) return false;
    const ev = candidate.evaluation;
    if (
      !Number.isFinite(ev.pR.x) || !Number.isFinite(ev.pR.y) ||
      !Number.isFinite(ev.pF.x) || !Number.isFinite(ev.pF.y) ||
      !Number.isFinite(ev.pRL.x) || !Number.isFinite(ev.pRL.y)
    ) return false;
    if (
      ev.pR.cameraDepth <= NEAR ||
      ev.pF.cameraDepth <= NEAR ||
      ev.pRL.cameraDepth <= NEAR
    ) return false;
    // Candidate acceptance uses the movement envelope and RAW rlErrorRatio
    // (not the visible/px variant).
    if (ev.rlErrorRatio > allowedError) return false;
    if (frame) {
      if (
        ev.pR.x < -50 || ev.pR.x > frame.width + 50 ||
        ev.pR.y < -50 || ev.pR.y > frame.height + 50
      ) return false;
    }
    return true;
  };

  // Baseline must pass structural validation; do NOT reject it merely
  // because its pre-existing RL error exceeds maxRlErrorRatio.
  if (!Number.isFinite(baselineError) || !validateCandidate(baseline)) {
    return {
      ...solveFollowMode({
        focal, vp, cameraZ,
        anchor, front, rearFar, anchorScreen, contacts,
        seed,
        desiredYawOffset: 0,
        desiredPitchOffset: 0,
        maxRlErrorRatio, frame, near,
        mode: CAMERA_MODE_FOLLOW,
      }),
      cinematicFallback: true,
      fallbackReason: Number.isFinite(baselineError) ? 'baseline_rejected' : 'baseline_nonfinite',
      baselineRlErrorRatio: baselineError,
      allowedRlErrorRatio: allowedError,
      withinCinematicEnvelope: false,
    };
  }

  // ── Angular limiter: walk from baseline to target ────────────────
  const deltaYaw = wrapAngle(targetYaw - baseYaw);
  const STEP_RAD = 10 * Math.PI / 180;
  const steps = Math.max(1, Math.ceil(Math.abs(deltaYaw) / STEP_RAD));

  let bestSafe = baseline;
  let acceptedFraction = 0;
  let firstRejectedFraction = null;

  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const yaw = wrapAngle(baseYaw + deltaYaw * t);
    const candidate = evaluateCandidateAt(yaw);

    if (!validateCandidate(candidate)) {
      firstRejectedFraction = t;
      break;
    }

    bestSafe = candidate;
    acceptedFraction = t;
  }

  // Binary-search the boundary between last accepted and first rejected.
  if (firstRejectedFraction !== null) {
    let lo = acceptedFraction;
    let hi = firstRejectedFraction;
    for (let i = 0; i < 8; i++) {
      const t = (lo + hi) * 0.5;
      const yaw = wrapAngle(baseYaw + deltaYaw * t);
      const candidate = evaluateCandidateAt(yaw);
      if (validateCandidate(candidate)) {
        lo = t;
        bestSafe = candidate;
      } else {
        hi = t;
      }
    }
    acceptedFraction = lo;
  }

  // ── Angular velocity limit (authoritative, Phase 2.5) ─────────────────
  // Same authoritative order as FOLLOW: rate-limited pose -> hold previous
  // seed on current geometry -> best safe pose flagged rateLimitEmergency.
  // Never silently return the unrestricted bestSafe.
  const maxYawStep = CAMERA_MAX_YAW_RATE * dt;
  const maxPitchStep = CAMERA_MAX_PITCH_RATE * dt;

  const clampedYaw = limitAngularStep(seed.yaw, bestSafe.yaw, maxYawStep);
  const clampedPitch = limitAngularStep(seed.pitch, bestSafe.pitch, maxPitchStep);
  const rateLimited = clampedYaw !== bestSafe.yaw || clampedPitch !== bestSafe.pitch;

  let finalCand;
  let rateLimitBlocked = false;
  let rateLimitEmergency = false;

  if (!rateLimited) {
    finalCand = bestSafe; // walk accepted, within per-frame step
  } else {
    const clampedCand = evaluateCandidateAt(clampedYaw, clampedPitch);
    if (clampedCand && validateCandidate(clampedCand)) {
      finalCand = clampedCand; // rate-limited pose valid -> authoritative
    } else {
      const holdCand = evaluateCandidateAt(seed.yaw, seed.pitch); // hold previous seed on current geometry
      if (holdCand && validateCandidate(holdCand)) {
        finalCand = holdCand;
        rateLimitBlocked = true; // rate cap respected; move deferred
      } else {
        finalCand = bestSafe;
        rateLimitEmergency = true; // cap unavoidable -> explicit, not silent
      }
    }
  }
  const appliedYawStep = finalCand.yaw - seed.yaw;
  const appliedPitchStep = finalCand.pitch - seed.pitch;

  return {
    ...finalCand.camera,
    yaw: finalCand.yaw,
    pitch: finalCand.pitch,
    camX: finalCand.camera.camX,
    camY: finalCand.camera.camY,
    fitError: finalCand.evaluation.visibleRlErrorRatio,
    // fitOk = strict geometric accuracy (vs maxRlErrorRatio). The camera may
    // still animate while fitOk is false — that distinguishes camera usability
    // from geometric accuracy. (Cinematic is already honest: raw rlErrorRatio.)
    fitOk: finalCand.evaluation.rlErrorRatio <= maxRlErrorRatio,
    withinCinematicEnvelope: finalCand.evaluation.rlErrorRatio <= allowedError,
    rlErrorPx: finalCand.evaluation.rlErrorPx,
    rlErrorRatio: finalCand.evaluation.rlErrorRatio,
    visibleRlErrorRatio: finalCand.evaluation.visibleRlErrorRatio,
    allowedRlErrorRatio: allowedError,
    maxRlErrorRatio,
    baselineRlErrorRatio: baselineError,
    acceptedFraction,
    requestedYaw: targetYaw,
    requestedPitch: basePitch,
    mode: CAMERA_MODE_CINEMATIC,
    cameraRelativeYaw: wrapAngle(finalCand.yaw - pathHeading),
    screenCarHeading: finalCand.evaluation.screenCarHeading,
    cinematicFallback: false,
    fallbackReason: null,
    // Angular rate-limit diagnostics (TASK 1).
    rateLimitBlocked,
    rateLimitEmergency,
    appliedYawStep,
    appliedPitchStep,
    maxYawStep,
    maxPitchStep,
  };
}

