// src/drive/roadside.js — roadside object constants and helpers

export const ROAD_OBJECT_SCALE = {
  gas: 4.6,
  motel: 4.7,
  truck: 5.7,
  parking: 4.3,
};

export const ROAD_OBJECT_TYPES = ['gas', 'motel', 'truck', 'parking'];

export const ROAD_OBJECT_CLEARANCE = 1.65;

export const ROAD_OBJECT_SHOULDER = {
  gas: 2.25,
  motel: 2.45,
  truck: 1.65,
  parking: 1.75,
};

export const ROAD_OBJECT_EVENT_SPACING = 128;
export const ROAD_OBJECT_SPAWN_CHANCE = 0.45;
export const ROAD_OBJECT_YAW = { gas: 0.62, motel: 0.42, truck: 0.12, parking: 0 };
export const ROAD_OBJECT_MAX_HEIGHT = { gas: 0.40, motel: 0.36, truck: 0.25, parking: 0.28 };

export const STREAM_SPAN = 120;
export const STREAM_MIN_REL = -12;
export const STREAM_MAX_REL = 108;
export const STREAM_FADE_IN = 18;
export const STREAM_NEAR_FADE = 1.0;
export const NEAR = 2.2;

/**
 * Compute world-space lateral offset for a roadside object.
 */
export function objectLat(roadHalfW, i, rng, type = 'gas') {
  const shoulder = ROAD_OBJECT_SHOULDER[type] ?? ROAD_OBJECT_CLEARANCE;
  return roadHalfW + shoulder + rng(i, 93) * 0.4;
}

export function shouldSpawnRoadObject(cell, rng) {
  return rng(cell, 91) < ROAD_OBJECT_SPAWN_CHANCE;
}

export function roadsideObjectType(cell, rng) {
  const index = Math.floor(rng(cell, 92) * ROAD_OBJECT_TYPES.length);
  return ROAD_OBJECT_TYPES[index];
}

/**
 * Compute environment alpha for an object based on its relative distance and camera depth.
 */
export function environmentAlpha(rel, depth) {
  return Math.max(0, Math.min(1, (STREAM_MAX_REL - rel) / STREAM_FADE_IN)) *
         Math.max(0, Math.min(1, (depth - NEAR) / STREAM_NEAR_FADE));
}