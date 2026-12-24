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

test('solver preserves rigid contacts at foreground framing and 1.50-1.70x zoom', () => {
  const layouts = [
    { w: 1280, h: 427, wide: 1 },
    { w: 1280, h: 640, wide: 0.5 },
    { w: 720, h: 720, wide: 0 },
  ];
  for (const { w, h, wide } of layouts) {
    const aspect = w / h;
    const anchorScreen = { x: w * (0.46 - 0.03 * wide), y: h * (0.80 + 0.015 * wide) };
    for (const zoom of [1.50, 1.60, 1.70]) {
      for (const vpX of [0.655, 0.69, 0.725]) {
        for (const vpY of [0.27, 0.31, 0.36]) {
          const z = 12 / aspect;
          const pose = solveDriveCameraPose({
            focal: h * 1.5 * zoom,
            vp: { x: vpX * w, y: vpY * h },
            cameraZ: 0,
            anchor: { x: 0, y: 0, z },
            front: { x: 0, y: 0, z: z + 2.6 },
            rearFar: { x: -1.45, y: 0, z },
            anchorScreen,
            contacts,
          });
          const p = pose.project(0, 0, z);
          assert.ok(pose.fitOk, `fit failed at ${w}x${h}, zoom ${zoom}, vp ${vpX}/${vpY}: ${pose.fitError}`);
          assert.ok(Math.abs(p.x - anchorScreen.x) < 0.01);
          assert.ok(Math.abs(p.y - anchorScreen.y) < 0.01);
        }
      }
    }
  }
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