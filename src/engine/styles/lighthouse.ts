// 'lighthouse' style: each grounded LED stands high on its own tapered brass lattice mast,
// and the mast itself IS that LED's ground wire. Never builds empty towers when no LED is grounded.
import type { Parts, Spec, V3 } from '../../types.ts';
import type { FrameResult } from '../frame.ts';
import {
  FLOOR_Z_MM,
  polylinesClearContext,
  r3,
  roundOpenCorners,
  segmentClearsContext,
  type StyleFrameContext,
  type StyleSuitability,
} from './types.ts';

export const LIGHTHOUSE_MAST_LIFTS_MM = [32.0, 22.0, 42.0, 27.0, 37.0] as const;
const MIN_LED_SEPARATION_MM = 4.2;

const isLedPartType = (type: string) => type === 'led' || type.startsWith('kc-led-');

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

/** Builds one 3-post tapered triangular lattice mast on the cathode side (away from the LED's anode). */
function buildSingleMast(
  cathodeTip: V3,
  dirX: number,
  dirY: number,
  baseRadiusMm: number,
  spineY: number,
  spineZ: number,
): { paths: V3[][]; connectSeg: [V3, V3]; joints: V3[] } {
  const [kx, ky, kz] = cathodeTip;
  const perpX = -dirY;
  const perpY = dirX;
  const crownZ = r3(kz - 3.5);
  const bays = Math.max(3, Math.round((crownZ - FLOOR_Z_MM) / 12.0));

  // Ensure one bay ring sits right near spineZ so the ground spine ties cleanly into the mast!
  const levels: V3[][] = [];
  for (let i = 0; i <= bays; i++) {
    const t = i / bays;
    const z = r3(FLOOR_Z_MM + (crownZ - FLOOR_Z_MM) * t);
    const scale = Math.pow(1 - t, 1.15);
    const r = 1.1 + (baseRadiusMm - 1.1) * scale;
    // Triangle of 3 posts offset in (dirX, dirY) away from the anode:
    // Post 0: closest to (kx, ky), directly below cathode; Posts 1 & 2: splayed outward along dir +- perp!
    const p0: V3 = [r3(kx + dirX * (0.25 * r)), r3(ky + dirY * (0.25 * r)), z];
    const p1: V3 = [r3(kx + dirX * (1.55 * r) + perpX * (0.95 * r)), r3(ky + dirY * (1.55 * r) + perpY * (0.95 * r)), z];
    const p2: V3 = [r3(kx + dirX * (1.55 * r) - perpX * (0.95 * r)), r3(ky + dirY * (1.55 * r) - perpY * (0.95 * r)), z];
    levels.push([p0, p1, p2]);
  }

  const paths: V3[][] = [];
  const joints: V3[] = [cathodeTip, ...levels.flat()];

  // 3 continuous tapered corner legs rising from FLOOR_Z_MM up to the crown, converging into cathodeTip!
  for (let c = 0; c < 3; c++) {
    paths.push([...levels.map(lvl => lvl[c]), [kx, ky, kz]]);
  }
  // Horizontal triangular girts & alternating diagonal face braces
  for (let i = 1; i <= bays; i++) {
    const lo = levels[i - 1];
    const hi = levels[i];
    paths.push([hi[0], hi[1], hi[2], hi[0]]);
    for (let c = 0; c < 3; c++) {
      const next = (c + 1) % 3;
      paths.push((i + c) % 2 === 0 ? [lo[c], hi[next]] : [lo[next], hi[c]]);
    }
  }

  // Tie mast post 0 near spineZ cleanly onto the horizontal ground spine at (p0_s[0], spineY, spineZ)
  let bestBay = 1;
  let bestDz = Infinity;
  for (let i = 1; i < levels.length; i++) {
    const dz = Math.abs(levels[i][0][2] - spineZ);
    if (dz < bestDz) { bestDz = dz; bestBay = i; }
  }
  const mastTiePt = levels[bestBay][0];
  const spineTapPt: V3 = [mastTiePt[0], spineY, spineZ];
  const tieRaw: V3[] = [spineTapPt, [mastTiePt[0], mastTiePt[1], spineZ], mastTiePt];
  paths.push(roundOpenCorners(tieRaw, 2.0, 4));
  joints.push(spineTapPt, mastTiePt);

  return {
    paths,
    connectSeg: [levels[bays][0], [kx, ky, kz]],
    joints,
  };
}

