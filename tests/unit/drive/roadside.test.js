// tests/unit/drive/roadside.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROAD_OBJECT_SCALE, ROAD_OBJECT_CLEARANCE, ROAD_OBJECT_SHOULDER, environmentAlpha, objectLat } from '../../../src/drive/roadside.js';

test('ROAD_OBJECT_SCALE has all types', () => {
  assert.ok(ROAD_OBJECT_SCALE.gas);
  assert.ok(ROAD_OBJECT_SCALE.motel);
  assert.ok(ROAD_OBJECT_SCALE.truck);
  assert.ok(ROAD_OBJECT_SCALE.parking);
});

test('ROAD_OBJECT_CLEARANCE is positive', () => {
  assert.ok(ROAD_OBJECT_CLEARANCE > 0);
});

test('environmentAlpha returns 0-1', () => {
  const a = environmentAlpha(50, 10);
  assert.ok(a >= 0 && a <= 1);
});

test('environmentAlpha is 0 at near plane', () => {
  const a = environmentAlpha(50, 2.2);
  assert.equal(a, 0);
});

test('objectLat applies type-specific shoulder clearance', () => {
  const rng = () => 0.5;
  for (const type of ['gas', 'motel', 'truck', 'parking']) {
    const lat = objectLat(4.1, 0, rng, type);
    assert.ok(lat >= 4.1 + ROAD_OBJECT_SHOULDER[type]);
  }
  assert.ok(ROAD_OBJECT_SHOULDER.motel > ROAD_OBJECT_SHOULDER.truck);
});
