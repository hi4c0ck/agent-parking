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

// src/shared/palette.js
var DRIVE_GOLD = {
  accent: "#D4AF37",
  deep: "#D4AF37",
  ink: "#0F172A",
  slate: "#0F172A",
  cream: "#F8F1E1",
  pale: "#F8F1E1",
  dark: "#070A12"
};
function mixHex(a, b, t) {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const r = Math.round((pa >> 16 & 255) * (1 - t) + (pb >> 16 & 255) * t);
  const g = Math.round((pa >> 8 & 255) * (1 - t) + (pb >> 8 & 255) * t);
  const bl = Math.round((pa & 255) * (1 - t) + (pb & 255) * t);
  return "#" + ((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1);
}
function hexShade(hex, f) {
  const p = parseInt(hex.slice(1), 16);
  const r = Math.min(255, Math.round((p >> 16 & 255) * f));
  const g = Math.min(255, Math.round((p >> 8 & 255) * f));
  const b = Math.min(255, Math.round((p & 255) * f));
  return "#" + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
}
function drivePaletteFor(mode, profileId, paintForFn) {
  if (mode === "gold") return { ...DRIVE_GOLD };
  const base = paintForFn && paintForFn(profileId || "default") || "#D4AF37";
  const ink = mixHex("#05070c", base, 0.3);
  return {
    accent: hexShade(base, 1.18),
    deep: hexShade(base, 1.18),
    ink,
    slate: ink,
    cream: mixHex(base, "#ffffff", 0.92),
    pale: mixHex(base, "#ffffff", 0.92),
    dark: mixHex("#030406", base, 0.16)
  };
}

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

// src/drive/camera.js
function solveDriveCameraPose({
  focal,
  vp,
  cameraZ,
  anchor,
  // R: near-side rear wheel, world XYZ
  front,
  // F: near-side front wheel, world XYZ
  rearFar,
  // RL: far-side rear wheel, world XYZ
  anchorScreen,
  // legacy screen coordinate of R, preserves composition
  contacts,
  // { width, height, R, F, RL }, normalized UV contacts
  seed = { yaw: -0.12, pitch: 0.18 },
  // Desired camera movement relative to the safe fitted pose.
  desiredYawOffset = 0,
  desiredPitchOffset = 0,
  // Maximum visible rear-far contact mismatch, normalized by projected wheelbase.
  maxRlErrorRatio = 0.055,
  // Canvas bounds allow us to discount errors hidden by framing.
  frame = null,
  near = 2.2
}) {
  const toSource = (p) => ({
    x: p.u * contacts.width,
    y: p.vBot * contacts.height
  });
  const sR = toSource(contacts.R);
  const sF = toSource(contacts.F);
  const sRL = toSource(contacts.RL);
  const vSourceRF = { x: sF.x - sR.x, y: sF.y - sR.y };
  const vSourceRRL = { x: sRL.x - sR.x, y: sRL.y - sR.y };
  const sourceRFLength = Math.hypot(vSourceRF.x, vSourceRF.y);
  const sourceRRLLength = Math.hypot(vSourceRRL.x, vSourceRRL.y);
  if (sourceRFLength < 1e-6 || sourceRRLLength < 1e-6) {
    throw new Error("Drive camera: degenerate source contact triangle");
  }
  const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const sourceRelativeAngle = wrapAngle(
    Math.atan2(vSourceRRL.y, vSourceRRL.x) - Math.atan2(vSourceRF.y, vSourceRF.x)
  );
  const sourceLengthRatio = sourceRRLLength / sourceRFLength;
  const clamp2 = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const buildPose = (yaw2, pitch2) => {
    const sy = Math.sin(yaw2);
    const cy = Math.cos(yaw2);
    const sp = Math.sin(pitch2);
    const cp = Math.cos(pitch2);
    const qx = (anchorScreen.x - vp.x) / focal;
    const qy = (vp.y - anchorScreen.y) / focal;
    const dzWorld = anchor.z - cameraZ;
    const a11 = cy - qx * sy * cp;
    const a12 = qx * sp;
    const a21 = sy * sp - qy * sy * cp;
    const a22 = cp + qy * sp;
    const b1 = dzWorld * (sy + qx * cy * cp);
    const b2 = dzWorld * (qy * cy * cp - cy * sp);
    const det = a11 * a22 - a12 * a21;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-8) return null;
    const relCameraX = (b1 * a22 - a12 * b2) / det;
    const relCameraY = (a11 * b2 - b1 * a21) / det;
    const cameraX = anchor.x - relCameraX;
    const cameraY = anchor.y - relCameraY;
    const cameraDepthAt = (X, Y, Z) => {
      const dx = X - cameraX;
      const dy = Y - cameraY;
      const dz = Z - cameraZ;
      return sy * cp * dx - sp * dy + cy * cp * dz;
    };
    const project = (X, Y, Z) => {
      const dx = X - cameraX;
      const dy = Y - cameraY;
      const dz = Z - cameraZ;
      const cameraXCoord = cy * dx - sy * dz;
      const cameraYCoord = sy * sp * dx + cp * dy + cy * sp * dz;
      const cameraZCoord = cameraDepthAt(X, Y, Z);
      const safeDepth = Math.max(cameraZCoord, near);
      const scale = focal / safeDepth;
      return {
        x: vp.x + cameraXCoord * scale,
        y: vp.y - cameraYCoord * scale,
        s: scale,
        z: Z,
        cameraDepth: cameraZCoord
      };
    };
    return {
      yaw: yaw2,
      pitch: pitch2,
      camX: cameraX,
      camY: cameraY,
      cameraDepthAt,
      project
    };
  };
  const pointVisibility = (p) => {
    if (!frame) return 1;
    const mx = Math.max(1, frame.width * 0.045);
    const my = Math.max(1, frame.height * 0.045);
    const vx = clamp2(
      Math.min(p.x, frame.width - p.x) / mx,
      0,
      1
    );
    const vy = clamp2(
      Math.min(p.y, frame.height - p.y) / my,
      0,
      1
    );
    return vx * vy;
  };
  const evaluate = (yaw2, pitch2) => {
    const camera = buildPose(yaw2, pitch2);
    if (!camera) return null;
    const pR = camera.project(anchor.x, anchor.y, anchor.z);
    const pF = camera.project(front.x, front.y, front.z);
    const pRL = camera.project(rearFar.x, rearFar.y, rearFar.z);
    if (pR.cameraDepth <= near || pF.cameraDepth <= near || pRL.cameraDepth <= near) return null;
    const vRF = { x: pF.x - pR.x, y: pF.y - pR.y };
    const vRRL = { x: pRL.x - pR.x, y: pRL.y - pR.y };
    const lenRF = Math.hypot(vRF.x, vRF.y);
    const lenRRL = Math.hypot(vRRL.x, vRRL.y);
    if (!Number.isFinite(lenRF) || !Number.isFinite(lenRRL) || lenRF < 1e-6 || lenRRL < 1e-6) return null;
    const projectedRelativeAngle = wrapAngle(
      Math.atan2(vRRL.y, vRRL.x) - Math.atan2(vRF.y, vRF.x)
    );
    const angleResidual = wrapAngle(
      projectedRelativeAngle - sourceRelativeAngle
    );
    const ratioResidual = Math.log(
      lenRRL / lenRF / sourceLengthRatio
    );
    const sourceAngle = Math.atan2(vSourceRF.y, vSourceRF.x);
    const projectedAngle = Math.atan2(vRF.y, vRF.x);
    const rotation = wrapAngle(projectedAngle - sourceAngle);
    const scale = lenRF / sourceRFLength;
    const c = Math.cos(rotation);
    const s = Math.sin(rotation);
    const farDx = vSourceRRL.x * scale;
    const farDy = vSourceRRL.y * scale;
    const predictedRL = {
      x: pR.x + farDx * c - farDy * s,
      y: pR.y + farDx * s + farDy * c
    };
    const rlErrorPx = Math.hypot(
      pRL.x - predictedRL.x,
      pRL.y - predictedRL.y
    );
    const rlErrorRatio = rlErrorPx / Math.max(1, lenRF);
    const rlVisibility = Math.max(
      pointVisibility(predictedRL),
      pointVisibility(pRL)
    );
    const visibleRlErrorRatio = rlErrorRatio * rlVisibility;
    return {
      camera,
      yaw: yaw2,
      pitch: pitch2,
      residual: [angleResidual, ratioResidual],
      error: Math.hypot(angleResidual, ratioResidual),
      rlErrorPx,
      rlErrorRatio,
      visibleRlErrorRatio
    };
  };
  let yaw = Number.isFinite(seed.yaw) ? seed.yaw : -0.12;
  let pitch = Number.isFinite(seed.pitch) ? seed.pitch : 0.18;
  let best = null;
  const MAX_YAW = 0.65;
  const MAX_PITCH = 0.55;
  const EPS = 1e-4;
  const MAX_ITERATIONS = 12;
  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
    const current = evaluate(yaw, pitch);
    if (!current) break;
    if (!best || current.error < best.error) {
      best = { yaw, pitch, ...current };
    }
    if (current.error < 1e-7) break;
    const yawProbe = evaluate(yaw + EPS, pitch);
    const pitchProbe = evaluate(yaw, pitch + EPS);
    if (!yawProbe || !pitchProbe) break;
    const j00 = wrapAngle(yawProbe.residual[0] - current.residual[0]) / EPS;
    const j10 = (yawProbe.residual[1] - current.residual[1]) / EPS;
    const j01 = wrapAngle(pitchProbe.residual[0] - current.residual[0]) / EPS;
    const j11 = (pitchProbe.residual[1] - current.residual[1]) / EPS;
    const jacobianDet = j00 * j11 - j01 * j10;
    if (!Number.isFinite(jacobianDet) || Math.abs(jacobianDet) < 1e-9) {
      break;
    }
    const stepYaw = clamp2(
      (current.residual[0] * j11 - j01 * current.residual[1]) / jacobianDet,
      -0.18,
      0.18
    );
    const stepPitch = clamp2(
      (j00 * current.residual[1] - current.residual[0] * j10) / jacobianDet,
      -0.18,
      0.18
    );
    let accepted = false;
    for (const factor of [1, 0.5, 0.25, 0.125, 0.0625]) {
      const nextYaw = clamp2(yaw - stepYaw * factor, -MAX_YAW, MAX_YAW);
      const nextPitch = clamp2(pitch - stepPitch * factor, -MAX_PITCH, MAX_PITCH);
      const candidate = evaluate(nextYaw, nextPitch);
      if (candidate && candidate.error < current.error) {
        yaw = nextYaw;
        pitch = nextPitch;
        if (!best || candidate.error < best.error) {
          best = { yaw, pitch, ...candidate };
        }
        accepted = true;
        break;
      }
    }
    if (!accepted) break;
  }
  if (!best) {
    const fallback = buildPose(0, 0);
    if (!fallback) throw new Error("Drive camera: no valid camera pose");
    return { ...fallback, fitError: Infinity, fitOk: false };
  }
  const baseYaw = best.yaw;
  const basePitch = best.pitch;
  const requestedYaw = clamp2(
    baseYaw + desiredYawOffset,
    -MAX_YAW,
    MAX_YAW
  );
  const requestedPitch = clamp2(
    basePitch + desiredPitchOffset,
    -MAX_PITCH,
    MAX_PITCH
  );
  const allowedError = Math.max(
    maxRlErrorRatio,
    best.visibleRlErrorRatio + 2e-3
  );
  let finalCandidate = best;
  let acceptedFraction = 0;
  let rejectedFraction = null;
  const STEPS = 12;
  for (let i = 1; i <= STEPS; i++) {
    const t = i / STEPS;
    const candidateYaw = baseYaw + (requestedYaw - baseYaw) * t;
    const candidatePitch = basePitch + (requestedPitch - basePitch) * t;
    const candidate = evaluate(candidateYaw, candidatePitch);
    if (!candidate || candidate.visibleRlErrorRatio > allowedError) {
      rejectedFraction = t;
      break;
    }
    finalCandidate = candidate;
    acceptedFraction = t;
  }
  if (rejectedFraction !== null) {
    let lo = acceptedFraction;
    let hi = rejectedFraction;
    for (let i = 0; i < 7; i++) {
      const t = (lo + hi) * 0.5;
      const candidateYaw = baseYaw + (requestedYaw - baseYaw) * t;
      const candidatePitch = basePitch + (requestedPitch - basePitch) * t;
      const candidate = evaluate(candidateYaw, candidatePitch);
      if (candidate && candidate.visibleRlErrorRatio <= allowedError) {
        lo = t;
        finalCandidate = candidate;
      } else {
        hi = t;
      }
    }
    acceptedFraction = lo;
  }
  return {
    ...finalCandidate.camera,
    yaw: finalCandidate.yaw,
    pitch: finalCandidate.pitch,
    fitError: finalCandidate.error,
    fitOk: finalCandidate.visibleRlErrorRatio <= allowedError,
    rlErrorPx: finalCandidate.rlErrorPx,
    rlErrorRatio: finalCandidate.rlErrorRatio,
    visibleRlErrorRatio: finalCandidate.visibleRlErrorRatio,
    allowedRlErrorRatio: allowedError,
    acceptedFraction,
    requestedYaw,
    requestedPitch
  };
}

