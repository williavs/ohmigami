// Pure-math quaternion orientation helpers for Paper-to-Brass pieces.
// Matches the studio's intrinsic XYZ Euler convention (src/engine/math.ts) and world-space quaternion roll (src/view.ts),
// so "Lay flat" always lays a piece flat on the table even after any number of 90-degree turns.
import { rotPt } from '../engine/math.ts';
import type { V3 } from '../types.ts';

type Quat = [number, number, number, number]; // [x, y, z, w]
type Mat3 = [number, number, number, number, number, number, number, number, number];

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const RIGHT_ANGLE_SNAP_COS = 0.978; // ~12 degrees, matching src/view.ts roll()

function quatMul(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

function quatFromAxisAngle(axis: V3, angleRad: number): Quat {
  const length = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const half = angleRad * 0.5;
  const s = Math.sin(half) / length;
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(half)];
}

/** Intrinsic XYZ Euler (Rx * Ry * Rz) to unit quaternion. */
function quatFromEulerXYZ(rot: V3): Quat {
  const qx = quatFromAxisAngle([1, 0, 0], rot[0] * DEG2RAD);
  const qy = quatFromAxisAngle([0, 1, 0], rot[1] * DEG2RAD);
  const qz = quatFromAxisAngle([0, 0, 1], rot[2] * DEG2RAD);
  return quatMul(quatMul(qx, qy), qz);
}

/** Row-major 3x3 rotation matrix from unit quaternion. */
function mat3FromQuat(q: Quat): Mat3 {
  const [x, y, z, w] = q;
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;
  return [
    1 - 2 * (yy + zz), 2 * (xy - wz),     2 * (xz + wy),
    2 * (xy + wz),     1 - 2 * (xx + zz), 2 * (yz - wx),
    2 * (xz - wy),     2 * (yz + wx),     1 - 2 * (xx + yy),
  ];
}

function snapAngleDeg(deg: number): number {
  let a = ((deg + 180) % 360 + 360) % 360 - 180;
  if (a <= -180 + 1e-6) a = 180;
  const rounded = Math.round(a * 100) / 100;
  const nearestInt = Math.round(rounded);
  if (Math.abs(rounded - nearestInt) < 1e-4) return nearestInt === 0 ? 0 : nearestInt;
  return rounded === 0 ? 0 : rounded;
}

/** Decomposes a rotation matrix into intrinsic XYZ Euler degrees, snapping near right angles. */
function eulerXYZFromQuat(q: Quat): V3 {
  const m = mat3FromQuat(q);
  // Snap to exact right-angle orientation when within ~12 deg (same rule as src/view.ts roll).
  const colsNearAxis = [0, 1, 2].every(col =>
    Math.max(Math.abs(m[col]), Math.abs(m[col + 3]), Math.abs(m[col + 6])) > RIGHT_ANGLE_SNAP_COS,
  );
  if (colsNearAxis) {
    for (let i = 0; i < 9; i++) m[i] = Math.round(m[i]);
  }
  const sy = Math.max(-1, Math.min(1, m[2]));
  const ry = Math.asin(sy);
  let rx: number;
  let rz: number;
  if (Math.abs(sy) < 1 - 1e-6) {
    rx = Math.atan2(-m[5], m[8]);
    rz = Math.atan2(-m[1], m[0]);
  } else {
    rz = 0;
    rx = Math.atan2(m[7], m[4]);
  }
  return [snapAngleDeg(rx * RAD2DEG), snapAngleDeg(ry * RAD2DEG), snapAngleDeg(rz * RAD2DEG)];
}

/** True when the piece's drawn vertical axis (local +Z) lies flat (horizontal) in world space. */
export function isPieceLaidFlat(rot: V3): boolean {
  const upWorld = rotPt(rot, [0, 0, 1]);
  return Math.abs(upWorld[2]) < 0.5;
}

/** Turns a piece by `quarterTurns * 90` degrees around the world vertical Z axis via quaternion multiplication. */
export function turnPiece90(rot: V3, quarterTurns = 1): V3 {
  const q0 = quatFromEulerXYZ(rot);
  const qTurn = quatFromAxisAngle([0, 0, 1], quarterTurns * (Math.PI / 2));
  return eulerXYZFromQuat(quatMul(qTurn, q0));
}

/**
 * Lays a standing piece flat on the table, or stands a flat piece upright again, using world-space quaternion roll.
 * Works after any number of 90-degree turns so a turned piece always lays truly horizontal.
 */
export function toggleLayFlat(rot: V3): V3 {
  const q0 = quatFromEulerXYZ(rot);
  const upWorld = rotPt(rot, [0, 0, 1]);
  if (Math.abs(upWorld[2]) >= 0.5) {
    // Standing -> lay flat around the piece's horizontal baseline (normal x worldZ).
    const normWorld = rotPt(rot, [0, 1, 0]);
    const hLen = Math.hypot(normWorld[1], normWorld[0]);
    const tipAxis: V3 = hLen > 1e-3 ? [normWorld[1] / hLen, -normWorld[0] / hLen, 0] : [1, 0, 0];
    return eulerXYZFromQuat(quatMul(quatFromAxisAngle(tipAxis, Math.PI / 2), q0));
  }
  // Laid flat -> stand upright by rotating upWorld directly back to world +Z.
  const uLen = Math.hypot(upWorld[1], upWorld[0]);
  const standAxis: V3 = uLen > 1e-3 ? [upWorld[1] / uLen, -upWorld[0] / uLen, 0] : [1, 0, 0];
  return eulerXYZFromQuat(quatMul(quatFromAxisAngle(standAxis, Math.PI / 2), q0));
}

/** Free quaternion roll matching src/view.ts roll(): dx spins around world Z, dy tips around the screen-horizontal table axis. */
export function rollPiece(rot: V3, dxDeg: number, dyDeg: number, cameraRightXY: [number, number]): V3 {
  const q0 = quatFromEulerXYZ(rot);
  const [rx, ry] = cameraRightXY;
  const rightAxis: V3 = Math.abs(rx) >= Math.abs(ry)
    ? [Math.sign(rx) || 1, 0, 0]
    : [0, Math.sign(ry) || 1, 0];
  const qSpin = quatFromAxisAngle([0, 0, 1], dxDeg * DEG2RAD);
  const qTip = quatFromAxisAngle(rightAxis, dyDeg * DEG2RAD);
  return eulerXYZFromQuat(quatMul(qSpin, quatMul(qTip, q0)));
}