export function buildLighthouseFrame(ctx: StyleFrameContext): FrameResult {
  // 1. Base ground spine + two end arches (same calm foundation as 'minimal')
  const baseSpineZ = r3(Math.max(FLOOR_Z_MM + 1.5, ctx.planesMm[1] - 2.0));
  let spineYMm = ctx.spineYMm;
  let spineZMm = baseSpineZ;

  outer: for (const dy of [0, -5, 5, -10, 10, -15, 15]) {
    const candY = r3(ctx.spineYMm + dy);
    for (const dz of [0, -1.0, -2.0, 1.5]) {
      const candZ = r3(Math.max(FLOOR_Z_MM + 1.5, baseSpineZ + dz));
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
    if (lp.tip[0] - 4.0 < spineMinX) spineMinX = r3(lp.tip[0] - 4.0);
    if (lp.tip[0] + 4.0 > spineMaxX) spineMaxX = r3(lp.tip[0] + 4.0);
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

  // 2. Build one dedicated tapered ground mast under each elevated LED, steering away from its anode & neighbour masts!
  const placedMastCenters: [number, number, number][] = []; // [cx, cy, radius]

  for (const ledPin of elevatedLedPins) {
    const otherPin = ctx.pins.find(p => p.partId === ledPin.partId && p.pinName !== ledPin.pinName);
    let awayX = 0;
    let awayY = 1;
    if (otherPin) {
      const dx = ledPin.tip[0] - otherPin.tip[0];
      const dy = ledPin.tip[1] - otherPin.tip[1];
      const d = Math.hypot(dx, dy) || 1;
      awayX = dx / d;
      awayY = dy / d;
    }

    // Candidate directions >= 90 deg from anode: straight away, +75 deg, -75 deg, +90 deg, -90 deg
    const angles = [0, 1.3, -1.3, Math.PI * 0.5, -Math.PI * 0.5];
    // Scale base radius down gracefully if another grounded LED is nearby
    let nearestLedDist = Infinity;
    for (const other of elevatedLedPins) {
      if (other === ledPin) continue;
      const d = Math.hypot(other.tip[0] - ledPin.tip[0], other.tip[1] - ledPin.tip[1]);
      if (d < nearestLedDist) nearestLedDist = d;
    }
    const baseRadius = Math.max(1.6, Math.min(2.8, nearestLedDist * 0.28));

    let bestMast: ReturnType<typeof buildSingleMast> | null = null;
    let bestClearScore = -Infinity;

    for (const rotAngle of angles) {
      const c = Math.cos(rotAngle);
      const s = Math.sin(rotAngle);
      const dirX = awayX * c - awayY * s;
      const dirY = awayX * s + awayY * c;
      const candCenterX = ledPin.tip[0] + dirX * baseRadius;
      const candCenterY = ledPin.tip[1] + dirY * baseRadius;

      let minNbrDist = 50;
      for (const [mcx, mcy, mr] of placedMastCenters) {
        const d = Math.hypot(candCenterX - mcx, candCenterY - mcy) - mr - baseRadius;
        if (d < minNbrDist) minNbrDist = d;
      }
      if (minNbrDist < 0.8 && placedMastCenters.length > 0) continue;

      const candMast = buildSingleMast(ledPin.tip, dirX, dirY, baseRadius, spineYMm, spineZMm);
      const ownObbExcluded = ctx.obbs.filter(o => o.id !== ledPin.partId);
      const clears = polylinesClearContext(
        candMast.paths,
        ctx.wireRadiusMm,
        ctx.minMetalGapMm,
        ownObbExcluded,
        ctx.foreignLegs,
        ctx.supportSegments,
      );
      const score = (clears ? 1000 : 0) + minNbrDist;
      if (score > bestClearScore) {
        bestClearScore = score;
        bestMast = candMast;
        if (clears && minNbrDist > 1.8) break;
      }
    }

    if (!bestMast) {
      bestMast = buildSingleMast(ledPin.tip, awayX, awayY, baseRadius, spineYMm, spineZMm);
    }

    placedMastCenters.push([ledPin.tip[0], ledPin.tip[1], baseRadius]);
    rawPaths.push(...bestMast.paths);
    finalPaths.push(...bestMast.paths);
    void bestMast.connectSeg;
    joints.push(...bestMast.joints);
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