// src/drive/motion.js
function computeDriveMotion(state, params) {
  const { el, tNow, aspect } = params;
  const nowTs = tNow;
  const dtDrive = state.lastTs ? clamp((nowTs - state.lastTs) / 1e3, 0, 0.1) : 0;
  state.lastTs = nowTs;
  const baseCarGap = 12 / aspect;
  const surgePh = el % 11;
  const surge = surgePh < 1.8 ? Math.sin(surgePh / 1.8 * Math.PI) : 0;
  const baseSpeedN = clamp(
    1.15 + 0.3 * Math.sin(el * 0.31) + 0.6 * surge,
    0.6,
    2.1
  );
  const previousPhase = Number.isFinite(state.speedPhase) ? state.speedPhase : 0;
  const previousCamZ = previousPhase * 6.5;
  const speedGradeN = clamp(
    gradeAt(previousCamZ + baseCarGap) / 0.14,
    -1,
    1
  );
  const speedN = clamp(
    baseSpeedN * (1 - 0.22 * speedGradeN),
    0.45,
    2.4
  );
  state.speedPhase = previousPhase + speedN * dtDrive;
  const speedPhase = state.speedPhase;
  const camZ = speedPhase * 6.5;
  const roadGradeRad = gradeAt(camZ + baseCarGap);
  const roadGradeN = clamp(roadGradeRad / 0.14, -1, 1);
  const carGap = baseCarGap * (1 - 0.18 * roadGradeN);
  const carZ = camZ + carGap;
  return {
    speedPhase,
    camZ,
    carZ,
    carGap,
    roadGradeRad,
    roadGradeN,
    dtDrive,
    speedN,
    baseCarGap
  };
}

