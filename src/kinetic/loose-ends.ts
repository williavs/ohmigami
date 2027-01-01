// Single unified loose-wire & loose-pin rule for the whole app (fixed parts, moving parts, routed nets, supports, kinetic bodies).
// Every leg, tab, and pad in use of EVERY part (fixed or moving) must touch (surface to surface, <= 0.1 mm)
// a wire or leg of its own net; every unused pin is explicitly named unused.
// Every drawn wire endpoint must touch (surface to surface, <= 0.1 mm) a wire/leg of its own net,
// an insulating sleeve, a wood foot hole, a real solid part mesh (for mechanical stands/supports),
// or an explicitly named free end (`built.kinetic.namedFreeEnds`). No distance-to-centre shortcuts.
import { rotPt } from '../engine/math.ts';
import { segmentClosest3 } from '../engine/obb.ts';
import { basePartType } from '../shelf/headers.ts';
import type {
  Built,
  Fault,
  Net,
  PartMesh,
  PartMeta,
  Parts,
  PinLeg,
  RouterStyle,
  Spec,
  V3,
} from '../types.ts';
import { FLOOR_Z_MM, r3, rotateAroundAxis } from './geometry.ts';
import type { BuiltKinetic, MountedMovingLed, MountedMovingPart, NamedFreeEnd } from './types.ts';

export type { NamedFreeEnd };

/** Strict surface-to-surface touch tolerance (mm) for all wire ends and part legs/tabs/pads. */
export const SURFACE_TOUCH_TOL_MM = 0.1;

export type LooseWireEnd = {
  bodyId: string;
  pathIndex: number;
  end: 'start' | 'end';
  point: V3;
  nearestSameBodyWireMm: number;
  nearestPartMm: number;
};

export type UnusedPin = {
  partId: string;
  partType: string;
  pinName: string;
  moving: boolean;
  status: 'unused';
};

export type LoosePartPin = {
  partId: string;
  partType: string;
  pinName: string;
  netName: string | null;
  moving: boolean;
  point: V3;
  nearestSurfaceGapMm: number;
  reason: string;
};

export type WorldPinGeometry = {
  partId: string;
  partType: string;
  pinName: string;
  netName: string | null;
  moving: boolean;
  tip: V3;
  radiusMm: number;
  segments: [V3, V3][];
};

type Box6 = [number, number, number, number, number, number];
type LooseWorkPart = { id: string; type: string; pos: V3; rot: V3; wbox3?: Box6 | null; meta?: PartMeta };
type ConductiveSeg = { a: V3; b: V3; r: number; netName: string | null; sourceId: string };

const GND_NAMES = new Set(['GND', 'GND1', 'GND2', 'VSS', '0V']);
const DEFAULT_PIN_RADIUS_MM = 0.3;
const Y_AXIS: V3 = [0, 1, 0];

function dist3(a: V3, b: V3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function segMinDist(p1: V3, p2: V3, p3: V3, p4: V3): number {
  return segmentClosest3(p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], p3[0], p3[1], p3[2], p4[0], p4[1], p4[2]).dist;
}

function distPointToSeg(p: V3, a: V3, b: V3): number {
  return segmentClosest3(p[0], p[1], p[2], p[0], p[1], p[2], a[0], a[1], a[2], b[0], b[1], b[2]).dist;
}

function distPointToBox(p: V3, box: Box6): number {
  const dx = Math.max(0, box[0] - p[0], p[0] - box[1]);
  const dy = Math.max(0, box[2] - p[1], p[1] - box[3]);
  const dz = Math.max(0, box[4] - p[2], p[2] - box[5]);
  return Math.hypot(dx, dy, dz);
}

function adjustProceduralPt(pt: V3, leadLen: number): V3 {
  if (pt[2] === -5.0) return [pt[0], pt[1], -leadLen];
  if (pt[2] === 0.0 && Math.abs(pt[1]) === 7.0) {
    return [pt[0], Math.sign(pt[1]) * (2.0 + leadLen), 0.0];
  }
  return pt;
}

function resolvePin(p: LooseWorkPart, pinName: string, leadLen: number): V3 | null {
  if (!p.meta) return null;
  const pins =
    leadLen === 5.0 || p.meta.footprint !== undefined
      ? p.meta.pins
      : p.meta.pins.map(([name, pt]) => [name, adjustProceduralPt(pt, leadLen)] as [string, V3]);
  for (const [name, pt] of pins) {
    if (name === pinName) return pt;
  }
  if (p.type === 'power') {
    const lz = -leadLen;
    return GND_NAMES.has(pinName.toUpperCase()) ? [1.27, 0.0, lz] : [-1.27, 0.0, lz];
  }
  return null;
}

function resolvePinLegLocal(p: LooseWorkPart, pinName: string, leadLen: number): PinLeg | null {
  if (!p.meta?.legs) return null;
  let leg = p.meta.legs[pinName];
  if (!leg && p.type === 'power') {
    leg = GND_NAMES.has(pinName.toUpperCase()) ? p.meta.legs['GND'] : p.meta.legs['5.0V'];
  }
  if (!leg) return null;
  if (leadLen === 5.0 || p.meta.footprint !== undefined) return leg;
  return {
    r: leg.r,
    pts: leg.pts.map(pt => adjustProceduralPt(pt, leadLen)),
  };
}

/** Transforms a local point on a mounted moving part/LED to world coordinates, matching src/view.ts applyMovingOrientation(). */
export function transformMountedLocalPoint(
  position: V3,
  rotationDeg: V3 | undefined,
  swingRad: number | undefined,
  localPt: V3,
): V3 {
  const rotated = rotationDeg ? rotPt(rotationDeg, localPt) : ([localPt[0], localPt[1], localPt[2]] as V3);
  const swung = swingRad ? rotateAroundAxis(rotated, [0, 0, 0], Y_AXIS, swingRad) : rotated;
  return [position[0] + swung[0], position[1] + swung[1], position[2] + swung[2]];
}

