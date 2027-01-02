// 'lighthouse' style: each grounded LED stands high on an open tapered brass lattice mast,
// and the mast itself IS that LED's ground wire. Never builds empty towers when no LED is grounded.
import type { Parts, Spec, V3 } from '../../types.ts';
import type { FrameResult } from '../frame.ts';
import { segmentMinDist3 } from '../obb.ts';
import {
  FLOOR_Z_MM,
  polylinesClearContext,
  r3,
  roundOpenCorners,
  segmentClearsContext,
  type StyleFrameContext,
  type StylePinDetail,
  type StyleSuitability,
} from './types.ts';

export const LIGHTHOUSE_MAST_LIFTS_MM = [32.0, 22.0, 42.0, 27.0, 37.0] as const;
const MIN_LED_SEPARATION_MM = 4.2;
/** Keeps minimal-style end arch legs >= 3.5 mm tall so bends stay >= 3 mm from the cut ends. */
const MIN_SPINE_Z_MM = FLOOR_Z_MM + 3.5;
/** Minimum base circumradius whose equilateral triangle side (r * sqrt(3)) is >= 10.2 mm. */
const MIN_BASE_RADIUS_MM = 5.95;
const DEFAULT_BASE_RADIUS_MM = 6.3;
/** Grounded LEDs closer than this share one lattice mast so neighbouring masts never collide. */
const SHARE_MAST_DIST_MM = 13.0;
const MIN_STRUT_MM = 10.5;
const MIN_BAY_HEIGHT_MM = 10.8;

const isLedPartType = (type: string) => type === 'led' || type.startsWith('kc-led-');

const dist3 = (a: V3, b: V3): number => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
const lerp3 = (a: V3, b: V3, t: number): V3 => [
  r3(a[0] + (b[0] - a[0]) * t),
  r3(a[1] + (b[1] - a[1]) * t),
  r3(a[2] + (b[2] - a[2]) * t),
];

/** Finds the largest ground net name in a spec (excluding any net touching a bare 18650). */
export function primaryGroundNetName(spec: Spec): string | null {
  const cellIds = new Set(spec.parts.filter(p => p.type === 'cell18650').map(p => p.id));
  let bestName: string | null = null;
  let bestCount = 1;
  for (const net of spec.nets) {
    if (!/gnd|vss|0v/i.test(net.name)) continue;
    if (net.pins.some(([pid]) => cellIds.has(pid))) continue;
    if (net.pins.length > bestCount) {
      bestCount = net.pins.length;
      bestName = net.name;
    }
  }
  return bestName;
}

export function groundedLedPartIds(spec: Spec): string[] {
  const gndName = primaryGroundNetName(spec);
  if (!gndName) return [];
  const gndNet = spec.nets.find(n => n.name === gndName);
  if (!gndNet) return [];
  const onGnd = new Set(gndNet.pins.map(([pid]) => pid));
  return spec.parts
    .filter(p => isLedPartType(p.type) && onGnd.has(p.id))
    .map(p => p.id);
}

export function checkLighthouseSuitability(spec: Spec, _partsMeta: Parts): StyleSuitability {
  if (spec.parts.some(p => p.type === 'cell18650')) {
    return { ok: false, reason: 'Bare lithium cell cannot use exposed ground masts.' };
  }
  const ledIds = groundedLedPartIds(spec);
  if (ledIds.length === 0) {
    return { ok: false, reason: 'No LED connects to ground here, and Lighthouse never builds empty towers.' };
  }
  const ledParts = ledIds
    .map(id => spec.parts.find(p => p.id === id))
    .filter((p): p is NonNullable<typeof p> => Boolean(p));

  for (let i = 0; i < ledParts.length; i++) {
    for (let j = i + 1; j < ledParts.length; j++) {
      const distXY = Math.hypot(ledParts[i].pos[0] - ledParts[j].pos[0], ledParts[i].pos[1] - ledParts[j].pos[1]);
      if (Boolean(spec.config?.placed) && distXY < MIN_LED_SEPARATION_MM) {
        return { ok: false, reason: 'Two LEDs sit closer than 4.2 mm, so their lighthouse masts would grow into each other.' };
      }
    }
  }
  return { ok: true };
}

