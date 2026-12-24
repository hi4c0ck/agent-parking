// tests/unit/parking/layout.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seedSlots, slotX } from '../../../src/parking/layout.js';

test('seedSlots returns array', () => {
  const slots = seedSlots();
  assert.ok(Array.isArray(slots));
  assert.ok(slots.length > 0);
});

test('slotX returns correct position', () => {
  assert.equal(slotX(0), 0);
  assert.equal(slotX(3, 100), 300);
});