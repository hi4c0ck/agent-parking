// tests/unit/drive/scene-composition.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clamp, wrapAngle } from '../../../src/shared/math.js';
import {
  createDriveMotionState,
  computeDriveMotion,
  DRIVE_LAT_MIN,
  DRIVE_LAT_MAX,
  DRIVE_LAT_START,
  DRIVE_ROAD_HALF_W,
  DRIVE_WHEELBASE,
  DRIVE_REAR_TRACK_WIDTH,
} from '../../../src/drive/motion.js';
import { roadXAt, roadYAt } from '../../../src/drive/road.js';
import { solveDriveCameraPose, CAMERA_MODE_FOLLOW } from '../../../src/drive/camera.js';
import { DRIVE_SPRITE_CONTACTS, computeRearFarPoint } from '../../../src/drive/car.js';

const NEUTRAL = { throttle: 0, brake: 0, steerLeft: false, steerRight: false };

function advanceMotionTo(targetZ) {
  const state = createDriveMotionState();
  assert.equal(state.carZ, 0, 'a new drive state must start at world Z=0');
  let motion = null;
  for (let frame = 0; frame < 10000; frame++) {
    motion = computeDriveMotion(state, NEUTRAL, 1 / 60);
    if (motion.carZW >= targetZ) return { state, motion };
  }
  throw new Error(`motion did not reach Z=${targetZ}`);
}