/** Exact world-space pin/leg/tab geometries for a mounted moving LED or part, plus any explicitly unused pins. */
export function mountedPartPinGeometries(
  item: {
    id: string;
    partType: string;
    position: V3;
    rotationDeg?: V3;
    swingRad?: number;
    pinNets?: Record<string, string>;
    unusedPins?: string[];
  },
  partsMeta?: Parts,
): { used: WorldPinGeometry[]; unused: UnusedPin[] } {
  const meta = partsMeta?.[basePartType(item.partType)];
  const used: WorldPinGeometry[] = [];
  const unused: UnusedPin[] = [];
  if (!meta) return { used, unused };

  const unusedSet = new Set(item.unusedPins ?? []);
  for (const [pinName, localTip] of meta.pins) {
    const declaredNet = item.pinNets?.[pinName];
    if (unusedSet.has(pinName) || declaredNet === 'unused') {
      unused.push({ partId: item.id, partType: item.partType, pinName, moving: true, status: 'unused' });
      continue;
    }
    const leg = meta.legs?.[pinName];
    const radiusMm = leg?.r ?? DEFAULT_PIN_RADIUS_MM;
    const tip = transformMountedLocalPoint(item.position, item.rotationDeg, item.swingRad, localTip);
    const segments: [V3, V3][] = [];
    if (leg && leg.pts.length >= 2) {
      for (let k = 1; k < leg.pts.length; k++) {
        segments.push([
          transformMountedLocalPoint(item.position, item.rotationDeg, item.swingRad, leg.pts[k - 1]),
          transformMountedLocalPoint(item.position, item.rotationDeg, item.swingRad, leg.pts[k]),
        ]);
      }
    } else {
      segments.push([tip, tip]);
    }
    used.push({
      partId: item.id,
      partType: item.partType,
      pinName,
      netName: declaredNet ?? null,
      moving: true,
      tip,
      radiusMm,
      segments,
    });
  }
  return { used, unused };
}

function fixedPinGeometry(
  p: LooseWorkPart,
  pinName: string,
  netName: string,
  leadLen: number,
): WorldPinGeometry | null {
  if (!p.meta) return null;
  const localTip = resolvePin(p, pinName, leadLen);
  const rawEntry = p.meta.pins.find(([k]) => k === pinName);
  const leg = resolvePinLegLocal(p, pinName, leadLen);
  const radiusMm = leg?.r ?? DEFAULT_PIN_RADIUS_MM;
  const segments: [V3, V3][] = [];

  let tipWorld: V3 | null = null;
  if (localTip) {
    const wt = rotPt(p.rot, localTip);
    tipWorld = [p.pos[0] + wt[0], p.pos[1] + wt[1], p.pos[2] + wt[2]];
  }
  if (rawEntry) {
    const wr = rotPt(p.rot, rawEntry[1]);
    const rawWorld: V3 = [p.pos[0] + wr[0], p.pos[1] + wr[1], p.pos[2] + wr[2]];
    if (!tipWorld) tipWorld = rawWorld;
    if (dist3(rawWorld, tipWorld) > 1e-4) segments.push([rawWorld, tipWorld]);
  }
  if (leg && leg.pts.length >= 2) {
    for (let k = 1; k < leg.pts.length; k++) {
      const wa = rotPt(p.rot, leg.pts[k - 1]);
      const wb = rotPt(p.rot, leg.pts[k]);
      segments.push([
        [p.pos[0] + wa[0], p.pos[1] + wa[1], p.pos[2] + wa[2]],
        [p.pos[0] + wb[0], p.pos[1] + wb[1], p.pos[2] + wb[2]],
      ]);
    }
  }
  if (!tipWorld) return null;
  if (segments.length === 0) segments.push([tipWorld, tipWorld]);

  return {
    partId: p.id,
    partType: p.type,
    pinName,
    netName,
    moving: false,
    tip: tipWorld,
    radiusMm,
    segments,
  };
}

/** Point-to-triangle minimum 3D Euclidean distance squared (exact, used to confirm mechanical contacts touch real solid mesh). */
function pointToTriDistSq(p: V3, a: V3, b: V3, c: V3): number {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2];
  const apx = p[0] - a[0], apy = p[1] - a[1], apz = p[2] - a[2];
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = p[0] - b[0], bpy = p[1] - b[1], bpz = p[2] - b[2];
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = apx - abx * v, dy = apy - aby * v, dz = apz - abz * v;
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = p[0] - c[0], cpy = p[1] - c[1], cpz = p[2] - c[2];
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = apx - acx * w, dy = apy - acy * w, dz = apz - acz * w;
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    const dx = bpx - (c[0] - b[0]) * w, dy = bpy - (c[1] - b[1]) * w, dz = bpz - (c[2] - b[2]) * w;
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom, w = vc * denom;
  const dx = apx - abx * v - acx * w, dy = apy - aby * v - acy * w, dz = apz - abz * v - acz * w;
  return dx * dx + dy * dy + dz * dz;
}

/** Exact Möller-Trumbore ray-parity check along +Z: true iff `pt` lies strictly inside closed solid mesh `mesh`. */
function pointInsideClosedMesh(
  pt: V3,
  p: { pos: V3; rot: V3 },
  mesh: PartMesh,
): boolean {
  const pos = mesh.pos, idx = mesh.idx;
  const px = p.pos[0], py = p.pos[1], pz = p.pos[2];
  const [rx, ry, rz] = p.rot;
  const noRot = (rx % 360) === 0 && (ry % 360) === 0 && (rz % 360) === 0;
  // Slightly tilted ray direction avoids hitting triangle edges/vertices exactly on axis-aligned CAD faces
  const dx = 0.00137, dy = 0.00191, dz = 0.999997;
  let hits = 0;
  const wpt = (vi: number): V3 => {
    const lx = pos[vi * 3], ly = pos[vi * 3 + 1], lz = pos[vi * 3 + 2];
    if (noRot) return [px + lx, py + ly, pz + lz];
    const w = rotPt(p.rot, [lx, ly, lz]);
    return [px + w[0], py + w[1], pz + w[2]];
  };
  for (let i = 0; i < idx.length; i += 3) {
    const a = wpt(idx[i]), b = wpt(idx[i + 1]), c = wpt(idx[i + 2]);
    const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
    const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
    const hx = dy * e2z - dz * e2y;
    const hy = dz * e2x - dx * e2z;
    const hz = dx * e2y - dy * e2x;
    const det = e1x * hx + e1y * hy + e1z * hz;
    if (det > -1e-9 && det < 1e-9) continue;
    const invDet = 1 / det;
    const sx = pt[0] - a[0], sy = pt[1] - a[1], sz = pt[2] - a[2];
    const u = invDet * (sx * hx + sy * hy + sz * hz);
    if (u < 0 || u > 1) continue;
    const qx = sy * e1z - sz * e1y;
    const qy = sz * e1x - sx * e1z;
    const qz = sx * e1y - sy * e1x;
    const v = invDet * (dx * qx + dy * qy + dz * qz);
    if (v < 0 || u + v > 1) continue;
    const t = invDet * (e2x * qx + e2y * qy + e2z * qz);
    if (t > 1e-6) hits++;
  }
  return (hits & 1) === 1;
}

