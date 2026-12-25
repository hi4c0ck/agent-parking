// Scene changes are world-distance events, not timers. Braking, frame-rate
// changes, tab throttling and hidden-pane pauses cannot accelerate/flicker them.
export const DRIVE_SCENE_DISTANCE_M = 720;
export const DRIVE_SCENE_TRANSITION_START = 0.92;

const clamp01 = (value) => Math.max(0, Math.min(1, value));
const smoothstep = (a, b, value) => {
  const t = clamp01((value - a) / (b - a));
  return t * t * (3 - 2 * t);
};

export function getDriveSceneState(worldZ) {
  const z = Number.isFinite(worldZ) ? Math.max(0, worldZ) : 0;
  const sceneClock = z / DRIVE_SCENE_DISTANCE_M;
  const cycle = Math.floor(sceneClock);
  const phase = sceneClock - cycle;
  return {
    cycle,
    phase,
    sceneIndex: cycle % 4,
    nextSceneIndex: (cycle + 1) % 4,
    blend: smoothstep(DRIVE_SCENE_TRANSITION_START, 1, phase),
  };
}
