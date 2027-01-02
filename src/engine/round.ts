import type { V3 } from '../types.ts';
import type { FrameSegment } from './frame.ts';
import type { PartObb } from './obb.ts';
import { segmentHitsObb, segmentMinDist3 } from './obb.ts';

const POINT_SNAP_EPS_MM = 0.02;
const MIN_ARC_TRIM_MM = 0.03;
const BODY_ROUND_CLEAR_MM = 0.24;
const GAP_EPS_MM = 1e-4;
const JOINT_MARGIN_MM = 0.12;

export type SegmentBoxGroup = {
  ownerIndex: number;
  segments: FrameSegment[];
  minX: number; maxX: number;
  minY: number; maxY: number;
  minZ: number; maxZ: number;
  maxRadiusMm: number;
};

export type PartLegGroup = {
  pins: { netIndex: number; legs: FrameSegment[] }[];
  minX: number; maxX: number;
  minY: number; maxY: number;
  minZ: number; maxZ: number;
  maxRadiusMm: number;
};

export type RoundObstacleContext = {
  obbs: PartObb[];
  partLegGroups: PartLegGroup[];
  supportGroup: SegmentBoxGroup;
  netSegmentGroups: SegmentBoxGroup[];
  wireRadiusMm: number;
  minMetalGapMm: number;
  /** Pin tips per net, so tip-attached segments are exempt from own-part body checks only where expected. */
  pinTipsByNet: V3[][];
  /** Pitch-limited tip midpoints per net where tight pitch is inherent to the part. */
  pitchZonesByNet: { tipA: V3; tipB: V3; pitchMm: number }[][];
};

