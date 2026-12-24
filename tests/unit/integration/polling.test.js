// tests/unit/integration/polling.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPoller, computeBackoff } from '../../../src/integration/polling.js';

test('createPoller works', () => {
  const poller = createPoller(100, () => {});
  assert.equal(poller.isRunning(), false);
  poller.start();
  assert.equal(poller.isRunning(), true);
  poller.stop();
  assert.equal(poller.isRunning(), false);
});

test('computeBackoff', () => {
  assert.equal(computeBackoff(0, 1000, 30000), 1000);
  assert.equal(computeBackoff(1, 1000, 30000), 2000);
  assert.equal(computeBackoff(10, 1000, 30000), 30000);
});