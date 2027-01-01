import type { PartMesh, PartMeta, PinLeg, V3 } from '../types.ts';
import type { Box6, Mat3 } from './math.ts';
import { placedBox3, rotMatrix } from './math.ts';

export type PartObb = {
  id: string;
  pos: V3;
  rot: V3;
  matrix: Mat3;
  localBody: Box6;
  worldBody: Box6;
  surface?: { mesh: PartMesh; box: Box6 };                      // the real shape and its whole box, leads included
};

const BODY_BOX_CACHE = new WeakMap<PartMesh, Box6>();

const LEG_EXCLUSION_SCALE = 1.5;
const LEG_EXCLUSION_PAD_MM = 0.15;
const SLAB_EPSILON = 1e-9;
const BOUNDARY_EPSILON_MM = 1e-6;

function pointNearLocalLeg(
  pointX: number,
  pointY: number,
  pointZ: number,
  legs: PinLeg[],
): boolean {
  for (let legIdx = 0; legIdx < legs.length; legIdx++) {
    const leg = legs[legIdx];
    const radius = leg.r * LEG_EXCLUSION_SCALE + LEG_EXCLUSION_PAD_MM;
    const radiusSq = radius * radius;
    const pts = leg.pts;
    for (let segIdx = 0; segIdx < pts.length - 1; segIdx++) {
      const start = pts[segIdx];
      const end = pts[segIdx + 1];
      const segX = end[0] - start[0];
      const segY = end[1] - start[1];
      const segZ = end[2] - start[2];
      const lenSq = segX * segX + segY * segY + segZ * segZ;
      let param = lenSq > 1e-9
        ? ((pointX - start[0]) * segX + (pointY - start[1]) * segY + (pointZ - start[2]) * segZ) / lenSq
        : 0;
      if (param < 0) param = 0;
      else if (param > 1) param = 1;
      const dx = start[0] + param * segX - pointX;
      const dy = start[1] + param * segY - pointY;
      const dz = start[2] + param * segZ - pointZ;
      if (dx * dx + dy * dy + dz * dz <= radiusSq) return true;
    }
  }
  return false;
}

/**
 * Local-frame bounding box of a part's insulating/PCB body without protruding metal legs.
 * When a mesh is available, measures body vertices directly and caches per PartMesh.
 */
export function computeLocalBodyBox(meta: PartMeta, mesh?: PartMesh): Box6 {
  const legs = meta.legs ? Object.values(meta.legs) : [];
  if (legs.length === 0) {
    return [meta.box[0], meta.box[1], meta.box[2], meta.box[3], meta.box[4], meta.box[5]];
  }

  if (mesh) {
    const cached = BODY_BOX_CACHE.get(mesh);
    if (cached) return cached;

    const positions = mesh.pos;
    const vertexCount = (positions.length / 3) | 0;
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    let foundBodyVertex = false;

    for (let idx = 0; idx < vertexCount; idx++) {
      const vx = positions[idx * 3];
      const vy = positions[idx * 3 + 1];
      const vz = positions[idx * 3 + 2];
      if (pointNearLocalLeg(vx, vy, vz, legs)) continue;
      foundBodyVertex = true;
      if (vx < minX) minX = vx;
      if (vx > maxX) maxX = vx;
      if (vy < minY) minY = vy;
      if (vy > maxY) maxY = vy;
      if (vz < minZ) minZ = vz;
      if (vz > maxZ) maxZ = vz;
    }

    const result: Box6 = foundBodyVertex
      ? [minX, maxX, minY, maxY, minZ, maxZ]
      : [meta.box[0], meta.box[1], meta.box[2], meta.box[3], meta.box[4], meta.box[5]];
    BODY_BOX_CACHE.set(mesh, result);
    return result;
  }

  // Fallback without mesh: trim axial Y-leads (e.g. diode) or downward Z-leads.
  let [x0, x1, y0, y1, z0, z1] = meta.box;
  const allAxialY = legs.every(
    leg => leg.pts.length >= 2 && Math.abs(leg.pts[0][2]) < 1e-3 && Math.abs(leg.pts[0][1]) > 3.0,
  );
  if (allAxialY) {
    let innerMinY = Infinity;
    let innerMaxY = -Infinity;
    for (const leg of legs) {
      const innerY = leg.pts[leg.pts.length - 1][1];
      if (innerY < innerMinY) innerMinY = innerY;
      if (innerY > innerMaxY) innerMaxY = innerY;
    }
    if (innerMinY < innerMaxY) {
      y0 = innerMinY;
      y1 = innerMaxY;
    }
  } else {
    const boardLike = meta.exit_style === 'vertical' || meta.actuator_top;
    if (!boardLike && z0 < 0) z0 = 0;
  }
  return [x0, x1, y0, y1, z0, z1];
}

export function makePartObb(
  id: string,
  pos: V3,
  rot: V3,
  meta: PartMeta,
  mesh?: PartMesh,
): PartObb {
  const localBody = computeLocalBodyBox(meta, mesh);
  return {
    id,
    pos,
    rot,
    matrix: rotMatrix(rot),
    localBody,
    worldBody: placedBox3(pos, rot, localBody),
    surface: mesh && { mesh, box: meta.box },
  };
}

