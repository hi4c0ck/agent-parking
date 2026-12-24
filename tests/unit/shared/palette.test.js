// tests/unit/shared/palette.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DRIVE_GOLD, mixHex, hexShade, drivePaletteFor } from '../../../src/shared/palette.js';

test('DRIVE_GOLD has all tones', () => {
  assert.ok(DRIVE_GOLD.accent);
  assert.ok(DRIVE_GOLD.dark);
  assert.ok(DRIVE_GOLD.cream);
  assert.ok(DRIVE_GOLD.ink);
});

test('mixHex returns hex string', () => {
  const result = mixHex('#000000', '#ffffff', 0.5);
  assert.ok(result.startsWith('#'));
  assert.equal(result.length, 7);
});

test('hexShade returns hex string', () => {
  const result = hexShade('#D4AF37', 1.18);
  assert.ok(result.startsWith('#'));
});

test('drivePaletteFor gold mode returns DRIVE_GOLD', () => {
  const pal = drivePaletteFor('gold', 'default');
  assert.equal(pal.accent, DRIVE_GOLD.accent);
});

test('drivePaletteFor profile mode returns palette', () => {
  const pal = drivePaletteFor('profile', 'default', () => '#3B82F6');
  assert.ok(pal.accent);
  assert.ok(pal.dark);
});