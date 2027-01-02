import type { PartMesh, V3 } from '../types.ts';
import type { Box6 } from './math.ts';
import { rotMatrix } from './math.ts';
import { segMinDist } from './routing.ts';

interface BVHNode {
  x0: number; x1: number;
  y0: number; y1: number;
  z0: number; z1: number;
  left: number;   // child index (>=0) or -1 if leaf
  right: number;
  start: number;  // triangle list start (leaf)
  count: number;  // triangle count (leaf)
}

interface MeshAccel {
  pos: Float32Array;
  idx: Uint32Array;
  triOrder: Int32Array;
  nodes: BVHNode[];
}

const ACCEL_CACHE = new WeakMap<PartMesh, MeshAccel>();

export function warmMeshBvh(mesh: PartMesh): void {
  buildBVH(mesh);
}

function buildBVH(mesh: PartMesh): MeshAccel {
  const cached = ACCEL_CACHE.get(mesh);
  if (cached) return cached;

  const { pos, idx } = mesh;
  const nTris = (idx.length / 3) | 0;
  const triOrder = new Int32Array(nTris);
  const tBox = new Float32Array(nTris * 6);
  const tCent = new Float32Array(nTris * 3);

  for (let t = 0; t < nTris; t++) {
    triOrder[t] = t;
    const i0 = idx[t * 3] * 3, i1 = idx[t * 3 + 1] * 3, i2 = idx[t * 3 + 2] * 3;
    const ax = pos[i0], ay = pos[i0 + 1], az = pos[i0 + 2];
    const bx = pos[i1], by = pos[i1 + 1], bz = pos[i1 + 2];
    const cx = pos[i2], cy = pos[i2 + 1], cz = pos[i2 + 2];
    const b6 = t * 6;
    tBox[b6]     = Math.min(ax, bx, cx);
    tBox[b6 + 1] = Math.max(ax, bx, cx);
    tBox[b6 + 2] = Math.min(ay, by, cy);
    tBox[b6 + 3] = Math.max(ay, by, cy);
    tBox[b6 + 4] = Math.min(az, bz, cz);
    tBox[b6 + 5] = Math.max(az, bz, cz);
    const c3 = t * 3;
    tCent[c3]     = (ax + bx + cx) * (1 / 3);
    tCent[c3 + 1] = (ay + by + cy) * (1 / 3);
    tCent[c3 + 2] = (az + bz + cz) * (1 / 3);
  }

  const nodes: BVHNode[] = [];

  function build(start: number, count: number): number {
    let x0 = Infinity, x1 = -Infinity;
    let y0 = Infinity, y1 = -Infinity;
    let z0 = Infinity, z1 = -Infinity;
    for (let i = start; i < start + count; i++) {
      const b6 = triOrder[i] * 6;
      if (tBox[b6] < x0) x0 = tBox[b6];
      if (tBox[b6 + 1] > x1) x1 = tBox[b6 + 1];
      if (tBox[b6 + 2] < y0) y0 = tBox[b6 + 2];
      if (tBox[b6 + 3] > y1) y1 = tBox[b6 + 3];
      if (tBox[b6 + 4] < z0) z0 = tBox[b6 + 4];
      if (tBox[b6 + 5] > z1) z1 = tBox[b6 + 5];
    }

    const nodeIdx = nodes.length;
    nodes.push({ x0, x1, y0, y1, z0, z1, left: -1, right: -1, start, count });

    if (count <= 8) return nodeIdx;

    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    const axis = dx >= dy && dx >= dz ? 0 : dy >= dz ? 1 : 2;
    const midVal = axis === 0 ? (x0 + x1) * 0.5 : axis === 1 ? (y0 + y1) * 0.5 : (z0 + z1) * 0.5;

    // Partition in-place around midpoint
    let i = start, j = start + count - 1;
    while (i <= j) {
      if (tCent[triOrder[i] * 3 + axis] < midVal) {
        i++;
      } else {
        const tmp = triOrder[i];
        triOrder[i] = triOrder[j];
        triOrder[j] = tmp;
        j--;
      }
    }
    let leftCount = i - start;
    if (leftCount === 0 || leftCount === count) {
      leftCount = count >> 1;
    }

    const leftIdx = build(start, leftCount);
    const rightIdx = build(start + leftCount, count - leftCount);
    nodes[nodeIdx].left = leftIdx;
    nodes[nodeIdx].right = rightIdx;
    nodes[nodeIdx].count = 0;
    return nodeIdx;
  }

  if (nTris > 0) build(0, nTris);
  const accel: MeshAccel = { pos, idx, triOrder, nodes };
  ACCEL_CACHE.set(mesh, accel);
  return accel;
}

