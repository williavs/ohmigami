// Automatic flat-panel detection (docs/BUILD-METHOD.md):
// Finds coplanar connected wires in any unit (static circuit or moving sculpture) that can be taped
// flat onto one 1:1 paper drawing and soldered flat, then classifies remaining wires into uprights
// (raised with a square metal block) or single pieces. Every wire belongs to exactly one bucket,
// and every internal wire-to-wire joint is assigned to exactly one step.
import { dot, sub } from '../checks/beams.ts';
import { segmentClosest3 } from '../engine/obb.ts';
import type { V3 } from '../types.ts';
import { cross, distanceBetween, times, unit } from './vector.ts';

export type PanelWireInput = {
  id: string;
  number: number;
  corners: V3[];
  diameter: number;
  flat: boolean;
  closed: boolean;
  kind: 'straight' | 'bent' | 'curved' | 'ring' | 'wound-eye';
  shapeKey: string;
  ringCenter?: V3;
  ringAxis?: V3;
  ringRadiusMm?: number;
};

export type FlatPanel = {
  id: string;
  /** Canonical key grouping identical and mirror-image panels ("make 2", "make 4"). */
  shapeKey: string;
  normal: V3;
  origin: V3;
  pieceNumbers: number[];
  /** Internal joints soldered flat on paper while taped to this panel's 1:1 drawing. */
  flatJoints: V3[];
  /** Bounding width and height in the panel's 2D plane (mm). */
  widthMm: number;
  heightMm: number;
};

/** Two pieces that touch (solder together) at some point. */
export type PieceTouch = { a: number; b: number; at: V3 };

export type UnitPartition = {
  panels: FlatPanel[];
  /** Every pair of pieces in the unit that meet, with one meeting point. */
  touches: PieceTouch[];
  /** Pieces that stand perpendicular or angled off a panel / join two panels (Raise step with square metal block). */
  uprights: number[];
  /** Joints soldered during the Raise step. */
  raiseJoints: V3[];
  /** Standalone pieces that belong to no panel and are not uprights. */
  singles: number[];
  /** Joints soldered when adding single pieces. */
  singleJoints: V3[];
  /** Total wire-to-wire joints inside this unit soldered flat on paper vs raised/single. */
  flatJointCount: number;
  totalJointCount: number;
};

type Plane = { normal: V3; offset: number };

const PLANE_TOL_MM = 0.55;
const SAME_JOINT_MM = 0.35;

function canonicalNormal(n: V3): V3 {
  const u = unit(n);
  if (u[2] < -0.99) return [-u[0], -u[1], -u[2]];
  if (Math.abs(u[2]) <= 0.99) {
    if (u[0] < -1e-4 || (Math.abs(u[0]) <= 1e-4 && u[1] < -1e-4)) return [-u[0], -u[1], -u[2]];
  }
  return u;
}

function makePlane(normal: V3, pt: V3): Plane {
  const n = canonicalNormal(normal);
  return { normal: n, offset: dot(n, pt) };
}

function wireLiesInPlane(w: PanelWireInput, plane: Plane, tolMm: number): boolean {
  if (w.kind === 'wound-eye') return false;
  if (!Number.isFinite(plane.normal[0]) || !Number.isFinite(plane.normal[1]) || !Number.isFinite(plane.normal[2]) || !Number.isFinite(plane.offset)) return false;
  for (const c of w.corners) {
    const err = Math.abs(dot(plane.normal, c) - plane.offset);
    if (!Number.isFinite(err) || err > tolMm) return false;
  }
  return true;
}

/** Finds all distinct touch spots between two wires that meet within `touchTolMm` (butt or lap joints). */
function touchPointsBetween(a: PanelWireInput, b: PanelWireInput): V3[] {
  const maxTol = Math.max(0.45, (a.diameter + b.diameter) * 0.62);
  const pts: V3[] = [];
  for (let i = 0; i < a.corners.length - 1; i++) {
    const a0 = a.corners[i], a1 = a.corners[i + 1];
    for (let j = 0; j < b.corners.length - 1; j++) {
      const b0 = b.corners[j], b1 = b.corners[j + 1];
      const c = segmentClosest3(a0[0], a0[1], a0[2], a1[0], a1[1], a1[2], b0[0], b0[1], b0[2], b1[0], b1[1], b1[2]);
      if (c.dist < maxTol) {
        const p: V3 = [c.midX, c.midY, c.midZ];
        if (!pts.some(q => distanceBetween(p, q) < 1.2)) pts.push(p);
      }
    }
  }
  return pts;
}

