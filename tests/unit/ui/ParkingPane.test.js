// tests/unit/ui/ParkingPane.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createParkingPaneState, clampScroll, hitTestButton } from '../../../src/ui/ParkingPane.js';

test('createParkingPaneState', () => {
  const state = createParkingPaneState();
  assert.equal(state.scrollX, 0);
  assert.equal(state.hoverBtn, null);
});

test('clampScroll', () => {
  assert.equal(clampScroll(-10, 100), 0);
  assert.equal(clampScroll(50, 100), 50);
  assert.equal(clampScroll(200, 100), 100);
});

test('hitTestButton', () => {
  const buttons = [{ id: 'a', x: 0, y: 0, w: 10, h: 10 }];
  assert.equal(hitTestButton(buttons, 5, 5).id, 'a');
  assert.equal(hitTestButton(buttons, 50, 50), null);
});