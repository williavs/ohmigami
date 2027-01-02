import type { Net, RouterStyle, V3 } from '../types.ts';
import type { PartObb } from './obb.ts';
import { segmentHitsObb, segmentMinDist3 } from './obb.ts';
import {
  buildBoxFrame,
  buildCompactFrame,
  buildHoopFrame,
  buildLighthouseFrame,
} from './styles/index.ts';
import type { StyleFrameContext as ExtendedStyleFrameContext, StylePlusFrame } from './styles/types.ts';

export type FrameSegment = {
  start: V3;
  end: V3;
  radiusMm: number;
};

export type FrameParams = {
  style: RouterStyle;
  x0Mm: number;
  x1Mm: number;
  y0Mm: number;
  y1Mm: number;
  spineYMm: number;
  spineZMm: number;
  archHalfWidthMm: number;
  planesMm: [number, number];
};

export type FrameResult = {
  frameNetIndex: number;
  planesMm: [number, number];
  params: FrameParams | null;
  /** Straight pre-round frame paths used for grid occupancy and calm comparison. */
  rawPaths: V3[][];
  /** Final frame paths (with style corner arcs applied where appropriate). */
  finalPaths: V3[][];
  /** Straight segments on which ground taps may terminate without breaking on rounding. */
  connectSegments: [V3, V3][];
  joints: V3[];
  /** Optional upper structural plus-bus frame (used by 'box' style). */
  plusFrame?: StylePlusFrame;
};

export type FramePinSummary = {
  partId?: string;
  partType?: string;
  pinName?: string;
  netIndex: number;
  tip: V3;
  legs: FrameSegment[];
};

export type FrameNetSummary = {
  name: string;
  kind: Net['kind'];
  pinCount: number;
  touchesCell18650: boolean;
};

export type FrameBuildInput = {
  style: RouterStyle;
  obbs: PartObb[];
  /** Extra keep-out volumes (e.g. swept space of moving parts) avoided by the ground frame without stretching its bounds. */
  keepOutObbs?: PartObb[];
  pins: FramePinSummary[];
  nets: FrameNetSummary[];
  supportSegments: FrameSegment[];
  wireDiaMm: number;
  minMetalGapMm: number;
  prevParams?: FrameParams | null;
  isKinetic?: boolean;
};

type StyleFrameContext = {
  frameNetIndex: number;
  planesMm: [number, number];
  x0Mm: number;
  x1Mm: number;
  y0Mm: number;
  y1Mm: number;
  spineYMm: number;
  archHalfWidthMm: number;
  bendRadiusMm: number;
  wireRadiusMm: number;
  minMetalGapMm: number;
  obbs: PartObb[];
  foreignLegs: FrameSegment[];
  supportSegments: FrameSegment[];
  isKinetic?: boolean;
};

export type StyleFrameBuilder = (ctx: ExtendedStyleFrameContext) => FrameResult;

export type StyleSpec = {
  bendRadiusMm: number;
  buildGroundFrame: StyleFrameBuilder;
};

export const FLOOR_Z_MM = -12.0;
const PLANE_FLOOR_LIMIT_MM = -9.0;
const UPPER_PLANE_DROP_MM = 1.9;
const LOWER_PLANE_DROP_MM = 4.2;
const PLANE_HYSTERESIS_MM = 2.5;

const FRAME_MARGIN_MM = 5.0;
const FRAME_STEP_MM = 5.0;
const ARCS_FRAME_STEP_MM = 3.0;
const FRAME_HYSTERESIS_MM = 2.0;
const RING_BELOW_LOWER_PLANE_MM = 2.0;
/** Keeps minimal-style end arch legs >= 3.5 mm tall so bends stay >= 3 mm from the cut ends. */
const RING_MIN_Z_MM = FLOOR_Z_MM + 3.5;
const ARCH_MIN_HALF_WIDTH_MM = 6.0;
const ARCH_MAX_HALF_WIDTH_MM = 12.0;
const ARCH_WIDTH_STEP_MM = 2.5;
const BODY_CLEAR_MM = 0.5;

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function quantizeLower(raw: number, prev: number | undefined, stepMm = FRAME_STEP_MM): number {
  if (prev === undefined) return Math.floor(raw / FRAME_STEP_MM) * FRAME_STEP_MM;
  if (raw >= prev && raw <= prev + stepMm + FRAME_HYSTERESIS_MM) return prev;
  return prev + Math.floor((raw - prev) / stepMm) * stepMm;
}

