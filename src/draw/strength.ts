// Strength check & automatic minimal bracing ("Brace it"), reusing the direct-stiffness beam solver
// from src/checks/beams.ts and push force from src/checks/strength.ts.
import { BRASS, dot, frame, len, sub, type Beam } from '../checks/beams.ts';
import { PUSH } from '../checks/strength.ts';
import { MIN_PIECE_MM } from '../guide/build-rules.ts';
import type { V3 } from '../types.ts';
import type { BraceWire } from './format.ts';
import { WOOD_TABLE_Z, segmentsOverlapIn3D, type Segment3D } from './raise.ts';

const FLOOR_FIXED_Z = WOOD_TABLE_Z + 0.65;
const NODE_TOL_MM = 0.45;
const MAX_PRESS_NODES = 12;
const MAX_AUTO_BRACES = 10;

export type StrengthReport = {
  passed: boolean;
  loose: boolean;
  weakSegmentIds: Set<string>;
  peakStress: number;
  summary: string;
};

export type BraceResult = {
  added: BraceWire[];
  passed: boolean;
  report: StrengthReport;
  message: string;
};

type BeamModel = {
  nodes: V3[];
  beams: Beam[];
  beamSegmentIds: string[];
  fixed: number[];
  pressNodes: number[];
};

function buildBeamModel(segments: readonly Segment3D[], excludePieceIds?: ReadonlySet<string>): BeamModel {
  const nodes: V3[] = [];
  const fixed = new Set<number>();
  const active = segments.filter(s => !excludePieceIds?.has(s.pieceId) && s.role !== 'axle');

  const getNode = (p: V3): number => {
    for (let i = 0; i < nodes.length; i++) {
      if (len(sub(nodes[i], p)) < NODE_TOL_MM) return i;
    }
    const idx = nodes.push([p[0], p[1], p[2]]) - 1;
    if (p[2] <= FLOOR_FIXED_Z) fixed.add(idx);
    return idx;
  };

  const endpoints = active.flatMap(s => [s.a, s.b]);
  const beams: Beam[] = [];
  const beamSegmentIds: string[] = [];

  for (const seg of active) {
    const v = sub(seg.b, seg.a);
    const L = len(v);
    if (L < 0.2) continue;
    const cuts = [0, 1];
    for (const q of endpoints) {
      const t = dot(sub(q, seg.a), v) / (L * L);
      if (t > NODE_TOL_MM / L && t < 1 - NODE_TOL_MM / L) {
        const proj: V3 = [seg.a[0] + v[0] * t, seg.a[1] + v[1] * t, seg.a[2] + v[2] * t];
        if (len(sub(q, proj)) < NODE_TOL_MM) cuts.push(t);
      }
    }
    cuts.sort((x, y) => x - y);
    const uniq = [cuts[0]];
    for (let i = 1; i < cuts.length; i++) if (cuts[i] - uniq[uniq.length - 1] > 0.1 / L) uniq.push(cuts[i]);
    for (let i = 1; i < uniq.length; i++) {
      const t0 = uniq[i - 1], t1 = uniq[i];
      const p0: V3 = [seg.a[0] + v[0] * t0, seg.a[1] + v[1] * t0, seg.a[2] + v[2] * t0];
      const p1: V3 = [seg.a[0] + v[0] * t1, seg.a[1] + v[1] * t1, seg.a[2] + v[2] * t1];
      const u = getNode(p0);
      const w = getNode(p1);
      if (u !== w && len(sub(nodes[w], nodes[u])) >= 0.2) {
        beams.push({ i: u, j: w, d: seg.dia, real: true });
        beamSegmentIds.push(seg.id);
      }
    }
  }

  // Pick representative high & outer nodes to push on (down & sideways), capped so solving stays instant.
  const freeNodes = nodes
    .map((p, idx) => ({ idx, p }))
    .filter(item => !fixed.has(item.idx));
  const picked = new Set<number>();
  const addBest = (score: (p: V3) => number) => {
    let bestIdx = -1;
    let bestScore = -Infinity;
    for (const item of freeNodes) {
      const s = score(item.p);
      if (s > bestScore) {
        bestScore = s;
        bestIdx = item.idx;
      }
    }
    if (bestIdx >= 0) picked.add(bestIdx);
  };
  if (freeNodes.length) {
    addBest(p => p[2]);
    addBest(p => p[0] + p[2] * 0.5);
    addBest(p => -p[0] + p[2] * 0.5);
    addBest(p => p[1] + p[2] * 0.5);
    addBest(p => -p[1] + p[2] * 0.5);
    // Add highest remaining well-spaced nodes up to MAX_PRESS_NODES
    const byHeight = [...freeNodes].sort((a, b) => b.p[2] - a.p[2]);
    for (const item of byHeight) {
      if (picked.size >= MAX_PRESS_NODES) break;
      const farEnough = [...picked].every(k => len(sub(nodes[k], item.p)) >= 14);
      if (farEnough) picked.add(item.idx);
    }
  }

  return { nodes, beams, beamSegmentIds, fixed: [...fixed], pressNodes: [...picked] };
}

