// Shared types and helpers for sculptural wire styles (one builder & suitability check per file).
import type { Parts, RouterStyle, Spec, V3 } from '../../types.ts';
import type { FrameSegment } from '../frame.ts';
import type { PartObb } from '../obb.ts';
import { segmentHitsObb, segmentMinDist3 } from '../obb.ts';

export const FLOOR_Z_MM = -12.0;
export const BODY_CLEAR_MM = 0.5;

export type StylePinDetail = {
  partId: string;
  partType: string;
  pinName: string;
  netIndex: number;
  tip: V3;
  legs: FrameSegment[];
};

export type StylePlusFrame = {
  netIndex: number;
  rawPaths: V3[][];
  finalPaths: V3[][];
  connectSegments: [V3, V3][];
  joints: V3[];
};

export type StyleFrameContext = {
  style: RouterStyle;
  frameNetIndex: number;
  plusNetIndex: number;
  planesMm: [number, number];
  x0Mm: number;
  x1Mm: number;
  y0Mm: number;
  y1Mm: number;
  rawMinX: number;
  rawMaxX: number;
  rawMinY: number;
  rawMaxY: number;
  maxSolidZ: number;
  spineYMm: number;
  archHalfWidthMm: number;
  bendRadiusMm: number;
  wireRadiusMm: number;
  minMetalGapMm: number;
  obbs: PartObb[];
  pins: StylePinDetail[];
  foreignLegs: FrameSegment[];
  plusForeignLegs: FrameSegment[];
  supportSegments: FrameSegment[];
  isKinetic?: boolean;
};

export type StyleSuitability =
  | { ok: true }
  | { ok: false; reason: string };

export type StyleOptionInfo = {
  id: RouterStyle;
  label: string;
  description: string;
  bendRadiusMm: number;
};

export function r3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function roundOpenCorners(points: V3[], radiusMm: number, arcSamples = 5): V3[] {
  if (points.length <= 2 || radiusMm <= 0.05) {
    return points.map(pt => [pt[0], pt[1], pt[2]]);
  }
  const output: V3[] = [points[0]];
  for (let idx = 1; idx < points.length - 1; idx++) {
    const prev = points[idx - 1];
    const corner = points[idx];
    const next = points[idx + 1];
    const lenPrev = Math.hypot(corner[0] - prev[0], corner[1] - prev[1], corner[2] - prev[2]);
    const lenNext = Math.hypot(next[0] - corner[0], next[1] - corner[1], next[2] - corner[2]);
    const trim = Math.min(radiusMm, lenPrev * 0.45, lenNext * 0.45);
    if (trim < 0.05) {
      output.push(corner);
      continue;
    }
    const startPt: V3 = [
      corner[0] + (prev[0] - corner[0]) * (trim / lenPrev),
      corner[1] + (prev[1] - corner[1]) * (trim / lenPrev),
      corner[2] + (prev[2] - corner[2]) * (trim / lenPrev),
    ];
    const endPt: V3 = [
      corner[0] + (next[0] - corner[0]) * (trim / lenNext),
      corner[1] + (next[1] - corner[1]) * (trim / lenNext),
      corner[2] + (next[2] - corner[2]) * (trim / lenNext),
    ];
    for (let step = 0; step <= arcSamples; step++) {
      const t = step / arcSamples;
      const u = 1 - t;
      const w0 = u * u;
      const w1 = Math.SQRT2 * u * t;
      const w2 = t * t;
      const wSum = w0 + w1 + w2;
      output.push([
        r3((w0 * startPt[0] + w1 * corner[0] + w2 * endPt[0]) / wSum),
        r3((w0 * startPt[1] + w1 * corner[1] + w2 * endPt[1]) / wSum),
        r3((w0 * startPt[2] + w1 * corner[2] + w2 * endPt[2]) / wSum),
      ]);
    }
  }
  output.push(points[points.length - 1]);
  return output;
}

