// src/shared/math.js — pure math utilities, no dependencies

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
export const easeInQuad = (t) => t * t;
export const smoothstep = (a, b, t) => {
  const x = clamp((t - a) / (b - a), 0, 1);
  return x * x * (3 - 2 * x);
};
export const fract = (v) => v - Math.floor(v);
export const snap3 = (v) => Math.round(v / 3) * 3;
export const lerp = (a, b, t) => a + (b - a) * t;

export const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));