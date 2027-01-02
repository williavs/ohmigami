// Buildability shape cleanup in src/engine so the 3D view, fault checks, and guide share one buildable shape:
// same height per net (bendable legs reach down to the wire), no jogs < 3 mm, bends >= 3 mm apart and from ends,
// and short rigid ground drops continue through the spine to the table instead of becoming < 10 mm stubs.
import type { Parts, V3 } from '../types.ts';
import type { FrameResult, FrameSegment } from './frame.ts';
import { FLOOR_Z_MM } from './frame.ts';
import { availableExtraLegMm, isBendablePin } from './legs.ts';
import type { PartObb } from './obb.ts';
import { pointInObb, segmentHitsObb, segmentMinDist3 } from './obb.ts';
import { dist3Mm, polylineLengthMm, simplifyRawPolyline } from './round.ts';

/** Minimum bend spacing along the cut wire (mm), matching guide build rules with a small rounding cushion. */
const MIN_BEND_GAP_MM = 3.05;
/** Minimum sharp-corner segment length on a bent wire (mm). */
const MIN_SEG_MM = 3.05;
/** Minimum cut brass wire piece length (mm). */
const MIN_PIECE_MM = 10.2;
const INSIDE_BEND_R_MM = 1.0;
const POINT_EPS_MM = 0.08;
const STRAIGHT_DEG = 0.5;
const BODY_CLEAR_MM = 0.45;

export type BuildablePin = {
  partId: string;
  partType: string;
  pinName: string;
  key: string;
  tip: V3;
  entry: V3;
  needsStub: boolean;
  isLegExtension?: boolean;
  doorDirs: V3[];
  legs: FrameSegment[];
  netIndex: number;
};

function turnAngleDeg(a: V3, b: V3, c: V3): number {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - b[0], vy = c[1] - b[1], vz = c[2] - b[2];
  const lu = Math.hypot(ux, uy, uz), lv = Math.hypot(vx, vy, vz);
  if (lu < 1e-6 || lv < 1e-6) return 0;
  const cos = Math.max(-1, Math.min(1, (ux * vx + uy * vy + uz * vz) / (lu * lv)));
  return Math.acos(cos) * (180 / Math.PI);
}

/** Count bend-spacing and short-jog violations on a polyline's brass core (excluding straight leg extensions). */
export function countBendViolations(pts: V3[], wireDiaMm: number): number {
  if (pts.length < 3) return 0;
  const radius = INSIDE_BEND_R_MM + wireDiaMm * 0.5;
  const corners: V3[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = corners[corners.length - 1];
    const turn = turnAngleDeg(prev, pts[i], pts[i + 1]);
    if (turn < STRAIGHT_DEG) continue;
    // Sub-2-degree micro-kinks with under 0.04 mm sideways deviation are straight wire to the guide too.
    const sideways = Math.min(dist3Mm(prev, pts[i]), dist3Mm(pts[i], pts[i + 1])) * Math.sin((turn * Math.PI) / 180);
    if (turn < 2 && sideways < 0.04) continue;
    corners.push(pts[i]);
  }
  corners.push(pts[pts.length - 1]);
  if (corners.length < 3) return 0;

  const segLens: number[] = [];
  for (let i = 1; i < corners.length; i++) segLens.push(dist3Mm(corners[i - 1], corners[i]));
  const angles: number[] = [];
  for (let i = 1; i < corners.length - 1; i++) angles.push(turnAngleDeg(corners[i - 1], corners[i], corners[i + 1]));

  let violations = 0;
  for (const seg of segLens) {
    if (seg < MIN_SEG_MM) violations++;
  }

  let endOfLastBend = 0;
  let lastTan = 0;
  const bendDists: number[] = [];
  for (let i = 0; i < angles.length; i++) {
    const rad = (angles[i] * Math.PI) / 180;
    const tan = radius * Math.tan(rad * 0.5);
    const arc = radius * rad;
    if (lastTan + tan > segLens[i] - 0.05) violations += 2;
    const startOfBend = endOfLastBend + segLens[i] - lastTan - tan;
    endOfLastBend = startOfBend + arc;
    lastTan = tan;
    bendDists.push(startOfBend + arc * 0.5);
  }
  const cutLen = endOfLastBend + segLens[segLens.length - 1] - lastTan;
  if (bendDists.length > 0) {
    if (bendDists[0] < MIN_BEND_GAP_MM) violations++;
    if (cutLen - bendDists[bendDists.length - 1] < MIN_BEND_GAP_MM) violations++;
    for (let i = 1; i < bendDists.length; i++) {
      if (bendDists[i] - bendDists[i - 1] < MIN_BEND_GAP_MM) violations++;
    }
  }
  return violations;
}

/**
 * Align downward-exiting bendable-leg pins (resistors, LEDs, capacitors, diodes, TO-92) straight down to
 * their net's shared horizontal height so one net sits at one Z instead of forming 0.3–1.5 mm vertical jogs.
 */
