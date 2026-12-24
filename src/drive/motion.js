// src/drive/motion.js — drive motion model (pure, testable)

import { clamp } from '../shared/math.js';
import { roadYAt, gradeAt } from './road.js';

/**
 * Compute drive motion for one frame.
 * @param {object} state - mutable drive state (speedPhase, lastTs)
 * @param {object} params - { el, tNow, aspect, W, H }
 * @returns {object} { speedPhase, camZ, carZ, carGap, roadGradeRad, roadGradeN, dtDrive, speedN, baseCarGap }
 */
export function computeDriveMotion(state, params) {
  const { el, tNow, aspect } = params;

  const nowTs = tNow;
  const dtDrive = state.lastTs
    ? clamp((nowTs - state.lastTs) / 1000, 0, 0.1)
    : 0;
  state.lastTs = nowTs;

  const baseCarGap = 12 / aspect;

  const surgePh = el % 11;
  const surge = surgePh < 1.8
    ? Math.sin((surgePh / 1.8) * Math.PI)
    : 0;

  const baseSpeedN = clamp(
    1.15 + 0.3 * Math.sin(el * 0.31) + 0.6 * surge,
    0.6,
    2.1
  );

  const previousPhase = Number.isFinite(state.speedPhase)
    ? state.speedPhase
    : 0;

  const previousCamZ = previousPhase * 6.5;
  const speedGradeN = clamp(
    gradeAt(previousCamZ + baseCarGap) / 0.14,
    -1,
    1
  );

  const speedN = clamp(
    baseSpeedN * (1 - 0.22 * speedGradeN),
    0.45,
    2.4
  );

  state.speedPhase = previousPhase + speedN * dtDrive;
  const speedPhase = state.speedPhase;
  const camZ = speedPhase * 6.5;

  const roadGradeRad = gradeAt(camZ + baseCarGap);
  const roadGradeN = clamp(roadGradeRad / 0.14, -1, 1);

  const carGap = baseCarGap * (1 - 0.18 * roadGradeN);
  const carZ = camZ + carGap;

  return {
    speedPhase,
    camZ,
    carZ,
    carGap,
    roadGradeRad,
    roadGradeN,
    dtDrive,
    speedN,
    baseCarGap,
  };
}

export { clamp };