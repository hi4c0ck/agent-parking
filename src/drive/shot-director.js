// Stable FOLLOW intent for the production drive camera.
// Vehicle heading and grade come from the projected R/F/RL world geometry.
// This module intentionally emits no second camera movement signal: adding
// preview yaw, grade pitch or acceleration zoom here duplicates the geometry
// already used by the FOLLOW solver and makes the car appear to crab sideways.
export const SHOT_MODE_FOLLOW = 'FOLLOW';
// Historical labels are retained for imports/telemetry compatibility only.
export const SHOT_MODE_APPROACH = 'APPROACH';
export const SHOT_MODE_SWEEP = 'SWEEP';
export const SHOT_MODE_HOLD = 'HOLD';
export const SHOT_MODE_RECOVER = 'RECOVER';

export const MAX_SIDE_LOOK_RAD = 0;
export const MIN_CAMERA_RANGE = 1;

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

export function updateShotDirector(state, _motion = {}) {
  state.mode = SHOT_MODE_FOLLOW;
  state.phase = 0;
  state.side = 0;
  state.sideLookYaw = 0;
  state.sideLookYawTarget = 0;
  state.shotProgress = 0;
  state.cameraRangeTarget = 1;
  state.pitchOffset = 0;
  state.compositionTarget = 0;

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

export function resetShotDirector(state) {
  Object.assign(state, createShotDirectorState());
}