/** Exact surface-to-surface distance from wire point `pt` (radius `wireRadiusMm`) to real solid part mesh (or box if no mesh). */
function wirePointToPartMeshSurfaceGap(
  pt: V3,
  wireRadiusMm: number,
  p: { type: string; pos: V3; rot: V3; wbox3?: Box6 | null },
  meshes?: Record<string, PartMesh>,
  maxCheckMm = 2.0,
): number {
  const boxLimit = wireRadiusMm + maxCheckMm;
  let insideBox = true;
  if (p.wbox3) {
    const dBox = distPointToBox(pt, p.wbox3);
    if (dBox > boxLimit) return dBox - wireRadiusMm;
    insideBox = dBox === 0;
  }
  const mesh = meshes?.[basePartType(p.type)];
  if (!mesh || mesh.idx.length === 0) {
    return p.wbox3 ? distPointToBox(pt, p.wbox3) - wireRadiusMm : Infinity;
  }
  const pos = mesh.pos, idx = mesh.idx;
  const px = p.pos[0], py = p.pos[1], pz = p.pos[2];
  const [rx, ry, rz] = p.rot;
  const noRot = (rx % 360) === 0 && (ry % 360) === 0 && (rz % 360) === 0;
  const wpt = (vi: number): V3 => {
    const lx = pos[vi * 3], ly = pos[vi * 3 + 1], lz = pos[vi * 3 + 2];
    if (noRot) return [px + lx, py + ly, pz + lz];
    const w = rotPt(p.rot, [lx, ly, lz]);
    return [px + w[0], py + w[1], pz + w[2]];
  };
  let bestSq = Infinity;
  const targetSq = (wireRadiusMm + SURFACE_TOUCH_TOL_MM) ** 2;
  for (let i = 0; i < idx.length; i += 3) {
    const d2 = pointToTriDistSq(pt, wpt(idx[i]), wpt(idx[i + 1]), wpt(idx[i + 2]));
    if (d2 < bestSq) {
      bestSq = d2;
      if (bestSq <= targetSq) return Math.sqrt(bestSq) - wireRadiusMm;
    }
  }
  // A point inside the solid metal is in contact with it (a wire end buried in a shaft or pin is welded to it).
  if (insideBox && pointInsideClosedMesh(pt, p, mesh)) return 0;
  return Math.sqrt(bestSq) - wireRadiusMm;
}

function pointTouchesPartRealSolid(
  pt: V3,
  wireRadiusMm: number,
  p: { type: string; pos: V3; rot: V3; wbox3?: Box6 | null },
  meshes?: Record<string, PartMesh>,
  tolMm = SURFACE_TOUCH_TOL_MM,
): boolean {
  return wirePointToPartMeshSurfaceGap(pt, wireRadiusMm, p, meshes, tolMm + 0.5) <= tolMm;
}

function pinSurfaceGapToSegment(pin: WorldPinGeometry, a: V3, b: V3, rOther: number): number {
  let minGap = Infinity;
  for (const [pa, pb] of pin.segments) {
    const gap = segMinDist(pa, pb, a, b) - pin.radiusMm - rOther;
    if (gap < minGap) minGap = gap;
  }
  return minGap;
}

function pinTipSurfaceGapToSegment(pin: WorldPinGeometry, a: V3, b: V3, rOther: number): number {
  return distPointToSeg(pin.tip, a, b) - pin.radiusMm - rOther;
}

/**
 * Audits every leg, tab, and pad of every fixed and moving part.
 * Every pin in use must touch (surface-to-surface <= 0.1 mm) a wire or another part leg of its own net.
 * Every unused pin is explicitly returned in `unusedPins`.
 */
