// Turning pieces: 2D spun-outline clearance check against every stationary wire and the wood table,
// static imbalance in gram millimetres (g·mm), and one-click mirroring to balance.
import { dot, len, sub } from '../checks/beams.ts';
import type { V3 } from '../types.ts';
import type { DrawPiece, Point2 } from './format.ts';
import { WOOD_TABLE_Z, type RaisedPiece, type Segment3D } from './raise.ts';
import { mirrorPath } from './wireify.ts';

/** Half-hard brass density: 8.5 g/cm3 = 0.0085 g/mm3. */
export const BRASS_DENSITY_G_PER_MM3 = 0.0085;
/** Approximate mass overhead of one light stick + inline 1/4 W resistor (g). */
export const LIGHT_STICK_EXTRA_G = 0.35;
/**
 * Justified imbalance limit (g·mm):
 * 1.0 mm half-hard brass weighs only 6.68 mg/mm (~0.25 g per 38 mm run). An unopposed 38 mm arm or light
 * stick offset 15 mm from the hub creates ~5-10 g·mm of static torque — enough to make a slow 30-60 RPM
 * geared rotor always settle heavy-side-down and lurch as it climbs. Above 5 g·mm we offer "Mirror it".
 */
export const IMBALANCE_LIMIT_G_MM = 5.0;
/** Air gap required between the swept outline of a turning piece and stationary wires (mm). */
export const TURN_CLEARANCE_MM = 1.5;

/** A 2D polyline in cylindrical (axialMm, radiusMm >= 0) coordinates representing one swept turning segment. */
export type SpunCurve2D = Point2[];

export type ClearanceHit = {
  segmentId: string;
  at: V3;
  reason: string;
};

export type TurnCheck = {
  pieceId: string;
  axisOrigin: V3;
  axisDirection: V3;
  spunOutline: SpunCurve2D[];
  hits: ClearanceHit[];
  hitSegmentIds: Set<string>;
  imbalanceGMm: number;
  needsMirror: boolean;
  summary: string;
};

/** Projects a 3D point into 2D cylindrical (axial, radius) coordinates relative to an axis. */
export function toCylindrical2D(point: V3, origin: V3, axisDir: V3): Point2 {
  const rel = sub(point, origin);
  const axial = dot(rel, axisDir);
  const perp: V3 = [
    rel[0] - axisDir[0] * axial,
    rel[1] - axisDir[1] * axial,
    rel[2] - axisDir[2] * axial,
  ];
  return [axial, len(perp)];
}

/** Distance from 2D point p to 2D segment a-b. */
function distPointToSeg2D(p: Point2, a: Point2, b: Point2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  return Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t));
}

/** Builds the 2D spun outline (sampled cylindrical curves) of a turning piece. */
export function buildSpunOutline2D(
  turningSegments: readonly Segment3D[],
  origin: V3,
  axisDir: V3,
): { curves: SpunCurve2D[]; maxWireRadius: number } {
  const curves: SpunCurve2D[] = [];
  let maxWireRadius = 0.5;
  for (const seg of turningSegments) {
    maxWireRadius = Math.max(maxWireRadius, seg.dia * 0.5);
    const segLen = len(sub(seg.b, seg.a));
    const steps = Math.max(4, Math.min(24, Math.ceil(segLen / 2.0)));
    const curve: SpunCurve2D = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const pt: V3 = [
        seg.a[0] + (seg.b[0] - seg.a[0]) * t,
        seg.a[1] + (seg.b[1] - seg.a[1]) * t,
        seg.a[2] + (seg.b[2] - seg.a[2]) * t,
      ];
      curve.push(toCylindrical2D(pt, origin, axisDir));
    }
    curves.push(curve);
  }
  return { curves, maxWireRadius };
}

/** Computes static mass imbalance in gram millimetres (g·mm) about the piece's turn axis. */
export function computeImbalanceGMm(
  turningSegments: readonly Segment3D[],
  origin: V3,
  axisDir: V3,
): number {
  let ux = 0, uy = 0, uz = 0;
  for (const seg of turningSegments) {
    const length = len(sub(seg.b, seg.a));
    if (length < 1e-4) continue;
    const area = Math.PI * (seg.dia * 0.5) ** 2;
    const massG = length * area * BRASS_DENSITY_G_PER_MM3 + (seg.kind === 'light' ? LIGHT_STICK_EXTRA_G : 0);
    const mid: V3 = [
      (seg.a[0] + seg.b[0]) * 0.5,
      (seg.a[1] + seg.b[1]) * 0.5,
      (seg.a[2] + seg.b[2]) * 0.5,
    ];
    const rel = sub(mid, origin);
    const axial = dot(rel, axisDir);
    ux += massG * (rel[0] - axisDir[0] * axial);
    uy += massG * (rel[1] - axisDir[1] * axial);
    uz += massG * (rel[2] - axisDir[2] * axial);
  }
  return Math.round(Math.hypot(ux, uy, uz) * 100) / 100;
}

/**
 * Checks a turning piece against every stationary segment and the wood table using its 2D spun outline.
 * Because rotating any point around an axis preserves (axial, radius), 2D distance in the (axial, radius)
 * half-plane equals exact minimum 3D swept clearance!
 */
