// Physical build rules for turning routed 3D wires into real cut-and-bent brass pieces and bent part legs.
// Single source of truth used by both the guide and test/guide.ts.
import { availableExtraLegMm, modelLegLengthMm, partLegSpec } from '../engine/legs.ts';
import { placedBox3 } from '../engine/math.ts';
import { canTakeHeaderPins, effectivePartMeta, mergeBoardWithHeaderMeshes } from '../shelf/headers.ts';
import { makePartObb, segmentHitsObb, type PartObb } from '../engine/obb.ts';
import type { Built, Net, PartMesh, Parts, Spec, V3 } from '../types.ts';
import { centrelineRadius, distanceAlongWire, polylineLength, shapeOf, tangentLength, type Shape } from './bends.ts';
import { distanceBetween, plus, times, unit } from './vector.ts';
import { buildGraph, cornersOf, otherEnd, runsOfGraph, SAME_SPOT_MM, type Edge, type Graph, type Run } from './wire-graph.ts';

/** Shortest cut brass wire a person can hold, bend, and solder reliably (mm). */
export const MIN_PIECE_MM = 10.0;
/** Absolute minimum real wire length in any guide; shorter gaps become solder drops or bent legs. */
export const MIN_GUIDE_PIECE_MM = 8.0;
/** Shortest jog or segment between bends on a brass wire piece (mm). */
export const MIN_JOG_MM = 3.0;
/** Minimum distance along the cut wire between bends and from each cut end to the nearest bend (mm). */
export const MIN_BEND_SPACING_MM = 3.0;
/** Numeric tolerance (mm) for rule checks. */
const RULE_TOL_MM = 0.05;
/** Iron reachability ray parameters: tapered 0.75 mm radius tip clearing 22 mm out from the joint without hitting a body. */
const IRON_RAY_START_MM = 2.2;
const IRON_RAY_LENGTH_MM = 22.0;
const IRON_TIP_RADIUS_MM = 0.75;

export type PinRef = { part: string; pin: string };

/** One part's own bendable lead reaching from its STEP pin tip to a brass wire or another pin. */
export type LegConnection = {
  net: string;
  kind: Net['kind'];
  part: string;
  pin: string;
  shape: Shape;
  corners: V3[];
  centrelineLength: number;
  /** Total real leg length measured from the component body (STEP model leg + extra routed length). */
  totalLegLengthMm: number;
  /** Datasheet maximum real leg length (mm). */
  maxLegLengthMm: number;
  source: string;
  diameter: number;
  /** Other pins directly reached by this leg (e.g. a resistor leg bent straight to an LED pin). */
  reachesPins: PinRef[];
  /** Brass piece numbers this leg is soldered to (populated after numbering). */
  reachesPieces: number[];
  foot: boolean;
};

export type BuildViolationKind =
  | 'short-piece'
  | 'solder-bridge'
  | 'short-jog'
  | 'close-bend'
  | 'unreachable-joint'
  | 'leg-too-long';

export type BuildViolation = {
  kind: BuildViolationKind;
  message: string;
  at?: V3;
  pieceNumber?: number;
};

export type NetPinInfo = {
  part: string;
  pin: string;
  partType: string;
  point: V3;
  bendable: boolean;
  modelLegMm: number;
  maxLegMm: number;
  extraReachMm: number;
  source: string;
};

/** A sub-8 mm gap that no hand cuts from brass: bridged with a drop of solder or a part's own bent leg. */
export type DirectJoin = {
  net: string;
  kind: Net['kind'];
  method: 'solder-drop' | 'bent-leg';
  corners: V3[];
  lengthMm: number;
  pins: PinRef[];
  reachesPieces: number[];
  /** Pins already joined by the joint of their own brass piece (the drop only bridges the gap between pieces). */
  joinedPins?: PinRef[];
};

export type DecomposedNet = {
  points: V3[];
  brassRuns: Run[];
  legConnections: LegConnection[];
  directJoins: DirectJoin[];
};

const pinPriority = (partType: string): number => {
  // Prefer bending passive axial resistors/diodes before LEDs, electrolytics, or TO-92 transistors.
  if (partType === 'resistor' || partType.startsWith('kc-r-axial-')) return 3;
  if (partType === 'diode' || partType.startsWith('kc-d-do-') || partType === 'cerc' || partType.startsWith('kc-c-')) return 2;
  return 1;
};

function subgraphFromEdges(points: V3[], edges: Edge[]): Graph {
  const edgesAt: number[][] = points.map(() => []);
  edges.forEach((edge, idx) => {
    edgesAt[edge[0]].push(idx);
    edgesAt[edge[1]].push(idx);
  });
  return { points, edges, edgesAt };
}

function runLength(points: V3[], run: Run): number {
  let total = 0;
  for (let i = 1; i < run.length; i++) total += distanceBetween(points[run[i - 1]], points[run[i]]);
  return total;
}

function legShapeOf(corners: V3[]): Shape {
  const legDia = 0.5;
  let minSeg = Infinity;
  for (let i = 1; i < corners.length; i++) minSeg = Math.min(minSeg, distanceBetween(corners[i - 1], corners[i]));
  // Soft tinned-copper THT legs bend tightly; keep radius <= 40% of the shortest segment so bend tangents never overlap.
  const maxCentrelineR = Number.isFinite(minSeg) ? Math.max(0.02, minSeg * 0.4) : 0.4;
  const centrelineR = Math.min(0.4, maxCentrelineR);
  return shapeOf(corners, legDia, centrelineR - legDia * 0.5);
}