function quantizeUpper(raw: number, prev: number | undefined, stepMm = FRAME_STEP_MM): number {
  if (prev === undefined) return Math.ceil(raw / FRAME_STEP_MM) * FRAME_STEP_MM;
  if (raw <= prev && raw >= prev - stepMm - FRAME_HYSTERESIS_MM) return prev;
  return prev + Math.ceil((raw - prev) / stepMm) * stepMm;
}

function quantizeNearest(raw: number, prev: number | undefined, stepMm = FRAME_STEP_MM): number {
  if (prev !== undefined && Math.abs(raw - prev) <= stepMm * 0.5 + FRAME_HYSTERESIS_MM) {
    return prev;
  }
  return Math.round(raw / stepMm) * stepMm;
}

function roundClosedPolyline(points: V3[], radiusMm: number, arcSamples: number): {
  poly: V3[];
  cornerMidpoints: V3[];
} {
  const ring = points.slice(0, -1);
  const count = ring.length;
  const output: V3[] = [];
  const cornerMidpoints: V3[] = [];

  for (let idx = 0; idx < count; idx++) {
    const prev = ring[(idx + count - 1) % count];
    const corner = ring[idx];
    const next = ring[(idx + 1) % count];
    const lenPrev = Math.hypot(corner[0] - prev[0], corner[1] - prev[1], corner[2] - prev[2]);
    const lenNext = Math.hypot(next[0] - corner[0], next[1] - corner[1], next[2] - corner[2]);
    const trim = Math.min(radiusMm, lenPrev * 0.45, lenNext * 0.45);
    if (trim < 0.05) {
      output.push(corner);
      cornerMidpoints.push(corner);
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
    const midIdx = arcSamples >> 1;
    for (let step = 0; step <= arcSamples; step++) {
      const t = step / arcSamples;
      const u = 1 - t;
      const w0 = u * u;
      const w1 = Math.SQRT2 * u * t;
      const w2 = t * t;
      const wSum = w0 + w1 + w2;
      const pt: V3 = [
        (w0 * startPt[0] + w1 * corner[0] + w2 * endPt[0]) / wSum,
        (w0 * startPt[1] + w1 * corner[1] + w2 * endPt[1]) / wSum,
        (w0 * startPt[2] + w1 * corner[2] + w2 * endPt[2]) / wSum,
      ];
      output.push(pt);
      if (step === midIdx) cornerMidpoints.push(pt);
    }
  }
  output.push(output[0]);
  return { poly: output, cornerMidpoints };
}

function roundOpenPolyline(points: V3[], radiusMm: number, arcSamples: number): V3[] {
  if (points.length < 3 || radiusMm < 0.05) return points;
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
        (w0 * startPt[0] + w1 * corner[0] + w2 * endPt[0]) / wSum,
        (w0 * startPt[1] + w1 * corner[1] + w2 * endPt[1]) / wSum,
        (w0 * startPt[2] + w1 * corner[2] + w2 * endPt[2]) / wSum,
      ]);
    }
  }
  output.push(points[points.length - 1]);
  return output;
}

function segmentClearOfObstacles(
  start: V3,
  end: V3,
  wireRadiusMm: number,
  minMetalGapMm: number,
  obbs: PartObb[],
  foreignLegs: FrameSegment[],
  supportSegments: FrameSegment[],
): boolean {
  const bodyMargin = wireRadiusMm + BODY_CLEAR_MM;
  for (let idx = 0; idx < obbs.length; idx++) {
    if (segmentHitsObb(start[0], start[1], start[2], end[0], end[1], end[2], obbs[idx], bodyMargin)) {
      return false;
    }
  }
  const eps = 1e-4;
  for (let idx = 0; idx < foreignLegs.length; idx++) {
    const leg = foreignLegs[idx];
    const dist = segmentMinDist3(
      start[0], start[1], start[2], end[0], end[1], end[2],
      leg.start[0], leg.start[1], leg.start[2], leg.end[0], leg.end[1], leg.end[2],
    );
    if (dist - wireRadiusMm - leg.radiusMm < minMetalGapMm - eps) return false;
  }
  for (let idx = 0; idx < supportSegments.length; idx++) {
    const sup = supportSegments[idx];
    const dist = segmentMinDist3(
      start[0], start[1], start[2], end[0], end[1], end[2],
      sup.start[0], sup.start[1], sup.start[2], sup.end[0], sup.end[1], sup.end[2],
    );
    if (dist - wireRadiusMm - sup.radiusMm < minMetalGapMm - eps) return false;
  }
  return true;
}

