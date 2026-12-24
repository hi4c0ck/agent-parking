// tests/unit/drive/car.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DRIVE_SPRITE_CONTACTS, computeRigidTransform, mapContact } from '../../../src/drive/car.js';

test('DRIVE_SPRITE_CONTACTS has correct dimensions', () => {
  assert.equal(DRIVE_SPRITE_CONTACTS.width, 512);
  assert.equal(DRIVE_SPRITE_CONTACTS.height, 288);
  assert.ok(DRIVE_SPRITE_CONTACTS.R);
  assert.ok(DRIVE_SPRITE_CONTACTS.F);
  assert.ok(DRIVE_SPRITE_CONTACTS.RL);
});

test('computeRigidTransform returns valid result', () => {
  const srcR = { x: 0.595 * 512, y: 0.915 * 288 };
  const srcF = { x: 0.855 * 512, y: 0.530 * 288 };
  const srcRL = { x: 0.135 * 512, y: 0.855 * 288 };
  const result = computeRigidTransform(srcR, srcF, srcRL, 100, 200, 150, 190, 200, 512, 288);
  assert.ok(Number.isFinite(result.spriteScale));
  assert.ok(Number.isFinite(result.rot));
  assert.ok(Number.isFinite(result.drawW));
  assert.ok(Number.isFinite(result.drawH));
});

test('mapContact returns finite coordinates', () => {
  const srcR = { x: 0.595 * 512, y: 0.915 * 288 };
  const result = mapContact({ x: srcR.x + 10, y: srcR.y + 5 }, srcR, 1.0, 0.1, 100, 200);
  assert.ok(Number.isFinite(result.x));
  assert.ok(Number.isFinite(result.y));
});