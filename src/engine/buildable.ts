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
};

function pointTouchesAnySegment(pt: V3, segs: [V3, V3][], tolMm: number): boolean {
  for (const [a, b] of segs) {
    if (segmentMinDist3(pt[0], pt[1], pt[2], pt[0], pt[1], pt[2], a[0], a[1], a[2], b[0], b[1], b[2]) <= tolMm) {
      return true;
    }
  }
  return false;
}

/**
 * Post-route buildability pass:
 * 1. Collapses tiny jogs (< 3 mm) and close bends (< 3 mm apart / from ends) via clearance-verified shortcuts & ramps.
 * 2. Extends short (< 10 mm) rigid-pin ground taps cleanly through the minimal spine straight down to the floor.
 */
export function cleanBuildablePaths(input: CleanPathsInput): { safetyExpired: boolean; checksUsed: number } {
  const { chosenRawPaths, netPinsList, frame, wireDiaMm, onAccept, maxChecks, safetyDeadlineMs } = input;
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

  for (let netIdx = 0; netIdx < chosenRawPaths.length; netIdx++) {
    if (budgetExhausted()) break;
    const paths = chosenRawPaths[netIdx];
    const curPins = netPinsList[netIdx];
    if (paths.length === 0) continue;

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
        if (!pin || isBendablePin(pin.partType, pin.pinName)) continue;

        const touching = paths.some((other, oIdx) =>
          oIdx !== pIdx && other.length >= 2 && (dist3Mm(other[0], jPt) < POINT_EPS_MM || dist3Mm(other[other.length - 1], jPt) < POINT_EPS_MM),
        );
        if (!touching) continue;

        const candPaths = paths.map((p, idx) => {
          if (idx === pIdx) {
            return simplifyRawPolyline(atStart ? [pinPt, ...p.slice(2)] : [...p.slice(0, -2), pinPt]);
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
        if (newViol <= oldViol && isCandidateClear(netIdx, candPaths)) {
          for (let i = 0; i < paths.length; i++) paths[i] = candPaths[i];
          onAccept(netIdx, paths);
          continue;
        }

        if (stubLen < 3.6) {
          const ux = (jPt[0] - pinPt[0]) / stubLen, uy = (jPt[1] - pinPt[1]) / stubLen, uz = (jPt[2] - pinPt[2]) / stubLen;
          const anglesDeg = [0, 30, -30, 45, -45];
          let slid = false;
          for (const deg of anglesDeg) {
            if (slid) break;
            const rad = (deg * Math.PI) / 180, c = Math.cos(rad), s = Math.sin(rad);
            const rx = ux * c - uy * s, ry = ux * s + uy * c;
            for (const targetLen of [3.75, 4.1]) {
              const movedJ: V3 = [pinPt[0] + rx * targetLen, pinPt[1] + ry * targetLen, pinPt[2] + uz * targetLen];
              const slidePaths = paths.map(p =>
                simplifyRawPolyline(p.map(pt => (dist3Mm(pt, jPt) < POINT_EPS_MM ? movedJ : pt))),
              );
              const slideViol = slidePaths.reduce((sum, p) => sum + countBendViolations(p, bendWireDiaMm), 0);
              if (slideViol <= oldViol && isCandidateClear(netIdx, slidePaths)) {
                for (let i = 0; i < paths.length; i++) paths[i] = slidePaths[i];
                onAccept(netIdx, paths);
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

      const otherEps = polyEndpoints(pIdx);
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
        onAccept(netIdx, paths);
        return true;
      };

      for (let iter = 0; iter < 12; iter++) {
        if (budgetExhausted()) break;
        const { head, core, tail } = sliceCore(poly);
        const curViol = countBendViolations(core, bendWireDiaMm);
        if (curViol === 0) break;

        let improved = false;

        // 1a-pre. Lift/lower any flat Z-plateau (k..m at constant Z) whose entry or exit vertical leg is < 3.65 mm.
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
          if (legIn >= 3.65 && legOut >= 3.65) continue;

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
            const needMin = Math.max(entryVertical ? 3.65 - legIn : 0, exitVertical ? 3.65 - legOut : 0, 0.2);
            candidateZs.push(
              zPlane + zDir * need,
              zPlane + zDir * needMin,
              zPlane + zDir * (need + 0.5),
              zPlane + zDir * (need + 1.2),
              zPlane + zDir * (need + 2.4),
            );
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
              const v = countBendViolations(cand, bendWireDiaMm);
              if ((requireZero ? v === 0 : v < curViol) && tryReplace(cand, head, tail)) {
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
              if (countBendViolations(cand, bendWireDiaMm) === 0 && tryReplace(cand, head, tail)) {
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
                if (countBendViolations(cand, bendWireDiaMm) < curViol && tryReplace(cand, head, tail)) {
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
        let bestCore: V3[] | null = null;
        let bestViol = curViol;
        let bestLen = polylineLengthMm(core);

        for (let k = 1; k < core.length - 1; k++) {
          if (isCorePinned(core, k)) continue;
          const cand = [...core.slice(0, k), ...core.slice(k + 1)];
          const v = countBendViolations(cand, bendWireDiaMm);
          const l = polylineLengthMm(cand);
          if (v < bestViol || (v === bestViol && l < bestLen - 0.1)) {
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
                  return da >= 3.0 && db >= 3.0 && Math.abs(da + db - abLen) < 0.05;
                });
                if (!onAdj) continue;
                const candTj = [...core.slice(0, k), tj, ...core.slice(k + 1)];
                const vTj = countBendViolations(candTj, bendWireDiaMm);
                const lTj = polylineLengthMm(candTj);
                if (vTj < bestViol || (vTj === bestViol && lTj < bestLen - 0.1)) {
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
        if (bestCore && bestViol < curViol) {
          tryReplace(bestCore, head, tail);
          improved = true;
          continue;
        }

        // 1b. Try skipping two consecutive unpinned interior vertices (collapses 3-segment U-jog or Z-jog).
        for (let k = 1; k < core.length - 2 && !improved; k++) {
          if (isCorePinned(core, k) || isCorePinned(core, k + 1)) continue;
          const cand = [...core.slice(0, k), ...core.slice(k + 2)];
          if (countBendViolations(cand, bendWireDiaMm) < curViol && tryReplace(cand, head, tail)) {
            improved = true;
          }
        }
        if (improved) continue;

        // 1c. Try pushing a 2-vertex hop (k, k+1) outward along its leg direction so both legs reach >= 3.7 mm.
        for (let k = 1; k < core.length - 2 && !improved; k++) {
          if (isCorePinned(core, k) || isCorePinned(core, k + 1)) continue;
          const prev = core[k - 1], a = core[k], b = core[k + 1], next = core[k + 2];
          const leg1 = dist3Mm(prev, a), leg2 = dist3Mm(b, next);
          if (leg1 >= 3.6 && leg2 >= 3.6) continue;
          const d1: V3 = [a[0] - prev[0], a[1] - prev[1], a[2] - prev[2]];
          const d2: V3 = [b[0] - next[0], b[1] - next[1], b[2] - next[2]];
          const l1 = Math.hypot(d1[0], d1[1], d1[2]), l2 = Math.hypot(d2[0], d2[1], d2[2]);
          if (l1 < 0.1 || l2 < 0.1) continue;
          // Check same outward direction (a U-hop)
          const u1: V3 = [d1[0] / l1, d1[1] / l1, d1[2] / l1];
          const u2: V3 = [d2[0] / l2, d2[1] / l2, d2[2] / l2];
          if (u1[0] * u2[0] + u1[1] * u2[1] + u1[2] * u2[2] < 0.9) continue;
          const need = Math.max(3.75 - leg1, 3.75 - leg2, 1.5);
          for (const extra of [need, need + 1.0, need + 2.0]) {
            const na: V3 = [a[0] + u1[0] * extra, a[1] + u1[1] * extra, a[2] + u1[2] * extra];
            const nb: V3 = [b[0] + u1[0] * extra, b[1] + u1[1] * extra, b[2] + u1[2] * extra];
            const cand = [...core.slice(0, k), na, nb, ...core.slice(k + 2)];
            if (countBendViolations(cand, bendWireDiaMm) < curViol && tryReplace(cand, head, tail)) {
              improved = true;
              break;
            }
          }
        }
        if (improved) continue;

        // 1d. Try sliding a single corner k to lengthen a short end segment (< 3.5 mm) along its incoming axis.
        for (let k = 1; k < core.length - 1 && !improved; k++) {
          if (isCorePinned(core, k)) continue;
          const prev = core[k - 1], curr = core[k], next = core[k + 1];
          const lenBefore = dist3Mm(prev, curr), lenAfter = dist3Mm(curr, next);
          if (k === 1 && lenBefore < 3.6 && lenBefore > 0.1) {
            const ux = (curr[0] - prev[0]) / lenBefore, uy = (curr[1] - prev[1]) / lenBefore, uz = (curr[2] - prev[2]) / lenBefore;
            const shift = 3.75 - lenBefore;
            const moved: V3 = [curr[0] + ux * shift, curr[1] + uy * shift, curr[2] + uz * shift];
            const cand = [...core.slice(0, k), moved, ...core.slice(k + 1)];
            if (countBendViolations(cand, bendWireDiaMm) < curViol && tryReplace(cand, head, tail)) {
              improved = true;
              break;
            }
          }
          if (k === core.length - 2 && lenAfter < 3.6 && lenAfter > 0.1) {
            const ux = (curr[0] - next[0]) / lenAfter, uy = (curr[1] - next[1]) / lenAfter, uz = (curr[2] - next[2]) / lenAfter;
            const shift = 3.75 - lenAfter;
            const moved: V3 = [curr[0] + ux * shift, curr[1] + uy * shift, curr[2] + uz * shift];
            const cand = [...core.slice(0, k), moved, ...core.slice(k + 1)];
            if (countBendViolations(cand, bendWireDiaMm) < curViol && tryReplace(cand, head, tail)) {
              improved = true;
              break;
            }
          }
        }
        if (improved) continue;

        // 1e. Short first or last leg that cannot be lengthened as it is: go straight out far enough, then ramp back to the wire's own level.
        for (const fromEnd of [false, true]) {
          const walk = fromEnd ? [...core].reverse() : core;
          if (walk.length < 3 || isPinned(walk[1])) continue;
          const [tip, corner, next] = walk;
          const legMm = dist3Mm(tip, corner), runMm = dist3Mm(corner, next);
          if (legMm < 0.1 || legMm >= 3.6) continue;
          const outAt = (straightMm: number) => tip.map((v, k) => v + ((corner[k] - v) / legMm) * straightMm) as V3;
          const pointAlong = (from: V3, to: V3, mm: number) => from.map((v, k) => v + ((to[k] - v) / dist3Mm(from, to)) * mm) as V3;
          const tries: V3[][] = [];
          for (const straightMm of [3.75, 3.3, 4.5]) {
            for (const rampMm of [4, 7, 11]) {
              if (rampMm <= runMm - 3.6) tries.push([tip, outAt(straightMm), pointAlong(corner, next, rampMm), ...walk.slice(2)]);
              // A short run before the next corner: ramp across that corner instead.
              if (walk.length > 3 && !isPinned(next) && rampMm <= dist3Mm(next, walk[3]) - 3.6) tries.push([tip, outAt(straightMm), pointAlong(next, walk[3], rampMm), ...walk.slice(3)]);
            }
          }
          for (const cand of tries) {
            if (countBendViolations(cand, bendWireDiaMm) < curViol && tryReplace(fromEnd ? cand.reverse() : cand, head, tail)) {
              improved = true;
              break;
            }
          }
          if (improved) break;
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
        if (totalLen >= MIN_PIECE_MM) continue;

        const first = poly[0], last = poly[poly.length - 1];
        const startPin = curPins.find(pin => dist3Mm(pin.tip, first) < 0.03);
        const endPin = curPins.find(pin => dist3Mm(pin.tip, last) < 0.03);

        // Skip bendable-leg parts: their own leg reaches the frame without a brass piece.
        if ((startPin && isBendablePin(startPin.partType, startPin.pinName)) || (endPin && isBendablePin(endPin.partType, endPin.pinName))) {
          continue;
        }

        let fixed = false;
        if (frame.params?.style === 'minimal') {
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
            onAccept(netIdx, paths);
            return true;
          };
          fixed = extendEnd(true) || extendEnd(false);
        }

        // Pass 2c: short L-shaped drop to spine (`pin -> (px,py,spineZ) -> (px,spineY,spineZ)` where horizontal jog < 3 mm):
        // exit straight down 3.8 mm clear of board, ramp gently to spine, and continue straight down to floor.
        if (!fixed && frame.params?.style === 'minimal' && poly.length === 3) {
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
                  onAccept(netIdx, paths);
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
            const sdx = segB[0] - segA[0], sdy = segB[1] - segA[1], sdz = segB[2] - segA[2];
            const sLen = Math.hypot(sdx, sdy, sdz);
            if (sLen > 1) {
              const ux = sdx / sLen, uy = sdy / sLen, uz = sdz / sLen;
              const t0 = ((joint[0] - segA[0]) * ux + (joint[1] - segA[1]) * uy + (joint[2] - segA[2]) * uz);
              for (const shift of [9.5, -9.5, 11.5, -11.5, 8.0, -8.0, 14.0, -14.0]) {
                const t = t0 + shift;
                if (t < 1.0 || t > sLen - 1.0) continue;
                const target: V3 = [segA[0] + ux * t, segA[1] + uy * t, segA[2] + uz * t];
                if (dist3Mm(pin.tip, target) < MIN_PIECE_MM) continue;
                const cand: V3[] = jointAtTail ? [pin.tip, target] : [target, pin.tip];
                const candidatePaths = paths.map((p, i) => (i === pIdx ? cand : p));
                if (isCandidateClear(netIdx, candidatePaths)) {
                  paths[pIdx] = cand;
                  onAccept(netIdx, paths);
                  fixed = true;
                  break;
                }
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
            onAccept(netIdx, paths);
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
            onAccept(netIdx, paths);
            absorbed = true;
          }
        }
      }
    }
  }
  return { safetyExpired, checksUsed };
}