export function roundClosedCorners(points: V3[], radiusMm: number, arcSamples = 6): V3[] {
  const ring = points.slice(0, -1);
  const count = ring.length;
  if (count < 3 || radiusMm <= 0.05) return points.map(pt => [pt[0], pt[1], pt[2]]);
  const output: V3[] = [];
  for (let idx = 0; idx < count; idx++) {
    const prev = ring[(idx + count - 1) % count];
    const corner = ring[idx];
    const next = ring[(idx + 1) % count];
    const lenPrev = Math.hypot(corner[0] - prev[0], corner[1] - prev[1], corner[2] - prev[2]);
    const lenNext = Math.hypot(next[0] - corner[0], next[1] - corner[1], next[2] - corner[2]);
    const trim = Math.min(radiusMm, lenPrev * 0.45, lenNext * 0.45);
    if (trim < 0.05) {
      output.push(corner);
      continue;
    }
    const startPt: V3 = [
      corner[0] + (prev[0] - corner[0]) * (trim / lenPrev),
      corner[1] + (prev[1] - corner[1]) * (trim / lenPrev),
      corner[2] + (prev[2] - corner[2]) * (trim / lenPrev),
    ];
    const endPt: V3 = [
      corner[0] + (next[0] - corner[0]) * (trim / lenNext),
      corner[1] + (next[1] - corner[1]) * (trim / lenNext),
      corner[2] + (next[2] - corner[2]) * (trim / lenNext),
    ];
    for (let step = 0; step <= arcSamples; step++) {
      const t = step / arcSamples;
      const u = 1 - t;
      const w0 = u * u;
      const w1 = Math.SQRT2 * u * t;
      const w2 = t * t;
      const wSum = w0 + w1 + w2;
      output.push([
        r3((w0 * startPt[0] + w1 * corner[0] + w2 * endPt[0]) / wSum),
        r3((w0 * startPt[1] + w1 * corner[1] + w2 * endPt[1]) / wSum),
        r3((w0 * startPt[2] + w1 * corner[2] + w2 * endPt[2]) / wSum),
      ]);
    }
  }
  output.push(output[0]);
  return output;
}

export function segmentClearsContext(
  start: V3,
  end: V3,
  wireRadiusMm: number,
  minMetalGapMm: number,
  obbs: PartObb[],
  foreignLegs: FrameSegment[],
  supportSegments: FrameSegment[],
): boolean {
  const bodyMargin = wireRadiusMm + BODY_CLEAR_MM;
  for (let i = 0; i < obbs.length; i++) {
    if (segmentHitsObb(start[0], start[1], start[2], end[0], end[1], end[2], obbs[i], bodyMargin)) {
      return false;
    }
  }
  const eps = 1e-4;
  for (let i = 0; i < foreignLegs.length; i++) {
    const leg = foreignLegs[i];
    const d = segmentMinDist3(
      start[0], start[1], start[2], end[0], end[1], end[2],
      leg.start[0], leg.start[1], leg.start[2], leg.end[0], leg.end[1], leg.end[2],
    );
    if (d - wireRadiusMm - leg.radiusMm < minMetalGapMm - eps) return false;
  }
  for (let i = 0; i < supportSegments.length; i++) {
    const sup = supportSegments[i];
    const d = segmentMinDist3(
      start[0], start[1], start[2], end[0], end[1], end[2],
      sup.start[0], sup.start[1], sup.start[2], sup.end[0], sup.end[1], sup.end[2],
    );
    if (d - wireRadiusMm - sup.radiusMm < minMetalGapMm - eps) return false;
  }
  return true;
}

export function polylinesClearContext(
  paths: V3[][],
  wireRadiusMm: number,
  minMetalGapMm: number,
  obbs: PartObb[],
  foreignLegs: FrameSegment[],
  supportSegments: FrameSegment[],
): boolean {
  for (const poly of paths) {
    for (let i = 0; i < poly.length - 1; i++) {
      if (!segmentClearsContext(poly[i], poly[i + 1], wireRadiusMm, minMetalGapMm, obbs, foreignLegs, supportSegments)) {
        return false;
      }
    }
  }
  return true;
}

export type SuitabilityChecker = (spec: Spec, partsMeta: Parts) => StyleSuitability;
