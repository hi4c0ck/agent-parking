// tests/unit/drive/roadside.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROAD_OBJECT_SCALE, ROAD_OBJECT_CLEARANCE, ROAD_OBJECT_SHOULDER, ROAD_OBJECT_EVENT_SPACING, ROAD_OBJECT_SPAWN_CHANCE, ROAD_OBJECT_YAW, ROAD_OBJECT_MAX_HEIGHT, environmentAlpha, objectLat, shouldSpawnRoadObject, roadsideObjectType } from '../../../src/drive/roadside.js';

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

test('objectLat respects type-specific shoulder clearance', () => {
  const rng = () => 0.5;
  for (const type of ['gas', 'motel', 'truck', 'parking']) {
    const lat = objectLat(4.1, 0, rng, type);
    assert.ok(lat >= 4.1 + ROAD_OBJECT_SHOULDER[type]);
  }
  assert.ok(ROAD_OBJECT_SHOULDER.motel > ROAD_OBJECT_SHOULDER.truck);
  assert.ok(ROAD_OBJECT_YAW.gas > 0.5, 'gas frontage should turn toward traffic');
  assert.ok(ROAD_OBJECT_MAX_HEIGHT.gas < 0.5);
  assert.ok(ROAD_OBJECT_MAX_HEIGHT.truck < ROAD_OBJECT_MAX_HEIGHT.gas);
});

test('large landmarks are sparse world events', () => {
  assert.equal(ROAD_OBJECT_EVENT_SPACING, 128);
  assert.equal(ROAD_OBJECT_SPAWN_CHANCE, 0.45);
  assert.equal(shouldSpawnRoadObject(3, () => 0.2), true);
  assert.equal(shouldSpawnRoadObject(3, () => 0.8), false);
  assert.ok(['gas', 'motel', 'truck', 'parking'].includes(roadsideObjectType(7, () => 0.5)));
});
