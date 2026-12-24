// tests/unit/drive/renderer.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DRIVE_RENDER_CONSTS, createRenderContext, computeDriveCameraView } from '../../../src/drive/renderer.js';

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
  assert.equal(DRIVE_RENDER_CONSTS.CAMERA_ZOOM_BASE, 1.52);
  assert.equal(DRIVE_RENDER_CONSTS.CAMERA_ZOOM_MIN, 1.50);
  assert.equal(DRIVE_RENDER_CONSTS.CAMERA_ZOOM_MAX, 1.70);
});
test('camera view follows upcoming road direction and grade', () => {
  const a = computeDriveCameraView(20, 0.04, -0.04);
  const b = computeDriveCameraView(20.016, 0.04, -0.04);
  const turn = computeDriveCameraView(20, 0.04, 0.08);
  assert.ok(a.zoom >= 1.50 && a.zoom <= 1.70);
  assert.ok(Math.abs(b.zoom - a.zoom) < 0.01);
  assert.ok(turn.vpX > a.vpX);
  assert.ok(turn.zoom >= a.zoom);
  assert.ok(Math.abs(b.vpY - a.vpY) < 0.01);
  assert.ok(a.vpY >= 0.27 && a.vpY <= 0.36);
});