/** Squared distance from point (px,py,pz) to triangle (a,b,c). */
function pointTriDistSq(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = px - (ax + v * abx), dy = py - (ay + v * aby), dz = pz - (az + v * abz);
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = px - (ax + w * acx), dy = py - (ay + w * acy), dz = pz - (az + w * acz);
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    const dx = px - (bx + w * (cx - bx)), dy = py - (by + w * (cy - by)), dz = pz - (bz + w * (cz - bz));
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1.0 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const dx = px - (ax + abx * v + acx * w);
  const dy = py - (ay + aby * v + acy * w);
  const dz = pz - (az + abz * v + acz * w);
  return dx * dx + dy * dy + dz * dz;
}

function pointBoxDistSq(px: number, py: number, pz: number, n: BVHNode): number {
  const dx = px < n.x0 ? n.x0 - px : px > n.x1 ? px - n.x1 : 0;
  const dy = py < n.y0 ? n.y0 - py : py > n.y1 ? py - n.y1 : 0;
  const dz = pz < n.z0 ? n.z0 - pz : pz > n.z1 ? pz - n.z1 : 0;
  return dx * dx + dy * dy + dz * dz;
}

/** Minimum distance from point to mesh triangles, capped at maxDist (returns maxDist if farther). */
function pointToMeshDist(accel: MeshAccel, px: number, py: number, pz: number, maxDist: number): number {
  if (accel.nodes.length === 0) return maxDist;
  let bestSq = maxDist * maxDist;
  const { pos, idx, triOrder, nodes } = accel;
  const stack: number[] = [0];

  while (stack.length > 0) {
    const ni = stack.pop()!;
    const nd = nodes[ni];
    if (pointBoxDistSq(px, py, pz, nd) >= bestSq) continue;
    if (nd.left === -1) {
      for (let i = nd.start; i < nd.start + nd.count; i++) {
        const t = triOrder[i] * 3;
        const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
        const dSq = pointTriDistSq(
          px, py, pz,
          pos[i0], pos[i0 + 1], pos[i0 + 2],
          pos[i1], pos[i1 + 1], pos[i1 + 2],
          pos[i2], pos[i2 + 1], pos[i2 + 2],
        );
        if (dSq < bestSq) bestSq = dSq;
      }
    } else {
      const dl = pointBoxDistSq(px, py, pz, nodes[nd.left]);
      const dr = pointBoxDistSq(px, py, pz, nodes[nd.right]);
      if (dl < dr) {
        if (dr < bestSq) stack.push(nd.right);
        if (dl < bestSq) stack.push(nd.left);
      } else {
        if (dl < bestSq) stack.push(nd.left);
        if (dr < bestSq) stack.push(nd.right);
      }
    }
  }
  return Math.sqrt(bestSq);
}

