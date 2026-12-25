// Metric-driven FOLLOW director. It supplies targets to the existing FOLLOW
// camera solver; it never changes camera mode or schedules route-position shots.
import { clamp } from '../shared/math.js';

export const SHOT_MODE_FOLLOW = 'FOLLOW';
// Historical labels retained for UI/source compatibility; runtime never emits them.
export const SHOT_MODE_APPROACH = 'APPROACH';
export const SHOT_MODE_SWEEP = 'SWEEP';
export const SHOT_MODE_HOLD = 'HOLD';
export const SHOT_MODE_RECOVER = 'RECOVER';

export const MAX_SIDE_LOOK_RAD = 12 * Math.PI / 180;
export const MIN_CAMERA_RANGE = 0.67;

const finite = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;
const alpha = (dt, tau) => dt > 0 ? 1 - Math.exp(-dt / tau) : 0;

export function createShotDirectorState() {
  return {
    mode: SHOT_MODE_FOLLOW,
    phase: 0,
    side: 0,
    sideLookYaw: 0,
    sideLookYawTarget: 0,
    shotProgress: 0,
    cameraRangeTarget: 1,
    pitchOffset: 0,
    compositionTarget: 0,
  };
}

/**
 * Convert computeDriveMotion() telemetry into bounded camera intent.
 * Yaw and pitch are rate-limited by the single FOLLOW camera solver.
 * Only zoom has a local low-pass filter because focal length is not part of
 * that solver's angular rate limiter. Absolute carZ is deliberately ignored.
 */
export function updateShotDirector(state, motion = {}) {
  const dt = clamp(finite(motion.dt, 1 / 60), 0, 0.1);
  const preview = clamp(finite(motion.previewHeadingDelta), -1, 1);
  const curvature = clamp(finite(motion.roadCurvatureInvM) * 2, -1, 1);
  const yawRate = clamp(finite(motion.yawRateRadS) * 0.12, -1, 1);
  const lateralAccel = clamp(finite(motion.lateralAccelMps2) / 10, -1, 1);
  const curveSignal = clamp(
    preview * 0.55 + curvature * 0.20 + yawRate * 0.15 + lateralAccel * 0.10,
    -1,
    1
  );

  const longitudinalAccel = clamp(finite(motion.longitudinalAccelMps2) / 8, -1, 1);
  const grade = clamp(finite(motion.roadGradeRad) / 0.22, -1, 1);
  const yawTarget = (curveSignal * MAX_SIDE_LOOK_RAD) || 0; // normalize -0
  const rangeTarget = clamp(
    1 - 0.15 * Math.abs(longitudinalAccel) - 0.18 * Math.abs(lateralAccel),
    MIN_CAMERA_RANGE,
    1
  );
  const pitchTarget = clamp(
    -longitudinalAccel * 0.025 - grade * 0.02,
    -0.045,
    0.045
  );

  const safePitchTarget = pitchTarget === 0 ? 0 : pitchTarget // normalize -0
  state.sideLookYaw = yawTarget;
  state.cameraRangeTarget = finite(state.cameraRangeTarget, 1) +
    (rangeTarget - finite(state.cameraRangeTarget, 1)) * alpha(dt, 0.75);
  state.pitchOffset = safePitchTarget;
  state.mode = SHOT_MODE_FOLLOW;
  state.side = Math.abs(yawTarget) < 1e-4 ? 0 : Math.sign(yawTarget);
  state.sideLookYawTarget = yawTarget;
  state.phase = clamp(Math.abs(yawTarget) / MAX_SIDE_LOOK_RAD, 0, 1);
  state.shotProgress = state.phase;
  state.compositionTarget = 0;

  return {
    mode: SHOT_MODE_FOLLOW,
    phase: state.phase,
    side: state.side,
    sideLookYaw: state.sideLookYaw,
    sideLookYawTarget: yawTarget,
    shotProgress: state.shotProgress,
    cameraRangeTarget: state.cameraRangeTarget,
    pitchOffset: state.pitchOffset,
    compositionTarget: 0,
  };
}

export function resetShotDirector(state) {
  Object.assign(state, createShotDirectorState());
}
