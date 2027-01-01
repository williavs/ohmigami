// Single source of truth for sculpture wood/printed base plate sizing, brass feet holes,
// motor keepout checking, and hot-resistor bounds. Shared by the rendered 3D page (src/surroundings.ts + src/view.ts),
// build docs (tools/build-carousel-docs.ts), and tests (test/carousel-build.ts) so the page and base JSON always agree.
import { rotPt } from '../engine/math.ts';
import type { Built, Parts, Spec, SpecPart, V3 } from '../types.ts';
import { FLOOR_Z_MM, r3 } from './geometry.ts';

type PartMeta = Parts[string];

export const BASE_PART_MARGIN_MM = 4.0;
export const BASE_MOTOR_POCKET_MARGIN_MM = 3.0;
export const BASE_HOLE_CENTER_MARGIN_MM = 4.0;
export const BASE_HOLE_EDGE_MARGIN_MM = 2.0;
export const BASE_THICKNESS_MM = 14.0;
export const BASE_CORNER_RADIUS_MM = 8.0;
export const CAROUSEL_TARGET_PLATE_MM = 150.0;
export const FOOT_HOLE_DIAMETER_MM = 1.3;
export const FOOT_HOLE_DEPTH_MM = 8.0;

/** True when an open wire polyline's start or end descends into a drilled foot hole in the wood base (not a flat floor runner). */
export function isWoodFootEnd(
  poly: readonly V3[],
  end: 'start' | 'end',
  floorZ = FLOOR_Z_MM,
): boolean {
  if (poly.length < 2) return false;
  const first = poly[0], last = poly[poly.length - 1];
  if (Math.hypot(first[0] - last[0], first[1] - last[1], first[2] - last[2]) <= 0.05) return false;
  const pt = end === 'start' ? first : last;
  const adj = end === 'start' ? poly[1] : poly[poly.length - 2];
  return pt[2] <= floorZ + 0.05 && adj[2] > floorZ + 0.25;
}

/** True when a wire segment lies flat on top of the wood base rather than entering a drilled hole. */
export function isFlatOnWoodSegment(a: V3, b: V3, floorZ = FLOOR_Z_MM): boolean {
  return a[2] <= floorZ + 0.05 && b[2] <= floorZ + 0.05;
}

/** Counts how many open ends (0, 1, or 2) of a wire polyline enter drilled wood foot holes. */
export function countWoodFootEnds(poly: readonly V3[], floorZ = FLOOR_Z_MM): number {
  return (isWoodFootEnd(poly, 'start', floorZ) ? 1 : 0) + (isWoodFootEnd(poly, 'end', floorZ) ? 1 : 0);
}

/** Extends a wood foot point downward into its drilled hole by `depthMm` along the leg's own axis (adds exactly `depthMm` of wire). */
export function extendFootPointIntoWood(footPt: V3, adjacentPt: V3, depthMm = FOOT_HOLE_DEPTH_MM): V3 {
  const dx = footPt[0] - adjacentPt[0];
  const dy = footPt[1] - adjacentPt[1];
  const dz = footPt[2] - adjacentPt[2];
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-4 || dz >= -1e-4) {
    return [r3(footPt[0]), r3(footPt[1]), r3(footPt[2] - depthMm)];
  }
  const scale = depthMm / len;
  return [
    r3(footPt[0] + dx * scale),
    r3(footPt[1] + dy * scale),
    r3(footPt[2] + dz * scale),
  ];
}

/** Printed N20 motor tower keepout around motor centerXY: 24 x 22 mm (tower ~18.4 x 16.4 mm, up to ~23 mm high). */
export const N20_MOTOR_KEEPOUT_HALF_X_MM = 12.0;
export const N20_MOTOR_KEEPOUT_HALF_Y_MM = 11.0;
export const N20_MOTOR_KEEPOUT_MAX_H_MM = 23.0;

export type Box6 = [number, number, number, number, number, number];
export type RectXY = [number, number, number, number];