function pathsClearOfObstacles(
  paths: V3[][],
  wireRadiusMm: number,
  minMetalGapMm: number,
  obbs: PartObb[],
  foreignLegs: FrameSegment[],
  supportSegments: FrameSegment[],
): boolean {
  for (const poly of paths) {
    for (let idx = 0; idx < poly.length - 1; idx++) {
      if (!segmentClearOfObstacles(poly[idx], poly[idx + 1], wireRadiusMm, minMetalGapMm, obbs, foreignLegs, supportSegments)) {
        return false;
      }
    }
  }
  return true;
}

/** Two shared run heights: 1.5 mm and 4 mm under the lowest connected pin, never below -9 mm. */
export function computeSharedPlanes(
  pins: FramePinSummary[],
  prevPlanes?: [number, number],
): [number, number] {
  let lowestPinZ = Infinity;
  for (const pin of pins) {
    if (pin.netIndex >= 0 && pin.tip[2] < lowestPinZ) {
      lowestPinZ = pin.tip[2];
    }
  }
  if (!Number.isFinite(lowestPinZ)) lowestPinZ = 0;

  const rawUpper = round3(Math.max(PLANE_FLOOR_LIMIT_MM, lowestPinZ - UPPER_PLANE_DROP_MM));
  const rawLower = round3(Math.max(PLANE_FLOOR_LIMIT_MM, lowestPinZ - LOWER_PLANE_DROP_MM));

  if (
    prevPlanes &&
    prevPlanes[0] <= lowestPinZ - 0.8 &&
    Math.abs(rawUpper - prevPlanes[0]) <= PLANE_HYSTERESIS_MM
  ) {
    return [prevPlanes[0], prevPlanes[1]];
  }
  return [rawUpper, rawLower];
}

function pushRingOutOfCollisions(
  x0Start: number,
  x1Start: number,
  y0Start: number,
  y1Start: number,
  ringZ: number,
  ctx: StyleFrameContext,
  stepMm = 3.0,
): { x0Mm: number; x1Mm: number; y0Mm: number; y1Mm: number } {
  let x0Mm = x0Start, x1Mm = x1Start, y0Mm = y0Start, y1Mm = y1Start;
  for (let attempt = 0; attempt < 5; attempt++) {
    const rect: V3[] = [
      [x0Mm, y0Mm, ringZ],
      [x1Mm, y0Mm, ringZ],
      [x1Mm, y1Mm, ringZ],
      [x0Mm, y1Mm, ringZ],
      [x0Mm, y0Mm, ringZ],
    ];
    if (pathsClearOfObstacles([rect], ctx.wireRadiusMm, ctx.minMetalGapMm, ctx.obbs, ctx.foreignLegs, ctx.supportSegments)) {
      break;
    }
    x0Mm -= stepMm;
    x1Mm += stepMm;
    y0Mm -= stepMm;
    y1Mm += stepMm;
  }
  return { x0Mm, x1Mm, y0Mm, y1Mm };
}