export function dist3Mm(a: V3, b: V3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export function polylineLengthMm(poly: V3[]): number {
  let total = 0;
  for (let idx = 1; idx < poly.length; idx++) {
    total += dist3Mm(poly[idx - 1], poly[idx]);
  }
  return total;
}

export function pathsLengthMm(paths: V3[][]): number {
  let total = 0;
  for (const poly of paths) total += polylineLengthMm(poly);
  return total;
}

/** Count bends (interior vertices that change direction) on pre-rounded paths. */
export function countRawBends(paths: V3[][]): number {
  let bends = 0;
  for (const poly of paths) {
    for (let idx = 1; idx < poly.length - 1; idx++) {
      const prev = poly[idx - 1];
      const curr = poly[idx];
      const next = poly[idx + 1];
      const ux = curr[0] - prev[0], uy = curr[1] - prev[1], uz = curr[2] - prev[2];
      const vx = next[0] - curr[0], vy = next[1] - curr[1], vz = next[2] - curr[2];
      const uLen = Math.hypot(ux, uy, uz);
      const vLen = Math.hypot(vx, vy, vz);
      if (uLen < 1e-4 || vLen < 1e-4) continue;
      const cosAngle = (ux * vx + uy * vy + uz * vz) / (uLen * vLen);
      if (cosAngle < 0.999) bends++;
    }
  }
  return bends;
}

/** Remove duplicate and strictly collinear interior points while preserving exact endpoints. */
export function simplifyRawPolyline(poly: V3[]): V3[] {
  if (poly.length <= 2) return poly.map(pt => [pt[0], pt[1], pt[2]]);
  const out: V3[] = [[poly[0][0], poly[0][1], poly[0][2]]];
  for (let idx = 1; idx < poly.length; idx++) {
    const pt = poly[idx];
    const isLast = idx === poly.length - 1;
    if (!isLast && dist3Mm(pt, out[out.length - 1]) < 1e-4) continue;
    while (out.length >= 2) {
      const prev = out[out.length - 2];
      const mid = out[out.length - 1];
      const ux = mid[0] - prev[0], uy = mid[1] - prev[1], uz = mid[2] - prev[2];
      const vx = pt[0] - mid[0], vy = pt[1] - mid[1], vz = pt[2] - mid[2];
      const cx = uy * vz - uz * vy;
      const cy = uz * vx - ux * vz;
      const cz = ux * vy - uy * vx;
      const uLen = Math.hypot(ux, uy, uz);
      const vLen = Math.hypot(vx, vy, vz);
      if (uLen < 1e-6) {
        out.pop();
        continue;
      }
      if (vLen < 1e-6) break;
      const crossNorm = Math.hypot(cx, cy, cz) / (uLen * vLen);
      const dotSign = ux * vx + uy * vy + uz * vz;
      if (crossNorm < 1e-4 && dotSign > 0) {
        out.pop();
        continue;
      }
      break;
    }
    out.push([pt[0], pt[1], pt[2]]);
  }
  if (out.length < 2) {
    return [
      [poly[0][0], poly[0][1], poly[0][2]],
      [poly[poly.length - 1][0], poly[poly.length - 1][1], poly[poly.length - 1][2]],
    ];
  }
  return out;
}

function dominantAxis(a: V3, b: V3): 0 | 1 | 2 | -1 {
  const dx = Math.abs(b[0] - a[0]);
  const dy = Math.abs(b[1] - a[1]);
  const dz = Math.abs(b[2] - a[2]);
  const maxVal = Math.max(dx, dy, dz);
  if (maxVal < 1e-5) return -1;
  if (dx >= dy && dx >= dz) return 0;
  if (dy >= dz) return 1;
  return 2;
}

function isAxisAlignedSeg(a: V3, b: V3): boolean {
  let nonzero = 0;
  if (Math.abs(b[0] - a[0]) > 1e-3) nonzero++;
  if (Math.abs(b[1] - a[1]) > 1e-3) nonzero++;
  if (Math.abs(b[2] - a[2]) > 1e-3) nonzero++;
  return nonzero <= 1;
}

/** Build a short orthogonal elbow from `start` to `end` keeping `end`'s Z plane. */
function orthogonalElbow(start: V3, end: V3): V3[] {
  const pts: V3[] = [[start[0], start[1], start[2]]];
  let curr: V3 = [start[0], start[1], start[2]];
  if (Math.abs(end[2] - curr[2]) > 1e-4) {
    curr = [curr[0], curr[1], end[2]];
    pts.push(curr);
  }
  if (Math.abs(end[0] - curr[0]) > 1e-4) {
    curr = [end[0], curr[1], curr[2]];
    pts.push(curr);
  }
  if (Math.abs(end[1] - curr[1]) > 1e-4) {
    curr = [curr[0], end[1], curr[2]];
    pts.push(curr);
  }
  if (pts.length === 1) pts.push([end[0], end[1], end[2]]);
  else pts[pts.length - 1] = [end[0], end[1], end[2]];
  return pts;
}

/**
 * Stretch the front end of an orthogonal polyline from `pts[0]` to `newStart`, keeping existing
 * corners in place as far as possible so wires glide smoothly during dragging.
 */
function stretchStartEnd(pts: V3[], newStart: V3): V3[] {
  const delta: V3 = [newStart[0] - pts[0][0], newStart[1] - pts[0][1], newStart[2] - pts[0][2]];
  if (Math.hypot(delta[0], delta[1], delta[2]) < 1e-6) return pts;

  const out = pts.map(pt => [pt[0], pt[1], pt[2]] as V3);
  if (out.length === 2) {
    if (isAxisAlignedSeg(newStart, out[1])) {
      out[0] = [newStart[0], newStart[1], newStart[2]];
      return out;
    }
    return orthogonalElbow(newStart, out[1]);
  }

  const axis0 = dominantAxis(out[0], out[1]);
  const axis1 = dominantAxis(out[1], out[2]);
  const axis2 = out.length >= 4 ? dominantAxis(out[2], out[3]) : -1;

  if (axis0 === -1) {
    out[0] = [newStart[0], newStart[1], newStart[2]];
    return out;
  }

  // Movement along segment 0's own axis is absorbed purely by stretching segment 0.
  out[0][axis0] = newStart[axis0];

  // Movement along segment 1's axis slides corner 1 along segment 1.
  if (axis1 !== -1 && axis1 !== axis0 && Math.abs(delta[axis1]) > 1e-6) {
    out[0][axis1] = newStart[axis1];
    out[1][axis1] += delta[axis1];
  }

  // Movement along the remaining axis slides corners 1 and 2 if segment 2 runs along it,
  // or inserts a small orthogonal jog at corner 1 so subsequent drag steps stretch without new bends.
  for (const axis of [0, 1, 2] as const) {
    if (axis === axis0 || axis === axis1) continue;
    if (Math.abs(delta[axis]) <= 1e-6) continue;
    if (axis2 === axis) {
      out[0][axis] = newStart[axis];
      out[1][axis] += delta[axis];
      out[2][axis] += delta[axis];
    } else {
      out[0][axis] = newStart[axis];
      const jogCorner: V3 = [out[1][0], out[1][1], out[1][2]];
      jogCorner[axis] = newStart[axis];
      out.splice(1, 0, jogCorner);
    }
  }
  return out;
}

function stretchBothEnds(poly: V3[], newStart: V3, newEnd: V3): V3[] {
  // If both endpoints moved by the same rigid delta (two pins on the same dragged part),
  // translate the whole polyline together so its shape and leg clearances stay intact.
  const dStart: V3 = [newStart[0] - poly[0][0], newStart[1] - poly[0][1], newStart[2] - poly[0][2]];
  const last = poly[poly.length - 1];
  const dEnd: V3 = [newEnd[0] - last[0], newEnd[1] - last[1], newEnd[2] - last[2]];
  const deltaDiff = Math.hypot(dStart[0] - dEnd[0], dStart[1] - dEnd[1], dStart[2] - dEnd[2]);
  if (deltaDiff < 0.02 && Math.hypot(dStart[0], dStart[1], dStart[2]) > 1e-6) {
    const translated = poly.map(pt => [pt[0] + dStart[0], pt[1] + dStart[1], pt[2] + dStart[2]] as V3);
    translated[0] = [newStart[0], newStart[1], newStart[2]];
    translated[translated.length - 1] = [newEnd[0], newEnd[1], newEnd[2]];
    return translated;
  }

  let out = stretchStartEnd(poly, newStart);
  const tailMoved = dist3Mm(out[out.length - 1], newEnd) > 1e-6;
  if (tailMoved) {
    out.reverse();
    out = stretchStartEnd(out, newEnd);
    out.reverse();
  }
  return simplifyRawPolyline(out);
}

function closestPointOnSegment(point: V3, segA: V3, segB: V3): { pt: V3; dist: number; t: number } {
  const dx = segB[0] - segA[0];
  const dy = segB[1] - segA[1];
  const dz = segB[2] - segA[2];
  const lenSq = dx * dx + dy * dy + dz * dz;
  let t = lenSq > 1e-9
    ? ((point[0] - segA[0]) * dx + (point[1] - segA[1]) * dy + (point[2] - segA[2]) * dz) / lenSq
    : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const pt: V3 = [segA[0] + t * dx, segA[1] + t * dy, segA[2] + t * dz];
  return { pt, dist: dist3Mm(point, pt), t };
}

function closestPointOnSegments(point: V3, segments: [V3, V3][]): { pt: V3; dist: number; index: number } | null {
  let bestPt: V3 | null = null;
  let bestDist = Infinity;
  let bestIndex = -1;
  for (let i = 0; i < segments.length; i++) {
    const [segA, segB] = segments[i];
    const res = closestPointOnSegment(point, segA, segB);
    if (res.dist < bestDist) {
      bestDist = res.dist;
      bestPt = res.pt;
      bestIndex = i;
    }
  }
  return bestPt ? { pt: bestPt, dist: bestDist, index: bestIndex } : null;
}

function closestPointOnPoly(point: V3, poly: V3[]): { pt: V3; dist: number } | null {
  let bestPt: V3 | null = null;
  let bestDist = Infinity;
  for (let idx = 0; idx < poly.length - 1; idx++) {
    const res = closestPointOnSegment(point, poly[idx], poly[idx + 1]);
    if (res.dist < bestDist) {
      bestDist = res.dist;
      bestPt = res.pt;
    }
  }
  return bestPt ? { pt: bestPt, dist: bestDist } : null;
}

export type StretchNetInput = {
  oldRawPaths: V3[][];
  oldTips: V3[];
  oldEntries: V3[];
  newTips: V3[];
  newEntries: V3[];
  oldFrameConnect: [V3, V3][];
  newFrameConnect: [V3, V3][];
};

/**
 * Try stretching a net's previous raw polylines so their endpoints follow moved pins and/or
 * a shifted ground frame while keeping existing corners and T-joints connected.
 */
export function stretchNetPaths(input: StretchNetInput): V3[][] | null {
  const { oldRawPaths, oldTips, oldEntries, newTips, newEntries, oldFrameConnect, newFrameConnect } = input;
  if (oldRawPaths.length === 0 || oldTips.length !== newTips.length) return null;

  const findOldPinIndex = (pt: V3): number => {
    for (let idx = 0; idx < oldTips.length; idx++) {
      if (dist3Mm(pt, oldTips[idx]) < POINT_SNAP_EPS_MM) return idx;
    }
    return -1;
  };

  const stretched: V3[][] = [];

  for (let polyIdx = 0; polyIdx < oldRawPaths.length; polyIdx++) {
    const oldPoly = oldRawPaths[polyIdx];
    if (oldPoly.length < 2) return null;

    const startPinIdx = findOldPinIndex(oldPoly[0]);
    const endPinIdx = findOldPinIndex(oldPoly[oldPoly.length - 1]);

    // Strip any old non-zero tip-to-entry stub so stretching runs purely on the orthogonal grid core.
    let coreStart = 0;
    let coreEnd = oldPoly.length - 1;
    if (
      startPinIdx >= 0 &&
      dist3Mm(oldTips[startPinIdx], oldEntries[startPinIdx]) > 1e-3 &&
      oldPoly.length >= 3 &&
      dist3Mm(oldPoly[1], oldEntries[startPinIdx]) < POINT_SNAP_EPS_MM
    ) {
      coreStart = 1;
    }
    if (
      endPinIdx >= 0 &&
      dist3Mm(oldTips[endPinIdx], oldEntries[endPinIdx]) > 1e-3 &&
      coreEnd - coreStart >= 2 &&
      dist3Mm(oldPoly[coreEnd - 1], oldEntries[endPinIdx]) < POINT_SNAP_EPS_MM
    ) {
      coreEnd--;
    }

    const core = oldPoly.slice(coreStart, coreEnd + 1);
    if (core.length < 2) return null;

    const resolveTarget = (pt: V3, pinIdx: number, otherPinIdx: number): V3 | null => {
      if (pinIdx >= 0) return [newEntries[pinIdx][0], newEntries[pinIdx][1], newEntries[pinIdx][2]];
      // Check if endpoint sat on the old ground frame; when this is a pure leaf drop from a moved pin
      // (no other polyline T-jointed onto it), slide the tap smoothly along that same rail!
      if (oldFrameConnect.length > 0 && newFrameConnect.length > 0) {
        const hitOld = closestPointOnSegments(pt, oldFrameConnect);
        if (hitOld && hitOld.dist < POINT_SNAP_EPS_MM) {
          if (otherPinIdx >= 0 && oldFrameConnect.length > 1 && oldFrameConnect.length === newFrameConnect.length) {
            const seg = newFrameConnect[hitOld.index];
            const railAxis = Math.abs(seg[1][0] - seg[0][0]) >= Math.abs(seg[1][1] - seg[0][1]) ? 0 : 1;
            const pureDrop =
              core.length === 3 &&
              core.every(c => Math.abs(c[railAxis] - pt[railAxis]) < 0.1) &&
              Math.abs(core[1][2] - pt[2]) > 1.0 &&
              Math.hypot(pt[0] - oldEntries[otherPinIdx][0], pt[1] - oldEntries[otherPinIdx][1]) <= 12.0;
            const hasBranch =
              pureDrop &&
              oldRawPaths.some((other, oi) => {
                if (oi === polyIdx || other.length < 2) return false;
                const h0 = closestPointOnPoly(other[0], oldPoly);
                const h1 = closestPointOnPoly(other[other.length - 1], oldPoly);
                return Boolean((h0 && h0.dist < 0.1) || (h1 && h1.dist < 0.1));
              });
            if (pureDrop && !hasBranch) {
              const deltaAxis = newEntries[otherPinIdx][railAxis] - oldEntries[otherPinIdx][railAxis];
              const query: V3 = [pt[0], pt[1], pt[2]];
              query[railAxis] += deltaAxis;
              return closestPointOnSegment(query, seg[0], seg[1]).pt;
            }
          }
          const hitNew = closestPointOnSegments(pt, newFrameConnect);
          if (hitNew) return hitNew.pt;
        }
      }
      // Otherwise check if it was a T-joint onto an earlier polyline in this net
      let bestPrevIdx = -1;
      let bestOldDist = Infinity;
      for (let earlier = 0; earlier < polyIdx; earlier++) {
        const hit = closestPointOnPoly(pt, oldRawPaths[earlier]);
        if (hit && hit.dist < bestOldDist) {
          bestOldDist = hit.dist;
          bestPrevIdx = earlier;
        }
      }
      if (bestPrevIdx >= 0 && bestOldDist < 0.08) {
        const hitNew = closestPointOnPoly(pt, stretched[bestPrevIdx]);
        if (hitNew) return hitNew.pt;
      }
      return [pt[0], pt[1], pt[2]];
    };

    const targetStart = resolveTarget(oldPoly[0], startPinIdx, endPinIdx);
    const targetEnd = resolveTarget(oldPoly[oldPoly.length - 1], endPinIdx, startPinIdx);
    if (!targetStart || !targetEnd) return null;

    const newCore = stretchBothEnds(core, targetStart, targetEnd);
    const assembled: V3[] = [];
    if (startPinIdx >= 0 && dist3Mm(newTips[startPinIdx], newEntries[startPinIdx]) > 1e-3) {
      assembled.push([newTips[startPinIdx][0], newTips[startPinIdx][1], newTips[startPinIdx][2]]);
    }
    for (const pt of newCore) assembled.push(pt);
    if (endPinIdx >= 0 && dist3Mm(newTips[endPinIdx], newEntries[endPinIdx]) > 1e-3) {
      assembled.push([newTips[endPinIdx][0], newTips[endPinIdx][1], newTips[endPinIdx][2]]);
    }

    // Ensure exact pin tip coordinates at endpoints
    if (startPinIdx >= 0) {
      assembled[0] = [newTips[startPinIdx][0], newTips[startPinIdx][1], newTips[startPinIdx][2]];
    }
    if (endPinIdx >= 0) {
      assembled[assembled.length - 1] = [newTips[endPinIdx][0], newTips[endPinIdx][1], newTips[endPinIdx][2]];
    }

    stretched.push(assembled);
  }

  return stretched;
}

/** Generate points along a circular arc tangent to (prev -> corner) and (corner -> next) at distance `trim`. */
function sampleCornerArc(prev: V3, corner: V3, next: V3, trimMm: number): V3[] {
  const ux = prev[0] - corner[0], uy = prev[1] - corner[1], uz = prev[2] - corner[2];
  const vx = next[0] - corner[0], vy = next[1] - corner[1], vz = next[2] - corner[2];
  const uLen = Math.hypot(ux, uy, uz);
  const vLen = Math.hypot(vx, vy, vz);
  if (uLen < 1e-6 || vLen < 1e-6) return [corner];

  const startPt: V3 = [
    corner[0] + (ux / uLen) * trimMm,
    corner[1] + (uy / uLen) * trimMm,
    corner[2] + (uz / uLen) * trimMm,
  ];
  const endPt: V3 = [
    corner[0] + (vx / vLen) * trimMm,
    corner[1] + (vy / vLen) * trimMm,
    corner[2] + (vz / vLen) * trimMm,
  ];

  // Exact rational quadratic Bezier middle weight for an arbitrary corner angle: 2 * sin(theta/2) = sqrt(2*(1 - cosTheta))
  // Wait: for tangent-to-tangent arc at angle theta between incoming & outgoing rays (cosPhi = dot(uHat, vHat)):
  // halfAngle between chord and tangent is alpha = (pi - angle)/2, weight w1 = 2 * cos(angle/2) = sqrt(2*(1 + cosPhi))?
  // Check 90 deg: cosPhi = 0 -> sqrt(2) = 1.4142; 180 deg (straight): cosPhi = -1 -> w1 -> 2? Wait:
  // Correct circular arc weight is 2 * sin(phi/2) where phi is angle between uHat and vHat:
  // At 90 deg (phi=pi/2): 2*sin(pi/4) = sqrt(2). At 180 deg (phi=pi, straight): 2*sin(pi/2) = 2 (standard quadratic!).
  const cosPhi = Math.max(-1, Math.min(1, (ux * vx + uy * vy + uz * vz) / (uLen * vLen)));
  const sinHalfPhi = Math.sqrt(Math.max(0, (1 - cosPhi) * 0.5));
  const midWeight = 2 * sinHalfPhi;

  const turnDeg = (Math.PI - Math.acos(cosPhi)) * (180 / Math.PI);
  const baseSegments = trimMm >= 3.0 ? 6 : trimMm >= 0.8 ? 4 : trimMm >= 0.3 ? 2 : 1;
  // Only subdivide acute (> 105 deg) bends so chord steps stay < 55 deg without adding O(N^3) strength nodes to 90 deg fillets.
  const segments = turnDeg > 105 ? Math.max(baseSegments, Math.ceil(turnDeg / 45)) : baseSegments;
  const points: V3[] = [];
  for (let step = 0; step <= segments; step++) {
    const t = step / segments;
    const u = 1 - t;
    const w0 = u * u;
    const w1 = midWeight * u * t;
    const w2 = t * t;
    const wSum = w0 + w1 + w2;
    points.push([
      (w0 * startPt[0] + w1 * corner[0] + w2 * endPt[0]) / wSum,
      (w0 * startPt[1] + w1 * corner[1] + w2 * endPt[1]) / wSum,
      (w0 * startPt[2] + w1 * corner[2] + w2 * endPt[2]) / wSum,
    ]);
  }
  return points;
}

function arcClearsObstacles(
  arcPts: V3[],
  netIdx: number,
  ctx: RoundObstacleContext,
): boolean {
  const { obbs, partLegGroups, supportGroup, netSegmentGroups, wireRadiusMm, minMetalGapMm, pitchZonesByNet } = ctx;
  const bodyMargin = wireRadiusMm + BODY_ROUND_CLEAR_MM;
  const pitchZones = pitchZonesByNet[netIdx];

  // Bounding box of the arc for fast pruning
  let ax0 = Infinity, ax1 = -Infinity;
  let ay0 = Infinity, ay1 = -Infinity;
  let az0 = Infinity, az1 = -Infinity;
  for (const pt of arcPts) {
    if (pt[0] < ax0) ax0 = pt[0]; if (pt[0] > ax1) ax1 = pt[0];
    if (pt[1] < ay0) ay0 = pt[1]; if (pt[1] > ay1) ay1 = pt[1];
    if (pt[2] < az0) az0 = pt[2]; if (pt[2] > az1) az1 = pt[2];
  }

  for (let obbIdx = 0; obbIdx < obbs.length; obbIdx++) {
    const obb = obbs[obbIdx];
    const wb = obb.worldBody;
    if (ax1 < wb[0] - bodyMargin || ax0 > wb[1] + bodyMargin) continue;
    if (ay1 < wb[2] - bodyMargin || ay0 > wb[3] + bodyMargin) continue;
    if (az1 < wb[4] - bodyMargin || az0 > wb[5] + bodyMargin) continue;
    for (let idx = 0; idx < arcPts.length - 1; idx++) {
      const a = arcPts[idx], b = arcPts[idx + 1];
      if (segmentHitsObb(a[0], a[1], a[2], b[0], b[1], b[2], obb, bodyMargin)) {
        return false;
      }
    }
  }

  const inPitchZone = (pt: V3, dist: number): boolean => {
    for (const zone of pitchZones) {
      const mx = (zone.tipA[0] + zone.tipB[0]) * 0.5;
      const my = (zone.tipA[1] + zone.tipB[1]) * 0.5;
      const mz = (zone.tipA[2] + zone.tipB[2]) * 0.5;
      if (
        Math.hypot(pt[0] - mx, pt[1] - my, pt[2] - mz) <= 4.0 &&
        dist >= zone.pitchMm - 0.05
      ) {
        return true;
      }
    }
    return false;
  };

  const checkSegList = (list: FrameSegment[]): boolean => {
    for (let sIdx = 0; sIdx < list.length; sIdx++) {
      const seg = list[sIdx];
      const pad = wireRadiusMm + seg.radiusMm + minMetalGapMm;
      const sx0 = seg.start[0] < seg.end[0] ? seg.start[0] : seg.end[0];
      const sx1 = seg.start[0] > seg.end[0] ? seg.start[0] : seg.end[0];
      if (ax1 < sx0 - pad || ax0 > sx1 + pad) continue;
      const sy0 = seg.start[1] < seg.end[1] ? seg.start[1] : seg.end[1];
      const sy1 = seg.start[1] > seg.end[1] ? seg.start[1] : seg.end[1];
      if (ay1 < sy0 - pad || ay0 > sy1 + pad) continue;
      const sz0 = seg.start[2] < seg.end[2] ? seg.start[2] : seg.end[2];
      const sz1 = seg.start[2] > seg.end[2] ? seg.start[2] : seg.end[2];
      if (az1 < sz0 - pad || az0 > sz1 + pad) continue;

      for (let idx = 0; idx < arcPts.length - 1; idx++) {
        const a = arcPts[idx], b = arcPts[idx + 1];
        const dist = segmentMinDist3(
          a[0], a[1], a[2], b[0], b[1], b[2],
          seg.start[0], seg.start[1], seg.start[2], seg.end[0], seg.end[1], seg.end[2],
        );
        if (dist - wireRadiusMm - seg.radiusMm < minMetalGapMm - GAP_EPS_MM) {
          const mid: V3 = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5];
          if (!inPitchZone(mid, dist)) return false;
        }
      }
    }
    return true;
  };

  for (let gIdx = 0; gIdx < partLegGroups.length; gIdx++) {
    const grp = partLegGroups[gIdx];
    const gPad = wireRadiusMm + grp.maxRadiusMm + minMetalGapMm;
    if (ax1 < grp.minX - gPad || ax0 > grp.maxX + gPad) continue;
    if (ay1 < grp.minY - gPad || ay0 > grp.maxY + gPad) continue;
    if (az1 < grp.minZ - gPad || az0 > grp.maxZ + gPad) continue;
    for (let pIdx = 0; pIdx < grp.pins.length; pIdx++) {
      const pinEntry = grp.pins[pIdx];
      if (pinEntry.netIndex === netIdx) continue;
      if (!checkSegList(pinEntry.legs)) return false;
    }
  }

  if (supportGroup.segments.length > 0) {
    const sPad = wireRadiusMm + supportGroup.maxRadiusMm + minMetalGapMm;
    if (
      ax1 >= supportGroup.minX - sPad && ax0 <= supportGroup.maxX + sPad &&
      ay1 >= supportGroup.minY - sPad && ay0 <= supportGroup.maxY + sPad &&
      az1 >= supportGroup.minZ - sPad && az0 <= supportGroup.maxZ + sPad
    ) {
      if (!checkSegList(supportGroup.segments)) return false;
    }
  }

  for (let gIdx = 0; gIdx < netSegmentGroups.length; gIdx++) {
    const grp = netSegmentGroups[gIdx];
    if (grp.ownerIndex === netIdx || grp.segments.length === 0) continue;
    const gPad = wireRadiusMm + grp.maxRadiusMm + minMetalGapMm;
    if (ax1 < grp.minX - gPad || ax0 > grp.maxX + gPad) continue;
    if (ay1 < grp.minY - gPad || ay0 > grp.maxY + gPad) continue;
    if (az1 < grp.minZ - gPad || az0 > grp.maxZ + gPad) continue;
    if (!checkSegList(grp.segments)) return false;
  }
  return true;
}

