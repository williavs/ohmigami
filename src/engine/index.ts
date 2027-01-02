import { buildKinetic, checkKineticBuildability, isKineticSpec, kineticObstacleSegments, sweptObbsForKinetic } from '../kinetic/index.ts';
import { auditKineticWireEnds, findLooseWireFaults } from '../kinetic/loose-ends.ts';
import { applyHeaderPins, basePartType } from '../shelf/headers.ts';
import type { Built, Fault, Net, PartMesh, PartMeta, Parts, PinLeg, RouterStyle, Spec, SpecPart, V3 } from '../types.ts';
import { gridReroute } from './astar.ts';
import type { Box4, Box6 } from './math.ts';
import { dist3, dot3, placedBox3, rotMatrix, rotPt, turn } from './math.ts';
import type { LocalLeg, SkipLead } from './mesh.ts';
import { warmMeshBvh, wireMeshOverlap } from './mesh.ts';
import {
  classifyBuiltSupplySides,
  findClosePowerRuns,
  longestClosePowerRunMm,
  WANTED_POWER_GAP_MM,
  wirePushDeflectionMm,
} from './keep-apart.ts';
import type { RouteWorkCounts, TogetherState } from './negotiate.ts';
import { DEFAULT_WEIGHTS, getPreRoundPaths, recordTogetherFaults, routeTogether, storeTogetherState, STYLES } from './negotiate.ts';
import {
  ALL_ROUTER_STYLES,
  groundedLedPartIds,
  isRouterStyle,
  LIGHTHOUSE_MAST_LIFTS_MM,
  STYLE_OPTIONS,
  styleSuitability,
} from './styles/index.ts';
import type { AvoidY, CrossingReport, Gutter, Rect4, ResolverNet } from './routing.ts';
import { frameNet, netPaths, reportCrossings, resolveCrossings, safeSimplify, segMinDist } from './routing.ts';

export {
  ALL_ROUTER_STYLES,
  auditKineticWireEnds,
  classifyBuiltSupplySides,
  DEFAULT_WEIGHTS,
  findClosePowerRuns,
  findLooseWireFaults,
  getPreRoundPaths,
  isRouterStyle,
  longestClosePowerRunMm,
  STYLE_OPTIONS,
  STYLES,
  styleSuitability,
  turn,
  WANTED_POWER_GAP_MM,
  wirePushDeflectionMm,
};

/** Defaults for strict bare-metal clearance checks (mm). */
export const MIN_METAL_GAP_MM = 0.5;
export const SOLDER_JOINT_R_MM = 0.75;

const AUTO_DISPLAY_ROT: V3 = [90.0, 0.0, -90.0];
const AUTO_DISPLAY_ROT_ROW: V3 = [90.0, 0.0, 0.0];

const BUS_WIRE_DIA = 1.6;
const FRAME_MARGIN = 6.0;
const FLOOR_Z = -12.0;
const STACK_GAP = 8.0;
const STACK_PIN_MARGIN = 2.0;
const STACK_MIN_OVERLAP = 0.4;
const BODY_CLEARANCE = 2.0;
const WIRE_CLEARANCE = 1.5;
const MIN_WIRE_DIA = 1.0;
const DISPLAY_STANDOFF = 4.0;
const BUTTON_W = 6.0;

const GND_NET_RE = /gnd|vss|0v/i;
const PWR_NET_RE = /^(v\d|vcc|vdd|vbus|vsys|3v3|5v|pwr|power)/i;
const GND_NAMES = new Set(['GND', 'GND1', 'GND2', 'VSS', '0V']);

const THROUGH_VOL_TOL = 0.5;

export type BuildOpts = {
  meshes?: Record<string, PartMesh>;
  mode: 'full' | 'fast';
  arrange: boolean;
  prev?: Built;
  minMetalGap?: number;
  jointRadius?: number;
  style?: RouterStyle;
  /** Internal escape hatch for legacy parity/shorts regression tests only. Never pass in user code. */
  routing?: 'harness';
  /** Skip Stage 9 strength bracing during internal layout-search trials (final build always strengthens). */
  skipStrengthen?: boolean;
  /** Optional hint of moved part IDs during interactive drag; omitted callers still auto-detect from `prev`. */
  moved?: string[];
  /** Wanted surface-to-surface gap (mm) between opposite supply-side wires. Default WANTED_POWER_GAP_MM (8 mm); 0 switches it off. */
  keepApartGapMm?: number;
};

type MeshUndersideGrid = {
  rpos: Float32Array;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  invCellX: number;
  invCellY: number;
  cellStarts: Int32Array;
  triIndices: Int32Array;
};

const MESH_UNDERSIDE_GRID_DIM = 16;
const MESH_UNDERSIDE_PAD_MM = 0.15;
const MESH_UNDERSIDE_CACHE = new WeakMap<PartMesh, Map<string, MeshUndersideGrid>>();

function getMeshUndersideGrid(mesh: PartMesh, rot: V3): MeshUndersideGrid {
  const [rx, ry, rz] = rot;
  const noRot = (rx % 360) === 0 && (ry % 360) === 0 && (rz % 360) === 0;
  const key = noRot ? '0' : `${rx},${ry},${rz}`;
  let byRot = MESH_UNDERSIDE_CACHE.get(mesh);
  if (!byRot) {
    byRot = new Map();
    MESH_UNDERSIDE_CACHE.set(mesh, byRot);
  }
  const hit = byRot.get(key);
  if (hit) return hit;

  const srcPos = mesh.pos;
  const idx = mesh.idx;
  let rpos: Float32Array;
  if (noRot) {
    rpos = srcPos;
  } else {
    const m = rotMatrix(rot);
    const m0 = m[0], m1 = m[1], m2 = m[2];
    const m3 = m[3], m4 = m[4], m5 = m[5];
    const m6 = m[6], m7 = m[7], m8 = m[8];
    rpos = new Float32Array(srcPos.length);
    for (let i = 0; i < srcPos.length; i += 3) {
      const lx = srcPos[i], ly = srcPos[i + 1], lz = srcPos[i + 2];
      rpos[i] = m0 * lx + m1 * ly + m2 * lz;
      rpos[i + 1] = m3 * lx + m4 * ly + m5 * lz;
      rpos[i + 2] = m6 * lx + m7 * ly + m8 * lz;
    }
  }

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < rpos.length; i += 3) {
    const x = rpos[i], y = rpos[i + 1];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  minX -= MESH_UNDERSIDE_PAD_MM; maxX += MESH_UNDERSIDE_PAD_MM;
  minY -= MESH_UNDERSIDE_PAD_MM; maxY += MESH_UNDERSIDE_PAD_MM;
  const dim = MESH_UNDERSIDE_GRID_DIM;
  const spanX = Math.max(1e-3, maxX - minX);
  const spanY = Math.max(1e-3, maxY - minY);
  const invCellX = dim / spanX;
  const invCellY = dim / spanY;
  const cellCount = dim * dim;
  const counts = new Int32Array(cellCount);
  const triCount = (idx.length / 3) | 0;

  for (let t = 0; t < triCount; t++) {
    const i0 = idx[t * 3] * 3, i1 = idx[t * 3 + 1] * 3, i2 = idx[t * 3 + 2] * 3;
    const ax = rpos[i0], ay = rpos[i0 + 1];
    const bx = rpos[i1], by = rpos[i1 + 1];
    const cx = rpos[i2], cy = rpos[i2 + 1];
    const tMinX = Math.min(ax, bx, cx) - MESH_UNDERSIDE_PAD_MM;
    const tMaxX = Math.max(ax, bx, cx) + MESH_UNDERSIDE_PAD_MM;
    const tMinY = Math.min(ay, by, cy) - MESH_UNDERSIDE_PAD_MM;
    const tMaxY = Math.max(ay, by, cy) + MESH_UNDERSIDE_PAD_MM;
    const c0x = Math.max(0, Math.min(dim - 1, Math.floor((tMinX - minX) * invCellX)));
    const c1x = Math.max(0, Math.min(dim - 1, Math.floor((tMaxX - minX) * invCellX)));
    const c0y = Math.max(0, Math.min(dim - 1, Math.floor((tMinY - minY) * invCellY)));
    const c1y = Math.max(0, Math.min(dim - 1, Math.floor((tMaxY - minY) * invCellY)));
    for (let cyi = c0y; cyi <= c1y; cyi++) {
      const row = cyi * dim;
      for (let cxi = c0x; cxi <= c1x; cxi++) counts[row + cxi]++;
    }
  }

  const cellStarts = new Int32Array(cellCount + 1);
  for (let c = 0; c < cellCount; c++) cellStarts[c + 1] = cellStarts[c] + counts[c];
  const triIndices = new Int32Array(cellStarts[cellCount]);
  const writePos = new Int32Array(cellStarts.subarray(0, cellCount));

  for (let t = 0; t < triCount; t++) {
    const i0 = idx[t * 3] * 3, i1 = idx[t * 3 + 1] * 3, i2 = idx[t * 3 + 2] * 3;
    const ax = rpos[i0], ay = rpos[i0 + 1];
    const bx = rpos[i1], by = rpos[i1 + 1];
    const cx = rpos[i2], cy = rpos[i2 + 1];
    const tMinX = Math.min(ax, bx, cx) - MESH_UNDERSIDE_PAD_MM;
    const tMaxX = Math.max(ax, bx, cx) + MESH_UNDERSIDE_PAD_MM;
    const tMinY = Math.min(ay, by, cy) - MESH_UNDERSIDE_PAD_MM;
    const tMaxY = Math.max(ay, by, cy) + MESH_UNDERSIDE_PAD_MM;
    const c0x = Math.max(0, Math.min(dim - 1, Math.floor((tMinX - minX) * invCellX)));
    const c1x = Math.max(0, Math.min(dim - 1, Math.floor((tMaxX - minX) * invCellX)));
    const c0y = Math.max(0, Math.min(dim - 1, Math.floor((tMinY - minY) * invCellY)));
    const c1y = Math.max(0, Math.min(dim - 1, Math.floor((tMaxY - minY) * invCellY)));
    for (let cyi = c0y; cyi <= c1y; cyi++) {
      const row = cyi * dim;
      for (let cxi = c0x; cxi <= c1x; cxi++) {
        triIndices[writePos[row + cxi]++] = t * 3;
      }
    }
  }

  const entry: MeshUndersideGrid = { rpos, minX, maxX, minY, maxY, invCellX, invCellY, cellStarts, triIndices };
  if (byRot.size >= 8) byRot.clear();
  byRot.set(key, entry);
  return entry;
}

type PrevChoices = {
  heights: Record<string, number>;
  tapEdges: Record<string, number[]>;
  gapFracs: Record<string, number>;
  mstEdges: Record<string, [number, number][]>;
  exitDirs: Record<string, number>;       // key: `${partId}\0${pinName}` -> candidate dir index 0..3
  declashEdges: Record<string, number>;   // key: `${netName}\0${pinIdx}\0${foreignPartId}` -> box edge 0..3
};

type CachedGroup1Hit = {
  fault: Fault;
  shorted: boolean;
  spot: { net: string; kind: 'short' | 'close'; at: V3 };
};

type CachedGroup2Hit = {
  bestGap: number;
  bestAt: V3;
  bestKind: 'ww' | 'jj' | 'jwA' | 'jwB';
};

type FastPostCheckCache = {
  minMetalGap: number;
  jointRadius: number;
  leadLen: number;
  wireDia: number;
  partMetals: Map<string, { type: string; label: string; pos: V3; rot: V3; pwm: unknown }>;
  netMetals: Map<string, { paths: V3[][]; joints: V3[]; dia: number; tipsKey: string; connected: boolean; nm: unknown }>;
  leftover: CrossingReport[];
  group1Hits: Map<string, CachedGroup1Hit[]>;
  group2Hits: Map<string, CachedGroup2Hit>;
  meshHits: Map<string, { volume: number; at?: V3 }>;
  meshStepMm: number;
  fastMesh: boolean;
};

export type BuildWorkCounts = RouteWorkCounts & {
  meshOverlapChecks: number;
  bareMetalNetPairs: number;
};

const WORK_COUNTS_CACHE = new WeakMap<Built, BuildWorkCounts>();

export function getBuildWorkCounts(built: Built): BuildWorkCounts | undefined {
  return WORK_COUNTS_CACHE.get(built);
}

const POST_CHECK_CACHE = new WeakMap<Built, FastPostCheckCache>();

function sameV3Exact(a: V3, b: V3): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function samePointsExact(a: readonly V3[], b: readonly V3[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i][0] !== b[i][0] || a[i][1] !== b[i][1] || a[i][2] !== b[i][2]) return false;
  }
  return true;
}

function samePathsExact(a: readonly V3[][], b: readonly V3[][]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!samePointsExact(a[i], b[i])) return false;
  }
  return true;
}

const PREV_STORE = new WeakMap<Built, PrevChoices>();

interface WorkPart {
  id: string;
  type: string;
  label: string;
  pos: V3;
  rot: V3;
  meta: PartMeta | undefined;
  upright: boolean;
  wtop: number;
  wbot: number;
  wbox: Box4 | null;
  wbox3: Box6 | null;
  isDisplay: boolean;
}

function partName(p: WorkPart): string {
  return p.label && p.label !== p.id ? `${p.label} (${p.id})` : p.id;
}

function netKind(name: string): Net['kind'] {
  if (GND_NET_RE.test(name)) return 'gnd';
  if (PWR_NET_RE.test(name)) return 'pwr';
  return 'signal';
}

function pinPositions(meta: PartMeta, leadLen: number): [string, V3][] {
  if (leadLen === 5.0 || meta.footprint !== undefined) {
    return meta.pins;
  }
  // Procedural parts were exported at lead_len=5.0
  return meta.pins.map(([name, [x, y, z]]) => {
    if (z === -5.0) return [name, [x, y, -leadLen]];
    if (z === 0.0 && Math.abs(y) === 7.0) {
      return [name, [x, Math.sign(y) * (2.0 + leadLen), 0.0]];
    }
    return [name, [x, y, z]];
  });
}

function resolvePin(p: WorkPart, pinName: string, leadLen: number): V3 | null {
  if (!p.meta) return null;
  const pins = pinPositions(p.meta, leadLen);
  for (const [name, pt] of pins) {
    if (name === pinName) return pt;
  }
  if (p.type === 'power') {
    const lz = -leadLen;
    return GND_NAMES.has(pinName.toUpperCase()) ? [1.27, 0.0, lz] : [-1.27, 0.0, lz];
  }
  return null;
}

function adjustProceduralPt(pt: V3, leadLen: number): V3 {
  if (pt[2] === -5.0) return [pt[0], pt[1], -leadLen];
  if (pt[2] === 0.0 && Math.abs(pt[1]) === 7.0) {
    return [pt[0], Math.sign(pt[1]) * (2.0 + leadLen), 0.0];
  }
  return pt;
}

function resolvePinLegLocal(p: WorkPart, pinName: string, leadLen: number): PinLeg | null {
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

/** Exact minimum distance between 3D segments p1-p2 and p3-p4, plus midpoint between closest points. */
function segClosest(p1: V3, p2: V3, p3: V3, p4: V3): [number, V3] {
  const d12x = p2[0] - p1[0], d12y = p2[1] - p1[1], d12z = p2[2] - p1[2];
  const d34x = p4[0] - p3[0], d34y = p4[1] - p3[1], d34z = p4[2] - p3[2];
  const rx = p1[0] - p3[0], ry = p1[1] - p3[1], rz = p1[2] - p3[2];
  const a = d12x * d12x + d12y * d12y + d12z * d12z;
  const e = d34x * d34x + d34y * d34y + d34z * d34z;
  const f = d34x * rx + d34y * ry + d34z * rz;

  let s = 0.0, t = 0.0;
  if (a < 1e-10 && e < 1e-10) {
    s = 0.0; t = 0.0;
  } else if (a < 1e-10) {
    t = Math.max(0.0, Math.min(1.0, f / e));
  } else {
    const c = d12x * rx + d12y * ry + d12z * rz;
    if (e < 1e-10) {
      s = Math.max(0.0, Math.min(1.0, -c / a));
    } else {
      const b = d12x * d34x + d12y * d34y + d12z * d34z;
      const denom = a * e - b * b;
      s = Math.abs(denom) > 1e-10 ? Math.max(0.0, Math.min(1.0, (b * f - c * e) / denom)) : 0.0;
      t = Math.max(0.0, Math.min(1.0, (b * s + f) / e));
      s = Math.max(0.0, Math.min(1.0, (b * t - c) / a));
      t = Math.max(0.0, Math.min(1.0, (b * s + f) / e));
    }
  }
  const q1x = p1[0] + s * d12x, q1y = p1[1] + s * d12y, q1z = p1[2] + s * d12z;
  const q2x = p3[0] + t * d34x, q2y = p3[1] + t * d34y, q2z = p3[2] + t * d34z;
  const dx = q1x - q2x, dy = q1y - q2y, dz = q1z - q2z;
  return [
    Math.sqrt(dx * dx + dy * dy + dz * dz),
    [(q1x + q2x) * 0.5, (q1y + q2y) * 0.5, (q1z + q2z) * 0.5],
  ];
}

function autoDisplayRot(meta: PartMeta, leadLen: number): V3 {
  const pts = pinPositions(meta, leadLen).map(([, pt]) => pt);
  if (pts.length < 2) return [...AUTO_DISPLAY_ROT];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
  }
  return (maxX - minX) >= (maxY - minY) ? [...AUTO_DISPLAY_ROT_ROW] : [...AUTO_DISPLAY_ROT];
}

function boardBox(p: WorkPart, pad = 0.0): Box4 {
  const fp = p.meta!.footprint!;
  const [x0, x1, y0, y1] = fp;
  const [px, py] = p.pos;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const x of [x0, x1]) {
    for (const y of [y0, y1]) {
      const c = rotPt(p.rot, [x, y, 0.0]);
      const wx = px + c[0], wy = py + c[1];
      if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy; if (wy > maxY) maxY = wy;
    }
  }
  return [minX - pad, maxX + pad, minY - pad, maxY + pad];
}