type MastGeometry = {
  rawPaths: V3[][];
  finalPaths: V3[][];
  joints: V3[];
  baseCenter: [number, number];
  baseRadius: number;
};

/**
 * Picks one buildable straight tie (>= 10.5 mm, 0 bends) connecting a mast leg at spineZ
 * (or a base foot at FLOOR_Z_MM) cleanly onto the ground spine.
 */
function buildSpineTie(
  legs: [V3, V3][],
  spineMinX: number,
  spineMaxX: number,
  spineY: number,
  spineZ: number,
  ctx: StyleFrameContext,
  ownObbs: StyleFrameContext['obbs'],
  otherMastPaths: V3[][],
): { raw: V3[]; final: V3[]; joints: V3[]; clear: boolean } | null {
  const clearsOtherMasts = (a: V3, b: V3): boolean => {
    for (const poly of otherMastPaths) {
      for (let i = 0; i < poly.length - 1; i++) {
        const d = segmentMinDist3(a[0], a[1], a[2], b[0], b[1], b[2], poly[i][0], poly[i][1], poly[i][2], poly[i + 1][0], poly[i + 1][1], poly[i + 1][2]);
        if (d < 1.5) return false;
      }
    }
    return true;
  };
  // Check whether any leg already crosses the spine directly.
  for (const [foot, apex] of legs) {
    const tSpine = (spineZ - foot[2]) / (apex[2] - foot[2]);
    if (tSpine < 0 || tSpine > 1) continue;
    const pt = lerp3(foot, apex, tSpine);
    if (Math.abs(pt[1] - spineY) < 0.08 && pt[0] >= spineMinX - 0.08 && pt[0] <= spineMaxX + 0.08) {
      return { raw: [], final: [], joints: [pt], clear: true };
    }
  }

  type TieCand = { a: V3; b: V3; len: number };
  const flatCandidates: TieCand[] = [];
  const slantedCandidates: TieCand[] = [];
  const xLo = spineMinX + 0.5;
  const xHi = spineMaxX - 0.5;
  const clampX = (x: number) => r3(Math.max(xLo, Math.min(xHi, x)));

  // Prefer horizontal straight ties at exact z = spineZ (zero vertical jog, zero bends, clear of routing volume).
  for (const [foot, apex] of legs) {
    const tSpine = (spineZ - foot[2]) / (apex[2] - foot[2]);
    const anchor = tSpine >= 0 && tSpine <= 1 ? lerp3(foot, apex, tSpine) : foot;
    const perpX = clampX(anchor[0]);
    const perpPt: V3 = [perpX, spineY, spineZ];
    const perpLen = dist3(anchor, perpPt);
    if (perpLen >= MIN_STRUT_MM) {
      flatCandidates.push({ a: perpPt, b: anchor, len: perpLen });
    }
    const needDx = perpLen < MIN_STRUT_MM ? Math.sqrt(Math.max(0, (MIN_STRUT_MM + 0.5) ** 2 - perpLen ** 2)) : 6.0;
    for (const dx of [needDx, -needDx, needDx + 4, -(needDx + 4), needDx + 9, -(needDx + 9)]) {
      const sx = clampX(anchor[0] + dx);
      const sp: V3 = [sx, spineY, spineZ];
      const len = dist3(anchor, sp);
      if (len >= MIN_STRUT_MM) flatCandidates.push({ a: sp, b: anchor, len });
    }
    // Secondary tier: straight slanted tie from the table foot up to the spine.
    for (const dx of [0, 10, -10, 15, -15]) {
      const sx = clampX(foot[0] + dx);
      const sp: V3 = [sx, spineY, spineZ];
      const len = dist3(foot, sp);
      if (len >= MIN_STRUT_MM) slantedCandidates.push({ a: sp, b: foot, len });
    }
  }

  flatCandidates.sort((u, v) => u.len - v.len);
  slantedCandidates.sort((u, v) => u.len - v.len);
  const candidates = [...flatCandidates, ...slantedCandidates];
  for (const c of candidates) {
    if (
      clearsOtherMasts(c.a, c.b) &&
      segmentClearsContext(c.a, c.b, ctx.wireRadiusMm, ctx.minMetalGapMm, ownObbs, ctx.foreignLegs, ctx.supportSegments)
    ) {
      return { raw: [c.a, c.b], final: [c.a, c.b], joints: [c.a, c.b], clear: true };
    }
  }

  // Fallback: shortest 2-segment tie at z = spineZ with both legs >= 4.5 mm (rounded only in finalPaths).
  for (const [foot, apex] of legs) {
    const tSpine = (spineZ - foot[2]) / (apex[2] - foot[2]);
    const anchor = tSpine >= 0 && tSpine <= 1 ? lerp3(foot, apex, tSpine) : foot;
    for (const sign of [1, -1]) {
      for (const offset of [6.0, 10.0, 15.0]) {
        const elbowX = clampX(anchor[0] + sign * offset);
        const elbow: V3 = [elbowX, anchor[1], spineZ];
        const sp: V3 = [elbowX, spineY, spineZ];
        if (dist3(anchor, elbow) < 4.5 || dist3(elbow, sp) < 4.5) continue;
        const raw: V3[] = [sp, elbow, anchor];
        if (
          clearsOtherMasts(sp, elbow) &&
          clearsOtherMasts(elbow, anchor) &&
          polylinesClearContext([raw], ctx.wireRadiusMm, ctx.minMetalGapMm, ownObbs, ctx.foreignLegs, ctx.supportSegments)
        ) {
          return { raw, final: roundOpenCorners(raw, 2.0, 4), joints: [sp, anchor], clear: true };
        }
      }
    }
  }

  if (candidates.length > 0) {
    const c = candidates[0];
    return { raw: [c.a, c.b], final: [c.a, c.b], joints: [c.a, c.b], clear: false };
  }
  return null;
}

