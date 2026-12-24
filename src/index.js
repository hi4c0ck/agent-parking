// src/index.js — plugin entry point (ESM)

export { clamp, easeOutCubic, easeInQuad, smoothstep, fract, snap3, lerp } from './shared/math.js';
export { driveRnd } from './shared/random.js';
export { createDriveState } from './drive/state.js';
export { roadYAt, roadXAt, gradeAt } from './drive/road.js';
export { solveDriveCameraPose } from './drive/camera.js';
export { computeDriveMotion } from './drive/motion.js';

export default {};