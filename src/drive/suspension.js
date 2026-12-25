// src/drive/suspension.js — spring-damper suspension model
//
// Input: vertical acceleration from road profile.
// Output: heavePx and suspensionPitchPx for rendering.
// dt-aware integration with explosion protection.

import { clamp } from '../shared/math.js';

// ── Suspension parameters ───────────────────────────────────────────

export const SUSPENSION_STIFFNESS = 18.0;   // N/m (spring rate)
export const SUSPENSION_DAMPING = 9.0;      // N·s/m (damper)
export const SUSPENSION_MASS = 1.0;         // effective mass (normalised)
export const SUSPENSION_MAX_DT = 0.05;      // max dt for integration safety
export const SUSPENSION_MAX_DISPLACEMENT = 0.15; // metres, clamp travel
export const SUSPENSION_HEAVE_SCALE = 60;   // px per metre of travel
export const SUSPENSION_PITCH_SCALE = 25;   // px per metre of travel difference

// ── Suspension state ────────────────────────────────────────────────

export function createSuspensionState() {
  return {
    displacement: 0,   // metres, spring compression (positive = compressed)
    velocity: 0,       // metres/second
    lastFrontDisp: 0,  // for pitch calculation
    lastRearDisp: 0,
  };
}

/**
 * Integrate suspension spring-damper for one frame.
 *
 * Uses semi-implicit Euler integration with dt clamping.
 *
 * @param {object} state - mutable suspension state
 * @param {number} verticalAccelMps2 - vertical acceleration from road profile (m/s²)
 * @param {number} dt - delta time in seconds
 * @returns {object} { heavePx, suspensionPitchPx }
 */
export function updateSuspension(state, verticalAccelMps2, dt) {
  const safeDt = clamp(dt, 0, SUSPENSION_MAX_DT);
  if (safeDt <= 0) {
    return { heavePx: 0, suspensionPitchPx: 0 };
  }

  // Spring force: F = -k * x (restoring)
  // Damper force: F = -c * v (damping)
  // Equation: m * a = -k * x - c * v + m * roadAccel
  // → a = -(k/m) * x - (c/m) * v + roadAccel
  const accel =
    -(SUSPENSION_STIFFNESS / SUSPENSION_MASS) * state.displacement -
    (SUSPENSION_DAMPING / SUSPENSION_MASS) * state.velocity +
    verticalAccelMps2;

  // Semi-implicit Euler: update velocity first, then position.
  state.velocity += accel * safeDt;
  state.displacement += state.velocity * safeDt;

  // Clamp travel to prevent explosion.
  state.displacement = clamp(
    state.displacement,
    -SUSPENSION_MAX_DISPLACEMENT,
    SUSPENSION_MAX_DISPLACEMENT
  );

  // Clamp velocity too.
  state.velocity = clamp(state.velocity, -2.0, 2.0);

  // Output: heave (vertical displacement) and pitch (front-rear difference).
  // For a simple model, we use the same displacement for both axles but
  // phase-shifted slightly for pitch effect based on suspension state.
  const frontDisp = state.displacement;
  const rearDisp = state.displacement * 0.9;

  const heavePx = state.displacement * SUSPENSION_HEAVE_SCALE;
  const suspensionPitchPx = (frontDisp - rearDisp) * SUSPENSION_PITCH_SCALE;

  state.lastFrontDisp = frontDisp;
  state.lastRearDisp = rearDisp;

  return { heavePx, suspensionPitchPx };
}

/**
 * Reset suspension state (e.g. on drive entry).
 */
export function resetSuspension(state) {
  state.displacement = 0;
  state.velocity = 0;
  state.lastFrontDisp = 0;
  state.lastRearDisp = 0;
}