/** True when point lies strictly inside obb's local body box expanded by marginMm. */
export function pointInObb(point: V3, obb: PartObb, marginMm: number): boolean {
  const wb = obb.worldBody;
  if (
    point[0] <= wb[0] - marginMm + BOUNDARY_EPSILON_MM ||
    point[0] >= wb[1] + marginMm - BOUNDARY_EPSILON_MM ||
    point[1] <= wb[2] - marginMm + BOUNDARY_EPSILON_MM ||
    point[1] >= wb[3] + marginMm - BOUNDARY_EPSILON_MM ||
    point[2] <= wb[4] - marginMm + BOUNDARY_EPSILON_MM ||
    point[2] >= wb[5] + marginMm - BOUNDARY_EPSILON_MM
  ) {
    return false;
  }
  const dx = point[0] - obb.pos[0];
  const dy = point[1] - obb.pos[1];
  const dz = point[2] - obb.pos[2];
  const m = obb.matrix;
  const lx = m[0] * dx + m[3] * dy + m[6] * dz;
  const ly = m[1] * dx + m[4] * dy + m[7] * dz;
  const lz = m[2] * dx + m[5] * dy + m[8] * dz;
  const lb = obb.localBody;
  return (
    lx > lb[0] - marginMm + BOUNDARY_EPSILON_MM &&
    lx < lb[1] + marginMm - BOUNDARY_EPSILON_MM &&
    ly > lb[2] - marginMm + BOUNDARY_EPSILON_MM &&
    ly < lb[3] + marginMm - BOUNDARY_EPSILON_MM &&
    lz > lb[4] - marginMm + BOUNDARY_EPSILON_MM &&
    lz < lb[5] + marginMm - BOUNDARY_EPSILON_MM
  );
}

/** Exact 3D segment-vs-OBB test using world-AABB fast reject + local-frame slab clipping. */
export function segmentHitsObb(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  obb: PartObb,
  marginMm: number,
): boolean {
  const wb = obb.worldBody;
  const pad = marginMm - BOUNDARY_EPSILON_MM;
  if ((ax < bx ? bx : ax) <= wb[0] - pad || (ax < bx ? ax : bx) >= wb[1] + pad) return false;
  if ((ay < by ? by : ay) <= wb[2] - pad || (ay < by ? ay : by) >= wb[3] + pad) return false;
  if ((az < bz ? bz : az) <= wb[4] - pad || (az < bz ? az : bz) >= wb[5] + pad) return false;

  const px = obb.pos[0], py = obb.pos[1], pz = obb.pos[2];
  const m = obb.matrix;
  const dax = ax - px, day = ay - py, daz = az - pz;
  const dbx = bx - px, dby = by - py, dbz = bz - pz;

  const lax = m[0] * dax + m[3] * day + m[6] * daz;
  const lay = m[1] * dax + m[4] * day + m[7] * daz;
  const laz = m[2] * dax + m[5] * day + m[8] * daz;

  const lbx = m[0] * dbx + m[3] * dby + m[6] * dbz;
  const lby = m[1] * dbx + m[4] * dby + m[7] * dbz;
  const lbz = m[2] * dbx + m[5] * dby + m[8] * dbz;

  const lb = obb.localBody;
  let tMin = 0;
  let tMax = 1;

  // Clip against local X, Y, Z slabs
  const dx = lbx - lax;
  const xLo = lb[0] - pad, xHi = lb[1] + pad;
  if (Math.abs(dx) < SLAB_EPSILON) {
    if (lax <= xLo || lax >= xHi) return false;
  } else {
    let t0 = (xLo - lax) / dx;
    let t1 = (xHi - lax) / dx;
    if (t0 > t1) { const swap = t0; t0 = t1; t1 = swap; }
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    if (tMin >= tMax) return false;
  }

  const dy = lby - lay;
  const yLo = lb[2] - pad, yHi = lb[3] + pad;
  if (Math.abs(dy) < SLAB_EPSILON) {
    if (lay <= yLo || lay >= yHi) return false;
  } else {
    let t0 = (yLo - lay) / dy;
    let t1 = (yHi - lay) / dy;
    if (t0 > t1) { const swap = t0; t0 = t1; t1 = swap; }
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    if (tMin >= tMax) return false;
  }

  const dz = lbz - laz;
  const zLo = lb[4] - pad, zHi = lb[5] + pad;
  if (Math.abs(dz) < SLAB_EPSILON) {
    if (laz <= zLo || laz >= zHi) return false;
  } else {
    let t0 = (zLo - laz) / dz;
    let t1 = (zHi - laz) / dz;
    if (t0 > t1) { const swap = t0; t0 = t1; t1 = swap; }
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    if (tMin >= tMax) return false;
  }

  return tMax > tMin;
}