function planeOfFlatPiece(w: PanelWireInput): Plane | undefined {
  if (!w.flat || w.kind === 'wound-eye') return undefined;
  if (w.kind === 'ring' && w.ringAxis && w.ringCenter) {
    if (Math.hypot(w.ringAxis[0], w.ringAxis[1], w.ringAxis[2]) < 1e-4) return undefined;
    return makePlane(w.ringAxis, w.ringCenter);
  }
  if (w.corners.length < 3) return undefined;
  let d0: V3 | undefined;
  let p0 = w.corners[0];
  for (let i = 1; i < w.corners.length; i++) {
    const seg = sub(w.corners[i], w.corners[i - 1]);
    if (Math.hypot(seg[0], seg[1], seg[2]) < 1e-3) continue;
    if (!d0) {
      d0 = unit(seg);
      p0 = w.corners[i - 1];
      continue;
    }
    const n = cross(d0, seg);
    if (Math.hypot(n[0], n[1], n[2]) > 0.05) return makePlane(n, p0);
  }
  return undefined;
}

function planeOfStraightPair(a: PanelWireInput, b: PanelWireInput): Plane | undefined {
  if (a.corners.length < 2 || b.corners.length < 2) return undefined;
  const va = sub(a.corners[a.corners.length - 1], a.corners[0]);
  const vb = sub(b.corners[b.corners.length - 1], b.corners[0]);
  if (Math.hypot(va[0], va[1], va[2]) < 1e-3 || Math.hypot(vb[0], vb[1], vb[2]) < 1e-3) return undefined;
  const n = cross(unit(va), unit(vb));
  if (Math.hypot(n[0], n[1], n[2]) < 0.08) return undefined;
  return makePlane(n, a.corners[0]);
}

function dedupeJoints(pts: V3[]): V3[] {
  const out: V3[] = [];
  for (const p of pts) {
    if (!out.some(q => distanceBetween(p, q) < SAME_JOINT_MM)) out.push(p);
  }
  return out;
}

function panelDimensionsAndKey(wires: PanelWireInput[], normal: V3): { origin: V3; widthMm: number; heightMm: number; shapeKey: string } {
  // Stable orthonormal basis (u, v) in the panel plane
  const ref: V3 = Math.abs(normal[2]) < 0.85 ? [0, 0, 1] : [1, 0, 0];
  const u = unit(cross(ref, normal));
  const v = cross(normal, u);
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  let sumX = 0, sumY = 0, sumZ = 0, count = 0;
  for (const w of wires) {
    for (const c of w.corners) {
      const pu = dot(c, u), pv = dot(c, v);
      if (pu < minU) minU = pu; if (pu > maxU) maxU = pu;
      if (pv < minV) minV = pv; if (pv > maxV) maxV = pv;
      sumX += c[0]; sumY += c[1]; sumZ += c[2]; count++;
    }
  }
  const widthMm = Math.max(1, maxU - minU);
  const heightMm = Math.max(1, maxV - minV);
  const origin: V3 = count > 0 ? [sumX / count, sumY / count, sumZ / count] : [0, 0, 0];
  // Canonical mirror/rotation-invariant signature of the panel's piece shapes & bounding box
  const dims = [Math.round(widthMm), Math.round(heightMm)].sort((a, b) => a - b);
  const keys = wires.map(w => w.shapeKey).sort();
  const shapeKey = `panel|${dims[0]}x${dims[1]}|n=${wires.length}|${keys.join('+')}`;
  return { origin, widthMm, heightMm, shapeKey };
}

/**
 * Automatically partitions the wire pieces of one unit into:
 * - `panels`: coplanar connected sub-assemblies soldered flat on paper (maximum flat joints!)
 * - `uprights`: wires standing off or bridging panels (Raise step with square metal block)
 * - `singles`: standalone non-panel pieces
 */