function boxesOverlap(a: Box4, b: Box4): boolean {
  return a[0] < b[1] && b[0] < a[1] && a[2] < b[3] && b[2] < a[3];
}

function overlapFrac(a: Box4, b: Box4): number {
  const w = Math.min(a[1], b[1]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[2], b[2]);
  if (w <= 0 || h <= 0) return 0.0;
  const area = Math.min((a[1] - a[0]) * (a[3] - a[2]), (b[1] - b[0]) * (b[3] - b[2]));
  return (w * h) / area;
}

function worldPinXYs(p: WorkPart, leadLen: number): [number, number][] {
  const [px, py] = p.pos;
  return pinPositions(p.meta!, leadLen).map(([, pt]) => {
    const w = rotPt(p.rot, pt);
    return [px + w[0], py + w[1]];
  });
}

function tupleMin3(cands: [number, number, number][]): [number, number, number] {
  let best = cands[0];
  for (let i = 1; i < cands.length; i++) {
    const c = cands[i];
    if (
      c[0] < best[0] ||
      (c[0] === best[0] && (c[1] < best[1] || (c[1] === best[1] && c[2] < best[2])))
    ) {
      best = c;
    }
  }
  return best;
}

function uncoverPins(p: WorkPart, lowers: WorkPart[], leadLen: number): void {
  for (let iter = 0; iter < 4; iter++) {
    const box = boardBox(p, STACK_PIN_MARGIN);
    const covered: [number, number][] = [];
    for (const lo of lowers) {
      for (const [x, y] of worldPinXYs(lo, leadLen)) {
        if (box[0] < x && x < box[1] && box[2] < y && y < box[3]) {
          covered.push([x, y]);
        }
      }
    }
    if (covered.length === 0) return;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [x, y] of covered) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    const [d, sx, sy] = tupleMin3([
      [maxX - box[0], 1, 0],
      [box[1] - minX, -1, 0],
      [maxY - box[2], 0, 1],
      [box[3] - minY, 0, -1],
    ]);
    p.pos = [p.pos[0] + sx * d, p.pos[1] + sy * d, p.pos[2]];
  }
}

function slideClear(p: WorkPart, others: WorkPart[]): void {
  for (let iter = 0; iter < 4; iter++) {
    const box = boardBox(p, 1.0);
    let hit: Box4 | null = null;
    for (const o of others) {
      const ob = boardBox(o, 1.0);
      if (boxesOverlap(box, ob)) {
        hit = ob;
        break;
      }
    }
    if (hit === null) return;
    const [d, sx, sy] = tupleMin3([
      [hit[1] - box[0] + 0.1, 1, 0],
      [box[1] - hit[0] + 0.1, -1, 0],
      [hit[3] - box[2] + 0.1, 0, 1],
      [box[3] - hit[2] + 0.1, 0, -1],
    ]);
    p.pos = [p.pos[0] + sx * d, p.pos[1] + sy * d, p.pos[2]];
  }
}

function stackBoards(workParts: WorkPart[], cfg: Record<string, unknown>, leadLen: number): void {
  if (cfg.stack === false) return;
  const boards: WorkPart[] = [];
  for (const p of workParts) {
    if (!p.meta || p.meta.exit_style !== 'vertical') continue;
    if (p.meta.display || p.upright) continue;
    boards.push(p);
  }
  if (boards.length < 2) return;
  const force = cfg.stack === true;
  boards.sort((a, b) => {
    const ba = boardBox(a), bb = boardBox(b);
    return (bb[1] - bb[0]) * (bb[3] - bb[2]) - (ba[1] - ba[0]) * (ba[3] - ba[2]);
  });
  const base = boards[0];
  const stack: WorkPart[] = [base];
  let top = base.pos[2] + base.meta!.top_z;
  for (let i = 1; i < boards.length; i++) {
    const p = boards[i];
    const pbox = boardBox(p);
    let frac = 0.0;
    for (const s of stack) {
      const f = overlapFrac(pbox, boardBox(s));
      if (f > frac) frac = f;
    }
    if (force || frac >= STACK_MIN_OVERLAP) {
      p.pos = [p.pos[0], p.pos[1], top + STACK_GAP];
      uncoverPins(p, stack, leadLen);
      stack.push(p);
      top = p.pos[2] + p.meta!.top_z;
    } else if (
      frac > 0.0 ||
      boards.some(o => o !== p && boxesOverlap(boardBox(p, 1.0), boardBox(o, 1.0)))
    ) {
      slideClear(p, boards.filter(o => o !== p));
    }
  }
}

function frontDisplays(workParts: WorkPart[]): void {
  const disp: WorkPart[] = [];
  const others: WorkPart[] = [];
  for (const p of workParts) {
    if (!p.meta || p.meta.exit_style !== 'vertical') continue;
    if (p.meta.display) disp.push(p);
    else others.push(p);
  }
  if (disp.length === 0 || others.length === 0) return;
  const boxes = others.map(o => boardBox(o));
  const union: Box4 = [
    Math.min(...boxes.map(b => b[0])),
    Math.max(...boxes.map(b => b[1])),
    Math.min(...boxes.map(b => b[2])),
    Math.max(...boxes.map(b => b[3])),
  ];
  for (const d of disp) {
    const bb = placedBox3(d.pos, d.rot, d.meta!.box);
    const dbox: Box4 = [bb[0], bb[1], bb[2], bb[3]];
    if (!boxesOverlap(dbox, union)) continue;
    const g = rotPt(d.rot, [0.0, 0.0, 1.0]);
    const ax = Math.abs(g[1]) >= Math.abs(g[0]) ? 1 : 0;
    const lo = ax ? dbox[2] : dbox[0];
    const hi = ax ? dbox[3] : dbox[1];
    const ulo = ax ? union[2] : union[0];
    const uhi = ax ? union[3] : union[1];
    const delta = g[ax] < 0 ? (ulo - DISPLAY_STANDOFF) - hi : (uhi + DISPLAY_STANDOFF) - lo;
    d.pos = ax === 0 ? [d.pos[0] + delta, d.pos[1], d.pos[2]] : [d.pos[0], d.pos[1] + delta, d.pos[2]];
  }
}

function declutterBodies(workParts: WorkPart[], gap = 2.0, passes = 12): void {
  const parts = workParts.filter(p => p.meta !== undefined);
  // Compute footprint area from rotated local box so identical parts at different XY positions don't flip on 1-ULP translation noise
  const localAreas = parts.map(p => {
    const lb = placedBox3([0, 0, 0], p.rot, p.meta!.box);
    return (lb[1] - lb[0]) * (lb[3] - lb[2]);
  });
  for (let pass = 0; pass < passes; pass++) {
    const boxes = parts.map(p => placedBox3(p.pos, p.rot, p.meta!.box));
    let moved = false;
    for (let i = 0; i < parts.length; i++) {
      for (let j = i + 1; j < parts.length; j++) {
        const a = boxes[i], c = boxes[j];
        const ox = Math.min(a[1], c[1]) - Math.max(a[0], c[0]);
        const oy = Math.min(a[3], c[3]) - Math.max(a[2], c[2]);
        const oz = Math.min(a[5], c[5]) - Math.max(a[4], c[4]);
        if (ox <= 0 || oy <= 0 || oz <= 0) continue;
        const iSmaller = localAreas[i] < localAreas[j];
        const mover = iSmaller ? parts[i] : parts[j];
        const mb = iSmaller ? a : c;
        const ob = iSmaller ? c : a;
        const mcx = (mb[0] + mb[1]) / 2, mcy = (mb[2] + mb[3]) / 2;
        const ocx = (ob[0] + ob[1]) / 2, ocy = (ob[2] + ob[3]) / 2;
        if (ox <= oy) {
          const d = (ox + gap) * (mcx >= ocx ? 1 : -1);
          mover.pos = [mover.pos[0] + d, mover.pos[1], mover.pos[2]];
        } else {
          const d = (oy + gap) * (mcy >= ocy ? 1 : -1);
          mover.pos = [mover.pos[0], mover.pos[1] + d, mover.pos[2]];
        }
        moved = true;
      }
    }
    if (!moved) break;
  }
}

function computeGutter(spec: Spec, workParts: WorkPart[]): Gutter {
  const cfg = spec.config ?? {};
  if (cfg.shape !== 'flat-board') return null;
  const frontDir = typeof cfg.front_dir === 'string' ? cfg.front_dir : '-y';
  const offset = typeof cfg.gutter_offset_mm === 'number' ? cfg.gutter_offset_mm : 10.0;
  if (frontDir.includes('y')) {
    const ys = workParts.map(p => p.pos[1]);
    const val = frontDir.startsWith('-') ? Math.max(...ys) + offset : Math.min(...ys) - offset;
    return [1, val];
  }
  if (frontDir.includes('x')) {
    const xs = workParts.map(p => p.pos[0]);
    const val = frontDir.startsWith('-') ? Math.max(...xs) + offset : Math.min(...xs) - offset;
    return [0, val];
  }
  return null;
}

function exitInsideBody(ex: number, ey: number, myId: string, allParts: WorkPart[]): boolean {
  for (const other of allParts) {
    if (other.id === myId) continue;
    const otherR = other.meta ? other.meta.clear_r : 0.0;
    if (otherR <= 0) continue;
    const dx = ex - other.pos[0], dy = ey - other.pos[1];
    if (dx * dx + dy * dy < otherR * otherR) return true;
  }
  return false;
}

function worldPinExit(
  p: WorkPart,
  pinName: string,
  leadLen: number,
  allParts: WorkPart[],
  avoidY: AvoidY,
  backYSign: number,
  prevDirIdx: number | undefined,
  exitDirsOut: Record<string, number>,
): [V3, V3] | null {
  const coords = resolvePin(p, pinName, leadLen);
  if (coords === null) return null;
  const [px, py, pz] = p.pos;
  const meta = p.meta;

  if (meta && meta.actuator_top) {
    const w = pinPositions(meta, leadLen).map(([, q]) => rotPt(p.rot, q));
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const q of w) {
      if (q[0] < minX) minX = q[0]; if (q[0] > maxX) maxX = q[0];
      if (q[1] < minY) minY = q[1]; if (q[1] > maxY) maxY = q[1];
    }
    const [lx, ly, lz] = rotPt(p.rot, coords);
    const half = meta.clear_r + BODY_CLEARANCE;
    let exitPt: V3;
    if ((maxX - minX) >= (maxY - minY)) {
      const s = ly >= 0 ? 1.0 : -1.0;
      exitPt = [px + lx, py + ly + s * half, pz + lz];
    } else {
      const s = lx >= 0 ? 1.0 : -1.0;
      exitPt = [px + lx + s * half, py + ly, pz + lz];
    }
    return [[px + lx, py + ly, pz + lz], exitPt];
  }

  if (meta && meta.exit_style === 'vertical') {
    const [lx, ly, lz] = rotPt(p.rot, coords);
    const ndir = meta.display ? rotPt(p.rot, [0.0, 0.0, -1.0]) : rotPt(p.rot, [0.0, 0.0, 1.0]);
    const reach = meta.display ? 6.0 : meta.top_z - lz + WIRE_CLEARANCE;
    const tip: V3 = [px + lx, py + ly, pz + lz];
    const exitPt: V3 = [
      tip[0] + ndir[0] * reach,
      tip[1] + ndir[1] * reach,
      tip[2] + ndir[2] * reach,
    ];
    return [tip, exitPt];
  }

  const [lx, ly, lz] = rotPt(p.rot, coords);
  const bodyR = meta ? meta.clear_r : 0.0;
  const dist = Math.sqrt(lx * lx + ly * ly);
  let exitPt: V3;
  if (dist > 0.1) {
    const ux0 = lx / dist, uy0 = ly / dist;
    const clearDist = Math.max(dist, bodyR) + BODY_CLEARANCE;
    const dirs: [number, number][] = [
      [ux0, uy0],
      [-uy0, ux0],
      [uy0, -ux0],
      [-ux0, -uy0],
    ];
    let chosenIdx = 0;
    if (prevDirIdx !== undefined && prevDirIdx >= 0 && prevDirIdx < 4) {
      const [cux, cuy] = dirs[prevDirIdx];
      if (!exitInsideBody(px + cux * clearDist, py + cuy * clearDist, p.id, allParts)) {
        chosenIdx = prevDirIdx;
      } else {
        for (let k = 0; k < 4; k++) {
          if (!exitInsideBody(px + dirs[k][0] * clearDist, py + dirs[k][1] * clearDist, p.id, allParts)) {
            chosenIdx = k;
            break;
          }
        }
      }
    } else if (exitInsideBody(px + ux0 * clearDist, py + uy0 * clearDist, p.id, allParts)) {
      for (let k = 1; k < 4; k++) {
        if (!exitInsideBody(px + dirs[k][0] * clearDist, py + dirs[k][1] * clearDist, p.id, allParts)) {
          chosenIdx = k;
          break;
        }
      }
    }
    exitDirsOut[`${p.id}\0${pinName}`] = chosenIdx;
    exitPt = [px + dirs[chosenIdx][0] * clearDist, py + dirs[chosenIdx][1] * clearDist, pz + lz];
  } else {
    exitPt = [px, py - bodyR - BODY_CLEARANCE, pz + lz];
  }
  if (avoidY && avoidY[0] <= exitPt[1] && exitPt[1] <= avoidY[1]) {
    const clearY = backYSign > 0 ? avoidY[1] + 1.0 : avoidY[0] - 1.0;
    exitPt = [exitPt[0], clearY, exitPt[2]];
  }
  return [[px + lx, py + ly, pz + lz], exitPt];
}

function tapAxis(p: WorkPart, leadLen: number): 'x' | 'y' | null {
  if (!p.meta || p.meta.exit_style !== 'vertical' || p.meta.display) return null;
  const w = pinPositions(p.meta, leadLen).map(([, pt]) => rotPt(p.rot, pt));
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const pt of w) {
    if (pt[0] < minX) minX = pt[0]; if (pt[0] > maxX) maxX = pt[0];
    if (pt[1] < minY) minY = pt[1]; if (pt[1] > maxY) maxY = pt[1];
  }
  return (maxX - minX) >= (maxY - minY) ? 'y' : 'x';
}

function tapVia(
  ex: V3,
  axis: 'x' | 'y' | null,
  frameRect: Rect4,
  boardBoxes: Box4[],
  occupied: [number, number][],
): [number, number] | null {
  if (axis === null) return null;
  const k = axis === 'x' ? 0 : 1;
  const lo = k === 0 ? frameRect[0] : frameRect[1];
  const hi = k === 0 ? frameRect[2] : frameRect[3];
  const s = (hi - ex[k]) <= (ex[k] - lo) ? 1 : -1;
  const v: [number, number] = [ex[0], ex[1]];
  v[k] += s * 2.5;
  for (let iter = 0; iter < 8; iter++) {
    let hit: Box4 | null = null;
    for (const b of boardBoxes) {
      if (b[0] - 2 < v[0] && v[0] < b[1] + 2 && b[2] - 2 < v[1] && v[1] < b[3] + 2) {
        hit = b;
        break;
      }
    }
    if (hit !== null) {
      const edge = k === 0 ? (s > 0 ? hit[1] : hit[0]) : (s > 0 ? hit[3] : hit[2]);
      v[k] = edge + s * 2.5;
      continue;
    }
    if (occupied.some(([ox, oy]) => Math.hypot(v[0] - ox, v[1] - oy) < 2.2)) {
      v[k] += s * 1.5;
      continue;
    }
    break;
  }
  return [v[0], v[1]];
}

function xySpan(pts: V3[]): number {
  let maxD = 0.0;
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const dx = pts[i][0] - pts[j][0];
      const dy = pts[i][1] - pts[j][1];
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > maxD) maxD = d;
    }
  }
  return maxD;
}

function pathClearanceH(exitPts: V3[], allParts: WorkPart[], gutter: Gutter): number {
  if (exitPts.length === 0) return WIRE_CLEARANCE;
  let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
  for (const p of exitPts) {
    if (p[0] < xMin) xMin = p[0]; if (p[0] > xMax) xMax = p[0];
    if (p[1] < yMin) yMin = p[1]; if (p[1] > yMax) yMax = p[1];
  }
  xMin -= 5; xMax += 5; yMin -= 5; yMax += 5;
  if (gutter) {
    const [gax, gval] = gutter;
    if (gax === 1) {
      yMin = Math.min(yMin, gval - 5);
      yMax = Math.max(yMax, gval + 5);
    } else {
      xMin = Math.min(xMin, gval - 5);
      xMax = Math.max(xMax, gval + 5);
    }
  }
  let top = 0.0;
  for (const p of allParts) {
    if (p.isDisplay) continue;
    const [bx, by] = p.pos;
    if (xMin <= bx && bx <= xMax && yMin <= by && by <= yMax) {
      if (p.wtop > top) top = p.wtop;
    }
  }
  return top + WIRE_CLEARANCE;
}

function segHitsBox(a: V3, b: V3, box: Box4, m: number): boolean {
  const x0 = box[0] - m, x1 = box[1] + m, y0 = box[2] - m, y1 = box[3] + m;
  const steps = Math.max(2, Math.trunc(Math.hypot(b[0] - a[0], b[1] - a[1])) + 1);
  for (let t = 0; t <= steps; t++) {
    const x = a[0] + (b[0] - a[0]) * t / steps;
    const y = a[1] + (b[1] - a[1]) * t / steps;
    if (x0 <= x && x <= x1 && y0 <= y && y <= y1) return true;
  }
  return false;
}

