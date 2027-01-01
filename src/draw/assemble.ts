// Assembles all raised pieces in 3D: live joins between near pieces, feet to the wood, and inline resistors for light sticks.
import { dot, len, sub } from '../checks/beams.ts';
import type { V3 } from '../types.ts';
import type { DrawDocument } from './format.ts';
import {
  WOOD_TABLE_Z,
  raisePiece,
  segmentsOverlapIn3D,
  type RaisedPiece,
  type Segment3D,
} from './raise.ts';

const JOIN_REACH_MM = 16.0;
const JOIN_TOUCH_MM = 0.8;
const JOIN_MIN_SPACING_MM = 8.0;
const MAX_JOINS_PER_PAIR = 4;
const FOOT_MAX_DROP_MM = 32.0;
const FOOT_TOL_MM = 0.6;
const AXLE_REACH_MM = 24.0;

export type InlineResistor = {
  id: string;
  lightSegmentId: string;
  pos: V3;
  rot: V3;
};

export type AssembledSculpture = {
  pieces: RaisedPiece[];
  /** All wire segments: piece outlines/rungs/rings/ribs + joins + feet + braces + axles. */
  segments: Segment3D[];
  /** Solder joint blob locations where pieces touch or feet meet wood. */
  joints: V3[];
  /** Real library resistor placements, one inline with each light stick. */
  resistors: InlineResistor[];
  joinCount: number;
  footCount: number;
};

const round3 = (value: number): number => Math.round(value * 1000) / 1000;
const roundV3 = (v: V3): V3 => [round3(v[0]), round3(v[1]), round3(v[2])];

function closestPointOnSegment3D(p: V3, a: V3, b: V3): { point: V3; dist: number } {
  const v = sub(b, a);
  const lenSq = dot(v, v);
  if (lenSq < 1e-9) return { point: a, dist: len(sub(p, a)) };
  const t = Math.max(0, Math.min(1, dot(sub(p, a), v) / lenSq));
  const point: V3 = [a[0] + v[0] * t, a[1] + v[1] * t, a[2] + v[2] * t];
  return { point: roundV3(point), dist: len(sub(p, point)) };
}

function uniqueVertices(segments: readonly Segment3D[]): V3[] {
  const out: V3[] = [];
  for (const seg of segments) {
    for (const p of [seg.a, seg.b]) {
      if (!out.some(q => len(sub(q, p)) < 0.5)) out.push(p);
    }
  }
  return out;
}

/** Euler XYZ degrees that aligns local +Y (the axial body of public/parts/resistor.bin) with unit vector `u`. */
function resistorRotationForDirection(u: V3): V3 {
  const [ux, uy, uz] = u;
  // Choose local Z roughly pointing up (or sideways if stick is vertical) so resistor leads sit cleanly.
  const ref: V3 = Math.abs(uz) > 0.9 ? [1, 0, 0] : [0, 0, 1];
  // xAxis = normalize(u x ref)
  const rx = uy * ref[2] - uz * ref[1];
  const ry = uz * ref[0] - ux * ref[2];
  const rz = ux * ref[1] - uy * ref[0];
  const rLen = Math.hypot(rx, ry, rz) || 1;
  const xAxis: V3 = [rx / rLen, ry / rLen, rz / rLen];
  // zAxis = xAxis x u
  const zAxis: V3 = [
    xAxis[1] * uz - xAxis[2] * uy,
    xAxis[2] * ux - xAxis[0] * uz,
    xAxis[0] * uy - xAxis[1] * ux,
  ];
  // Rotation matrix columns: [xAxis, u, zAxis] -> extract XYZ Euler matching Three.js Euler(..., 'XYZ')
  // R = Rx(ax) * Ry(ay) * Rz(az):
  // m02 = sin(ay), m12 = -sin(ax)*cos(ay), m22 = cos(ax)*cos(ay), m01 = -cos(ay)*sin(az), m00 = cos(ay)*cos(az)
  const m00 = xAxis[0], m01 = u[0], m02 = zAxis[0];
  const m10 = xAxis[1], m11 = u[1], m12 = zAxis[1];
  const m22 = zAxis[2];
  const ay = Math.asin(Math.max(-1, Math.min(1, m02)));
  let ax: number;
  let az: number;
  if (Math.abs(m02) < 0.9999) {
    ax = Math.atan2(-m12, m22);
    az = Math.atan2(-m01, m00);
  } else {
    ax = Math.atan2(m10, m11);
    az = 0;
  }
  const toDeg = 180 / Math.PI;
  return [round3(ax * toDeg), round3(ay * toDeg), round3(az * toDeg)];
}