export function auditPartPins(
  spec: Spec,
  outNets: Net[],
  workParts: LooseWorkPart[],
  builtKinetic?: BuiltKinetic,
  partsMeta?: Parts,
  tolMm = SURFACE_TOUCH_TOL_MM,
  openNetNames?: ReadonlySet<string>,
): {
  loosePins: LoosePartPin[];
  unusedPins: UnusedPin[];
  checkedUsedPins: number;
} {
  const loosePins: LoosePartPin[] = [];
  const unusedPins: UnusedPin[] = [];
  let checkedUsedPins = 0;

  const leadLen = spec.defaults?.lead_len_mm ?? 5;
  const partById = new Map(workParts.map(p => [p.id, p]));

  // Map every fixed pin in use to its net name(s)
  const fixedPinNetMap = new Map<string, string>();
  for (const snet of spec.nets) {
    for (const [pid, pinName] of snet.pins) {
      fixedPinNetMap.set(`${pid}\0${pinName}`, snet.name);
    }
  }

  // Index all conductive wire segments (routed nets + stationary kinetic + moving kinetic)
  const wireSegsByNet = new Map<string, ConductiveSeg[]>();
  const allMovingWireSegs: ConductiveSeg[] = [];
  const pushNetSeg = (netName: string, seg: ConductiveSeg) => {
    let list = wireSegsByNet.get(netName);
    if (!list) { list = []; wireSegsByNet.set(netName, list); }
    list.push(seg);
  };

  for (const net of outNets) {
    const r = net.dia * 0.5;
    for (const path of net.paths) {
      for (let i = 1; i < path.length; i++) {
        pushNetSeg(net.name, { a: path[i - 1], b: path[i], r, netName: net.name, sourceId: `net:${net.name}` });
      }
    }
  }

  if (builtKinetic) {
    for (const st of builtKinetic.stationaryStructures) {
      if (st.material === 'belt' || !st.netName) continue;
      const r = st.wireDiameterMm * 0.5;
      for (const path of st.paths) {
        for (let i = 1; i < path.length; i++) {
          pushNetSeg(st.netName, { a: path[i - 1], b: path[i], r, netName: st.netName, sourceId: st.id });
        }
      }
      for (const seg of st.connectSegments ?? []) {
        pushNetSeg(st.netName, { a: seg[0], b: seg[1], r, netName: st.netName, sourceId: st.id });
      }
    }
    for (const mb of builtKinetic.restPose.movingBodies) {
      if (mb.material === 'belt') continue;
      const r = mb.wireDiameterMm * 0.5;
      for (const path of mb.paths) {
        for (let i = 1; i < path.length; i++) {
          const seg: ConductiveSeg = { a: path[i - 1], b: path[i], r, netName: mb.netName, sourceId: mb.id };
          allMovingWireSegs.push(seg);
          if (mb.netName) pushNetSeg(mb.netName, seg);
        }
      }
    }
  }

  // 1. Fixed parts: classify every pin as used or unused, and verify every used pin touches its own net (<= 0.1 mm).
  const fixedPinsByNet = new Map<string, WorldPinGeometry[]>();
  for (const p of workParts) {
    if (!p.meta) continue;
    for (const [pinName] of p.meta.pins) {
      const netName = fixedPinNetMap.get(`${p.id}\0${pinName}`);
      if (!netName) {
        unusedPins.push({ partId: p.id, partType: p.type, pinName, moving: false, status: 'unused' });
        continue;
      }
      const geom = fixedPinGeometry(p, pinName, netName, leadLen);
      if (!geom) continue;
      let list = fixedPinsByNet.get(netName);
      if (!list) { list = []; fixedPinsByNet.set(netName, list); }
      list.push(geom);
    }
  }
  // Also handle procedural power aliases (e.g. VCC / 5V) present in spec.nets even if named differently in meta.pins
  for (const snet of spec.nets) {
    for (const [pid, pinName] of snet.pins) {
      const p = partById.get(pid);
      if (!p?.meta) continue;
      if (p.meta.pins.some(([k]) => k === pinName)) continue;
      const geom = fixedPinGeometry(p, pinName, snet.name, leadLen);
      if (!geom) continue;
      let list = fixedPinsByNet.get(snet.name);
      if (!list) { list = []; fixedPinsByNet.set(snet.name, list); }
      list.push(geom);
    }
  }

  for (const [netName, pins] of fixedPinsByNet) {
    if (openNetNames?.has(netName)) continue;
    const netWires = wireSegsByNet.get(netName) ?? [];
    for (let i = 0; i < pins.length; i++) {
      checkedUsedPins++;
      const pin = pins[i];
      let minGap = Infinity;
      for (const w of netWires) {
        const g = pinSurfaceGapToSegment(pin, w.a, w.b, w.r);
        if (g < minGap) {
          minGap = g;
          if (minGap <= tolMm) break;
        }
      }
      if (minGap > tolMm) {
        for (let j = 0; j < pins.length; j++) {
          if (j === i) continue;
          const other = pins[j];
          for (const [oa, ob] of other.segments) {
            const g = pinSurfaceGapToSegment(pin, oa, ob, other.radiusMm);
            if (g < minGap) minGap = g;
          }
        }
      }
      if (minGap > tolMm) {
        loosePins.push({
          partId: pin.partId,
          partType: pin.partType,
          pinName: pin.pinName,
          netName,
          moving: false,
          point: [r3(pin.tip[0]), r3(pin.tip[1]), r3(pin.tip[2])],
          nearestSurfaceGapMm: r3(minGap),
          reason: `Fixed part ${pin.partId} pin ${pin.pinName} (${netName}) does not touch any wire or leg of its net (gap ${r3(minGap)} mm > ${tolMm} mm).`,
        });
      }
    }
  }

  // 2. Moving parts & moving LEDs: audit EVERY leg, tab, and pad at exact world coordinates.
  if (builtKinetic) {
    const movingItems: {
      id: string;
      partType: string;
      position: V3;
      rotationDeg?: V3;
      swingRad?: number;
      pinNets?: Record<string, string>;
      unusedPins?: string[];
      fallbackContacts?: [string, V3, string | null][];
    }[] = [];

    for (const mb of builtKinetic.restPose.movingBodies) {
      for (const ml of mb.mountedLeds ?? []) {
        movingItems.push({
          id: ml.id,
          partType: ml.partType ?? 'led',
          position: ml.position,
          rotationDeg: ml.rotationDeg,
          swingRad: ml.swingRad,
          pinNets: ml.pinNets,
          unusedPins: ml.unusedPins,
          fallbackContacts: [
            ['A', ml.plusContactPoint, mb.netName],
            ['K', ml.groundContactPoint, null],
          ],
        });
      }
      for (const mp of mb.mountedParts ?? []) {
        movingItems.push({
          id: mp.id,
          partType: mp.partType,
          position: mp.position,
          rotationDeg: mp.rotationDeg,
          swingRad: mp.swingRad,
          pinNets: mp.pinNets,
          unusedPins: mp.unusedPins,
        });
      }
    }

    // Collect all moving pins first so direct leg-to-leg touches on the same net are allowed
    const allMovingPinsByItem: { itemId: string; pins: WorldPinGeometry[] }[] = [];
    const allMovingPins: WorldPinGeometry[] = [];
    for (const item of movingItems) {
      const { used, unused } = mountedPartPinGeometries(item, partsMeta);
      unusedPins.push(...unused);
      if (used.length > 0) {
        allMovingPinsByItem.push({ itemId: item.id, pins: used });
        allMovingPins.push(...used);
      } else if (item.fallbackContacts) {
        // Only when partsMeta wasn't passed by a legacy caller: fall back to exact contact points (radius 0.6 mm, tol 0.1 mm)
        const fbPins: WorldPinGeometry[] = item.fallbackContacts.map(([pinName, pt, netName]) => ({
          partId: item.id,
          partType: item.partType,
          pinName,
          netName,
          moving: true,
          tip: pt,
          radiusMm: 0.6,
          segments: [[pt, pt]],
        }));
        allMovingPinsByItem.push({ itemId: item.id, pins: fbPins });
        allMovingPins.push(...fbPins);
      } else {
        loosePins.push({
          partId: item.id,
          partType: item.partType,
          pinName: '*',
          netName: null,
          moving: true,
          point: [r3(item.position[0]), r3(item.position[1]), r3(item.position[2])],
          nearestSurfaceGapMm: Infinity,
          reason: `Moving part ${item.id} (${item.partType}) has no part metadata to verify its legs.`,
        });
      }
    }

    for (const { pins } of allMovingPinsByItem) {
      const touchedNetSets: Set<string>[] = [];
      for (const pin of pins) {
        checkedUsedPins++;
        const touchedNets = new Set<string>();
        let minOwnGap = Infinity;
        let minTipGap = Infinity;
        let wrongNetHit: string | null = null;

        const ownWires = pin.netName ? (wireSegsByNet.get(pin.netName) ?? []) : allMovingWireSegs;
        for (const w of ownWires) {
          const g = pinSurfaceGapToSegment(pin, w.a, w.b, w.r);
          if (g < minOwnGap) minOwnGap = g;
          const tg = pinTipSurfaceGapToSegment(pin, w.a, w.b, w.r);
          if (tg < minTipGap) minTipGap = tg;
          if (g <= tolMm && w.netName) touchedNets.add(w.netName);
        }

        // Also allow direct leg-to-leg touch with another moving part's pin ONLY when both explicitly share the same net
        if (pin.netName) {
          for (const other of allMovingPins) {
            if (other.partId === pin.partId || other.netName !== pin.netName) continue;
            for (const [oa, ob] of other.segments) {
              const g = pinSurfaceGapToSegment(pin, oa, ob, other.radiusMm);
              if (g < minOwnGap) minOwnGap = g;
              const tg = pinTipSurfaceGapToSegment(pin, oa, ob, other.radiusMm);
              if (tg < minTipGap) minTipGap = tg;
              if (g <= tolMm) touchedNets.add(pin.netName);
            }
          }
        }

        // Check for wrong-net short on moving wire bodies (e.g. a resistor leg grazing ground while belonging to blade_mid)
        if (pin.netName) {
          for (const w of allMovingWireSegs) {
            if (!w.netName || w.netName === pin.netName) continue;
            const g = pinSurfaceGapToSegment(pin, w.a, w.b, w.r);
            if (g <= tolMm) {
              wrongNetHit = w.netName;
              break;
            }
          }
        }

        touchedNetSets.push(touchedNets);

        // For multi-segment bent leads on moving parts (like axial resistors), the soldered tip itself must attach
        // (never allow a leg tip to dangle in open air while its body shoulder grazes a wire!)
        const isBentLead = pin.segments.length >= 2;
        if (wrongNetHit) {
          loosePins.push({
            partId: pin.partId,
            partType: pin.partType,
            pinName: pin.pinName,
            netName: pin.netName,
            moving: true,
            point: [r3(pin.tip[0]), r3(pin.tip[1]), r3(pin.tip[2])],
            nearestSurfaceGapMm: r3(minOwnGap),
            reason: `Moving part ${pin.partId} leg ${pin.pinName} (${pin.netName}) touches wrong net ${wrongNetHit}.`,
          });
        } else if (minOwnGap > tolMm || (isBentLead && minTipGap > tolMm)) {
          const gap = isBentLead ? Math.max(minOwnGap, minTipGap) : minOwnGap;
          loosePins.push({
            partId: pin.partId,
            partType: pin.partType,
            pinName: pin.pinName,
            netName: pin.netName,
            moving: true,
            point: [r3(pin.tip[0]), r3(pin.tip[1]), r3(pin.tip[2])],
            nearestSurfaceGapMm: r3(gap),
            reason: `Moving part ${pin.partId} leg ${pin.pinName}${pin.netName ? ` (${pin.netName})` : ''} hangs loose in open air (gap ${r3(gap)} mm > ${tolMm} mm).`,
          });
        }
      }

      // A 2-pin moving component (LED or resistor) must bridge two distinct nets, never both pins shorted to one net.
      if (pins.length === 2) {
        const unionNets = new Set([...touchedNetSets[0], ...touchedNetSets[1]]);
        const bothTouchedSomething = touchedNetSets[0].size > 0 && touchedNetSets[1].size > 0;
        if (bothTouchedSomething && unionNets.size < 2) {
          const soleNet = [...unionNets][0] ?? 'unknown';
          loosePins.push({
            partId: pins[0].partId,
            partType: pins[0].partType,
            pinName: `${pins[0].pinName}/${pins[1].pinName}`,
            netName: soleNet,
            moving: true,
            point: [r3(pins[0].tip[0]), r3(pins[0].tip[1]), r3(pins[0].tip[2])],
            nearestSurfaceGapMm: 0,
            reason: `Moving 2-pin part ${pins[0].partId} has both legs on the same net (${soleNet}).`,
          });
        }
      }
    }
  }

  return { loosePins, unusedPins, checkedUsedPins };
}

