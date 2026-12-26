// src/drive/motion.js — unified vehicle/world motion model
// Pure, testable kinematics + motion metrics from world positions.
// No camera, no shot director, no rendering concerns here.
//
// World units: metres, metres/second, metres/second², radians.

import { clamp, lerp } from '../shared/math.js';
import { roadYAt, roadXAt, gradeAt } from './road.js';

// ── Physical constants ──────────────────────────────────────────────

export const DRIVE_WHEELBASE = 2.6;
export const DRIVE_REAR_TRACK_WIDTH = 1.45;
export const DRIVE_ROAD_HALF_W = 4.1;
export const DRIVE_LANE_MARGIN = 0.70;
// R is the near-side rear contact. Keep RL = R - trackWidth at least 0.55m
// to the right of the road centre line, even at the left steering limit.
export const DRIVE_LAT_MIN = DRIVE_REAR_TRACK_WIDTH + 0.55; // +2.00
export const DRIVE_LAT_MAX = DRIVE_ROAD_HALF_W - DRIVE_LANE_MARGIN; // +3.40
export const DRIVE_LAT_START = 2.4;

// Speed model (m/s)
export const DRIVE_CRUISE_SPEED_MPS = 9.0;          // baseline forward speed
export const DRIVE_MAX_LATERAL_ACCEL = 2.5;         // m/s² comfort limit
export const DRIVE_SPEED_RESPONSE_ACCEL = 1.65;     // 1/s, throttle response
export const DRIVE_SPEED_RESPONSE_BRAKE = 2.8;      // 1/s, brake response
export const DRIVE_SPEED_RESPONSE_COAST = 0.55;     // 1/s, no-input response
export const DRIVE_ACCEL_MAX = 3.0;                 // m/s², accel clamp
export const DRIVE_BRAKE_MAX = 5.0;                 // m/s², brake clamp
export const DRIVE_GRADE_SPEED_FACTOR = 0.22;       // speed reduction per unit grade

// Dolly (camera follow distance offset, metres)
export const DRIVE_DOLLY_MAX = 0.9;
export const DRIVE_DOLLY_ACCEL_FACTOR = 0.6;

// Lookahead distances (metres ahead of car)
export const LOOKAHEAD_DISTANCES = [8, 16, 24, 40];

// ── Road helpers ────────────────────────────────────────────────────

// Heading of the road centreline at world Z (radians, +X is right, +Z is forward).
export function roadHeadingAt(z) {
  return Math.atan2(roadXAt(z + 0.5) - roadXAt(z - 0.5), 1.0);
}

// Curvature (1/m) of the road centreline at world Z.
// kappa = ddx / (1 + dx²)^(3/2), where x = roadXAt(z).
export function roadCurvatureAt(z, h = 1.0) {
  const x0 = roadXAt(z - h);
  const x1 = roadXAt(z);
  const x2 = roadXAt(z + h);
  const dx = (x2 - x0) / (2 * h);
  const ddx = (x2 - 2 * x1 + x0) / (h * h);
  const denom = Math.pow(1 + dx * dx, 1.5);
  return ddx / Math.max(denom, 1e-6);
}

// Grade (radians) of the road profile at world Z.
export function roadGradeAt(z) {
  return gradeAt(z);
}

// ── Motion state factory ────────────────────────────────────────────

export function createDriveMotionState() {
  return {
    // World position of the car (rear axle centre, near-side R wheel anchor).
    carZ: 0,
    carLatOff: DRIVE_LAT_START,

    // Speed in m/s (world units).
    speedMps: DRIVE_CRUISE_SPEED_MPS,
    targetSpeedMps: DRIVE_CRUISE_SPEED_MPS,

    // Timing.
    lastTs: null,

    // Previous world position for derivative computation.
    lastPosition: null,
    lastVelocity: null,
    lastRawVelocity: null,
    lastRawSpeed: undefined,

    // Backwards-compatible phase (used by existing render code).
    speedPhase: 0,

    // Camera dolly (metres, independent of car position).
    cameraDolly: 0,

    // Steering target.
    latTarget: DRIVE_LAT_START,
    latCurrent: DRIVE_LAT_START,
  };
}