// src/drive/car.js
var DRIVE_SPRITE_CONTACTS = {
  width: 512,
  height: 288,
  RL: { u: 0.135, vBot: 0.855 },
  R: { u: 0.595, vBot: 0.915 },
  F: { u: 0.855, vBot: 0.53 }
};
function computeRigidTransform(srcR, srcF, srcRL, gRearPx, gRear, gFrontPx, gFront, carW, sprWidth, sprHeight) {
  const srcDx = srcF.x - srcR.x;
  const srcDy = srcF.y - srcR.y;
  const srcLen = Math.hypot(srcDx, srcDy);
  const dstDx = gFrontPx - gRearPx;
  const dstDy = gFront - gRear;
  const dstLen = Math.hypot(dstDx, dstDy);
  const validAxis = Number.isFinite(dstDx) && Number.isFinite(dstDy) && dstDx > 1 && dstLen > 1 && srcLen > 1;
  const spriteScale = validAxis ? dstLen / srcLen : carW / sprWidth;
  const drawW = sprWidth * spriteScale;
  const drawH = sprHeight * spriteScale;
  const sourceAngle = Math.atan2(srcDy, srcDx);
  const targetAngle = validAxis ? Math.atan2(dstDy, dstDx) : sourceAngle;
  const rot = Math.atan2(Math.sin(targetAngle - sourceAngle), Math.cos(targetAngle - sourceAngle));
  const px = validAxis ? gRearPx : 0;
  const py = gRear;
  return { spriteScale, rot, px, py, drawW, drawH, validAxis, srcLen, dstLen };
}
function mapContact(pt, srcR, spriteScale, rot, px, py) {
  const cA = Math.cos(rot);
  const sA = Math.sin(rot);
  const dx = (pt.x - srcR.x) * spriteScale;
  const dy = (pt.y - srcR.y) * spriteScale;
  return {
    x: px + dx * cA - dy * sA,
    y: py + dx * sA + dy * cA
  };
}