export type WoodPlateFootprint = {
  xMinMm: number;
  xMaxMm: number;
  yMinMm: number;
  yMaxMm: number;
  widthMm: number;
  depthMm: number;
  cornerRadiusMm: number;
  woodTopZMm: number;
  baseBottomZMm: number;
  baseThicknessMm: number;
};

export type BaseFootHole = {
  id: string;
  x: number;
  y: number;
  diameterMm: number;
  depthMm: number;
  purpose: string;
  optional?: boolean;
};

export type HotResistorMetrics = {
  id: string;
  partType: string;
  centerXY: [number, number];
  modelZMm: number;
  bodySizeMm: [number, number, number];
  bodyBottomZMm: number;
  bodyTopZMm: number;
  bodyBottomHeightAboveWoodMm: number;
  bodyTopHeightAboveWoodMm: number;
};

/** Exact rotated 8-corner world AABB of a part from its library/catalog box. */
export function computePartWorldBox(part: Pick<SpecPart, 'pos' | 'rot'>, meta: Pick<PartMeta, 'box'>): Box6 {
  const [lx0, lx1, ly0, ly1, lz0, lz1] = meta.box;
  const rot: V3 = part.rot ?? [0, 0, 0];
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const x of [lx0, lx1]) {
    for (const y of [ly0, ly1]) {
      for (const z of [lz0, lz1]) {
        const w = rotPt(rot, [x, y, z]);
        const wx = part.pos[0] + w[0];
        const wy = part.pos[1] + w[1];
        const wz = part.pos[2] + w[2];
        if (wx < x0) x0 = wx;
        if (wx > x1) x1 = wx;
        if (wy < y0) y0 = wy;
        if (wy > y1) y1 = wy;
        if (wz < z0) z0 = wz;
        if (wz > z1) z1 = wz;
      }
    }
  }
  return [r3(x0), r3(x1), r3(y0), r3(y1), r3(z0), r3(z1)];
}

/**
 * Single source of truth for the axial 2 W current-limiting / ballast resistor body dimensions and heights above wood.
 * Both `hotResistor` / `currentLimitResistor` and `electronicsOnWood` read from this function so they never drift.
 */
export function computeHotResistorMetrics(
  part: Pick<SpecPart, 'id' | 'type' | 'pos' | 'rot'>,
  meta: Pick<PartMeta, 'box'>,
  woodTopZMm = FLOOR_Z_MM,
): HotResistorMetrics {
  const wbox = computePartWorldBox(part, meta);
  // Axial DIN0414 cylindrical ceramic body sits at the top of the part box; its diameter is the Y width of the unrotated box.
  const bodyDiaMm = r3(meta.box[3] - meta.box[2]); // 4.5 mm for kc-r-axial-din0414-l11-9
  const bodyLenMm = r3(part.type === 'kc-r-axial-din0414-l11-9' ? 11.9 : meta.box[1] - meta.box[0]);
  const bodyTopZMm = r3(wbox[5]);
  const bodyBottomZMm = r3(bodyTopZMm - bodyDiaMm);
  return {
    id: part.id,
    partType: part.type,
    centerXY: [r3(part.pos[0]), r3(part.pos[1])],
    modelZMm: r3(part.pos[2]),
    bodySizeMm: [bodyLenMm, bodyDiaMm, bodyDiaMm],
    bodyBottomZMm,
    bodyTopZMm,
    bodyBottomHeightAboveWoodMm: r3(bodyBottomZMm - woodTopZMm),
    bodyTopHeightAboveWoodMm: r3(bodyTopZMm - woodTopZMm),
  };
}

/**
 * Collects EVERY brass wire foot standing on the wood base (z <= woodTopZ + 0.5 mm) across stationary
 * structures, part support stands, and ground/bus rails so `feetHoles` matches the actual model 100%.
 */
