// tests/unit/drive/camera.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { solveDriveCameraPose } from '../../../src/drive/camera.js';

const contacts = { width: 512, height: 288, R: { u: 0.595, vBot: 0.915 }, F: { u: 0.855, vBot: 0.530 }, RL: { u: 0.135, vBot: 0.855 } };

test('solveDriveCameraPose returns valid pose', () => {
  const pose = solveDriveCameraPose({
    focal: 188 * 1.5,
    vp: { x: 0.72 * 1280, y: 188 / 3 },
    cameraZ: 0,
    anchor: { x: 0, y: 0, z: 6.4 },
    front: { x: 0, y: 0, z: 6.4 + 2.0 },
    rearFar: { x: 2.0, y: 0, z: 6.4 },
    anchorScreen: { x: 0.72 * 1280, y: 188 / 3 },
    contacts,
  });
  assert.ok(pose);
  assert.ok(Number.isFinite(pose.yaw));
  assert.ok(Number.isFinite(pose.pitch));
  assert.ok(typeof pose.project === 'function');
  assert.ok(typeof pose.cameraDepthAt === 'function');
});

test('solver pins road contact to a left-foreground anchor', () => {
  const anchorScreen = { x: 0.51 * 1280, y: 0.82 * 188 };
  const pose = solveDriveCameraPose({
    focal: 188 * 1.5,
    vp: { x: 0.72 * 1280, y: 188 / 3 },
    cameraZ: 0,
    anchor: { x: 0, y: 0, z: 6.4 },
    front: { x: 0, y: 0, z: 8.4 },
    rearFar: { x: 2.0, y: 0, z: 6.4 },
    anchorScreen,
    contacts,
  });
  const p = pose.project(0, 0, 6.4);
  assert.ok(Math.abs(p.x - anchorScreen.x) < 0.01);
  assert.ok(Math.abs(p.y - anchorScreen.y) < 0.01);
});

test('project returns finite coordinates', () => {
  const pose = solveDriveCameraPose({
    focal: 188 * 1.5,
    vp: { x: 0.72 * 1280, y: 188 / 3 },
    cameraZ: 0,
    anchor: { x: 0, y: 0, z: 6.4 },
    front: { x: 0, y: 0, z: 8.4 },
    rearFar: { x: 2.0, y: 0, z: 6.4 },
    anchorScreen: { x: 0.72 * 1280, y: 188 / 3 },
    contacts,
  });
  const p = pose.project(0, 0, 10);
  assert.ok(Number.isFinite(p.x));
  assert.ok(Number.isFinite(p.y));
  assert.ok(Number.isFinite(p.s));
  assert.ok(Number.isFinite(p.cameraDepth));
});