// src/drive/roadside.js
var ROAD_OBJECT_SCALE = {
  gas: 4.6,
  motel: 4.7,
  truck: 5.7,
  parking: 4.3
};
var ROAD_OBJECT_TYPES = ["gas", "motel", "truck", "parking"];
var ROAD_OBJECT_CLEARANCE = 1.65;
var ROAD_OBJECT_SHOULDER = {
  gas: 2.25,
  motel: 2.45,
  truck: 1.65,
  parking: 1.75
};
var ROAD_OBJECT_EVENT_SPACING = 128;
var ROAD_OBJECT_SPAWN_CHANCE = 0.45;
var ROAD_OBJECT_YAW = { gas: 0.62, motel: 0.42, truck: 0.12, parking: 0 };
var ROAD_OBJECT_MAX_HEIGHT = { gas: 0.4, motel: 0.36, truck: 0.25, parking: 0.28 };
var STREAM_MAX_REL = 108;
var STREAM_FADE_IN = 18;
var STREAM_NEAR_FADE = 1;
var NEAR = 2.2;
function objectLat(roadHalfW, i, rng, type = "gas") {
  const shoulder = ROAD_OBJECT_SHOULDER[type] ?? ROAD_OBJECT_CLEARANCE;
  return roadHalfW + shoulder + rng(i, 93) * 0.4;
}
function shouldSpawnRoadObject(cell, rng) {
  return rng(cell, 91) < ROAD_OBJECT_SPAWN_CHANCE;
}
function roadsideObjectType(cell, rng) {
  const index = Math.floor(rng(cell, 92) * ROAD_OBJECT_TYPES.length);
  return ROAD_OBJECT_TYPES[index];
}
function environmentAlpha(rel, depth) {
  return Math.max(0, Math.min(1, (STREAM_MAX_REL - rel) / STREAM_FADE_IN)) * Math.max(0, Math.min(1, (depth - NEAR) / STREAM_NEAR_FADE));
}

