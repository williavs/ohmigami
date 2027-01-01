// Live wire-ifier: turns a raw 2D stroke or tapped corners into hand-bendable brass wire or a 19/38 mm light stick.
// Reuses bend rules from src/guide/bends.ts and src/guide/build-rules.ts. Designed to run well under 16 ms per stroke.
import {
  INSIDE_BEND_RADIUS_MM,
  centrelineRadius,
  shapeOf,
  tangentLength,
  turnAngle,
} from '../guide/bends.ts';
import {
  MIN_BEND_SPACING_MM,
  MIN_JOG_MM,
  MIN_PIECE_MM,
} from '../guide/build-rules.ts';
import type { V3 } from '../types.ts';
import {
  DEFAULT_WIRE_DIAMETER_MM,
  LIGHT_STICK_LENGTHS_MM,
  nearestLightStickLengthMm,
  type DrawPath,
  type LightStickLengthMm,
  type PathKind,
  type Point2,
} from './format.ts';

export { LIGHT_STICK_LENGTHS_MM };
const ANGLE_STEP_DEG = 15;
const ANGLE_SNAP_WINDOW_DEG = 6.0;
const POINT_SNAP_MM = 4.5;
const LINE_SNAP_MM = 3.5;
const CLOSE_SNAP_MM = 6.5;
const MAX_BEND_ANGLE_DEG = 155;
const MAX_SCULPTURE_SPAN_MM = 1200;
const RULE_TOL_MM = 0.05;

export type WireifyInput = {
  rawPoints: readonly Point2[];
  kind: PathKind;
  mode: 'freehand' | 'points';
  existingPaths?: readonly DrawPath[];
  wireDiameterMm?: number;
  id?: string;
  closedHint?: boolean;
};

export type WireifyResult = {
  ok: boolean;
  path: DrawPath;
  reason?: string;
  cutLengthMm: number;
  bendCount: number;
  /** Segment indices (0-based) responsible for any buildability failure, so the paper highlights them in red. */
  badSegments: number[];
};

const dist2 = (a: Point2, b: Point2): number => Math.hypot(b[0] - a[0], b[1] - a[1]);
const round2 = (value: number): number => Math.round(value * 100) / 100;
const toV3 = (point: Point2): V3 => [point[0], point[1], 0];

function pointToSegment2D(point: Point2, a: Point2, b: Point2): { closest: Point2; distance: number; t: number } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return { closest: [a[0], a[1]], distance: dist2(point, a), t: 0 };
  const t = Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / lenSq));
  const closest: Point2 = [a[0] + dx * t, a[1] + dy * t];
  return { closest, distance: dist2(point, closest), t };
}

function boundingSpan(points: readonly Point2[]): { width: number; height: number; diagonal: number } {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const width = maxX - minX;
  const height = maxY - minY;
  return { width, height, diagonal: Math.hypot(width, height) };
}

/** Dedupes consecutive nearly-identical samples and drops non-finite points. */
function cleanRaw(raw: readonly Point2[]): Point2[] {
  const out: Point2[] = [];
  for (const pt of raw) {
    if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
    if (!out.length || dist2(out[out.length - 1], pt) >= 0.25) {
      out.push([pt[0], pt[1]]);
    }
  }
  return out;
}

/** Gentle Gaussian smoothing that removes hand wobble without collapsing corners. */
function smoothFreehand(points: readonly Point2[], passes = 2): Point2[] {
  if (points.length <= 2) return points.map(p => [p[0], p[1]]);
  let current = points.map(p => [p[0], p[1]] as Point2);
  for (let pass = 0; pass < passes; pass++) {
    const next: Point2[] = [current[0]];
    for (let i = 1; i < current.length - 1; i++) {
      next.push([
        current[i - 1][0] * 0.25 + current[i][0] * 0.5 + current[i + 1][0] * 0.25,
        current[i - 1][1] * 0.25 + current[i][1] * 0.5 + current[i + 1][1] * 0.25,
      ]);
    }
    next.push(current[current.length - 1]);
    current = next;
  }
  return current;
}