export function collectAllWoodFeet(
  built: Built,
  opts: {
    woodTopZMm?: number;
    specParts?: SpecPart[];
    optionalMatch?: (srcId: string, pt: V3) => boolean;
  } = {},
): BaseFootHole[] {
  const woodTopZ = opts.woodTopZMm ?? FLOOR_Z_MM;
  const partCenters = (built.parts ?? []).map(bp => ({
    id: bp.id,
    type: bp.type,
    cx: (bp.box[0] + bp.box[1]) * 0.5,
    cy: (bp.box[2] + bp.box[3]) * 0.5,
    box: bp.box,
  }));

  const nearestPartFor = (x: number, y: number): { id: string; type: string; dist: number } | null => {
    let best: { id: string; type: string; dist: number } | null = null;
    for (const p of partCenters) {
      const dx = Math.max(0, p.box[0] - x, x - p.box[1]);
      const dy = Math.max(0, p.box[2] - y, y - p.box[3]);
      const d = Math.hypot(dx, dy);
      if (!best || d < best.dist) best = { id: p.id, type: p.type, dist: d };
    }
    return best;
  };

  const holes: BaseFootHole[] = [];
  const counts = new Map<string, number>();
  const addPoint = (
    prefix: string,
    purpose: string,
    pt: V3,
    optional = false,
    dia = FOOT_HOLE_DIAMETER_MM,
    depth = FOOT_HOLE_DEPTH_MM,
  ) => {
    const x = r3(pt[0]);
    const y = r3(pt[1]);
    if (holes.some(h => Math.hypot(h.x - x, h.y - y) < 0.45)) return;
    const n = (counts.get(prefix) ?? 0) + 1;
    counts.set(prefix, n);
    holes.push({
      id: `${prefix}-${n}`,
      x,
      y,
      diameterMm: dia,
      depthMm: depth,
      purpose,
      ...(optional ? { optional: true } : {}),
    });
  };

  const footEndsOf = (poly: readonly V3[]): V3[] => {
    const out: V3[] = [];
    if (isWoodFootEnd(poly, 'start', woodTopZ)) out.push(poly[0]);
    if (isWoodFootEnd(poly, 'end', woodTopZ)) out.push(poly[poly.length - 1]);
    return out;
  };

  if (built.kinetic) {
    for (const st of built.kinetic.stationaryStructures) {
      if (st.material === 'belt') continue;
      for (const poly of st.paths) {
        for (const pt of footEndsOf(poly)) {
          const isOptional = opts.optionalMatch?.(st.id, pt) ?? false;
          if (st.id === 'carousel-mast') {
            const near = nearestPartFor(pt[0], pt[1]);
            if (near && near.type === 'led' && near.dist <= 6.5) {
              addPoint(`${near.id}-foot`, `Uplight ${near.id} brass stand foot (1.0 mm brass)`, pt, isOptional);
            } else if (near && near.id === 'm1' && near.dist <= 16 && Math.hypot(pt[0], pt[1]) < 15) {
              addPoint('motor-cradle-foot', 'Motor brass wire cradle foot (omit if using printed motor holder)', pt, true);
            } else {
              addPoint('pedestal-foot', 'Carousel 4-leg brass bearing pedestal foot (1.0 mm brass, carries pavilion weight & 2 N side push)', pt, isOptional);
            }
          } else if (st.id.endsWith('-panel-stand')) {
            const near = nearestPartFor(pt[0], pt[1]);
            const pid = near && near.dist <= 16 ? near.id : 'panel';
            addPoint(`${pid}-foot`, `Control-panel brass stand foot for ${pid} (1.0 mm brass, holds against 15 N push)`, pt, isOptional);
          } else {
            addPoint(`${st.id}-foot`, `Brass structure foot from ${st.id} (1.0 mm brass)`, pt, isOptional);
          }
        }
      }
    }
  }

  for (const sup of built.supports) {
    for (const poly of sup.paths) {
      for (const pt of footEndsOf(poly)) {
        addPoint(`${sup.partId ?? 'sup'}-sup-foot`, `Brass part support foot for ${sup.partId ?? 'part'} (${sup.dia.toFixed(1)} mm brass)`, pt, false);
      }
    }
  }

  for (const net of built.nets) {
    for (const poly of net.paths) {
      for (const pt of footEndsOf(poly)) {
        addPoint(`${net.name}-rail-foot`, `Brass ${net.name} bus rail foot entering wood base (${net.dia.toFixed(1)} mm brass)`, pt, false);
      }
    }
  }

  return holes;
}