/**
 * Splits one net's wire paths into:
 * - `legConnections`: bendable part legs reaching from their pin tip to a wire or adjacent pin
 * - `brassRuns`: continuous cut brass wire runs (straight spines/rails unbroken, side wires ending on long ones)
 */
export function decomposeNetByBuildRules(
  netName: string,
  netKind: Net['kind'],
  paths: V3[][],
  pins: NetPinInfo[],
  diameter: number,
  tableZ: number,
  flexible = false,
): DecomposedNet {
  const graph = buildGraph(paths);
  if (!graph.edges.length) return { points: graph.points, brassRuns: [], legConnections: [], directJoins: [] };

  const { points } = graph;
  const active = new Uint8Array(graph.edges.length).fill(1);
  const degreeOf = (v: number): number => {
    let d = 0;
    for (const eIdx of graph.edgesAt[v]) if (active[eIdx]) d++;
    return d;
  };
  const activeEdgesOf = (v: number): number[] => graph.edgesAt[v].filter(eIdx => active[eIdx]);

  const pinsAtVertex = new Map<number, NetPinInfo[]>();
  for (const pin of pins) {
    const v = points.findIndex(pt => distanceBetween(pt, pin.point) < SAME_SPOT_MM);
    if (v >= 0) {
      const list = pinsAtVertex.get(v) ?? [];
      list.push(pin);
      pinsAtVertex.set(v, list);
    }
  }

  const isFootVertex = (v: number) => points[v][2] <= tableZ + SAME_SPOT_MM;
  const usedLegPins = new Set<string>();
  const legByEndVertex = new Map<number, LegConnection[]>();
  const legConnections: LegConnection[] = [];

  const registerLeg = (pin: NetPinInfo, run: Run) => {
    usedLegPins.add(`${pin.part}\0${pin.pin}`);
    const cornerIdx = cornersOf(points, run);
    const corners = cornerIdx.map(i => points[run[i]]);
    const shape = legShapeOf(corners);
    const centrelineLength = polylineLength(corners);
    const reachesPins: PinRef[] = [];
    for (let i = 1; i < run.length; i++) {
      for (const other of pinsAtVertex.get(run[i]) ?? []) {
        if (other.part !== pin.part || other.pin !== pin.pin) {
          reachesPins.push({ part: other.part, pin: other.pin });
        }
      }
    }
    const leg: LegConnection = {
      net: netName,
      kind: netKind,
      part: pin.part,
      pin: pin.pin,
      shape,
      corners,
      centrelineLength,
      totalLegLengthMm: pin.modelLegMm + shape.cutLength,
      maxLegLengthMm: pin.maxLegMm,
      source: pin.source,
      diameter,
      reachesPins,
      reachesPieces: [],
      foot: isFootVertex(run[run.length - 1]),
    };
    legConnections.push(leg);
    const endV = run[run.length - 1];
    const list = legByEndVertex.get(endV) ?? [];
    list.push(leg);
    legByEndVertex.set(endV, list);
  };

  const extendLegAlong = (leg: LegConnection, oldEndV: number, extraRun: Run) => {
    const newEndV = extraRun[extraRun.length - 1];
    const combinedPts = [...leg.corners, ...extraRun.slice(1).map(v => points[v])];
    const cleanedCorners: V3[] = [combinedPts[0]];
    for (let i = 1; i < combinedPts.length - 1; i++) {
      const a = cleanedCorners[cleanedCorners.length - 1], b = combinedPts[i], c = combinedPts[i + 1];
      if (distanceBetween(a, b) < 1e-4) continue;
      const u = unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
      const w = unit([c[0] - b[0], c[1] - b[1], c[2] - b[2]]);
      if (u[0] * w[0] + u[1] * w[1] + u[2] * w[2] < 0.9999) cleanedCorners.push(b);
    }
    cleanedCorners.push(combinedPts[combinedPts.length - 1]);
    const newShape = legShapeOf(cleanedCorners);
    const oldList = legByEndVertex.get(oldEndV);
    if (oldList) legByEndVertex.set(oldEndV, oldList.filter(l => l !== leg));
    leg.corners = cleanedCorners;
    leg.shape = newShape;
    leg.centrelineLength = polylineLength(cleanedCorners);
    const pinInfo = pins.find(p => p.part === leg.part && p.pin === leg.pin)!;
    leg.totalLegLengthMm = pinInfo.modelLegMm + newShape.cutLength;
    leg.foot = leg.foot || isFootVertex(newEndV);
    for (let i = 1; i < extraRun.length; i++) {
      for (const other of pinsAtVertex.get(extraRun[i]) ?? []) {
        if ((other.part !== leg.part || other.pin !== leg.pin) &&
          !leg.reachesPins.some(p => p.part === other.part && p.pin === other.pin)) {
          leg.reachesPins.push({ part: other.part, pin: other.pin });
        }
      }
    }
    const newList = legByEndVertex.get(newEndV) ?? [];
    newList.push(leg);
    legByEndVertex.set(newEndV, newList);
  };

  // Step A0: peel short straight vertical leg drops (<= 3.5 mm) leaving a bendable pin to its first bend/junction.
  // This keeps horizontal bus wires completely flat and unbroken (e.g. resistors/LEDs dropping 0.3–2.4 mm to a rail).
  for (const [v0, vPins] of pinsAtVertex) {
    if (degreeOf(v0) === 0 || isFootVertex(v0)) continue;
    const bendable = vPins.find(p => p.bendable && !usedLegPins.has(`${p.part}\0${p.pin}`));
    if (!bendable) continue;
    const eIdx = activeEdgesOf(v0).find(ei => {
      const v1 = otherEnd(graph.edges[ei], v0);
      if (isFootVertex(v1)) return false;
      const segLen = distanceBetween(points[v0], points[v1]);
      const dz = points[v1][2] - points[v0][2];
      return segLen > 0.02 && segLen <= 3.5 && dz / segLen < -0.95 && segLen <= bendable.extraReachMm && degreeOf(v1) >= 2;
    });
    if (eIdx === undefined) continue;
    const v1 = otherEnd(graph.edges[eIdx], v0);
    active[eIdx] = 0;
    registerLeg(bendable, [v0, v1]);
  }

  // Step A1: if a peeled leg ends at a degree-1 leaf connected by a tiny (< 3 mm) stub to a junction/pin, absorb that stub into the leg.
  let a1Progress = true;
  while (a1Progress) {
    a1Progress = false;
    for (const [endV, legs] of [...legByEndVertex.entries()]) {
      if (legs.length === 0 || degreeOf(endV) !== 1 || isFootVertex(endV)) continue;
      const eIdx = activeEdgesOf(endV)[0];
      if (eIdx === undefined) continue;
      const nextV = otherEnd(graph.edges[eIdx], endV);
      if (isFootVertex(nextV)) continue;
      const segLen = distanceBetween(points[endV], points[nextV]);
      if (segLen >= MIN_JOG_MM) continue;
      const leg = legs.find(l => l.totalLegLengthMm + segLen <= l.maxLegLengthMm);
      if (!leg) continue;
      active[eIdx] = 0;
      extendLegAlong(leg, endV, [endV, nextV]);
      a1Progress = true;
      break;
    }
  }

  // Step A: peel short leaf walks (< MIN_PIECE_MM) or isolated 2-pin legs leaving a bendable pin to a junction or another pin.
  let progress = true;
  while (progress) {
    progress = false;
    const candidates: { v0: number; pin: NetPinInfo; walk: Run; edgeIds: number[]; walkLen: number; endsAtPin: boolean }[] = [];

    for (const [v0, vPins] of pinsAtVertex) {
      if (degreeOf(v0) !== 1 || isFootVertex(v0)) continue;
      const bendable = vPins.find(p => p.bendable && !usedLegPins.has(`${p.part}\0${p.pin}`));
      if (!bendable) continue;

      const walk: Run = [v0];
      const edgeIds: number[] = [];
      let prev = -1;
      let curr = v0;
      while (true) {
        const nextEdges = activeEdgesOf(curr).filter(eIdx => otherEnd(graph.edges[eIdx], curr) !== prev);
        if (nextEdges.length !== 1) break;
        const eIdx = nextEdges[0];
        const next = otherEnd(graph.edges[eIdx], curr);
        edgeIds.push(eIdx);
        walk.push(next);
        prev = curr;
        curr = next;
        // Stop at any junction, floor foot, or another pin.
        if (degreeOf(curr) !== 2 || isFootVertex(curr) || (pinsAtVertex.get(curr)?.length ?? 0) > 0) break;
      }

      const endV = walk[walk.length - 1];
      if (isFootVertex(endV)) continue; // keep floor legs for Step C only if < MIN_PIECE_MM
      const walkLen = runLength(points, walk);
      const endsAtPin = (pinsAtVertex.get(endV)?.length ?? 0) > 0;
      const isolatedTwoPin = endsAtPin && degreeOf(endV) === 1;
      // Only peel if it is shorter than MIN_PIECE_MM (a stub/short hop) or an isolated 2-pin bare net; keep >= 10 mm bus/sleeved runs intact.
      if (walkLen <= bendable.extraReachMm && (walkLen < MIN_PIECE_MM || (isolatedTwoPin && !flexible))) {
        candidates.push({ v0, pin: bendable, walk, edgeIds, walkLen, endsAtPin });
      }
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) =>
        Number(a.walkLen >= MIN_JOG_MM) - Number(b.walkLen >= MIN_JOG_MM) ||
        pinPriority(b.pin.partType) - pinPriority(a.pin.partType) ||
        a.walkLen - b.walkLen,
      );
      const chosen = candidates[0];
      if (chosen.edgeIds.every(eIdx => active[eIdx])) {
        for (const eIdx of chosen.edgeIds) active[eIdx] = 0;
        registerLeg(chosen.pin, chosen.walk);
        progress = true;
      }
    }
  }

  // Step B: decompose remaining edges into continuous runs; flexible insulated hookup wires use a small bend radius.
  const remainingEdges: Edge[] = [];
  graph.edges.forEach((edge, idx) => { if (active[idx]) remainingEdges.push(edge); });
  const remainingGraph = subgraphFromEdges(points, remainingEdges);
  const bendableVertices = new Set<number>();
  for (let v = 0; v < points.length; v++) {
    if (remainingGraph.edgesAt[v].length !== 1) continue;
    const hasUnusedBendablePin = (pinsAtVertex.get(v) ?? []).some(p => p.bendable && !usedLegPins.has(`${p.part}\0${p.pin}`));
    const hasSpareLeg = (legByEndVertex.get(v) ?? []).some(l => l.maxLegLengthMm - l.totalLegLengthMm >= 4.0);
    if (hasUnusedBendablePin || hasSpareLeg) bendableVertices.add(v);
  }
  const pinVertices = new Set<number>(pinsAtVertex.keys());
  const { runs: rawBrassRuns } = runsOfGraph(
    remainingGraph,
    diameter,
    bendableVertices,
    pinVertices,
    flexible ? 0.05 : undefined,
    flexible,
  );

  // Step C: absorb any short brass run (< MIN_PIECE_MM) into an adjacent bendable part's own leg when within its real reach.
  // Loop until fixed point so a short run peeled onto a bendable pin can then absorb a tiny adjacent stub (e.g. 0.2 mm).
  const runShapeOf = (run: Run): { corners: V3[]; shape: Shape } => {
    const corners = cornersOf(points, run).map(i => points[run[i]]);
    if (flexible) {
      let minSeg = Infinity;
      for (let i = 1; i < corners.length; i++) minSeg = Math.min(minSeg, distanceBetween(corners[i - 1], corners[i]));
      const maxClR = Number.isFinite(minSeg) ? Math.max(0.02, minSeg * 0.4) : 0.25;
      return { corners, shape: shapeOf(corners, diameter, Math.min(0.25, maxClR) - diameter * 0.5) };
    }
    return { corners, shape: shapeOf(corners, diameter) };
  };
  const brassRuns: Run[] = [];
  let pendingShort: Run[] = [];
  for (const run of rawBrassRuns) {
    const { shape } = runShapeOf(run);
    if (shape.cutLength < MIN_PIECE_MM - RULE_TOL_MM && run[0] !== run[run.length - 1]) {
      pendingShort.push(run);
    } else {
      brassRuns.push(run);
    }
  }

  let cProgress = true;
  while (cProgress && pendingShort.length > 0) {
    cProgress = false;
    const stillShort: Run[] = [];
    for (const run of pendingShort) {
      const runLen = runLength(points, run);
      const startV = run[0];
      const endV = run[run.length - 1];

      // Option 1: extend an already-peeled LegConnection whose end touches startV or endV.
      type LegExtend = { leg: LegConnection; reverseRun: boolean; spare: number; prio: number };
      const extendCandidates: LegExtend[] = [];
      for (const [v, reverseRun] of [[startV, false], [endV, true]] as const) {
        for (const leg of legByEndVertex.get(v) ?? []) {
          const spare = leg.maxLegLengthMm - (leg.totalLegLengthMm + runLen);
          if (spare >= 0) {
            const pinMeta = pins.find(p => p.part === leg.part && p.pin === leg.pin);
            extendCandidates.push({ leg, reverseRun, spare, prio: pinPriority(pinMeta?.partType ?? '') });
          }
        }
      }
      if (extendCandidates.length > 0) {
        extendCandidates.sort((a, b) => b.prio - a.prio || b.spare - a.spare);
        const chosen = extendCandidates[0];
        const orderedRun = chosen.reverseRun ? [...run].reverse() : run;
        extendLegAlong(chosen.leg, orderedRun[0], orderedRun);
        cProgress = true;
        continue;
      }

      // Option 2: start a new LegConnection from an unused bendable pin at startV or endV.
      type PinStart = { pin: NetPinInfo; reverseRun: boolean; spare: number; prio: number };
      const startCandidates: PinStart[] = [];
      for (const [v, reverseRun] of [[startV, false], [endV, true]] as const) {
        for (const pin of pinsAtVertex.get(v) ?? []) {
          if (!pin.bendable || usedLegPins.has(`${pin.part}\0${pin.pin}`)) continue;
          const spare = pin.extraReachMm - runLen;
          if (spare >= 0) startCandidates.push({ pin, reverseRun, spare, prio: pinPriority(pin.partType) });
        }
      }
      if (startCandidates.length > 0) {
        startCandidates.sort((a, b) => b.prio - a.prio || b.spare - a.spare);
        const chosen = startCandidates[0];
        registerLeg(chosen.pin, chosen.reverseRun ? [...run].reverse() : run);
        cProgress = true;
        continue;
      }

      // Option 3: if a short brass stub meets an interior vertex of a long brass run at a T-junction,
      // split that brass run at the junction and bend the stub onto one half so BOTH halves stay >= MIN_PIECE_MM!
      let spliced = false;
      for (let bi = 0; bi < brassRuns.length && !spliced; bi++) {
        const host = brassRuns[bi];
        if (host[0] === host[host.length - 1]) continue;
        for (const [v, reverseRun] of [[startV, false], [endV, true]] as const) {
          const hitIdx = host.indexOf(v);
          if (hitIdx <= 0 || hitIdx >= host.length - 1) continue;
          const orderedStub = reverseRun ? [...run].reverse() : run; // starts at v
          const leftHalf = host.slice(0, hitIdx + 1); // ends at v
          const rightHalf = host.slice(hitIdx);       // starts at v
          const candidates: [Run, Run][] = [
            [[...leftHalf, ...orderedStub.slice(1)], rightHalf],
            [leftHalf, [...orderedStub.slice(1).reverse(), ...rightHalf]],
          ];
          for (const [candA, candB] of candidates) {
            const { corners: cA, shape: sA } = runShapeOf(candA);
            const { corners: cB, shape: sB } = runShapeOf(candB);
            if (sA.cutLength < MIN_PIECE_MM - RULE_TOL_MM || sB.cutLength < MIN_PIECE_MM - RULE_TOL_MM) continue;
            const okBends = (corners: V3[], shape: Shape) => {
              if (flexible) return true;
              let segOk = true;
              for (let i = 1; i < corners.length; i++) {
                if (distanceBetween(corners[i - 1], corners[i]) < MIN_JOG_MM - RULE_TOL_MM) segOk = false;
              }
              if (!segOk) return false;
              let prev = 0;
              for (const b of shape.bends) {
                if (b.distance - prev < MIN_BEND_SPACING_MM - RULE_TOL_MM) return false;
                if (shape.cutLength - b.distance < MIN_BEND_SPACING_MM - RULE_TOL_MM) return false;
                prev = b.distance;
              }
              return true;
            };
            if (!okBends(cA, sA) || !okBends(cB, sB)) continue;
            brassRuns.splice(bi, 1, candA, candB);
            cProgress = true;
            spliced = true;
            break;
          }
          if (spliced) break;
        }
      }
      if (spliced) continue;

      stillShort.push(run);
    }
    pendingShort = stillShort;
  }

  // Step C2: no real cut piece may be under 8 mm (MIN_GUIDE_PIECE_MM).
  // 1) For flexible insulated wire, merge end-to-end or splice onto an adjacent flexible run.
  // 2) For rigid brass wire, splice onto an adjacent >= 8 mm brass run when bend tangents fit.
  // 3) Anything still under 8 mm becomes a DirectJoin ("join with a drop of solder" or "bend the part's own leg across").
  const radius = flexible ? 0.05 : centrelineRadius(diameter);
  const tangentsFit = (corners: V3[], shape: Shape): boolean => {
    if (flexible) return true;
    for (let i = 0; i < shape.bends.length; i++) {
      const a = corners[i], b = corners[i + 1], c = corners[i + 2];
      const t = tangentLength(shape.bends[i].angle, radius);
      if (t > distanceBetween(a, b) + 1e-6 || t > distanceBetween(b, c) + 1e-6) return false;
    }
    return true;
  };

  const shapeRulesOk = (corners: V3[], shape: Shape): boolean => {
    if (flexible) return true;
    for (let i = 1; i < corners.length; i++) {
      if (distanceBetween(corners[i - 1], corners[i]) < MIN_JOG_MM - RULE_TOL_MM) return false;
    }
    let prev = 0;
    for (const b of shape.bends) {
      if (b.distance - prev < MIN_BEND_SPACING_MM - RULE_TOL_MM) return false;
      if (shape.cutLength - b.distance < MIN_BEND_SPACING_MM - RULE_TOL_MM) return false;
      prev = b.distance;
    }
    return true;
  };

  let remainingSub8: Run[] = [];
  for (const run of pendingShort) {
    const { shape } = runShapeOf(run);
    if (shape.cutLength >= MIN_GUIDE_PIECE_MM - RULE_TOL_MM) {
      brassRuns.push(run);
    } else {
      remainingSub8.push(run);
    }
  }

  // First coalesce any remainingSub8 runs that meet end-to-end into single continuous runs before splicing.
  let coalesceProgress = true;
  while (coalesceProgress && remainingSub8.length > 1) {
    coalesceProgress = false;
    outer: for (let i = 0; i < remainingSub8.length; i++) {
      const a = remainingSub8[i];
      if (a[0] === a[a.length - 1]) continue;
      for (let j = i + 1; j < remainingSub8.length; j++) {
        const b = remainingSub8[j];
        if (b[0] === b[b.length - 1]) continue;
        let combined: Run | undefined;
        if (a[a.length - 1] === b[0]) combined = [...a, ...b.slice(1)];
        else if (a[a.length - 1] === b[b.length - 1]) combined = [...a, ...[...b].reverse().slice(1)];
        else if (a[0] === b[b.length - 1]) combined = [...b, ...a.slice(1)];
        else if (a[0] === b[0]) combined = [...[...b].reverse(), ...a.slice(1)];
        if (combined) {
          remainingSub8.splice(j, 1);
          remainingSub8[i] = combined;
          coalesceProgress = true;
          break outer;
        }
      }
    }
  }
  {
    const still: Run[] = [];
    for (const r of remainingSub8) {
      if (runShapeOf(r).shape.cutLength >= MIN_GUIDE_PIECE_MM - RULE_TOL_MM) brassRuns.push(r);
      else still.push(r);
    }
    remainingSub8 = still;
  }

  let sub8Progress = true;
  while (sub8Progress && remainingSub8.length > 0) {
    sub8Progress = false;
    const nextSub8: Run[] = [];
    for (const run of remainingSub8) {
      const startV = run[0];
      const endV = run[run.length - 1];
      let merged = false;

      // Try end-to-end merge with an existing brassRun (especially flexible insulated stubs).
      for (let bi = 0; bi < brassRuns.length && !merged; bi++) {
        const host = brassRuns[bi];
        if (host[0] === host[host.length - 1]) continue;
        let combined: Run | undefined;
        if (host[host.length - 1] === startV) combined = [...host, ...run.slice(1)];
        else if (host[host.length - 1] === endV) combined = [...host, ...[...run].reverse().slice(1)];
        else if (host[0] === endV) combined = [...run, ...host.slice(1)];
        else if (host[0] === startV) combined = [...[...run].reverse(), ...host.slice(1)];
        if (!combined) continue;
        const { corners, shape } = runShapeOf(combined);
        if (shape.cutLength >= MIN_GUIDE_PIECE_MM - RULE_TOL_MM && tangentsFit(corners, shape)) {
          brassRuns[bi] = combined;
          merged = true;
          sub8Progress = true;
        }
      }
      if (merged) continue;

      // Try T-junction splice onto an existing brassRun when both halves stay >= 8 mm and bend tangents fit.
      for (let bi = 0; bi < brassRuns.length && !merged; bi++) {
        const host = brassRuns[bi];
        if (host[0] === host[host.length - 1]) continue;
        for (const [v, reverseRun] of [[startV, false], [endV, true]] as const) {
          const hitIdx = host.indexOf(v);
          if (hitIdx <= 0 || hitIdx >= host.length - 1) continue;
          const orderedStub = reverseRun ? [...run].reverse() : run;
          const leftHalf = host.slice(0, hitIdx + 1);
          const rightHalf = host.slice(hitIdx);
          const cands: [Run, Run][] = [
            [[...leftHalf, ...orderedStub.slice(1)], rightHalf],
            [leftHalf, [...orderedStub.slice(1).reverse(), ...rightHalf]],
          ];
          for (const [candA, candB] of cands) {
            const rA = runShapeOf(candA);
            const rB = runShapeOf(candB);
            if (
              rA.shape.cutLength >= MIN_GUIDE_PIECE_MM - RULE_TOL_MM &&
              rB.shape.cutLength >= MIN_GUIDE_PIECE_MM - RULE_TOL_MM &&
              tangentsFit(rA.corners, rA.shape) &&
              tangentsFit(rB.corners, rB.shape)
            ) {
              brassRuns.splice(bi, 1, candA, candB);
              merged = true;
              sub8Progress = true;
              break;
            }
          }
          if (merged) break;
        }
      }
      if (!merged) nextSub8.push(run);
    }
    remainingSub8 = nextSub8;
  }

  // Collapse any connected clusters of remaining short stubs into DirectJoin entries:
  // a drop of solder only bridges a small gap (<= 4.0 mm), or a bendable part leg within its reach.
  const MAX_SOLDER_DROP_MM = 4.0;
  const directJoins: DirectJoin[] = [];
  if (remainingSub8.length > 0) {
    const visited = new Uint8Array(remainingSub8.length);
    for (let i = 0; i < remainingSub8.length; i++) {
      if (visited[i]) continue;
      visited[i] = 1;
      const clusterRuns: Run[] = [remainingSub8[i]];
      const clusterVerts = new Set<number>(remainingSub8[i]);
      let grew = true;
      while (grew) {
        grew = false;
        for (let j = 0; j < remainingSub8.length; j++) {
          if (visited[j]) continue;
          if (remainingSub8[j].some(v => clusterVerts.has(v))) {
            visited[j] = 1;
            clusterRuns.push(remainingSub8[j]);
            for (const v of remainingSub8[j]) clusterVerts.add(v);
            grew = true;
          }
        }
      }
      const totalLen = clusterRuns.reduce((s, r) => s + runLength(points, r), 0);
      const clusterPins: PinRef[] = [];
      const joinedPins: PinRef[] = [];
      let canBendLeg = false;
      for (const v of clusterVerts) {
        for (const p of pinsAtVertex.get(v) ?? []) {
          // A pin sitting on a piece next to the drop is joined by that piece's own joint, not again by the drop.
          const into = degreeOf(v) >= 2 && !usedLegPins.has(`${p.part}\0${p.pin}`) ? joinedPins : clusterPins;
          if (!into.some(cp => cp.part === p.part && cp.pin === p.pin)) {
            into.push({ part: p.part, pin: p.pin });
          }
          if (p.bendable && totalLen <= p.extraReachMm) canBendLeg = true;
        }
      }
      if (!canBendLeg && totalLen > MAX_SOLDER_DROP_MM) {
        brassRuns.push(...clusterRuns);
        continue;
      }
      const orderedCorners = clusterRuns.flatMap(r => r.map(v => points[v]));
      const dedupedCorners: V3[] = [];
      for (const pt of orderedCorners) {
        if (!dedupedCorners.some(q => distanceBetween(q, pt) < 0.02)) dedupedCorners.push(pt);
      }
      directJoins.push({
        net: netName,
        kind: netKind,
        method: canBendLeg ? 'bent-leg' : 'solder-drop',
        corners: dedupedCorners.length ? dedupedCorners : [points[clusterRuns[0][0]]],
        lengthMm: totalLen,
        pins: clusterPins,
        reachesPieces: [],
        ...(joinedPins.length ? { joinedPins } : {}),
      });
    }
  }

  return { points, brassRuns, legConnections, directJoins };
}