// src/drive/scenery.js
var TUFT_COUNT = 12;
var TUFT_STREAM_SPAN = 120;
var TUFT_MIN_REL = -12;
var PROP_SCALE = {
  grass: 0.45,
  bush: 0.75,
  stone: 0.65,
  sign: 1.15,
  conifer: 1.7
};
function tuftWorldZ(i, nTufts, camZ) {
  const rel = i / nTufts * TUFT_STREAM_SPAN + TUFT_MIN_REL;
  return camZ + rel;
}
function createTuftCarGuard(carX, carZ, carWidth) {
  return {
    carX,
    carZ,
    carWidth,
    isInGuardZone: (tuftX, tuftZ) => {
      const dx = Math.abs(tuftX - carX);
      const dz = Math.abs(tuftZ - carZ);
      return dx < carWidth * 0.6 && dz < 8;
    }
  };
}

// src/drive/renderer.js
var DRIVE_RENDER_CONSTS = {
  SEG_LEN: 3,
  DRAW_DIST: 220,
  CAR_GAP_BASE: 6.4,
  NEAR: 2.2,
  FOCAL_MULT: 1.5,
  VP_X: 0.69,
  VP_Y: 0.31,
  SCENE_HORIZON_BASE: 0.31,
  SCENE_HORIZON_WIDE: 0,
  CAMERA_ZOOM_MIN: 1.5,
  CAMERA_ZOOM_MAX: 1.7,
  CAMERA_ZOOM_BASE: 1.52,
  CAMERA_ANCHOR_X: 0.43,
  CAMERA_ANCHOR_Y: 0.81
};
function computeDriveCameraView(elapsedSeconds, upcomingGrade = 0, upcomingHeading = 0) {
  const t = Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0;
  const grade = Number.isFinite(upcomingGrade) ? upcomingGrade : 0;
  const heading = Number.isFinite(upcomingHeading) ? upcomingHeading : 0;
  const clamp2 = (value, min, max) => Math.max(min, Math.min(max, value));
  const turnIntensity = clamp2(Math.abs(heading) / 0.07, 0, 1);
  const gradeIntensity = clamp2(Math.abs(grade) / 0.14, 0, 1);
  const zoom = clamp2(1.52 + 0.11 * turnIntensity + 0.07 * gradeIntensity, 1.5, 1.7);
  const vpX = clamp2(0.69 + clamp2(heading * 0.45, -0.035, 0.035), 0.64, 0.74);
  const vpY = clamp2(0.31 - grade * 0.16 + 0.012 * Math.sin(t * 0.045), 0.27, 0.36);
  return { zoom, vpX, vpY };
}
var DRIVE_SCENE_CONFIGS = [
  { palette: "gold", profileId: "engine-workspace", sceneIndex: 0 },
  { palette: "gold", profileId: "engine-workspace", sceneIndex: 1 },
  { palette: "gold", profileId: "engine-workspace", sceneIndex: 2 },
  { palette: "gold", profileId: "engine-workspace", sceneIndex: 3 },
  { palette: "profile", profileId: "engine-workspace", sceneIndex: 0 }
];
function createRenderContext(W, H) {
  const aspect = Math.max(1, W / Math.max(1, H));
  const wideT = Math.min(1, Math.max(0, (aspect - 1) / 2));
  const sceneHorizonY = H * (DRIVE_RENDER_CONSTS.SCENE_HORIZON_BASE + DRIVE_RENDER_CONSTS.SCENE_HORIZON_WIDE * wideT);
  const vp = {
    x: W * DRIVE_RENDER_CONSTS.VP_X,
    y: H * DRIVE_RENDER_CONSTS.VP_Y
  };
  const focal = H * DRIVE_RENDER_CONSTS.FOCAL_MULT;
  return { aspect, wideT, sceneHorizonY, vp, focal };
}

