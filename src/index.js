// src/index.js — plugin entry point (ESM)

export { clamp, easeOutCubic, easeInQuad, smoothstep, fract, snap3, lerp } from './shared/math.js';
export { driveRnd } from './shared/random.js';
export { DRIVE_GOLD, mixHex, hexShade, drivePaletteFor } from './shared/palette.js';
export { createDriveState } from './drive/state.js';
export { roadYAt, roadXAt, gradeAt } from './drive/road.js';
export { solveDriveCameraPose } from './drive/camera.js';
export { computeDriveMotion } from './drive/motion.js';
export { DRIVE_SPRITE_CONTACTS, computeRigidTransform, mapContact } from './drive/car.js';
export { ROAD_OBJECT_SCALE, ROAD_OBJECT_CLEARANCE, ROAD_OBJECT_SHOULDER, ROAD_OBJECT_EVENT_SPACING, ROAD_OBJECT_SPAWN_CHANCE, ROAD_OBJECT_YAW, ROAD_OBJECT_MAX_HEIGHT, shouldSpawnRoadObject, roadsideObjectType, environmentAlpha, objectLat, ROAD_OBJECT_TYPES } from './drive/roadside.js';
export { TUFT_COUNT, PROP_SCALE, createTuftCarGuard, tuftWorldZ } from './drive/scenery.js';
export { DRIVE_RENDER_CONSTS, DRIVE_SCENE_CONFIGS, createRenderContext, computeDriveCameraView } from './drive/renderer.js';
export { createParkingState } from './parking/state.js';
export { seedSlots, slotX } from './parking/layout.js';
export { buildStatusUrl, buildParkUrl, buildUnparkUrl, parseStatusResponse } from './integration/backend-client.js';
export { createPoller, computeBackoff } from './integration/polling.js';
export { createToggleQueue } from './integration/toggle-queue.js';
export { createParkingPaneState, clampScroll, hitTestButton } from './ui/ParkingPane.js';

export default {};