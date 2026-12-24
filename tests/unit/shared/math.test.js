// tests/unit/shared/math.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clamp, easeOutCubic, smoothstep, fract, snap3, lerp } from '../../../src/shared/math.js';

test('clamp', () => {
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(-1, 0, 10), 0);
  assert.equal(clamp(15, 0, 10), 10);
});

test('easeOutCubic', () => {
  assert.equal(easeOutCubic(0), 0);
  assert.equal(easeOutCubic(1), 1);
});

test('smoothstep', () => {
  assert.ok(Math.abs(smoothstep(0, 1, 0.5) - 0.5) < 1e-10);
});

test('fract', () => {
  assert.ok(Math.abs(fract(3.7) - 0.7) < 1e-10);
});

test('snap3', () => {
  assert.equal(snap3(4.5), 6);
});

test('lerp', () => {
  assert.equal(lerp(0, 10, 0.5), 5);
});