/**
 * Builds one symmetric 3-post tapered triangular lattice mast whose pieces all obey real hand-bend limits:
 * - 3 straight tapered corner legs rising from FLOOR_Z_MM to the LED cathode tip (30-51 mm, 0 bends),
 * - horizontal triangular ring(s) only at heights where every triangle side is >= 10.2 mm,
 * - alternating diagonal face braces (>= 11 mm each) climbing 2 or 3 bays up all 3 faces,
 * - 1 straight tie (>= 10.5 mm) onto the ground spine, plus straight >= 10.5 mm branches for any shared neighbour LEDs.
 */
function buildSingleMast(
  apexTip: V3,
  extraPins: StylePinDetail[],
  baseCenter: [number, number],
  angleRad: number,
  baseRadiusMm: number,
  spineMinX: number,
  spineMaxX: number,
  spineY: number,
  spineZ: number,
  ctx: StyleFrameContext,
  primaryObbs: StyleFrameContext['obbs'],
  otherMastPaths: V3[][],
  skipTieIfBlocked: boolean,
): { geom: MastGeometry; clear: boolean } {
  const [cx, cy] = baseCenter;
  const totalHeight = apexTip[2] - FLOOR_Z_MM;
  // End the lattice bays 5-7 mm below the apex so the 3 straight legs converge cleanly to the LED leg like a spire.
  const spireDrop = Math.min(7.0, Math.max(4.5, totalHeight * 0.16));
  const latticeHeight = Math.max(MIN_BAY_HEIGHT_MM, totalHeight - spireDrop);
  const bays = Math.max(2, Math.min(3, Math.floor(latticeHeight / MIN_BAY_HEIGHT_MM)));

  const feet: V3[] = [0, 1, 2].map(c => {
    const a = angleRad + (c * 2 * Math.PI) / 3;
    return [r3(cx + Math.cos(a) * baseRadiusMm), r3(cy + Math.sin(a) * baseRadiusMm), FLOOR_Z_MM];
  });
  const legs: [V3, V3][] = feet.map(foot => [foot, apexTip]);

  const levels: V3[][] = [];
  for (let i = 0; i <= bays; i++) {
    const z = FLOOR_Z_MM + (latticeHeight * i) / bays;
    const t = (z - FLOOR_Z_MM) / totalHeight;
    levels.push(legs.map(([foot, apex]) => lerp3(foot, apex, t)));
  }

  const rawPaths: V3[][] = [];
  const finalPaths: V3[][] = [];
  const joints: V3[] = [apexTip, ...levels.flat()];

  // 1. 3 continuous straight corner legs from floor to LED cathode tip.
  for (const [foot, apex] of legs) {
    rawPaths.push([foot, apex]);
    finalPaths.push([foot, apex]);
  }

  // 2. Horizontal triangular rings only where every side is >= 10.2 mm (always at the base; also at higher bay if wide enough).
  for (let i = 0; i <= bays; i++) {
    const ring = levels[i];
    const minSide = Math.min(dist3(ring[0], ring[1]), dist3(ring[1], ring[2]), dist3(ring[2], ring[0]));
    if (minSide >= 10.2) {
      for (let c = 0; c < 3; c++) {
        const edge: V3[] = [ring[c], ring[(c + 1) % 3]];
        rawPaths.push(edge);
        finalPaths.push(edge);
      }
    }
  }

  // 3. Alternating diagonal face braces on all 3 faces (each strut >= 11 mm; wire-graph merges <= 45 deg pairs into zigzags).
  for (let i = 1; i <= bays; i++) {
    const lo = levels[i - 1];
    const hi = levels[i];
    for (let c = 0; c < 3; c++) {
      const next = (c + 1) % 3;
      const brace: V3[] = (i + c) % 2 === 0 ? [lo[c], hi[next]] : [lo[next], hi[c]];
      if (dist3(brace[0], brace[1]) >= MIN_STRUT_MM) {
        rawPaths.push(brace);
        finalPaths.push(brace);
      }
    }
  }

  // Check mast body against every OBB except the apex LED itself (neighbour LEDs must stay strictly clear).
  const mastBodyClear = polylinesClearContext(
    rawPaths,
    ctx.wireRadiusMm,
    ctx.minMetalGapMm,
    primaryObbs,
    ctx.foreignLegs,
    ctx.supportSegments,
  );
  if (!mastBodyClear && skipTieIfBlocked) {
    return {
      geom: { rawPaths, finalPaths, joints, baseCenter, baseRadius: baseRadiusMm },
      clear: false,
    };
  }

  // 4. For a shared mast serving nearby neighbour LEDs, connect each neighbour cathode from below with a straight >= 10.5 mm strut.
  let branchesClear = true;
  for (const extra of extraPins) {
    const extraTip = extra.tip;
    const branchObbs = ctx.obbs.filter(o => o.id !== extra.partId);
    let bestAnchor: V3 | null = null;
    let bestDist = Infinity;
    let bestClear = false;
    for (const [foot, apex] of legs) {
      for (let step = 0; step <= 16; step++) {
        const t = step / 16;
        const pt = lerp3(foot, apex, t);
        if (pt[2] > extraTip[2] + 0.05) continue;
        const d = dist3(pt, extraTip);
        if (d < MIN_STRUT_MM) continue;
        const ok = segmentClearsContext(pt, extraTip, ctx.wireRadiusMm, ctx.minMetalGapMm, branchObbs, ctx.foreignLegs, ctx.supportSegments);
        if ((ok && !bestClear) || (ok === bestClear && d < bestDist)) {
          bestClear = ok;
          bestDist = d;
          bestAnchor = pt;
        }
      }
    }
    if (bestAnchor) {
      rawPaths.push([bestAnchor, extraTip]);
      finalPaths.push([bestAnchor, extraTip]);
      joints.push(bestAnchor, extraTip);
      if (!bestClear) branchesClear = false;
    } else {
      branchesClear = false;
    }
  }

  // 5. Tie the mast cleanly onto the ground spine.
  const tie = buildSpineTie(legs, spineMinX, spineMaxX, spineY, spineZ, ctx, primaryObbs, otherMastPaths);
  if (tie) {
    if (tie.raw.length >= 2) {
      rawPaths.push(tie.raw);
      finalPaths.push(tie.final);
    }
    joints.push(...tie.joints);
  }

  return {
    geom: { rawPaths, finalPaths, joints, baseCenter, baseRadius: baseRadiusMm },
    clear: mastBodyClear && branchesClear && (tie ? tie.clear : false),
  };
}