export function evaluateStrength(
  segments: readonly Segment3D[],
  turningPieceIds?: ReadonlySet<string>,
): StrengthReport {
  const active = segments.filter(s => !turningPieceIds?.has(s.pieceId) && s.role !== 'axle');
  if (!active.length) {
    return { passed: true, loose: false, weakSegmentIds: new Set(), peakStress: 0, summary: 'No stationary wires yet.' };
  }

  const model = buildBeamModel(segments, turningPieceIds);
  if (!model.fixed.length) {
    return {
      passed: false,
      loose: true,
      weakSegmentIds: new Set(active.map(s => s.id)),
      peakStress: Infinity,
      summary: 'Too weak: nothing reaches the wood.',
    };
  }
  if (!model.beams.length || !model.pressNodes.length) {
    return { passed: true, loose: false, weakSegmentIds: new Set(), peakStress: 0, summary: 'Passes wire-frame estimate.' };
  }

  // Also check connectivity to fixed nodes: any disconnected component is unheld (weak).
  const adj: number[][] = Array.from({ length: model.nodes.length }, () => []);
  for (const b of model.beams) {
    adj[b.i].push(b.j);
    adj[b.j].push(b.i);
  }
  const grounded = new Uint8Array(model.nodes.length);
  const q = [...model.fixed];
  for (const f of model.fixed) grounded[f] = 1;
  for (let head = 0; head < q.length; head++) {
    for (const nxt of adj[q[head]]) {
      if (!grounded[nxt]) {
        grounded[nxt] = 1;
        q.push(nxt);
      }
    }
  }

  const weakSegmentIds = new Set<string>();
  let anyUngrounded = false;
  for (let idx = 0; idx < model.beams.length; idx++) {
    const b = model.beams[idx];
    if (!grounded[b.i] || !grounded[b.j]) {
      weakSegmentIds.add(model.beamSegmentIds[idx]);
      anyUngrounded = true;
    }
  }

  const solver = frame(model.nodes, model.beams, model.fixed);
  const force = PUSH.other; // 2 N (~200 g nudge, matching studio strength check)
  const directions: V3[] = [
    [0, 0, -force],
    [force, 0, 0],
    [0, force, 0],
  ];

  let peakStress = 0;
  for (const nodeIdx of model.pressNodes) {
    if (!grounded[nodeIdx]) continue;
    for (const dir of directions) {
      const { beamStresses } = solver.pressBeams(nodeIdx, dir);
      for (let bIdx = 0; bIdx < beamStresses.length; bIdx++) {
        const s = beamStresses[bIdx];
        if (s > peakStress) peakStress = s;
        if (s > BRASS.yield) {
          weakSegmentIds.add(model.beamSegmentIds[bIdx]);
        }
      }
    }
  }

  const loose = solver.loose || anyUngrounded;
  if (loose && weakSegmentIds.size === 0) {
    for (const seg of active) weakSegmentIds.add(seg.id);
  }

  const passed = !loose && weakSegmentIds.size === 0;
  let summary = 'Passes wire-frame estimate.';
  if (loose) {
    summary = 'Too weak: part of the frame is not braced to the wood.';
  } else if (!passed) {
    const limitGrams = Math.max(10, Math.round((force * BRASS.yield / peakStress) * 100));
    summary = `Weak: ${weakSegmentIds.size} ${weakSegmentIds.size === 1 ? 'wire bends' : 'wires bend'} at ~${limitGrams} g push (needs ${force * 100} g).`;
  }

  return { passed, loose, weakSegmentIds, peakStress, summary };
}

/**
 * Generates candidate zigzag / cross diagonal braces and greedily picks the fewest that make the frame pass.
 */