/** 'arcs' style: a rounded rectangle lying flat on the table. */
export function buildArcsFrame(ctx: StyleFrameContext): FrameResult {
  const ringZ = round3(FLOOR_Z_MM + ctx.wireRadiusMm);
  const { x0Mm, x1Mm, y0Mm, y1Mm } = pushRingOutOfCollisions(ctx.x0Mm, ctx.x1Mm, ctx.y0Mm, ctx.y1Mm, ringZ, ctx);

  const rawRing: V3[] = [
    [x0Mm, y0Mm, ringZ],
    [x1Mm, y0Mm, ringZ],
    [x1Mm, y1Mm, ringZ],
    [x0Mm, y1Mm, ringZ],
    [x0Mm, y0Mm, ringZ],
  ];
  const { poly: roundedRing } = roundClosedPolyline(rawRing, ctx.bendRadiusMm, 8);
  const trim = Math.min(ctx.bendRadiusMm, (x1Mm - x0Mm) * 0.45, (y1Mm - y0Mm) * 0.45);
  const connectSegments: [V3, V3][] = [
    [[x0Mm + trim, y0Mm, ringZ], [x1Mm - trim, y0Mm, ringZ]],
    [[x1Mm, y0Mm + trim, ringZ], [x1Mm, y1Mm - trim, ringZ]],
    [[x1Mm - trim, y1Mm, ringZ], [x0Mm + trim, y1Mm, ringZ]],
    [[x0Mm, y1Mm - trim, ringZ], [x0Mm, y0Mm + trim, ringZ]],
  ];

  return {
    frameNetIndex: ctx.frameNetIndex,
    planesMm: ctx.planesMm,
    params: {
      style: 'arcs',
      x0Mm, x1Mm, y0Mm, y1Mm,
      spineYMm: ctx.spineYMm,
      spineZMm: ringZ,
      archHalfWidthMm: ctx.archHalfWidthMm,
      planesMm: ctx.planesMm,
    },
    rawPaths: [rawRing],
    finalPaths: [roundedRing],
    connectSegments,
    joints: [],
  };
}

/** 'minimal' style: one straight spine under the ground pins between two end arches. */
export function buildMinimalFrame(ctx: StyleFrameContext): FrameResult {
  const minSpineZ = ctx.isKinetic ? FLOOR_Z_MM + 1.5 : RING_MIN_Z_MM;
  const baseSpineZ = round3(Math.max(minSpineZ, ctx.planesMm[1] - RING_BELOW_LOWER_PLANE_MM));
  let spineYMm = ctx.spineYMm;
  let spineZMm = baseSpineZ;
  const zOffsets = [0, -1.0, -2.0, 1.5, 2.0];
  const yOffsets = [0, -5, 5, -10, 10, -15, 15];

  let foundClear = false;
  for (const dy of yOffsets) {
    const candY = ctx.spineYMm + dy;
    for (const dz of zOffsets) {
      const candZ = round3(Math.max(minSpineZ, baseSpineZ + dz));
      if (segmentClearOfObstacles(
        [ctx.x0Mm, candY, candZ],
        [ctx.x1Mm, candY, candZ],
        ctx.wireRadiusMm,
        ctx.minMetalGapMm,
        ctx.obbs,
        ctx.foreignLegs,
        ctx.supportSegments,
      )) {
        spineYMm = candY;
        spineZMm = candZ;
        foundClear = true;
        break;
      }
    }
    if (foundClear) break;
  }

  const spine: V3[] = [[ctx.x0Mm, spineYMm, spineZMm], [ctx.x1Mm, spineYMm, spineZMm]];
  const archHeightMm = spineZMm - FLOOR_Z_MM;
  const footSplayY = archHeightMm < 3.5 ? round3(Math.sqrt(Math.max(0, 4.0 * 4.0 - archHeightMm * archHeightMm))) : 0;
  const topHalfWidth = footSplayY > 0 ? Math.max(4.0, round3(ctx.archHalfWidthMm - footSplayY)) : ctx.archHalfWidthMm;
  const footHalfWidth = round3(topHalfWidth + footSplayY);
  const leftArchRaw: V3[] = [
    [ctx.x0Mm, round3(spineYMm - footHalfWidth), FLOOR_Z_MM],
    [ctx.x0Mm, round3(spineYMm - topHalfWidth), spineZMm],
    [ctx.x0Mm, round3(spineYMm + topHalfWidth), spineZMm],
    [ctx.x0Mm, round3(spineYMm + footHalfWidth), FLOOR_Z_MM],
  ];
  const rightArchRaw: V3[] = [
    [ctx.x1Mm, round3(spineYMm - footHalfWidth), FLOOR_Z_MM],
    [ctx.x1Mm, round3(spineYMm - topHalfWidth), spineZMm],
    [ctx.x1Mm, round3(spineYMm + topHalfWidth), spineZMm],
    [ctx.x1Mm, round3(spineYMm + footHalfWidth), FLOOR_Z_MM],
  ];
  const archRadius = Math.min(ctx.bendRadiusMm, ctx.archHalfWidthMm * 0.45);
  const leftArchFinal = roundOpenPolyline(leftArchRaw, archRadius, 4);
  const rightArchFinal = roundOpenPolyline(rightArchRaw, archRadius, 4);

  return {
    frameNetIndex: ctx.frameNetIndex,
    planesMm: ctx.planesMm,
    params: {
      style: 'minimal',
      x0Mm: ctx.x0Mm,
      x1Mm: ctx.x1Mm,
      y0Mm: ctx.y0Mm,
      y1Mm: ctx.y1Mm,
      spineYMm,
      spineZMm,
      archHalfWidthMm: ctx.archHalfWidthMm,
      planesMm: ctx.planesMm,
    },
    rawPaths: [spine, leftArchRaw, rightArchRaw],
    finalPaths: [spine, leftArchFinal, rightArchFinal],
    connectSegments: [[spine[0], spine[1]]],
    joints: [
      [ctx.x0Mm, spineYMm, spineZMm],
      [ctx.x1Mm, spineYMm, spineZMm],
      leftArchRaw[0],
      leftArchRaw[3],
      rightArchRaw[0],
      rightArchRaw[3],
    ],
  };
}

