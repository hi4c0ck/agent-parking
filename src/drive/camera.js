// src/drive/camera.js — oriented perspective camera solver with allowable-region limiter
//
// The solver first finds a safe (exact-fit) camera pose that rigidly matches the
// sprite's R–F–RL contact triangle. It then walks from that safe pose toward a
// desired pose (yaw/pitch offsets) and stops at the first texture/road/frame
// incompatibility. RL is a soft constraint weighted by frame visibility.

export function solveDriveCameraPose({
  focal,
  vp,
  cameraZ,
  anchor,          // R: near-side rear wheel, world XYZ
  front,           // F: near-side front wheel, world XYZ
  rearFar,         // RL: far-side rear wheel, world XYZ
  anchorScreen,    // legacy screen coordinate of R, preserves composition
  contacts,        // { width, height, R, F, RL }, normalized UV contacts
  seed = { yaw: -0.12, pitch: 0.18 },

  // Desired camera movement relative to the safe fitted pose.
  desiredYawOffset = 0,
  desiredPitchOffset = 0,

  // Maximum visible rear-far contact mismatch, normalized by projected wheelbase.
  maxRlErrorRatio = 0.055,

  // Canvas bounds allow us to discount errors hidden by framing.
  frame = null,

  near = 2.2,
}) {
  const toSource = (p) => ({
    x: p.u * contacts.width,
    y: p.vBot * contacts.height,
  })

  const sR = toSource(contacts.R)
  const sF = toSource(contacts.F)
  const sRL = toSource(contacts.RL)

  const vSourceRF = { x: sF.x - sR.x, y: sF.y - sR.y }
  const vSourceRRL = { x: sRL.x - sR.x, y: sRL.y - sR.y }

  const sourceRFLength = Math.hypot(vSourceRF.x, vSourceRF.y)
  const sourceRRLLength = Math.hypot(vSourceRRL.x, vSourceRRL.y)

  if (sourceRFLength < 1e-6 || sourceRRLLength < 1e-6) {
    throw new Error("Drive camera: degenerate source contact triangle")
  }

  const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a))
  const sourceRelativeAngle = wrapAngle(
    Math.atan2(vSourceRRL.y, vSourceRRL.x) -
    Math.atan2(vSourceRF.y, vSourceRF.x)
  )
  const sourceLengthRatio = sourceRRLLength / sourceRFLength

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

  const buildPose = (yaw, pitch) => {
    const sy = Math.sin(yaw)
    const cy = Math.cos(yaw)
    const sp = Math.sin(pitch)
    const cp = Math.cos(pitch)

    const qx = (anchorScreen.x - vp.x) / focal
    const qy = (vp.y - anchorScreen.y) / focal
    const dzWorld = anchor.z - cameraZ

    const a11 = cy - qx * sy * cp
    const a12 = qx * sp
    const a21 = sy * sp - qy * sy * cp
    const a22 = cp + qy * sp
    const b1 = dzWorld * (sy + qx * cy * cp)
    const b2 = dzWorld * (qy * cy * cp - cy * sp)
    const det = a11 * a22 - a12 * a21

    if (!Number.isFinite(det) || Math.abs(det) < 1e-8) return null

    const relCameraX = (b1 * a22 - a12 * b2) / det
    const relCameraY = (a11 * b2 - b1 * a21) / det
    const cameraX = anchor.x - relCameraX
    const cameraY = anchor.y - relCameraY

    const cameraDepthAt = (X, Y, Z) => {
      const dx = X - cameraX
      const dy = Y - cameraY
      const dz = Z - cameraZ
      return sy * cp * dx - sp * dy + cy * cp * dz
    }

    const project = (X, Y, Z) => {
      const dx = X - cameraX
      const dy = Y - cameraY
      const dz = Z - cameraZ

      const cameraXCoord = cy * dx - sy * dz
      const cameraYCoord =
        sy * sp * dx + cp * dy + cy * sp * dz
      const cameraZCoord = cameraDepthAt(X, Y, Z)
      const safeDepth = Math.max(cameraZCoord, near)
      const scale = focal / safeDepth

      return {
        x: vp.x + cameraXCoord * scale,
        y: vp.y - cameraYCoord * scale,
        s: scale,
        z: Z,
        cameraDepth: cameraZCoord,
      }
    }

    return {
      yaw,
      pitch,
      camX: cameraX,
      camY: cameraY,
      cameraDepthAt,
      project,
    }
  }

  const pointVisibility = (p) => {
    if (!frame) return 1

    const mx = Math.max(1, frame.width * 0.045)
    const my = Math.max(1, frame.height * 0.045)

    const vx = clamp(
      Math.min(p.x, frame.width - p.x) / mx,
      0,
      1
    )

    const vy = clamp(
      Math.min(p.y, frame.height - p.y) / my,
      0,
      1
    )

    return vx * vy
  }

  const evaluate = (yaw, pitch) => {
    const camera = buildPose(yaw, pitch)
    if (!camera) return null

    const pR = camera.project(anchor.x, anchor.y, anchor.z)
    const pF = camera.project(front.x, front.y, front.z)
    const pRL = camera.project(rearFar.x, rearFar.y, rearFar.z)

    if (
      pR.cameraDepth <= near ||
      pF.cameraDepth <= near ||
      pRL.cameraDepth <= near
    ) return null

    const vRF = { x: pF.x - pR.x, y: pF.y - pR.y }
    const vRRL = { x: pRL.x - pR.x, y: pRL.y - pR.y }
    const lenRF = Math.hypot(vRF.x, vRF.y)
    const lenRRL = Math.hypot(vRRL.x, vRRL.y)

    if (
      !Number.isFinite(lenRF) ||
      !Number.isFinite(lenRRL) ||
      lenRF < 1e-6 ||
      lenRRL < 1e-6
    ) return null

    const projectedRelativeAngle = wrapAngle(
      Math.atan2(vRRL.y, vRRL.x) -
      Math.atan2(vRF.y, vRF.x)
    )

    const angleResidual = wrapAngle(
      projectedRelativeAngle - sourceRelativeAngle
    )
    const ratioResidual = Math.log(
      (lenRRL / lenRF) / sourceLengthRatio
    )

    // Reconstruct where the sprite's RL contact would land after the exact same
    // rigid R->F transform used by drawDriveCar (rotation + uniform scale).
    const sourceAngle = Math.atan2(vSourceRF.y, vSourceRF.x)
    const projectedAngle = Math.atan2(vRF.y, vRF.x)
    const rotation = wrapAngle(projectedAngle - sourceAngle)
    const scale = lenRF / sourceRFLength

    const c = Math.cos(rotation)
    const s = Math.sin(rotation)

    const farDx = vSourceRRL.x * scale
    const farDy = vSourceRRL.y * scale

    const predictedRL = {
      x: pR.x + farDx * c - farDy * s,
      y: pR.y + farDx * s + farDy * c,
    }

    const rlErrorPx = Math.hypot(
      pRL.x - predictedRL.x,
      pRL.y - predictedRL.y
    )

    const rlErrorRatio = rlErrorPx / Math.max(1, lenRF)

    // A mismatch is less important when both versions of RL are outside the
    // visible frame. If only one is clipped, the mismatch remains fully visible.
    const rlVisibility = Math.max(
      pointVisibility(predictedRL),
      pointVisibility(pRL)
    )

    const visibleRlErrorRatio = rlErrorRatio * rlVisibility

    return {
      camera,
      yaw,
      pitch,
      residual: [angleResidual, ratioResidual],
      error: Math.hypot(angleResidual, ratioResidual),
      rlErrorPx,
      rlErrorRatio,
      visibleRlErrorRatio,
    }
  }

  let yaw = Number.isFinite(seed.yaw) ? seed.yaw : -0.12
  let pitch = Number.isFinite(seed.pitch) ? seed.pitch : 0.18
  let best = null

  const MAX_YAW = 0.65
  const MAX_PITCH = 0.55
  const EPS = 1e-4
  const MAX_ITERATIONS = 12

  // Phase 1: Newton solver — find the exact-fit safe pose.
  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
    const current = evaluate(yaw, pitch)
    if (!current) break

    if (!best || current.error < best.error) {
      best = { yaw, pitch, ...current }
    }
    if (current.error < 1e-7) break

    const yawProbe = evaluate(yaw + EPS, pitch)
    const pitchProbe = evaluate(yaw, pitch + EPS)
    if (!yawProbe || !pitchProbe) break

    const j00 = wrapAngle(yawProbe.residual[0] - current.residual[0]) / EPS
    const j10 = (yawProbe.residual[1] - current.residual[1]) / EPS
    const j01 = wrapAngle(pitchProbe.residual[0] - current.residual[0]) / EPS
    const j11 = (pitchProbe.residual[1] - current.residual[1]) / EPS
    const jacobianDet = j00 * j11 - j01 * j10

    if (!Number.isFinite(jacobianDet) || Math.abs(jacobianDet) < 1e-9) {
      break
    }

    const stepYaw = clamp(
      (current.residual[0] * j11 - j01 * current.residual[1]) / jacobianDet,
      -0.18,
      0.18
    )
    const stepPitch = clamp(
      (j00 * current.residual[1] - current.residual[0] * j10) / jacobianDet,
      -0.18,
      0.18
    )

    let accepted = false
    for (const factor of [1, 0.5, 0.25, 0.125, 0.0625]) {
      const nextYaw = clamp(yaw - stepYaw * factor, -MAX_YAW, MAX_YAW)
      const nextPitch = clamp(pitch - stepPitch * factor, -MAX_PITCH, MAX_PITCH)
      const candidate = evaluate(nextYaw, nextPitch)
      if (candidate && candidate.error < current.error) {
        yaw = nextYaw
        pitch = nextPitch
        if (!best || candidate.error < best.error) {
          best = { yaw, pitch, ...candidate }
        }
        accepted = true
        break
      }
    }

    if (!accepted) break
  }

  if (!best) {
    const fallback = buildPose(0, 0)
    if (!fallback) throw new Error("Drive camera: no valid camera pose")
    return { ...fallback, fitError: Infinity, fitOk: false }
  }

  // Phase 2: Allowable-region limiter — walk from safe pose toward desired pose.
  const baseYaw = best.yaw
  const basePitch = best.pitch

  const requestedYaw = clamp(
    baseYaw + desiredYawOffset,
    -MAX_YAW,
    MAX_YAW
  )

  const requestedPitch = clamp(
    basePitch + desiredPitchOffset,
    -MAX_PITCH,
    MAX_PITCH
  )

  // Never make the accepted region smaller than the baseline fit.
  const allowedError = Math.max(
    maxRlErrorRatio,
    best.visibleRlErrorRatio + 0.002
  )

  let finalCandidate = best
  let acceptedFraction = 0
  let rejectedFraction = null

  const STEPS = 12

  for (let i = 1; i <= STEPS; i++) {
    const t = i / STEPS

    const candidateYaw = baseYaw + (requestedYaw - baseYaw) * t
    const candidatePitch = basePitch + (requestedPitch - basePitch) * t

    const candidate = evaluate(candidateYaw, candidatePitch)

    if (
      !candidate ||
      candidate.visibleRlErrorRatio > allowedError
    ) {
      rejectedFraction = t
      break
    }

    finalCandidate = candidate
    acceptedFraction = t
  }

  // Refine the boundary without a heavy optimizer.
  if (rejectedFraction !== null) {
    let lo = acceptedFraction
    let hi = rejectedFraction

    for (let i = 0; i < 7; i++) {
      const t = (lo + hi) * 0.5

      const candidateYaw = baseYaw + (requestedYaw - baseYaw) * t
      const candidatePitch = basePitch + (requestedPitch - basePitch) * t

      const candidate = evaluate(candidateYaw, candidatePitch)

      if (
        candidate &&
        candidate.visibleRlErrorRatio <= allowedError
      ) {
        lo = t
        finalCandidate = candidate
      } else {
        hi = t
      }
    }

    acceptedFraction = lo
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
    requestedPitch,
  }
}
