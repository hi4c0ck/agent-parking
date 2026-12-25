// src/drive/shot-director.js — camera shot director
//
// Manages large cinematic camera movements along the route.
// Not physics, not keyboard input. Pure cinematic intent.
//
// States: FOLLOW → APPROACH → SWEEP → HOLD → RECOVER → FOLLOW
//
// Triggered by deterministic world-position windows, not timers.
// Supports both left and right side-looks.

import { clamp, lerp, wrapAngle } from '../shared/math.js';

// ── Shot director state ─────────────────────────────────────────────

export const SHOT_MODE_FOLLOW = 'FOLLOW';
export const SHOT_MODE_APPROACH = 'APPROACH';
export const SHOT_MODE_SWEEP = 'SWEEP';
export const SHOT_MODE_HOLD = 'HOLD';
export const SHOT_MODE_RECOVER = 'RECOVER';

// Smoothstep interpolation: 0→0, 0.5→0.5, 1→1 with smooth ends.
function smoothstep01(value) {
  const t = clamp(value, 0, 1);
  return t * t * (3 - 2 * t);
}

// Side-look angles (radians).
export const SIDE_LOOK_YAW_DEG_MIN = 50;
export const SIDE_LOOK_YAW_DEG_MAX = 60;
export const SIDE_LOOK_YAW_RAD_MIN = (SIDE_LOOK_YAW_DEG_MIN * Math.PI) / 180;
export const SIDE_LOOK_YAW_RAD_MAX = (SIDE_LOOK_YAW_DEG_MAX * Math.PI) / 180;

// Spatial transition distances (metres of route progress).
export const APPROACH_DIST_M = 12;  // smooth sweep into side-look
export const HOLD_DIST_M = 7;       // hold the side-look
export const RECOVER_DIST_M = 14;   // smooth return to FOLLOW

// Route windows where side-looks can trigger.
// Each entry: { zStart, zEnd, side, lookYawDeg }
// side: +1 = right orbit, -1 = left orbit.
// Deterministic: same world position → same shot.
export const SHOT_WINDOWS = [
  // First left side-look early in the route.
  { zStart: 60, zEnd: 110, side: -1, lookYawDeg: 55 },
  // First right side-look.
  { zStart: 220, zEnd: 270, side: +1, lookYawDeg: 55 },
  // Second left side-look.
  { zStart: 420, zEnd: 470, side: -1, lookYawDeg: 58 },
  // Second right side-look.
  { zStart: 620, zEnd: 670, side: +1, lookYawDeg: 52 },
  // Third left side-look.
  { zStart: 860, zEnd: 910, side: -1, lookYawDeg: 60 },
  // Third right side-look.
  { zStart: 1060, zEnd: 1110, side: +1, lookYawDeg: 56 },
];

// Total length of one shot cycle (metres of world Z). The six windows repeat
// every SHOT_CYCLE_LENGTH; odd cycles invert the look direction.
export const SHOT_CYCLE_LENGTH = 1200;

export function createShotDirectorState() {
  return {
    mode: SHOT_MODE_FOLLOW,
    phase: 0,              // 0..1 within current state
    side: 0,               // -1 left, +1 right, 0 none
    sideLookYawTarget: 0,  // radians relative to path heading
    shotProgress: 0,       // 0..1 through the entire shot sequence
    cameraRangeTarget: 1,  // relative range multiplier
    compositionTarget: 0,  // lateral framing offset
    lastTriggerZ: -Infinity,
    activeWindow: null,
    stateEnterZ: 0,
  };
}

/**
 * Update shot director state based on world progress.
 *
 * @param {object} state - mutable shot director state
 * @param {number} carZ - car's world Z position (metres)
 * @param {object} lookahead - array of { distance, heading, curvature, grade }
 * @returns {object} shot intent { mode, phase, side, sideLookYawTarget, shotProgress, cameraRangeTarget, compositionTarget }
 */