export type PlateSizingInput = {
  partBoxes: { id: string; type: string; box: Box6 }[];
  motorPocketRect?: RectXY;
  holes: { id: string; x: number; y: number; diameterMm: number }[];
  usbFrontEdgeId?: string;
  preferredSizeMm?: [number, number];
  centerBiasXY?: [number, number];
  woodTopZMm?: number;
  baseThicknessMm?: number;
  cornerRadiusMm?: number;
};

/**
 * Computes the wood/printed plate rectangle from one single rule set:
 * - Every part's whole outline >= 4.0 mm inside all 4 edges (except usbFrontEdgeId's -Y mouth reaching yMin for cable access)
 * - Motor pocket >= 3.0 mm inside all 4 edges
 * - Every hole center >= 4.0 mm inside all 4 edges AND hole edge >= 2.0 mm inside all 4 edges
 * - Uses preferredSizeMm (e.g. 150 x 150 mm) whenever the required envelope fits inside it;
 *   otherwise picks the smallest integer-mm plate that satisfies every rule.
 */
export function computeWoodPlateFootprint(input: PlateSizingInput): WoodPlateFootprint {
  const woodTopZ = input.woodTopZMm ?? FLOOR_Z_MM;
  const thickness = input.baseThicknessMm ?? BASE_THICKNESS_MM;
  const cornerRadius = input.cornerRadiusMm ?? BASE_CORNER_RADIUS_MM;

  let reqXMin = Infinity;
  let reqXMax = -Infinity;
  let reqYMin = Infinity;
  let reqYMax = -Infinity;
  let usbMouthY: number | undefined;

  for (const p of input.partBoxes) {
    const [x0, x1, y0, y1] = p.box;
    reqXMin = Math.min(reqXMin, x0 - BASE_PART_MARGIN_MM);
    reqXMax = Math.max(reqXMax, x1 + BASE_PART_MARGIN_MM);
    reqYMax = Math.max(reqYMax, y1 + BASE_PART_MARGIN_MM);
    if (input.usbFrontEdgeId && p.id === input.usbFrontEdgeId) {
      usbMouthY = y0;
      reqYMin = Math.min(reqYMin, y0);
    } else {
      reqYMin = Math.min(reqYMin, y0 - BASE_PART_MARGIN_MM);
    }
  }

  if (input.motorPocketRect) {
    const [mx0, mx1, my0, my1] = input.motorPocketRect;
    reqXMin = Math.min(reqXMin, mx0 - BASE_MOTOR_POCKET_MARGIN_MM);
    reqXMax = Math.max(reqXMax, mx1 + BASE_MOTOR_POCKET_MARGIN_MM);
    reqYMin = Math.min(reqYMin, my0 - BASE_MOTOR_POCKET_MARGIN_MM);
    reqYMax = Math.max(reqYMax, my1 + BASE_MOTOR_POCKET_MARGIN_MM);
  }

  for (const h of input.holes) {
    const pad = Math.max(BASE_HOLE_CENTER_MARGIN_MM, h.diameterMm * 0.5 + BASE_HOLE_EDGE_MARGIN_MM);
    reqXMin = Math.min(reqXMin, h.x - pad);
    reqXMax = Math.max(reqXMax, h.x + pad);
    reqYMin = Math.min(reqYMin, h.y - pad);
    reqYMax = Math.max(reqYMax, h.y + pad);
  }

  if (!Number.isFinite(reqXMin)) {
    reqXMin = -50; reqXMax = 50; reqYMin = -50; reqYMax = 50;
  }

  const reqW = reqXMax - reqXMin;
  const reqD = reqYMax - reqYMin;
  const [prefW, prefD] = input.preferredSizeMm ?? [0, 0];
  const [biasX, biasY] = input.centerBiasXY ?? [0, 0];

  let xMin: number, xMax: number, yMin: number, yMax: number;

  if (prefW > 0 && reqW <= prefW) {
    // Center on biasX, clamped so [reqXMin, reqXMax] stays strictly inside [xMin, xMax].
    let cx = biasX;
    cx = Math.min(cx, reqXMin + prefW * 0.5);
    cx = Math.max(cx, reqXMax - prefW * 0.5);
    xMin = Math.round(cx - prefW * 0.5);
    xMax = xMin + prefW;
    if (xMin > reqXMin) { xMin = Math.floor(reqXMin); xMax = xMin + prefW; }
    if (xMax < reqXMax) { xMax = Math.ceil(reqXMax); xMin = xMax - prefW; }
  } else {
    xMin = Math.floor(reqXMin);
    xMax = Math.ceil(reqXMax);
  }

  if (usbMouthY !== undefined && reqYMin >= usbMouthY - 0.05) {
    // USB socket mouth sits right at the front edge (yMin = usbMouthY) so a USB-C cable plugs in cleanly!
    yMin = r3(usbMouthY);
    yMax = prefD > 0 && reqYMax - yMin <= prefD ? r3(yMin + prefD) : Math.ceil(reqYMax);
  } else if (prefD > 0 && reqD <= prefD) {
    let cy = biasY;
    cy = Math.min(cy, reqYMin + prefD * 0.5);
    cy = Math.max(cy, reqYMax - prefD * 0.5);
    yMin = Math.round(cy - prefD * 0.5);
    yMax = yMin + prefD;
    if (yMin > reqYMin) { yMin = Math.floor(reqYMin); yMax = yMin + prefD; }
    if (yMax < reqYMax) { yMax = Math.ceil(reqYMax); yMin = yMax - prefD; }
  } else {
    yMin = Math.floor(reqYMin);
    yMax = Math.ceil(reqYMax);
  }

  return {
    xMinMm: r3(xMin),
    xMaxMm: r3(xMax),
    yMinMm: r3(yMin),
    yMaxMm: r3(yMax),
    widthMm: r3(xMax - xMin),
    depthMm: r3(yMax - yMin),
    cornerRadiusMm: cornerRadius,
    woodTopZMm: woodTopZ,
    baseBottomZMm: r3(woodTopZ - thickness),
    baseThicknessMm: thickness,
  };
}

