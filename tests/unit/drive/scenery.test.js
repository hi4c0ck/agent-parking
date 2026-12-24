// tests/unit/drive/scenery.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TUFT_COUNT, PROP_SCALE, createTuftCarGuard, tuftWorldZ } from '../../../src/drive/scenery.js';

test('TUFT_COUNT is deliberately sparse', () => {
  assert.equal(TUFT_COUNT, 12);
});

test('PROP_SCALE has all types', () => {
  assert.ok(PROP_SCALE.grass);
  assert.ok(PROP_SCALE.bush);
  assert.ok(PROP_SCALE.conifer);
});

test('createTuftCarGuard works', () => {
  const guard = createTuftCarGuard(100, 50, 40);
  assert.ok(typeof guard.isInGuardZone === 'function');
  assert.equal(guard.isInGuardZone(100, 50), true);
  assert.equal(guard.isInGuardZone(500, 500), false);
});

test('tuftWorldZ returns finite value', () => {
  const z = tuftWorldZ(0, 30, 100);
  assert.ok(Number.isFinite(z));
});