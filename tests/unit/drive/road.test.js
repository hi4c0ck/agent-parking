// tests/unit/drive/road.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roadYAt, roadXAt, gradeAt } from '../../../src/drive/road.js';

test('roadYAt is finite', () => {
  assert.ok(Number.isFinite(roadYAt(0)));
  assert.ok(Number.isFinite(roadYAt(100)));
});

test('roadXAt is finite', () => {
  assert.ok(Number.isFinite(roadXAt(0)));
  assert.ok(Number.isFinite(roadXAt(100)));
});

test('gradeAt is finite', () => {
  assert.ok(Number.isFinite(gradeAt(0)));
  assert.ok(Number.isFinite(gradeAt(100)));
});

test('road functions are deterministic', () => {
  assert.equal(roadYAt(42), roadYAt(42));
  assert.equal(roadXAt(42), roadXAt(42));
  assert.equal(gradeAt(42), gradeAt(42));
});