export function partitionUnitIntoPanels(wires: PanelWireInput[], idPrefix: string): UnitPartition {
  if (!wires.length) {
    return { panels: [], touches: [], uprights: [], raiseJoints: [], singles: [], singleJoints: [], flatJointCount: 0, totalJointCount: 0 };
  }

  // Precompute all pairwise wire-to-wire touches inside this unit
  const adj = new Map<number, Map<number, V3[]>>();
  for (const w of wires) adj.set(w.number, new Map());
  for (let i = 0; i < wires.length; i++) {
    for (let j = i + 1; j < wires.length; j++) {
      const pts = touchPointsBetween(wires[i], wires[j]);
      if (pts.length > 0) {
        adj.get(wires[i].number)!.set(wires[j].number, pts);
        adj.get(wires[j].number)!.set(wires[i].number, pts);
      }
    }
  }

  const byNum = new Map(wires.map(w => [w.number, w]));
  const remaining = new Set(wires.map(w => w.number));
  const panels: FlatPanel[] = [];
  const touches: PieceTouch[] = [];
  for (let i = 0; i < wires.length; i++) {
    for (let j = i + 1; j < wires.length; j++) {
      const at = adj.get(wires[i].number)!.get(wires[j].number)?.[0];
      if (at) touches.push({ a: Math.min(wires[i].number, wires[j].number), b: Math.max(wires[i].number, wires[j].number), at });
    }
  }

  // Track which pairwise joints have been assigned to a step (each joint made in EXACTLY ONE step!)
  const pairKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  const assignedPairs = new Set<string>();

  while (remaining.size >= 2) {
    // Collect candidate planes from unassigned pieces
    const candPlanes: Plane[] = [];
    const addPlane = (p: Plane | undefined) => {
      if (!p) return;
      if (!candPlanes.some(q => Math.abs(dot(q.normal, p.normal)) > 0.996 && Math.abs(q.offset - p.offset) < 0.6)) {
        candPlanes.push(p);
      }
    };
    const remList = [...remaining].map(n => byNum.get(n)!);
    for (const w of remList) addPlane(planeOfFlatPiece(w));
    for (const w of remList) {
      if (w.kind !== 'straight') continue;
      for (const otherNum of adj.get(w.number)!.keys()) {
        if (!remaining.has(otherNum) || otherNum <= w.number) continue;
        addPlane(planeOfStraightPair(w, byNum.get(otherNum)!));
      }
    }

    let bestComp: { plane: Plane; nums: number[]; pairKeys: string[]; jointPts: V3[] } | undefined;

    for (const plane of candPlanes) {
      // Allow slightly wider tolerance (1.20 mm) for straight spokes slanting 1.05 mm from a flat wheel rim to its center hub,
      // while keeping twin rims (>= 2.10 mm apart) strictly separate into two identical half-wheel panels!
      const hasRingOnPlane = remList.some(w => w.kind === 'ring' && wireLiesInPlane(w, plane, PLANE_TOL_MM));
      const inPlane = remList.filter(w => {
        const tol =
          hasRingOnPlane && w.kind === 'straight'
            ? 1.2
            : Math.max(PLANE_TOL_MM, w.diameter * 0.62);
        return wireLiesInPlane(w, plane, tol);
      });
      if (inPlane.length < 2) continue;
      const inPlaneSet = new Set(inPlane.map(w => w.number));

      // Split into connected components within this plane
      const visited = new Set<number>();
      for (const start of inPlane) {
        if (visited.has(start.number)) continue;
        const comp: number[] = [];
        const queue = [start.number];
        visited.add(start.number);
        while (queue.length > 0) {
          const cur = queue.shift()!;
          comp.push(cur);
          for (const nb of adj.get(cur)!.keys()) {
            if (inPlaneSet.has(nb) && !visited.has(nb)) {
              visited.add(nb);
              queue.push(nb);
            }
          }
        }
        if (comp.length < 2) continue;
        const pks: string[] = [];
        const jpts: V3[] = [];
        for (let i = 0; i < comp.length; i++) {
          for (let j = i + 1; j < comp.length; j++) {
            const pts = adj.get(comp[i])!.get(comp[j]);
            if (pts?.length) {
              pks.push(pairKey(comp[i], comp[j]));
              jpts.push(...pts);
            }
          }
        }
        // Prefer larger panels with more flat joints (tie-break: prefer horizontal Z planes and more pieces)
        const isHoriz = Math.abs(plane.normal[2]) > 0.95 ? 1 : 0;
        const score = jpts.length * 10 + comp.length * 2 + isHoriz;
        const bestScore = bestComp
          ? bestComp.jointPts.length * 10 + bestComp.nums.length * 2 + (Math.abs(bestComp.plane.normal[2]) > 0.95 ? 1 : 0)
          : -1;
        if (score > bestScore) {
          bestComp = { plane, nums: comp.sort((a, b) => a - b), pairKeys: pks, jointPts: jpts };
        }
      }
    }

    if (!bestComp) break;
    for (const n of bestComp.nums) remaining.delete(n);
    for (const pk of bestComp.pairKeys) assignedPairs.add(pk);
    const compWires = bestComp.nums.map(n => byNum.get(n)!);
    // Include closed-ring butt joints on flat panels (those are soldered flat on paper too!)
    const ringJoints = compWires.filter(w => w.closed).map(w => w.corners[0]);
    const meta = panelDimensionsAndKey(compWires, bestComp.plane.normal);
    panels.push({
      id: `${idPrefix}-panel-${panels.length + 1}`,
      shapeKey: meta.shapeKey,
      normal: bestComp.plane.normal,
      origin: meta.origin,
      pieceNumbers: bestComp.nums,
      flatJoints: dedupeJoints([...bestComp.jointPts, ...ringJoints]),
      widthMm: meta.widthMm,
      heightMm: meta.heightMm,
    });
  }

  // Classify remaining pieces into uprights (touching any panel!) vs singles (independent wires).
  const panelPieceSet = new Set(panels.flatMap(p => p.pieceNumbers));
  const uprights: number[] = [];
  const singles: number[] = [];

  for (const num of [...remaining].sort((a, b) => a - b)) {
    const touchesPanel = [...adj.get(num)!.keys()].some(nb => panelPieceSet.has(nb));
    if (panels.length > 0 && touchesPanel && byNum.get(num)!.kind !== 'wound-eye') {
      uprights.push(num);
    } else {
      singles.push(num);
    }
  }

  // Assign every remaining unassigned wire-to-wire joint to EITHER raiseJoints OR singleJoints (EXACTLY ONCE!)
  const uprightSet = new Set(uprights);
  const raiseJointPts: V3[] = [];
  const singleJointPts: V3[] = [];

  for (let i = 0; i < wires.length; i++) {
    for (let j = i + 1; j < wires.length; j++) {
      const a = wires[i].number, b = wires[j].number;
      const pk = pairKey(a, b);
      if (assignedPairs.has(pk)) continue;
      const pts = adj.get(a)!.get(b);
      if (!pts?.length) continue;
      assignedPairs.add(pk);
      // Joint between two different panels, or involving an upright -> Raise step!
      if (
        (panelPieceSet.has(a) && panelPieceSet.has(b)) ||
        uprightSet.has(a) ||
        uprightSet.has(b)
      ) {
        raiseJointPts.push(...pts);
      } else {
        singleJointPts.push(...pts);
      }
    }
  }
  // Self-closing ring joints on standalone single rings
  for (const num of singles) {
    const w = byNum.get(num)!;
    if (w.closed) singleJointPts.push(w.corners[0]);
  }

  const raiseJoints = dedupeJoints(raiseJointPts);
  const singleJoints = dedupeJoints(singleJointPts);
  const flatJointCount = panels.reduce((s, p) => s + p.flatJoints.length, 0);
  const totalJointCount = flatJointCount + raiseJoints.length + singleJoints.length;

  return {
    panels,
    touches,
    uprights,
    raiseJoints,
    singles,
    singleJoints,
    flatJointCount,
    totalJointCount,
  };
}
