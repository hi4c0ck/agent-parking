// src/drive/renderer.js — drive renderer (constants and orchestration helpers)

export const DRIVE_RENDER_CONSTS = {
  SEG_LEN: 3,
  DRAW_DIST: 220,
  CAR_GAP_BASE: 6.4,
  NEAR: 2.2,
  FOCAL_MULT: 1.5,
  VP_X: 0.69,
  VP_Y: 0.31,
  SCENE_HORIZON_BASE: 0.31,
  SCENE_HORIZON_WIDE: 0.00,
  CAMERA_ZOOM_MIN: 1.50,
  CAMERA_ZOOM_MAX: 1.70,
  CAMERA_ZOOM_BASE: 1.52,
  CAMERA_ANCHOR_X: 0.43,
  CAMERA_ANCHOR_Y: 0.81,
};

export function computeDriveCameraView(elapsedSeconds, upcomingGrade = 0, upcomingHeading = 0) {
  const t = Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0;
  const grade = Number.isFinite(upcomingGrade) ? upcomingGrade : 0;
  const heading = Number.isFinite(upcomingHeading) ? upcomingHeading : 0;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const turnIntensity = clamp(Math.abs(heading) / 0.07, 0, 1);
  const gradeIntensity = clamp(Math.abs(grade) / 0.14, 0, 1);
  const zoom = clamp(1.52 + 0.11 * turnIntensity + 0.07 * gradeIntensity, 1.50, 1.70);
  const vpX = clamp(0.69 + clamp(heading * 0.45, -0.035, 0.035), 0.64, 0.74);
  const vpY = clamp(0.31 - grade * 0.16 + 0.012 * Math.sin(t * 0.045), 0.27, 0.36);
  return { zoom, vpX, vpY };
}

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