export function updateShotDirector(state, carZ, lookahead) {
  // ── Cycle mapping (Phase 4) ──────────────────────────────────────────
  // Map absolute carZ into the current 1200m cycle. The six pattern windows
  // repeat each cycle; odd cycles invert the look direction. Windows are
  // stored ABSOLUTE (zStart/zEnd offset by the cycle) so stateEnterZ and the
  // recovery duration stay continuous across cycle boundaries.
  const cycleIndex = Math.floor(carZ / SHOT_CYCLE_LENGTH);
  const cycleZ = carZ - cycleIndex * SHOT_CYCLE_LENGTH;
  const cycleOffset = cycleIndex * SHOT_CYCLE_LENGTH;
  const sideSign = cycleIndex % 2 === 0 ? 1 : -1;

  // Find the active shot window within the current cycle (cycleZ space).
  let activeWindow = null;
  for (const w of SHOT_WINDOWS) {
    if (cycleZ >= w.zStart && cycleZ <= w.zEnd) {
      // Store absolute window: absolute z-range + inverted side for odd cycles.
      activeWindow = {
        ...w,
        side: w.side * sideSign,
        zStart: w.zStart + cycleOffset,
        zEnd: w.zEnd + cycleOffset,
      };
      break;
    }
  }

  // ── State machine ───────────────────────────────────────────────

  if (state.mode === SHOT_MODE_FOLLOW) {
    // Look for a shot window to enter.
    if (activeWindow && carZ > state.lastTriggerZ + 30) {
      // Ensure minimum separation between shots.
      state.mode = SHOT_MODE_APPROACH;
      state.phase = 0;
      state.side = activeWindow.side;
      const lookYawDeg =
        activeWindow.lookYawDeg !== undefined
          ? activeWindow.lookYawDeg
          : (SIDE_LOOK_YAW_DEG_MIN + SIDE_LOOK_YAW_DEG_MAX) / 2;
      state.sideLookYawTarget = (lookYawDeg * Math.PI) / 180 * state.side;
      state.stateEnterZ = carZ;
      state.lastTriggerZ = carZ;
      state.activeWindow = activeWindow;
    }
  }

  if (state.mode === SHOT_MODE_APPROACH) {
    state.phase = clamp((carZ - state.stateEnterZ) / APPROACH_DIST_M, 0, 1);
    if (state.phase >= 1) {
      state.mode = SHOT_MODE_SWEEP;
      state.phase = 0;
      state.stateEnterZ = carZ;
    }
  }

  if (state.mode === SHOT_MODE_SWEEP) {
    state.phase = clamp((carZ - state.stateEnterZ) / APPROACH_DIST_M, 0, 1);
    if (state.phase >= 1) {
      state.mode = SHOT_MODE_HOLD;
      state.phase = 0;
      state.stateEnterZ = carZ;
    }
  }

  if (state.mode === SHOT_MODE_HOLD) {
    state.phase = clamp((carZ - state.stateEnterZ) / HOLD_DIST_M, 0, 1);
    if (state.phase >= 1) {
      state.mode = SHOT_MODE_RECOVER;
      state.phase = 0;
      state.stateEnterZ = carZ;
    }
  }

  if (state.mode === SHOT_MODE_RECOVER) {
    state.phase = clamp((carZ - state.stateEnterZ) / RECOVER_DIST_M, 0, 1);
    if (state.phase >= 1) {
      const prevWindow = state.activeWindow;
      state.mode = SHOT_MODE_FOLLOW;
      state.phase = 0;
      state.side = 0;
      state.sideLookYawTarget = 0;
      state.stateEnterZ = carZ;
      state.activeWindow = null;
      // Remember where this window ended so we don't re-trigger from it
      // while still inside it (recovery takes ~33m, already past the 30m
      // separation guard). Require being 30m past the window end.
      if (prevWindow) {
        state.lastTriggerZ = prevWindow.zEnd;
      }
    }
  }

  // ── Compute outputs ─────────────────────────────────────────────

  // Effective side-look angle: interpolated per mode.
  // sideLookYawTarget stays as the full requested angle — never overwritten.
  let sideLookYaw = 0;

  if (state.mode === SHOT_MODE_APPROACH) {
    sideLookYaw = state.sideLookYawTarget * smoothstep01(state.phase);
  } else if (
    state.mode === SHOT_MODE_SWEEP ||
    state.mode === SHOT_MODE_HOLD
  ) {
    sideLookYaw = state.sideLookYawTarget;
  } else if (state.mode === SHOT_MODE_RECOVER) {
    sideLookYaw = state.sideLookYawTarget * (1 - smoothstep01(state.phase));
  }

  // Overall shot progress (0 = follow, 1 = end of recover).
  let shotProgress = 0;
  if (state.mode === SHOT_MODE_APPROACH) shotProgress = state.phase * 0.25;
  if (state.mode === SHOT_MODE_SWEEP) shotProgress = 0.25 + state.phase * 0.25;
  if (state.mode === SHOT_MODE_HOLD) shotProgress = 0.5 + state.phase * 0.25;
  if (state.mode === SHOT_MODE_RECOVER) shotProgress = 0.75 + state.phase * 0.25;

  // Camera range target: smooth pull-in for dramatic framing.
  // APPROACH: 1.00 → 0.90 (smoothstep), SWEEP/HOLD: hold 0.90,
  // RECOVER: 0.90 → 1.00 (smoothstep), FOLLOW: 1.00. Continuous across
  // every state boundary so there is no zoom jump.
  let cameraRangeTarget = 1;
  if (state.mode === SHOT_MODE_APPROACH) {
    cameraRangeTarget = 1.0 - 0.10 * smoothstep01(state.phase); // 1.00 → 0.90
  } else if (
    state.mode === SHOT_MODE_SWEEP ||
    state.mode === SHOT_MODE_HOLD
  ) {
    cameraRangeTarget = 0.90;
  } else if (state.mode === SHOT_MODE_RECOVER) {
    cameraRangeTarget = 0.90 + 0.10 * smoothstep01(state.phase); // 0.90 → 1.00
  }

  // Composition target: shift framing toward the side being looked at.
  let compositionTarget = 0;
  if (state.side !== 0 && (state.mode === SHOT_MODE_SWEEP || state.mode === SHOT_MODE_HOLD)) {
    compositionTarget = state.side * 0.3 * Math.sin(state.phase * Math.PI);
  }

  return {
    mode: state.mode,
    phase: state.phase,
    side: state.side,
    sideLookYaw,                 // effective current angle
    sideLookYawTarget: state.sideLookYawTarget, // peak requested angle
    shotProgress,
    cameraRangeTarget,
    compositionTarget,
  };
}

/**
 * Reset the shot director (e.g. on drive entry).
 */
export function resetShotDirector(state) {
  state.mode = SHOT_MODE_FOLLOW;
  state.phase = 0;
  state.side = 0;
  state.sideLookYawTarget = 0;
  state.shotProgress = 0;
  state.cameraRangeTarget = 1;
  state.compositionTarget = 0;
  state.lastTriggerZ = -Infinity;
  state.activeWindow = null;
  state.stateEnterZ = 0;
}