test('Drive composition: stable camera, left-to-right travel, broad road and full-size car', () => {
  assert.ok(DRIVE_LAT_MIN > 0);
  assert.ok(DRIVE_LAT_MIN <= DRIVE_LAT_START && DRIVE_LAT_START < DRIVE_LAT_MAX);
  assert.ok(Math.abs(DRIVE_LAT_MIN - (DRIVE_REAR_TRACK_WIDTH + 0.55)) < 1e-12);
  assert.ok(Math.abs(DRIVE_LAT_START - 2.4) < 1e-12);
  assert.ok(Math.abs(DRIVE_ROAD_HALF_W - DRIVE_LAT_MAX - 0.7) < 1e-12);

  const dt = 1 / 60;
  const viewports = [
    { width: 1200, height: 400 },
    { width: 800, height: 400 },
    { width: 400, height: 400 },
  ];

  for (const { width: W, height: H } of viewports) {
    const aspect = W / H;
    const wideT = clamp((aspect - 1) / 2, 0, 1);
    const focal = H * (1.7 + 0.9 * wideT);
    const makeFrame = (currentMotion, lat, frontLat, seed, snapToFit = false) => {
      const rearZ = currentMotion.carZW;
      const cameraGap = clamp(currentMotion.carGap + 5.1 - 7.0 * wideT, 5.0, 10.0);
      const frontZ = rearZ + DRIVE_WHEELBASE;
      const rearX = roadXAt(rearZ) + lat;
      const frontX = roadXAt(frontZ) + frontLat;
      const rearFar = computeRearFarPoint(
        rearX, rearZ, frontX, frontZ, DRIVE_REAR_TRACK_WIDTH,
      );
      const rear = { x: rearX, y: roadYAt(rearZ), z: rearZ };
      const front = { x: frontX, y: roadYAt(frontZ), z: frontZ };
      const rearFarWorld = {
        x: rearFar.x, y: roadYAt(rearFar.z), z: rearFar.z,
      };
      return {
        anchor: rear,
        front,
        rearFar: rearFarWorld,
        args: {
          focal,
          vp: { x: W * 0.50, y: H * 0.25 },
          cameraZ: rearZ - cameraGap - currentMotion.cameraDolly,
          anchor: rear,
          cameraAnchor: { x: roadXAt(rearZ) + DRIVE_LAT_START, y: roadYAt(rearZ), z: rearZ },
          front,
          rearFar: rearFarWorld,
          anchorScreen: { x: W * 0.595, y: H * 0.80 },
          contacts: DRIVE_SPRITE_CONTACTS,
          frame: { width: W, height: H },
          seed,
          dt,
          mode: CAMERA_MODE_FOLLOW,
          snapToFit,
        },
      };
    };

    const boundaryStart = advanceMotionTo(430);
    const boundaryMotion = boundaryStart.motion;
    for (const boundaryLat of [DRIVE_LAT_MIN, DRIVE_LAT_MAX]) {
      let boundarySeed = { yaw: -0.12, pitch: 0.18 };
      const boundaryHistory = [];
      for (let frame = 0; frame < 120; frame++) {
        const geometry = makeFrame(
          boundaryMotion, boundaryLat, boundaryLat, boundarySeed, frame === 0,
        );
        const pose = solveDriveCameraPose(geometry.args);
        if (!pose.initialFitApplied) {
          assert.ok(Math.abs(pose.appliedYawStep) <= pose.maxYawStep + 1e-8);
          assert.ok(Math.abs(pose.appliedPitchStep) <= pose.maxPitchStep + 1e-8);
        }
        assert.equal(pose.rateLimitBlocked, false, `boundary ${boundaryLat} ${W}px frame ${frame}: no camera stall`);
        assert.equal(pose.rateLimitEmergency, false, `boundary ${boundaryLat} ${W}px frame ${frame}: no camera emergency`);
        if (frame >= 100) boundaryHistory.push({ yaw: pose.yaw, pitch: pose.pitch });
        boundarySeed = { yaw: pose.yaw, pitch: pose.pitch };
      }
      assert.ok(Math.max(...boundaryHistory.map(p => p.yaw)) - Math.min(...boundaryHistory.map(p => p.yaw)) < 1e-4,
        `camera yaw must settle at boundary ${boundaryLat} (${W}px)`);
      assert.ok(Math.max(...boundaryHistory.map(p => p.pitch)) - Math.min(...boundaryHistory.map(p => p.pitch)) < 1e-4,
        `camera pitch must settle at boundary ${boundaryLat} (${W}px)`);
    }

    const moveFrames = 12;
    const holdFrames = 120;
    const sweepStart = advanceMotionTo(0);
    const driveState = sweepStart.state;
    let driveMotion = sweepStart.motion;
    const sourceRFLength = Math.hypot(
      (DRIVE_SPRITE_CONTACTS.F.u - DRIVE_SPRITE_CONTACTS.R.u) * DRIVE_SPRITE_CONTACTS.width,
      (DRIVE_SPRITE_CONTACTS.F.vBot - DRIVE_SPRITE_CONTACTS.R.vBot) * DRIVE_SPRITE_CONTACTS.height,
    );
    const sourceAngle = Math.atan2(
      (DRIVE_SPRITE_CONTACTS.F.vBot - DRIVE_SPRITE_CONTACTS.R.vBot) * DRIVE_SPRITE_CONTACTS.height,
      (DRIVE_SPRITE_CONTACTS.F.u - DRIVE_SPRITE_CONTACTS.R.u) * DRIVE_SPRITE_CONTACTS.width,
    );
    let startX = null;
    let endX = null;
    let endPose = null;
    const yawHistory = [];
    const pitchHistory = [];
    let seed = { yaw: -0.12, pitch: 0.18 };

    for (let frame = 0; frame < moveFrames + holdFrames; frame++) {
      if (frame > 0) {
        driveMotion = computeDriveMotion(driveState, {
          throttle: 0,
          brake: 0,
          steerLeft: false,
          steerRight: frame < moveFrames,
        }, dt);
      }
      const lat = driveMotion.carLatOff;
      const frontTravelTime = DRIVE_WHEELBASE / Math.max(driveMotion.speedMps, 2.5);
      const frontLat = clamp(
        lat + driveMotion.lateralVelocityMps * frontTravelTime,
        DRIVE_LAT_MIN, DRIVE_LAT_MAX,
      );
      const geometry = makeFrame(driveMotion, lat, frontLat, seed, frame === 0);
      const pose = solveDriveCameraPose(geometry.args);
      if (!pose.initialFitApplied) {
        assert.ok(Math.abs(pose.appliedYawStep) <= pose.maxYawStep + 1e-8);
        assert.ok(Math.abs(pose.appliedPitchStep) <= pose.maxPitchStep + 1e-8);
      }
      assert.equal(pose.initialFitApplied, frame === 0);
      assert.equal(pose.rateLimitBlocked, false, `sweep ${W}px frame ${frame}: camera must not stall`);
      assert.equal(pose.rateLimitEmergency, false, `sweep ${W}px frame ${frame}: no camera emergency`);

      const pR = pose.project(geometry.anchor.x, geometry.anchor.y, geometry.anchor.z);
      const pF = pose.project(geometry.front.x, geometry.front.y, geometry.front.z);
      const spriteWidth = DRIVE_SPRITE_CONTACTS.width *
        Math.hypot(pF.x - pR.x, pF.y - pR.y) / sourceRFLength;
      assert.ok(spriteWidth >= W / 3,
        `frame ${frame}: car width ${spriteWidth.toFixed(1)} must occupy at least one third of ${W}px`);
      const projectedAngle = Math.atan2(pF.y - pR.y, pF.x - pR.x);
      const renderAngle = wrapAngle(projectedAngle - sourceAngle);
      const spriteHeight = spriteWidth * DRIVE_SPRITE_CONTACTS.height / DRIVE_SPRITE_CONTACTS.width;
      const c = Math.cos(renderAngle);
      const s = Math.sin(renderAngle);
      const x0 = -DRIVE_SPRITE_CONTACTS.R.u * spriteWidth;
      const x1 = (1 - DRIVE_SPRITE_CONTACTS.R.u) * spriteWidth;
      const y0 = -DRIVE_SPRITE_CONTACTS.R.vBot * spriteHeight;
      const y1 = (1 - DRIVE_SPRITE_CONTACTS.R.vBot) * spriteHeight;
      const cornerXs = [x0 * c - y0 * s, x1 * c - y0 * s, x0 * c - y1 * s, x1 * c - y1 * s];
      const spriteLeft = pR.x + Math.min(...cornerXs);
      const spriteRight = pR.x + Math.max(...cornerXs);
      assert.ok(spriteLeft >= -2 && spriteRight <= W + 2,
        `frame ${frame}: complete car must remain visible (${spriteLeft.toFixed(1)}..${spriteRight.toFixed(1)})`);
      assert.ok(Math.abs(renderAngle) < 0.24,
        `frame ${frame}: authored car angle should stay within 0.24rad, got ${renderAngle.toFixed(3)}`);

      if (frame === 0) {
        startX = pR.x;
        assert.ok(Math.abs(startX - W * 0.595) <= W * 0.08,
          `initial car must start with the vehicle centred (${W}px): ${startX.toFixed(1)}px`);
      }
      if (frame === moveFrames + holdFrames - 1) {
        endX = pR.x;
        endPose = pose;
      }
      if (frame >= moveFrames + holdFrames - 20) {
        yawHistory.push(pose.yaw);
        pitchHistory.push(pose.pitch);
      }
      seed = { yaw: pose.yaw, pitch: pose.pitch };
    }

    assert.ok(driveMotion.carLatOff > DRIVE_LAT_START + 0.20,
      `real steering input must change world-space lane offset (${W}px): got ${driveMotion.carLatOff.toFixed(2)}`);
    assert.ok(endX - startX > W * 0.01 && endX - startX < W * 0.10,
      `only real steering may move the car; no scripted pan (${W}px): ${(endX - startX).toFixed(1)}px`);
    const roadLeft = endPose.project(
      roadXAt(driveMotion.carZW) - DRIVE_ROAD_HALF_W, roadYAt(driveMotion.carZW), driveMotion.carZW,
    );
    const roadRight = endPose.project(
      roadXAt(driveMotion.carZW) + DRIVE_ROAD_HALF_W, roadYAt(driveMotion.carZW), driveMotion.carZW,
    );
    assert.ok(Math.abs(roadRight.x - roadLeft.x) >= W * 0.75,
      `foreground road must span at least 75% of ${W}px`);
    assert.ok(Math.max(...yawHistory) - Math.min(...yawHistory) < 0.02,
      `camera yaw must settle without rebound (${W}px)`);
    assert.ok(Math.max(...pitchHistory) - Math.min(...pitchHistory) < 0.02,
      `camera pitch must settle without rebound (${W}px)`);
  }
});
