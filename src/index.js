// src/index.js — plugin entry point (ESM)

export { clamp, easeOutCubic, easeInQuad, smoothstep, fract, snap3, lerp } from './shared/math.js';
export { driveRnd } from './shared/random.js';
export { createDriveState } from './drive/state.js';

// Default export will be added as modules are extracted
export default {};