/** Approach rays (top, 45 deg, horizontal, and shallow side) checking soldering-iron access without hitting any body or table. */
const IRON_APPROACH_DIRS: V3[] = (() => {
  const dirs: V3[] = [[0, 0, 1]];
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    dirs.push(unit([Math.cos(a) * 0.7, Math.sin(a) * 0.7, 0.714]));
    dirs.push(unit([Math.cos(a) * 0.985, Math.sin(a) * 0.985, 0.17]));
    dirs.push(unit([Math.cos(a), Math.sin(a), 0]));
    dirs.push(unit([Math.cos(a) * 0.99, Math.sin(a) * 0.99, -0.12]));
    dirs.push(unit([Math.cos(a) * 0.97, Math.sin(a) * 0.97, -0.25]));
  }
  dirs.push([0, 0, -1]); // only allowed if high above table; checked per joint below
  return dirs;
})();

function isJointReachableByIron(
  point: V3,
  ownPartIds: Set<string>,
  obbs: PartObb[],
  tableZ: number,
): { reachable: boolean; dir?: V3; blocker?: string } {
  if (point[2] < tableZ - 0.5) return { reachable: false, blocker: 'the table' };
  const blockers = new Map<string, number>();
  for (const dir of IRON_APPROACH_DIRS) {
    // Cannot poke an iron straight up through the table unless the joint sits > 25 mm above it.
    if (dir[2] < 0 && point[2] - tableZ < IRON_RAY_LENGTH_MM + 3) continue;
    // PCB through-hole pads sit slightly inside their own board's OBB: step past the pad's own face (up to 4 mm)
    // along the approach ray before testing clearance against that same board, while still testing every other part.
    let startOffset = IRON_RAY_START_MM;
    if (ownPartIds.size > 0) {
      for (const obb of obbs) {
        if (!ownPartIds.has(obb.id)) continue;
        let t = startOffset;
        while (t <= 5.0) {
          const probe = plus(point, times(dir, t));
          if (!segmentHitsObb(probe[0], probe[1], probe[2], probe[0], probe[1], probe[2], obb, IRON_TIP_RADIUS_MM)) {
            break;
          }
          t += 0.6;
        }
        if (t <= 5.0) startOffset = Math.max(startOffset, t);
      }
    }
    const start = plus(point, times(dir, startOffset));
    const end = plus(point, times(dir, startOffset + IRON_RAY_LENGTH_MM));
    if (end[2] < tableZ + 0.5) continue;
    let hitId: string | undefined;
    for (const obb of obbs) {
      if (segmentHitsObb(start[0], start[1], start[2], end[0], end[1], end[2], obb, IRON_TIP_RADIUS_MM)) {
        hitId = obb.id;
        break;
      }
    }
    if (!hitId) return { reachable: true, dir };
    blockers.set(hitId, (blockers.get(hitId) ?? 0) + 1);
  }
  const worst = [...blockers.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  return { reachable: false, blocker: worst };
}

/** Finds a clear iron approach direction for a tight solder joint (returns undefined when space is wide open). */
export function tightJointIronApproach(
  point: V3,
  obbs: PartObb[],
  tableZ: number,
): V3 | undefined {
  // Only show iron approach where a part sits close enough (< 14 mm) that approach direction actually matters.
  let hasNearbyBody = false;
  for (const obb of obbs) {
    if (segmentHitsObb(point[0], point[1], point[2], point[0], point[1], point[2], obb, 14.0)) {
      hasNearbyBody = true;
      break;
    }
  }
  if (!hasNearbyBody) return undefined;
  const reach = isJointReachableByIron(point, new Set(), obbs, tableZ);
  return reach.reachable ? reach.dir : undefined;
}

export type MinimalPieceForCheck = {
  number: number;
  net: string;
  cutLength: number;
  solderOnly: boolean;
  corners: V3[];
  bends: Shape['bends'];
  joints: { distance: number; point: V3; foot: boolean; pins?: PinRef[] }[];
};

/**
 * Verifies every physical build rule on the decomposed pieces and leg connections.
 * Any violation triggers DO NOT BUILD and names the exact spot.
 */
export function checkBuildRules(
  spec: Spec,
  built: Built,
  parts: Parts,
  meshes: Record<string, PartMesh>,
  pieces: MinimalPieceForCheck[],
  legConnections: LegConnection[],
  tableZ: number,
  nameOfPart: (id: string) => string,
  nameOfNet: (netName: string) => string,
): BuildViolation[] {
  const violations: BuildViolation[] = [];

  for (const piece of pieces) {
    const netLabel = nameOfNet(piece.net);
    if (piece.solderOnly) {
      violations.push({
        kind: 'solder-bridge',
        pieceNumber: piece.number,
        at: piece.corners[0],
        message: `Piece ${piece.number} (${netLabel}) is a solder bridge (${piece.cutLength.toFixed(1)} mm), not a real wire.`,
      });
      continue;
    }
    if (piece.cutLength < MIN_PIECE_MM - RULE_TOL_MM) {
      violations.push({
        kind: 'short-piece',
        pieceNumber: piece.number,
        at: piece.corners[0],
        message: `Piece ${piece.number} (${netLabel}) is only ${piece.cutLength.toFixed(1)} mm long (minimum ${MIN_PIECE_MM} mm).`,
      });
    }
    if (piece.corners.length > 2) {
      for (let i = 1; i < piece.corners.length; i++) {
        const segLen = distanceBetween(piece.corners[i - 1], piece.corners[i]);
        if (segLen < MIN_JOG_MM - RULE_TOL_MM) {
          violations.push({
            kind: 'short-jog',
            pieceNumber: piece.number,
            at: piece.corners[i - 1],
            message: `Piece ${piece.number} (${netLabel}) has a ${segLen.toFixed(1)} mm jog (minimum ${MIN_JOG_MM} mm).`,
          });
        }
      }
    }
    for (let i = 0; i < piece.bends.length; i++) {
      const bend = piece.bends[i];
      if (bend.distance < MIN_BEND_SPACING_MM - RULE_TOL_MM) {
        violations.push({
          kind: 'close-bend',
          pieceNumber: piece.number,
          at: piece.corners[i + 1],
          message: `Piece ${piece.number} (${netLabel}) has bend ${i + 1} only ${bend.distance.toFixed(1)} mm from end A (minimum ${MIN_BEND_SPACING_MM} mm).`,
        });
      }
      if (piece.cutLength - bend.distance < MIN_BEND_SPACING_MM - RULE_TOL_MM) {
        violations.push({
          kind: 'close-bend',
          pieceNumber: piece.number,
          at: piece.corners[i + 1],
          message: `Piece ${piece.number} (${netLabel}) has bend ${i + 1} only ${(piece.cutLength - bend.distance).toFixed(1)} mm from end B (minimum ${MIN_BEND_SPACING_MM} mm).`,
        });
      }
      if (i > 0 && bend.distance - piece.bends[i - 1].distance < MIN_BEND_SPACING_MM - RULE_TOL_MM) {
        violations.push({
          kind: 'close-bend',
          pieceNumber: piece.number,
          at: piece.corners[i + 1],
          message: `Piece ${piece.number} (${netLabel}) has bends ${i} and ${i + 1} only ${(bend.distance - piece.bends[i - 1].distance).toFixed(1)} mm apart (minimum ${MIN_BEND_SPACING_MM} mm).`,
        });
      }
    }
  }

  for (const leg of legConnections) {
    if (leg.totalLegLengthMm > leg.maxLegLengthMm + RULE_TOL_MM) {
      violations.push({
        kind: 'leg-too-long',
        at: leg.corners[0],
        message: `${nameOfPart(leg.part)} leg needs ${leg.totalLegLengthMm.toFixed(1)} mm, longer than its real ${leg.maxLegLengthMm.toFixed(1)} mm leg (${leg.source}).`,
      });
    }
  }

  // Soldering iron reachability check for every non-foot solder joint while standing on the table.
  const obbs: PartObb[] = built.parts
    .filter(p => parts[p.type])
    .map(p => {
      const sp = spec.parts.find(item => item.id === p.id);
      const baseMeta = parts[p.type];
      const meta = sp ? (effectivePartMeta(sp, parts) ?? baseMeta) : baseMeta;
      const rawMesh = meshes[p.type];
      const mesh = rawMesh && sp?.header_pins && canTakeHeaderPins(baseMeta)
        ? mergeBoardWithHeaderMeshes(rawMesh, baseMeta, meshes)
        : rawMesh;
      const obb = makePartObb(p.id, p.pos, p.rot, meta, mesh);
      // Tabbed 18650 cells have 0.15 mm flat nickel tabs sticking past the cylindrical can:
      // trim the iron-reachability body box along X to the actual cylinder so open air above the tab stays reachable.
      if ((p.type.startsWith('cell18650-tabs') || p.type === 'cell18650-protected-tabs') && meta.legs) {
        const innerXs = Object.values(meta.legs)
          .map(leg => leg.pts[leg.pts.length - 1]?.[0])
          .filter((x): x is number => Number.isFinite(x));
        if (innerXs.length >= 2) {
          const localBody: [number, number, number, number, number, number] = [
            Math.max(obb.localBody[0], Math.min(...innerXs)),
            Math.min(obb.localBody[1], Math.max(...innerXs)),
            obb.localBody[2],
            obb.localBody[3],
            obb.localBody[4],
            obb.localBody[5],
          ];
          return { ...obb, localBody, worldBody: placedBox3(p.pos, p.rot, localBody) };
        }
      }
      return obb;
    });
  const checkedSpots: V3[] = [];
  for (const piece of pieces) {
    for (const joint of piece.joints) {
      if (joint.foot) continue;
      if (checkedSpots.some(spot => distanceBetween(spot, joint.point) < 0.2)) continue;
      checkedSpots.push(joint.point);
      const ownPartIds = new Set((joint.pins ?? []).map(p => p.part));
      // Also include any PCB/board OBB that strictly contains this joint (a through-hole pad reached by a second wire),
      // or a tabbed 18650 cell when the joint sits out on its protruding flat solder tab (clear of the cylindrical can).
      for (const obb of obbs) {
        const sp = spec.parts.find(p => p.id === obb.id);
        const meta = sp ? effectivePartMeta(sp, parts) : undefined;
        const isTabbedCell = Boolean(sp && (sp.type.startsWith('cell18650-tabs') || sp.type === 'cell18650-protected-tabs'));
        if (
          (meta?.exit_style === 'vertical' || isTabbedCell) &&
          segmentHitsObb(joint.point[0], joint.point[1], joint.point[2], joint.point[0], joint.point[1], joint.point[2], obb, 0.2)
        ) {
          ownPartIds.add(obb.id);
        }
      }
      const reach = isJointReachableByIron(joint.point, ownPartIds, obbs, tableZ);
      if (!reach.reachable) {
        const who = reach.blocker && reach.blocker !== 'the table' ? nameOfPart(reach.blocker) : (reach.blocker ?? 'a part body');
        violations.push({
          kind: 'unreachable-joint',
          pieceNumber: piece.number,
          at: joint.point,
          message: `Joint on piece ${piece.number} (${nameOfNet(piece.net)}) is blocked by ${who} and cannot be reached with a soldering iron on the table.`,
        });
      }
    }
  }

  return violations;
}

/** Builds NetPinInfo entries for all pins of one net. */
export function netPinInfos(
  spec: Spec,
  built: Built,
  parts: Parts,
  netName: string,
  resolvePinPoint: (built: Built, parts: Parts, pin: PinRef) => V3 | undefined,
): NetPinInfo[] {
  const specNet = spec.nets.find(n => n.name === netName);
  if (!specNet) return [];
  const out: NetPinInfo[] = [];
  for (const [partId, pinName] of specNet.pins) {
    const point = resolvePinPoint(built, parts, { part: partId, pin: pinName });
    const specPart = spec.parts.find(p => p.id === partId);
    if (!point || !specPart) continue;
    const legSpec = partLegSpec(specPart.type, pinName);
    const meta = parts[specPart.type];
    out.push({
      part: partId,
      pin: pinName,
      partType: specPart.type,
      point,
      bendable: legSpec.bendable,
      modelLegMm: modelLegLengthMm(meta, pinName),
      maxLegMm: legSpec.legLengthMm,
      extraReachMm: availableExtraLegMm(meta, specPart.type, pinName),
      source: legSpec.source,
    });
  }
  return out;
}

/** Helper exported for distance calculations on rebuilt legs. */
export { distanceAlongWire };