/**
 * Shared Carousel wood-plate computation called by BOTH the live 3D view (`src/view.ts`)
 * AND `tools/build-carousel-docs.ts` so the rendered plate and `base.json` always match identically.
 */
export function computeBuiltWoodPlate(built: Built): WoodPlateFootprint | undefined {
  if (!built.kinetic || built.kinetic.kind !== 'carousel') return undefined;
  const partBoxes = built.parts.map(bp => ({ id: bp.id, type: bp.type, box: bp.box }));
  const m1 = built.parts.find(bp => bp.id === 'm1');
  const motorPocketRect: RectXY | undefined = m1
    ? m1.type === 'n20-gearmotor'
      ? [m1.pos[0] - 6.2, m1.pos[0] + 6.2, m1.pos[1] - 5.2, m1.pos[1] + 5.2]
      : [m1.pos[0] - 10.2, m1.pos[0] + 10.2, m1.pos[1] - 7.7, m1.pos[1] + 7.7]
    : undefined;
  const holes = collectAllWoodFeet(built);
  const hasUsb = built.parts.some(bp => bp.id === 'usb1');
  return computeWoodPlateFootprint({
    partBoxes,
    motorPocketRect,
    holes,
    usbFrontEdgeId: hasUsb ? 'usb1' : undefined,
    preferredSizeMm: [CAROUSEL_TARGET_PLATE_MM, CAROUSEL_TARGET_PLATE_MM],
    centerBiasXY: [0, -12],
    woodTopZMm: FLOOR_Z_MM,
  });
}

export type BaseValidationReport = {
  ok: boolean;
  violations: string[];
};