/**
 * Audits every open wire endpoint of every stationary and moving kinetic body in `built`
 * with strict 0.1 mm surface-to-surface touch (no distance-to-centre shortcuts).
 */
export function auditKineticWireEnds(
  built: Pick<Built, 'parts' | 'nets' | 'kinetic'>,
  opts: {
    namedFreeEnds?: NamedFreeEnd[];
    floorZMm?: number;
    touchToleranceMm?: number;
    partsMeta?: Parts;
    meshes?: Record<string, PartMesh>;
    spec?: Spec;
  } = {},
): {
  looseEnds: LooseWireEnd[];
  checkedEndpoints: number;
  matchedNamedFreeEnds: number;
} {
  const floorZ = opts.floorZMm ?? FLOOR_Z_MM;
  const tol = opts.touchToleranceMm ?? SURFACE_TOUCH_TOL_MM;
  const looseEnds: LooseWireEnd[] = [];
  let checkedEndpoints = 0;
  let matchedNamedFreeEnds = 0;

  if (!built.kinetic) return { looseEnds, checkedEndpoints, matchedNamedFreeEnds };

  const namedFreeEnds = [
    ...(built.kinetic.namedFreeEnds ?? []),
    ...(opts.namedFreeEnds ?? []),
  ];

  const bodies: {
    id: string;
    paths: V3[][];
    wireDiameterMm: number;
    material: string;
    netName: string | null;
  }[] = [
    ...built.kinetic.stationaryStructures,
    ...built.kinetic.restPose.movingBodies,
  ];

  const insulatorSegs: { a: V3; b: V3; r: number }[] = [];
  for (const body of bodies) {
    if (body.material !== 'belt') continue;
    const r = body.wireDiameterMm * 0.5;
    for (const poly of body.paths) {
      for (let s = 1; s < poly.length; s++) insulatorSegs.push({ a: poly[s - 1], b: poly[s], r });
    }
  }

  // Exact world-space leg/tab geometries for all mounted moving LEDs & parts (zero center-distance shortcuts!)
  const mountedPins: WorldPinGeometry[] = [];
  for (const mb of built.kinetic.restPose.movingBodies) {
    for (const ml of mb.mountedLeds ?? []) {
      const { used } = mountedPartPinGeometries({
        id: ml.id,
        partType: ml.partType ?? 'led',
        position: ml.position,
        rotationDeg: ml.rotationDeg,
        swingRad: ml.swingRad,
        pinNets: ml.pinNets,
        unusedPins: ml.unusedPins,
      }, opts.partsMeta);
      if (used.length > 0) {
        mountedPins.push(...used);
      } else {
        mountedPins.push(
          { partId: ml.id, partType: ml.partType ?? 'led', pinName: 'A', netName: mb.netName, moving: true, tip: ml.plusContactPoint, radiusMm: 0.6, segments: [[ml.plusContactPoint, ml.plusContactPoint]] },
          { partId: ml.id, partType: ml.partType ?? 'led', pinName: 'K', netName: null, moving: true, tip: ml.groundContactPoint, radiusMm: 0.6, segments: [[ml.groundContactPoint, ml.groundContactPoint]] },
        );
      }
    }
    for (const mp of mb.mountedParts ?? []) {
      const { used } = mountedPartPinGeometries(mp, opts.partsMeta);
      mountedPins.push(...used);
    }
  }

  // Exact world-space leg/tab geometries for stationary parts by net name (when spec & partsMeta available)
  const fixedPinsByNet = new Map<string, WorldPinGeometry[]>();
  const leadLen = opts.spec?.defaults?.lead_len_mm ?? 5;
  if (opts.spec && opts.partsMeta) {
    const bpMap = new Map(built.parts.map(bp => [bp.id, bp]));
    for (const snet of opts.spec.nets) {
      const list: WorldPinGeometry[] = [];
      for (const [pid, pinName] of snet.pins) {
        const bp = bpMap.get(pid);
        const meta = bp && opts.partsMeta[basePartType(bp.type)];
        if (!bp || !meta) continue;
        const g = fixedPinGeometry({ id: bp.id, type: bp.type, pos: bp.pos, rot: bp.rot, wbox3: bp.box, meta }, pinName, snet.name, leadLen);
        if (g) list.push(g);
      }
      fixedPinsByNet.set(snet.name, list);
    }
  }

  // Index routed circuit net segments by net name with exact wire radius
  const netSegsByName = new Map<string, { a: V3; b: V3; r: number }[]>();
  for (const net of built.nets) {
    const r = net.dia * 0.5;
    const segs: { a: V3; b: V3; r: number }[] = [];
    for (const path of net.paths) {
      for (let s = 1; s < path.length; s++) segs.push({ a: path[s - 1], b: path[s], r });
    }
    netSegsByName.set(net.name, segs);
  }

  const workBuiltParts = built.parts.map(bp => ({
    id: bp.id,
    type: bp.type,
    pos: bp.pos,
    rot: bp.rot,
    wbox3: bp.box,
  }));

  for (const body of bodies) {
    if (body.material === 'belt') continue;
    const rW = body.wireDiameterMm * 0.5;
    const maxSameBodyCenter = body.wireDiameterMm + tol;
    const paths = body.paths;
    const sameNetSegs = body.netName ? (netSegsByName.get(body.netName) ?? []) : [];
    const sameNetFixedPins = body.netName ? (fixedPinsByNet.get(body.netName) ?? []) : [];

    for (let pi = 0; pi < paths.length; pi++) {
      const poly = paths[pi];
      if (poly.length < 2) continue;
      const first = poly[0];
      const last = poly[poly.length - 1];
      const closed = dist3(first, last) <= 0.05;
      if (closed) continue;

      for (const end of ['start', 'end'] as const) {
        checkedEndpoints++;
        const p = end === 'start' ? first : last;

        // (d) Foot entering wood base hole
        if (p[2] <= floorZ + 0.05) continue;

        // (f) Explicitly named decorative or kinematic free end declared by the piece itself
        if (namedFreeEnds.some(fe => fe.bodyId === body.id && dist3(fe.point, p) <= 0.15)) {
          matchedNamedFreeEnds++;
          continue;
        }

        // (a) Touches another wire of that same body (surface-to-surface <= 0.1 mm)
        let nearestWire = Infinity;
        for (let oi = 0; oi < paths.length; oi++) {
          const op = paths[oi];
          for (let s = 0; s < op.length - 1; s++) {
            if (oi === pi) {
              if (end === 'start' && s <= 1) continue;
              if (end === 'end' && s >= op.length - 3) continue;
            }
            const d = distPointToSeg(p, op[s], op[s + 1]);
            if (d < nearestWire) nearestWire = d;
          }
        }
        if (nearestWire <= maxSameBodyCenter) continue;

        // (c) Enters an insulating sleeve / PTFE structural bridge (surface-to-surface <= 0.1 mm)
        if (insulatorSegs.some(seg => distPointToSeg(p, seg.a, seg.b) - rW - seg.r <= tol)) continue;

        // (e) Soldered directly to a routed circuit net wire on the same net (surface-to-surface <= 0.1 mm)
        if (sameNetSegs.some(seg => distPointToSeg(p, seg.a, seg.b) - rW - seg.r <= tol)) continue;

        // (b1) Soldered directly to a fixed part's leg/tab/pad on the same net (surface-to-surface <= 0.1 mm)
        if (sameNetFixedPins.some(pin => pin.segments.some(([a, b]) => distPointToSeg(p, a, b) - rW - pin.radiusMm <= tol))) {
          continue;
        }

        // (b2) Soldered directly to a mounted moving LED/part's exact leg/tab on its own net (surface-to-surface <= 0.1 mm)
        const hitsMountedPin = mountedPins.some(pin => {
          if (body.netName && pin.netName && pin.netName !== body.netName) return false;
          return pin.segments.some(([a, b]) => distPointToSeg(p, a, b) - rW - pin.radiusMm <= tol);
        });
        if (hitsMountedPin) continue;

        // (b3) Mechanical stand/wrap/coupling touching a real solid part mesh (surface-to-surface <= 0.1 mm)
        let nearestPartGap = Infinity;
        for (const bp of workBuiltParts) {
          const gap = wirePointToPartMeshSurfaceGap(p, rW, bp, opts.meshes);
          if (gap < nearestPartGap) nearestPartGap = gap;
        }
        if (nearestPartGap <= tol) continue;

        looseEnds.push({
          bodyId: body.id,
          pathIndex: pi,
          end,
          point: [r3(p[0]), r3(p[1]), r3(p[2])],
          nearestSameBodyWireMm: r3(nearestWire),
          nearestPartMm: r3(nearestPartGap),
        });
      }
    }
  }

  return { looseEnds, checkedEndpoints, matchedNamedFreeEnds };
}