function buildInlineResistor(seg: Segment3D, index: number): InlineResistor {
  const delta = sub(seg.b, seg.a);
  const length = len(delta) || 1;
  const u: V3 = [delta[0] / length, delta[1] / length, delta[2] / length];
  // Place resistor inline near end A (5.5 mm along the stick) so the glowing filament stays clearly visible.
  const offset = Math.min(length * 0.28, 5.5);
  const center: V3 = [seg.a[0] + u[0] * offset, seg.a[1] + u[1] * offset, seg.a[2] + u[2] * offset];
  const rot = resistorRotationForDirection(u);
  // public/parts/resistor.bin has its ceramic body centered around local z = +1.25; shift opposite local Z so body sits on the wire line.
  const ref: V3 = Math.abs(u[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
  const rx = u[1] * ref[2] - u[2] * ref[1];
  const ry = u[2] * ref[0] - u[0] * ref[2];
  const rz = u[0] * ref[1] - u[1] * ref[0];
  const rLen = Math.hypot(rx, ry, rz) || 1;
  const xAxis: V3 = [rx / rLen, ry / rLen, rz / rLen];
  const zAxis: V3 = [
    xAxis[1] * u[2] - xAxis[2] * u[1],
    xAxis[2] * u[0] - xAxis[0] * u[2],
    xAxis[0] * u[1] - xAxis[1] * u[0],
  ];
  const pos: V3 = roundV3([
    center[0] - zAxis[0] * 1.2,
    center[1] - zAxis[1] * 1.2,
    center[2] - zAxis[2] * 1.2,
  ]);
  return { id: `resistor-${index}`, lightSegmentId: seg.id, pos, rot };
}

export function assembleSculpture(
  document: DrawDocument,
  options?: {
    raiseProgressByPiece?: ReadonlyMap<string, number>;
    turnAngleByPiece?: ReadonlyMap<string, number>;
  },
): AssembledSculpture {
  const dia = document.wireDiameterMm;
  const raisedPieces = document.pieces.map(piece =>
    raisePiece(
      piece,
      dia,
      options?.raiseProgressByPiece?.get(piece.id) ?? 1,
      options?.turnAngleByPiece?.get(piece.id) ?? 0,
    ),
  );

  const segments: Segment3D[] = [];
  const joints: V3[] = [];
  const addJoint = (p: V3) => {
    if (!joints.some(q => len(sub(q, p)) < 0.5)) joints.push(roundV3(p));
  };
  const tryPushSeg = (seg: Segment3D): boolean => {
    if (len(sub(seg.b, seg.a)) < 0.5) return false;
    const clearance = seg.dia * 0.65;
    for (const existing of segments) {
      if (segmentsOverlapIn3D(seg.a, seg.b, existing.a, existing.b, clearance)) return false;
    }
    segments.push(seg);
    return true;
  };

  for (const rp of raisedPieces) {
    for (const seg of rp.segments) segments.push(seg);
  }

  // 1. Live joins between stationary pieces that come near each other.
  const turningIds = new Set(document.pieces.filter(p => p.turns.enabled).map(p => p.id));
  const stationary = raisedPieces.filter(rp => !turningIds.has(rp.pieceId) && rp.segments.length > 0);
  const vertsByPiece = new Map(stationary.map(rp => [rp.pieceId, uniqueVertices(rp.segments)]));

  let joinSeq = 0;
  let joinCount = 0;
  for (let i = 0; i < stationary.length; i++) {
    for (let j = i + 1; j < stationary.length; j++) {
      const pA = stationary[i];
      const pB = stationary[j];
      // Quick AABB proximity filter
      if (
        pA.box[1] + JOIN_REACH_MM < pB.box[0] || pB.box[1] + JOIN_REACH_MM < pA.box[0] ||
        pA.box[3] + JOIN_REACH_MM < pB.box[2] || pB.box[3] + JOIN_REACH_MM < pA.box[2] ||
        pA.box[5] + JOIN_REACH_MM < pB.box[4] || pB.box[5] + JOIN_REACH_MM < pA.box[4]
      ) {
        continue;
      }

      const candidates: { a: V3; b: V3; dist: number }[] = [];
      for (const va of vertsByPiece.get(pA.pieceId)!) {
        for (const segB of pB.segments) {
          const hit = closestPointOnSegment3D(va, segB.a, segB.b);
          if (hit.dist <= JOIN_REACH_MM) candidates.push({ a: va, b: hit.point, dist: hit.dist });
        }
      }
      for (const vb of vertsByPiece.get(pB.pieceId)!) {
        for (const segA of pA.segments) {
          const hit = closestPointOnSegment3D(vb, segA.a, segA.b);
          if (hit.dist <= JOIN_REACH_MM) candidates.push({ a: hit.point, b: vb, dist: hit.dist });
        }
      }
      candidates.sort((x, y) => x.dist - y.dist);

      const chosen: { a: V3; b: V3 }[] = [];
      for (const cand of candidates) {
        if (chosen.length >= MAX_JOINS_PER_PAIR) break;
        const mid: V3 = [(cand.a[0] + cand.b[0]) * 0.5, (cand.a[1] + cand.b[1]) * 0.5, (cand.a[2] + cand.b[2]) * 0.5];
        if (chosen.some(c => len(sub(mid, [(c.a[0] + c.b[0]) * 0.5, (c.a[1] + c.b[1]) * 0.5, (c.a[2] + c.b[2]) * 0.5])) < JOIN_MIN_SPACING_MM)) {
          continue;
        }
        chosen.push({ a: cand.a, b: cand.b });
        if (cand.dist <= JOIN_TOUCH_MM) {
          addJoint(mid);
          joinCount++;
        } else {
          const added = tryPushSeg({
            id: `join:${joinSeq++}`,
            pieceId: '__join__',
            kind: 'wire',
            role: 'join',
            a: cand.a,
            b: cand.b,
            dia,
          });
          if (added) {
            addJoint(cand.a);
            addJoint(cand.b);
            joinCount++;
          }
        }
      }
    }
  }

  // 2. Short axle stub from each turning piece's center to the nearest stationary piece (if nearby).
  let axleSeq = 0;
  for (const rp of raisedPieces) {
    if (!turningIds.has(rp.pieceId) || !rp.segments.length || !stationary.length) continue;
    let bestHit: { point: V3; dist: number } | undefined;
    for (const sp of stationary) {
      for (const seg of sp.segments) {
        const hit = closestPointOnSegment3D(rp.axisOrigin, seg.a, seg.b);
        if (hit.dist <= AXLE_REACH_MM && (!bestHit || hit.dist < bestHit.dist)) {
          bestHit = hit;
        }
      }
    }
    if (bestHit && bestHit.dist >= 1.0) {
      const added = tryPushSeg({
        id: `axle:${axleSeq++}`,
        pieceId: '__axle__',
        kind: 'wire',
        role: 'axle',
        a: rp.axisOrigin,
        b: bestHit.point,
        dia,
      });
      if (added) {
        addJoint(rp.axisOrigin);
        addJoint(bestHit.point);
      }
    }
  }

  // 3. Live feet where stationary pieces meet or hover near the wood table.
  let footSeq = 0;
  let footCount = 0;
  for (const rp of stationary) {
    const verts = vertsByPiece.get(rp.pieceId) ?? [];
    if (!verts.length) continue;
    const minZ = rp.box[4];
    const aboveWood = minZ - WOOD_TABLE_Z;
    if (aboveWood <= FOOT_TOL_MM) {
      // Resting directly on the wood: mark bottom contact corners as feet.
      for (const v of verts) {
        if (v[2] <= WOOD_TABLE_Z + FOOT_TOL_MM) {
          addJoint([v[0], v[1], WOOD_TABLE_Z]);
          footCount++;
        }
      }
    } else if (aboveWood <= FOOT_MAX_DROP_MM) {
      // Hovering near the wood: drop up to 4 well-spaced brass feet to the table.
      const bottomVerts = verts
        .filter(v => v[2] <= minZ + 3.0)
        .sort((a, b) => a[2] - b[2]);
      const footSites: V3[] = [];
      for (const v of bottomVerts) {
        if (footSites.length >= 4) break;
        if (footSites.some(f => Math.hypot(f[0] - v[0], f[1] - v[1]) < 10)) continue;
        footSites.push(v);
      }
      for (const v of footSites) {
        const bottom: V3 = [v[0], v[1], WOOD_TABLE_Z];
        const added = tryPushSeg({
          id: `foot:${footSeq++}`,
          pieceId: '__foot__',
          kind: 'wire',
          role: 'foot',
          a: v,
          b: bottom,
          dia,
        });
        if (added) {
          addJoint(v);
          addJoint(bottom);
          footCount++;
        }
      }
    }
  }

  // 4. Saved braces from "Brace it"
  let braceSeq = 0;
  for (const brace of document.braces ?? []) {
    const added = tryPushSeg({
      id: `brace:${braceSeq++}`,
      pieceId: '__brace__',
      kind: 'wire',
      role: 'brace',
      a: brace.a,
      b: brace.b,
      dia,
    });
    if (added) {
      addJoint(brace.a);
      addJoint(brace.b);
    }
  }

  // 5. One real library resistor inline with each light stick.
  const resistors: InlineResistor[] = [];
  let resIdx = 0;
  for (const seg of segments) {
    if (seg.kind === 'light') {
      resistors.push(buildInlineResistor(seg, resIdx++));
    }
  }

  return { pieces: raisedPieces, segments, joints, resistors, joinCount, footCount };
}
