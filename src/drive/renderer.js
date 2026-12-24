// src/drive/renderer.js — drive renderer (constants and orchestration helpers)

export const DRIVE_RENDER_CONSTS = {
  SEG_LEN: 3,
  DRAW_DIST: 220,
  CAR_GAP_BASE: 6.4,
  NEAR: 2.2,
  FOCAL_MULT: 1.5,
  VP_X: 0.72,
  VP_Y: 1 / 3,
  SCENE_HORIZON_BASE: 0.22,
  SCENE_HORIZON_WIDE: 0.02,
  SCENE_HORIZON_MIN: 0.22,
  SCENE_HORIZON_MAX: 0.34,
  CAMERA_FOLLOW_TAU_S: 1.1,
  CAMERA_ANCHOR_X: 0.52,
  CAMERA_ANCHOR_Y: 0.80,
};

export const DRIVE_SCENE_CONFIGS = [
  { palette: 'gold', profileId: 'engine-workspace', sceneIndex: 0 },
  { palette: 'gold', profileId: 'engine-workspace', sceneIndex: 1 },
  { palette: 'gold', profileId: 'engine-workspace', sceneIndex: 2 },
  { palette: 'gold', profileId: 'engine-workspace', sceneIndex: 3 },
  { palette: 'profile', profileId: 'engine-workspace', sceneIndex: 0 },
];

export function createRenderContext(W, H) {
  const aspect = Math.max(1, W / Math.max(1, H));
  const wideT = Math.min(1, Math.max(0, (aspect - 1) / 2));
  const sceneHorizonY = H * (DRIVE_RENDER_CONSTS.SCENE_HORIZON_BASE + DRIVE_RENDER_CONSTS.SCENE_HORIZON_WIDE * wideT);
  const vp = {
    x: W * DRIVE_RENDER_CONSTS.VP_X,
    y: H * DRIVE_RENDER_CONSTS.VP_Y,
  };
  const focal = H * DRIVE_RENDER_CONSTS.FOCAL_MULT;
  return { aspect, wideT, sceneHorizonY, vp, focal };
}