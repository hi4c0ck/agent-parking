// src/shared/math.js
var clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
var easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
var easeInQuad = (t) => t * t;
var smoothstep = (a, b, t) => {
  const x = clamp((t - a) / (b - a), 0, 1);
  return x * x * (3 - 2 * x);
};
var fract = (v) => v - Math.floor(v);
var snap3 = (v) => Math.round(v / 3) * 3;
var lerp = (a, b, t) => a + (b - a) * t;

// src/shared/random.js
var driveRnd = (i, k, procPC) => {
  const x = Math.sin((i + procPC * 0.13) * 127.1 + k * 311.7 + procPC * 5.7) * 43758.5453;
  return x - Math.floor(x);
};

// src/drive/state.js
function createDriveState() {
  return {
    lastTs: null,
    speedPhase: 0,
    cameraYaw: 0,
    cameraPitch: 0.18,
    driftLatSmooth: 0,
    procPC: 0,
    latTarget: 3.55,
    latCurrent: 3.55
  };
}

// src/drive/road.js
var roadYAt = (z) => 2.1 * Math.sin(z * 0.021) + 1.05 * Math.sin(z * 0.047 + 1.7) + 0.45 * Math.sin(z * 0.11 + 0.6);
var roadXAt = (z) => 5 * Math.sin(z * 85e-4 + 0.4) + 2.2 * Math.sin(z * 0.021 + 2.1);
var gradeAt = (z) => Math.atan2(
  roadYAt(z + 2.6) - roadYAt(z - 2.6),
  5.2
);

// src/index.js
var index_default = {};
export {
  clamp,
  createDriveState,
  index_default as default,
  driveRnd,
  easeInQuad,
  easeOutCubic,
  fract,
  gradeAt,
  lerp,
  roadXAt,
  roadYAt,
  smoothstep,
  snap3
};
//# sourceMappingURL=plugin.js.map