/** Ramer-Douglas-Peucker simplification into calm straight runs. */
function rdp(points: readonly Point2[], tolerance: number): Point2[] {
  if (points.length <= 2) return points.map(p => [p[0], p[1]]);
  const stack: [number, number][] = [[0, points.length - 1]];
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  while (stack.length) {
    const [start, end] = stack.pop()!;
    let worstDist = -1;
    let worstIdx = -1;
    for (let i = start + 1; i < end; i++) {
      const d = pointToSegment2D(points[i], points[start], points[end]).distance;
      if (d > worstDist) {
        worstDist = d;
        worstIdx = i;
      }
    }
    if (worstDist > tolerance && worstIdx > start) {
      keep[worstIdx] = 1;
      stack.push([start, worstIdx], [worstIdx, end]);
    }
  }
  const result: Point2[] = [];
  for (let i = 0; i < points.length; i++) if (keep[i]) result.push([points[i][0], points[i][1]]);
  return result;
}

/** Snaps a point to the nearest corner or wire segment in existingPaths. */
export function snapPointToPaths(point: Point2, existingPaths: readonly DrawPath[] = []): { point: Point2; snapped: boolean } {
  let bestPoint: Point2 = [point[0], point[1]];
  let bestDist = POINT_SNAP_MM;
  let snapped = false;

  for (const path of existingPaths) {
    for (const corner of path.points) {
      const d = dist2(point, corner);
      if (d < bestDist) {
        bestDist = d;
        bestPoint = [corner[0], corner[1]];
        snapped = true;
      }
    }
  }
  if (snapped) return { point: bestPoint, snapped: true };

  let bestLineDist = LINE_SNAP_MM;
  for (const path of existingPaths) {
    const n = path.points.length;
    const segCount = path.closed ? n : n - 1;
    for (let i = 0; i < segCount; i++) {
      const a = path.points[i];
      const b = path.points[(i + 1) % n];
      const hit = pointToSegment2D(point, a, b);
      if (hit.distance < bestLineDist) {
        bestLineDist = hit.distance;
        bestPoint = [round2(hit.closest[0]), round2(hit.closest[1])];
        snapped = true;
      }
    }
  }
  return { point: bestPoint, snapped };
}

/** Gently snaps an angle in radians to the nearest 15-degree step when already within 6 degrees. */
function snapAngleGentle(angleRad: number): number {
  const deg = (angleRad * 180) / Math.PI;
  const nearest = Math.round(deg / ANGLE_STEP_DEG) * ANGLE_STEP_DEG;
  if (Math.abs(deg - nearest) <= ANGLE_SNAP_WINDOW_DEG) {
    return (nearest * Math.PI) / 180;
  }
  return angleRad;
}