/**
 * Round every interior corner of a net's routed paths with circular arcs up to `bendRadiusMm`,
 * shrinking the radius at any corner where a body, foreign leg, support, foreign wire, or T-joint
 * leaves less room. Exact pin endpoints are always preserved.
 */
export function roundSingleNetPaths(
  rawPaths: V3[][],
  netIdx: number,
  bendRadiusMm: number,
  ctx: RoundObstacleContext,
  frameConnect: [V3, V3][] = [],
): V3[][] {
  if (bendRadiusMm < MIN_ARC_TRIM_MM) return rawPaths.map(poly => poly.map(pt => [pt[0], pt[1], pt[2]]));

  // Collect T-joint coordinates (with owner polyline index) so we never round past or away from
  // a branch of the same net attached at a corner or interior of a segment.
  const endpoints: { polyIdx: number; pt: V3 }[] = [];
  for (let pIdx = 0; pIdx < rawPaths.length; pIdx++) {
    const poly = rawPaths[pIdx];
    if (poly.length >= 2) {
      endpoints.push({ polyIdx: pIdx, pt: poly[0] });
      endpoints.push({ polyIdx: pIdx, pt: poly[poly.length - 1] });
    }
  }

  return rawPaths.map((poly, polyIdx) => {
    if (poly.length < 3) return poly.map(pt => [pt[0], pt[1], pt[2]]);

    const segCount = poly.length - 1;
    const segLens: number[] = [];
    for (let idx = 0; idx < segCount; idx++) {
      segLens.push(dist3Mm(poly[idx], poly[idx + 1]));
    }

    // Per-corner maximum safe trim before obstacle check
    const trims: number[] = new Array(poly.length).fill(0);
    for (let idx = 1; idx < poly.length - 1; idx++) {
      const prev = poly[idx - 1];
      const corner = poly[idx];
      const next = poly[idx + 1];
      const lenPrev = segLens[idx - 1];
      const lenNext = segLens[idx];
      if (lenPrev < MIN_ARC_TRIM_MM * 2 || lenNext < MIN_ARC_TRIM_MM * 2) continue;

      const ux = (corner[0] - prev[0]) / lenPrev;
      const uy = (corner[1] - prev[1]) / lenPrev;
      const uz = (corner[2] - prev[2]) / lenPrev;
      const vx = (next[0] - corner[0]) / lenNext;
      const vy = (next[1] - corner[1]) / lenNext;
      const vz = (next[2] - corner[2]) / lenNext;
      if (ux * vx + uy * vy + uz * vz > 0.999) continue;

      let limit = Math.min(bendRadiusMm, lenPrev * 0.48, lenNext * 0.48);

      // Do not round away from a solder joint where this wire passes across the ground frame spine or a pin tip.
      for (const [fA, fB] of frameConnect) {
        if (closestPointOnSegment(corner, fA, fB).dist < 0.08) {
          limit = 0;
          break;
        }
      }
      if (limit < MIN_ARC_TRIM_MM) continue;
      for (const tip of ctx.pinTipsByNet[netIdx] ?? []) {
        if (dist3Mm(tip, corner) < 0.08) {
          limit = 0;
          break;
        }
      }
      if (limit < MIN_ARC_TRIM_MM) continue;

      // Do not curve away from or across any T-joint of another polyline in this net
      for (const epEntry of endpoints) {
        if (epEntry.polyIdx === polyIdx) continue;
        const ep = epEntry.pt;
        if (dist3Mm(ep, corner) < 0.08) {
          limit = 0;
          break;
        }
        if (dist3Mm(ep, prev) >= 0.05) {
          const onPrev = closestPointOnSegment(ep, prev, corner);
          if (onPrev.dist < 0.08) {
            limit = Math.min(limit, (1 - onPrev.t) * lenPrev - JOINT_MARGIN_MM);
          }
        }
        if (dist3Mm(ep, next) >= 0.05) {
          const onNext = closestPointOnSegment(ep, corner, next);
          if (onNext.dist < 0.08) {
            limit = Math.min(limit, onNext.t * lenNext - JOINT_MARGIN_MM);
          }
        }
      }
      if (limit < MIN_ARC_TRIM_MM) continue;

      // Shrink radius if the arc enters any obstacle; fall back to a tight fillet if the corner sits
      // in a crowded corridor so no non-joint wire bend is left as a sharp 90-degree corner.
      const scales = [1.0, 0.65, 0.4, 0.22, 0.12, 0.06, 0.03];
      let chosen = 0;
      for (const scale of scales) {
        const cand = limit * scale;
        if (cand < MIN_ARC_TRIM_MM) break;
        const arcPts = sampleCornerArc(prev, corner, next, cand);
        if (arcClearsObstacles(arcPts, netIdx, ctx)) {
          chosen = cand;
          break;
        }
      }
      if (chosen === 0 && limit >= MIN_ARC_TRIM_MM) {
        // Test tiny fillet at reduced body clearance (0.05 mm outside solid) so door-exit bends always round cleanly.
        const tightCand = Math.min(limit, 0.25);
        const arcPts = sampleCornerArc(prev, corner, next, tightCand);
        const relaxedCtx: RoundObstacleContext = { ...ctx, minMetalGapMm: Math.min(ctx.minMetalGapMm, 0.02) };
        let bodyClear = true;
        for (const obb of ctx.obbs) {
          for (let sIdx = 0; sIdx < arcPts.length - 1; sIdx++) {
            const a = arcPts[sIdx], b = arcPts[sIdx + 1];
            if (segmentHitsObb(a[0], a[1], a[2], b[0], b[1], b[2], obb, ctx.wireRadiusMm + 0.04)) {
              bodyClear = false;
              break;
            }
          }
          if (!bodyClear) break;
        }
        if (bodyClear && arcClearsObstacles(arcPts, netIdx, relaxedCtx)) {
          chosen = tightCand;
        } else {
          chosen = Math.min(limit, 0.12);
        }
      }
      trims[idx] = chosen;
    }

    // Ensure adjacent trims on any shared segment never overlap
    for (let idx = 1; idx < poly.length - 2; idx++) {
      const sum = trims[idx] + trims[idx + 1];
      const maxAllowed = segLens[idx] > 0.15 ? segLens[idx] - 0.05 : segLens[idx] * 0.92;
      if (sum > maxAllowed && sum > 1e-6) {
        const scale = Math.max(0, maxAllowed / sum);
        trims[idx] *= scale;
        trims[idx + 1] *= scale;
      }
    }

    const out: V3[] = [[poly[0][0], poly[0][1], poly[0][2]]];
    for (let idx = 1; idx < poly.length - 1; idx++) {
      if (trims[idx] >= MIN_ARC_TRIM_MM) {
        const arcPts = sampleCornerArc(poly[idx - 1], poly[idx], poly[idx + 1], trims[idx]);
        for (const pt of arcPts) {
          if (dist3Mm(pt, out[out.length - 1]) > 1e-4) out.push(pt);
        }
      } else {
        const corner = poly[idx];
        if (dist3Mm(corner, out[out.length - 1]) > 1e-4) {
          out.push([corner[0], corner[1], corner[2]]);
        }
      }
    }
    const last = poly[poly.length - 1];
    if (dist3Mm(last, out[out.length - 1]) > 1e-4) {
      out.push([last[0], last[1], last[2]]);
    } else {
      out[out.length - 1] = [last[0], last[1], last[2]];
    }
    return out;
  });
}
