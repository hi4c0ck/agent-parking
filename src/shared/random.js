// src/shared/random.js — deterministic PRNG with explicit state

import { fract } from './math.js';

// driveRnd needs _driveProcPC; pass it as a parameter instead of
// reading a global.
export const driveRnd = (i, k, procPC) => {
  const x = Math.sin((i + procPC * 0.13) * 127.1 + k * 311.7 + procPC * 5.7) * 43758.5453;
  return x - Math.floor(x);
};

export { fract };