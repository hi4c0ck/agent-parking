// src/drive/state.js — explicit drive state factory (no singleton)

export function createDriveState() {
  return {
    lastTs: null,
    speedPhase: 0,
    cameraYaw: 0,
    cameraPitch: 0.18,
    driftLatSmooth: 0,
    procPC: 0,
    latTarget: 3.55,
    latCurrent: 3.55,
  };
}