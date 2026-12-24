// src/drive/scenery.js — scenery constants and helpers

export const TUFT_COUNT = 30;
export const TUFT_STREAM_SPAN = 120;
export const TUFT_MIN_REL = -12;
export const TUFT_MAX_REL = 108;

export const BUILDING_SCALE = 2.6;
export const BUILDING_MAX_HEIGHT = 0.75; // fraction of H

export const TREE_SCALE = {
  conifer: 1.7,
  deciduous: 1.0,
};

export const PROP_SCALE = {
  grass: 0.45,
  bush: 0.75,
  stone: 0.65,
  sign: 1.15,
  conifer: 1.7,
};

/**
 * Compute tuft world position.
 */
export function tuftWorldZ(i, nTufts, camZ) {
  const rel = (i / nTufts) * TUFT_STREAM_SPAN + TUFT_MIN_REL;
  return camZ + rel;
}

/**
 * Tuft car guard — prevents tufts from overlapping the car.
 */
export function createTuftCarGuard(carX, carZ, carWidth) {
  return {
    carX,
    carZ,
    carWidth,
    isInGuardZone: (tuftX, tuftZ) => {
      const dx = Math.abs(tuftX - carX);
      const dz = Math.abs(tuftZ - carZ);
      return dx < carWidth * 0.6 && dz < 8;
    },
  };
}