/** Applies gentle 15-degree snapping to each segment while keeping pinned endpoints intact. */
function applyGentleAngleSnap(points: Point2[], closed: boolean, pinnedStart: boolean, pinnedEnd: boolean): Point2[] {
  if (points.length < 2) return points;
  if (points.length === 2) {
    if (pinnedStart && pinnedEnd) return points;
    const [a, b] = points;
    const length = dist2(a, b);
    if (length < 1e-6) return points;
    const snappedAngle = snapAngleGentle(Math.atan2(b[1] - a[1], b[0] - a[0]));
    if (pinnedEnd && !pinnedStart) {
      return [[round2(b[0] - Math.cos(snappedAngle) * length), round2(b[1] - Math.sin(snappedAngle) * length)], b];
    }
    return [a, [round2(a[0] + Math.cos(snappedAngle) * length), round2(a[1] + Math.sin(snappedAngle) * length)]];
  }

  const out = points.map(p => [p[0], p[1]] as Point2);
  if (closed) {
    // Snap each interior edge gently by projecting vertices onto snapped directions while keeping closure exact.
    for (let i = 0; i < out.length - 1; i++) {
      const a = out[i];
      const b = out[i + 1];
      const len = dist2(a, b);
      if (len < 1e-6) continue;
      const rawAngle = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const snapped = snapAngleGentle(rawAngle);
      if (snapped !== rawAngle) {
        out[i + 1] = [round2(a[0] + Math.cos(snapped) * len), round2(a[1] + Math.sin(snapped) * len)];
      }
    }
    return out;
  }

  for (let i = 0; i < out.length - 1; i++) {
    if (i === out.length - 2 && pinnedEnd) continue;
    const a = out[i];
    const b = out[i + 1];
    const len = dist2(a, b);
    if (len < 1e-6) continue;
    const rawAngle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const snapped = snapAngleGentle(rawAngle);
    if (snapped !== rawAngle) {
      out[i + 1] = [round2(a[0] + Math.cos(snapped) * len), round2(a[1] + Math.sin(snapped) * len)];
    }
  }
  return out;
}

/** Removes nearly-collinear vertices and collapses tiny segments under MIN_JOG_MM. */
function simplifyCorners(points: Point2[], closed: boolean, collinearDeg: number, collapseShort: boolean): Point2[] {
  let pts = points.map(p => [round2(p[0]), round2(p[1])] as Point2);
  let changed = true;
  let guard = 0;

  while (changed && guard++ < 40) {
    changed = false;
    // Remove duplicate consecutive points
    const deduped: Point2[] = [];
    for (const p of pts) {
      if (!deduped.length || dist2(deduped[deduped.length - 1], p) > 0.2) deduped.push(p);
    }
    if (closed && deduped.length >= 2 && dist2(deduped[0], deduped[deduped.length - 1]) <= 0.2) {
      deduped.pop();
    }
    pts = deduped;
    if (pts.length < (closed ? 3 : 2)) break;

    // Remove nearly-collinear corners
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      if (!closed && (i === 0 || i === n - 1)) continue;
      const prev = pts[(i - 1 + n) % n];
      const curr = pts[i];
      const next = pts[(i + 1) % n];
      if (dist2(prev, curr) < 1e-4 || dist2(curr, next) < 1e-4) {
        pts.splice(i, 1);
        changed = true;
        break;
      }
      const angle = turnAngle(toV3(prev), toV3(curr), toV3(next));
      if (angle < collinearDeg || (collapseShort && angle > 170 && pts.length > (closed ? 3 : 2))) {
        pts.splice(i, 1);
        changed = true;
        break;
      }
    }
    if (changed) continue;

    // Collapse segments shorter than MIN_JOG_MM in freehand cleanup
    if (collapseShort && pts.length > (closed ? 3 : 2)) {
      const segCount = closed ? pts.length : pts.length - 1;
      for (let i = 0; i < segCount; i++) {
        const j = (i + 1) % pts.length;
        if (dist2(pts[i], pts[j]) < MIN_JOG_MM) {
          if (!closed && i === 0) {
            pts.splice(1, 1);
          } else if (!closed && j === pts.length - 1) {
            pts.splice(pts.length - 2, 1);
          } else {
            pts[i] = [round2((pts[i][0] + pts[j][0]) / 2), round2((pts[i][1] + pts[j][1]) / 2)];
            pts.splice(j, 1);
          }
          changed = true;
          break;
        }
      }
    }
  }
  return pts;
}

