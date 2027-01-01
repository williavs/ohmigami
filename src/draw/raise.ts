// Turns a 2D DrawPiece into 3D brass and light-stick segments via Flat, Double, or Spin,
// guaranteeing no wire is ever placed inside another wire.
import { dot, len, sub } from '../checks/beams.ts';
import { rotPt } from '../engine/math.ts';
import type { V3 } from '../types.ts';
import {
  DEFAULT_WIRE_DIAMETER_MM,
  clampDepth,
  clampSides,
  type DrawPiece,
  type LightStickLengthMm,
  type PathKind,
  type Point2,
} from './format.ts';

export const WOOD_TABLE_Z = -12;

export type SegmentRole = 'outline' | 'rung' | 'ring' | 'rib' | 'join' | 'foot' | 'brace' | 'axle';

export type Segment3D = {
  id: string;
  pieceId: string;
  sourcePathId?: string;
  kind: PathKind;
  role: SegmentRole;
  a: V3;
  b: V3;
  dia: number;
  stickLengthMm?: LightStickLengthMm;
};

export type RaisedPiece = {
  pieceId: string;
  segments: Segment3D[];
  /** Local axis origin & unit direction in world space (used for spin & turns). */
  axisOrigin: V3;
  axisDirection: V3;
  /** World bounding box [minX, maxX, minY, maxY, minZ, maxZ]. */
  box: [number, number, number, number, number, number];
  /** Center of bounding box in world space. */
  center: V3;
};

const round3 = (value: number): number => Math.round(value * 1000) / 1000;
const roundV3 = (v: V3): V3 => [round3(v[0]), round3(v[1]), round3(v[2])];

function pieceBounds2D(piece: DrawPiece): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const path of piece.paths) {
    for (const [x, y] of path.points) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX)) return { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  return { minX, maxX, minY, maxY };
}

/** True when two 3D segments overlap inside each other (collinear / nearly-coincident along a positive span). */
export function segmentsOverlapIn3D(a1: V3, b1: V3, a2: V3, b2: V3, clearanceMm: number): boolean {
  const v1 = sub(b1, a1);
  const v2 = sub(b2, a2);
  const L1 = len(v1);
  const L2 = len(v2);
  if (L1 < 0.05 || L2 < 0.05) return false;
  const u1: V3 = [v1[0] / L1, v1[1] / L1, v1[2] / L1];
  const u2: V3 = [v2[0] / L2, v2[1] / L2, v2[2] / L2];
  // Check near-parallel (within ~5 degrees)
  const cosAngle = Math.abs(dot(u1, u2));
  if (cosAngle < 0.996) return false;

  // Project endpoints of segment 2 onto the line of segment 1
  const tA = dot(sub(a2, a1), u1);
  const tB = dot(sub(b2, a1), u1);
  const lo = Math.max(0, Math.min(tA, tB));
  const hi = Math.min(L1, Math.max(tA, tB));
  if (hi - lo <= 0.4) return false; // merely touching at a shared corner is valid!

  // Measure perpendicular distance at the midpoint of the shared axial interval
  const midT = (lo + hi) * 0.5;
  const p1: V3 = [a1[0] + u1[0] * midT, a1[1] + u1[1] * midT, a1[2] + u1[2] * midT];
  const sMid = Math.max(0, Math.min(L2, dot(sub(p1, a2), u2)));
  const p2: V3 = [a2[0] + u2[0] * sMid, a2[1] + u2[1] * sMid, a2[2] + u2[2] * sMid];
  return len(sub(p1, p2)) < clearanceMm;
}

/** Checks whether any two segments in a list sit inside each other. Used by tests and raise guard. */
export function findOverlappingSegmentPairs(segments: readonly Segment3D[]): [string, string][] {
  const hits: [string, string][] = [];
  for (let i = 0; i < segments.length; i++) {
    for (let j = i + 1; j < segments.length; j++) {
      const clearance = Math.min(segments[i].dia, segments[j].dia) * 0.65;
      if (segmentsOverlapIn3D(segments[i].a, segments[i].b, segments[j].a, segments[j].b, clearance)) {
        hits.push([segments[i].id, segments[j].id]);
      }
    }
  }
  return hits;
}