/** Ray-parity test along a slightly tilted +X ray to avoid hitting axis-aligned edges/vertices. */
function pointInsideMesh(accel: MeshAccel, px: number, py: number, pz: number): boolean {
  if (accel.nodes.length === 0) return false;
  const root = accel.nodes[0];
  if (px < root.x0 || px > root.x1 || py < root.y0 || py > root.y1 || pz < root.z0 || pz > root.z1) {
    return false;
  }
  // Slightly tilted direction to avoid coplanar triangle edges
  const dx = 1.0, dy = 0.00137, dz = 0.00291;
  const invX = 1.0 / dx, invY = 1.0 / dy, invZ = 1.0 / dz;
  const { pos, idx, triOrder, nodes } = accel;
  let hits = 0;
  const stack: number[] = [0];

  while (stack.length > 0) {
    const ni = stack.pop()!;
    const nd = nodes[ni];
    // Ray-AABB test (t >= 0)
    const tx0 = (nd.x0 - px) * invX, tx1 = (nd.x1 - px) * invX;
    const ty0 = (nd.y0 - py) * invY, ty1 = (nd.y1 - py) * invY;
    const tz0 = (nd.z0 - pz) * invZ, tz1 = (nd.z1 - pz) * invZ;
    const tmin = Math.max(0, Math.min(tx0, tx1), Math.min(ty0, ty1), Math.min(tz0, tz1));
    const tmax = Math.min(Math.max(tx0, tx1), Math.max(ty0, ty1), Math.max(tz0, tz1));
    if (tmax < tmin) continue;

    if (nd.left === -1) {
      for (let i = nd.start; i < nd.start + nd.count; i++) {
        const t = triOrder[i] * 3;
        const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
        const v0x = pos[i0], v0y = pos[i0 + 1], v0z = pos[i0 + 2];
        const e1x = pos[i1] - v0x, e1y = pos[i1 + 1] - v0y, e1z = pos[i1 + 2] - v0z;
        const e2x = pos[i2] - v0x, e2y = pos[i2 + 1] - v0y, e2z = pos[i2 + 2] - v0z;
        // Moller-Trumbore
        const hx = dy * e2z - dz * e2y;
        const hy = dz * e2x - dx * e2z;
        const hz = dx * e2y - dy * e2x;
        const a = e1x * hx + e1y * hy + e1z * hz;
        if (Math.abs(a) < 1e-12) continue;
        const f = 1.0 / a;
        const sx = px - v0x, sy = py - v0y, sz = pz - v0z;
        const u = f * (sx * hx + sy * hy + sz * hz);
        if (u < 0 || u > 1) continue;
        const qx = sy * e1z - sz * e1y;
        const qy = sz * e1x - sx * e1z;
        const qz = sx * e1y - sy * e1x;
        const v = f * (dx * qx + dy * qy + dz * qz);
        if (v < 0 || u + v > 1) continue;
        const tt = f * (e2x * qx + e2y * qy + e2z * qz);
        if (tt > 1e-9) hits++;
      }
    } else {
      stack.push(nd.left, nd.right);
    }
  }
  return (hits & 1) === 1;
}

// 19-point disk quadrature in unit circle (center + 6 at r=0.45 + 12 at r=0.82)
const DISK_OFFSETS: [number, number][] = (() => {
  const pts: [number, number][] = [[0, 0]];
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    pts.push([0.45 * Math.cos(a), 0.45 * Math.sin(a)]);
  }
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI) / 6;
    pts.push([0.82 * Math.cos(a), 0.82 * Math.sin(a)]);
  }
  return pts;
})();

// 7-point fast disk stencil (center + 6 at r=0.65) used only during interactive fast drags
const FAST_DISK_OFFSETS: [number, number][] = (() => {
  const pts: [number, number][] = [[0, 0]];
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    pts.push([0.65 * Math.cos(a), 0.65 * Math.sin(a)]);
  }
  return pts;
})();

// 3D sphere quadrature points inside unit ball (for joint solder-blob spheres, r * 1.5)
const SPHERE_OFFSETS: [number, number, number][] = (() => {
  const pts: [number, number, number][] = [];
  for (let ix = -2; ix <= 2; ix++) {
    for (let iy = -2; iy <= 2; iy++) {
      for (let iz = -2; iz <= 2; iz++) {
        const x = ix * 0.4, y = iy * 0.4, z = iz * 0.4;
        if (x * x + y * y + z * z <= 0.92) pts.push([x, y, z]);
      }
    }
  }
  return pts;
})();