/** True when two 2D segments properly intersect or overlap along their interiors. */
function segmentsIntersect2D(a: Point2, b: Point2, c: Point2, d: Point2): boolean {
  const cross2 = (u: Point2, v: Point2, w: Point2) => (v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0]);
  const d1 = cross2(c, d, a);
  const d2 = cross2(c, d, b);
  const d3 = cross2(a, b, c);
  const d4 = cross2(a, b, d);
  const eps = 1e-4;
  if (((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))) {
    return true;
  }
  const onSeg = (p: Point2, q: Point2, r: Point2) =>
    Math.abs(cross2(p, q, r)) <= 0.15 &&
    r[0] >= Math.min(p[0], q[0]) - 0.15 &&
    r[0] <= Math.max(p[0], q[0]) + 0.15 &&
    r[1] >= Math.min(p[1], q[1]) - 0.15 &&
    r[1] <= Math.max(p[1], q[1]) + 0.15;
  return onSeg(c, d, a) || onSeg(c, d, b) || onSeg(a, b, c) || onSeg(a, b, d);
}

function findSelfCrossings(points: readonly Point2[], closed: boolean): number[] {
  const n = points.length;
  const segCount = closed ? n : n - 1;
  const bad = new Set<number>();
  for (let i = 0; i < segCount; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    for (let j = i + 2; j < segCount; j++) {
      if (closed && i === 0 && j === segCount - 1) continue;
      const c = points[j];
      const d = points[(j + 1) % n];
      if (segmentsIntersect2D(a, b, c, d)) {
        bad.add(i);
        bad.add(j);
      }
    }
  }
  return [...bad].sort((x, y) => x - y);
}