/**
 * Validates any carousel base JSON (`base.json`, `base-bands.json`, or a historical commit like `46f92e7`)
 * against ALL base-master & #1/#2 rules. Used in `test/carousel-build.ts` (including fail-on-46f92e7 proof).
 */
export function validateBaseJson(
  baseJson: Record<string, any>,
  opts: {
    partBoxes: { id: string; type: string; box: Box6 }[];
    expectedWoodFeet?: { x: number; y: number; id?: string }[];
    usbFrontEdgeId?: string;
    requireN20Keepout?: boolean;
  },
): BaseValidationReport {
  const violations: string[] = [];
  const fp = baseJson.outerFootprint;
  if (!fp) {
    violations.push('Missing outerFootprint');
    return { ok: false, violations };
  }
  const { xMinMm: xMin, xMaxMm: xMax, yMinMm: yMin, yMaxMm: yMax } = fp;

  if (typeof baseJson.revision !== 'number' || baseJson.revision < 1) {
    violations.push('Missing numeric revision field');
  }

  // 1. Every part's whole outline >= 4 mm inside all edges (except USB socket mouth at front -Y edge)
  for (const p of opts.partBoxes) {
    const [px0, px1, py0, py1] = p.box;
    if (px0 < xMin + BASE_PART_MARGIN_MM - 0.05) {
      violations.push(`Part ${p.id} left edge ${px0.toFixed(1)} is < 4 mm inside xMin=${xMin}`);
    }
    if (px1 > xMax - BASE_PART_MARGIN_MM + 0.05) {
      violations.push(`Part ${p.id} right edge ${px1.toFixed(1)} is < 4 mm inside xMax=${xMax}`);
    }
    if (py1 > yMax - BASE_PART_MARGIN_MM + 0.05) {
      violations.push(`Part ${p.id} back edge ${py1.toFixed(1)} is < 4 mm inside yMax=${yMax}`);
    }
    const isUsb = opts.usbFrontEdgeId && p.id === opts.usbFrontEdgeId;
    if (isUsb) {
      if (py0 < yMin - 0.5) violations.push(`USB ${p.id} sticks past front edge (${py0.toFixed(1)} < ${yMin})`);
    } else if (py0 < yMin + BASE_PART_MARGIN_MM - 0.05) {
      violations.push(`Part ${p.id} front edge ${py0.toFixed(1)} is < 4 mm inside yMin=${yMin}`);
    }
  }

  // 2. Motor pocket >= 3 mm inside all edges + required base-master fields
  const mp = baseJson.motorPocket;
  if (!mp) {
    violations.push('Missing motorPocket');
  } else {
    const [mcx, mcy] = mp.centerXY ?? [0, 0];
    const [pw, pd] = mp.pocketSizeXYMm ?? [0, 0];
    if (mcx - pw / 2 < xMin + BASE_MOTOR_POCKET_MARGIN_MM - 0.05) violations.push('Motor pocket < 3 mm from xMin');
    if (mcx + pw / 2 > xMax - BASE_MOTOR_POCKET_MARGIN_MM + 0.05) violations.push('Motor pocket < 3 mm from xMax');
    if (mcy - pd / 2 < yMin + BASE_MOTOR_POCKET_MARGIN_MM - 0.05) violations.push('Motor pocket < 3 mm from yMin');
    if (mcy + pd / 2 > yMax - BASE_MOTOR_POCKET_MARGIN_MM + 0.05) violations.push('Motor pocket < 3 mm from yMax');
    if (!mp.wireSide) violations.push('motorPocket missing wireSide');
    if (!mp.motorCrossSectionXYMm) violations.push('motorPocket missing motorCrossSectionXYMm');
    if (!mp.orientationDeg) violations.push('motorPocket missing orientationDeg');
    if (!mp.mounting) violations.push('motorPocket missing mounting (upright/lying)');
  }

  // 3. Every hole >= 4 mm inside all edges AND hole edge >= 2 mm inside all edges
  const feetHoles: BaseFootHole[] = baseJson.feetHoles ?? [];
  for (const h of feetHoles) {
    const r = (h.diameterMm ?? 1.3) * 0.5;
    const minDist = Math.min(h.x - xMin, xMax - h.x, h.y - yMin, yMax - h.y);
    if (minDist < BASE_HOLE_CENTER_MARGIN_MM - 0.05) {
      violations.push(`Hole ${h.id} (${h.x}, ${h.y}) is ${minDist.toFixed(2)} mm from edge (< 4 mm)`);
    }
    if (minDist - r < BASE_HOLE_EDGE_MARGIN_MM - 0.05) {
      violations.push(`Hole ${h.id} edge is ${(minDist - r).toFixed(2)} mm from outline (< 2 mm)`);
    }
  }

  // 4. Every wood-touching brass foot must be present in feetHoles
  if (opts.expectedWoodFeet) {
    for (const f of opts.expectedWoodFeet) {
      const found = feetHoles.some(h => Math.hypot(h.x - f.x, h.y - f.y) <= 0.6);
      if (!found) {
        violations.push(`Missing brass wood foot (${f.x.toFixed(1)}, ${f.y.toFixed(1)}) from feetHoles`);
      }
    }
  }

  // 5. Sleeved motor wires stay on top of wood: no motor through-holes in wireHoles!
  const wireHoles: any[] = baseJson.wireHoles ?? [];
  if (wireHoles.length > 0) {
    violations.push(`wireHoles must be empty (found ${wireHoles.length} through-holes; sleeved motor wires stay on top of wood)`);
  }

  // 6. Motor wire cradle feet must be marked optional: true
  for (const h of feetHoles) {
    if (/motor-cradle/i.test(h.id) && h.optional !== true) {
      violations.push(`Motor cradle hole ${h.id} missing optional: true`);
    }
  }

  // 7. hotResistor / currentLimitResistor consistency with bodySizeMm and electronicsOnWood
  const hr = baseJson.hotResistor ?? baseJson.currentLimitResistor;
  if (hr) {
    const heightSpan = r3(hr.bodyTopHeightAboveWoodMm - hr.bodyBottomHeightAboveWoodMm);
    const bodyDia = hr.bodySizeMm?.[2] ?? 0;
    if (Math.abs(heightSpan - bodyDia) > 0.05) {
      violations.push(`hotResistor height span ${heightSpan} mm != bodySizeMm[2] ${bodyDia} mm`);
    }
    const eRow = (baseJson.electronicsOnWood ?? []).find((e: any) => e.id === hr.id);
    if (eRow && Math.abs(eRow.topHeightAboveWoodMm - hr.bodyTopHeightAboveWoodMm) > 0.05) {
      violations.push(`hotResistor top ${hr.bodyTopHeightAboveWoodMm} != electronicsOnWood top ${eRow.topHeightAboveWoodMm}`);
    }
  }

  // 8. Geared N20 24 x 22 mm motor tower keepout: zero brass feet & zero uplights inside!
  if (opts.requireN20Keepout && mp) {
    const [mcx, mcy] = mp.centerXY ?? [0, 0];
    for (const h of feetHoles) {
      if (h.optional) continue;
      if (Math.abs(h.x - mcx) <= N20_MOTOR_KEEPOUT_HALF_X_MM && Math.abs(h.y - mcy) <= N20_MOTOR_KEEPOUT_HALF_Y_MM) {
        violations.push(`Foot hole ${h.id} (${h.x}, ${h.y}) intrudes into 24 x 22 mm N20 motor tower keepout`);
      }
    }
    for (const led of baseJson.leds ?? []) {
      if (Math.abs(led.x - mcx) <= N20_MOTOR_KEEPOUT_HALF_X_MM && Math.abs(led.y - mcy) <= N20_MOTOR_KEEPOUT_HALF_Y_MM) {
        violations.push(`Uplight ${led.id} (${led.x}, ${led.y}) intrudes into 24 x 22 mm N20 motor tower keepout`);
      }
    }
  }

  return { ok: violations.length === 0, violations };
}