export function findMinimalBraces(
  segments: readonly Segment3D[],
  wireDiameterMm: number,
  turningPieceIds?: ReadonlySet<string>,
): BraceResult {
  let workingSegments = [...segments];
  let report = evaluateStrength(workingSegments, turningPieceIds);
  if (report.passed) {
    return { added: [], passed: true, report, message: 'Already passes wire-frame estimate — 0 braces added.' };
  }

  const added: BraceWire[] = [];

  for (let step = 0; step < MAX_AUTO_BRACES && !report.passed; step++) {
    const model = buildBeamModel(workingSegments, turningPieceIds);
    const adj = new Map<number, Set<number>>();
    for (let i = 0; i < model.nodes.length; i++) adj.set(i, new Set());
    for (const b of model.beams) {
      adj.get(b.i)!.add(b.j);
      adj.get(b.j)!.add(b.i);
    }

    // Collect nodes touching weak segments (or all nodes if loose).
    const weakNodes = new Set<number>();
    for (let i = 0; i < model.beams.length; i++) {
      if (report.loose || report.weakSegmentIds.has(model.beamSegmentIds[i])) {
        weakNodes.add(model.beams[i].i);
        weakNodes.add(model.beams[i].j);
      }
    }

    const candidates: BraceWire[] = [];
    const seenKey = new Set<string>();
    const addCandidate = (a: V3, b: V3) => {
      const L = len(sub(b, a));
      if (L < MIN_PIECE_MM || L > 180) return;
      const key = a[0] < b[0] || (a[0] === b[0] && a[1] < b[1])
        ? `${a.map(v => Math.round(v)).join(',')}|${b.map(v => Math.round(v)).join(',')}`
        : `${b.map(v => Math.round(v)).join(',')}|${a.map(v => Math.round(v)).join(',')}`;
      if (seenKey.has(key)) return;
      seenKey.add(key);
      // Never duplicate or overlap an existing wire.
      for (const seg of workingSegments) {
        if (segmentsOverlapIn3D(a, b, seg.a, seg.b, wireDiameterMm * 0.7)) return;
      }
      candidates.push({ a: [...a], b: [...b] });
    };

    // 1. Cross / zigzag diagonals across 2-hop open corners (triangles stabilize frames with minimum wire!).
    for (const u of weakNodes) {
      const neighbors = [...(adj.get(u) ?? [])];
      for (const mid of neighbors) {
        for (const w of adj.get(mid) ?? []) {
          if (w === u || adj.get(u)!.has(w)) continue;
          addCandidate(model.nodes[u], model.nodes[w]);
        }
      }
    }

    // 2. If loose or still short of candidates, add splayed legs from low/weak nodes to the wood table.
    const lowWeak = [...weakNodes]
      .map(idx => ({ idx, p: model.nodes[idx] }))
      .sort((a, b) => a.p[2] - b.p[2])
      .slice(0, 6);
    for (const { p } of lowWeak) {
      if (p[2] > WOOD_TABLE_Z + MIN_PIECE_MM) {
        addCandidate(p, [p[0], p[1], WOOD_TABLE_Z]);
        addCandidate(p, [p[0] + 10, p[1], WOOD_TABLE_Z]);
        addCandidate(p, [p[0] - 10, p[1], WOOD_TABLE_Z]);
        addCandidate(p, [p[0], p[1] + 10, WOOD_TABLE_Z]);
        addCandidate(p, [p[0], p[1] - 10, WOOD_TABLE_Z]);
      } else {
        // Splayed diagonal from a high weak node down to a fixed foot
        for (const fIdx of model.fixed) {
          for (const u of weakNodes) {
            if (u !== fIdx && !adj.get(u)!.has(fIdx)) {
              addCandidate(model.nodes[u], model.nodes[fIdx]);
            }
          }
        }
      }
    }

    if (!candidates.length) break;

    // Limit candidate evaluations per greedy step to keep UI responsive (< 60 ms).
    const shortlist = candidates.slice(0, 28);
    let bestCand: BraceWire | undefined;
    let bestReport: StrengthReport | undefined;

    for (const cand of shortlist) {
      const trialSeg: Segment3D = {
        id: `auto-brace:${step}`,
        pieceId: '__brace__',
        kind: 'wire',
        role: 'brace',
        a: cand.a,
        b: cand.b,
        dia: wireDiameterMm,
      };
      const trialReport = evaluateStrength([...workingSegments, trialSeg], turningPieceIds);
      const improves =
        !bestReport ||
        (trialReport.passed && !bestReport.passed) ||
        (!trialReport.loose && bestReport.loose) ||
        trialReport.weakSegmentIds.size < bestReport.weakSegmentIds.size ||
        (trialReport.weakSegmentIds.size === bestReport.weakSegmentIds.size && trialReport.peakStress < bestReport.peakStress);
      if (improves) {
        bestCand = cand;
        bestReport = trialReport;
      }
    }

    if (!bestCand || !bestReport) break;
    // Stop if the best candidate didn't actually improve anything.
    const madeProgress =
      bestReport.passed ||
      (!bestReport.loose && report.loose) ||
      bestReport.weakSegmentIds.size < report.weakSegmentIds.size ||
      bestReport.peakStress < report.peakStress * 0.96;
    if (!madeProgress) break;

    added.push(bestCand);
    workingSegments = [
      ...workingSegments,
      {
        id: `auto-brace:${step}`,
        pieceId: '__brace__',
        kind: 'wire',
        role: 'brace',
        a: bestCand.a,
        b: bestCand.b,
        dia: wireDiameterMm,
      },
    ];
    report = bestReport;
  }

  const countWord = added.length === 1 ? '1 brace' : `${added.length} braces`;
  const message = report.passed
    ? `Added ${countWord}; passes wire-frame estimate.`
    : added.length
      ? `Added ${countWord}, still weak — try moving pieces closer or adding feet.`
      : 'Could not brace automatically — lower a piece onto the wood or add wire.';

  return { added, passed: report.passed, report, message };
}
