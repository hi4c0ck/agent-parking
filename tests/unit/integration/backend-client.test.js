// tests/unit/integration/backend-client.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildStatusUrl, buildParkUrl, parseStatusResponse } from '../../../src/integration/backend-client.js';

test('buildStatusUrl', () => {
  assert.equal(buildStatusUrl('http://localhost:8080', 'default'), 'http://localhost:8080/status?profile=default');
});

test('buildParkUrl', () => {
  assert.equal(buildParkUrl('http://localhost:8080', 'default'), 'http://localhost:8080/park?profile=default');
});

test('parseStatusResponse', () => {
  const result = parseStatusResponse({ rssMB: 100, profiles: { a: {} } });
  assert.equal(result.rssMB, 100);
  assert.ok(result.profiles.a);
});

test('parseStatusResponse null', () => {
  assert.equal(parseStatusResponse(null), null);
});