/** Clusters grounded LEDs within SHARE_MAST_DIST_MM so close neighbours share one mast cleanly. */
function clusterLeds(ledPins: StylePinDetail[]): StylePinDetail[][] {
  const visited = new Uint8Array(ledPins.length);
  const clusters: StylePinDetail[][] = [];
  for (let i = 0; i < ledPins.length; i++) {
    if (visited[i]) continue;
    visited[i] = 1;
    const group: StylePinDetail[] = [ledPins[i]];
    for (let q = 0; q < group.length; q++) {
      const curr = group[q];
      for (let j = 0; j < ledPins.length; j++) {
        if (visited[j]) continue;
        const dXY = Math.hypot(ledPins[j].tip[0] - curr.tip[0], ledPins[j].tip[1] - curr.tip[1]);
        if (dXY < SHARE_MAST_DIST_MM) {
          visited[j] = 1;
          group.push(ledPins[j]);
        }
      }
    }
    clusters.push(group);
  }
  return clusters;
}

export function buildLighthouseFrame(ctx: StyleFrameContext): FrameResult {
  // 1. Base ground spine + two end arches (legs >= 3.5 mm tall so bends stay >= 3 mm from cut ends)
  const baseSpineZ = r3(Math.max(MIN_SPINE_Z_MM, ctx.planesMm[1] - 2.0));
  let spineYMm = ctx.spineYMm;
  let spineZMm = baseSpineZ;

  outer: for (const dy of [0, -5, 5, -10, 10, -15, 15]) {
    const candY = r3(ctx.spineYMm + dy);
    for (const dz of [0, -1.0, -2.0, 1.5, 2.5]) {
      const candZ = r3(Math.max(MIN_SPINE_Z_MM, baseSpineZ + dz));
      if (segmentClearsContext([ctx.x0Mm, candY, candZ], [ctx.x1Mm, candY, candZ], ctx.wireRadiusMm, ctx.minMetalGapMm, ctx.obbs, ctx.foreignLegs, ctx.supportSegments)) {
        spineYMm = candY;
        spineZMm = candZ;
        break outer;
      }
    }
  }

  const elevatedLedPins = ctx.pins.filter(
    p => p.netIndex === ctx.frameNetIndex && isLedPartType(p.partType) && p.tip[2] > 12.0,
  );

  let spineMinX = ctx.x0Mm;
  let spineMaxX = ctx.x1Mm;
  for (const lp of elevatedLedPins) {
    if (lp.tip[0] - 8.0 < spineMinX) spineMinX = r3(lp.tip[0] - 8.0);
    if (lp.tip[0] + 8.0 > spineMaxX) spineMaxX = r3(lp.tip[0] + 8.0);
  }

  const spine: V3[] = [[spineMinX, spineYMm, spineZMm], [spineMaxX, spineYMm, spineZMm]];
  const leftArchRaw: V3[] = [
    [spineMinX, r3(spineYMm - ctx.archHalfWidthMm), FLOOR_Z_MM],
    [spineMinX, r3(spineYMm - ctx.archHalfWidthMm), spineZMm],
    [spineMinX, r3(spineYMm + ctx.archHalfWidthMm), spineZMm],
    [spineMinX, r3(spineYMm + ctx.archHalfWidthMm), FLOOR_Z_MM],
  ];
  const rightArchRaw: V3[] = [
    [spineMaxX, r3(spineYMm - ctx.archHalfWidthMm), FLOOR_Z_MM],
    [spineMaxX, r3(spineYMm - ctx.archHalfWidthMm), spineZMm],
    [spineMaxX, r3(spineYMm + ctx.archHalfWidthMm), spineZMm],
    [spineMaxX, r3(spineYMm + ctx.archHalfWidthMm), FLOOR_Z_MM],
  ];
  const archR = Math.min(ctx.bendRadiusMm, ctx.archHalfWidthMm * 0.45);
  const leftArchFinal = roundOpenCorners(leftArchRaw, archR, 4);
  const rightArchFinal = roundOpenCorners(rightArchRaw, archR, 4);

  const rawPaths: V3[][] = [spine, leftArchRaw, rightArchRaw];
  const finalPaths: V3[][] = [spine, leftArchFinal, rightArchFinal];
  const connectSegments: [V3, V3][] = [[spine[0], spine[1]]];
  const joints: V3[] = [
    spine[0],
    spine[1],
    leftArchRaw[0],
    leftArchRaw[3],
    rightArchRaw[0],
    rightArchRaw[3],
  ];

  // 2. Build one tapered lattice mast per LED cluster (neighbours within SHARE_MAST_DIST_MM share one mast).
  const clusters = clusterLeds(elevatedLedPins);
  const placedMasts: [number, number, number][] = []; // [cx, cy, radius]
  const placedMastPaths: V3[][] = [];

  for (const cluster of clusters) {
    // Tallest LED in the cluster forms the mast apex; any closer neighbours branch off the mast legs.
    const sorted = [...cluster].sort((a, b) => b.tip[2] - a.tip[2]);
    const primary = sorted[0];
    const extras = sorted.slice(1);
    const primaryObbs = ctx.obbs.filter(o => o.id !== primary.partId);

    const otherPin = ctx.pins.find(p => p.partId === primary.partId && p.pinName !== primary.pinName);
    let awayX = 0;
    let awayY = 1;
    if (otherPin) {
      const dx = primary.tip[0] - otherPin.tip[0];
      const dy = primary.tip[1] - otherPin.tip[1];
      const d = Math.hypot(dx, dy) || 1;
      awayX = dx / d;
      awayY = dy / d;
    }
    const baseAngle = Math.atan2(awayY, awayX);

    // Default base center directly beneath the primary LED (symmetric!); try small shifts only if blocked.
    const perpX = -awayY;
    const perpY = awayX;
    const centerOffsets: [number, number][] = [
      [0, 0],
      [awayX * 2.5, awayY * 2.5],
      [perpX * 2.5, perpY * 2.5],
      [-perpX * 2.5, -perpY * 2.5],
      [-awayX * 2.5, -awayY * 2.5],
      [awayX * 4.5, awayY * 4.5],
    ];
    // Equilateral triangle repeats every 120 deg; 4 steps cover orientations cleanly while staying fast during drag.
    const angleOffsets = [0, Math.PI / 6, -Math.PI / 6, Math.PI / 3];
    const radii = extras.length > 0 ? [6.8, 6.1] : [DEFAULT_BASE_RADIUS_MM, MIN_BASE_RADIUS_MM];

    let bestMast: MastGeometry | null = null;
    let bestScore = -Infinity;

    search: for (const radius of radii) {
      for (const [ox, oy] of centerOffsets) {
        const candCenter: [number, number] = [r3(primary.tip[0] + ox), r3(primary.tip[1] + oy)];
        let minNbrGap = 50;
        for (const [mcx, mcy, mr] of placedMasts) {
          const gap = Math.hypot(candCenter[0] - mcx, candCenter[1] - mcy) - mr - radius;
          if (gap < minNbrGap) minNbrGap = gap;
        }
        const offsetPenalty = Math.hypot(ox, oy) * 2.0;

        for (const dAng of angleOffsets) {
          const res = buildSingleMast(
            primary.tip,
            extras,
            candCenter,
            baseAngle + dAng,
            radius,
            spineMinX,
            spineMaxX,
            spineYMm,
            spineZMm,
            ctx,
            primaryObbs,
            placedMastPaths,
            bestMast !== null,
          );
          const score = (res.clear ? 1000 : 0) + Math.min(minNbrGap, 8.0) * 10 - offsetPenalty - (radius < DEFAULT_BASE_RADIUS_MM ? 2 : 0);
          if (score > bestScore) {
            bestScore = score;
            bestMast = res.geom;
            if (res.clear && minNbrGap >= 0.8) break search;
          }
        }
      }
    }

    if (bestMast) {
      placedMasts.push([bestMast.baseCenter[0], bestMast.baseCenter[1], bestMast.baseRadius]);
      placedMastPaths.push(...bestMast.rawPaths);
      rawPaths.push(...bestMast.rawPaths);
      finalPaths.push(...bestMast.finalPaths);
      joints.push(...bestMast.joints);
    }
  }

  return {
    frameNetIndex: ctx.frameNetIndex,
    planesMm: ctx.planesMm,
    params: {
      style: 'lighthouse',
      x0Mm: spineMinX,
      x1Mm: spineMaxX,
      y0Mm: ctx.y0Mm,
      y1Mm: ctx.y1Mm,
      spineYMm,
      spineZMm,
      archHalfWidthMm: ctx.archHalfWidthMm,
      planesMm: ctx.planesMm,
    },
    rawPaths,
    finalPaths,
    connectSegments,
    joints,
  };
}
