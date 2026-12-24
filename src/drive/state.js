// src/drive/state.js — explicit drive state (no function-attached state)

export function createDriveState() {
  return {
    lastTs: null,
    speedPhase: 0,
    cameraYaw: 0,
    cameraPitch: 0.18,
    driftLatSmooth: 0,
    procPC: 0,
  };
}

// Singleton for the runtime (will be replaced by explicit passing later)
export const driveState = createDriveState();