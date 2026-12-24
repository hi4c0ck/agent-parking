// tests/unit/drive/renderer.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DRIVE_RENDER_CONSTS, createRenderContext } from '../../../src/drive/renderer.js';

test('createRenderContext returns valid context', () => {
  const ctx = createRenderContext(1280, 188);
  assert.ok(Number.isFinite(ctx.aspect));
  assert.ok(Number.isFinite(ctx.sceneHorizonY));
  assert.ok(Number.isFinite(ctx.vp.x));
  assert.ok(Number.isFinite(ctx.vp.y));
  assert.ok(Number.isFinite(ctx.focal));
  assert.ok(ctx.wideT >= 0 && ctx.wideT <= 1);
});

test('createRenderContext handles square aspect', () => {
  const ctx = createRenderContext(400, 400);
  assert.equal(ctx.aspect, 1);
  assert.ok(ctx.sceneHorizonY > 0);
});

test('DRIVE_RENDER_CONSTS has expected values', () => {
  assert.equal(DRIVE_RENDER_CONSTS.SEG_LEN, 3);
  assert.equal(DRIVE_RENDER_CONSTS.DRAW_DIST, 220);
  assert.equal(DRIVE_RENDER_CONSTS.FOCAL_MULT, 1.5);
  assert.equal(DRIVE_RENDER_CONSTS.CAMERA_FOLLOW_TAU_S, 1.1);
  assert.ok(DRIVE_RENDER_CONSTS.SCENE_HORIZON_MIN < DRIVE_RENDER_CONSTS.SCENE_HORIZON_MAX);
});