/** Single lookup table holding each style's bend radius and ground-frame builder function. */
export const STYLES: Record<RouterStyle, StyleSpec> = {
  minimal:    { bendRadiusMm: 2.5, buildGroundFrame: buildMinimalFrame },
  arcs:       { bendRadiusMm: 7.0, buildGroundFrame: buildArcsFrame },
  hoop:       { bendRadiusMm: 2.5, buildGroundFrame: buildHoopFrame },
  lighthouse: { bendRadiusMm: 2.5, buildGroundFrame: buildLighthouseFrame },
  compact:    { bendRadiusMm: 1.5, buildGroundFrame: buildCompactFrame },
  box:        { bendRadiusMm: 3.0, buildGroundFrame: buildBoxFrame },
};

/**
 * Construct the style's ground frame live from the current part positions, with 5 mm quantization
 * and hysteresis so dragging stretches the frame calmly instead of shimmering or flipping shapes.
 */
export function buildFrame(input: FrameBuildInput): FrameResult {
  const { style, obbs, keepOutObbs, pins, nets, supportSegments, wireDiaMm, minMetalGapMm, prevParams } = input;
  const allObbs = keepOutObbs && keepOutObbs.length > 0 ? [...obbs, ...keepOutObbs] : obbs;
  const wireRadiusMm = wireDiaMm * 0.5;
  const styleSpec = STYLES[style];
  const prev = prevParams && prevParams.style === style ? prevParams : undefined;
  const planesMm = computeSharedPlanes(pins, prev?.planesMm);

  // Choose the largest ground net; refuse any net that touches a bare 18650 lithium cell.
  let frameNetIndex = -1;
  let bestPinCount = -1;
  for (let idx = 0; idx < nets.length; idx++) {
    const net = nets[idx];
    if (net.kind !== 'gnd') continue;
    if (net.pinCount > bestPinCount) {
      bestPinCount = net.pinCount;
      frameNetIndex = idx;
    }
  }
  if (frameNetIndex === -1 || nets[frameNetIndex].touchesCell18650) {
    return {
      frameNetIndex: -1,
      planesMm,
      params: null,
      rawPaths: [],
      finalPaths: [],
      connectSegments: [],
      joints: [],
    };
  }

  // Also find the primary plus net (for 'box' cube crown)
  let plusNetIndex = -1;
  let bestPlusCount = 1;
  for (let idx = 0; idx < nets.length; idx++) {
    const net = nets[idx];
    if (net.kind !== 'pwr' || net.touchesCell18650) continue;
    if (net.pinCount > bestPlusCount) {
      bestPlusCount = net.pinCount;
      plusNetIndex = idx;
    }
  }

  let rawMinX = Infinity, rawMaxX = -Infinity;
  let rawMinY = Infinity, rawMaxY = -Infinity;
  let maxSolidZ = 8;
  for (const obb of obbs) {
    const wb = obb.worldBody;
    if (wb[0] < rawMinX) rawMinX = wb[0];
    if (wb[1] > rawMaxX) rawMaxX = wb[1];
    if (wb[2] < rawMinY) rawMinY = wb[2];
    if (wb[3] > rawMaxY) rawMaxY = wb[3];
    if (wb[5] > maxSolidZ) maxSolidZ = wb[5];
  }
  for (const pin of pins) {
    if (pin.netIndex < 0) continue;
    if (pin.tip[0] < rawMinX) rawMinX = pin.tip[0];
    if (pin.tip[0] > rawMaxX) rawMaxX = pin.tip[0];
    if (pin.tip[1] < rawMinY) rawMinY = pin.tip[1];
    if (pin.tip[1] > rawMaxY) rawMaxY = pin.tip[1];
  }
  if (!Number.isFinite(rawMinX)) {
    rawMinX = -10; rawMaxX = 10; rawMinY = -10; rawMaxY = 10;
  }

  const boxStepMm = style === 'arcs' ? ARCS_FRAME_STEP_MM : (prev ? 3.5 : FRAME_STEP_MM);
  const x0Mm = quantizeLower(rawMinX - FRAME_MARGIN_MM, prev?.x0Mm, boxStepMm);
  const x1Mm = quantizeUpper(rawMaxX + FRAME_MARGIN_MM, prev?.x1Mm, boxStepMm);
  const y0Mm = quantizeLower(rawMinY - FRAME_MARGIN_MM, prev?.y0Mm, boxStepMm);
  const y1Mm = quantizeUpper(rawMaxY + FRAME_MARGIN_MM, prev?.y1Mm, boxStepMm);

  const foreignLegs: FrameSegment[] = [];
  const plusForeignLegs: FrameSegment[] = [];
  for (const pin of pins) {
    if (pin.netIndex !== frameNetIndex) {
      for (const leg of pin.legs) foreignLegs.push(leg);
    }
    if (pin.netIndex !== plusNetIndex) {
      for (const leg of pin.legs) plusForeignLegs.push(leg);
    }
  }

  const gndPinYs = pins
    .filter(pin => pin.netIndex === frameNetIndex)
    .map(pin => pin.tip[1])
    .sort((a, b) => a - b);
  const rawSpineY = gndPinYs.length > 0 ? gndPinYs[gndPinYs.length >> 1] : (y0Mm + y1Mm) * 0.5;
  const spineYMm = quantizeNearest(rawSpineY, prev?.spineYMm, prev ? 3.5 : FRAME_STEP_MM);

  const rawArchHalfW = Math.max(ARCH_MIN_HALF_WIDTH_MM, Math.min(ARCH_MAX_HALF_WIDTH_MM, (y1Mm - y0Mm) / 3));
  const archHalfWidthMm = Math.max(
    ARCH_MIN_HALF_WIDTH_MM,
    Math.min(ARCH_MAX_HALF_WIDTH_MM, quantizeNearest(rawArchHalfW, prev?.archHalfWidthMm, ARCH_WIDTH_STEP_MM)),
  );

  return styleSpec.buildGroundFrame({
    style,
    frameNetIndex,
    plusNetIndex,
    planesMm,
    x0Mm,
    x1Mm,
    y0Mm,
    y1Mm,
    rawMinX,
    rawMaxX,
    rawMinY,
    rawMaxY,
    maxSolidZ,
    spineYMm,
    archHalfWidthMm,
    bendRadiusMm: styleSpec.bendRadiusMm,
    wireRadiusMm,
    minMetalGapMm,
    obbs: allObbs,
    pins: pins.map(p => ({
      partId: p.partId ?? '',
      partType: p.partType ?? '',
      pinName: p.pinName ?? '',
      netIndex: p.netIndex,
      tip: p.tip,
      legs: p.legs,
    })),
    foreignLegs,
    plusForeignLegs,
    supportSegments,
    isKinetic: input.isKinetic,
  });
}