function iterPathEdges(points: readonly Point2[], closed: boolean): [Point2, Point2][] {
  const edges: [Point2, Point2][] = [];
  const n = points.length;
  const count = closed && n >= 3 ? n : n - 1;
  for (let i = 0; i < count; i++) {
    edges.push([points[i], points[(i + 1) % n]]);
  }
  return edges;
}

/** Applies piece fold-up animation (0 = flat on paper, 1 = standing upright) then piece pose to a local point. */
function transformLocalPoint(
  local: V3,
  pose: DrawPiece['pose'],
  raiseProgress: number,
  extraSpinRad = 0,
  spinAxisLocal?: V3,
  spinOriginLocal?: V3,
): V3 {
  let [x, y, z] = local;
  if (extraSpinRad !== 0 && spinAxisLocal && spinOriginLocal) {
    // Rodrigues rotation around local spin axis
    const rx = x - spinOriginLocal[0];
    const ry = y - spinOriginLocal[1];
    const rz = z - spinOriginLocal[2];
    const [kx, ky, kz] = spinAxisLocal;
    const c = Math.cos(extraSpinRad);
    const s = Math.sin(extraSpinRad);
    const d = kx * rx + ky * ry + kz * rz;
    const cx = ky * rz - kz * ry;
    const cy = kz * rx - kx * rz;
    const cz = kx * ry - ky * rx;
    x = spinOriginLocal[0] + rx * c + cx * s + kx * d * (1 - c);
    y = spinOriginLocal[1] + ry * c + cy * s + ky * d * (1 - c);
    z = spinOriginLocal[2] + rz * c + cz * s + kz * d * (1 - c);
  }
  // Fold from flat on paper (raiseProgress = 0) up to standing (raiseProgress = 1)
  if (raiseProgress < 0.999) {
    const foldRad = (1 - Math.max(0, Math.min(1, raiseProgress))) * (Math.PI / 2);
    const c = Math.cos(foldRad);
    const s = Math.sin(foldRad);
    const ny = y * c - z * s;
    const nz = y * s + z * c;
    y = ny;
    z = nz;
  }
  const rotated = rotPt(pose.rot, [x, y, z]);
  return roundV3([rotated[0] + pose.pos[0], rotated[1] + pose.pos[1], rotated[2] + pose.pos[2]]);
}

/**
 * Raises a single 2D piece into 3D segments.
 * Local Z=0 rests on the wood table when pose.pos[2] === 0 and pose.rot === [0, 0, 0].
 * When pose.rot tips a piece (e.g. horizontal wing), pose.pos[2] shifts it directly above WOOD_TABLE_Z.
 */