// src/parking/state.js
function createParkingState() {
  return {
    slots: [],
    scrollX: 0,
    anims: /* @__PURE__ */ new Map(),
    zoo: { on: true, seq: 3, spawnIn: 0, active: null },
    popup: null,
    falls: /* @__PURE__ */ new Map()
  };
}

// src/parking/layout.js
function seedSlots() {
  const t = Math.floor(Date.now() / 1e3);
  const mk = (id, state, autoStart, idleSec) => ({
    id,
    state,
    autoStart,
    lastActive: t - idleSec,
    memMB: 0
  });
  return [
    mk("engine-workspace", "parked", false, 3600),
    mk("default", "served", true, 0),
    mk("nmark", "parked", false, 7200)
  ];
}
function slotX(slotIndex, slotWidth = 120) {
  return slotIndex * slotWidth;
}

// src/integration/backend-client.js
function buildStatusUrl(baseUrl, profileId) {
  return `${baseUrl}/status?profile=${encodeURIComponent(profileId)}`;
}
function buildParkUrl(baseUrl, profileId) {
  return `${baseUrl}/park?profile=${encodeURIComponent(profileId)}`;
}
function buildUnparkUrl(baseUrl, profileId) {
  return `${baseUrl}/unpark?profile=${encodeURIComponent(profileId)}`;
}
function parseStatusResponse(data) {
  if (!data || typeof data !== "object") return null;
  return {
    rssMB: data.rssMB || 0,
    privateMB: data.privateMB || 0,
    profiles: data.profiles || {},
    fleet: data.fleet || {}
  };
}