/** Validates an already-cleaned path against all bend and piece rules from bends.ts & build-rules.ts. */
export function validateWirePath(path: DrawPath, wireDiameterMm = DEFAULT_WIRE_DIAMETER_MM): WireifyResult {
  const pts = path.points;
  if (pts.length < 2) {
    return {
      ok: false,
      path,
      reason: `Draw a line at least ${MIN_PIECE_MM} mm long.`,
      cutLengthMm: 0,
      bendCount: 0,
      badSegments: [],
    };
  }
  const span = boundingSpan(pts);
  if (span.width > MAX_SCULPTURE_SPAN_MM || span.height > MAX_SCULPTURE_SPAN_MM) {
    return {
      ok: false,
      path,
      reason: `Drawing is over ${MAX_SCULPTURE_SPAN_MM} mm wide; too large for a bench sculpture.`,
      cutLengthMm: 0,
      bendCount: Math.max(0, pts.length - 2),
      badSegments: pts.slice(1).map((_, idx) => idx),
    };
  }

  if (path.kind === 'light') {
    const length = dist2(pts[0], pts[1]);
    const validStick = LIGHT_STICK_LENGTHS_MM.some(target => Math.abs(length - target) <= 0.25);
    if (!validStick) {
      return {
        ok: false,
        path,
        reason: `Light sticks come in ${LIGHT_STICK_LENGTHS_MM.join(', ')} mm (this one is ${length.toFixed(1)} mm).`,
        cutLengthMm: round2(length),
        bendCount: 0,
        badSegments: [0],
      };
    }
    return { ok: true, path, cutLengthMm: round2(length), bendCount: 0, badSegments: [] };
  }

  const closed = path.closed && pts.length >= 3;
  const corners3d: V3[] = closed ? [...pts.map(toV3), toV3(pts[0])] : pts.map(toV3);
  const segCount = corners3d.length - 1;
  for (let i = 0; i < segCount; i++) {
    const segLen = dist2(pts[i], pts[(i + 1) % pts.length]);
    if (segLen < MIN_JOG_MM - RULE_TOL_MM) {
      return {
        ok: false,
        path,
        reason: `Run ${i + 1} is only ${segLen.toFixed(1)} mm long; bends need at least ${MIN_JOG_MM} mm between them.`,
        cutLengthMm: round2(segLen),
        bendCount: Math.max(0, segCount - 1),
        badSegments: [i],
      };
    }
  }

  const crossings = findSelfCrossings(pts, closed);
  if (crossings.length) {
    return {
      ok: false,
      path,
      reason: 'This wire crosses itself. Draw it as two separate wires instead.',
      cutLengthMm: 0,
      bendCount: Math.max(0, segCount - 1),
      badSegments: crossings,
    };
  }

  const shape = shapeOf(corners3d, wireDiameterMm, INSIDE_BEND_RADIUS_MM);
  const radius = centrelineRadius(wireDiameterMm);
  const cutLengthMm = round2(shape.cutLength);

  if (!Number.isFinite(cutLengthMm) || cutLengthMm < MIN_PIECE_MM - RULE_TOL_MM) {
    return {
      ok: false,
      path,
      reason: `Too short (${Math.max(0, cutLengthMm).toFixed(1)} mm); a wire piece must be at least ${MIN_PIECE_MM} mm long.`,
      cutLengthMm: Math.max(0, cutLengthMm),
      bendCount: shape.bends.length,
      badSegments: Array.from({ length: segCount }, (_, idx) => idx),
    };
  }

  // Check bend angles, tangent overlap, and bend spacing along the cut wire.
  for (let i = 0; i < shape.bends.length; i++) {
    const bend = shape.bends[i];
    if (bend.angle > MAX_BEND_ANGLE_DEG) {
      return {
        ok: false,
        path,
        reason: `Bend ${i + 1} (${Math.round(bend.angle)} deg) is too sharp to bend in ${wireDiameterMm} mm brass.`,
        cutLengthMm,
        bendCount: shape.bends.length,
        badSegments: [i, i + 1],
      };
    }
    if (bend.distance < MIN_BEND_SPACING_MM - RULE_TOL_MM) {
      return {
        ok: false,
        path,
        reason: `Bend ${i + 1} is only ${bend.distance.toFixed(1)} mm from the start (minimum ${MIN_BEND_SPACING_MM} mm).`,
        cutLengthMm,
        bendCount: shape.bends.length,
        badSegments: [i],
      };
    }
    if (shape.cutLength - bend.distance < MIN_BEND_SPACING_MM - RULE_TOL_MM) {
      return {
        ok: false,
        path,
        reason: `Bend ${i + 1} is only ${(shape.cutLength - bend.distance).toFixed(1)} mm from the end (minimum ${MIN_BEND_SPACING_MM} mm).`,
        cutLengthMm,
        bendCount: shape.bends.length,
        badSegments: [i + 1],
      };
    }
    if (i > 0 && bend.distance - shape.bends[i - 1].distance < MIN_BEND_SPACING_MM - RULE_TOL_MM) {
      return {
        ok: false,
        path,
        reason: `Bends ${i} and ${i + 1} are only ${(bend.distance - shape.bends[i - 1].distance).toFixed(1)} mm apart (minimum ${MIN_BEND_SPACING_MM} mm).`,
        cutLengthMm,
        bendCount: shape.bends.length,
        badSegments: [i],
      };
    }
  }

  // Ensure bend tangents never overlap on any straight run (keeps 1 mm inside bend radius real).
  for (let i = 0; i < segCount; i++) {
    const segLen = dist2(pts[i], pts[(i + 1) % pts.length]);
    const prevAngle = i > 0 ? shape.bends[i - 1].angle : (closed ? turnAngle(toV3(pts[pts.length - 1]), toV3(pts[0]), toV3(pts[1])) : 0);
    const nextAngle = i < shape.bends.length ? shape.bends[i].angle : (closed ? turnAngle(toV3(pts[pts.length - 1]), toV3(pts[0]), toV3(pts[1])) : 0);
    const tangentSum = (prevAngle > 0 ? tangentLength(prevAngle, radius) : 0) + (nextAngle > 0 ? tangentLength(nextAngle, radius) : 0);
    if (tangentSum > segLen + RULE_TOL_MM) {
      return {
        ok: false,
        path,
        reason: `Run ${i + 1} (${segLen.toFixed(1)} mm) is too short for a ${INSIDE_BEND_RADIUS_MM} mm inside bend radius.`,
        cutLengthMm,
        bendCount: shape.bends.length,
        badSegments: [i],
      };
    }
  }

  if (closed) {
    const closingAngle = turnAngle(toV3(pts[pts.length - 1]), toV3(pts[0]), toV3(pts[1]));
    if (closingAngle > MAX_BEND_ANGLE_DEG) {
      return {
        ok: false,
        path,
        reason: `Closing corner (${Math.round(closingAngle)} deg) is too sharp to bend cleanly.`,
        cutLengthMm,
        bendCount: shape.bends.length + 1,
        badSegments: [0, segCount - 1],
      };
    }
  }

  return {
    ok: true,
    path,
    cutLengthMm,
    bendCount: closed ? shape.bends.length + 1 : shape.bends.length,
    badSegments: [],
  };
}