/**
 * Single loose-wire & loose-pin fault check run by the engine for every still and moving build:
 * - Every leg, tab, and pad in use of every fixed and moving part touches (<= 0.1 mm surface-to-surface) its own net.
 * - Net wires: both ends anchored (<= 0.1 mm surface-to-surface) to own-net pins, pin legs, wires, kinetic structures, or wood feet.
 * - Support posts: wood base on one end, real solid part mesh (<= 0.1 mm surface-to-surface) on the other.
 * - Kinetic wire bodies: every open endpoint anchored (<= 0.1 mm surface-to-surface) or explicitly named in `builtKinetic.namedFreeEnds`.
 */
export function findLooseWireFaults(
  spec: Spec,
  outNets: Net[],
  supports: Built['supports'],
  workParts: LooseWorkPart[],
  builtKinetic?: BuiltKinetic,
  meshes?: Record<string, PartMesh>,
  _styleOverride?: RouterStyle,
  partsMeta?: Parts,
  openNetNames?: ReadonlySet<string>,
): Fault[] {
  const loose: Fault[] = [];
  const leadLen = spec.defaults?.lead_len_mm ?? 5;
  const specNetByName = new Map(spec.nets.map(n => [n.name, n]));
  const partById = new Map(workParts.map(p => [p.id, p]));

  // Build partsMeta fallback from workParts if caller omitted explicit `partsMeta`
  let effectivePartsMeta = partsMeta;
  if (!effectivePartsMeta) {
    const derived: Parts = {};
    for (const wp of workParts) {
      if (wp.meta) derived[basePartType(wp.type)] = wp.meta;
    }
    if (Object.keys(derived).length > 0) effectivePartsMeta = derived;
  }

  const kineticSegsByNet = new Map<string, { a: V3; b: V3; r: number }[]>();
  if (builtKinetic) {
    for (const st of builtKinetic.stationaryStructures) {
      if (!st.netName || st.material === 'belt') continue;
      let list = kineticSegsByNet.get(st.netName);
      if (!list) { list = []; kineticSegsByNet.set(st.netName, list); }
      const r = st.wireDiameterMm * 0.5;
      for (const path of st.paths) {
        for (let i = 1; i < path.length; i++) list.push({ a: path[i - 1], b: path[i], r });
      }
      for (const seg of st.connectSegments ?? []) list.push({ a: seg[0], b: seg[1], r });
    }
  }

  // 1. Audit routed net wire endpoints (strict 0.1 mm surface-to-surface)
  for (const net of outNets) {
    const specNet = specNetByName.get(net.name);
    if (!specNet) {
      const at = net.paths[0]?.[0];
      loose.push({
        kind: 'loose',
        extra: true,
        text: 'A loose wire that joins nothing.',
        nets: [net.name],
        parts: [],
        ...(at ? { at } : {}),
      });
      continue;
    }

    const rW = net.dia * 0.5;
    const pinGeoms: WorldPinGeometry[] = [];
    for (const [pid, pinName] of specNet.pins) {
      const p = partById.get(pid);
      if (!p || !p.meta) continue;
      const g = fixedPinGeometry(p, pinName, net.name, leadLen);
      if (g) pinGeoms.push(g);
    }
    const kinSegs = kineticSegsByNet.get(net.name) ?? [];

    const endpointAttached = (pt: V3, selfIdx: number): boolean => {
      for (const pg of pinGeoms) {
        for (const [pa, pb] of pg.segments) {
          if (distPointToSeg(pt, pa, pb) - rW - pg.radiusMm <= SURFACE_TOUCH_TOL_MM) return true;
        }
      }
      for (const ks of kinSegs) {
        if (distPointToSeg(pt, ks.a, ks.b) - rW - ks.r <= SURFACE_TOUCH_TOL_MM) return true;
      }
      for (let otherIdx = 0; otherIdx < net.paths.length; otherIdx++) {
        if (otherIdx === selfIdx) continue;
        const other = net.paths[otherIdx];
        for (let i = 1; i < other.length; i++) {
          if (distPointToSeg(pt, other[i - 1], other[i]) - rW - rW <= SURFACE_TOUCH_TOL_MM) return true;
        }
      }
      return false;
    };

    const hasInteriorAttachment = (path: V3[], selfIdx: number): boolean => {
      for (const pg of pinGeoms) {
        for (const [pa, pb] of pg.segments) {
          if (path.some((q, i) => i > 0 && segMinDist(path[i - 1], q, pa, pb) - rW - pg.radiusMm <= SURFACE_TOUCH_TOL_MM)) return true;
        }
      }
      for (const ks of kinSegs) {
        if (path.some((q, i) => i > 0 && segMinDist(path[i - 1], q, ks.a, ks.b) - rW - ks.r <= SURFACE_TOUCH_TOL_MM)) return true;
      }
      for (let otherIdx = 0; otherIdx < net.paths.length; otherIdx++) {
        if (otherIdx === selfIdx) continue;
        const other = net.paths[otherIdx];
        for (let i = 1; i < path.length; i++) {
          for (let j = 1; j < other.length; j++) {
            if (segMinDist(path[i - 1], path[i], other[j - 1], other[j]) - rW - rW <= SURFACE_TOUCH_TOL_MM) return true;
          }
        }
      }
      return false;
    };

    for (let pi = 0; pi < net.paths.length; pi++) {
      const path = net.paths[pi];
      if (path.length < 2) continue;
      const a = path[0], b = path[path.length - 1];
      const rawPath = net.rawPaths?.[pi];
      const rawClosed = Boolean(rawPath && rawPath.length >= 3 && dist3(rawPath[0], rawPath[rawPath.length - 1]) <= 0.1);
      if ((rawClosed || dist3(a, b) <= 0.1) && path.length >= 3) continue;
      const aFloor = a[2] <= FLOOR_Z_MM + 0.05;
      const bFloor = b[2] <= FLOOR_Z_MM + 0.05;
      const aAtt = endpointAttached(a, pi);
      const bAtt = endpointAttached(b, pi);
      const interiorHit = (aAtt && bAtt) ? true : hasInteriorAttachment(path, pi);
      const aOk = aAtt || (aFloor && (bAtt || interiorHit));
      const bOk = bAtt || (bFloor && (aAtt || interiorHit));
      if (!aOk || !bOk) {
        loose.push({
          kind: 'loose',
          extra: true,
          text: 'A loose wire that joins nothing.',
          nets: [net.name],
          parts: [],
          at: !aOk ? a : b,
        });
      }
    }
  }

  // 2. Audit support posts (wood base + real solid part mesh within 0.1 mm surface-to-surface,
  // or an arch welded to a sibling rail of the same support)
  for (const sup of supports) {
    const rW = sup.dia * 0.5;
    const touchesSibling = (pt: V3, selfIdx: number): boolean => {
      for (let oi = 0; oi < sup.paths.length; oi++) {
        if (oi === selfIdx) continue;
        const other = sup.paths[oi];
        for (let k = 1; k < other.length; k++) {
          if (distPointToSeg(pt, other[k - 1], other[k]) - 2 * rW <= SURFACE_TOUCH_TOL_MM) return true;
        }
      }
      return false;
    };
    for (let pi = 0; pi < sup.paths.length; pi++) {
      const path = sup.paths[pi];
      if (path.length < 2) continue;
      const a = path[0], b = path[path.length - 1];
      const aFloor = a[2] <= FLOOR_Z_MM + 0.05;
      const bFloor = b[2] <= FLOOR_Z_MM + 0.05;
      const aSibling = !aFloor && touchesSibling(a, pi);
      const bSibling = !bFloor && touchesSibling(b, pi);
      if (!aFloor && !bFloor && !aSibling && !bSibling) {
        loose.push({
          kind: 'loose',
          extra: true,
          text: 'A loose wire that joins nothing.',
          nets: [],
          parts: sup.partId ? [sup.partId] : [],
          at: a,
        });
        continue;
      }
      const candidateParts = sup.partId
        ? (partById.get(sup.partId) ? [partById.get(sup.partId)!] : workParts)
        : workParts;
      if (aFloor && bFloor) {
        const interior = path.slice(1, -1);
        const touchesPart = interior.some(pt => candidateParts.some(p => pointTouchesPartRealSolid(pt, rW, p, meshes)));
        if (!touchesPart) {
          loose.push({
            kind: 'loose',
            extra: true,
            text: 'A loose wire that joins nothing.',
            nets: [],
            parts: sup.partId ? [sup.partId] : [],
            at: interior[0] ?? a,
          });
        }
        continue;
      }
      const topEnd = aFloor ? b : a;
      const touchesPart = (aFloor ? bSibling : aSibling) || candidateParts.some(p => pointTouchesPartRealSolid(topEnd, rW, p, meshes));
      if (!touchesPart) {
        loose.push({
          kind: 'loose',
          extra: true,
          text: 'A loose wire that joins nothing.',
          nets: [],
          parts: sup.partId ? [sup.partId] : [],
          at: topEnd,
        });
      }
    }
  }

  // 3. Audit every pin/leg/tab/pad in use of every fixed and moving part (strict 0.1 mm surface-to-surface)
  const { loosePins } = auditPartPins(spec, outNets, workParts, builtKinetic, effectivePartsMeta, SURFACE_TOUCH_TOL_MM, openNetNames);
  for (const lp of loosePins) {
    loose.push({
      kind: 'loose',
      extra: true,
      text: lp.reason,
      nets: lp.netName ? [lp.netName] : [],
      parts: lp.moving ? [] : [lp.partId],
      at: lp.point,
    });
  }

  // 4. Audit every open endpoint of every kinetic wire body (strict 0.1 mm surface-to-surface)
  if (builtKinetic) {
    const builtParts: Built['parts'] = workParts.map(p => ({
      id: p.id,
      type: basePartType(p.type),
      pos: p.pos,
      rot: p.rot,
      box: p.wbox3 ?? [p.pos[0], p.pos[0], p.pos[1], p.pos[1], p.pos[2], p.pos[2]],
    }));
    const { looseEnds } = auditKineticWireEnds(
      { parts: builtParts, nets: outNets, kinetic: builtKinetic },
      { partsMeta: effectivePartsMeta, meshes, spec },
    );
    for (const le of looseEnds) {
      loose.push({
        kind: 'loose',
        extra: true,
        text: `A loose wire that joins nothing (${le.bodyId}).`,
        nets: [],
        parts: [],
        at: le.point,
      });
    }
  }

  return loose;
}
