// tests/unit/shared/math.test.js
import { clamp, easeOutCubic, smoothstep, fract, snap3, lerp } from '../../../src/shared/math.js';

let passed = 0, failed = 0;
function assert(cond, msg) { if (cond) passed++; else { failed++; console.error('FAIL:', msg); } }

assert(clamp(5, 0, 10) === 5, 'clamp mid');
assert(clamp(-1, 0, 10) === 0, 'clamp low');
assert(clamp(15, 0, 10) === 10, 'clamp high');
assert(easeOutCubic(0) === 0, 'easeOutCubic(0)');
assert(easeOutCubic(1) === 1, 'easeOutCubic(1)');
assert(Math.abs(smoothstep(0, 1, 0.5) - 0.5) < 1e-10, 'smoothstep(0.5)');
assert(Math.abs(fract(3.7) - 0.7) < 1e-10, 'fract');
assert(snap3(4.5) === 6, 'snap3');
assert(lerp(0, 10, 0.5) === 5, 'lerp');

console.log(`math.test: ${passed} passed, ${failed} failed`);