function wireifyLightStick(input: WireifyInput, cleaned: Point2[]): WireifyResult {
  const id = input.id ?? 'light';
  const startSnap = snapPointToPaths(cleaned[0], input.existingPaths);
  const start = startSnap.point;
  const rawEnd = cleaned[cleaned.length - 1];
  const rawLen = dist2(start, rawEnd);
  if (rawLen < 5.0) {
    const fallback: DrawPath = { id, kind: 'light', points: [start, rawEnd], closed: false, stickLengthMm: 18.5 };
    return {
      ok: false,
      path: fallback,
      reason: 'Drag further to place a light stick.',
      cutLengthMm: round2(rawLen),
      bendCount: 0,
      badSegments: [0],
    };
  }
  const endSnap = snapPointToPaths(rawEnd, input.existingPaths);
  const targetPoint = endSnap.snapped ? endSnap.point : rawEnd;
  const targetDist = dist2(start, targetPoint);
  const stickLengthMm: LightStickLengthMm = nearestLightStickLengthMm(targetDist);
  const rawAngle = Math.atan2(targetPoint[1] - start[1], targetPoint[0] - start[0]);
  const angle = endSnap.snapped && Math.abs(targetDist - stickLengthMm) <= 2.5 ? rawAngle : snapAngleGentle(rawAngle);
  const end: Point2 = [
    round2(start[0] + Math.cos(angle) * stickLengthMm),
    round2(start[1] + Math.sin(angle) * stickLengthMm),
  ];
  const path: DrawPath = { id, kind: 'light', points: [start, end], closed: false, stickLengthMm };
  return {
    ok: true,
    path,
    cutLengthMm: stickLengthMm,
    bendCount: 0,
    badSegments: [],
  };
}