// src/integration/polling.js
function createPoller(intervalMs, callback) {
  let timer = null;
  let running = false;
  return {
    start() {
      if (running) return;
      running = true;
      timer = setInterval(callback, intervalMs);
    },
    stop() {
      if (!running) return;
      running = false;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
    isRunning() {
      return running;
    }
  };
}
function computeBackoff(attempt, baseMs = 1e3, maxMs = 3e4) {
  return Math.min(baseMs * Math.pow(2, attempt), maxMs);
}

// src/integration/toggle-queue.js
function createToggleQueue() {
  const queue = [];
  return {
    enqueue(item) {
      queue.push(item);
    },
    dequeue() {
      return queue.shift() || null;
    },
    peek() {
      return queue[0] || null;
    },
    size() {
      return queue.length;
    },
    clear() {
      queue.length = 0;
    },
    isEmpty() {
      return queue.length === 0;
    }
  };
}

// src/ui/ParkingPane.js
function createParkingPaneState() {
  return {
    scrollX: 0,
    hoverBtn: null,
    popup: null,
    tip: null,
    selectedSlot: null
  };
}
function clampScroll(scrollX, maxScroll) {
  return Math.max(0, Math.min(scrollX, maxScroll));
}
function hitTestButton(buttons, x, y) {
  for (const btn of buttons) {
    if (x >= btn.x && x <= btn.x + btn.w && y >= btn.y && y <= btn.y + btn.h) {
      return btn;
    }
  }
  return null;
}

// src/index.js
var index_default = {};
export {
  DRIVE_GOLD,
  DRIVE_RENDER_CONSTS,
  DRIVE_SCENE_CONFIGS,
  DRIVE_SPRITE_CONTACTS,
  PROP_SCALE,
  ROAD_OBJECT_CLEARANCE,
  ROAD_OBJECT_EVENT_SPACING,
  ROAD_OBJECT_MAX_HEIGHT,
  ROAD_OBJECT_SCALE,
  ROAD_OBJECT_SHOULDER,
  ROAD_OBJECT_SPAWN_CHANCE,
  ROAD_OBJECT_TYPES,
  ROAD_OBJECT_YAW,
  TUFT_COUNT,
  buildParkUrl,
  buildStatusUrl,
  buildUnparkUrl,
  clamp,
  clampScroll,
  computeBackoff,
  computeDriveCameraView,
  computeDriveMotion,
  computeRigidTransform,
  createDriveState,
  createParkingPaneState,
  createParkingState,
  createPoller,
  createRenderContext,
  createToggleQueue,
  createTuftCarGuard,
  index_default as default,
  drivePaletteFor,
  driveRnd,
  easeInQuad,
  easeOutCubic,
  environmentAlpha,
  fract,
  gradeAt,
  hexShade,
  hitTestButton,
  lerp,
  mapContact,
  mixHex,
  objectLat,
  parseStatusResponse,
  roadXAt,
  roadYAt,
  roadsideObjectType,
  seedSlots,
  shouldSpawnRoadObject,
  slotX,
  smoothstep,
  snap3,
  solveDriveCameraPose,
  tuftWorldZ
};
//# sourceMappingURL=plugin.js.map