export function checkTurningPiece(
  raisedPiece: RaisedPiece,
  allSegments: readonly Segment3D[],
): TurnCheck {
  const { axisOrigin, axisDirection, pieceId, segments: turningSegments } = raisedPiece;
  const { curves, maxWireRadius } = buildSpunOutline2D(turningSegments, axisOrigin, axisDirection);
  const imbalanceGMm = computeImbalanceGMm(turningSegments, axisOrigin, axisDirection);
  const needsMirror = imbalanceGMm > IMBALANCE_LIMIT_G_MM;

  const hits: ClearanceHit[] = [];
  const hitSegmentIds = new Set<string>();

  // 1. Check clearance against every stationary wire segment (excluding the piece itself and its center axle).
  for (const seg of allSegments) {
    if (seg.pieceId === pieceId || seg.role === 'axle') continue;
    const threshold = maxWireRadius + seg.dia * 0.5 + TURN_CLEARANCE_MM;
    const segLen = len(sub(seg.b, seg.a));
    const samples = Math.max(2, Math.min(24, Math.ceil(segLen / 2.5)));
    let closestDist = Infinity;
    let closestPt: V3 = seg.a;
    for (let s = 0; s <= samples; s++) {
      const t = s / samples;
      const pt: V3 = [
        seg.a[0] + (seg.b[0] - seg.a[0]) * t,
        seg.a[1] + (seg.b[1] - seg.a[1]) * t,
        seg.a[2] + (seg.b[2] - seg.a[2]) * t,
      ];
      const cyl = toCylindrical2D(pt, axisOrigin, axisDirection);
      for (const curve of curves) {
        for (let k = 1; k < curve.length; k++) {
          const d = distPointToSeg2D(cyl, curve[k - 1], curve[k]);
          if (d < closestDist) {
            closestDist = d;
            closestPt = pt;
          }
        }
      }
    }
    if (closestDist < threshold) {
      hitSegmentIds.add(seg.id);
      hits.push({
        segmentId: seg.id,
        at: closestPt,
        reason: `Turning piece hits stationary wire (gap ${Math.max(0, closestDist - maxWireRadius - seg.dia * 0.5).toFixed(1)} mm).`,
      });
    }
  }

  // 2. Check wood table clearance across full 360 degree sweep.
  const radialZSpan = Math.sqrt(Math.max(0, 1 - axisDirection[2] * axisDirection[2]));
  let lowestSweptZ = Infinity;
  let lowestAxial = 0;
  let lowestRadius = 0;
  for (const curve of curves) {
    for (const [axial, radius] of curve) {
      const minZ = axisOrigin[2] + axial * axisDirection[2] - radius * radialZSpan;
      if (minZ < lowestSweptZ) {
        lowestSweptZ = minZ;
        lowestAxial = axial;
        lowestRadius = radius;
      }
    }
  }
  if (lowestSweptZ < WOOD_TABLE_Z + maxWireRadius + 0.5) {
    const hitPoint: V3 = [
      axisOrigin[0] + axisDirection[0] * lowestAxial,
      axisOrigin[1] + axisDirection[1] * lowestAxial,
      Math.max(WOOD_TABLE_Z, lowestSweptZ),
    ];
    for (const seg of turningSegments) hitSegmentIds.add(seg.id);
    hits.push({
      segmentId: '__wood__',
      at: hitPoint,
      reason: `Turning piece sweeps into the wood (radius ${lowestRadius.toFixed(0)} mm reaches ${(WOOD_TABLE_Z - lowestSweptZ).toFixed(1)} mm below the surface).`,
    });
  }

  const clearText = hits.length
    ? `Hits ${hits.length === 1 ? '1 obstacle' : `${hits.length} obstacles`} while turning.`
    : 'Estimated clearance OK in 3D model while turning.';
  const balanceText = `Imbalance: ${imbalanceGMm.toFixed(1)} g·mm` + (needsMirror ? ` (over ${IMBALANCE_LIMIT_G_MM} g·mm limit)` : '');

  return {
    pieceId,
    axisOrigin,
    axisDirection,
    spunOutline: curves,
    hits,
    hitSegmentIds,
    imbalanceGMm,
    needsMirror,
    summary: `${clearText} ${balanceText}.`,
  };
}

/**
 * Mirrors all paths of a piece to cancel static imbalance about its turn axis:
 * - For vertical/spin axes: left-right mirror across x = axisX.
 * - For in-plane normal axes (propellers/wheels): 180 degree mirror across (centerX, centerY) so both X and Z cancel to 0.
 * Avoids duplicating paths that are already symmetric.
 */
export function mirrorPieceToBalance(piece: DrawPiece): DrawPiece {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const path of piece.paths) {
    for (const [x, y] of path.points) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX)) return piece;
  const isVerticalAxis = piece.raise.mode === 'spin' || piece.turns.axis === 'vertical';
  const axisX = piece.raise.mode === 'spin' && piece.raise.axisX !== undefined
    ? piece.raise.axisX
    : (minX + maxX) * 0.5;
  const axisY = (minY + maxY) * 0.5;

  const existing = [...piece.paths];
  for (const path of piece.paths) {
    const mirrored = isVerticalAxis
      ? mirrorPath(path, axisX, '-bal')
      : {
          ...path,
          id: `${path.id}-bal`,
          points: path.points.map(([x, y]) => [
            Math.round((2 * axisX - x) * 100) / 100,
            Math.round((2 * axisY - y) * 100) / 100,
          ] as Point2),
        };
    const alreadyThere = existing.some(other => {
      if (other.kind !== mirrored.kind || other.points.length !== mirrored.points.length) return false;
      const forwardMatch = other.points.every((p, i) => Math.hypot(p[0] - mirrored.points[i][0], p[1] - mirrored.points[i][1]) < 1.0);
      const revMatch = other.points.every((p, i) => {
        const q = mirrored.points[mirrored.points.length - 1 - i];
        return Math.hypot(p[0] - q[0], p[1] - q[1]) < 1.0;
      });
      return forwardMatch || revMatch;
    });
    if (!alreadyThere) existing.push(mirrored);
  }
  return { ...piece, paths: existing };
}