/** Main entry point: turns any freehand or tapped 2D stroke into a calm, hand-bendable wire or a plain error reason. */
export function wireifyStroke(input: WireifyInput): WireifyResult {
  const wireDiameterMm = input.wireDiameterMm ?? DEFAULT_WIRE_DIAMETER_MM;
  const id = input.id ?? 'wire';
  const cleaned = cleanRaw(input.rawPoints);

  if (cleaned.length < 2) {
    const fallbackPoint: Point2 = cleaned[0] ?? [0, 0];
    return {
      ok: false,
      path: { id, kind: input.kind, points: [fallbackPoint, fallbackPoint], closed: false },
      reason: input.kind === 'light'
        ? 'Drag a line on the paper to place a light.'
        : `Draw a line at least ${MIN_PIECE_MM} mm long.`,
      cutLengthMm: 0,
      bendCount: 0,
      badSegments: [],
    };
  }

  const span = boundingSpan(cleaned);
  if (span.width > MAX_SCULPTURE_SPAN_MM || span.height > MAX_SCULPTURE_SPAN_MM) {
    return {
      ok: false,
      path: { id, kind: input.kind, points: [cleaned[0], cleaned[cleaned.length - 1]], closed: false },
      reason: `Drawing is over ${MAX_SCULPTURE_SPAN_MM} mm wide; too large for a bench sculpture.`,
      cutLengthMm: round2(span.diagonal),
      bendCount: 0,
      badSegments: [0],
    };
  }

  if (input.kind === 'light') {
    return wireifyLightStick(input, cleaned);
  }

  let corners: Point2[];
  if (input.mode === 'freehand') {
    const smoothed = smoothFreehand(cleaned, 2);
    // Adaptive tolerance calms hand wobble while keeping deliberate corners.
    const tolerance = Math.min(3.6, Math.max(1.5, span.diagonal * 0.032));
    corners = rdp(smoothed, tolerance);
  } else {
    corners = cleaned.map(p => [round2(p[0]), round2(p[1])]);
  }

  let closed = Boolean(input.closedHint);
  if (corners.length >= 3 && dist2(corners[0], corners[corners.length - 1]) <= CLOSE_SNAP_MM) {
    // Only close if the stroke actually loops (has area/width), not a short back-and-forth scribble.
    const loopPts = corners.slice(0, -1);
    if (loopPts.length >= 3) {
      let twiceArea = 0;
      for (let i = 0; i < loopPts.length; i++) {
        const a = loopPts[i];
        const b = loopPts[(i + 1) % loopPts.length];
        twiceArea += a[0] * b[1] - b[0] * a[1];
      }
      if (Math.abs(twiceArea) * 0.5 >= 12) {
        closed = true;
        corners = loopPts;
      }
    }
  }

  // Snap endpoints (or all corners in points mode) to nearby existing points & lines.
  let pinnedStart = false;
  let pinnedEnd = false;
  if (input.existingPaths?.length) {
    if (input.mode === 'points') {
      corners = corners.map((pt, idx) => {
        const snapped = snapPointToPaths(pt, input.existingPaths);
        if (idx === 0 && snapped.snapped) pinnedStart = true;
        if (idx === corners.length - 1 && snapped.snapped) pinnedEnd = true;
        return snapped.point;
      });
    } else if (!closed) {
      const s0 = snapPointToPaths(corners[0], input.existingPaths);
      const s1 = snapPointToPaths(corners[corners.length - 1], input.existingPaths);
      corners[0] = s0.point;
      corners[corners.length - 1] = s1.point;
      pinnedStart = s0.snapped;
      pinnedEnd = s1.snapped;
    } else {
      const s0 = snapPointToPaths(corners[0], input.existingPaths);
      corners[0] = s0.point;
      pinnedStart = s0.snapped;
    }
  }

  corners = simplifyCorners(corners, closed, input.mode === 'freehand' ? 14 : 4, input.mode === 'freehand');
  if (closed && corners.length < 3) closed = false;
  if (corners.length < 2) {
    return {
      ok: false,
      path: { id, kind: 'wire', points: [cleaned[0], cleaned[cleaned.length - 1]], closed: false },
      reason: `Too short to bend; a wire piece must be at least ${MIN_PIECE_MM} mm long.`,
      cutLengthMm: 0,
      bendCount: 0,
      badSegments: [],
    };
  }

  corners = applyGentleAngleSnap(corners, closed, pinnedStart, pinnedEnd);
  corners = simplifyCorners(corners, closed, input.mode === 'freehand' ? 10 : 3, input.mode === 'freehand');
  if (closed && corners.length < 3) closed = false;

  // Final round to 0.01 mm
  corners = corners.map(([x, y]) => [round2(x), round2(y)]);

  const candidate: DrawPath = { id, kind: 'wire', points: corners, closed };
  return validateWirePath(candidate, wireDiameterMm);
}

/** Mirrors a 2D path across vertical line x = axisX. */
export function mirrorPath(path: DrawPath, axisX: number, idSuffix = '-m'): DrawPath {
  return {
    ...path,
    id: `${path.id}${idSuffix}`,
    points: path.points.map(([x, y]) => [round2(2 * axisX - x), y]),
  };
}
