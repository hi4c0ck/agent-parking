// tests/unit/integration/toggle-queue.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createToggleQueue } from '../../../src/integration/toggle-queue.js';

test('createToggleQueue works', () => {
  const q = createToggleQueue();
  assert.equal(q.isEmpty(), true);
  q.enqueue('a');
  q.enqueue('b');
  assert.equal(q.size(), 2);
  assert.equal(q.peek(), 'a');
  assert.equal(q.dequeue(), 'a');
  assert.equal(q.size(), 1);
  q.clear();
  assert.equal(q.isEmpty(), true);
});