/** Check whether all `tips` are connected into a single component via `paths`. */
function isNetConnected(tips: V3[], paths: V3[][]): boolean {
  if (tips.length < 2) return false;
  if (paths.length === 0) return false;
  const nP = paths.length;
  const adj: number[][] = Array.from({ length: nP }, () => []);
  const tol = 0.08;

  const pBoxes = new Float64Array(nP * 6);
  for (let i = 0; i < nP; i++) {
    const poly = paths[i];
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let k = 0; k < poly.length; k++) {
      const pt = poly[k];
      if (pt[0] < x0) x0 = pt[0]; if (pt[0] > x1) x1 = pt[0];
      if (pt[1] < y0) y0 = pt[1]; if (pt[1] > y1) y1 = pt[1];
      if (pt[2] < z0) z0 = pt[2]; if (pt[2] > z1) z1 = pt[2];
    }
    const off = i * 6;
    pBoxes[off] = x0; pBoxes[off + 1] = x1;
    pBoxes[off + 2] = y0; pBoxes[off + 3] = y1;
    pBoxes[off + 4] = z0; pBoxes[off + 5] = z1;
  }

  const polyTouch = (pa: V3[], pb: V3[]): boolean => {
    for (let i = 0; i < pa.length - 1; i++) {
      const a0 = pa[i], a1 = pa[i + 1];
      const ax0 = (a0[0] < a1[0] ? a0[0] : a1[0]) - tol, ax1 = (a0[0] > a1[0] ? a0[0] : a1[0]) + tol;
      const ay0 = (a0[1] < a1[1] ? a0[1] : a1[1]) - tol, ay1 = (a0[1] > a1[1] ? a0[1] : a1[1]) + tol;
      const az0 = (a0[2] < a1[2] ? a0[2] : a1[2]) - tol, az1 = (a0[2] > a1[2] ? a0[2] : a1[2]) + tol;
      for (let j = 0; j < pb.length - 1; j++) {
        const b0 = pb[j], b1 = pb[j + 1];
        if ((b0[0] > ax1 && b1[0] > ax1) || (b0[0] < ax0 && b1[0] < ax0)) continue;
        if ((b0[1] > ay1 && b1[1] > ay1) || (b0[1] < ay0 && b1[1] < ay0)) continue;
        if ((b0[2] > az1 && b1[2] > az1) || (b0[2] < az0 && b1[2] < az0)) continue;
        if (segMinDist(a0, a1, b0, b1) < tol) return true;
      }
    }
    return false;
  };

  for (let i = 0; i < nP; i++) {
    const aOff = i * 6;
    const ax0 = pBoxes[aOff] - tol, ax1 = pBoxes[aOff + 1] + tol;
    const ay0 = pBoxes[aOff + 2] - tol, ay1 = pBoxes[aOff + 3] + tol;
    const az0 = pBoxes[aOff + 4] - tol, az1 = pBoxes[aOff + 5] + tol;
    for (let j = i + 1; j < nP; j++) {
      const bOff = j * 6;
      if (pBoxes[bOff + 1] < ax0 || pBoxes[bOff] > ax1) continue;
      if (pBoxes[bOff + 3] < ay0 || pBoxes[bOff + 2] > ay1) continue;
      if (pBoxes[bOff + 5] < az0 || pBoxes[bOff + 4] > az1) continue;
      if (polyTouch(paths[i], paths[j])) {
        adj[i].push(j);
        adj[j].push(i);
      }
    }
  }

  // Assign each tip to a polyline that touches it
  const tipPoly: number[] = [];
  for (const tip of tips) {
    let found = -1;
    for (let i = 0; i < nP; i++) {
      const off = i * 6;
      if (tip[0] < pBoxes[off] - tol || tip[0] > pBoxes[off + 1] + tol) continue;
      if (tip[1] < pBoxes[off + 2] - tol || tip[1] > pBoxes[off + 3] + tol) continue;
      if (tip[2] < pBoxes[off + 4] - tol || tip[2] > pBoxes[off + 5] + tol) continue;
      const pa = paths[i];
      for (let k = 0; k < pa.length - 1; k++) {
        if (segMinDist(tip, tip, pa[k], pa[k + 1]) < tol) {
          found = i;
          break;
        }
      }
      if (found !== -1) break;
    }
    if (found === -1) return false;
    tipPoly.push(found);
  }

  // BFS from tipPoly[0]
  const vis = new Uint8Array(nP);
  const q: number[] = [tipPoly[0]];
  vis[tipPoly[0]] = 1;
  while (q.length > 0) {
    const u = q.pop()!;
    for (const v of adj[u]) {
      if (!vis[v]) {
        vis[v] = 1;
        q.push(v);
      }
    }
  }
  return tipPoly.every(pi => vis[pi] === 1);
}

/** Distance from segment (a, b) clipped to |dot(p - hole, normal)| <= 1.0 to hole point. Returns Infinity if outside band. */
function distSegToBoardHole(a: V3, b: V3, hole: V3, normal: V3): number {
  const da = dot3([a[0] - hole[0], a[1] - hole[1], a[2] - hole[2]], normal);
  const db = dot3([b[0] - hole[0], b[1] - hole[1], b[2] - hole[2]], normal);
  const band = 1.0;
  if (da > band && db > band) return Infinity;
  if (da < -band && db < -band) return Infinity;

  let t0 = 0, t1 = 1;
  const dd = db - da;
  if (Math.abs(dd) > 1e-12) {
    const ta = (-band - da) / dd;
    const tb = (band - da) / dd;
    const lo = Math.min(ta, tb), hi = Math.max(ta, tb);
    if (lo > t0) t0 = lo;
    if (hi < t1) t1 = hi;
    if (t0 > t1) return Infinity;
  }
  const ca: V3 = [
    a[0] + (b[0] - a[0]) * t0,
    a[1] + (b[1] - a[1]) * t0,
    a[2] + (b[2] - a[2]) * t0,
  ];
  const cb: V3 = [
    a[0] + (b[0] - a[0]) * t1,
    a[1] + (b[1] - a[1]) * t1,
    a[2] + (b[2] - a[2]) * t1,
  ];
  return segMinDist(ca, cb, hole, hole);
}

