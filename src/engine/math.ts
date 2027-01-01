import type { PartMeta, V3 } from '../types.ts';

export type Box6 = PartMeta['box'];
export type Box4 = [number, number, number, number];
export type Mat3 = [number, number, number, number, number, number, number, number, number];

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function dist3(a: V3, b: V3): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export function dot3(u: V3, v: V3): number {
  return u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
}

/** Python half-to-even round to integer. */
export function pyRoundInt(x: number): number {
  const fl = Math.floor(x);
  const frac = x - fl;
  if (frac > 0.5) return fl + 1;
  if (frac < 0.5) return fl;
  return (fl & 1) === 0 ? fl : fl + 1;
}

/** Python half-to-even round to `ndigits` decimal places. */
export function pyRound(x: number, ndigits: number): number {
  const factor = Math.pow(10, ndigits);
  const scaled = x * factor;
  const fl = Math.floor(scaled);
  const frac = scaled - fl;
  let r: number;
  if (Math.abs(frac - 0.5) < 1e-12) {
    r = (fl & 1) === 0 ? fl : fl + 1;
  } else {
    r = Math.round(scaled);
  }
  const out = r / factor;
  return out === 0 ? 0 : out;
}

/** Intrinsic XYZ Euler matrix: Rx(rx) * Ry(ry) * Rz(rz), degrees. */
export function rotMatrix(rot: V3): Mat3 {
  const ax = rot[0] * DEG2RAD;
  const ay = rot[1] * DEG2RAD;
  const az = rot[2] * DEG2RAD;
  const cx = Math.cos(ax), sx = Math.sin(ax);
  const cy = Math.cos(ay), sy = Math.sin(ay);
  const cz = Math.cos(az), sz = Math.sin(az);
  return [
    cy * cz,                    -cy * sz,                   sy,
    cx * sz + sx * sy * cz,     cx * cz - sx * sy * sz,    -sx * cy,
    sx * sz - cx * sy * cz,     sx * cz + cx * sy * sz,     cx * cy,
  ];
}

export function rotPt(rot: V3 | undefined, p: V3): V3 {
  if (!rot || (rot[0] === 0 && rot[1] === 0 && rot[2] === 0)) {
    return [p[0], p[1], p[2]];
  }
  const m = rotMatrix(rot);
  return [
    m[0] * p[0] + m[1] * p[1] + m[2] * p[2],
    m[3] * p[0] + m[4] * p[1] + m[5] * p[2],
    m[6] * p[0] + m[7] * p[1] + m[8] * p[2],
  ];
}

/** Transform world point into local frame of part at (pos, rot). */
export function worldToLocal(pos: V3, rot: V3, p: V3): V3 {
  const dx = p[0] - pos[0];
  const dy = p[1] - pos[1];
  const dz = p[2] - pos[2];
  if (rot[0] === 0 && rot[1] === 0 && rot[2] === 0) {
    return [dx, dy, dz];
  }
  // Inverse of orthogonal matrix is its transpose
  const m = rotMatrix(rot);
  return [
    m[0] * dx + m[3] * dy + m[6] * dz,
    m[1] * dx + m[4] * dy + m[7] * dz,
    m[2] * dx + m[5] * dy + m[8] * dz,
  ];
}

export function placedBox3(pos: V3, rot: V3, localBox: Box6): Box6 {
  const [px, py, pz] = pos;
  if (rot[0] === 0 && rot[1] === 0 && rot[2] === 0) {
    return [
      px + localBox[0], px + localBox[1],
      py + localBox[2], py + localBox[3],
      pz + localBox[4], pz + localBox[5],
    ];
  }
  const m = rotMatrix(rot);
  const xs = [localBox[0], localBox[1]];
  const ys = [localBox[2], localBox[3]];
  const zs = [localBox[4], localBox[5]];
  let x0 = Infinity, x1 = -Infinity;
  let y0 = Infinity, y1 = -Infinity;
  let z0 = Infinity, z1 = -Infinity;
  for (let ix = 0; ix < 2; ix++) {
    for (let iy = 0; iy < 2; iy++) {
      for (let iz = 0; iz < 2; iz++) {
        const lx = xs[ix], ly = ys[iy], lz = zs[iz];
        const wx = px + m[0] * lx + m[1] * ly + m[2] * lz;
        const wy = py + m[3] * lx + m[4] * ly + m[5] * lz;
        const wz = pz + m[6] * lx + m[7] * ly + m[8] * lz;
        if (wx < x0) x0 = wx;
        if (wx > x1) x1 = wx;
        if (wy < y0) y0 = wy;
        if (wy > y1) y1 = wy;
        if (wz < z0) z0 = wz;
        if (wz > z1) z1 = wz;
      }
    }
  }
  return [x0, x1, y0, y1, z0, z1];
}

function snapAngle(deg: number): number {
  // Normalize to (-180, 180]
  let a = ((deg + 180) % 360 + 360) % 360 - 180;
  if (a <= -180 + 1e-9) a = 180;
  const r = Math.round(a);
  if (Math.abs(a - r) < 1e-9) a = r;
  return a === 0 ? 0 : a;
}

/** Turn `rot` about the WORLD Z axis by `quarterTurns` * 90 deg, returning intrinsic XYZ Euler degrees. */
export function turn(rot: V3, quarterTurns: number): V3 {
  const qt = ((quarterTurns % 4) + 4) % 4;
  if (qt === 0) return [snapAngle(rot[0]), snapAngle(rot[1]), snapAngle(rot[2])];
  const m = rotMatrix(rot);
  // Left-multiply by Rz(qt * 90 deg)
  const cz = qt === 0 ? 1 : qt === 2 ? -1 : 0;
  const sz = qt === 1 ? 1 : qt === 3 ? -1 : 0;
  const n0 = cz * m[0] - sz * m[3], n1 = cz * m[1] - sz * m[4], n2 = cz * m[2] - sz * m[5];
  const n3 = sz * m[0] + cz * m[3], n4 = sz * m[1] + cz * m[4], n5 = sz * m[2] + cz * m[5];
  const n6 = m[6],                  n7 = m[7],                  n8 = m[8];

  // Decompose N = Rx(rx) * Ry(ry) * Rz(rz)
  const sy = Math.max(-1, Math.min(1, n2));
  const ry = Math.asin(sy);
  let rx: number, rz: number;
  if (Math.abs(sy) < 1 - 1e-7) {
    rx = Math.atan2(-n5, n8);
    rz = Math.atan2(-n1, n0);
  } else {
    rz = 0;
    rx = Math.atan2(n7, n4);
  }
  return [snapAngle(rx * RAD2DEG), snapAngle(ry * RAD2DEG), snapAngle(rz * RAD2DEG)];
}
