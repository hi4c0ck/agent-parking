// src/drive/roadside.js — roadside object constants and helpers

export const ROAD_OBJECT_SCALE = {
  gas: 4.6,
  motel: 4.7,
  truck: 5.7,
  parking: 4.3,
};

export const ROAD_OBJECT_TYPES = ['gas', 'motel', 'truck', 'parking'];

export const ROAD_OBJECT_CLEARANCE = 0.85;

export const STREAM_SPAN = 120;
export const STREAM_MIN_REL = -12;
export const STREAM_MAX_REL = 108;
export const STREAM_FADE_IN = 18;
export const STREAM_NEAR_FADE = 1.0;
export const NEAR = 2.2;

/**
 * Compute world-space lateral offset for a roadside object.
 */
export function objectLat(roadHalfW, i, rng) {
  return roadHalfW + ROAD_OBJECT_CLEARANCE + rng(i, 93) * 0.15;
}

/**
 * Compute environment alpha for an object based on its relative distance and camera depth.
 */
export function environmentAlpha(rel, depth) {
  return Math.max(0, Math.min(1, (STREAM_MAX_REL - rel) / STREAM_FADE_IN)) *
         Math.max(0, Math.min(1, (depth - NEAR) / STREAM_NEAR_FADE));
}