/**
 * Distance along unit vector `dir` from `origin` to exit `localBox` expanded by `marginMm`.
 * Returns 0 if `origin` is already outside the expanded box.
 */
export function rayExitLocalBox(
  origin: V3,
  dir: V3,
  localBox: Box6,
  marginMm: number,
): number {
  const xLo = localBox[0] - marginMm, xHi = localBox[1] + marginMm;
  const yLo = localBox[2] - marginMm, yHi = localBox[3] + marginMm;
  const zLo = localBox[4] - marginMm, zHi = localBox[5] + marginMm;
  if (
    origin[0] <= xLo || origin[0] >= xHi ||
    origin[1] <= yLo || origin[1] >= yHi ||
    origin[2] <= zLo || origin[2] >= zHi
  ) {
    return 0;
  }
  let exitDist = Infinity;
  const lo = [xLo, yLo, zLo];
  const hi = [xHi, yHi, zHi];
  for (let axis = 0; axis < 3; axis++) {
    const component = dir[axis];
    if (Math.abs(component) < SLAB_EPSILON) continue;
    const plane = component > 0 ? hi[axis] : lo[axis];
    const dist = (plane - origin[axis]) / component;
    if (dist > 0 && dist < exitDist) exitDist = dist;
  }
  return Number.isFinite(exitDist) ? exitDist : 0;
}

/** Scalar minimum 3D distance and closest-point midpoint between segment (a, b) and segment (c, d). */
export function segmentClosest3(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  dx: number, dy: number, dz: number,
): { dist: number; midX: number; midY: number; midZ: number } {
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const vx = dx - cx, vy = dy - cy, vz = dz - cz;
  const wx = ax - cx, wy = ay - cy, wz = az - cz;
  const a = ux * ux + uy * uy + uz * uz;
  const e = vx * vx + vy * vy + vz * vz;
  const f = vx * wx + vy * wy + vz * wz;

  let s = 0, t = 0;
  if (a < 1e-10 && e < 1e-10) {
    s = 0; t = 0;
  } else if (a < 1e-10) {
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = ux * wx + uy * wy + uz * wz;
    if (e < 1e-10) {
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = ux * vx + uy * vy + uz * vz;
      const denom = a * e - b * b;
      s = Math.abs(denom) > 1e-10 ? Math.max(0, Math.min(1, (b * f - c * e) / denom)) : 0;
      t = Math.max(0, Math.min(1, (b * s + f) / e));
      s = Math.max(0, Math.min(1, (b * t - c) / a));
      t = Math.max(0, Math.min(1, (b * s + f) / e));
    }
  }
  const q1x = ax + s * ux, q1y = ay + s * uy, q1z = az + s * uz;
  const q2x = cx + t * vx, q2y = cy + t * vy, q2z = cz + t * vz;
  const ex = q1x - q2x, ey = q1y - q2y, ez = q1z - q2z;
  return {
    dist: Math.sqrt(ex * ex + ey * ey + ez * ez),
    midX: (q1x + q2x) * 0.5,
    midY: (q1y + q2y) * 0.5,
    midZ: (q1z + q2z) * 0.5,
  };
}

/** Scalar zero-allocation minimum 3D distance between segment (a, b) and segment (c, d). */
export function segmentMinDist3(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  dx: number, dy: number, dz: number,
): number {
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const vx = dx - cx, vy = dy - cy, vz = dz - cz;
  const wx = ax - cx, wy = ay - cy, wz = az - cz;
  const a = ux * ux + uy * uy + uz * uz;
  const e = vx * vx + vy * vy + vz * vz;
  const f = vx * wx + vy * wy + vz * wz;

  if (a < 1e-10 && e < 1e-10) {
    return Math.sqrt(wx * wx + wy * wy + wz * wz);
  }
  if (a < 1e-10) {
    const t = Math.max(0, Math.min(1, f / e));
    const ex = cx + t * vx - ax;
    const ey = cy + t * vy - ay;
    const ez = cz + t * vz - az;
    return Math.sqrt(ex * ex + ey * ey + ez * ez);
  }
  const c = ux * wx + uy * wy + uz * wz;
  if (e < 1e-10) {
    const s = Math.max(0, Math.min(1, -c / a));
    const ex = ax + s * ux - cx;
    const ey = ay + s * uy - cy;
    const ez = az + s * uz - cz;
    return Math.sqrt(ex * ex + ey * ey + ez * ez);
  }
  const b = ux * vx + uy * vy + uz * vz;
  const denom = a * e - b * b;
  let s = Math.abs(denom) > 1e-10 ? Math.max(0, Math.min(1, (b * f - c * e) / denom)) : 0;
  let t = Math.max(0, Math.min(1, (b * s + f) / e));
  s = Math.max(0, Math.min(1, (b * t - c) / a));
  t = Math.max(0, Math.min(1, (b * s + f) / e));
  const ex = ax + s * ux - (cx + t * vx);
  const ey = ay + s * uy - (cy + t * vy);
  const ez = az + s * uz - (cz + t * vz);
  return Math.sqrt(ex * ex + ey * ey + ez * ez);
}