export function alignBendablePinsToNetHeight(
  netPinsList: BuildablePin[][],
  frameNetIndex: number,
  partsMeta: Parts,
  allPins: BuildablePin[],
  obbs: PartObb[],
  supportSegments: FrameSegment[],
  pitchPinKeys: Set<string>,
  wireDiaMm: number,
  jointRadiusMm: number,
  minMetalGapMm: number,
): void {
  const wireRadiusMm = wireDiaMm * 0.5;
  const jointR = Math.max(jointRadiusMm, wireRadiusMm);
  const bodyMargin = wireRadiusMm + BODY_CLEAR_MM;

  for (let netIdx = 0; netIdx < netPinsList.length; netIdx++) {
    if (netIdx === frameNetIndex) continue;
    const curPins = netPinsList[netIdx];
    if (curPins.length < 2) continue;

    // Choose target Z: most common rigid pin Z (tie-break: lowest rigid Z); else lowest pin Z.
    const rigidZs: number[] = [];
    for (const pin of curPins) {
      if (!isBendablePin(pin.partType, pin.pinName) || pitchPinKeys.has(pin.key)) rigidZs.push(pin.entry[2]);
    }
    let targetZ: number;
    if (rigidZs.length > 0) {
      const counts = new Map<number, number>();
      for (const z of rigidZs) {
        const key = Math.round(z * 100) / 100;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      targetZ = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
    } else {
      targetZ = Math.min(...curPins.map(pin => pin.entry[2]));
    }

    for (const pin of curPins) {
      if (pin.doorDirs.length > 0 || pin.needsStub) continue;
      if (pitchPinKeys.has(pin.key)) continue;
      if (!isBendablePin(pin.partType, pin.pinName)) continue;

      const dropMm = pin.tip[2] - targetZ;
      if (dropMm <= 0.02) continue;

      // Only extend straight along the pin's actual downward leg axis (-Z).
      const leg0 = pin.legs[0];
      if (!leg0) continue;
      const dx = leg0.start[0] - leg0.end[0];
      const dy = leg0.start[1] - leg0.end[1];
      const dz = leg0.start[2] - leg0.end[2];
      const legLen = Math.hypot(dx, dy, dz);
      if (legLen < 1e-4 || dz / legLen > -0.95) continue;

      const avail = availableExtraLegMm(partsMeta[pin.partType], pin.partType, pin.pinName);
      if (dropMm > avail - 1.0) continue;

      const newEntry: V3 = [pin.tip[0], pin.tip[1], targetZ];

      // Verify the straight leg extension and its solder joint at newEntry clear every body, foreign leg/pin, and support post.
      let blocked = false;
      for (const obb of obbs) {
        if (obb.id === pin.partId) {
          if (pointInObb(newEntry, obb, bodyMargin)) { blocked = true; break; }
        } else if (segmentHitsObb(pin.tip[0], pin.tip[1], pin.tip[2], newEntry[0], newEntry[1], newEntry[2], obb, bodyMargin)) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      const legRadius = Math.max(leg0.radiusMm, wireRadiusMm);
      for (const other of allPins) {
        if (other.netIndex === netIdx) continue;
        if (dist3Mm(newEntry, other.tip) < 2 * jointR + minMetalGapMm || dist3Mm(newEntry, other.entry) < 2 * jointR + minMetalGapMm) {
          blocked = true;
          break;
        }
        for (const oLeg of other.legs) {
          const dSeg = segmentMinDist3(
            pin.tip[0], pin.tip[1], pin.tip[2], newEntry[0], newEntry[1], newEntry[2],
            oLeg.start[0], oLeg.start[1], oLeg.start[2], oLeg.end[0], oLeg.end[1], oLeg.end[2],
          );
          if (dSeg - legRadius - oLeg.radiusMm < minMetalGapMm - 1e-4) {
            blocked = true;
            break;
          }
          const dEnd = segmentMinDist3(
            newEntry[0], newEntry[1], newEntry[2], newEntry[0], newEntry[1], newEntry[2],
            oLeg.start[0], oLeg.start[1], oLeg.start[2], oLeg.end[0], oLeg.end[1], oLeg.end[2],
          );
          if (dEnd - jointR - oLeg.radiusMm < minMetalGapMm - 1e-4) {
            blocked = true;
            break;
          }
        }
        if (blocked) break;
      }
      if (blocked) continue;

      for (const sup of supportSegments) {
        const d = segmentMinDist3(
          pin.tip[0], pin.tip[1], pin.tip[2], newEntry[0], newEntry[1], newEntry[2],
          sup.start[0], sup.start[1], sup.start[2], sup.end[0], sup.end[1], sup.end[2],
        );
        if (d - jointR - sup.radiusMm < minMetalGapMm - 1e-4) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      pin.entry = newEntry;
      pin.needsStub = true;
      pin.isLegExtension = true;
      pin.legs.push({ start: pin.tip, end: newEntry, radiusMm: leg0.radiusMm });
    }
  }
}

export type CleanPathsInput = {
  chosenRawPaths: V3[][][];
  netPinsList: BuildablePin[][];
  frame: FrameResult;
  wireDiaMm: number;
  /** Pure predicate: returns true iff replacing net `netIdx`'s paths with `candidatePaths` is fault-free. */
  isCandidateClear: (netIdx: number, candidatePaths: V3[][]) => boolean;
  /** Called only when `chosenRawPaths[netIdx]` has actually been replaced. */
  onAccept: (netIdx: number, acceptedPaths: V3[][]) => void;
  /** Deterministic work limit: maximum candidate clearance checks before stopping. */
  maxChecks?: number;
  /** Optional last-resort safety clock (performance.now()) far away (e.g. 20 s). */
  safetyDeadlineMs?: number;
  /** Moving sculptures enable extra plateau, bridge, and T-joint cleanup passes beyond the static baseline. */
  isKinetic?: boolean;
};

function pointTouchesAnySegment(pt: V3, segs: [V3, V3][], tolMm: number): boolean {
  for (const [a, b] of segs) {
    if (segmentMinDist3(pt[0], pt[1], pt[2], pt[0], pt[1], pt[2], a[0], a[1], a[2], b[0], b[1], b[2]) <= tolMm) {
      return true;
    }
  }
  return false;
}

function pointOnAnyOtherPolyline(point: V3, skipIndex: number, list: V3[][]): boolean {
  for (let otherIndex = 0; otherIndex < list.length; otherIndex++) {
    if (otherIndex === skipIndex) continue;
    const other = list[otherIndex];
    for (let segment = 0; segment < other.length - 1; segment++) {
      if (
        segmentMinDist3(
          point[0], point[1], point[2], point[0], point[1], point[2],
          other[segment][0], other[segment][1], other[segment][2],
          other[segment + 1][0], other[segment + 1][1], other[segment + 1][2],
        ) < POINT_EPS_MM
      ) {
        return true;
      }
    }
  }
  return false;
}

function preservesOtherTJoints(originalPaths: V3[][], candidatePaths: V3[][], movedJoint: V3): boolean {
  for (let index = 0; index < originalPaths.length; index++) {
    const polyline = originalPaths[index];
    if (polyline.length < 2) continue;
    for (const endpoint of [polyline[0], polyline[polyline.length - 1]]) {
      if (dist3Mm(endpoint, movedJoint) < POINT_EPS_MM) continue;
      if (
        pointOnAnyOtherPolyline(endpoint, index, originalPaths) &&
        !pointOnAnyOtherPolyline(endpoint, index, candidatePaths)
      ) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Post-route buildability pass:
 * 1. Collapses tiny jogs (< 3 mm) and close bends (< 3 mm apart / from ends) via clearance-verified shortcuts & ramps.
 * 2. Extends short (< 10 mm) rigid-pin ground taps cleanly through the minimal spine straight down to the floor.
 */
export function cleanBuildablePaths(input: CleanPathsInput): { safetyExpired: boolean; checksUsed: number } {
  const { chosenRawPaths, netPinsList, frame, wireDiaMm, onAccept, maxChecks, safetyDeadlineMs, isKinetic = false } = input;
  // Bends are judged with the thinnest wire the guide tells people to buy (1.0 mm), whatever the bus carries,
  // so a wire the router passes is also one the guide can bend.
  const bendWireDiaMm = Math.min(wireDiaMm, 1.0);
  let checksUsed = 0;
  let safetyExpired = false;
  const budgetExhausted = (): boolean => {
    if (maxChecks !== undefined && checksUsed >= maxChecks) return true;
    if (safetyExpired) return true;
    return false;
  };
  const isCandidateClear = (netIdx: number, candidatePaths: V3[][]): boolean => {
    if (budgetExhausted()) return false;
    checksUsed++;
    if (safetyDeadlineMs !== undefined && (checksUsed & 31) === 0 && performance.now() > safetyDeadlineMs) {
      safetyExpired = true;
      return false;
    }
    return input.isCandidateClear(netIdx, candidatePaths);
  };

  let anyNetChanged = true;
  for (let outerPass = 0; outerPass < 2 && anyNetChanged && !budgetExhausted(); outerPass++) {
  anyNetChanged = false;
  for (let netIdx = 0; netIdx < chosenRawPaths.length; netIdx++) {
    if (budgetExhausted()) break;
    const paths = chosenRawPaths[netIdx];
    const curPins = netPinsList[netIdx];
    if (paths.length === 0) continue;
    const acceptNet = (accepted: V3[][]) => {
      anyNetChanged = true;
      onAccept(netIdx, accepted);
    };

    // Collect endpoints of all polylines in this net so interior T-joints are never moved.
    const polyEndpoints = (skipIdx: number): V3[] => {
      const eps: V3[] = [];
      for (let i = 0; i < paths.length; i++) {
        if (i === skipIdx || paths[i].length < 2) continue;
        eps.push(paths[i][0], paths[i][paths[i].length - 1]);
      }
      return eps;
    };

    const isLegStubEnd = (pt0: V3, pt1: V3): boolean =>
      curPins.some(pin => pin.isLegExtension && dist3Mm(pt0, pin.tip) < 0.03 && dist3Mm(pt1, pin.entry) < 0.03);

    // Pass 0: collapse or widen any shared corner T-junction J within < 4.5 mm of a rigid pin endpoint
    // BEFORE Pass 1 builds bridges/ramps, eliminating 2–4 mm chip stubs (e.g. NE555 Trigger T-joints).
    for (let pIdx = 0; pIdx < paths.length; pIdx++) {
      const poly = paths[pIdx];
      if (poly.length < 3) continue;
      for (const atStart of [true, false]) {
        const curPoly = paths[pIdx];
        if (!curPoly || curPoly.length < 3) continue;
        const pinPt = atStart ? curPoly[0] : curPoly[curPoly.length - 1];
        const jPt = atStart ? curPoly[1] : curPoly[curPoly.length - 2];
        const stubLen = dist3Mm(pinPt, jPt);
        if (stubLen < 0.1 || stubLen >= 4.5) continue;
        const pin = curPins.find(p => dist3Mm(p.tip, pinPt) < 0.03);
        // Skip bendable pins only when stubLen >= 3.6 mm (a < 3.6 mm shared T-joint may stay on a brass piece if braced later).
        if (!pin || (isBendablePin(pin.partType, pin.pinName) && stubLen >= 3.6)) continue;

        const touching = paths.some((other, oIdx) =>
          oIdx !== pIdx && other.length >= 2 && (dist3Mm(other[0], jPt) < POINT_EPS_MM || dist3Mm(other[other.length - 1], jPt) < POINT_EPS_MM),
        );
        if (!touching) continue;

        // Collect any mid-segment T-junction endpoints landing on the segment adjacent to jPt so moving jPt preserves them.
        const adjPt = atStart ? curPoly[2] : curPoly[curPoly.length - 3];
        const midTjs: V3[] = [];
        const segLenAdj = dist3Mm(jPt, adjPt);
        if (segLenAdj > 0.2) {
          for (let oi = 0; oi < paths.length; oi++) {
            if (oi === pIdx || paths[oi].length < 2) continue;
            for (const ep of [paths[oi][0], paths[oi][paths[oi].length - 1]]) {
              const d1 = dist3Mm(jPt, ep), d2 = dist3Mm(ep, adjPt);
              if (d1 > POINT_EPS_MM && d2 > POINT_EPS_MM && Math.abs(d1 + d2 - segLenAdj) < POINT_EPS_MM) {
                midTjs.push(ep);
              }
            }
          }
          midTjs.sort((a, b) => dist3Mm(jPt, a) - dist3Mm(jPt, b));
        }

        const candPaths = paths.map((p, idx) => {
          if (idx === pIdx) {
            return simplifyRawPolyline(atStart ? [pinPt, ...midTjs, ...p.slice(2)] : [...p.slice(0, -2), ...[...midTjs].reverse(), pinPt]);
          }
          if (p.length >= 2 && dist3Mm(p[0], jPt) < POINT_EPS_MM) {
            return simplifyRawPolyline([pinPt, ...p.slice(1)]);
          }
          if (p.length >= 2 && dist3Mm(p[p.length - 1], jPt) < POINT_EPS_MM) {
            return simplifyRawPolyline([...p.slice(0, -1), pinPt]);
          }
          return p;
        });

        const oldViol = paths.reduce((s, p) => s + countBendViolations(p, bendWireDiaMm), 0);
        const newViol = candPaths.reduce((s, p) => s + countBendViolations(p, bendWireDiaMm), 0);
        if (newViol <= oldViol && (!isKinetic || preservesOtherTJoints(paths, candPaths, jPt)) && isCandidateClear(netIdx, candPaths)) {
          for (let i = 0; i < paths.length; i++) paths[i] = candPaths[i];
          acceptNet(paths);
          continue;
        }

        if (stubLen < 3.6) {
          const ux = (jPt[0] - pinPt[0]) / stubLen, uy = (jPt[1] - pinPt[1]) / stubLen, uz = (jPt[2] - pinPt[2]) / stubLen;
          const dirs: V3[] = [[ux, uy, uz]];
          if (Math.hypot(ux, uy) < 0.25) {
            const zSign = uz >= 0 ? 1 : -1;
            for (const tiltDeg of [35, 55]) {
              const rad = (tiltDeg * Math.PI) / 180, s = Math.sin(rad), c = Math.cos(rad) * zSign;
              for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0.707, 0.707], [-0.707, 0.707], [0.707, -0.707], [-0.707, -0.707]]) {
                dirs.push([dx * s, dy * s, c]);
              }
            }
          } else {
            for (const deg of [30, -30, 45, -45]) {
              const rad = (deg * Math.PI) / 180, c = Math.cos(rad), s = Math.sin(rad);
              dirs.push([ux * c - uy * s, ux * s + uy * c, uz]);
            }
          }
          let slid = false;
          for (const [rx, ry, rz] of dirs) {
            if (slid) break;
            for (const targetLen of [3.75, 4.1, 3.55]) {
              const movedJ: V3 = [pinPt[0] + rx * targetLen, pinPt[1] + ry * targetLen, pinPt[2] + rz * targetLen];
              if (movedJ[2] < FLOOR_Z_MM - 0.01) continue;
              const slidePaths = paths.map((p, idx) => {
                if (idx === pIdx && midTjs.length > 0) {
                  return simplifyRawPolyline(atStart ? [pinPt, movedJ, ...midTjs, ...p.slice(2)] : [...p.slice(0, -2), ...[...midTjs].reverse(), movedJ, pinPt]);
                }
                return simplifyRawPolyline(p.map(pt => (dist3Mm(pt, jPt) < POINT_EPS_MM ? movedJ : pt)));
              });
              const slideViol = slidePaths.reduce((sum, p) => sum + countBendViolations(p, bendWireDiaMm), 0);
              if (slideViol < oldViol && (!isKinetic || preservesOtherTJoints(paths, slidePaths, jPt)) && isCandidateClear(netIdx, slidePaths)) {
                for (let i = 0; i < paths.length; i++) paths[i] = slidePaths[i];
                acceptNet(paths);
                slid = true;
                break;
              }
            }
          }
        }
      }
    }

    // Pass 1: eliminate short jogs and close bends on every polyline's brass core.
    for (let pIdx = 0; pIdx < paths.length; pIdx++) {
      let poly = paths[pIdx];
      if (poly.length < 3) continue;

      let otherEps = polyEndpoints(pIdx);
      const isPinned = (pt: V3): boolean =>
        otherEps.some(ep => dist3Mm(pt, ep) < POINT_EPS_MM) ||
        curPins.some(pin => dist3Mm(pt, pin.tip) < 0.03 || (pin.isLegExtension && dist3Mm(pt, pin.entry) < 0.03));
      const isCorePinned = (corePts: V3[], idx: number): boolean => isPinned(corePts[idx]);

      const sliceCore = (pts: V3[]): { head: V3[]; core: V3[]; tail: V3[] } => {
        let start = 0, end = pts.length;
        if (pts.length >= 3 && isLegStubEnd(pts[0], pts[1])) start = 1;
        if (end - start >= 3 && isLegStubEnd(pts[end - 1], pts[end - 2])) end--;
        return { head: pts.slice(0, start), core: pts.slice(start, end), tail: pts.slice(end) };
      };

      const coreViol = (pts: V3[]): number => {
        let v = countBendViolations(pts, bendWireDiaMm);
        if (pts.length < 2) return v;
        // Account for a bend formed where another polyline of the same net meets an endpoint of `pts`.
        for (const oi of paths.keys()) {
          if (oi === pIdx || paths[oi].length < 2) continue;
          const other = paths[oi];
          if (dist3Mm(other[0], pts[0]) < POINT_EPS_MM) {
            v += countBendViolations([other[1], ...pts], bendWireDiaMm) - countBendViolations(pts, bendWireDiaMm);
          } else if (dist3Mm(other[other.length - 1], pts[0]) < POINT_EPS_MM) {
            v += countBendViolations([other[other.length - 2], ...pts], bendWireDiaMm) - countBendViolations(pts, bendWireDiaMm);
          }
          if (dist3Mm(other[0], pts[pts.length - 1]) < POINT_EPS_MM) {
            v += countBendViolations([...pts, other[1]], bendWireDiaMm) - countBendViolations(pts, bendWireDiaMm);
          } else if (dist3Mm(other[other.length - 1], pts[pts.length - 1]) < POINT_EPS_MM) {
            v += countBendViolations([...pts, other[other.length - 2]], bendWireDiaMm) - countBendViolations(pts, bendWireDiaMm);
          }
          // Account for another polyline's endpoint splitting a short segment near a corner in wire-graph.ts.
          for (const ep of [other[0], other[other.length - 1]]) {
            for (let s = 0; s < pts.length - 1; s++) {
              const segLen = dist3Mm(pts[s], pts[s + 1]);
              if (segLen < 0.2) continue;
              const da = dist3Mm(pts[s], ep), db = dist3Mm(ep, pts[s + 1]);
              if (da > POINT_EPS_MM && db > POINT_EPS_MM && Math.abs(da + db - segLen) < POINT_EPS_MM) {
                if ((s > 0 && da < 3.95) || (s + 1 < pts.length - 1 && db < 3.95)) v++;
              }
            }
          }
        }
        return v;
      };

      const tryReplace = (newCore: V3[], head: V3[], tail: V3[]): boolean => {
        const simplifiedCore = simplifyRawPolyline(newCore);
        // Never shrink a standalone >= 10.2 mm rigid brass wire below MIN_PIECE_MM by taking a diagonal shortcut
        // (a branch connected at a T-joint merges into a longer continuous run in wire-graph.ts).
        const oldCoreLen = polylineLengthMm(sliceCore(poly).core);
        const newCoreLen = polylineLengthMm(simplifiedCore);
        const hasTJoint =
          otherEps.some(ep => dist3Mm(ep, poly[0]) < POINT_EPS_MM || dist3Mm(ep, poly[poly.length - 1]) < POINT_EPS_MM) ||
          paths.some((other, oi) => oi !== pIdx && other.some(pt => dist3Mm(pt, poly[0]) < POINT_EPS_MM || dist3Mm(pt, poly[poly.length - 1]) < POINT_EPS_MM));
        const endsBendable =
          curPins.some(p => isBendablePin(p.partType, p.pinName) && (dist3Mm(p.tip, poly[0]) < 0.05 || dist3Mm(p.tip, poly[poly.length - 1]) < 0.05));
        if (!hasTJoint && !endsBendable && oldCoreLen >= MIN_PIECE_MM && newCoreLen < MIN_PIECE_MM) return false;
        const assembled = [...head, ...simplifiedCore, ...tail];
        if (assembled.length < 2) return false;
        if (assembled.some(pt => pt[2] < FLOOR_Z_MM - 0.01)) return false;
        // Preserve every T-joint where another polyline's endpoint currently lands on `poly` (including mid-segment).
        const pointOnPoly = (pt: V3, pl: V3[]): boolean => {
          for (let s = 0; s < pl.length - 1; s++) {
            if (segmentMinDist3(pt[0], pt[1], pt[2], pt[0], pt[1], pt[2], pl[s][0], pl[s][1], pl[s][2], pl[s + 1][0], pl[s + 1][1], pl[s + 1][2]) < POINT_EPS_MM) {
              return true;
            }
          }
          return false;
        };
        for (const ep of otherEps) {
          if (pointOnPoly(ep, poly) && !pointOnPoly(ep, assembled)) return false;
        }
        const candidatePaths = paths.map((p, i) => (i === pIdx ? assembled : p));
        if (!isCandidateClear(netIdx, candidatePaths)) return false;
        paths[pIdx] = assembled;
        poly = assembled;
        acceptNet(paths);
        return true;
      };

      for (let iter = 0; iter < 12; iter++) {
        if (budgetExhausted()) break;
        otherEps = polyEndpoints(pIdx);
        const { head, core, tail } = sliceCore(poly);
        const curViol = coreViol(core);
        if (curViol === 0) break;

        let improved = false;

        // 1a-pre. Lift/lower any flat Z-plateau (k..m at constant Z) whose entry or exit vertical leg is < 4.5 mm.
        for (let k = 1; k < core.length - 1 && !improved; k++) {
          const prev = core[k - 1];
          const zPlane = core[k][2];
          // Find maximal contiguous span k..m at zPlane with unpinned interior vertices.
          let m = k;
          while (m + 1 < core.length - 1 && Math.abs(core[m + 1][2] - zPlane) < 0.05) m++;
          if (m >= core.length - 1) continue;
          let pinnedInSpan = false;
          for (let j = k; j <= m; j++) if (isCorePinned(core, j)) { pinnedInSpan = true; break; }
          if (pinnedInSpan) continue;

          const next = core[m + 1];
          const entryVertical = Math.hypot(core[k][0] - prev[0], core[k][1] - prev[1]) < 0.05 && Math.abs(zPlane - prev[2]) > 0.1;
          const exitVertical = Math.hypot(core[m][0] - next[0], core[m][1] - next[1]) < 0.05 && Math.abs(zPlane - next[2]) > 0.1;
          if (!entryVertical && !exitVertical) continue;

          const legIn = entryVertical ? Math.abs(zPlane - prev[2]) : Infinity;
          const legOut = exitVertical ? Math.abs(zPlane - next[2]) : Infinity;
          if (legIn >= 4.5 && legOut >= 4.5) continue;

          // Determine outward Z direction (same sign as entry/exit).
          const dirIn = entryVertical ? Math.sign(zPlane - prev[2]) : 0;
          const dirOut = exitVertical ? Math.sign(zPlane - next[2]) : 0;
          const candidateZs: number[] = [];
          if (dirIn !== 0 && dirOut !== 0 && dirIn !== dirOut) {
            // Z-staircase (e.g. 1.0 -> -1.9 -> -4.2): snap the intermediate plateau directly to prev[2] or next[2] to eliminate both short vertical legs!
            candidateZs.push(next[2], prev[2]);
          } else {
            const zDir = dirIn !== 0 ? dirIn : dirOut;
            const need = Math.max(entryVertical ? 3.75 - legIn : 0, exitVertical ? 3.75 - legOut : 0, 0.25);
            const needMin = Math.max(entryVertical ? 3.55 - legIn : 0, exitVertical ? 3.55 - legOut : 0, 0.2);
            candidateZs.push(
              zPlane + zDir * need,
              zPlane + zDir * needMin,
              zPlane + zDir * (need + 0.5),
              zPlane + zDir * (need + 1.2),
              zPlane + zDir * (need + 2.4),
              zPlane + zDir * (need + 4.5),
              zPlane + zDir * (need + 7.0),
            );
            if (frame.params && Math.abs(frame.params.spineZMm - zPlane) > 0.5) {
              candidateZs.push(frame.params.spineZMm);
            }
            if (entryVertical && exitVertical) {
              candidateZs.push(
                Math.min(prev[2], next[2]) - zDir * 3.8,
                Math.max(prev[2], next[2]) - zDir * 3.8,
                Math.min(prev[2], next[2]) - zDir * 4.6,
                Math.min(prev[2], next[2]) - zDir * 5.6,
              );
            }
          }
          // Prefer a shift that eliminates ALL bend violations before settling for a partial reduction.
          for (const requireZero of [true, false]) {
            if (improved) break;
            for (const newZ of candidateZs) {
              const cand = simplifyRawPolyline(core.map((pt, idx) => (idx >= k && idx <= m ? ([pt[0], pt[1], newZ] as V3) : pt)));
              const v = coreViol(cand);
              if ((requireZero ? v === 0 : v > 0 && v < curViol) && tryReplace(cand, head, tail)) {
                improved = true;
                break;
              }
            }
          }
        }
        if (improved) continue;

        // 1a-bridge. Collapse a short 2-vertex or 3-vertex hop into a single apex V-bridge [prev, apex, next]
        // (keeps exact crossing clearance over the wire below while turning two 2.2 mm 90-degree bends into one gentle bend >= 3.3 mm from ends).
        for (const span of [3, 2]) {
          for (let k = 1; k + span <= core.length - 1 && !improved; k++) {
            let anyPinned = false;
            for (let j = k; j < k + span; j++) if (isCorePinned(core, j)) { anyPinned = true; break; }
            if (anyPinned) continue;
            const prev = core[k - 1], next = core[k + span];
            const zApex = core[k][2];
            for (const frac of [0.5, 0.46, 0.54, 0.42, 0.58, 0.38, 0.62]) {
              const apex: V3 = [
                prev[0] + (next[0] - prev[0]) * frac,
                prev[1] + (next[1] - prev[1]) * frac,
                zApex,
              ];
              const cand = [...core.slice(0, k), apex, ...core.slice(k + span)];
              if (coreViol(cand) === 0 && tryReplace(cand, head, tail)) {
                improved = true;
                break;
              }
            }
            if (!improved) {
              for (const frac of [0.5, 0.42, 0.58]) {
                const apex: V3 = [
                  prev[0] + (next[0] - prev[0]) * frac,
                  prev[1] + (next[1] - prev[1]) * frac,
                  zApex,
                ];
                const cand = [...core.slice(0, k), apex, ...core.slice(k + span)];
                if (coreViol(cand) < curViol && tryReplace(cand, head, tail)) {
                  improved = true;
                  break;
                }
              }
            }
          }
          if (improved) break;
        }
        if (improved) continue;

        // 1a. Try removing one unpinned interior vertex (direct ramp / jog collapse).
        const keepsTjs = (cand: V3[]): boolean => {
          const assembled = [...head, ...simplifyRawPolyline(cand), ...tail];
          for (const ep of otherEps) {
            let onOld = false, onNew = false;
            for (let s = 0; s < poly.length - 1; s++) {
              if (segmentMinDist3(ep[0], ep[1], ep[2], ep[0], ep[1], ep[2], poly[s][0], poly[s][1], poly[s][2], poly[s + 1][0], poly[s + 1][1], poly[s + 1][2]) < POINT_EPS_MM) { onOld = true; break; }
            }
            if (!onOld) continue;
            for (let s = 0; s < assembled.length - 1; s++) {
              if (segmentMinDist3(ep[0], ep[1], ep[2], ep[0], ep[1], ep[2], assembled[s][0], assembled[s][1], assembled[s][2], assembled[s + 1][0], assembled[s + 1][1], assembled[s + 1][2]) < POINT_EPS_MM) { onNew = true; break; }
            }
            if (!onNew) return false;
          }
          return true;
        };
        let bestCore: V3[] | null = null;
        let bestViol = curViol;
        let bestLen = polylineLengthMm(core);

        for (let k = 1; k < core.length - 1; k++) {
          if (isCorePinned(core, k)) continue;
          const cand = [...core.slice(0, k), ...core.slice(k + 1)];
          const v = coreViol(cand);
          const l = polylineLengthMm(cand);
          if ((v < bestViol || (v === bestViol && l < bestLen - 0.1)) && keepsTjs(cand)) {
            const simplifiedCore = simplifyRawPolyline(cand);
            const assembled = [...head, ...simplifiedCore, ...tail];
            if (isCandidateClear(netIdx, paths.map((p, i) => (i === pIdx ? assembled : p)))) {
              bestViol = v;
              bestLen = l;
              bestCore = cand;
            }
          }
          // If direct removal disconnected a T-junction sitting on segment (k-1..k) or (k..k+1), try routing through that T-junction instead of corner k.
          if (bestViol >= curViol) {
            const segEnds: [V3, V3][] = [[core[k - 1], core[k]], [core[k], core[k + 1]]];
            for (let oi = 0; oi < paths.length; oi++) {
              if (oi === pIdx || paths[oi].length < 2) continue;
              for (const tj of [paths[oi][0], paths[oi][paths[oi].length - 1]]) {
                const onAdj = segEnds.some(([sa, sb]) => {
                  const abLen = dist3Mm(sa, sb);
                  if (abLen < 0.2) return false;
                  const da = dist3Mm(sa, tj), db = dist3Mm(tj, sb);
                  return da > POINT_EPS_MM && db > POINT_EPS_MM && Math.abs(da + db - abLen) < 0.05;
                });
                if (!onAdj) continue;
                const candTj = [...core.slice(0, k), tj, ...core.slice(k + 1)];
                const vTj = coreViol(candTj);
                const lTj = polylineLengthMm(candTj);
                if ((vTj < bestViol || (vTj === bestViol && lTj < bestLen - 0.1)) && keepsTjs(candTj)) {
                  const simplifiedTj = simplifyRawPolyline(candTj);
                  const assembledTj = [...head, ...simplifiedTj, ...tail];
                  if (isCandidateClear(netIdx, paths.map((p, i) => (i === pIdx ? assembledTj : p)))) {
                    bestViol = vTj;
                    bestLen = lTj;
                    bestCore = candTj;
                  }
                }
              }
            }
          }
        }
        if (bestCore && bestViol < curViol && tryReplace(bestCore, head, tail)) {
          improved = true;
          continue;
        }

        // 1b. Try skipping two consecutive unpinned interior vertices (collapses 3-segment U-jog or Z-jog),
        // or replacing both with a T-junction sitting on an adjacent segment.
        for (let k = 1; k < core.length - 2 && !improved; k++) {
          if (isCorePinned(core, k) || isCorePinned(core, k + 1)) continue;
          const cand = [...core.slice(0, k), ...core.slice(k + 2)];
          if (coreViol(cand) < curViol && tryReplace(cand, head, tail)) {
            improved = true;
            break;
          }
          const segEnds: [V3, V3][] = [[core[k - 1], core[k]], [core[k + 1], core[k + 2]]];
          for (let oi = 0; oi < paths.length && !improved; oi++) {
            if (oi === pIdx || paths[oi].length < 2) continue;
            for (const tj of [paths[oi][0], paths[oi][paths[oi].length - 1]]) {
              const onAdj = segEnds.some(([sa, sb]) => {
                const abLen = dist3Mm(sa, sb);
                if (abLen < 0.2) return false;
                const da = dist3Mm(sa, tj), db = dist3Mm(tj, sb);
                return da > POINT_EPS_MM && db > POINT_EPS_MM && Math.abs(da + db - abLen) < 0.05;
              });
              if (!onAdj) continue;
              const candTj = [...core.slice(0, k), tj, ...core.slice(k + 2)];
              if (coreViol(candTj) < curViol && tryReplace(candTj, head, tail)) {
                improved = true;
                break;
              }
            }
          }
        }
        if (improved) continue;

        // 1c. Try pushing a 2-vertex hop (k, k+1) outward along its leg direction so both legs clear bend spacing.
        for (let k = 1; k < core.length - 2 && !improved; k++) {
          if (isCorePinned(core, k) || isCorePinned(core, k + 1)) continue;
          const prev = core[k - 1], a = core[k], b = core[k + 1], next = core[k + 2];
          const leg1 = dist3Mm(prev, a), leg2 = dist3Mm(b, next);
          if (leg1 >= 4.5 && leg2 >= 4.5) continue;
          const d1: V3 = [a[0] - prev[0], a[1] - prev[1], a[2] - prev[2]];
          const d2: V3 = [b[0] - next[0], b[1] - next[1], b[2] - next[2]];
          const l1 = Math.hypot(d1[0], d1[1], d1[2]), l2 = Math.hypot(d2[0], d2[1], d2[2]);
          if (l1 < 0.1 || l2 < 0.1) continue;
          // Check same outward direction (a U-hop)
          const u1: V3 = [d1[0] / l1, d1[1] / l1, d1[2] / l1];
          const u2: V3 = [d2[0] / l2, d2[1] / l2, d2[2] / l2];
          if (u1[0] * u2[0] + u1[1] * u2[1] + u1[2] * u2[2] < 0.9) continue;
          const need = Math.max(3.85 - leg1, 3.85 - leg2, 0.75);
          for (const requireZero of [true, false]) {
            if (improved) break;
            for (const extra of [need, need + 0.8, need + 1.6, need + 2.5]) {
              const na: V3 = [a[0] + u1[0] * extra, a[1] + u1[1] * extra, a[2] + u1[2] * extra];
              const nb: V3 = [b[0] + u1[0] * extra, b[1] + u1[1] * extra, b[2] + u1[2] * extra];
              const cand = [...core.slice(0, k), na, nb, ...core.slice(k + 2)];
              const v = coreViol(cand);
              if ((requireZero ? v === 0 : v > 0 && v < curViol) && tryReplace(cand, head, tail)) {
                improved = true;
                break;
              }
            }
          }
        }
        if (improved) continue;

        // 1d. Try sliding a single corner k to lengthen a short segment (< 4.5 mm) along its incoming axis.
        for (const requireZero of [true, false]) {
          if (improved) break;
          for (let k = 1; k < core.length - 1 && !improved; k++) {
            if (isCorePinned(core, k)) continue;
            const prev = core[k - 1], curr = core[k], next = core[k + 1];
            const lenBefore = dist3Mm(prev, curr), lenAfter = dist3Mm(curr, next);
            if (k === 1 && lenBefore < 5.5 && lenBefore > 0.1) {
              const ux = (curr[0] - prev[0]) / lenBefore, uy = (curr[1] - prev[1]) / lenBefore, uz = (curr[2] - prev[2]) / lenBefore;
              for (const target of [Math.max(3.85, lenBefore + 0.6), 4.4, 5.0, 5.6]) {
                const shift = target - lenBefore;
                if (shift <= 0.05) continue;
                const moved: V3 = [curr[0] + ux * shift, curr[1] + uy * shift, curr[2] + uz * shift];
                const cand = [...core.slice(0, k), moved, ...core.slice(k + 1)];
                const v = coreViol(cand);
                if ((requireZero ? v === 0 : v > 0 && v < curViol) && tryReplace(cand, head, tail)) {
                  improved = true;
                  break;
                }
              }
            }
            if (!improved && k === core.length - 2 && lenAfter < 5.5 && lenAfter > 0.1) {
              const ux = (curr[0] - next[0]) / lenAfter, uy = (curr[1] - next[1]) / lenAfter, uz = (curr[2] - next[2]) / lenAfter;
              for (const target of [Math.max(3.85, lenAfter + 0.6), 4.4, 5.0, 5.6]) {
                const shift = target - lenAfter;
                if (shift <= 0.05) continue;
                const moved: V3 = [curr[0] + ux * shift, curr[1] + uy * shift, curr[2] + uz * shift];
                const cand = [...core.slice(0, k), moved, ...core.slice(k + 1)];
                const v = coreViol(cand);
                if ((requireZero ? v === 0 : v > 0 && v < curViol) && tryReplace(cand, head, tail)) {
                  improved = true;
                  break;
                }
              }
            }
          }
        }
        if (improved) continue;

        // 1e. Short first or last leg that cannot be lengthened as it is: go straight out far enough, then ramp back to the wire's own level.
        for (const requireZero of [true, false]) {
          if (improved) break;
          for (const fromEnd of [false, true]) {
            const walk = fromEnd ? [...core].reverse() : core;
            if (walk.length < 3 || isPinned(walk[1])) continue;
            const [tip, corner, next] = walk;
            const legMm = dist3Mm(tip, corner), runMm = dist3Mm(corner, next);
            if (legMm < 0.1 || legMm >= 4.5) continue;
            const dux = (corner[0] - tip[0]) / legMm, duy = (corner[1] - tip[1]) / legMm, duz = (corner[2] - tip[2]) / legMm;
            const outDirs: V3[] = [[dux, duy, duz]];
            if (Math.hypot(dux, duy) < 0.25) {
              const zSign = duz >= 0 ? 1 : -1;
              for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
                outDirs.push([dx * 0.707, dy * 0.707, 0.707 * zSign]);
              }
            }
            const outAt = (dir: V3, straightMm: number): V3 => [tip[0] + dir[0] * straightMm, tip[1] + dir[1] * straightMm, tip[2] + dir[2] * straightMm];
            const pointAlong = (from: V3, to: V3, mm: number) => from.map((v, k) => v + ((to[k] - v) / dist3Mm(from, to)) * mm) as V3;
            const tries: V3[][] = [];
            for (let di = 0; di < outDirs.length; di++) {
              const dir = outDirs[di];
              if (!requireZero && di > 0) continue;
              const straights = di === 0 ? [4.2, 4.6, 3.85, 5.2, 3.55] : [4.2, 3.85];
              const ramps = di === 0 ? [4, 7, 11] : [4, 7];
              for (const straightMm of straights) {
                for (const rampMm of ramps) {
                  if (rampMm <= runMm - 3.6) tries.push([tip, outAt(dir, straightMm), pointAlong(corner, next, rampMm), ...walk.slice(2)]);
                  // A short run before the next corner: ramp across that corner instead.
                  if (walk.length > 3 && !isPinned(next) && rampMm <= dist3Mm(next, walk[3]) - 3.6) tries.push([tip, outAt(dir, straightMm), pointAlong(next, walk[3], rampMm), ...walk.slice(3)]);
                }
              }
            }
            for (const cand of tries) {
              const oriented = fromEnd ? [...cand].reverse() : cand;
              const v = coreViol(oriented);
              if ((requireZero ? v === 0 : v > 0 && v < curViol) && tryReplace(oriented, head, tail)) {
                improved = true;
                break;
              }
            }
            if (improved) break;
          }
        }
        if (improved) continue;

        // 1f. Short end jog followed by a segment carrying a mid-segment T-joint from another polyline:
        // shift that segment and the touching T-joint(s) together along the jog axis (collapsing or lengthening the jog).
        for (const fromEnd of [false, true]) {
          if (improved) break;
          const walk = fromEnd ? [...core].reverse() : core;
          if (walk.length < 3 || isPinned(walk[1]) || isPinned(walk[2])) continue;
          const [a, b, c] = walk;
          const legMm = dist3Mm(a, b);
          if (legMm < 0.1 || legMm >= 3.6) continue;
          const ux = (b[0] - a[0]) / legMm, uy = (b[1] - a[1]) / legMm, uz = (b[2] - a[2]) / legMm;
          const hitsSeg = (pt: V3) =>
            segmentMinDist3(pt[0], pt[1], pt[2], pt[0], pt[1], pt[2], b[0], b[1], b[2], c[0], c[1], c[2]) < POINT_EPS_MM;
          const hasMidTj = otherEps.some(ep => hitsSeg(ep) && dist3Mm(ep, b) > POINT_EPS_MM && dist3Mm(ep, c) > POINT_EPS_MM);
          if (!hasMidTj) continue;
          for (const delta of [-legMm, 3.85 - legMm, 4.4 - legMm]) {
            const shiftVec: V3 = [ux * delta, uy * delta, uz * delta];
            const nb: V3 = [b[0] + shiftVec[0], b[1] + shiftVec[1], b[2] + shiftVec[2]];
            const nc: V3 = [c[0] + shiftVec[0], c[1] + shiftVec[1], c[2] + shiftVec[2]];
            const nextWalk = delta === -legMm ? [a, nc, ...walk.slice(3)] : [a, nb, nc, ...walk.slice(3)];
            const orientedCore = simplifyRawPolyline(fromEnd ? [...nextWalk].reverse() : nextWalk);
            const assembled = [...head, ...orientedCore, ...tail];
            if (assembled.some(pt => pt[2] < FLOOR_Z_MM - 0.01)) continue;
            const pointOnPl = (pt: V3, pl: V3[]): boolean => {
              for (let s = 0; s < pl.length - 1; s++) {
                if (segmentMinDist3(pt[0], pt[1], pt[2], pt[0], pt[1], pt[2], pl[s][0], pl[s][1], pl[s][2], pl[s + 1][0], pl[s + 1][1], pl[s + 1][2]) < POINT_EPS_MM) return true;
              }
              return false;
            };
            let tjsKept = true;
            const candPaths = paths.map((p, idx) => {
              if (idx === pIdx) return assembled;
              if (p.length < 2) return p;
              let nextP = p;
              if (hitsSeg(p[0])) {
                const moved0: V3 = [p[0][0] + shiftVec[0], p[0][1] + shiftVec[1], p[0][2] + shiftVec[2]];
                if (!pointOnPl(moved0, assembled)) tjsKept = false;
                const moved1: V3 = p.length >= 3 ? [p[1][0] + shiftVec[0], p[1][1] + shiftVec[1], p[1][2] + shiftVec[2]] : p[1];
                nextP = simplifyRawPolyline(p.length >= 3 ? [moved0, moved1, ...p.slice(2)] : [moved0, p[1]]);
              } else if (hitsSeg(p[p.length - 1])) {
                const lastI = p.length - 1;
                const movedL: V3 = [p[lastI][0] + shiftVec[0], p[lastI][1] + shiftVec[1], p[lastI][2] + shiftVec[2]];
                if (!pointOnPl(movedL, assembled)) tjsKept = false;
                const movedP: V3 = p.length >= 3 ? [p[lastI - 1][0] + shiftVec[0], p[lastI - 1][1] + shiftVec[1], p[lastI - 1][2] + shiftVec[2]] : p[0];
                nextP = simplifyRawPolyline(p.length >= 3 ? [...p.slice(0, lastI - 1), movedP, movedL] : [p[0], movedL]);
              } else {
                for (const ep of [p[0], p[p.length - 1]]) {
                  if (pointOnPl(ep, poly) && !pointOnPl(ep, assembled)) tjsKept = false;
                }
              }
              return nextP;
            });
            if (!tjsKept) continue;
            const oldNetV = paths.reduce((s, p) => s + countBendViolations(p, bendWireDiaMm), 0);
            const newNetV = candPaths.reduce((s, p) => s + countBendViolations(p, bendWireDiaMm), 0);
            if (newNetV < oldNetV && isCandidateClear(netIdx, candPaths)) {
              for (let i = 0; i < paths.length; i++) paths[i] = candPaths[i];
              poly = paths[pIdx];
              otherEps = polyEndpoints(pIdx);
              acceptNet(paths);
              improved = true;
              break;
            }
          }
        }
        if (!isKinetic) {
          if (!improved) break;
          continue;
        }
        if (improved) continue;

        // 1g. Shift any flat X- or Y-plateau (k..m at constant X or Y) whose entry or exit leg along that axis is < 4.5 mm.
        for (const axis of [0, 1] as const) {
          if (improved) break;
          const o1 = (axis + 1) % 3;
          const o2 = (axis + 2) % 3;
          for (let k = 1; k < core.length - 1 && !improved; k++) {
            const prev = core[k - 1];
            const planeVal = core[k][axis];
            let m = k;
            while (m + 1 < core.length - 1 && Math.abs(core[m + 1][axis] - planeVal) < 0.05) m++;
            if (m >= core.length - 1) continue;
            let pinnedInSpan = false;
            let pinTipInSpan = false;
            for (let j = k; j <= m; j++) {
              if (isCorePinned(core, j)) {
                pinnedInSpan = true;
                if (curPins.some(pin => dist3Mm(core[j], pin.tip) < 0.03 || (pin.isLegExtension && dist3Mm(core[j], pin.entry) < 0.03))) {
                  pinTipInSpan = true;
                }
              }
            }
            if (pinTipInSpan) continue;

            const next = core[m + 1];
            const entryAlong = Math.hypot(core[k][o1] - prev[o1], core[k][o2] - prev[o2]) < 0.05 && Math.abs(planeVal - prev[axis]) > 0.1;
            const exitAlong = Math.hypot(core[m][o1] - next[o1], core[m][o2] - next[o2]) < 0.05 && Math.abs(planeVal - next[axis]) > 0.1;
            if (!entryAlong && !exitAlong) continue;

            const legIn = entryAlong ? Math.abs(planeVal - prev[axis]) : Infinity;
            const legOut = exitAlong ? Math.abs(planeVal - next[axis]) : Infinity;
            if (legIn >= 4.5 && legOut >= 4.5) continue;

            const dirIn = entryAlong ? Math.sign(planeVal - prev[axis]) : 0;
            const dirOut = exitAlong ? Math.sign(planeVal - next[axis]) : 0;
            const candidateVals: number[] = [];
            if (dirIn !== 0 && dirOut !== 0 && dirIn !== dirOut) {
              candidateVals.push(next[axis], prev[axis]);
              const dir = legIn <= legOut ? dirIn : dirOut;
              const shortLeg = Math.min(legIn, legOut);
              const need = Math.max(3.85 - shortLeg, 0.25);
              const needMin = Math.max(3.55 - shortLeg, 0.2);
              candidateVals.push(
                planeVal + dir * need,
                planeVal + dir * needMin,
                planeVal + dir * (need + 0.5),
                planeVal + dir * (need + 1.2),
                planeVal + dir * (need + 2.4),
              );
              const anchor = legIn <= legOut ? prev[axis] : next[axis];
              candidateVals.push(
                anchor - dir * 3.85,
                anchor - dir * 4.35,
                anchor - dir * 5.05,
              );
            } else {
              const dir = dirIn !== 0 ? dirIn : dirOut;
              const need = Math.max(entryAlong ? 3.85 - legIn : 0, exitAlong ? 3.85 - legOut : 0, 0.25);
              const needMin = Math.max(entryAlong ? 3.55 - legIn : 0, exitAlong ? 3.55 - legOut : 0, 0.2);
              candidateVals.push(
                planeVal + dir * need,
                planeVal + dir * needMin,
                planeVal + dir * (need + 0.5),
                planeVal + dir * (need + 1.2),
                planeVal + dir * (need + 2.4),
                planeVal + dir * (need + 4.5),
              );
              if (entryAlong && !exitAlong) candidateVals.push(prev[axis]);
              if (exitAlong && !entryAlong) candidateVals.push(next[axis]);
            }
            if (!pinnedInSpan) {
              for (const requireZero of [true, false]) {
                if (improved) break;
                for (const newVal of candidateVals) {
                  const cand = simplifyRawPolyline(core.map((pt, idx) => {
                    if (idx < k || idx > m) return pt;
                    const shifted: V3 = [pt[0], pt[1], pt[2]];
                    shifted[axis] = newVal;
                    return shifted;
                  }));
                  const v = coreViol(cand);
                  if ((requireZero ? v === 0 : v > 0 && v < curViol) && tryReplace(cand, head, tail)) {
                    improved = true;
                    break;
                  }
                }
              }
            } else {
              // Plateau carries T-junctions from other polylines of the same net: shift all non-pin vertices on `planeVal` together.
              const oldNetV = paths.reduce((s, p) => s + countBendViolations(p, bendWireDiaMm), 0);
              const isPinPoint = (pt: V3) => curPins.some(pin => dist3Mm(pt, pin.tip) < 0.03 || (pin.isLegExtension && dist3Mm(pt, pin.entry) < 0.03));
              for (const newVal of candidateVals) {
                const shiftPt = (pt: V3): V3 => {
                  if (Math.abs(pt[axis] - planeVal) >= 0.05 || isPinPoint(pt)) return pt;
                  const s: V3 = [pt[0], pt[1], pt[2]];
                  s[axis] = newVal;
                  return s;
                };
                const candPaths = paths.map((p, idx) => {
                  if (idx === pIdx) {
                    const nextCore = simplifyRawPolyline(core.map((pt, ci) => (ci >= k && ci <= m ? shiftPt(pt) : pt)));
                    return [...head, ...nextCore, ...tail];
                  }
                  return simplifyRawPolyline(p.map(shiftPt));
                });
                if (candPaths.some(p => p.some(pt => pt[2] < FLOOR_Z_MM - 0.01))) continue;
                const newNetV = candPaths.reduce((s, p) => s + countBendViolations(p, bendWireDiaMm), 0);
                if (newNetV < oldNetV && isCandidateClear(netIdx, candPaths)) {
                  for (let i = 0; i < paths.length; i++) paths[i] = candPaths[i];
                  poly = paths[pIdx];
                  otherEps = polyEndpoints(pIdx);
                  acceptNet(paths);
                  improved = true;
                  break;
                }
              }
            }
          }
        }
        if (improved) continue;

        // 1h. Flat-Z route with a short (< 3.6 mm) horizontal end jog blocked in XY: step the horizontal body up/down in Z,
        // or flip a U-shape to the opposite side of its pins.
        if (core.length >= 4 && core.every(pt => Math.abs(pt[2] - core[0][2]) < 1.0)) {
          let anyInteriorPinned = false;
          for (let j = 1; j < core.length - 1; j++) if (isCorePinned(core, j)) { anyInteriorPinned = true; break; }
          if (!anyInteriorPinned) {
            const z0 = core[0][2];
            const strictFlatZ = core.every(pt => Math.abs(pt[2] - z0) < 0.05);
            for (const fromEnd of [false, true]) {
              if (improved) break;
              const walk = fromEnd ? [...core].reverse() : core;
              const [a, b, c] = walk;
              const legMm = dist3Mm(a, b);
              if (legMm < 0.1 || legMm >= 3.6) continue;
              const alongX = Math.abs(b[1] - a[1]) < 0.05;
              const alongY = Math.abs(b[0] - a[0]) < 0.05;
              if (!alongX && !alongY) continue;
              const jogAxis = alongX ? 0 : 1;
              const lastPt = walk[walk.length - 1];
              if (walk.length >= 4 && Math.abs(lastPt[jogAxis] - a[jogAxis]) < 0.05) {
                const dir = Math.sign(b[jogAxis] - a[jogAxis]);
                flipLoop: for (const flipDz of [0, 2.0, -2.0, 3.85, -3.85]) {
                  if (z0 + flipDz < FLOOR_Z_MM - 0.01) continue;
                  for (const flipDist of [3.85, 4.4, 5.2]) {
                    const flippedVal = a[jogAxis] - dir * flipDist;
                    const nb: V3 = [a[0], a[1], z0 + flipDz]; nb[jogAxis] = flippedVal;
                    const nc: V3 = [lastPt[0], lastPt[1], z0 + flipDz]; nc[jogAxis] = flippedVal;
                    const oriented = simplifyRawPolyline(fromEnd ? [lastPt, nc, nb, a] : [a, nb, nc, lastPt]);
                    if (coreViol(oriented) === 0 && tryReplace(oriented, head, tail)) {
                      improved = true;
                      break flipLoop;
                    }
                  }
                }
                if (improved) break;
              }
              if (!strictFlatZ) continue;
              for (const dz of [-3.85, -4.4, -5.2, 3.85, 4.4]) {
                const newZ = z0 + dz;
                if (newZ < FLOOR_Z_MM - 0.01) continue;
                const movedC: V3 = [c[0], c[1], newZ];
                movedC[jogAxis] = a[jogAxis];
                const bodyMid = walk.slice(3, -1).map(pt => [pt[0], pt[1], newZ] as V3);
                const endPt = walk[walk.length - 1];
                const nextWalk: V3[] = [a, [a[0], a[1], newZ], movedC, ...bodyMid, [endPt[0], endPt[1], newZ], endPt];
                const oriented = simplifyRawPolyline(fromEnd ? [...nextWalk].reverse() : nextWalk);
                if (coreViol(oriented) === 0 && tryReplace(oriented, head, tail)) {
                  improved = true;
                  break;
                }
              }
            }
          }
        }
        if (improved) continue;

        // 1j. Short end jog followed by an obstacle right ahead on the same level: ramp directly from the end pin
        // to a point along segment (walk[2]..walk[3]), skipping both the short jog and its corner.
        for (const fromEnd of [false, true]) {
          if (improved) break;
          const walk = fromEnd ? [...core].reverse() : core;
          if (walk.length < 4 || isPinned(walk[1]) || isPinned(walk[2])) continue;
          const [tip, corner, next, after] = walk;
          if (dist3Mm(tip, corner) < 0.1 || dist3Mm(tip, corner) >= 3.6) continue;
          const nextRun = dist3Mm(next, after);
          if (nextRun < 8.0) continue;
          for (const rampMm of [5, 7, 9, 11, 14]) {
            if (rampMm > nextRun - 3.8) continue;
            const landing: V3 = [
              next[0] + ((after[0] - next[0]) / nextRun) * rampMm,
              next[1] + ((after[1] - next[1]) / nextRun) * rampMm,
              next[2] + ((after[2] - next[2]) / nextRun) * rampMm,
            ];
            const nextWalk: V3[] = [tip, landing, ...walk.slice(3)];
            const oriented = simplifyRawPolyline(fromEnd ? [...nextWalk].reverse() : nextWalk);
            if (coreViol(oriented) === 0 && tryReplace(oriented, head, tail)) {
              improved = true;
              break;
            }
          }
        }
        if (improved) continue;

        // 1k. Another polyline's endpoint lands mid-segment on `core` too close (< 3.95 mm) to an interior corner of `core`:
        // slide that branch's landing segment further along `core`'s segment away from the corner.
        for (let oi = 0; oi < paths.length && !improved; oi++) {
          if (oi === pIdx || paths[oi].length < 3) continue;
          const other = paths[oi];
          for (const atStart of [true, false]) {
            if (improved) break;
            const ep = atStart ? other[0] : other[other.length - 1];
            const adj = atStart ? other[1] : other[other.length - 2];
            for (let s = 0; s < core.length - 1 && !improved; s++) {
              const segLen = dist3Mm(core[s], core[s + 1]);
              if (segLen < 5.0) continue;
              const da = dist3Mm(core[s], ep), db = dist3Mm(ep, core[s + 1]);
              if (da <= POINT_EPS_MM || db <= POINT_EPS_MM || Math.abs(da + db - segLen) >= POINT_EPS_MM) continue;
              const tooCloseA = s > 0 && da < 3.95;
              const tooCloseB = s + 1 < core.length - 1 && db < 3.95;
              if (!tooCloseA && !tooCloseB) continue;
              const ux = (core[s + 1][0] - core[s][0]) / segLen;
              const uy = (core[s + 1][1] - core[s][1]) / segLen;
              const uz = (core[s + 1][2] - core[s][2]) / segLen;
              const shift = tooCloseA ? (4.1 - da) : -(4.1 - db);
              const newPos = da + shift;
              if (newPos < 1.2 || newPos > segLen - 1.2) continue;
              const sv: V3 = [ux * shift, uy * shift, uz * shift];
              const movedEp: V3 = [ep[0] + sv[0], ep[1] + sv[1], ep[2] + sv[2]];
              const movedAdj: V3 = [adj[0] + sv[0], adj[1] + sv[1], adj[2] + sv[2]];
              if (movedEp[2] < FLOOR_Z_MM - 0.01 || movedAdj[2] < FLOOR_Z_MM - 0.01) continue;
              const nextOther = simplifyRawPolyline(
                atStart ? [movedEp, movedAdj, ...other.slice(2)] : [...other.slice(0, -2), movedAdj, movedEp],
              );
              const candPaths = paths.map((p, idx) => (idx === oi ? nextOther : p));
              if (countBendViolations(nextOther, bendWireDiaMm) <= countBendViolations(other, bendWireDiaMm) && isCandidateClear(netIdx, candPaths)) {
                paths[oi] = nextOther;
                otherEps = polyEndpoints(pIdx);
                acceptNet(paths);
                improved = true;
              }
            }
          }
        }
        if (improved) continue;

        // 1l. Short horizontal end jog -> vertical step onto a pinned corner, blocked directly in front by another wire:
        // first try stepping diagonally sideways clear of the neighbouring pin, or else bridging past the blocking wire.
        for (const fromEnd of [false, true]) {
          if (improved) break;
          const walk = fromEnd ? [...core].reverse() : core;
          if (walk.length < 3 || isPinned(walk[1])) continue;
          const [tip, corner, next] = walk;
          const legMm = dist3Mm(tip, corner);
          if (legMm < 0.1 || legMm >= 3.6 || Math.abs(corner[2] - tip[2]) > 0.05) continue;
          const dz = next[2] - corner[2];
          if (Math.hypot(next[0] - corner[0], next[1] - corner[1]) > 0.05 || Math.abs(dz) < 3.0) continue;
          const ux = (corner[0] - tip[0]) / legMm, uy = (corner[1] - tip[1]) / legMm;
          const px = -uy, py = ux;
          const zSign = Math.sign(dz);
          sideLoop: for (const sideSign of [-1, 1]) {
            for (const fwd of [legMm + 0.35, legMm + 0.85]) {
              for (const side of [3.35, 3.65, 3.95, 4.05]) {
                const outPt: V3 = [tip[0] + ux * fwd + px * sideSign * side, tip[1] + uy * fwd + py * sideSign * side, tip[2]];
                const dropPt: V3 = [outPt[0], outPt[1], next[2]];
                // When this is a frame-touching ground tap (`[tip, corner, next, spinePt]`), also try sliding the spine landing point with `outPt`.
                if (
                  netIdx === frame.frameNetIndex &&
                  walk.length === 4 &&
                  !isPinned(next) &&
                  pointTouchesAnySegment(walk[3], frame.connectSegments, POINT_EPS_MM)
                ) {
                  const slidEnd: V3 = [
                    walk[3][0] + px * sideSign * side,
                    walk[3][1] + py * sideSign * side,
                    walk[3][2],
                  ];
                  if (pointTouchesAnySegment(slidEnd, frame.connectSegments, POINT_EPS_MM)) {
                    const directWalk: V3[] = [tip, outPt, dropPt, slidEnd];
                    const directOriented = simplifyRawPolyline(fromEnd ? [...directWalk].reverse() : directWalk);
                    if (coreViol(directOriented) === 0 && tryReplace(directOriented, head, tail)) {
                      improved = true;
                      break sideLoop;
                    }
                  }
                }
                const nextWalk: V3[] = [tip, outPt, dropPt, ...walk.slice(2)];
                const oriented = simplifyRawPolyline(fromEnd ? [...nextWalk].reverse() : nextWalk);
                if (coreViol(oriented) !== 0) continue;
                if (tryReplace(oriented, head, tail)) {
                  improved = true;
                  break sideLoop;
                }
                // If another polyline terminates mid-segment on the vertical drop [corner, next], carry its endpoint onto [outPt, dropPt].
                const onVerticalDrop = (pt: V3): boolean =>
                  segmentMinDist3(
                    pt[0], pt[1], pt[2], pt[0], pt[1], pt[2],
                    corner[0], corner[1], corner[2], next[0], next[1], next[2],
                  ) < POINT_EPS_MM &&
                  dist3Mm(pt, corner) > POINT_EPS_MM &&
                  dist3Mm(pt, next) > POINT_EPS_MM;
                if (!otherEps.some(onVerticalDrop)) continue;
                const assembled = [...head, ...oriented, ...tail];
                if (assembled.some(pt => pt[2] < FLOOR_Z_MM - 0.01)) continue;
                let branchBendsOk = true;
                const candPaths = paths.map((other, idx) => {
                  if (idx === pIdx) return assembled;
                  if (other.length < 2) return other;
                  const nextFirst = onVerticalDrop(other[0]) ? ([outPt[0], outPt[1], other[0][2]] as V3) : other[0];
                  const nextLast = onVerticalDrop(other[other.length - 1])
                    ? ([outPt[0], outPt[1], other[other.length - 1][2]] as V3)
                    : other[other.length - 1];
                  if (nextFirst === other[0] && nextLast === other[other.length - 1]) return other;
                  const updated = simplifyRawPolyline([nextFirst, ...other.slice(1, -1), nextLast]);
                  if (countBendViolations(updated, bendWireDiaMm) > countBendViolations(other, bendWireDiaMm)) {
                    branchBendsOk = false;
                  }
                  return updated;
                });
                if (branchBendsOk && isCandidateClear(netIdx, candPaths)) {
                  for (let i = 0; i < paths.length; i++) paths[i] = candPaths[i];
                  poly = paths[pIdx];
                  otherEps = polyEndpoints(pIdx);
                  acceptNet(paths);
                  improved = true;
                  break sideLoop;
                }
              }
            }
          }
          if (improved) break;
          bridgeLoop: for (const reach of [6.0, 7.3, 8.5]) {
            for (const zExtra of [0.6, 0, 1.2, 2.0]) {
              const outPt: V3 = [tip[0] + ux * reach, tip[1] + uy * reach, tip[2]];
              const dropZ = next[2] + zSign * zExtra;
              if (dropZ < FLOOR_Z_MM - 0.01) continue;
              const dropPt: V3 = [outPt[0], outPt[1], dropZ];
              const nextWalk: V3[] = [tip, outPt, dropPt, ...walk.slice(2)];
              const oriented = simplifyRawPolyline(fromEnd ? [...nextWalk].reverse() : nextWalk);
              if (coreViol(oriented) === 0 && tryReplace(oriented, head, tail)) {
                improved = true;
                break bridgeLoop;
              }
            }
          }
        }
        if (improved) continue;

        // 1i. Pinned shared T-joint right after an end pin that still causes bend violations (e.g. angled hairpin from Pass 0):
        // re-place the T-joint cleanly along a cardinal axis from the end pin, shifting the next unpinned corner with it.
        for (const fromEnd of [false, true]) {
          if (improved) break;
          const walk = fromEnd ? [...core].reverse() : core;
          if (walk.length < 4 || !isPinned(walk[1]) || isPinned(walk[2])) continue;
          const [a, jPt, adj] = walk;
          if (dist3Mm(a, jPt) > 5.0) continue;
          const touchingOther = paths.some((other, oi) =>
            oi !== pIdx && other.length >= 2 && (dist3Mm(other[0], jPt) < POINT_EPS_MM || dist3Mm(other[other.length - 1], jPt) < POINT_EPS_MM),
          );
          if (!touchingOther) continue;
          const oldNetV = paths.reduce((s, p) => s + countBendViolations(p, bendWireDiaMm), 0);
          const cardDirs: [number, number][] = [[0, 1], [0, -1], [1, 0], [-1, 0]];
          outer1i: for (const [dx, dy] of cardDirs) {
            for (const dz of [0, -1.0, -1.5, 1.0]) {
              for (const len of [3.85, 4.35]) {
                const movedJ: V3 = [a[0] + dx * len, a[1] + dy * len, a[2] + dz];
                if (movedJ[2] < FLOOR_Z_MM - 0.01) continue;
                const movedAdj: V3 = [movedJ[0], movedJ[1], adj[2]];
                const walkVariants: V3[][] = [
                  [a, movedJ, movedAdj, ...walk.slice(3)],
                  [a, movedJ, ...walk.slice(3)],
                ];
                for (const nextWalk of walkVariants) {
                  const orientedCore = simplifyRawPolyline(fromEnd ? [...nextWalk].reverse() : nextWalk);
                  const assembled = [...head, ...orientedCore, ...tail];
                  const candPaths = paths.map((p, idx) => {
                    if (idx === pIdx) return assembled;
                    return simplifyRawPolyline(p.map(pt => (dist3Mm(pt, jPt) < POINT_EPS_MM ? movedJ : pt)));
                  });
                  const newNetViolations = candPaths.reduce((sum, item) => sum + countBendViolations(item, bendWireDiaMm), 0);
                  if (
                    preservesOtherTJoints(paths, candPaths, jPt) &&
                    newNetViolations < oldNetV &&
                    countBendViolations(orientedCore, bendWireDiaMm) === 0 &&
                    isCandidateClear(netIdx, candPaths)
                  ) {
                    for (let i = 0; i < paths.length; i++) paths[i] = candPaths[i];
                    poly = paths[pIdx];
                    otherEps = polyEndpoints(pIdx);
                    acceptNet(paths);
                    improved = true;
                    break outer1i;
                  }
                }
              }
            }
          }
        }
        if (!improved) break;
      }
    }

    // Pass 2: short (< 10 mm) rigid-pin ground tap to a frame segment -> extend straight down to floor, or angle along the frame to >= 10.2 mm.
    if (netIdx === frame.frameNetIndex && frame.connectSegments.length > 0) {
      for (let pIdx = 0; pIdx < paths.length; pIdx++) {
        const poly = paths[pIdx];
        if (poly.length < 2) continue;
        const totalLen = polylineLengthMm(poly);
        const isShortStemWithTinyJog =
          isKinetic &&
          poly.length === 3 &&
          totalLen < 13.5 &&
          Math.min(dist3Mm(poly[0], poly[1]), dist3Mm(poly[1], poly[2])) < 3.0 &&
          Math.max(dist3Mm(poly[0], poly[1]), dist3Mm(poly[1], poly[2])) < MIN_PIECE_MM;
        const hasResidualBendViol = isKinetic && countBendViolations(poly, bendWireDiaMm) > 0;
        if (totalLen >= MIN_PIECE_MM && !isShortStemWithTinyJog && !hasResidualBendViol) continue;

        const first = poly[0], last = poly[poly.length - 1];
        const startPin = curPins.find(pin => dist3Mm(pin.tip, first) < 0.03);
        const endPin = curPins.find(pin => dist3Mm(pin.tip, last) < 0.03);

        // Skip bendable-leg parts: their own leg reaches the frame without a brass piece.
        if ((startPin && isBendablePin(startPin.partType, startPin.pinName)) || (endPin && isBendablePin(endPin.partType, endPin.pinName))) {
          continue;
        }

        let fixed = false;
        const hasStraightSpine = frame.params?.style === 'minimal' || frame.params?.style === 'lighthouse';
        if (hasStraightSpine && isShortStemWithTinyJog) {
          const pin = startPin ?? endPin;
          const joint = startPin ? last : first;
          const elbow = poly[1];
          const horizJog = dist3Mm(elbow, joint);
          const verticalSpan = pin ? pin.tip[2] - joint[2] : 0;
          if (
            pin &&
            pointTouchesAnySegment(joint, frame.connectSegments, POINT_EPS_MM) &&
            horizJog > 0.05 &&
            horizJog < 3.0 &&
            Math.hypot(pin.tip[0] - elbow[0], pin.tip[1] - elbow[1]) < 0.05 &&
            verticalSpan > 1.0 &&
            pin.tip[2] - FLOOR_Z_MM >= MIN_PIECE_MM
          ) {
            // Extend straight from the pin tip through the spine joint down to the table, keeping any mid-segment T-joint on the line.
            const slopeX = (joint[0] - pin.tip[0]) / verticalSpan;
            const slopeY = (joint[1] - pin.tip[1]) / verticalSpan;
            const pointAtZ = (z: number): V3 => [
              pin.tip[0] + slopeX * (pin.tip[2] - z),
              pin.tip[1] + slopeY * (pin.tip[2] - z),
              z,
            ];
            const foot = pointAtZ(FLOOR_Z_MM);
            const straightLine: V3[] = [pin.tip, joint, foot];
            const candidatePaths = paths.map((other, idx) => {
              if (idx === pIdx) return simplifyRawPolyline(straightLine);
              if (other.length < 2) return other;
              const remapEndpoint = (endpoint: V3): V3 => {
                const onStem =
                  segmentMinDist3(
                    endpoint[0], endpoint[1], endpoint[2], endpoint[0], endpoint[1], endpoint[2],
                    pin.tip[0], pin.tip[1], pin.tip[2], elbow[0], elbow[1], elbow[2],
                  ) < POINT_EPS_MM;
                return onStem ? pointAtZ(endpoint[2]) : endpoint;
              };
              const nextFirst = remapEndpoint(other[0]);
              const nextLast = remapEndpoint(other[other.length - 1]);
              if (nextFirst === other[0] && nextLast === other[other.length - 1]) return other;
              return simplifyRawPolyline([nextFirst, ...other.slice(1, -1), nextLast]);
            });
            if (isCandidateClear(netIdx, candidatePaths)) {
              for (let i = 0; i < paths.length; i++) paths[i] = candidatePaths[i];
              acceptNet(paths);
              fixed = true;
            }
          }
        }
        if (hasStraightSpine && !fixed) {
          const extendEnd = (atTail: boolean): boolean => {
            const joint = atTail ? poly[poly.length - 1] : poly[0];
            const prev = atTail ? poly[poly.length - 2] : poly[1];
            if (!pointTouchesAnySegment(joint, frame.connectSegments, POINT_EPS_MM)) return false;
            if (joint[2] <= FLOOR_Z_MM + 0.5) return false;
            const dz = joint[2] - prev[2];
            const segLen = dist3Mm(prev, joint);
            if (segLen < 0.1 || dz / segLen > -0.3) return false;

            const foot: V3 = [joint[0], joint[1], FLOOR_Z_MM];
            const cand = atTail ? [...poly, foot] : [foot, ...poly];
            if (polylineLengthMm(cand) < MIN_PIECE_MM) return false;
            const simplified = simplifyRawPolyline(cand);
            if (countBendViolations(simplified, bendWireDiaMm) > countBendViolations(poly, bendWireDiaMm)) return false;
            const candidatePaths = paths.map((p, i) => (i === pIdx ? simplified : p));
            if (!isCandidateClear(netIdx, candidatePaths)) return false;
            paths[pIdx] = simplified;
            acceptNet(paths);
            return true;
          };
          fixed = extendEnd(true) || extendEnd(false);
        }

        // Pass 2c: short L-shaped drop to spine (`pin -> (px,py,spineZ) -> (px,spineY,spineZ)` where horizontal jog < 3 mm):
        // exit straight down 3.8 mm clear of board, ramp gently to spine, and continue straight down to floor.
        if (!fixed && hasStraightSpine && poly.length === 3) {
          const pin = startPin ?? endPin;
          const jointAtTail = Boolean(startPin);
          const joint = jointAtTail ? last : first;
          const elbow = poly[1];
          const horizJog = dist3Mm(elbow, joint);
          if (pin && pointTouchesAnySegment(joint, frame.connectSegments, POINT_EPS_MM) && horizJog > 0.05 && horizJog < 3.2 && pin.tip[2] - joint[2] >= 5.0) {
            const clearZ = pin.tip[2] - 3.8;
            if (clearZ > joint[2] + 2.5) {
              const mid: V3 = [pin.tip[0], pin.tip[1], clearZ];
              const foot: V3 = [joint[0], joint[1], FLOOR_Z_MM];
              const seq: V3[] = [pin.tip, mid, joint, foot];
              const cand = jointAtTail ? seq : [...seq].reverse();
              if (polylineLengthMm(cand) >= MIN_PIECE_MM && countBendViolations(cand, bendWireDiaMm) === 0) {
                const candidatePaths = paths.map((p, i) => (i === pIdx ? cand : p));
                if (isCandidateClear(netIdx, candidatePaths)) {
                  paths[pIdx] = cand;
                  acceptNet(paths);
                  fixed = true;
                }
              }
            }
          }
        }

        // Pass 2b: if still < 10.2 mm (e.g. pin at z=-3.3 or -5.0 above spine at -8.5), try a straight diagonal strut >= 10.5 mm onto the frame.
        if (!fixed) {
          const pin = startPin ?? endPin;
          const jointAtTail = Boolean(startPin);
          const joint = jointAtTail ? last : first;
          if (pin && pointTouchesAnySegment(joint, frame.connectSegments, POINT_EPS_MM)) {
            const [segA, segB] = frame.connectSegments.find(([a, b]) =>
              segmentMinDist3(joint[0], joint[1], joint[2], joint[0], joint[1], joint[2], a[0], a[1], a[2], b[0], b[1], b[2]) <= POINT_EPS_MM,
            ) ?? frame.connectSegments[0];
            const tryTarget = (target: V3): boolean => {
              if (dist3Mm(pin.tip, target) < MIN_PIECE_MM) return false;
              const cand: V3[] = jointAtTail ? [pin.tip, target] : [target, pin.tip];
              const candidatePaths = paths.map((p, i) => (i === pIdx ? cand : p));
              if (!isCandidateClear(netIdx, candidatePaths)) return false;
              paths[pIdx] = cand;
              acceptNet(paths);
              return true;
            };
            const sdx = segB[0] - segA[0], sdy = segB[1] - segA[1], sdz = segB[2] - segA[2];
            const sLen = Math.hypot(sdx, sdy, sdz);
            if (sLen > 1) {
              const ux = sdx / sLen, uy = sdy / sLen, uz = sdz / sLen;
              const t0 = ((joint[0] - segA[0]) * ux + (joint[1] - segA[1]) * uy + (joint[2] - segA[2]) * uz);
              for (const shift of [9.5, -9.5, 11.5, -11.5, 8.0, -8.0, 14.0, -14.0]) {
                const t = t0 + shift;
                if (t < 1.0 || t > sLen - 1.0) continue;
                if (tryTarget([segA[0] + ux * t, segA[1] + uy * t, segA[2] + uz * t])) {
                  fixed = true;
                  break;
                }
              }
            }
            // If the spine itself is flanked by opposite-supply wires, try a straight >= 10.5 mm strut onto any nearby frame segment.
            if (!fixed) {
              const candidates: { pt: V3; d: number }[] = [];
              for (const fPoly of frame.rawPaths) {
                for (let fi = 0; fi < fPoly.length - 1; fi++) {
                  const a = fPoly[fi], b = fPoly[fi + 1];
                  const fLen = dist3Mm(a, b);
                  if (fLen < 4.0) continue;
                  for (let step = 1; step <= 7; step++) {
                    const f = step / 8;
                    const pt: V3 = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
                    const d = dist3Mm(pin.tip, pt);
                    if (d >= MIN_PIECE_MM && d <= 22.0) candidates.push({ pt, d });
                  }
                }
              }
              candidates.sort((u, v) => u.d - v.d);
              for (const { pt } of candidates) {
                if (tryTarget(pt)) { fixed = true; break; }
              }
            }
          }
        }
      }
    }

    // Pass 3: absorb short (< 10 mm) T-stub polylines connecting a rigid pin to another polyline of the same net
    // by detouring the parent polyline continuously through that pin (eliminates 2–4 mm chip stubs!).
    for (let bIdx = paths.length - 1; bIdx >= 0; bIdx--) {
      const stub = paths[bIdx];
      if (stub.length < 2 || polylineLengthMm(stub) >= MIN_PIECE_MM) continue;
      const firstPin = curPins.find(pin => dist3Mm(pin.tip, stub[0]) < 0.03);
      const lastPin = curPins.find(pin => dist3Mm(pin.tip, stub[stub.length - 1]) < 0.03);
      if (Boolean(firstPin) === Boolean(lastPin)) continue; // need exactly one pin end and one T-joint end
      const pin = (firstPin ?? lastPin)!;
      if (isBendablePin(pin.partType, pin.pinName)) continue;
      const tJoint = firstPin ? stub[stub.length - 1] : stub[0];

      // Find parent polyline containing tJoint as an interior vertex or on an interior segment.
      let absorbed = false;
      for (let aIdx = 0; aIdx < paths.length && !absorbed; aIdx++) {
        if (aIdx === bIdx) continue;
        const parent = paths[aIdx];
        if (parent.length < 2) continue;
        // Case 3a: tJoint matches an interior vertex k of parent -> replace vertex k with pin.tip.
        for (let k = 1; k < parent.length - 1 && !absorbed; k++) {
          if (dist3Mm(parent[k], tJoint) > POINT_EPS_MM) continue;
          const nextParent = simplifyRawPolyline([...parent.slice(0, k), pin.tip, ...parent.slice(k + 1)]);
          if (countBendViolations(nextParent, bendWireDiaMm) > countBendViolations(parent, bendWireDiaMm)) continue;
          const candPaths = paths.filter((_, i) => i !== bIdx).map((p, idx) => (idx === (aIdx > bIdx ? aIdx - 1 : aIdx) ? nextParent : p));
          if (isCandidateClear(netIdx, candPaths)) {
            paths.splice(bIdx, 1);
            paths[aIdx > bIdx ? aIdx - 1 : aIdx] = nextParent;
            acceptNet(paths);
            absorbed = true;
          }
        }
        // Case 3b: tJoint sits on segment k..k+1 of parent -> detour k -> pin.tip -> k+1.
        for (let k = 0; k < parent.length - 1 && !absorbed; k++) {
          const d = segmentMinDist3(
            tJoint[0], tJoint[1], tJoint[2], tJoint[0], tJoint[1], tJoint[2],
            parent[k][0], parent[k][1], parent[k][2], parent[k + 1][0], parent[k + 1][1], parent[k + 1][2],
          );
          if (d > POINT_EPS_MM) continue;
          const nextParent = simplifyRawPolyline([...parent.slice(0, k + 1), pin.tip, ...parent.slice(k + 1)]);
          if (countBendViolations(nextParent, bendWireDiaMm) > countBendViolations(parent, bendWireDiaMm)) continue;
          const candPaths = paths.filter((_, i) => i !== bIdx).map((p, idx) => (idx === (aIdx > bIdx ? aIdx - 1 : aIdx) ? nextParent : p));
          if (isCandidateClear(netIdx, candPaths)) {
            paths.splice(bIdx, 1);
            paths[aIdx > bIdx ? aIdx - 1 : aIdx] = nextParent;
            acceptNet(paths);
            absorbed = true;
          }
        }
      }
    }
  }
  }
  return { safetyExpired, checksUsed };
}