// ── Per-frame motion update ─────────────────────────────────────────

/**
 * Compute vehicle motion and metrics for one frame.
 *
 * @param {object} state - mutable drive motion state
 * @param {object} input - { throttle: 0|1, brake: 0|1, steerLeft: bool, steerRight: bool }
 * @param {number} dt - delta time in seconds (clamped internally)
 * @returns {object} motion metrics + updated world position
 */
export function computeDriveMotion(state, input, dt) {
  const steerSpeed = 1.6; // world metres per second of target drift
  const steerLerp = 7.0;  // how fast current lat catches up to target

  // Clamp dt for safety.
  const safeDt = clamp(dt, 0, 0.1);

  // ── 1. Lateral control (A/D or ArrowLeft/ArrowRight) ──────────
  // These modify latTarget; latCurrent smoothly follows.
  if (input.steerLeft) {
    state.latTarget = Math.max(DRIVE_LAT_MIN, state.latTarget - steerSpeed * safeDt);
  }
  if (input.steerRight) {
    state.latTarget = Math.min(DRIVE_LAT_MAX, state.latTarget + steerSpeed * safeDt);
  }
  state.latTarget = clamp(state.latTarget, DRIVE_LAT_MIN, DRIVE_LAT_MAX);
  const previousLatCurrent = state.latCurrent;
  state.latCurrent += (state.latTarget - state.latCurrent) * Math.min(1, steerLerp * safeDt);
  const lateralVelocityMps = safeDt > 0 ? (state.latCurrent - previousLatCurrent) / safeDt : 0;

  const carLatOff = state.latCurrent;

  // ── 2. Speed target from input + terrain ──────────────────────
  const throttle = input.throttle ? 1 : 0;
  const brake = input.brake ? 1 : 0;

  const commandedSpeedMps = clamp(
    DRIVE_CRUISE_SPEED_MPS +
    throttle * 4.0 -       // +4 m/s when accelerating
    brake * 6.0,           // -6 m/s when braking
    3.0,                   // min 3 m/s
    18.0                   // max 18 m/s
  );

  // Grade at the car's position (lookahead slightly).
  const gradeRad = roadGradeAt(state.carZ + DRIVE_WHEELBASE);
  const gradeN = clamp(gradeRad / 0.14, -1, 1);
  const terrainTargetSpeedMps = clamp(
    commandedSpeedMps * (1 - DRIVE_GRADE_SPEED_FACTOR * gradeN),
    2.5,
    20.0
  );

  // Curvature speed limit: vMax = sqrt(maxLatAccel / |curvature|).
  // Look ahead at the car's position + wheelbase.
  const kappa = roadCurvatureAt(state.carZ + DRIVE_WHEELBASE);
  const curvatureLimitMps =
    Math.abs(kappa) > 1e-6
      ? Math.sqrt(DRIVE_MAX_LATERAL_ACCEL / Math.abs(kappa))
      : Infinity;

  const targetSpeedMps = clamp(
    Math.min(terrainTargetSpeedMps, curvatureLimitMps),
    2.5,
    20.0
  );
  state.targetSpeedMps = targetSpeedMps;

  // ── 3. Smooth speed towards target ────────────────────────────
  const response = brake
    ? DRIVE_SPEED_RESPONSE_BRAKE
    : throttle
      ? DRIVE_SPEED_RESPONSE_ACCEL
      : DRIVE_SPEED_RESPONSE_COAST;

  const previousSpeedMps = state.speedMps;
  state.speedMps = previousSpeedMps +
    (targetSpeedMps - previousSpeedMps) * Math.min(1, response * safeDt);

  const speedMps = state.speedMps;

  // ── 4. Longitudinal acceleration ──────────────────────────────
  const longitudinalAccelMps2 = safeDt > 0
    ? clamp((speedMps - previousSpeedMps) / safeDt, -DRIVE_BRAKE_MAX, DRIVE_ACCEL_MAX)
    : 0;

  // ── 5. Advance car position along road ────────────────────────
  const distanceMps = speedMps * safeDt;
  state.carZ += distanceMps;

  // ── 6. World position ─────────────────────────────────────────
  const carXW = roadXAt(state.carZ) + carLatOff;
  const carYW = roadYAt(state.carZ);
  const carZW = state.carZ;

  const position = { x: carXW, y: carYW, z: carZW };

  // ── 7. Velocity from position derivative ──────────────────────
  let rawVelocityX = 0, rawVelocityY = 0, rawVelocityZ = 0;
  let velocityX = 0, velocityY = 0, velocityZ = 0;
  if (state.lastPosition && safeDt > 0) {
    rawVelocityX = (position.x - state.lastPosition.x) / safeDt;
    rawVelocityY = (position.y - state.lastPosition.y) / safeDt;
    rawVelocityZ = (position.z - state.lastPosition.z) / safeDt;
  }
  state.lastPosition = position;

  const rawSpeed = Math.hypot(rawVelocityX, rawVelocityY, rawVelocityZ);

  // Smooth velocity for output and heading estimation.
  velocityX = rawVelocityX;
  velocityY = rawVelocityY;
  velocityZ = rawVelocityZ;
  if (state.lastVelocity && safeDt > 0) {
    const alpha = Math.min(1, 8.0 * safeDt);
    velocityX = lerp(state.lastVelocity.x, rawVelocityX, alpha);
    velocityY = lerp(state.lastVelocity.y, rawVelocityY, alpha);
    velocityZ = lerp(state.lastVelocity.z, rawVelocityZ, alpha);
  }
  state.lastVelocity = { x: velocityX, y: velocityY, z: velocityZ };

  const speedFromVelocity = Math.hypot(velocityX, velocityY, velocityZ);

  // ── 8. Acceleration from raw velocity derivative ──────────────
  // Use RAW (unsmoothed) velocity so acceleration isn't distorted by
  // the velocity filter's startup ramp.
  let accelX = 0, accelY = 0, accelZ = 0;
  if (state.lastRawVelocity && safeDt > 0) {
    accelX = (rawVelocityX - state.lastRawVelocity.x) / safeDt;
    accelY = (rawVelocityY - state.lastRawVelocity.y) / safeDt;
    accelZ = (rawVelocityZ - state.lastRawVelocity.z) / safeDt;
  }
  state.lastRawVelocity = { x: rawVelocityX, y: rawVelocityY, z: rawVelocityZ };

  const longitudinalAccelMps2FromVel = safeDt > 0
    ? clamp((rawSpeed - (state.lastRawSpeed || rawSpeed)) / safeDt, -DRIVE_BRAKE_MAX, DRIVE_ACCEL_MAX)
    : 0;
  state.lastRawSpeed = rawSpeed;

  // Use the smoother of the two estimates.
  const finalLongitudinalAccel = safeDt > 0
    ? 0.6 * longitudinalAccelMps2 + 0.4 * longitudinalAccelMps2FromVel
    : 0;

  // ── 9. Lateral acceleration ≈ speed² * curvature ──────────────
  const lateralAccelMps2 = speedMps * speedMps * kappa;
  const verticalAccelMps2 = accelY;

  // ── 10. Headings ──────────────────────────────────────────────
  const pathHeading = roadHeadingAt(state.carZ);

  // Vehicle heading: tangent to trajectory. Use velocity direction when moving,
  // otherwise fall back to path heading.
  // Consistent with roadHeadingAt() = atan2(dX, dZ) (+Z forward, +X right):
  // on a straight road this yields ~0, not ~90 degrees.
  const planarSpeed = Math.hypot(velocityX, velocityZ);
  let vehicleHeading = pathHeading;
  if (planarSpeed > 0.5) {
    vehicleHeading = Math.atan2(velocityX, velocityZ);
  }

  // Yaw rate from heading change.
  let yawRateRadS = 0;
  if (state.lastVehicleHeading !== undefined && safeDt > 0) {
    const dHeading = wrapAngle(vehicleHeading - state.lastVehicleHeading);
    yawRateRadS = dHeading / safeDt;
  }
  state.lastVehicleHeading = vehicleHeading;

  // ── 11. Lookahead road metrics ────────────────────────────────
  const lookahead = LOOKAHEAD_DISTANCES.map((d) => {
    const z = state.carZ + d;
    return {
      distance: d,
      z,
      heading: roadHeadingAt(z),
      curvature: roadCurvatureAt(z),
      grade: roadGradeAt(z),
    };
  });

  const currentHeading = pathHeading;
  const horizonHeading = lookahead[lookahead.length - 1].heading;
  const previewHeadingDelta = wrapAngle(horizonHeading - currentHeading);
  const previewCurvatureInvM = lookahead[lookahead.length - 1].curvature;
  const previewGradeRad = lookahead[lookahead.length - 1].grade;

  // ── 12. Backwards-compatible fields ───────────────────────────
  // speedPhase advances by speedN (abstract units) for existing render code.
  // Keep it roughly consistent with world distance.
  const speedN = speedMps / 6.5; // convert m/s to phase units (6.5 m per phase unit)
  state.speedPhase = (state.speedPhase || 0) + speedN * safeDt;

  // carGap is the desired world-space separation between car and camera.
  // camZ is derived from car position minus gap, NOT from speedPhase.
  // This guarantees carZW - cameraWorldZ = carGap + cameraDolly.
  // Camera-only push-in: ~0.9m closer than the previous 5.8m baseline.
  // R/F/RL contacts, road geometry and vehicle transform are unchanged.
  const carGap = clamp(4.9 - 0.12 * clamp(gradeN, -1, 1), 4.7, 5.1);
  const carZ = state.carZ;
  const camZ = carZ - carGap;

  // ── 13. Camera dolly from acceleration ────────────────────────
  const dollyTarget = clamp(
    finalLongitudinalAccel * DRIVE_DOLLY_ACCEL_FACTOR,
    -DRIVE_DOLLY_MAX,
    DRIVE_DOLLY_MAX
  );
  const dollyAlpha = safeDt > 0 ? 1 - Math.exp(-safeDt / 0.55) : 0;
  state.cameraDolly = (state.cameraDolly || 0) +
    (dollyTarget - (state.cameraDolly || 0)) * dollyAlpha;
  state.cameraDolly = clamp(state.cameraDolly, -DRIVE_DOLLY_MAX, DRIVE_DOLLY_MAX);

  // ── 14. Return metrics ────────────────────────────────────────
  return {
    // World position.
    position,
    carXW, carYW, carZW,
    carLatOff,

    // Speed (m/s).
    speedMps,
    // Lateral velocity from actual smoothed lane movement (m/s).
    lateralVelocityMps,
    speedN, // backwards-compatible abstract units

    // Velocity (m/s).
    velocityX, velocityY, velocityZ,
    speedFromVelocity,

    // Acceleration (m/s²).
    longitudinalAccelMps2: finalLongitudinalAccel,
    lateralAccelMps2,
    verticalAccelMps2,

    // Headings (radians).
    pathHeadingRad: pathHeading,
    vehicleHeadingRad: vehicleHeading,
    yawRateRadS,

    // Road geometry.
    roadGradeRad: gradeRad,
    roadCurvatureInvM: kappa,

    // Lookahead.
    previewHeadingDelta,
    previewCurvatureInvM,
    previewGradeRad,
    lookahead,

    // Timing.
    dt: safeDt,

    // Camera dolly (metres, independent of car position).
    cameraDolly: state.cameraDolly,

    // Backwards-compatible.
    camZ,
    carZ,
    carGap,
    roadGradeN: gradeN,
    speedPhase: state.speedPhase,
  };
}

export function wrapAngle(a) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

export { clamp, lerp };