export function raisePiece(
  piece: DrawPiece,
  wireDiameterMm = DEFAULT_WIRE_DIAMETER_MM,
  raiseProgress = 1,
  turnAngleRad = 0,
): RaisedPiece {
  const bounds = pieceBounds2D(piece);
  const localSegments: Segment3D[] = [];
  const accepted: { a: V3; b: V3; dia: number }[] = [];
  let seq = 0;

  const tryAdd = (
    a: V3,
    b: V3,
    kind: PathKind,
    role: SegmentRole,
    sourcePathId?: string,
    stickLengthMm?: LightStickLengthMm,
  ) => {
    if (len(sub(b, a)) < 0.5) return;
    const clearance = wireDiameterMm * 0.72;
    for (const existing of accepted) {
      if (segmentsOverlapIn3D(a, b, existing.a, existing.b, clearance)) return;
    }
    accepted.push({ a, b, dia: wireDiameterMm });
    localSegments.push({
      id: `${piece.id}:${role}:${seq++}`,
      pieceId: piece.id,
      sourcePathId,
      kind,
      role,
      a,
      b,
      dia: wireDiameterMm,
      ...(stickLengthMm !== undefined ? { stickLengthMm } : {}),
    });
  };

  const centerX = (bounds.minX + bounds.maxX) * 0.5;
  const centerZ = (bounds.maxY - bounds.minY) * 0.5;
  const progress = Math.max(0, Math.min(1, raiseProgress));

  if (piece.raise.mode === 'flat') {
    for (const path of piece.paths) {
      for (const [p0, p1] of iterPathEdges(path.points, path.closed)) {
        tryAdd(
          [p0[0] - centerX, 0, p0[1] - bounds.minY],
          [p1[0] - centerX, 0, p1[1] - bounds.minY],
          path.kind,
          'outline',
          path.id,
          path.stickLengthMm,
        );
      }
    }
  } else if (piece.raise.mode === 'double') {
    const depth = clampDepth(piece.raise.depthMm) * (0.2 + 0.8 * progress);
    const taper = piece.raise.taper ?? 1;
    const spanX = Math.max(1e-3, bounds.maxX - bounds.minX);
    const halfDepthAt = (x: number) => {
      const frac = Math.max(0, Math.min(1, (x - bounds.minX) / spanX));
      // Taper narrows linearly toward the right (+x) end when taper < 1 (e.g. nose on left, tail on right).
      const factor = 1 + (taper - 1) * frac;
      return Math.max(2.0, (depth * 0.5) * factor);
    };

    const uniqueCorners: Point2[] = [];
    const registerCorner = (pt: Point2) => {
      if (!uniqueCorners.some(c => Math.hypot(c[0] - pt[0], c[1] - pt[1]) < 0.6)) {
        uniqueCorners.push(pt);
      }
    };

    for (const path of piece.paths) {
      for (const [p0, p1] of iterPathEdges(path.points, path.closed)) {
        registerCorner(p0);
        registerCorner(p1);
        const y0 = halfDepthAt(p0[0]);
        const y1 = halfDepthAt(p1[0]);
        tryAdd(
          [p0[0] - centerX, -y0, p0[1] - bounds.minY],
          [p1[0] - centerX, -y1, p1[1] - bounds.minY],
          path.kind,
          'outline',
          path.id,
          path.stickLengthMm,
        );
        tryAdd(
          [p0[0] - centerX, y0, p0[1] - bounds.minY],
          [p1[0] - centerX, y1, p1[1] - bounds.minY],
          path.kind,
          'outline',
          path.id,
          path.stickLengthMm,
        );
      }
    }
    // Rungs connecting the two copies at every corner of the outline.
    for (const corner of uniqueCorners) {
      const hy = halfDepthAt(corner[0]);
      tryAdd(
        [corner[0] - centerX, -hy, corner[1] - bounds.minY],
        [corner[0] - centerX, hy, corner[1] - bounds.minY],
        'wire',
        'rung',
      );
    }
  } else {
    // Spin mode: a ring at each corner of the outline and N ribs around the axis.
    const sides = clampSides(piece.raise.sides);
    const axisX = piece.raise.axisX ?? bounds.minX;
    // Animate spin sweep smoothly from 1 rib to full 360° while standing up.
    const visibleSides = progress >= 0.999 ? sides : Math.max(1, Math.round(1 + (sides - 1) * progress));
    const ringsAdded: [number, number][] = [];

    const addRingIfNew = (radius: number, z: number) => {
      if (radius < 1.5) return; // avoid degenerate zero-radius rings on the axis
      if (ringsAdded.some(([rr, zz]) => Math.abs(rr - radius) < 0.6 && Math.abs(zz - z) < 0.6)) return;
      ringsAdded.push([radius, z]);
      const ringEdges = progress >= 0.999 ? sides : Math.max(0, visibleSides - 1);
      for (let k = 0; k < ringEdges; k++) {
        const a0 = (2 * Math.PI * k) / sides;
        const a1 = (2 * Math.PI * ((k + 1) % sides)) / sides;
        tryAdd(
          [Math.cos(a0) * radius, Math.sin(a0) * radius, z],
          [Math.cos(a1) * radius, Math.sin(a1) * radius, z],
          'wire',
          'ring',
        );
      }
    };

    for (const path of piece.paths) {
      for (const [p0, p1] of iterPathEdges(path.points, path.closed)) {
        const r0 = Math.abs(p0[0] - axisX);
        const r1 = Math.abs(p1[0] - axisX);
        const z0 = p0[1] - bounds.minY;
        const z1 = p1[1] - bounds.minY;

        addRingIfNew(r0, z0);
        addRingIfNew(r1, z1);

        // If a segment lies directly on the spin axis, emit it once (never N copies inside each other).
        if (r0 < 0.5 && r1 < 0.5) {
          tryAdd([0, 0, z0], [0, 0, z1], path.kind, 'rib', path.id, path.stickLengthMm);
          continue;
        }
        for (let k = 0; k < visibleSides; k++) {
          const theta = (2 * Math.PI * k) / sides;
          const cos = Math.cos(theta);
          const sin = Math.sin(theta);
          tryAdd(
            [cos * r0, sin * r0, z0],
            [cos * r1, sin * r1, z1],
            path.kind,
            'rib',
            path.id,
            path.stickLengthMm,
          );
        }
      }
    }
  }

  // Local turn axis for pieces marked "Turns"
  const spinOriginLocal: V3 =
    piece.raise.mode === 'spin'
      ? [0, 0, centerZ]
      : [0, 0, centerZ];
  const spinAxisLocal: V3 =
    piece.raise.mode === 'spin' || piece.turns.axis === 'vertical'
      ? [0, 0, 1]
      : [0, 1, 0];

  // Shift so local z=0 starts on WOOD_TABLE_Z when pose.pos[2] === 0.
  const worldPose: DrawPiece['pose'] = {
    pos: [piece.pose.pos[0], piece.pose.pos[1], piece.pose.pos[2] + WOOD_TABLE_Z],
    rot: piece.pose.rot,
  };

  const segments: Segment3D[] = localSegments.map(seg => ({
    ...seg,
    a: transformLocalPoint(seg.a, worldPose, progress, turnAngleRad, spinAxisLocal, spinOriginLocal),
    b: transformLocalPoint(seg.b, worldPose, progress, turnAngleRad, spinAxisLocal, spinOriginLocal),
  }));

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const seg of segments) {
    for (const p of [seg.a, seg.b]) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
      if (p[2] < minZ) minZ = p[2];
      if (p[2] > maxZ) maxZ = p[2];
    }
  }
  if (!Number.isFinite(minX)) {
    minX = maxX = worldPose.pos[0];
    minY = maxY = worldPose.pos[1];
    minZ = maxZ = worldPose.pos[2];
  }

  const axisOrigin = transformLocalPoint(spinOriginLocal, worldPose, progress, 0);
  const axisTip = transformLocalPoint(
    [spinOriginLocal[0] + spinAxisLocal[0], spinOriginLocal[1] + spinAxisLocal[1], spinOriginLocal[2] + spinAxisLocal[2]],
    worldPose,
    progress,
    0,
  );
  const rawAxis = sub(axisTip, axisOrigin);
  const axisLen = len(rawAxis) || 1;
  const axisDirection: V3 = [rawAxis[0] / axisLen, rawAxis[1] / axisLen, rawAxis[2] / axisLen];

  return {
    pieceId: piece.id,
    segments,
    axisOrigin,
    axisDirection,
    box: [minX, maxX, minY, maxY, minZ, maxZ],
    center: [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5],
  };
}
