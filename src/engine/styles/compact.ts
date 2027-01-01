// 'compact' style: parts packed close, tight multi-layer routing directly underneath,
// and a minimal-margin raised ground mezzanine on four short corner standoffs (smallest XY footprint).
import type { Parts, Spec, V3 } from '../../types.ts';
import type { FrameResult } from '../frame.ts';
import { FLOOR_Z_MM, polylinesClearContext, r3, roundClosedCorners, type StyleFrameContext, type StyleSuitability } from './types.ts';

const COMPACT_MARGIN_MM = 2.4;
const COMPACT_BEND_RADIUS_MM = 1.5;

export function checkCompactSuitability(spec: Spec, _partsMeta: Parts): StyleSuitability {
  if (spec.parts.some(p => p.type === 'cell18650')) {
    return { ok: false, reason: 'Bare lithium cell cannot use an exposed ground frame.' };
  }
  const hasGnd = spec.nets.some(n => /gnd|vss|0v/i.test(n.name) && n.pins.length >= 2);
  if (!hasGnd) {
    return { ok: false, reason: 'Needs a ground net to form the under-deck frame.' };
  }
  return { ok: true };
}

export function buildCompactFrame(ctx: StyleFrameContext): FrameResult {
  // Tighter margin around parts & pins than standard Spine/Frame so XY footprint is minimized!
  let x0Mm = r3(Math.floor((ctx.rawMinX - COMPACT_MARGIN_MM) / 2.5) * 2.5);
  let x1Mm = r3(Math.ceil((ctx.rawMaxX + COMPACT_MARGIN_MM) / 2.5) * 2.5);
  let y0Mm = r3(Math.floor((ctx.rawMinY - COMPACT_MARGIN_MM) / 2.5) * 2.5);
  let y1Mm = r3(Math.ceil((ctx.rawMaxY + COMPACT_MARGIN_MM) / 2.5) * 2.5);

  // Raised mezzanine deck directly beneath the lower shared routing plane
  const deckZ = r3(Math.max(FLOOR_Z_MM + 2.2, ctx.planesMm[1] - 1.8));

  for (let attempt = 0; attempt < 5; attempt++) {
    const rect: V3[] = [
      [x0Mm, y0Mm, deckZ],
      [x1Mm, y0Mm, deckZ],
      [x1Mm, y1Mm, deckZ],
      [x0Mm, y1Mm, deckZ],
      [x0Mm, y0Mm, deckZ],
    ];
    const posts: V3[][] = [
      [[x0Mm, y0Mm, deckZ], [x0Mm, y0Mm, FLOOR_Z_MM]],
      [[x1Mm, y0Mm, deckZ], [x1Mm, y0Mm, FLOOR_Z_MM]],
      [[x1Mm, y1Mm, deckZ], [x1Mm, y1Mm, FLOOR_Z_MM]],
      [[x0Mm, y1Mm, deckZ], [x0Mm, y1Mm, FLOOR_Z_MM]],
    ];
    if (polylinesClearContext([rect, ...posts], ctx.wireRadiusMm, ctx.minMetalGapMm, ctx.obbs, ctx.foreignLegs, ctx.supportSegments)) {
      break;
    }
    x0Mm = r3(x0Mm - 2.0);
    x1Mm = r3(x1Mm + 2.0);
    y0Mm = r3(y0Mm - 2.0);
    y1Mm = r3(y1Mm + 2.0);
  }

  const trim = Math.min(COMPACT_BEND_RADIUS_MM, (x1Mm - x0Mm) * 0.35, (y1Mm - y0Mm) * 0.35);
  const rawRing: V3[] = [
    [x0Mm, y0Mm, deckZ],
    [x1Mm, y0Mm, deckZ],
    [x1Mm, y1Mm, deckZ],
    [x0Mm, y1Mm, deckZ],
    [x0Mm, y0Mm, deckZ],
  ];
  const roundedRing = roundClosedCorners(rawRing, trim, 4);

  // Place the 4 short vertical standoffs at the straight-edge starts (x0Mm + trim, y0Mm) etc. so every post welds cleanly!
  const legSpots: V3[] = [
    [r3(x0Mm + trim), y0Mm, deckZ],
    [r3(x1Mm - trim), y0Mm, deckZ],
    [r3(x1Mm - trim), y1Mm, deckZ],
    [r3(x0Mm + trim), y1Mm, deckZ],
  ];
  const legs: V3[][] = legSpots.map(top => [top, [top[0], top[1], FLOOR_Z_MM]]);
  const connectSegments: [V3, V3][] = [
    [[r3(x0Mm + trim), y0Mm, deckZ], [r3(x1Mm - trim), y0Mm, deckZ]],
    [[x1Mm, r3(y0Mm + trim), deckZ], [x1Mm, r3(y1Mm - trim), deckZ]],
    [[r3(x1Mm - trim), y1Mm, deckZ], [r3(x0Mm + trim), y1Mm, deckZ]],
    [[x0Mm, r3(y1Mm - trim), deckZ], [x0Mm, r3(y0Mm + trim), deckZ]],
  ];
  const joints: V3[] = [
    ...legSpots,
    ...legSpots.map(([lx, ly]): V3 => [lx, ly, FLOOR_Z_MM]),
  ];

  return {
    frameNetIndex: ctx.frameNetIndex,
    planesMm: ctx.planesMm,
    params: {
      style: 'compact',
      x0Mm, x1Mm, y0Mm, y1Mm,
      spineYMm: ctx.spineYMm,
      spineZMm: deckZ,
      archHalfWidthMm: ctx.archHalfWidthMm,
      planesMm: ctx.planesMm,
    },
    rawPaths: [rawRing, ...legs],
    finalPaths: [roundedRing, ...legs],
    connectSegments,
    joints,
  };
}