export function build(rawSpec: Spec, rawParts: Parts, rawOpts: BuildOpts): Built {
  const tStart = performance.now();
  const resolvedHeaders = applyHeaderPins(rawSpec, rawParts, rawOpts.meshes);
  const spec = resolvedHeaders.spec;
  const parts = resolvedHeaders.parts;
  const opts = resolvedHeaders.meshes === rawOpts.meshes ? rawOpts : { ...rawOpts, meshes: resolvedHeaders.meshes };
  const faults: Fault[] = [];

  const defaults = spec.defaults ?? {};
  const leadLen = typeof defaults.lead_len_mm === 'number' ? defaults.lead_len_mm : 5.0;
  const rawDia = typeof defaults.wire_dia_mm === 'number' ? defaults.wire_dia_mm : MIN_WIRE_DIA;
  const wireDia = Math.max(rawDia, MIN_WIRE_DIA);
  const cfg = spec.config ?? {};
  const isPlaced = Boolean(cfg.placed);

  const prevChoices: PrevChoices | undefined =
    opts.mode === 'fast' && opts.prev
      ? (PREV_STORE.get(opts.prev) ?? {
          heights: opts.prev.heights,
          tapEdges: {},
          gapFracs: {},
          mstEdges: {},
          exitDirs: {},
          declashEdges: {},
        })
      : undefined;

  // Clone parts so input spec is never mutated
  const workParts: WorkPart[] = spec.parts.map((sp: SpecPart) => {
    const meta = parts[sp.type];
    const rot: V3 = sp.rot ? [sp.rot[0], sp.rot[1], sp.rot[2]] : [0.0, 0.0, 0.0];
    const pos: V3 = [sp.pos[0], sp.pos[1], sp.pos[2]];
    if (!meta) {
      const disp = sp.label && sp.label !== sp.id ? `${sp.label} (${sp.id})` : sp.id;
      faults.push({
        kind: 'unknown',
        text: `${disp} uses an unknown part type "${sp.type}".`,
        nets: [],
        parts: [sp.id],
      });
    }
    return {
      id: sp.id,
      type: sp.type,
      label: typeof sp.label === 'string' && sp.label.length > 0 ? sp.label : sp.id,
      pos,
      rot,
      meta,
      upright: false,
      wtop: pos[2] + (meta ? meta.top_z : 0.0),
      wbot: pos[2],
      wbox: null,
      wbox3: null,
      isDisplay: meta ? meta.display : false,
    };
  });

  // Computed BEFORE placement passes (matches circuit_gen.py)
  const gutter = computeGutter(spec, workParts);
  const btnYs = workParts.filter(p => p.type === 'button').map(p => p.pos[1]);
  const avoidY: AvoidY = btnYs.length > 0
    ? [Math.min(...btnYs) - BUTTON_W / 2, Math.max(...btnYs) + BUTTON_W / 2]
    : null;
  const frontDir = typeof cfg.front_dir === 'string' ? cfg.front_dir : '-y';
  const backYSign = frontDir === '+y' ? -1 : 1;

  // Auto display / upright rotation (always runs when rot == 0,0,0)
  for (const p of workParts) {
    if (!p.meta) continue;
    if (p.rot[0] !== 0 || p.rot[1] !== 0 || p.rot[2] !== 0) continue;
    if (p.meta.display || p.meta.upright) {
      p.rot = autoDisplayRot(p.meta, leadLen);
      p.upright = true;
    }
  }

  // Placement passes
  const useLegacyHarness = opts.routing === 'harness';
  const routerStyle: RouterStyle = opts.style ?? (isRouterStyle(spec.config?.style) ? spec.config.style : 'minimal');
  const doArrange = opts.arrange && !isPlaced;
  if (doArrange) {
    stackBoards(workParts, cfg, leadLen);
    frontDisplays(workParts);
    declutterBodies(workParts);
  }

  // In 'lighthouse' style, lift grounded LEDs onto staggered heights so each stands on its own ground mast!
  if (!useLegacyHarness && routerStyle === 'lighthouse') {
    const gndLeds = new Set(groundedLedPartIds(spec));
    let mastIdx = 0;
    for (const p of workParts) {
      if (gndLeds.has(p.id)) {
        const lift = LIGHTHOUSE_MAST_LIFTS_MM[mastIdx++ % LIGHTHOUSE_MAST_LIFTS_MM.length];
        if (p.pos[2] <= 8.0) {
          p.pos = [p.pos[0], p.pos[1], p.pos[2] + lift];
        }
      }
    }
  }

  // World boxes for all known parts
  const partById = new Map<string, WorkPart>();
  for (const p of workParts) {
    partById.set(p.id, p);
    if (p.meta) {
      const bb = placedBox3(p.pos, p.rot, p.meta.box);
      p.wbox3 = bb;
      p.wtop = bb[5];
      p.wbot = bb[4];
      p.wbox = [bb[0], bb[1], bb[2], bb[3]];
      p.isDisplay = p.meta.display;
    }
  }

  // Bare lithium-cell safety faults (both routers)
  const lithiumCells = workParts.filter(p => p.type === 'cell18650');
  for (const cell of lithiumCells) {
    const localPlus = resolvePin(cell, '+', leadLen);
    let plusWorld: V3 = [cell.pos[0], cell.pos[1], cell.pos[2]];
    if (localPlus) {
      const rotPlus = rotPt(cell.rot, localPlus);
      plusWorld = [cell.pos[0] + rotPlus[0], cell.pos[1] + rotPlus[1], cell.pos[2] + rotPlus[2]];
    }
    faults.push({
      kind: 'power',
      extra: true,
      text: 'The 18650 is wired bare: it needs a holder, a fuse and protection before anything is soldered.',
      nets: [],
      parts: [cell.id],
      at: plusWorld,
    });
  }
  if (lithiumCells.length > 1) {
    faults.push({
      kind: 'power',
      extra: true,
      text: 'More than one lithium cell is not supported yet.',
      nets: [],
      parts: lithiumCells.map(cell => cell.id),
    });
  }

  // Evaluate moving wire assemblies & swept keepouts from current placed part poses
  const specWithPlaced: Spec = {
    ...spec,
    parts: spec.parts.map((sp, idx) => ({
      ...sp,
      pos: workParts[idx].pos,
      rot: workParts[idx].rot,
    })),
  };
  const builtKinetic = buildKinetic(specWithPlaced);
  const kineticMotorId = isKineticSpec(spec.kinetic) ? spec.kinetic.motorPartId : null;

  // Collect every pin, leg, and wire-exit zone across all parts so support posts never short a pin or wire exit.
  const allPinZones: { partId: string; tip: V3; segs: [V3, V3][] }[] = [];
  for (const q of workParts) {
    if (!q.meta) continue;
    for (const [pinName, rawLocal] of q.meta.pins) {
      const localTip = resolvePin(q, pinName, leadLen) ?? rawLocal;
      const wTip = rotPt(q.rot, localTip);
      const tip: V3 = [q.pos[0] + wTip[0], q.pos[1] + wTip[1], q.pos[2] + wTip[2]];
      const leg = resolvePinLegLocal(q, pinName, leadLen);
      const segs: [V3, V3][] = [];
      if (leg && leg.pts.length >= 2) {
        for (let k = 1; k < leg.pts.length; k++) {
          const wa = rotPt(q.rot, leg.pts[k - 1]);
          const wb = rotPt(q.rot, leg.pts[k]);
          segs.push([
            [q.pos[0] + wa[0], q.pos[1] + wa[1], q.pos[2] + wa[2]],
            [q.pos[0] + wb[0], q.pos[1] + wb[1], q.pos[2] + wb[2]],
          ]);
        }
      } else {
        segs.push([tip, [tip[0], tip[1], Math.min(tip[2], q.wbot)]]);
      }
      // Also guard a short vertical wire-exit corridor below the pin tip (where wires drop to run planes).
      segs.push([tip, [tip[0], tip[1], Math.max(FLOOR_Z, tip[2] - 4.0)]]);
      allPinZones.push({ partId: q.id, tip, segs });
    }
  }

  const segClearsBox6 = (a: V3, b: V3, box: Box6, margin: number): boolean => {
    const x0 = box[0] - margin, x1 = box[1] + margin;
    const y0 = box[2] - margin, y1 = box[3] + margin;
    const z0 = box[4] - margin, z1 = box[5] + margin;
    let t0 = 0, t1 = 1;
    const d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const lo = [x0, y0, z0], hi = [x1, y1, z1];
    for (let axis = 0; axis < 3; axis++) {
      if (Math.abs(d[axis]) < 1e-9) {
        if (a[axis] < lo[axis] || a[axis] > hi[axis]) return true;
      } else {
        let u0 = (lo[axis] - a[axis]) / d[axis];
        let u1 = (hi[axis] - a[axis]) / d[axis];
        if (u0 > u1) [u0, u1] = [u1, u0];
        t0 = Math.max(t0, u0);
        t1 = Math.min(t1, u1);
        if (t0 > t1) return true;
      }
    }
    return false;
  };

  // Heavy-part structural supports (computed before routing and strict bare-metal checks)
  const supports: Built['supports'] = [];
  const postClearOfAll = (ownerId: string, a: V3, b: V3, existingPosts: V3[][]): boolean => {
    const pinClearMm = BUS_WIRE_DIA * 0.5 + SOLDER_JOINT_R_MM + MIN_METAL_GAP_MM + 1.45; // >= 3.5 mm from any pin/pad/exit
    for (const pz of allPinZones) {
      if (segMinDist(a, b, pz.tip, pz.tip) < pinClearMm) return false;
      for (const [sa, sb] of pz.segs) {
        if (segMinDist(a, b, sa, sb) < pinClearMm - 0.35) return false;
      }
    }
    const bodyMargin = BUS_WIRE_DIA * 0.5 + 1.0;
    for (const other of workParts) {
      if (other.id === ownerId || !other.wbox3) continue;
      if (!segClearsBox6(a, b, other.wbox3, bodyMargin)) return false;
    }
    for (const sup of supports) {
      for (const pl of sup.paths) {
        if (pl.length >= 2 && segMinDist(a, b, pl[0], pl[pl.length - 1]) < BUS_WIRE_DIA + 0.5) return false;
      }
    }
    for (const pl of existingPosts) {
      if (pl.length >= 2 && segMinDist(a, b, pl[0], pl[pl.length - 1]) < BUS_WIRE_DIA + 0.5) return false;
    }
    return true;
  };

  // Helper: exact lowest world Z of a part's real 3D mesh triangles covering (sx, sy), or null if (sx, sy) is empty air.
  const meshUndersideAtXY = (p: WorkPart, sx: number, sy: number): number | null => {
    const mesh = opts.meshes?.[basePartType(p.type)];
    if (!mesh || mesh.idx.length === 0) return null;
    const grid = getMeshUndersideGrid(mesh, p.rot);
    const lx = sx - p.pos[0], ly = sy - p.pos[1];
    if (lx < grid.minX || lx > grid.maxX || ly < grid.minY || ly > grid.maxY) return null;
    const dim = MESH_UNDERSIDE_GRID_DIM;
    const cx = Math.max(0, Math.min(dim - 1, Math.floor((lx - grid.minX) * grid.invCellX)));
    const cy = Math.max(0, Math.min(dim - 1, Math.floor((ly - grid.minY) * grid.invCellY)));
    const cell = cy * dim + cx;
    const start = grid.cellStarts[cell];
    const end = grid.cellStarts[cell + 1];
    const rpos = grid.rpos;
    const idx = mesh.idx;
    let minZ = Infinity;
    for (let k = start; k < end; k++) {
      const ti = grid.triIndices[k];
      const i0 = idx[ti] * 3, i1 = idx[ti + 1] * 3, i2 = idx[ti + 2] * 3;
      const ax = rpos[i0], ay = rpos[i0 + 1], az = rpos[i0 + 2];
      const bx = rpos[i1], by = rpos[i1 + 1], bz = rpos[i1 + 2];
      const cxp = rpos[i2], cyp = rpos[i2 + 1], czp = rpos[i2 + 2];
      const tMinX = ax < bx ? (ax < cxp ? ax : cxp) : (bx < cxp ? bx : cxp);
      if (lx < tMinX - 0.15) continue;
      const tMaxX = ax > bx ? (ax > cxp ? ax : cxp) : (bx > cxp ? bx : cxp);
      if (lx > tMaxX + 0.15) continue;
      const tMinY = ay < by ? (ay < cyp ? ay : cyp) : (by < cyp ? by : cyp);
      if (ly < tMinY - 0.15) continue;
      const tMaxY = ay > by ? (ay > cyp ? ay : cyp) : (by > cyp ? by : cyp);
      if (ly > tMaxY + 0.15) continue;
      const v0x = bx - ax, v0y = by - ay;
      const v1x = cxp - ax, v1y = cyp - ay;
      const denom = v0x * v1y - v1x * v0y;
      if (Math.abs(denom) < 1e-7) continue;
      const qx = lx - ax, qy = ly - ay;
      const u = (qx * v1y - v1x * qy) / denom;
      const v = (v0x * qy - qx * v0y) / denom;
      if (u >= -0.05 && v >= -0.05 && u + v <= 1.05) {
        const z = az + u * (bz - az) + v * (czp - az);
        if (z < minZ) minZ = z;
      }
    }
    return Number.isFinite(minZ) ? p.pos[2] + minZ : null;
  };

  // Detect parts already held by a real stationary kinetic stand (e.g. buildSpeedBoardStand corner legs or motor cradle)
  const kineticSupportedPartIds = new Set<string>();
  if (builtKinetic) {
    if (kineticMotorId) kineticSupportedPartIds.add(kineticMotorId);
    const statPaths = builtKinetic.stationaryStructures.flatMap(s => s.paths);
    for (const p of workParts) {
      if (!p.wbox3 || !p.meta?.heavy) continue;
      const [x0, x1, y0, y1, z0, z1] = p.wbox3;
      let floorTouched = 0;
      for (const path of statPaths) {
        if (path.length < 2) continue;
        const reachesFloor = path.some(pt => pt[2] <= FLOOR_Z + 0.5);
        if (!reachesFloor) continue;
        const hitsPart = path.some(
          pt =>
            pt[0] >= x0 - 1.2 && pt[0] <= x1 + 1.2 &&
            pt[1] >= y0 - 1.2 && pt[1] <= y1 + 1.2 &&
            pt[2] >= z0 - 1.2 && pt[2] <= z1 + 1.2,
        );
        if (hitsPart) floorTouched++;
      }
      if (floorTouched >= 2) kineticSupportedPartIds.add(p.id);
    }
  }

  for (const p of workParts) {
    if (!p.meta || !p.meta.heavy || !p.wbox) continue;
    if (kineticSupportedPartIds.has(p.id)) continue;
    const [bx0, bx1, by0, by1] = p.wbox;
    const zb = p.wbot;
    const hasMesh = Boolean(opts.meshes?.[basePartType(p.type)]?.idx.length);
    // Horizontal tabbed 18650 cell sitting on or near the wood: hold with a 1.0 mm brass cradle
    // matching the moving pieces — two 28 mm side rails hugging both flanks at the cell's equator (0.00 mm touch,
    // cell cannot roll) into 4 drilled wood holes, plus two circumscribed under-belly saddle arches when elevated.
    if (
      (p.type.startsWith('cell18650-tabs') || p.type === 'cell18650-protected-tabs') &&
      zb <= FLOOR_Z + 4.5
    ) {
      const cellR = 9.15;
      const wireDia = 1.0;
      const wireR = wireDia * 0.5;
      const contactR = cellR + wireR;
      const cz = p.pos[2];
      const halfYNeg = contactR;
      const halfYPos = p.type === 'cell18650-protected-tabs' ? 9.35 + wireR : contactR;
      const toWorld = (lx: number, ly: number, z: number): V3 => {
        const w = rotPt(p.rot, [lx, ly, 0]);
        return [
          Math.round((p.pos[0] + w[0]) * 1000) / 1000,
          Math.round((p.pos[1] + w[1]) * 1000) / 1000,
          Math.round(z * 1000) / 1000,
        ];
      };
      const xL = -14.0, xR = 14.0;
      const cradlePaths: V3[][] = [
        [toWorld(xL, -halfYNeg, FLOOR_Z), toWorld(xL, -halfYNeg, cz), toWorld(xR, -halfYNeg, cz), toWorld(xR, -halfYNeg, FLOOR_Z)],
        [toWorld(xL, halfYPos, FLOOR_Z), toWorld(xL, halfYPos, cz), toWorld(xR, halfYPos, cz), toWorld(xR, halfYPos, FLOOR_Z)],
      ];
      const cradleJoints: V3[] = [];
      if (cz - cellR > FLOOR_Z + 0.5) {
        // Under-belly straps drop from the rail corners straight to the belly and run under the cell.
        // They stay outside the cell's box: a diagonal arch would cut its square corner and block a soldering iron.
        const botZ = Math.round((cz - contactR) * 1000) / 1000;
        for (const lx of [xL, xR]) {
          const sL = toWorld(lx, -halfYNeg, cz);
          const bL = toWorld(lx, -halfYNeg, botZ);
          const bR = toWorld(lx, halfYPos, botZ);
          const sR = toWorld(lx, halfYPos, cz);
          cradlePaths.push([sL, bL, bR, sR]);
          cradleJoints.push(sL, sR);
        }
      }
      supports.push({ paths: cradlePaths, joints: cradleJoints, dia: wireDia, partId: p.id, material: 'brass' });
      continue;
    }
    // If part sits directly on the wood floor (within 1.5 mm), it needs no wire stilts at all.
    if (zb <= FLOOR_Z + 1.5 && !hasMesh) continue;
    const spanX = bx1 - bx0, spanY = by1 - by0;
    if (Math.min(spanX, spanY) >= 20) {
      // Try rim positions first (iron-accessible) then step inward, verifying each post's top end actually seats
      // against real solid mesh geometry (never empty air under a knob shaft or overhang!).
      const insetLadder: [number, number][] = [
        [Math.min(2.0, spanX * 0.06), Math.min(2.0, spanY * 0.06)],
        [Math.min(4.5, spanX * 0.14), Math.min(2.0, spanY * 0.06)],
        [Math.min(2.0, spanX * 0.06), Math.min(4.5, spanY * 0.14)],
        [spanX * 0.16, spanY * 0.16],
        [spanX * 0.22, Math.min(3.0, spanY * 0.10)],
        [Math.min(3.0, spanX * 0.10), spanY * 0.22],
        [spanX * 0.22, spanY * 0.22],
        [spanX * 0.28, spanY * 0.22],
        [spanX * 0.22, spanY * 0.28],
        [spanX * 0.30, spanY * 0.30],
        [spanX * 0.36, spanY * 0.22],
        [spanX * 0.22, spanY * 0.36],
        [spanX * 0.38, spanY * 0.38],
      ];
      const cornerDirs: [number, number][] = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
      const posts: V3[][] = [];
      let restsDirectlyOnWood = false;
      for (const [dx, dy] of cornerDirs) {
        let chosen: V3[] | null = null;
        for (const [ix, iy] of insetLadder) {
          const sx = dx < 0 ? bx0 + ix : bx1 - ix;
          const sy = dy < 0 ? by0 + iy : by1 - iy;
          let topZ = zb + 0.5;
          if (hasMesh) {
            const zMesh = meshUndersideAtXY(p, sx, sy);
            // Reject empty air or elevated overhangs (> 4.5 mm above part bottom, e.g. protruding knob shafts!)
            if (zMesh === null || zMesh > zb + 4.5) continue;
            if (zMesh <= FLOOR_Z + 1.2) { restsDirectlyOnWood = true; continue; }
            topZ = zMesh + 0.4;
          }
          const dz = topZ - FLOOR_Z;
          // Only splay posts when elevated > 4.0 mm above the wood (never create nearly-flat floor stubs!)
          const extraSplay = dz > 4.0 && dz < 10.5 ? Math.ceil(Math.sqrt(10.6 * 10.6 - dz * dz) * 10) / 10 : 0;
          const footOffsets: [number, number][] = extraSplay > 0
            ? [[dx * extraSplay * 0.7071, dy * extraSplay * 0.7071], [dx * extraSplay, 0], [0, dy * extraSplay], [0, 0]]
            : [[0, 0]];
          for (const [ox, oy] of footOffsets) {
            const top: V3 = [sx, sy, topZ];
            const foot: V3 = [sx + ox, sy + oy, FLOOR_Z];
            if (postClearOfAll(p.id, top, foot, posts)) {
              chosen = [top, foot];
              break;
            }
          }
          if (chosen) break;
        }
        if (chosen) posts.push(chosen);
      }
      if (posts.length === 0 && !restsDirectlyOnWood && zb > FLOOR_Z + 1.5) {
        const xA = bx0 + spanX * 0.22, xB = bx1 - spanX * 0.22;
        const yA = by0 + spanY * 0.22, yB = by1 - spanY * 0.22;
        for (const [sx, sy] of [[xA, yA], [xB, yA], [xA, yB], [xB, yB]] as [number, number][]) {
          const zMesh = hasMesh ? meshUndersideAtXY(p, sx, sy) : zb;
          if (zMesh === null || zMesh <= FLOOR_Z + 1.2) continue;
          posts.push([[sx, sy, zMesh + 0.4], [sx, sy, FLOOR_Z]]);
        }
      }
      if (posts.length > 0) {
        const feet: V3[] = posts.map(pl => pl[1]);
        supports.push({ paths: posts, joints: feet, dia: BUS_WIRE_DIA, partId: p.id });
      }
      continue;
    }
    const cx = (bx0 + bx1) / 2;
    const cy = (by0 + by1) / 2;
    // Three posts: two posts and a single top joint are a hinge, not a stand.
    const wantCount = Math.max(spanX, spanY) >= 8 ? 3 : 1;
    const smallCandidates: [number, number][] = [
      ...(spanX >= spanY
        ? [
            [bx0 + spanX * 0.25, cy],
            [bx0 + spanX * 0.75, cy],
            [bx0 + spanX * 0.10, cy],
            [bx0 + spanX * 0.90, cy],
            [bx0 + spanX * 0.16, cy],
            [bx0 + spanX * 0.84, cy],
            // Diagonal pair: posts not in one plane with the part's top centre (a hinge otherwise).
            [bx0 + spanX * 0.25, by0 + spanY * 0.25],
            [bx1 - spanX * 0.25, by1 - spanY * 0.25],
            [bx0 + spanX * 0.25, by1 - spanY * 0.25],
            [bx1 - spanX * 0.25, by0 + spanY * 0.25],
          ] as [number, number][]
        : [
            [cx - spanX * 0.25, by0 + spanY * 0.25],
            [cx + spanX * 0.25, by1 - spanY * 0.25],
            [cx + spanX * 0.25, by0 + spanY * 0.25],
            [cx - spanX * 0.25, by1 - spanY * 0.25],
          ] as [number, number][]),
      [cx, by0 + Math.min(1.5, spanY * 0.2)],
      [cx, by1 - Math.min(1.5, spanY * 0.2)],
      [bx0 + Math.min(1.8, spanX * 0.22), by0 + Math.min(1.5, spanY * 0.2)],
      [bx1 - Math.min(1.8, spanX * 0.22), by1 - Math.min(1.5, spanY * 0.2)],
      [bx0 + Math.min(1.8, spanX * 0.22), by1 - Math.min(1.5, spanY * 0.2)],
      [bx1 - Math.min(1.8, spanX * 0.22), by0 + Math.min(1.5, spanY * 0.2)],
      [cx, cy],
    ];
    const posts: V3[][] = [];
    for (const [sx, sy] of smallCandidates) {
      if (posts.length >= wantCount) break;
      let topZ = zb + 0.5;
      if (hasMesh) {
        const zMesh = meshUndersideAtXY(p, sx, sy);
        if (zMesh === null || zMesh > zb + 4.5) continue;
        if (zMesh <= FLOOR_Z + 1.2) continue;
        topZ = zMesh + 0.4;
      }
      const top: V3 = [sx, sy, topZ];
      const foot: V3 = [sx, sy, FLOOR_Z];
      if (postClearOfAll(p.id, top, foot, posts)) posts.push([top, foot]);
    }
    if (posts.length === 0 && zb > FLOOR_Z + 1.5) {
      // Relax the zb+4.5 underside cap for tall upright boards whose pins protrude below the PCB, while STILL keeping posts clear of every pin!
      const fallbackPts: [number, number][] = spanX >= spanY
        ? [
            [bx0 + spanX * 0.10, cy],
            [bx0 + spanX * 0.90, cy],
            [bx0 + spanX * 0.25, cy],
            [bx0 + spanX * 0.75, cy],
          ]
        : [[cx, cy]];
      for (const [sx, sy] of fallbackPts) {
        if (posts.length >= wantCount) break;
        const zMesh = hasMesh ? meshUndersideAtXY(p, sx, sy) : zb;
        if (zMesh === null || zMesh <= FLOOR_Z + 1.2) continue;
        const top: V3 = [sx, sy, zMesh + 0.4];
        const foot: V3 = [sx, sy, FLOOR_Z];
        if (postClearOfAll(p.id, top, foot, posts)) posts.push([top, foot]);
      }
    }
    if (posts.length > 0) {
      const feet: V3[] = posts.map(pl => pl[1]);
      supports.push({ paths: posts, joints: feet, dia: BUS_WIRE_DIA, partId: p.id });
    }
  }

  // Overlap faults in arrange:false or placed mode
  if (!doArrange) {
    for (let i = 0; i < workParts.length; i++) {
      const a = workParts[i];
      if (!a.wbox3) continue;
      for (let j = i + 1; j < workParts.length; j++) {
        const b = workParts[j];
        if (!b.wbox3) continue;
        const ox = Math.min(a.wbox3[1], b.wbox3[1]) - Math.max(a.wbox3[0], b.wbox3[0]);
        const oy = Math.min(a.wbox3[3], b.wbox3[3]) - Math.max(a.wbox3[2], b.wbox3[2]);
        const oz = Math.min(a.wbox3[5], b.wbox3[5]) - Math.max(a.wbox3[4], b.wbox3[4]);
        if (ox > 0 && oy > 0 && oz > 0) {
          const at: V3 = [
            (Math.max(a.wbox3[0], b.wbox3[0]) + Math.min(a.wbox3[1], b.wbox3[1])) / 2,
            (Math.max(a.wbox3[2], b.wbox3[2]) + Math.min(a.wbox3[3], b.wbox3[3])) / 2,
            (Math.max(a.wbox3[4], b.wbox3[4]) + Math.min(a.wbox3[5], b.wbox3[5])) / 2,
          ];
          faults.push({
            kind: 'overlap',
            text: `${partName(a)} and ${partName(b)} are in the same place.`,
            nets: [],
            parts: [a.id, b.id],
            at,
          });
        }
      }
    }
  }

  // Resolve nets
  type NetEntry = {
    specNet: Spec['nets'][number];
    pts: V3[];
    exits: V3[];
    axes: ('x' | 'y' | null)[];
    resolvedRefs: [string, string][];
  };
  const nextExitDirs: Record<string, number> = {};
  const netData: NetEntry[] = [];

  for (const net of spec.nets) {
    const pts: V3[] = [];
    const exits: V3[] = [];
    const axes: ('x' | 'y' | null)[] = [];
    const resolvedRefs: [string, string][] = [];
    for (const [partId, pinName] of net.pins) {
      const p = partById.get(partId);
      if (!p) {
        faults.push({
          kind: 'unknown',
          text: `The ${net.name} wire points to a missing part "${partId}".`,
          nets: [net.name],
          parts: [partId],
        });
        continue;
      }
      if (!p.meta) continue;
      const localTip = resolvePin(p, pinName, leadLen);
      if (localTip === null) {
        faults.push({
          kind: 'unknown',
          text: `The ${net.name} wire points to an unknown pin "${pinName}" on ${partName(p)}.`,
          nets: [net.name],
          parts: [partId],
        });
        continue;
      }
      if (useLegacyHarness) {
        const prevDir = prevChoices?.exitDirs[`${partId}\0${pinName}`];
        const res = worldPinExit(p, pinName, leadLen, workParts, avoidY, backYSign, prevDir, nextExitDirs);
        if (res) {
          pts.push(res[0]);
          exits.push(res[1]);
          axes.push(tapAxis(p, leadLen));
          resolvedRefs.push([partId, pinName]);
        }
      } else {
        const wt = rotPt(p.rot, localTip);
        pts.push([p.pos[0] + wt[0], p.pos[1] + wt[1], p.pos[2] + wt[2]]);
        resolvedRefs.push([partId, pinName]);
      }
    }
    netData.push({ specNet: net, pts, exits, axes, resolvedRefs });
  }

  netData.sort((a, b) => xySpan(a.pts) - xySpan(b.pts));

  const minGap = wireDia + 0.8;
  const nextDeclashEdges: Record<string, number> = {};
  if (useLegacyHarness) {
    const allTips: [number, number, number][] = [];
    for (let ni = 0; ni < netData.length; ni++) {
      for (const t of netData[ni].pts) {
        allTips.push([t[0], t[1], ni]);
      }
    }

    const spreadExits = () => {
      for (let iter = 0; iter < 3; iter++) {
        let moved = false;
        const placedExits: [number, number, number][] = [...allTips];
        for (let ni = 0; ni < netData.length; ni++) {
          const { pts, exits } = netData[ni];
          for (let pi = 0; pi < exits.length; pi++) {
            let ex = exits[pi];
            for (const [ox, oy, oni] of placedExits) {
              if (oni === ni) continue;
              let dx = ex[0] - ox, dy = ex[1] - oy;
              let dist = Math.hypot(dx, dy);
              if (dist >= minGap) continue;
              if (dist < 0.01) {
                const tip = pts[pi];
                dx = ex[0] - tip[0];
                dy = ex[1] - tip[1];
                dist = Math.hypot(dx, dy) || 1.0;
              }
              const curD = Math.hypot(ex[0] - ox, ex[1] - oy);
              const scale = (minGap - curD) / dist;
              ex = [ex[0] + dx * scale, ex[1] + dy * scale, ex[2]];
              exits[pi] = ex;
              moved = true;
            }
            placedExits.push([ex[0], ex[1], ni]);
          }
        }
        if (!moved) break;
      }
    };

    const declashExits = () => {
      const declBoxes: [string, Box4][] = workParts
        .filter(p => p.wbox !== null && !p.isDisplay)
        .map(p => [p.id, p.wbox!]);
      const m = wireDia / 2 + WIRE_CLEARANCE;
      for (const { specNet, exits } of netData) {
        const conn = new Set(specNet.pins.map(pp => pp[0]));
        for (let pi = 0; pi < exits.length; pi++) {
          // Exact match to circuit_gen.py: `ex` is bound once at loop entry
          const ex = exits[pi];
          for (const [pid, [bx0, bx1, by0, by1]] of declBoxes) {
            if (conn.has(pid)) continue;
            const x0 = bx0 - m, x1 = bx1 + m;
            const y0 = by0 - m, y1 = by1 + m;
            if (!(x0 <= ex[0] && ex[0] <= x1 && y0 <= ex[1] && ex[1] <= y1)) continue;
            const cands: [number, number, number][] = [
              [ex[0] - x0, x0, ex[1]],
              [x1 - ex[0], x1, ex[1]],
              [ex[1] - y0, ex[0], y0],
              [y1 - ex[1], ex[0], y1],
            ];
            const dkey = `${specNet.name}\0${pi}\0${pid}`;
            const prevEdge = prevChoices?.declashEdges[dkey];
            let chosenIdx = 0;
            if (prevEdge !== undefined && prevEdge >= 0 && prevEdge < 4) {
              chosenIdx = prevEdge;
            } else {
              for (let k = 1; k < 4; k++) {
                if (cands[k][0] < cands[chosenIdx][0]) chosenIdx = k;
              }
            }
            nextDeclashEdges[dkey] = chosenIdx;
            exits[pi] = [cands[chosenIdx][1], cands[chosenIdx][2], ex[2]];
          }
        }
      }
    };

    spreadExits();
    declashExits();
    spreadExits();
  }

  const usable: NetEntry[] = [];
  for (const nd of netData) {
    if (nd.pts.length >= 2) {
      usable.push(nd);
    } else {
      faults.push({
        kind: 'open',
        text: `The ${nd.specNet.name} wire has fewer than two usable pins.`,
        nets: [nd.specNet.name],
        parts: nd.resolvedRefs.map(r => r[0]),
      });
    }
  }

  const minMetalGap = opts.minMetalGap ?? MIN_METAL_GAP_MM;
  const jointRadius = opts.jointRadius ?? SOLDER_JOINT_R_MM;

  type RoutedNet = {
    entry: NetEntry;
    paths: V3[][];
    joints: V3[];
    dia: number;
    tag: string | null;
  };
  const routed: RoutedNet[] = [];
  const heights: Record<string, number> = {};
  const nextTapEdges: Record<string, number[]> = {};
  const nextGapFracs: Record<string, number> = {};
  const nextMstEdges: Record<string, [number, number][]> = {};
  let frameRect: Rect4 | null = null;
  let gndI: number | null = null;
  let pwrI: number | null = null;
  let leftover: CrossingReport[] = [];
  let togetherState: TogetherState | null = null;
  let togetherTimedOut = false;
  let togetherWork: Built['work'] = undefined;
  let togetherCounts: RouteWorkCounts = { keepApartEdgeChecks: 0, netsRouted: 0, netsRounded: 0 };

  if (!useLegacyHarness) {
    const togetherRes = routeTogether({
      spec,
      partsMeta: parts,
      meshes: opts.meshes,
      placedParts: workParts,
      usableNets: usable.map(entry => ({
        name: entry.specNet.name,
        kind: netKind(entry.specNet.name),
        resolvedRefs: entry.resolvedRefs,
        tips: entry.pts,
      })),
      supports,
      ...(builtKinetic
        ? {
            sweptObbs: sweptObbsForKinetic(builtKinetic),
            kineticSegments: kineticObstacleSegments(builtKinetic),
            builtKinetic,
          }
        : {}),
      wireDiaMm: wireDia,
      leadLenMm: leadLen,
      minMetalGapMm: minMetalGap,
      jointRadiusMm: jointRadius,
      mode: opts.mode,
      style: routerStyle,
      prevBuilt: opts.prev,
      skipStrengthen: opts.skipStrengthen,
      hasBodyOverlap: faults.some(f => f.kind === 'overlap'),
      ...(opts.keepApartGapMm !== undefined ? { keepApartGapMm: opts.keepApartGapMm } : {}),
    });
    togetherState = togetherRes.state;
    togetherTimedOut = Boolean(togetherRes.timedOut);
    togetherWork = togetherRes.work;
    togetherCounts = togetherRes.counts;
    Object.assign(heights, togetherRes.heights);
    for (let idx = 0; idx < usable.length; idx++) {
      const resNet = togetherRes.nets[idx];
      routed.push({
        entry: usable[idx],
        paths: resNet.paths,
        joints: resNet.joints,
        dia: resNet.dia,
        tag: null,
      });
    }
    const rnets: ResolverNet[] = routed.map(r => [r.entry.specNet.name, r.paths, r.dia]);
    leftover = [];
    void rnets;
  } else {
  const protoSegs: [V3, V3][][] = usable.map(({ pts, exits }) => {
    const { paths } = netPaths(pts, exits, 0.0, gutter, avoidY);
    const segs: [V3, V3][] = [];
    for (const p of paths) {
      for (let i = 0; i < p.length - 1; i++) {
        if (Math.abs(p[i][2] - p[i + 1][2]) < 0.01 && Math.abs(p[i][2]) < 0.01) {
          segs.push([[p[i][0], p[i][1], 0.0], [p[i + 1][0], p[i + 1][1], 0.0]]);
        }
      }
    }
    return segs;
  });

  const n = usable.length;
  const xyClear = wireDia + 0.8;
  const conflicts: Set<number>[] = Array.from({ length: n }, () => new Set<number>());
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      let hit = false;
      outer: for (const [a1, b1] of protoSegs[i]) {
        for (const [a2, b2] of protoSegs[j]) {
          if (segMinDist(a1, b1, a2, b2) < xyClear) {
            hit = true;
            break outer;
          }
        }
      }
      if (hit) {
        conflicts[i].add(j);
        conflicts[j].add(i);
      }
    }
  }

  // Frame mode selection
  for (let i = 0; i < n; i++) {
    const name = usable[i].specNet.name;
    const len = usable[i].pts.length;
    if (GND_NET_RE.test(name) && len >= 3) {
      if (gndI === null || len > usable[gndI].pts.length) gndI = i;
    } else if (PWR_NET_RE.test(name) && len >= 3) {
      if (pwrI === null || len > usable[pwrI].pts.length) pwrI = i;
    }
  }

  let zRailPwr = 14.0;
  let hasEntry = false;
  let midX = 0.0;
  let pwrBlock: [number, number] | null = null;

  if (gndI !== null || pwrI !== null) {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const p of workParts) {
      if (p.wbox) {
        xs.push(p.wbox[0], p.wbox[1]);
        ys.push(p.wbox[2], p.wbox[3]);
      } else {
        const r = p.meta ? p.meta.clear_r : 0.0;
        xs.push(p.pos[0] - r, p.pos[0] + r);
        ys.push(p.pos[1] - r, p.pos[1] + r);
      }
    }
    frameRect = [
      Math.min(...xs) - FRAME_MARGIN,
      Math.min(...ys) - FRAME_MARGIN,
      Math.max(...xs) + FRAME_MARGIN,
      Math.max(...ys) + FRAME_MARGIN,
    ];
    const nonDispTops = workParts.filter(p => !p.isDisplay).map(p => p.wtop);
    const zTop = nonDispTops.length > 0 ? Math.max(...nonDispTops) : 10.0;
    zRailPwr = zTop + 4.0;
    hasEntry = workParts.some(p => p.type === 'power');
    midX = (frameRect[0] + frameRect[2]) / 2;
    const dispBoxes = workParts.filter(p => p.isDisplay && p.wbox).map(p => p.wbox!);
    if (dispBoxes.length > 0) {
      const bx0 = Math.min(...dispBoxes.map(b => b[0])) - 2.0;
      const bx1 = Math.max(...dispBoxes.map(b => b[1])) + 2.0;
      const fx0 = frameRect[0];
      pwrBlock = [
        Math.max(bx0 - fx0, 0.0),
        Math.min(bx1 - fx0, frameRect[2] - fx0),
      ];
      if (bx0 - 6.0 < midX && midX < bx1 + 6.0) {
        midX = (bx0 - fx0) > (frameRect[2] - bx1) ? bx0 - 6.0 : bx1 + 6.0;
      }
    }
  }

  const base: number[] = usable.map(({ exits }) => pathClearanceH(exits, workParts, gutter));

  const partBoxes: [string, Box4, number][] = workParts
    .filter(p => p.wbox !== null && !p.isDisplay)
    .map(p => [p.id, p.wbox!, p.wtop]);
  const bodyMargin = wireDia / 2 + WIRE_CLEARANCE;
  const liftedOver = new Map<string, number[]>();

  for (let i = 0; i < n; i++) {
    const conn = new Set(usable[i].specNet.pins.map(pp => pp[0]));
    for (const [pid, box, top] of partBoxes) {
      if (conn.has(pid)) continue;
      if (protoSegs[i].some(([a, b]) => segHitsBox(a, b, box, bodyMargin))) {
        if (top + WIRE_CLEARANCE > base[i]) base[i] = top + WIRE_CLEARANCE;
        let arr = liftedOver.get(pid);
        if (!arr) { arr = []; liftedOver.set(pid, arr); }
        arr.push(i);
      }
    }
  }

  for (const members of liftedOver.values()) {
    for (let a = 0; a < members.length; a++) {
      for (let b = a + 1; b < members.length; b++) {
        conflicts[members[a]].add(members[b]);
        conflicts[members[b]].add(members[a]);
      }
    }
  }

  for (const fi of [gndI, pwrI]) {
    if (frameRect && fi !== null) {
      for (let k = 0; k < n; k++) {
        if (k !== fi) {
          conflicts[fi].add(k);
          conflicts[k].add(fi);
        }
      }
    }
  }

  const hs: (number | null)[] = new Array(n).fill(null);
  if (frameRect && gndI !== null) hs[gndI] = 2.0;
  if (frameRect && pwrI !== null) hs[pwrI] = zRailPwr;

  // Calm height preservation in fast mode with prev
  if (prevChoices) {
    const prevCandidates: [number, number][] = [];
    for (let i = 0; i < n; i++) {
      if (hs[i] !== null) continue;
      const ph = prevChoices.heights[usable[i].specNet.name];
      if (ph !== undefined && ph >= base[i] - 1e-6) {
        prevCandidates.push([ph, i]);
      }
    }
    prevCandidates.sort((a, b) => a[0] - b[0]);
    for (const [ph, i] of prevCandidates) {
      let ok = true;
      for (const j of conflicts[i]) {
        if (hs[j] !== null && Math.abs(ph - hs[j]!) < minGap - 1e-6) {
          ok = false;
          break;
        }
      }
      if (ok) hs[i] = ph;
    }
  }

  // Standard greedy height assignment (stable sort by base[k], iterate conflicts in ascending int order)
  const order = Array.from({ length: n }, (_, k) => k).sort((a, b) => base[a] - base[b]);
  for (const i of order) {
    if (hs[i] !== null) continue;
    let h = base[i];
    const confSorted = [...conflicts[i]].sort((a, b) => a - b);
    let moved = true;
    while (moved) {
      moved = false;
      for (const j of confSorted) {
        if (hs[j] !== null && Math.abs(h - hs[j]!) < minGap) {
          const nh = hs[j]! + minGap + 0.01;
          if (nh > h + 1e-9) {
            h = nh;
            moved = true;
          }
        }
      }
    }
    hs[i] = h;
  }

  for (let i = 0; i < n; i++) {
    if (!(frameRect && (i === gndI || i === pwrI))) {
      heights[usable[i].specNet.name] = hs[i]!;
    }
  }

  const boardBoxes: Box4[] = workParts
    .filter(p => p.meta && p.meta.exit_style === 'vertical' && !p.meta.display)
    .map(p => boardBox(p));
  const foreignXY: [number, number][] = [];
  for (const { exits } of usable) {
    for (const e of exits) foreignXY.push([e[0], e[1]]);
  }

  for (let i = 0; i < n; i++) {
    const entry = usable[i];
    const { specNet, pts, exits, axes } = entry;
    const h = hs[i]!;
    let vias: ([number, number] | null)[] | null = null;
    if (frameRect && (i === gndI || i === pwrI)) {
      const occ = foreignXY.filter(xy =>
        exits.every(e => Math.hypot(xy[0] - e[0], xy[1] - e[1]) > 0.01),
      );
      vias = [];
      for (let k = 0; k < exits.length; k++) {
        const v = tapVia(exits[k], axes[k], frameRect, boardBoxes, occ);
        vias.push(v);
        if (v !== null) occ.push(v);
      }
    }

    if (frameRect && i === gndI) {
      const lead: V3 | null = hasEntry ? [midX - 4.0, frameRect[1] - 18.0, 2.0] : null;
      const res = frameNet(pts, exits, frameRect, 2.0, {
        legsTo: FLOOR_Z,
        lead,
        tapAxes: axes,
        vias,
        prevTapEdges: prevChoices?.tapEdges[specNet.name],
      });
      nextTapEdges[specNet.name] = res.tapEdges;
      routed.push({ entry, paths: res.paths, joints: res.joints, dia: BUS_WIRE_DIA, tag: 'to −' });
    } else if (frameRect && i === pwrI) {
      const lead: V3 | null = hasEntry ? [midX + 4.0, frameRect[1] - 18.0, 2.0] : null;
      const res = frameNet(pts, exits, frameRect, zRailPwr, {
        lead,
        closed: false,
        block: pwrBlock,
        tapAxes: axes,
        vias,
        prevTapEdges: prevChoices?.tapEdges[specNet.name],
        prevGapFrac: prevChoices?.gapFracs[specNet.name],
      });
      nextTapEdges[specNet.name] = res.tapEdges;
      if (res.gapFrac !== undefined) nextGapFracs[specNet.name] = res.gapFrac;
      routed.push({ entry, paths: res.paths, joints: res.joints, dia: BUS_WIRE_DIA, tag: 'to +' });
    } else {
      const res = netPaths(pts, exits, h, gutter, avoidY, prevChoices?.mstEdges[specNet.name]);
      nextMstEdges[specNet.name] = res.edges;
      routed.push({ entry, paths: res.paths, joints: res.joints, dia: wireDia, tag: null });
    }
  }

  if (opts.mode === 'full') {
    const frameNames = new Set<string>();
    if (frameRect) {
      if (gndI !== null) frameNames.add(usable[gndI].specNet.name);
      if (pwrI !== null) frameNames.add(usable[pwrI].specNet.name);
    }
    const specialIds = new Set(workParts.filter(p => p.isDisplay).map(p => p.id));
    const protectedNets = new Set<string>(frameNames);
    for (const u of usable) {
      if (u.specNet.pins.some(([pid]) => specialIds.has(pid))) {
        protectedNets.add(u.specNet.name);
      }
    }
    const bodyBoxes: Box6[] = workParts
      .filter(p => p.wbox !== null)
      .map(p => [p.wbox![0], p.wbox![1], p.wbox![2], p.wbox![3], p.wbot, p.wtop]);

    const runResolve = (): CrossingReport[] => {
      const rnets: ResolverNet[] = routed.map(r => [r.entry.specNet.name, r.paths, r.dia]);
      return resolveCrossings(rnets, wireDia);
    };

    leftover = runResolve();
    for (let pass = 0; pass < 3; pass++) {
      if (leftover.length === 0) break;
      const cnt = new Map<string, number>();
      for (const [na, nb] of leftover) {
        for (const nm of [na, nb]) {
          if (!protectedNets.has(nm)) {
            cnt.set(nm, (cnt.get(nm) ?? 0) + 1);
          }
        }
      }
      if (cnt.size === 0) break;
      const mostCommon = [...cnt.entries()].sort((a, b) => b[1] - a[1]);
      let progressed = false;
      for (const [nm] of mostCommon) {
        const idx = routed.findIndex(r => r.entry.specNet.name === nm);
        const others: V3[][] = [];
        for (let j = 0; j < routed.length; j++) {
          if (j !== idx) {
            for (const pp of routed[j].paths) others.push(pp);
          }
        }
        const newPolys = gridReroute(usable[idx].pts, usable[idx].exits, bodyBoxes, others);
        if (newPolys) {
          const njoints = [
            ...newPolys.map(pl => pl[0]),
            ...newPolys.map(pl => pl[pl.length - 1]),
          ];
          routed[idx] = { ...routed[idx], paths: newPolys, joints: njoints };
          progressed = true;
        }
      }
      if (!progressed) break;
      leftover = runResolve();
    }

    for (const r of routed) {
      for (let pi = 0; pi < r.paths.length; pi++) {
        if (r.paths[pi].length > 2) {
          r.paths[pi] = safeSimplify(r.paths[pi]);
        }
      }
    }
  } else {
    for (const r of routed) {
      for (let pi = 0; pi < r.paths.length; pi++) {
        if (r.paths[pi].length > 2) {
          r.paths[pi] = safeSimplify(r.paths[pi]);
        }
      }
    }
    const rnets: ResolverNet[] = routed.map(r => [r.entry.specNet.name, r.paths, r.dia]);
    leftover = reportCrossings(rnets);
  }
  }

  // Incremental fast-mode post-routing cache: reuse exact results for unchanged parts & unchanged nets.
  const prevPostCache = !useLegacyHarness && opts.mode === 'fast' && opts.prev
    ? POST_CHECK_CACHE.get(opts.prev)
    : undefined;
  const canUsePostCache = Boolean(
    prevPostCache &&
    prevPostCache.minMetalGap === minMetalGap &&
    prevPostCache.jointRadius === jointRadius &&
    prevPostCache.leadLen === leadLen &&
    prevPostCache.wireDia === wireDia,
  );
  const unchangedNetFlags: boolean[] = new Array(routed.length).fill(false);
  const unchangedNetNames = new Set<string>();
  const routedTipsKeys: string[] = new Array(routed.length);
  for (let rIdx = 0; rIdx < routed.length; rIdx++) {
    const r = routed[rIdx];
    const tKey = r.entry.resolvedRefs.map(([pid, pn], k) => `${pid}\0${pn}:${r.entry.pts[k][0]},${r.entry.pts[k][1]},${r.entry.pts[k][2]}`).join('|');
    routedTipsKeys[rIdx] = tKey;
    if (canUsePostCache) {
      const prevEntry = prevPostCache!.netMetals.get(r.entry.specNet.name);
      if (
        prevEntry &&
        prevEntry.dia === r.dia &&
        prevEntry.tipsKey === tKey &&
        samePathsExact(r.paths, prevEntry.paths) &&
        samePointsExact(r.joints, prevEntry.joints)
      ) {
        unchangedNetFlags[rIdx] = true;
        unchangedNetNames.add(r.entry.specNet.name);
      }
    }
  }

  if (!useLegacyHarness) {
    const rnets: ResolverNet[] = routed.map(r => [r.entry.specNet.name, r.paths, r.dia]);
    if (canUsePostCache && unchangedNetNames.size > 0) {
      const freshCrossings = reportCrossings(rnets, (ai, bi) => unchangedNetFlags[ai] && unchangedNetFlags[bi]);
      const merged: CrossingReport[] = [];
      for (const c of prevPostCache!.leftover) {
        if (unchangedNetNames.has(c[0]) && unchangedNetNames.has(c[1])) merged.push(c);
      }
      for (const c of freshCrossings) merged.push(c);
      leftover = merged;
    } else {
      leftover = reportCrossings(rnets);
    }
  }

  // Record touch faults from leftover
  for (const [na, nb, dd, mid] of leftover) {
    faults.push({
      kind: 'touch',
      text: `The ${na} wire touches the ${nb} wire (${dd} mm apart).`,
      nets: [na, nb],
      parts: [],
      at: mid,
    });
  }

  // Open-net connectivity check on routed nets
  const netConnectedFlags: boolean[] = new Array(routed.length);
  for (let rIdx = 0; rIdx < routed.length; rIdx++) {
    const r = routed[rIdx];
    const connected = unchangedNetFlags[rIdx]
      ? prevPostCache!.netMetals.get(r.entry.specNet.name)!.connected
      : isNetConnected(r.entry.pts, r.paths);
    netConnectedFlags[rIdx] = connected;
    if (!connected) {
      faults.push({
        kind: 'open',
        text: `The ${r.entry.specNet.name} wire does not join all of its pins.`,
        nets: [r.entry.specNet.name],
        parts: [...new Set(r.entry.resolvedRefs.map(x => x[0]))],
      });
    }
  }

  // Strict all-bare-metal short (gap <= 0) & close (0 < gap < minMetalGap) checks.
  // Runs before through-body checks so leg-only shorts do not also produce a duplicate 'through' fault.
  const SHORT_EPS = 1e-6;
  const CLOSE_EPS = 1e-6;

  type WorldPinMetal = {
    name: string;
    tip: V3;
    pts: V3[];      // leg polyline in world coords (single point [tip] if hole board or no leg)
    r: number;      // leg half-width or hole pad radius (0.8)
    box: Box6;      // tight world AABB of pts expanded by r
  };
  type PartWorldMetal = {
    part: WorkPart;
    isHoleBoard: boolean;
    normal: V3;
    pins: WorldPinMetal[];
    localLegs: LocalLeg[];
    box: Box6;
  };

  const partWorldMetals: PartWorldMetal[] = [];
  const partMetalById = new Map<string, PartWorldMetal>();
  const unchangedPartIds = new Set<string>();
  const nextPartCache = new Map<string, { type: string; label: string; pos: V3; rot: V3; pwm: unknown }>();
  for (const p of workParts) {
    if (!p.meta) continue;
    const prevPart = canUsePostCache ? prevPostCache!.partMetals.get(p.id) : undefined;
    if (
      prevPart &&
      prevPart.type === p.type &&
      prevPart.label === p.label &&
      sameV3Exact(prevPart.pos, p.pos) &&
      sameV3Exact(prevPart.rot, p.rot)
    ) {
      const reused = prevPart.pwm as PartWorldMetal;
      reused.part = p;
      partWorldMetals.push(reused);
      partMetalById.set(p.id, reused);
      unchangedPartIds.add(p.id);
      nextPartCache.set(p.id, prevPart);
      continue;
    }
    const isHoleBoard = p.meta.exit_style === 'vertical';
    const hasRot = p.rot[0] !== 0 || p.rot[1] !== 0 || p.rot[2] !== 0;
    const m = hasRot ? rotMatrix(p.rot) : null;
    const toWorld = (lp: V3): V3 =>
      m
        ? [
            p.pos[0] + m[0] * lp[0] + m[1] * lp[1] + m[2] * lp[2],
            p.pos[1] + m[3] * lp[0] + m[4] * lp[1] + m[5] * lp[2],
            p.pos[2] + m[6] * lp[0] + m[7] * lp[1] + m[8] * lp[2],
          ]
        : [p.pos[0] + lp[0], p.pos[1] + lp[1], p.pos[2] + lp[2]];
    const normal: V3 = m ? [m[2], m[5], m[8]] : [0, 0, 1];
    const localLegs: LocalLeg[] = [];
    const pins: WorldPinMetal[] = [];
    let px0 = Infinity, px1 = -Infinity, py0 = Infinity, py1 = -Infinity, pz0 = Infinity, pz1 = -Infinity;

    for (const [pinName, localTip] of pinPositions(p.meta, leadLen)) {
      const tip = toWorld(localTip);
      let pts: V3[];
      let r: number;
      if (isHoleBoard) {
        pts = [tip];
        r = 0.8;
      } else {
        const leg = resolvePinLegLocal(p, pinName, leadLen);
        if (leg && leg.pts.length >= 2) {
          localLegs.push(leg);
          pts = leg.pts.map(toWorld);
          r = leg.r;
        } else {
          pts = [tip];
          r = 0.3;
        }
      }
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const q of pts) {
        if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0];
        if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1];
        if (q[2] < z0) z0 = q[2]; if (q[2] > z1) z1 = q[2];
      }
      const pad = isHoleBoard ? r + 1.0 : r;
      const pinBox: Box6 = [x0 - pad, x1 + pad, y0 - pad, y1 + pad, z0 - pad, z1 + pad];
      if (pinBox[0] < px0) px0 = pinBox[0]; if (pinBox[1] > px1) px1 = pinBox[1];
      if (pinBox[2] < py0) py0 = pinBox[2]; if (pinBox[3] > py1) py1 = pinBox[3];
      if (pinBox[4] < pz0) pz0 = pinBox[4]; if (pinBox[5] > pz1) pz1 = pinBox[5];
      pins.push({ name: pinName, tip, pts, r, box: pinBox });
    }
    const pwm: PartWorldMetal = {
      part: p,
      isHoleBoard,
      normal,
      pins,
      localLegs,
      box: [px0, px1, py0, py1, pz0, pz1],
    };
    partWorldMetals.push(pwm);
    partMetalById.set(p.id, pwm);
    nextPartCache.set(p.id, { type: p.type, label: p.label, pos: [...p.pos], rot: [...p.rot], pwm });
  }

  type NetSeg = { a: V3; b: V3; box: Box6 };
  type NetJoint = { pt: V3; r: number };
  type NetMetal = {
    netName: string;
    wireR: number;
    segs: NetSeg[];
    segMaxX1: Float64Array;
    joints: NetJoint[];
    box: Box6;
    pinSet: Set<string>;
    resolvedRefs: [string, string][];
  };

  /** First index k in [0, maxX1.length] with maxX1[k] >= minVal (prefix-max array is monotonic). */
  const firstSegIdxByMaxX1 = (maxX1: Float64Array, minVal: number): number => {
    let lo = 0, hi = maxX1.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (maxX1[mid] < minVal) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  const nextNetCache = new Map<string, { paths: V3[][]; joints: V3[]; dia: number; tipsKey: string; connected: boolean; nm: unknown }>();
  const netMetals: NetMetal[] = routed.map((r, rIdx) => {
    if (unchangedNetFlags[rIdx]) {
      const prevEntry = prevPostCache!.netMetals.get(r.entry.specNet.name)!;
      const reused = prevEntry.nm as NetMetal;
      nextNetCache.set(r.entry.specNet.name, prevEntry);
      return reused;
    }
    const wireR = r.dia / 2;
    const segs: NetSeg[] = [];
    let nx0 = Infinity, nx1 = -Infinity, ny0 = Infinity, ny1 = -Infinity, nz0 = Infinity, nz1 = -Infinity;
    for (const poly of r.paths) {
      for (let k = 0; k < poly.length - 1; k++) {
        const a = poly[k], b = poly[k + 1];
        if (dist3(a, b) < 0.01) continue;
        const sx0 = (a[0] < b[0] ? a[0] : b[0]) - wireR, sx1 = (a[0] > b[0] ? a[0] : b[0]) + wireR;
        const sy0 = (a[1] < b[1] ? a[1] : b[1]) - wireR, sy1 = (a[1] > b[1] ? a[1] : b[1]) + wireR;
        const sz0 = (a[2] < b[2] ? a[2] : b[2]) - wireR, sz1 = (a[2] > b[2] ? a[2] : b[2]) + wireR;
        segs.push({ a, b, box: [sx0, sx1, sy0, sy1, sz0, sz1] });
        if (sx0 < nx0) nx0 = sx0; if (sx1 > nx1) nx1 = sx1;
        if (sy0 < ny0) ny0 = sy0; if (sy1 > ny1) ny1 = sy1;
        if (sz0 < nz0) nz0 = sz0; if (sz1 > nz1) nz1 = sz1;
      }
    }
    // Solder joints: every pin solder point (r = max(jointRadius, wireR)) + every deliberate T-joint/tap/foot (r = max(jointRadius, wireR * 1.5))
    const joints: NetJoint[] = [];
    const pinJointR = Math.max(jointRadius, wireR);
    for (const pt of r.entry.pts) {
      joints.push({ pt, r: pinJointR });
      if (pt[0] - pinJointR < nx0) nx0 = pt[0] - pinJointR; if (pt[0] + pinJointR > nx1) nx1 = pt[0] + pinJointR;
      if (pt[1] - pinJointR < ny0) ny0 = pt[1] - pinJointR; if (pt[1] + pinJointR > ny1) ny1 = pt[1] + pinJointR;
      if (pt[2] - pinJointR < nz0) nz0 = pt[2] - pinJointR; if (pt[2] + pinJointR > nz1) nz1 = pt[2] + pinJointR;
    }
    const blobJointR = Math.max(jointRadius, wireR * 1.5);
    for (const jpt of r.joints) {
      // Avoid duplicating an identical point if already present with >= radius
      let dup = false;
      for (const ex of joints) {
        if (dist3(ex.pt, jpt) < 0.05) {
          if (blobJointR > ex.r) ex.r = blobJointR;
          dup = true;
          break;
        }
      }
      if (!dup) {
        joints.push({ pt: jpt, r: blobJointR });
      }
      if (jpt[0] - blobJointR < nx0) nx0 = jpt[0] - blobJointR; if (jpt[0] + blobJointR > nx1) nx1 = jpt[0] + blobJointR;
      if (jpt[1] - blobJointR < ny0) ny0 = jpt[1] - blobJointR; if (jpt[1] + blobJointR > ny1) ny1 = jpt[1] + blobJointR;
      if (jpt[2] - blobJointR < nz0) nz0 = jpt[2] - blobJointR; if (jpt[2] + blobJointR > nz1) nz1 = jpt[2] + blobJointR;
    }
    segs.sort((s1, s2) => s1.box[0] - s2.box[0]);
    const segMaxX1 = new Float64Array(segs.length);
    let runMaxX1 = -Infinity;
    for (let si = 0; si < segs.length; si++) {
      if (segs[si].box[1] > runMaxX1) runMaxX1 = segs[si].box[1];
      segMaxX1[si] = runMaxX1;
    }
    const nm: NetMetal = {
      netName: r.entry.specNet.name,
      wireR,
      segs,
      segMaxX1,
      joints,
      box: [nx0, nx1, ny0, ny1, nz0, nz1],
      pinSet: new Set(r.entry.specNet.pins.map(([pid, pn]) => `${pid}\0${pn}`)),
      resolvedRefs: r.entry.resolvedRefs,
    };
    nextNetCache.set(r.entry.specNet.name, {
      paths: r.paths,
      joints: r.joints,
      dia: r.dia,
      tipsKey: routedTipsKeys[rIdx],
      connected: netConnectedFlags[rIdx],
      nm,
    });
    return nm;
  });

  const boxesNear6 = (a: Box6, b: Box6, pad: number): boolean =>
    a[0] <= b[1] + pad && b[0] <= a[1] + pad &&
    a[2] <= b[3] + pad && b[2] <= a[3] + pad &&
    a[4] <= b[5] + pad && b[4] <= a[5] + pad;

  const shortedNetParts = new Set<string>();
  const pinFaultSpots: { net: string; kind: 'short' | 'close'; at: V3 }[] = [];

  // Inherent tight-pitch check (e.g. TO-92 transistor legs at 1.27 mm): report ONE 'close' fault per part
  // and exclude only the tip-level faults caused strictly by that fixed pin pitch; all other faults stay.
  type TightPitchPair = {
    partId: string;
    pinA: string;
    pinB: string;
    tipA: V3;
    tipB: V3;
    pitchMm: number;
    netA: string | null;
    netB: string | null;
  };
  const tightPitchPairs: TightPitchPair[] = [];
  const PITCH_EXC_ZONE_MM = 2.6;

  const pinOwnerNet = new Map<string, NetMetal>();
  for (const nm of netMetals) {
    for (const [rpId, rpPin] of nm.resolvedRefs) {
      pinOwnerNet.set(`${rpId}\0${rpPin}`, nm);
    }
  }

  for (const pwm of partWorldMetals) {
    const partId = pwm.part.id;
    let closestPitch = Infinity;
    let closestMid: V3 = pwm.part.pos;
    const partNetNames = new Set<string>();
    let foundTightPair = false;

    for (let pi = 0; pi < pwm.pins.length; pi++) {
      const pinA = pwm.pins[pi];
      const netA = pinOwnerNet.get(`${partId}\0${pinA.name}`) ?? null;
      for (let pj = pi + 1; pj < pwm.pins.length; pj++) {
        const pinB = pwm.pins[pj];
        const netB = pinOwnerNet.get(`${partId}\0${pinB.name}`) ?? null;
        if (!netA && !netB) continue;
        if (netA && netB && netA.netName === netB.netName) continue;
        const pitchMm = dist3(pinA.tip, pinB.tip);
        let unavoidableGap: number;
        if (netA && netB) {
          const jointA = Math.max(jointRadius, netA.wireR);
          const jointB = Math.max(jointRadius, netB.wireR);
          unavoidableGap = Math.min(
            pitchMm - jointA - jointB,
            pitchMm - netA.wireR - netB.wireR,
            pitchMm - jointA - pinB.r,
            pitchMm - jointB - pinA.r,
          );
        } else if (netA) {
          const jointA = Math.max(jointRadius, netA.wireR);
          unavoidableGap = Math.min(pitchMm - jointA - pinB.r, pitchMm - netA.wireR - pinB.r);
        } else {
          const jointB = Math.max(jointRadius, netB!.wireR);
          unavoidableGap = Math.min(pitchMm - jointB - pinA.r, pitchMm - netB!.wireR - pinA.r);
        }
        const tooClose = minMetalGap <= 0
          ? unavoidableGap <= SHORT_EPS
          : unavoidableGap < minMetalGap - CLOSE_EPS;
        if (!tooClose) continue;

        foundTightPair = true;
        if (netA) partNetNames.add(netA.netName);
        if (netB) partNetNames.add(netB.netName);
        if (pitchMm < closestPitch) {
          closestPitch = pitchMm;
          closestMid = [
            (pinA.tip[0] + pinB.tip[0]) * 0.5,
            (pinA.tip[1] + pinB.tip[1]) * 0.5,
            (pinA.tip[2] + pinB.tip[2]) * 0.5,
          ];
        }
        tightPitchPairs.push({
          partId,
          pinA: pinA.name,
          pinB: pinB.name,
          tipA: pinA.tip,
          tipB: pinB.tip,
          pitchMm,
          netA: netA?.netName ?? null,
          netB: netB?.netName ?? null,
        });
      }
    }

    if (foundTightPair) {
      faults.push({
        kind: 'close',
        extra: true,
        text: `The legs of ${partName(pwm.part)} are too close together for this wire: bend them apart first.`,
        nets: [...partNetNames],
        parts: [partId],
        at: closestMid,
      });
    }
  }

  const tightPairsForPin = (partId: string, foreignPinName: string, netName: string): { ownTip: V3; foreignTip: V3; pitchMm: number }[] => {
    const out: { ownTip: V3; foreignTip: V3; pitchMm: number }[] = [];
    for (const pair of tightPitchPairs) {
      if (pair.partId !== partId) continue;
      if (pair.pinB === foreignPinName && pair.netA === netName) {
        out.push({ ownTip: pair.tipA, foreignTip: pair.tipB, pitchMm: pair.pitchMm });
      } else if (pair.pinA === foreignPinName && pair.netB === netName) {
        out.push({ ownTip: pair.tipB, foreignTip: pair.tipA, pitchMm: pair.pitchMm });
      }
    }
    return out;
  };

  const tightPairsForNetPair = (netNameA: string, netNameB: string): { tipA: V3; tipB: V3; pitchMm: number }[] => {
    const out: { tipA: V3; tipB: V3; pitchMm: number }[] = [];
    for (const pair of tightPitchPairs) {
      if (pair.netA === netNameA && pair.netB === netNameB) {
        out.push({ tipA: pair.tipA, tipB: pair.tipB, pitchMm: pair.pitchMm });
      } else if (pair.netA === netNameB && pair.netB === netNameA) {
        out.push({ tipA: pair.tipB, tipB: pair.tipA, pitchMm: pair.pitchMm });
      }
    }
    return out;
  };

  // Group 1: Every net (wire segments + solder joints) against every foreign pin (leg / header pin / hole pad)
  const nextGroup1Hits = new Map<string, CachedGroup1Hit[]>();
  for (let rIdx = 0; rIdx < netMetals.length; rIdx++) {
    const nm = netMetals[rIdx];
    const netName = nm.netName;
    const netUnchanged = unchangedNetFlags[rIdx];
    for (const pwm of partWorldMetals) {
      const p = pwm.part;
      const g1Key = `${netName}\0${p.id}`;
      if (canUsePostCache && netUnchanged && unchangedPartIds.has(p.id)) {
        const cached = prevPostCache!.group1Hits.get(g1Key);
        if (cached) {
          nextGroup1Hits.set(g1Key, cached);
          for (const hit of cached) {
            if (hit.shorted) shortedNetParts.add(g1Key);
            pinFaultSpots.push(hit.spot);
            faults.push(hit.fault);
          }
        }
        continue;
      }
      if (!boxesNear6(nm.box, pwm.box, minMetalGap)) continue;
      let pairHits: CachedGroup1Hit[] | null = null;

      for (const pin of pwm.pins) {
        const pinKey = `${p.id}\0${pin.name}`;
        if (nm.pinSet.has(pinKey)) continue;
        if (p.type === 'power') {
          let matchesPower = false;
          const thisLocal = resolvePin(p, pin.name, leadLen);
          for (const [rpId, rpPin] of nm.resolvedRefs) {
            if (rpId === p.id) {
              const resolved = resolvePin(p, rpPin, leadLen);
              if (resolved && thisLocal && dist3(resolved, thisLocal) < 0.01) {
                matchesPower = true;
                break;
              }
            }
          }
          if (matchesPower) continue;
        }
        if (!boxesNear6(nm.box, pin.box, minMetalGap)) continue;

        const pitchRules = tightPairsForPin(p.id, pin.name, netName);
        const segExcusedByPitch = (_seg: NetSeg, dist: number, mid: V3): boolean => {
          for (const rule of pitchRules) {
            if (dist < rule.pitchMm - 0.05) continue;
            const tipMid: V3 = [
              (rule.ownTip[0] + rule.foreignTip[0]) * 0.5,
              (rule.ownTip[1] + rule.foreignTip[1]) * 0.5,
              (rule.ownTip[2] + rule.foreignTip[2]) * 0.5,
            ];
            if (dist3(mid, tipMid) <= PITCH_EXC_ZONE_MM) return true;
          }
          return false;
        };
        const jointExcusedByPitch = (jPt: V3): boolean =>
          pitchRules.some(rule => dist3(jPt, rule.ownTip) < 0.05);

        let bestGap = Infinity;
        let bestAt: V3 = pin.tip;
        let bestFromJoint = false;

        // Check wire segments vs pin (X-interval binary-search prune on sorted segs)
        const pinXLo = pin.box[0] - minMetalGap;
        const pinXHi = pin.box[1] + minMetalGap;
        for (let si = firstSegIdxByMaxX1(nm.segMaxX1, pinXLo); si < nm.segs.length; si++) {
          const seg = nm.segs[si];
          if (seg.box[0] > pinXHi) break;
          if (!boxesNear6(seg.box, pin.box, minMetalGap)) continue;
          if (pwm.isHoleBoard) {
            const d = distSegToBoardHole(seg.a, seg.b, pin.tip, pwm.normal);
            if (pitchRules.length > 0 && segExcusedByPitch(seg, d, pin.tip)) continue;
            const gap = d - nm.wireR - pin.r;
            if (gap < bestGap) {
              bestGap = gap;
              bestAt = pin.tip;
              bestFromJoint = false;
            }
          } else if (pin.pts.length >= 2) {
            for (let m = 0; m < pin.pts.length - 1; m++) {
              const [d, mid] = segClosest(seg.a, seg.b, pin.pts[m], pin.pts[m + 1]);
              if (pitchRules.length > 0 && segExcusedByPitch(seg, d, mid)) continue;
              const gap = d - nm.wireR - pin.r;
              if (gap < bestGap) {
                bestGap = gap;
                bestAt = mid;
                bestFromJoint = false;
              }
            }
          } else {
            const [d, mid] = segClosest(seg.a, seg.b, pin.tip, pin.tip);
            if (pitchRules.length > 0 && segExcusedByPitch(seg, d, mid)) continue;
            const gap = d - nm.wireR - pin.r;
            if (gap < bestGap) {
              bestGap = gap;
              bestAt = mid;
              bestFromJoint = false;
            }
          }
        }

        // Check solder joints vs pin
        for (const j of nm.joints) {
          if (pitchRules.length > 0 && jointExcusedByPitch(j.pt)) continue;
          const jx = j.pt[0], jy = j.pt[1], jz = j.pt[2];
          const jPad = j.r + minMetalGap;
          if (
            jx < pin.box[0] - jPad || jx > pin.box[1] + jPad ||
            jy < pin.box[2] - jPad || jy > pin.box[3] + jPad ||
            jz < pin.box[4] - jPad || jz > pin.box[5] + jPad
          ) {
            continue;
          }
          if (pwm.isHoleBoard) {
            const d = distSegToBoardHole(j.pt, j.pt, pin.tip, pwm.normal);
            const gap = d - j.r - pin.r;
            if (gap < bestGap) {
              bestGap = gap;
              bestAt = pin.tip;
              bestFromJoint = true;
            }
          } else if (pin.pts.length >= 2) {
            for (let m = 0; m < pin.pts.length - 1; m++) {
              const [d, mid] = segClosest(j.pt, j.pt, pin.pts[m], pin.pts[m + 1]);
              const gap = d - j.r - pin.r;
              if (gap < bestGap) {
                bestGap = gap;
                bestAt = mid;
                bestFromJoint = true;
              }
            }
          } else {
            const d = dist3(j.pt, pin.tip);
            const gap = d - j.r - pin.r;
            if (gap < bestGap) {
              bestGap = gap;
              bestAt = [(jx + pin.tip[0]) * 0.5, (jy + pin.tip[1]) * 0.5, (jz + pin.tip[2]) * 0.5];
              bestFromJoint = true;
            }
          }
        }

        if (bestGap <= SHORT_EPS) {
          shortedNetParts.add(`${netName}\0${p.id}`);
          const spot = { net: netName, kind: 'short' as const, at: bestAt };
          pinFaultSpots.push(spot);
          const targetDesc = pwm.isHoleBoard
            ? `the ${pin.name} pad on ${partName(p)}`
            : `the ${pin.name} leg of ${partName(p)}`;
          const srcDesc = bestFromJoint ? `A ${netName} solder joint` : `The ${netName} wire`;
          const fault: Fault = {
            kind: 'short',
            extra: true,
            text: `${srcDesc} touches ${targetDesc}, a short circuit.`,
            nets: [netName],
            parts: [p.id],
            at: bestAt,
          };
          faults.push(fault);
          if (!pairHits) pairHits = [];
          pairHits.push({ fault, shorted: true, spot });
        } else if (bestGap < minMetalGap - CLOSE_EPS) {
          const spot = { net: netName, kind: 'close' as const, at: bestAt };
          pinFaultSpots.push(spot);
          const targetDesc = pwm.isHoleBoard
            ? `the ${pin.name} pad on ${partName(p)}`
            : `the ${pin.name} leg of ${partName(p)}`;
          const srcDesc = bestFromJoint ? `A ${netName} solder joint` : `The ${netName} wire`;
          const fault: Fault = {
            kind: 'close',
            extra: true,
            text: `${srcDesc} comes within ${bestGap.toFixed(2)} mm of ${targetDesc}.`,
            nets: [netName],
            parts: [p.id],
            at: bestAt,
          };
          faults.push(fault);
          if (!pairHits) pairHits = [];
          pairHits.push({ fault, shorted: false, spot });
        }
      }
      if (pairHits) nextGroup1Hits.set(g1Key, pairHits);
    }
  }

  // Group 2: Strict bare-metal net-to-net (wire segments + solder joints vs other nets' wire segments + solder joints)
  const parityTouchPairs = new Set<string>();
  for (const [na, nb] of leftover) {
    parityTouchPairs.add(na <= nb ? `${na}\0${nb}` : `${nb}\0${na}`);
  }

  const nextGroup2Hits = new Map<string, CachedGroup2Hit>();
  let bareMetalNetPairsChecked = 0;
  for (let i = 0; i < netMetals.length; i++) {
    const a = netMetals[i];
    for (let j = i + 1; j < netMetals.length; j++) {
      const b = netMetals[j];
      const pairKey = a.netName <= b.netName ? `${a.netName}\0${b.netName}` : `${b.netName}\0${a.netName}`;
      if (parityTouchPairs.has(pairKey)) continue;

      let bestGap = Infinity;
      let bestAt: V3 = [0, 0, 0];
      let bestKind: 'ww' | 'jj' | 'jwA' | 'jwB' = 'ww';

      if (canUsePostCache && unchangedNetFlags[i] && unchangedNetFlags[j]) {
        const cached = prevPostCache!.group2Hits.get(pairKey);
        if (!cached) continue;
        bestGap = cached.bestGap;
        bestAt = cached.bestAt;
        bestKind = cached.bestKind;
        nextGroup2Hits.set(pairKey, cached);
      } else {
      bareMetalNetPairsChecked++;
      if (!boxesNear6(a.box, b.box, minMetalGap)) continue;

      const pairPitchRules = tightPairsForNetPair(a.netName, b.netName);
      const inPitchExitShell = (dist: number, mid: V3): boolean => {
        for (const rule of pairPitchRules) {
          if (dist < rule.pitchMm - 0.05) continue;
          const tipMid: V3 = [
            (rule.tipA[0] + rule.tipB[0]) * 0.5,
            (rule.tipA[1] + rule.tipB[1]) * 0.5,
            (rule.tipA[2] + rule.tipB[2]) * 0.5,
          ];
          if (dist3(mid, tipMid) <= PITCH_EXC_ZONE_MM) return true;
        }
        return false;
      };
      const wwExcused = (_sa: NetSeg, _sb: NetSeg, dist: number, mid: V3): boolean =>
        inPitchExitShell(dist, mid);
      const jwAExcused = (jPt: V3, _sb: NetSeg, dist: number, mid: V3): boolean =>
        pairPitchRules.some(rule => dist3(jPt, rule.tipA) < 0.05) && inPitchExitShell(dist, mid);
      const jwBExcused = (_sa: NetSeg, jPt: V3, dist: number, mid: V3): boolean =>
        pairPitchRules.some(rule => dist3(jPt, rule.tipB) < 0.05) && inPitchExitShell(dist, mid);
      const jjExcused = (jaPt: V3, jbPt: V3): boolean =>
        pairPitchRules.some(rule => dist3(jaPt, rule.tipA) < 0.05 && dist3(jbPt, rule.tipB) < 0.05);

      // Wire-to-wire (X-interval binary-search prune on sorted segs)
      const bXLo = b.box[0] - minMetalGap;
      const bXHi = b.box[1] + minMetalGap;
      for (let sai = firstSegIdxByMaxX1(a.segMaxX1, bXLo); sai < a.segs.length; sai++) {
        const sa = a.segs[sai];
        if (sa.box[0] > bXHi) break;
        if (!boxesNear6(sa.box, b.box, minMetalGap)) continue;
        const saXLo = sa.box[0] - minMetalGap;
        const saXHi = sa.box[1] + minMetalGap;
        for (let sbi = firstSegIdxByMaxX1(b.segMaxX1, saXLo); sbi < b.segs.length; sbi++) {
          const sb = b.segs[sbi];
          if (sb.box[0] > saXHi) break;
          if (!boxesNear6(sa.box, sb.box, minMetalGap)) continue;
          const [d, mid] = segClosest(sa.a, sa.b, sb.a, sb.b);
          if (pairPitchRules.length > 0 && wwExcused(sa, sb, d, mid)) continue;
          const gap = d - a.wireR - b.wireR;
          if (gap < bestGap) {
            bestGap = gap;
            bestAt = mid;
            bestKind = 'ww';
          }
        }
      }

      // Joint-A vs Wire-B
      for (const ja of a.joints) {
        const jPad = ja.r + minMetalGap;
        const jx = ja.pt[0], jy = ja.pt[1], jz = ja.pt[2];
        if (
          jx < b.box[0] - jPad || jx > b.box[1] + jPad ||
          jy < b.box[2] - jPad || jy > b.box[3] + jPad ||
          jz < b.box[4] - jPad || jz > b.box[5] + jPad
        ) {
          continue;
        }
        for (const sb of b.segs) {
          if (
            jx < sb.box[0] - jPad || jx > sb.box[1] + jPad ||
            jy < sb.box[2] - jPad || jy > sb.box[3] + jPad ||
            jz < sb.box[4] - jPad || jz > sb.box[5] + jPad
          ) {
            continue;
          }
          const [d, mid] = segClosest(ja.pt, ja.pt, sb.a, sb.b);
          if (pairPitchRules.length > 0 && jwAExcused(ja.pt, sb, d, mid)) continue;
          const gap = d - ja.r - b.wireR;
          if (gap < bestGap) {
            bestGap = gap;
            bestAt = mid;
            bestKind = 'jwA';
          }
        }
      }

      // Wire-A vs Joint-B
      for (const jb of b.joints) {
        const jPad = jb.r + minMetalGap;
        const jx = jb.pt[0], jy = jb.pt[1], jz = jb.pt[2];
        if (
          jx < a.box[0] - jPad || jx > a.box[1] + jPad ||
          jy < a.box[2] - jPad || jy > a.box[3] + jPad ||
          jz < a.box[4] - jPad || jz > a.box[5] + jPad
        ) {
          continue;
        }
        for (const sa of a.segs) {
          if (
            jx < sa.box[0] - jPad || jx > sa.box[1] + jPad ||
            jy < sa.box[2] - jPad || jy > sa.box[3] + jPad ||
            jz < sa.box[4] - jPad || jz > sa.box[5] + jPad
          ) {
            continue;
          }
          const [d, mid] = segClosest(sa.a, sa.b, jb.pt, jb.pt);
          if (pairPitchRules.length > 0 && jwBExcused(sa, jb.pt, d, mid)) continue;
          const gap = d - a.wireR - jb.r;
          if (gap < bestGap) {
            bestGap = gap;
            bestAt = mid;
            bestKind = 'jwB';
          }
        }
      }

      // Joint-A vs Joint-B
      for (const ja of a.joints) {
        const jax = ja.pt[0], jay = ja.pt[1], jaz = ja.pt[2];
        const jPadA = ja.r + minMetalGap;
        if (
          jax < b.box[0] - jPadA || jax > b.box[1] + jPadA ||
          jay < b.box[2] - jPadA || jay > b.box[3] + jPadA ||
          jaz < b.box[4] - jPadA || jaz > b.box[5] + jPadA
        ) continue;
        for (const jb of b.joints) {
          const pad = ja.r + jb.r + minMetalGap;
          if (Math.abs(jax - jb.pt[0]) > pad || Math.abs(jay - jb.pt[1]) > pad || Math.abs(jaz - jb.pt[2]) > pad) continue;
          if (pairPitchRules.length > 0 && jjExcused(ja.pt, jb.pt)) continue;
          const d = dist3(ja.pt, jb.pt);
          const gap = d - ja.r - jb.r;
          if (gap < bestGap) {
            bestGap = gap;
            bestAt = [
              (jax + jb.pt[0]) * 0.5,
              (jay + jb.pt[1]) * 0.5,
              (jaz + jb.pt[2]) * 0.5,
            ];
            bestKind = 'jj';
          }
        }
      }

      if (bestGap < minMetalGap - CLOSE_EPS) {
        nextGroup2Hits.set(pairKey, { bestGap, bestAt, bestKind });
      }
      }

      if (bestGap <= SHORT_EPS) {
        // Avoid duplicating a leg/pad 'short' already reported at the exact same spot
        const dupSpot = pinFaultSpots.some(
          s => s.kind === 'short' && (s.net === a.netName || s.net === b.netName) && dist3(s.at, bestAt) < 1.0,
        );
        if (dupSpot) continue;
        const text =
          bestKind === 'ww'
            ? `The ${a.netName} wire touches the ${b.netName} wire, a short circuit.`
            : bestKind === 'jj'
              ? `A ${a.netName} solder joint touches a ${b.netName} solder joint, a short circuit.`
              : bestKind === 'jwA'
                ? `A ${a.netName} solder joint touches the ${b.netName} wire, a short circuit.`
                : `A ${b.netName} solder joint touches the ${a.netName} wire, a short circuit.`;
        faults.push({
          kind: 'short',
          extra: true,
          text,
          nets: [a.netName, b.netName],
          parts: [],
          at: bestAt,
        });
      } else if (bestGap < minMetalGap - CLOSE_EPS) {
        const dupSpot = pinFaultSpots.some(
          s => (s.net === a.netName || s.net === b.netName) && dist3(s.at, bestAt) < 1.0,
        );
        if (dupSpot) continue;
        const text =
          bestKind === 'ww'
            ? `The ${a.netName} wire comes within ${bestGap.toFixed(2)} mm of the ${b.netName} wire.`
            : bestKind === 'jj'
              ? `A ${a.netName} solder joint comes within ${bestGap.toFixed(2)} mm of a ${b.netName} solder joint.`
              : bestKind === 'jwA'
                ? `A ${a.netName} solder joint comes within ${bestGap.toFixed(2)} mm of the ${b.netName} wire.`
                : `A ${b.netName} solder joint comes within ${bestGap.toFixed(2)} mm of the ${a.netName} wire.`;
        faults.push({
          kind: 'close',
          extra: true,
          text,
          nets: [a.netName, b.netName],
          parts: [],
          at: bestAt,
        });
      }
    }
  }

  // Group 3: Strict bare-metal check of structural support posts against all wires & joints
  if (supports.length > 0) {
    const supSegs: { a: V3; b: V3; r: number; box: Box6 }[] = [];
    const supJoints: { pt: V3; r: number }[] = [];
    let sx0 = Infinity, sx1 = -Infinity, sy0 = Infinity, sy1 = -Infinity, sz0 = Infinity, sz1 = -Infinity;
    for (const sup of supports) {
      const supR = sup.dia / 2;
      for (const poly of sup.paths) {
        for (let k = 0; k < poly.length - 1; k++) {
          const a = poly[k], b = poly[k + 1];
          if (dist3(a, b) < 0.01) continue;
          const bx0 = (a[0] < b[0] ? a[0] : b[0]) - supR, bx1 = (a[0] > b[0] ? a[0] : b[0]) + supR;
          const by0 = (a[1] < b[1] ? a[1] : b[1]) - supR, by1 = (a[1] > b[1] ? a[1] : b[1]) + supR;
          const bz0 = (a[2] < b[2] ? a[2] : b[2]) - supR, bz1 = (a[2] > b[2] ? a[2] : b[2]) + supR;
          supSegs.push({ a, b, r: supR, box: [bx0, bx1, by0, by1, bz0, bz1] });
          if (bx0 < sx0) sx0 = bx0; if (bx1 > sx1) sx1 = bx1;
          if (by0 < sy0) sy0 = by0; if (by1 > sy1) sy1 = by1;
          if (bz0 < sz0) sz0 = bz0; if (bz1 > sz1) sz1 = bz1;
        }
      }
      const supJointR = Math.max(jointRadius, supR * 1.5);
      for (const pt of sup.joints) {
        supJoints.push({ pt, r: supJointR });
        if (pt[0] - supJointR < sx0) sx0 = pt[0] - supJointR; if (pt[0] + supJointR > sx1) sx1 = pt[0] + supJointR;
        if (pt[1] - supJointR < sy0) sy0 = pt[1] - supJointR; if (pt[1] + supJointR > sy1) sy1 = pt[1] + supJointR;
        if (pt[2] - supJointR < sz0) sz0 = pt[2] - supJointR; if (pt[2] + supJointR > sz1) sz1 = pt[2] + supJointR;
      }
    }
    const supBox: Box6 = [sx0, sx1, sy0, sy1, sz0, sz1];

    for (const nm of netMetals) {
      if (!boxesNear6(nm.box, supBox, minMetalGap)) continue;
      let bestGap = Infinity;
      let bestAt: V3 = [0, 0, 0];

      for (const seg of nm.segs) {
        if (!boxesNear6(seg.box, supBox, minMetalGap)) continue;
        for (const sseg of supSegs) {
          if (!boxesNear6(seg.box, sseg.box, minMetalGap)) continue;
          const [d, mid] = segClosest(seg.a, seg.b, sseg.a, sseg.b);
          const gap = d - nm.wireR - sseg.r;
          if (gap < bestGap) { bestGap = gap; bestAt = mid; }
        }
        for (const sj of supJoints) {
          const sjPad = sj.r + minMetalGap;
          if (
            sj.pt[0] < seg.box[0] - sjPad || sj.pt[0] > seg.box[1] + sjPad ||
            sj.pt[1] < seg.box[2] - sjPad || sj.pt[1] > seg.box[3] + sjPad ||
            sj.pt[2] < seg.box[4] - sjPad || sj.pt[2] > seg.box[5] + sjPad
          ) continue;
          const [d, mid] = segClosest(seg.a, seg.b, sj.pt, sj.pt);
          const gap = d - nm.wireR - sj.r;
          if (gap < bestGap) { bestGap = gap; bestAt = mid; }
        }
      }
      for (const j of nm.joints) {
        const jx = j.pt[0], jy = j.pt[1], jz = j.pt[2];
        const jPad = j.r + minMetalGap;
        if (
          jx < supBox[0] - jPad || jx > supBox[1] + jPad ||
          jy < supBox[2] - jPad || jy > supBox[3] + jPad ||
          jz < supBox[4] - jPad || jz > supBox[5] + jPad
        ) continue;
        for (const sseg of supSegs) {
          if (
            jx < sseg.box[0] - jPad || jx > sseg.box[1] + jPad ||
            jy < sseg.box[2] - jPad || jy > sseg.box[3] + jPad ||
            jz < sseg.box[4] - jPad || jz > sseg.box[5] + jPad
          ) continue;
          const [d, mid] = segClosest(j.pt, j.pt, sseg.a, sseg.b);
          const gap = d - j.r - sseg.r;
          if (gap < bestGap) { bestGap = gap; bestAt = mid; }
        }
        for (const sj of supJoints) {
          const pad = j.r + sj.r + minMetalGap;
          if (Math.abs(jx - sj.pt[0]) > pad || Math.abs(jy - sj.pt[1]) > pad || Math.abs(jz - sj.pt[2]) > pad) continue;
          const d = dist3(j.pt, sj.pt);
          const gap = d - j.r - sj.r;
          if (gap < bestGap) {
            bestGap = gap;
            bestAt = [(jx + sj.pt[0]) * 0.5, (jy + sj.pt[1]) * 0.5, (jz + sj.pt[2]) * 0.5];
          }
        }
      }

      if (bestGap <= SHORT_EPS) {
        faults.push({
          kind: 'short',
          extra: true,
          text: `The ${nm.netName} wire touches a support post, a short circuit.`,
          nets: [nm.netName],
          parts: [],
          at: bestAt,
        });
      } else if (bestGap < minMetalGap - CLOSE_EPS) {
        faults.push({
          kind: 'close',
          extra: true,
          text: `The ${nm.netName} wire comes within ${bestGap.toFixed(2)} mm of a support post.`,
          nets: [nm.netName],
          parts: [],
          at: bestAt,
        });
      }
    }
  }

  // Through-body checks (parity unconnected + extra connected) when meshes provided
  const fastMesh = !useLegacyHarness && opts.mode === 'fast';
  const meshStepMm = fastMesh ? 1.5 : 0.35;
  const nextMeshHits = new Map<string, { volume: number; at?: V3 }>();
  let meshOverlapChecks = 0;
  const canReuseMeshHits = Boolean(
    canUsePostCache &&
    prevPostCache!.fastMesh === fastMesh &&
    prevPostCache!.meshStepMm === meshStepMm,
  );
  if (opts.meshes) {
    if (opts.mode === 'full') {
      for (const p of workParts) {
        const m = opts.meshes[p.type];
        if (m) warmMeshBvh(m);
      }
    }
    for (let rIdx = 0; rIdx < routed.length; rIdx++) {
      const r = routed[rIdx];
      const netBox = netMetals[rIdx].box;
      const netName = r.entry.specNet.name;
      const checkPaths = fastMesh ? (togetherState?.rawPathsByName.get(netName) ?? r.paths) : r.paths;
      const connPartIds = new Set(r.entry.specNet.pins.map(pp => pp[0]));
      for (const p of workParts) {
        if (!p.meta) continue;
        if (p.wbox3 && !boxesNear6(netBox, p.wbox3, r.dia + 0.5)) continue;
        const mesh = opts.meshes[p.type];
        if (!mesh) continue;
        const hasShort = shortedNetParts.has(`${netName}\0${p.id}`);
        const meshKey = `${netName}\0${p.id}\0${hasShort ? 1 : 0}`;
        let hit: { volume: number; at?: V3 } | undefined;
        if (canReuseMeshHits && unchangedNetFlags[rIdx] && unchangedPartIds.has(p.id)) {
          hit = prevPostCache!.meshHits.get(meshKey);
        }
        const isConn = connPartIds.has(p.id);
        if (!hit) {
          meshOverlapChecks++;
          const exclLegs = hasShort ? partMetalById.get(p.id)?.localLegs : undefined;
          if (!isConn) {
            hit = wireMeshOverlap(checkPaths, r.dia, p.pos, p.rot, p.meta.box, mesh, undefined, r.joints, exclLegs, THROUGH_VOL_TOL, meshStepMm, fastMesh);
          } else {
            // Addition #3: extra connected through-body, ignoring tip-to-exit stub & 1.5 mm around own pin leg
            const ownLeads: SkipLead[] = [];
            for (let k = 0; k < r.entry.resolvedRefs.length; k++) {
              if (r.entry.resolvedRefs[k][0] === p.id) {
                const tip = r.entry.pts[k];
                const pinName = r.entry.resolvedRefs[k][1];
                const leg = resolvePinLegLocal(p, pinName, leadLen);
                let pts: V3[];
                if (leg && leg.pts.length >= 2) {
                  pts = leg.pts.map(lp => {
                    const w = rotPt(p.rot, lp);
                    return [p.pos[0] + w[0], p.pos[1] + w[1], p.pos[2] + w[2]];
                  });
                } else {
                  const localTip = resolvePin(p, pinName, leadLen);
                  let mount: V3 = tip;
                  if (localTip && localTip[2] < 0) {
                    const wm = rotPt(p.rot, [localTip[0], localTip[1], 0.0]);
                    mount = [p.pos[0] + wm[0], p.pos[1] + wm[1], p.pos[2] + wm[2]];
                  }
                  pts = [tip, mount];
                }
                ownLeads.push({ tip, pts });
              }
            }
            hit = wireMeshOverlap(checkPaths, r.dia, p.pos, p.rot, p.meta.box, mesh, ownLeads, r.joints, exclLegs, THROUGH_VOL_TOL, meshStepMm, fastMesh);
          }
        }
        nextMeshHits.set(meshKey, hit);
        if (hit.volume > THROUGH_VOL_TOL) {
          if (!isConn) {
            faults.push({
              kind: 'through',
              text: `The ${netName} wire runs through ${partName(p)}.`,
              nets: [netName],
              parts: [p.id],
              at: hit.at,
            });
          } else {
            faults.push({
              kind: 'through',
              extra: true,
              text: `The ${netName} wire runs through ${partName(p)} away from its pin.`,
              nets: [netName],
              parts: [p.id],
              at: hit.at,
            });
          }
        }
      }
    }
  }

  // Stand check: does the sculpture have a real base on the floor (at least 3 non-collinear floor contacts)?
  let floorReached: boolean;
  if (useLegacyHarness) {
    floorReached =
      (frameRect !== null && gndI !== null) ||
      supports.length > 0 ||
      workParts.some(p => p.wbox3 !== null && p.wbox3[4] <= FLOOR_Z + 0.5);
  } else {
    const floorPts: [number, number][] = [];
    for (const r of routed) {
      const halfDia = r.dia * 0.5;
      for (const poly of r.paths) {
        for (const pt of poly) {
          if (pt[2] - halfDia <= FLOOR_Z + 0.05) floorPts.push([pt[0], pt[1]]);
        }
      }
    }
    for (const sup of supports) {
      for (const poly of sup.paths) {
        for (const pt of poly) {
          if (pt[2] <= FLOOR_Z + 0.05) floorPts.push([pt[0], pt[1]]);
        }
      }
    }
    if (builtKinetic) {
      for (const st of builtKinetic.stationaryStructures) {
        if (st.material === 'belt') continue;
        for (const poly of st.paths) {
          for (const pt of poly) {
            if (pt[2] <= FLOOR_Z + 0.05) floorPts.push([pt[0], pt[1]]);
          }
        }
      }
    }
    for (const p of workParts) {
      if (p.wbox3 !== null && p.wbox3[4] <= FLOOR_Z + 0.5) {
        floorPts.push(
          [p.wbox3[0], p.wbox3[2]],
          [p.wbox3[1], p.wbox3[2]],
          [p.wbox3[1], p.wbox3[3]],
          [p.wbox3[0], p.wbox3[3]],
        );
      }
    }

    floorReached = false;
    if (floorPts.length >= 3) {
      const p0 = floorPts[0];
      outerFloor: for (let i = 1; i < floorPts.length; i++) {
        const dx1 = floorPts[i][0] - p0[0], dy1 = floorPts[i][1] - p0[1];
        for (let j = i + 1; j < floorPts.length; j++) {
          const cross2 = Math.abs(dx1 * (floorPts[j][1] - p0[1]) - dy1 * (floorPts[j][0] - p0[0]));
          if (cross2 > 2.0) {
            floorReached = true;
            break outerFloor;
          }
        }
      }
    }
  }
  if (!floorReached) {
    faults.push({
      kind: 'stand',
      text: 'Nothing reaches the floor to hold the piece up.',
      nets: [],
      parts: [],
    });
  }

  const outNets: Net[] = routed.map(r => ({
    name: r.entry.specNet.name,
    kind: netKind(r.entry.specNet.name),
    dia: r.dia,
    paths: r.paths,
    ...(r.entry.specNet.insulated ? { insulated: true } : {}),
    ...(togetherState ? { rawPaths: togetherState.rawPathsByName.get(r.entry.specNet.name) } : {}),
    joints: r.joints,
  }));

  const outParts: Built['parts'] = workParts.map(p => ({
    id: p.id,
    type: basePartType(p.type),
    pos: p.pos,
    rot: p.rot,
    box: p.wbox3 ?? [p.pos[0], p.pos[0], p.pos[1], p.pos[1], p.pos[2], p.pos[2]],
    ...(p.type !== basePartType(p.type) ? { header_pins: true } : {}),
  }));

  // Skip heavy 360-degree kinetic swept checks during main-thread fast drag preview (no meshes);
  // exact kinetic buildability checks always run in the full-build worker on release.
  if (builtKinetic && isKineticSpec(specWithPlaced.kinetic) && !(opts.mode === 'fast' && !opts.meshes)) {
    const kineticFaults = checkKineticBuildability({
      spec: specWithPlaced,
      kineticSpec: specWithPlaced.kinetic,
      builtKinetic,
      partsMeta: parts,
      meshes: opts.meshes,
      placedParts: workParts.map(p => ({ id: p.id, type: p.type, pos: p.pos, rot: p.rot })),
      routedNets: outNets,
      supports,
      mode: opts.mode,
    });
    faults.push(...kineticFaults);
  }

  // Loose-wire and loose-pin check: every wire end and every leg, tab and pad in use must touch its own net.
  if (opts.mode !== 'fast' && opts.routing !== 'harness') {
    // A net the router could not draw at all is reported once as open; its pins are not also reported loose.
    const openNetNames = new Set(faults.filter(f => f.kind === 'open').flatMap(f => f.nets));
    const looseFaults = findLooseWireFaults(specWithPlaced, outNets, supports, workParts, builtKinetic, opts.meshes, opts.style, parts, openNetNames);
    faults.push(...looseFaults);
  }

  const closeRuns = opts.mode === 'full' && !useLegacyHarness
    ? findClosePowerRuns(
        specWithPlaced,
        { parts: outParts, nets: outNets },
        parts,
        opts.keepApartGapMm ?? WANTED_POWER_GAP_MM,
      )
    : [];

  const result: Built = {
    parts: outParts,
    nets: outNets,
    heights,
    supports,
    ...(builtKinetic ? { kinetic: builtKinetic } : {}),
    ...(togetherTimedOut ? { timedOut: true } : {}),
    ...(togetherWork ? { work: togetherWork } : {}),
    ...(closeRuns.length > 0 ? { closeRuns } : {}),
    faults,
    ms: performance.now() - tStart,
  };

  WORK_COUNTS_CACHE.set(result, {
    ...togetherCounts,
    meshOverlapChecks,
    bareMetalNetPairs: bareMetalNetPairsChecked,
  });
  if (togetherState) {
    POST_CHECK_CACHE.set(result, {
      minMetalGap,
      jointRadius,
      leadLen,
      wireDia,
      partMetals: nextPartCache,
      netMetals: nextNetCache,
      leftover,
      group1Hits: nextGroup1Hits,
      group2Hits: nextGroup2Hits,
      meshHits: nextMeshHits,
      meshStepMm,
      fastMesh,
    });
    storeTogetherState(result, togetherState);
    const faultyNets = new Set<string>();
    for (const f of faults) {
      const isUnavoidablePitch = f.kind === 'close' && f.text.includes('bend them apart first.');
      if (
        f.kind === 'touch' ||
        f.kind === 'short' ||
        f.kind === 'through' ||
        f.kind === 'open' ||
        (f.kind === 'close' && !isUnavoidablePitch)
      ) {
        for (const nm of f.nets) faultyNets.add(nm);
      }
    }
    recordTogetherFaults(result, faultyNets);
  } else {
    PREV_STORE.set(result, {
      heights,
      tapEdges: nextTapEdges,
      gapFracs: nextGapFracs,
      mstEdges: nextMstEdges,
      exitDirs: nextExitDirs,
      declashEdges: nextDeclashEdges,
    });
  }

  return result;
}