const JOINT_R_SCALE = 1.5;

export type WireThroughResult = {
  volume: number;
  at?: V3;
};

export type SkipLead = {
  tip: V3;
  pts: V3[];
};

export type LocalLeg = {
  pts: V3[];
  r: number;
};

function pointToPolyDist(p: V3, pts: V3[]): number {
  if (pts.length === 0) return Infinity;
  if (pts.length === 1) {
    const dx = p[0] - pts[0][0], dy = p[1] - pts[0][1], dz = p[2] - pts[0][2];
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const d = segMinDist(p, p, pts[i], pts[i + 1]);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Estimate intersection volume (mm^3) between a net's wire paths (+ joint blobs) and a placed part mesh.
 * Uses BVH-accelerated 3D disk-stencil quadrature integration inside the segment's
 * clipped local AABB, so both thick bodies and thin 0.3 mm leads yield accurate mm^3 volumes.
 * `skipLeads`: optional world lead polylines of this part's own connected pins;
 * tip-to-exit stubs and samples within 1.5 mm of the own pin lead are excluded.
 * `excludeLocalLegs`: optional local-frame leg polylines of this part; when supplied (for a part
 * already reported as 'short'), mesh points inside those leg cylinders are excluded so only true
 * body penetration counts toward 'through'.
 */
export function wireMeshOverlap(
  paths: V3[][],
  dia: number,
  partPos: V3,
  partRot: V3,
  localBox: Box6,
  mesh: PartMesh,
  skipLeads?: SkipLead[],
  joints?: V3[],
  excludeLocalLegs?: LocalLeg[],
  stopAtVolume?: number,
  stepMm = 0.35,
  fastStencil = false,
): WireThroughResult {
  const r = dia / 2;
  const accel = buildBVH(mesh);
  const bx0 = localBox[0] - r, bx1 = localBox[1] + r;
  const by0 = localBox[2] - r, by1 = localBox[3] + r;
  const bz0 = localBox[4] - r, bz1 = localBox[5] + r;

  let totalVol = 0;
  let bestCount = 0;
  let hitAt: V3 | undefined;

  const nearOwnLead = (wp: V3): boolean => {
    if (!skipLeads) return false;
    for (const lead of skipLeads) {
      if (pointToPolyDist(wp, lead.pts) <= 1.5) return true;
    }
    return false;
  };

  const inExcludedLeg = (lx: number, ly: number, lz: number): boolean => {
    if (!excludeLocalLegs || excludeLocalLegs.length === 0) return false;
    const lp: V3 = [lx, ly, lz];
    for (const leg of excludeLocalLegs) {
      // 1.45*r + 0.05 covers square leg corners (sqrt(2)*r) without eating into real bodies
      if (pointToPolyDist(lp, leg.pts) <= leg.r * 1.45 + 0.05) return true;
    }
    return false;
  };

  const insideBody = (lx: number, ly: number, lz: number): boolean =>
    !inExcludedLeg(lx, ly, lz) && pointInsideMesh(accel, lx, ly, lz);

  const diskOffsets = fastStencil ? FAST_DISK_OFFSETS : DISK_OFFSETS;
  const fullArea = Math.PI * r * r;
  const sampleArea = fullArea / diskOffsets.length;

  const px0 = partPos[0], py0 = partPos[1], pz0 = partPos[2];
  const hasRot = partRot[0] !== 0 || partRot[1] !== 0 || partRot[2] !== 0;
  const rm = hasRot ? rotMatrix(partRot) : null;
  const m0 = rm ? rm[0] : 1, m1 = rm ? rm[1] : 0, m2 = rm ? rm[2] : 0;
  const m3 = rm ? rm[3] : 0, m4 = rm ? rm[4] : 1, m5 = rm ? rm[5] : 0;
  const m6 = rm ? rm[6] : 0, m7 = rm ? rm[7] : 0, m8 = rm ? rm[8] : 1;

  for (const poly of paths) {
    for (let k = 0; k < poly.length - 1; k++) {
      const wa = poly[k], wb = poly[k + 1];

      const dax = wa[0] - px0, day = wa[1] - py0, daz = wa[2] - pz0;
      const dbx = wb[0] - px0, dby = wb[1] - py0, dbz = wb[2] - pz0;
      const lax = hasRot ? m0 * dax + m3 * day + m6 * daz : dax;
      const lay = hasRot ? m1 * dax + m4 * day + m7 * daz : day;
      const laz = hasRot ? m2 * dax + m5 * day + m8 * daz : daz;
      const lbx = hasRot ? m0 * dbx + m3 * dby + m6 * dbz : dbx;
      const lby = hasRot ? m1 * dbx + m4 * dby + m7 * dbz : dby;
      const lbz = hasRot ? m2 * dbx + m5 * dby + m8 * dbz : dbz;
      const segMinX = lax < lbx ? lax : lbx, segMaxX = lax > lbx ? lax : lbx;
      if (segMaxX < bx0 || segMinX > bx1) continue;
      const segMinY = lay < lby ? lay : lby, segMaxY = lay > lby ? lay : lby;
      if (segMaxY < by0 || segMinY > by1) continue;
      const segMinZ = laz < lbz ? laz : lbz, segMaxZ = laz > lbz ? laz : lbz;
      if (segMaxZ < bz0 || segMinZ > bz1) continue;

      const dx = lbx - lax, dy = lby - lay, dz = lbz - laz;
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (len < 0.01) continue;

      let tMin = 0, tMax = 1;
      const clipAxis = (o: number, d: number, lo: number, hi: number): boolean => {
        if (Math.abs(d) < 1e-12) return o >= lo && o <= hi;
        let t0 = (lo - o) / d, t1 = (hi - o) / d;
        if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
        if (t0 > tMin) tMin = t0;
        if (t1 < tMax) tMax = t1;
        return tMin <= tMax;
      };
      if (!clipAxis(lax, dx, bx0, bx1)) continue;
      if (!clipAxis(lay, dy, by0, by1)) continue;
      if (!clipAxis(laz, dz, bz0, bz1)) continue;

      const subLen = (tMax - tMin) * len;
      if (subLen < 0.01) continue;

      // Orthonormal basis (u, v) perpendicular to segment direction
      const ux = dx / len, uy = dy / len, uz = dz / len;
      let ax = 0, ay = 0, az = 1;
      if (Math.abs(uz) > 0.9) { ax = 1; ay = 0; az = 0; }
      let bxv = uy * az - uz * ay;
      let byv = uz * ax - ux * az;
      let bzv = ux * ay - uy * ax;
      const bl = Math.hypot(bxv, byv, bzv);
      bxv /= bl; byv /= bl; bzv /= bl;
      const cxv = uy * bzv - uz * byv;
      const cyv = uz * bxv - ux * bzv;
      const czv = ux * byv - uy * bxv;

      const steps = fastStencil ? Math.max(1, Math.ceil(subLen / stepMm)) : Math.max(2, Math.ceil(subLen / stepMm));
      const ds = subLen / steps;
      for (let s = 0; s < steps; s++) {
        const t = tMin + ((s + 0.5) / steps) * (tMax - tMin);
        const wp: V3 = [wa[0] + (wb[0] - wa[0]) * t, wa[1] + (wb[1] - wa[1]) * t, wa[2] + (wb[2] - wa[2]) * t];
        if (skipLeads && nearOwnLead(wp)) continue;
        const px = lax + dx * t;
        const py = lay + dy * t;
        const pz = laz + dz * t;
        // Fast skip if centerline is farther than r from mesh surface AND not inside
        const dSurf = pointToMeshDist(accel, px, py, pz, r);
        const centerInside = pointInsideMesh(accel, px, py, pz);
        if (!centerInside && dSurf >= r) continue;
        if (centerInside && dSurf >= r && (!excludeLocalLegs || excludeLocalLegs.length === 0)) {
          // Entire cross-section is strictly inside the solid
          totalVol += fullArea * ds;
          if (diskOffsets.length > bestCount) {
            bestCount = diskOffsets.length;
            hitAt = wp;
          }
          if (stopAtVolume !== undefined && totalVol > stopAtVolume) {
            return { volume: totalVol, at: hitAt };
          }
          continue;
        }
        // Partial overlap (or leg exclusion active): count cross-section stencil points inside body
        let insideCnt = centerInside && !inExcludedLeg(px, py, pz) ? 1 : 0;
        for (let di = 1; di < diskOffsets.length; di++) {
          const [ou, ov] = diskOffsets[di];
          const sx = px + r * (ou * bxv + ov * cxv);
          const sy = py + r * (ou * byv + ov * cyv);
          const sz = pz + r * (ou * bzv + ov * czv);
          if (insideBody(sx, sy, sz)) insideCnt++;
        }
        if (insideCnt > 0) {
          totalVol += insideCnt * sampleArea * ds;
          if (insideCnt > bestCount) {
            bestCount = insideCnt;
            hitAt = wp;
          }
          if (stopAtVolume !== undefined && totalVol > stopAtVolume) {
            return { volume: totalVol, at: hitAt };
          }
        }
      }
    }
  }

  // Account for joint solder-blob spheres (radius r * 1.5) when they overlap the part box
  if (!fastStencil && joints && joints.length > 0) {
    const jr = r * JOINT_R_SCALE;
    const jVol = (4 / 3) * Math.PI * jr * jr * jr;
    const jSampleVol = jVol / SPHERE_OFFSETS.length;
    const jx0 = localBox[0] - jr, jx1 = localBox[1] + jr;
    const jy0 = localBox[2] - jr, jy1 = localBox[3] + jr;
    const jz0 = localBox[4] - jr, jz1 = localBox[5] + jr;
    for (const jw of joints) {
      if (skipLeads && nearOwnLead(jw)) continue;
      const djx = jw[0] - px0, djy = jw[1] - py0, djz = jw[2] - pz0;
      const jlx = hasRot ? m0 * djx + m3 * djy + m6 * djz : djx;
      const jly = hasRot ? m1 * djx + m4 * djy + m7 * djz : djy;
      const jlz = hasRot ? m2 * djx + m5 * djy + m8 * djz : djz;
      if (jlx < jx0 || jlx > jx1 || jly < jy0 || jly > jy1 || jlz < jz0 || jlz > jz1) {
        continue;
      }
      const dSurf = pointToMeshDist(accel, jlx, jly, jlz, jr);
      const cIn = pointInsideMesh(accel, jlx, jly, jlz);
      if (!cIn && dSurf >= jr) continue;
      let cnt = 0;
      for (const [ox, oy, oz] of SPHERE_OFFSETS) {
        // Count only sphere points outside the cylinder core (avoid double-counting cylinder volume)
        const radSq = ox * ox + oy * oy + oz * oz;
        if (radSq < 0.44) continue; // inner core already counted by cylinder segments
        if (insideBody(jlx + jr * ox, jly + jr * oy, jlz + jr * oz)) {
          cnt++;
        }
      }
      if (cnt > 0) {
        totalVol += cnt * jSampleVol;
        if (!hitAt) hitAt = jw;
        if (stopAtVolume !== undefined && totalVol > stopAtVolume) {
          return { volume: totalVol, at: hitAt };
        }
      }
    }
  }

  return { volume: totalVol, at: hitAt };
}
