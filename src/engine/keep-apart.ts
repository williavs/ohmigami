// Keeps opposite supply-side wires (plus vs ground, both sides of switches/fuses, motor feed pairs)
// widely separated in the router and reports any unavoidable short close stretches honestly.
import { BRASS } from '../checks/beams.ts';
import { PUSH } from '../checks/strength.ts';
import type { Built, ClosePowerRun, Net, Parts, Spec, V3 } from '../types.ts';
import type { FrameSegment } from './frame.ts';
import { rotPt } from './math.ts';
import { segmentClosest3, segmentMinDist3 } from './obb.ts';

/**
 * Wanted surface-to-surface gap (mm) between opposite supply-side wires.
 * Justified from src/checks/beams.ts (BRASS.E = 100_000 N/mm2) and src/checks/strength.ts (PUSH.other = 2 N):
 * - A 1.0 mm brass wire pinned over a 100 mm free span bends 8.49 mm under a 2 N finger push (F*L^3 / 48*E*I).
 * - A 1.0 mm brass wire with one joint loose (40 mm cantilever) bends 8.69 mm under 2 N (F*L^3 / 3*E*I).
 * Keeping 8.0 mm between surfaces (9.0 mm center-to-center on 1 mm wire) stops a finger nudge from bridging the rails.
 */
export const WANTED_POWER_GAP_MM = 8.0;

/** Horizontal surface gap (mm) within which an upper wire drops straight onto a lower wire if a joint lets go. */
export const OVERHANG_XY_GAP_MM = 2.0;

/** Maximum vertical height step (mm) over which a parallel wire directly overhead still counts as an overhang hazard. */
export const OVERHANG_MAX_DZ_MM = 25.0;

/** Minimum unsupported length (mm) for a parallel wire directly overhead above WANTED_POWER_GAP_MM to be flagged. */
export const LONG_OVERHANG_MIN_MM = 18.0;

/** Fixed-point integer scale for bit-exact reversible grid edge keep-apart penalties. */
export const KEEP_APART_RATE_SCALE = 100;

/** Maximum clamped per-mm keep-apart penalty rate inside A* (in scaled units). */
export const MAX_KEEP_APART_RATE_INT = 1050;

/** Deflection (mm) of a round brass wire under a sideways/downward push, using BRASS.E from src/checks/beams.ts. */
export function wirePushDeflectionMm(
  spanMm: number,
  wireDiaMm = 1.0,
  forceN = PUSH.other,
  support: 'pinned' | 'cantilever' = 'pinned',
): number {
  const inertiaMm4 = (Math.PI * Math.pow(wireDiaMm, 4)) / 64;
  const divisor = support === 'cantilever' ? 3 : 48;
  return (forceN * Math.pow(spanMm, 3)) / (divisor * BRASS.E * inertiaMm4);
}

const SUPPLY_PART_TYPES = new Set([
  'power',
  'af-4090-usbc-breakout',
  'af-2465-powerboost-1000c',
  'af-4410-microlipo-usbc',
  'af-1904-microlipo-usb',
  'charger',
  'cell18650',
  'kc-batteryholder-18650',
]);

const MOTOR_PART_TYPES = new Set([
  'af-711-dc-toy-motor',
  'af-858-stepper-5v',
  'af-1143-micro-servo',
]);

const SWITCH_PART_TYPES = new Set([
  'sf-sw-slide-spdt',
  'kc-sw-slide-ck-os102011',
  'kc-sw-push-6mm',
  'button',
]);

const isSwitchType = (type: string) => SWITCH_PART_TYPES.has(type) || type.startsWith('kc-sw-');
const isFuseOrPtcType = (type: string) => type.includes('fuse') || type.startsWith('kc-ptc-');
const isResistorType = (type: string) => type === 'resistor' || type.startsWith('kc-r-');

const GND_PIN_RE = /^(gnd\d*|g|vss|0v|-)$/i;
const PLUS_PIN_RE = /^(\+|vbus|5v|5\.0v|bat|vs|vin|3v3|vcc|vdd)$/i;
const MOTOR_PLUS_PIN_RE = /^(m1|\+|vcc|5v)$/i;
const MOTOR_MINUS_PIN_RE = /^(m2|-|gnd)$/i;

export type SupplySide = -1 | 0 | 1;

/**
 * Classifies each net into plus side (+1), ground/return side (-1), or signal (0).
 * Both sides of a power switch or fuse inherit their side; motor feed and return wires
 * (e.g. v_motor and m_drain / m_ret, or servo header 5V and GND) sit on opposite sides.
 */
export function classifySupplySides(
  spec: Spec,
  nets: readonly { name: string; kind: Net['kind'] }[],
  partsMeta?: Parts,
): Int8Array {
  const sides = new Int8Array(nets.length);
  const idxByName = new Map<string, number>();
  for (let i = 0; i < nets.length; i++) {
    idxByName.set(nets[i].name, i);
    if (nets[i].kind === 'pwr') sides[i] = 1;
    else if (nets[i].kind === 'gnd') sides[i] = -1;
  }

  const partById = new Map(spec.parts.map(p => [p.id, p]));
  const servoHeaderId =
    spec.kinetic && 'servoHeaderPartId' in spec.kinetic
      ? (spec.kinetic.servoHeaderPartId as string | undefined)
      : undefined;

  const isMotorPart = (type: string) =>
    MOTOR_PART_TYPES.has(type) || partsMeta?.[type]?.kind === 'motor';

  const motorNetIndices = new Set<number>();

  // Pass 1: seed directly from supply pins, motor pins, and servo header power pins.
  for (const specNet of spec.nets) {
    const idx = idxByName.get(specNet.name);
    if (idx === undefined) continue;
    for (const [partId, pin] of specNet.pins) {
      const part = partById.get(partId);
      if (!part) continue;
      if (SUPPLY_PART_TYPES.has(part.type) || (part.id === 'power' && part.type.startsWith('kc-phoenix-'))) {
        if (GND_PIN_RE.test(pin) || (part.type.startsWith('kc-phoenix-') && pin === '1')) {
          if (sides[idx] === 0) sides[idx] = -1;
        } else if (PLUS_PIN_RE.test(pin) || (part.type.startsWith('kc-phoenix-') && pin === '2')) {
          if (sides[idx] === 0) sides[idx] = 1;
        }
      }
      if (isMotorPart(part.type)) {
        motorNetIndices.add(idx);
        if (MOTOR_PLUS_PIN_RE.test(pin)) {
          if (sides[idx] === 0) sides[idx] = 1;
        } else if (MOTOR_MINUS_PIN_RE.test(pin)) {
          if (sides[idx] === 0) sides[idx] = -1;
        }
      }
      if (servoHeaderId && partId === servoHeaderId) {
        if (pin === '2') {
          if (sides[idx] === 0) sides[idx] = 1;
        } else if (pin === '1') {
          if (sides[idx] === 0) sides[idx] = -1;
        }
      }
    }
  }

  // Pass 2: propagate across switches, fuses/PTCs, and series motor ballast resistors (never across signal loads).
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (const part of spec.parts) {
      const isSeriesPower = isSwitchType(part.type) || isFuseOrPtcType(part.type);
      const isMotorBallast =
        isResistorType(part.type) &&
        spec.nets.some(n => {
          const ni = idxByName.get(n.name);
          return ni !== undefined && motorNetIndices.has(ni) && n.pins.some(([id]) => id === part.id);
        });
      if (!isSeriesPower && !isMotorBallast) continue;

      const touched: number[] = [];
      for (const specNet of spec.nets) {
        const idx = idxByName.get(specNet.name);
        if (idx === undefined) continue;
        if (specNet.pins.some(([id]) => id === part.id)) touched.push(idx);
      }
      // For a switch or fuse with both a plus net and a ground net attached (rare), do not cross-contaminate.
      let foundPlus = false;
      let foundGnd = false;
      for (const idx of touched) {
        if (sides[idx] === 1) foundPlus = true;
        if (sides[idx] === -1) foundGnd = true;
      }
      if (foundPlus && foundGnd) continue;
      const side: SupplySide = foundPlus ? 1 : foundGnd ? -1 : 0;
      if (side === 0) continue;
      for (const idx of touched) {
        if (sides[idx] === 0) {
          sides[idx] = side;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  return sides;
}

/** Convenience map of netName -> +1 (plus side) | -1 (ground side) for checks/tests. */
export function classifyBuiltSupplySides(
  spec: Spec,
  built: Pick<Built, 'nets'>,
  partsMeta?: Parts,
): Map<string, 1 | -1> {
  const arr = classifySupplySides(spec, built.nets, partsMeta);
  const out = new Map<string, 1 | -1>();
  for (let i = 0; i < built.nets.length; i++) {
    if (arr[i] === 1 || arr[i] === -1) out.set(built.nets[i].name, arr[i] as 1 | -1);
  }
  return out;
}

/** Exact minimum distance between 2D segments (ax,ay)-(bx,by) and (cx,cy)-(dx,dy). */
export function segmentMinDist2D(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number,
): number {
  const ux = bx - ax, uy = by - ay;
  const vx = dx - cx, vy = dy - cy;
  const wx = ax - cx, wy = ay - cy;
  const a = ux * ux + uy * uy;
  const b = ux * vx + uy * vy;
  const c = vx * vx + vy * vy;
  const d = ux * wx + uy * wy;
  const e = vx * wx + vy * wy;
  const denom = a * c - b * b;

  let sN: number, sD = denom;
  let tN: number, tD = denom;

  if (denom < 1e-10) {
    sN = 0;
    sD = 1;
    tN = e;
    tD = c;
  } else {
    sN = b * e - c * d;
    tN = a * e - b * d;
    if (sN < 0) {
      sN = 0;
      tN = e;
      tD = c;
    } else if (sN > sD) {
      sN = sD;
      tN = e + b;
      tD = c;
    }
  }

  if (tN < 0) {
    tN = 0;
    if (-d < 0) sN = 0;
    else if (-d > a) sN = sD;
    else { sN = -d; sD = a; }
  } else if (tN > tD) {
    tN = tD;
    if (-d + b < 0) sN = 0;
    else if (-d + b > a) sN = sD;
    else { sN = -d + b; sD = a; }
  }

  const sc = Math.abs(sN) < 1e-10 ? 0 : sN / sD;
  const tc = Math.abs(tN) < 1e-10 ? 0 : tN / tD;
  const rx = wx + sc * ux - tc * vx;
  const ry = wy + sc * uy - tc * vy;
  return Math.hypot(rx, ry);
}

/** Core parallel keep-apart rate formula shared by general and axis-aligned fast stamping. */
export function parallelKeepApartRateInt(
  surfaceGap: number,
  xyGap: number,
  dz: number,
  wantedGapMm: number,
  overlapFrac: number,
): number {
  const inGap3d = surfaceGap < wantedGapMm - 1e-4;
  let rate = 0;
  if (inGap3d) {
    const closeness = Math.max(0, 1 - surfaceGap / wantedGapMm);
    const baseRate = 0.75 + 1.2 * closeness + 2.4 * closeness * closeness;
    let aboveMult = 1.0;
    if (xyGap < wantedGapMm && dz > 0.3) {
      if (xyGap <= OVERHANG_XY_GAP_MM) {
        aboveMult = 2.5;
      } else {
        const t = (xyGap - OVERHANG_XY_GAP_MM) / Math.max(1e-4, wantedGapMm - OVERHANG_XY_GAP_MM);
        aboveMult = 1.0 + 1.5 * (1 - t);
      }
    }
    rate = baseRate * aboveMult * overlapFrac;
  } else if (xyGap <= OVERHANG_XY_GAP_MM && dz > 0.3 && dz <= OVERHANG_MAX_DZ_MM) {
    const dropFrac = Math.max(0, 1 - (dz - wantedGapMm) / Math.max(1, OVERHANG_MAX_DZ_MM - wantedGapMm));
    rate = 2.4 * (0.3 + 0.7 * dropFrac) * overlapFrac;
  }
  return Math.round(rate * KEEP_APART_RATE_SCALE);
}

/**
 * Pure deterministic scaled per-mm keep-apart penalty rate for a grid edge of `edgeAxis`
 * caused by an opposite-supply segment `seg`. Bit-exact reversible when stamped with +1 / -1.
 */
export function edgeKeepApartRateInt(
  edgeAxis: 0 | 1 | 2,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  seg: FrameSegment,
  segLen: number,
  uSegX: number, uSegY: number, uSegZ: number,
  wireRadiusMm: number,
  wantedGapMm: number,
): number {
  if (segLen < 0.25) return 0;
  const s0 = seg.start[0], s1 = seg.start[1], s2 = seg.start[2];
  const e0 = seg.end[0], e1 = seg.end[1], e2 = seg.end[2];
  const sumR = wireRadiusMm + seg.radiusMm;
  const cosPar = Math.abs(edgeAxis === 0 ? uSegX : edgeAxis === 1 ? uSegY : uSegZ);

  // Fast reject on parallel axial overlap BEFORE any 3D/2D segment distance math.
  let overlapFrac = 1;
  if (cosPar >= 0.35) {
    const projA = (ax - s0) * uSegX + (ay - s1) * uSegY + (az - s2) * uSegZ;
    const projB = (bx - s0) * uSegX + (by - s1) * uSegY + (bz - s2) * uSegZ;
    const loProj = Math.min(projA, projB);
    const hiProj = Math.max(projA, projB);
    const overlapLen = Math.min(hiProj, segLen) - Math.max(loProj, 0);
    if (overlapLen <= 0.05) return 0;
    overlapFrac = Math.min(1, overlapLen / Math.max(1e-4, hiProj - loProj));
  }

  const dXY = segmentMinDist2D(ax, ay, bx, by, s0, s1, e0, e1);
  const xyGap = Math.max(0, dXY - sumR);
  if (xyGap >= wantedGapMm) return 0;

  const dz = Math.abs(0.5 * (az + bz) - 0.5 * (s2 + e2));
  if (dz > OVERHANG_MAX_DZ_MM + sumR) return 0;
  if (xyGap > OVERHANG_XY_GAP_MM && dz > wantedGapMm + sumR + Math.abs(az - bz) * 0.5 + Math.abs(s2 - e2) * 0.5) return 0;

  const d3 = segmentMinDist3(ax, ay, az, bx, by, bz, s0, s1, s2, e0, e1, e2);
  const surfaceGap = Math.max(0, d3 - sumR);
  const inGap3d = surfaceGap < wantedGapMm - 1e-4;

  const isDirectOverhang =
    cosPar >= 0.35 &&
    xyGap <= OVERHANG_XY_GAP_MM &&
    dz > 0.3 &&
    dz <= OVERHANG_MAX_DZ_MM;

  if (!inGap3d && !isDirectOverhang) return 0;

  // Case 1: right-angle crossing (e.g. X edge crossing Y segment, or vertical vs horizontal).
  if (cosPar < 0.35) {
    if (xyGap > OVERHANG_XY_GAP_MM) return 0;
    const isHorizCross = edgeAxis < 2 && Math.abs(uSegZ) < 0.35;
    if (isHorizCross) {
      const clearZ = dz - sumR;
      if (clearZ >= 2.0) {
        return Math.round(0.35 * KEEP_APART_RATE_SCALE);
      }
      const tight = Math.max(0, 1 - clearZ / 2.0);
      return Math.round((0.8 + 2.4 * tight) * KEEP_APART_RATE_SCALE);
    }
    if (inGap3d) {
      const closeness = Math.max(0, 1 - surfaceGap / wantedGapMm);
      return Math.round(1.2 * closeness * KEEP_APART_RATE_SCALE);
    }
    return 0;
  }

  return parallelKeepApartRateInt(surfaceGap, xyGap, dz, wantedGapMm, overlapFrac);
}

type SegInfo = {
  a: V3;
  b: V3;
  ux: number;
  uy: number;
  uz: number;
  len: number;
  r: number;
  minX: number; maxX: number;
  minY: number; maxY: number;
  minZ: number; maxZ: number;
};

function makeSegInfos(paths: readonly V3[][], radiusMm: number): SegInfo[] {
  const out: SegInfo[] = [];
  for (const poly of paths) {
    for (let i = 0; i < poly.length - 1; i++) {
      const a = poly[i];
      const b = poly[i + 1];
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
      const len = Math.hypot(dx, dy, dz);
      if (len < 1e-4) continue;
      out.push({
        a, b,
        ux: dx / len, uy: dy / len, uz: dz / len,
        len,
        r: radiusMm,
        minX: Math.min(a[0], b[0]), maxX: Math.max(a[0], b[0]),
        minY: Math.min(a[1], b[1]), maxY: Math.max(a[1], b[1]),
        minZ: Math.min(a[2], b[2]), maxZ: Math.max(a[2], b[2]),
      });
    }
  }
  return out;
}

function closestPointOnSegment(px: number, py: number, pz: number, seg: SegInfo): {
  qx: number; qy: number; qz: number;
  dist: number;
  t: number;
} {
  const dx = seg.b[0] - seg.a[0];
  const dy = seg.b[1] - seg.a[1];
  const dz = seg.b[2] - seg.a[2];
  const lenSq = seg.len * seg.len;
  const rawT = lenSq > 1e-10
    ? ((px - seg.a[0]) * dx + (py - seg.a[1]) * dy + (pz - seg.a[2]) * dz) / lenSq
    : 0;
  const t = Math.max(0, Math.min(1, rawT));
  const qx = seg.a[0] + dx * t;
  const qy = seg.a[1] + dy * t;
  const qz = seg.a[2] + dz * t;
  return { qx, qy, qz, dist: Math.hypot(px - qx, py - qy, pz - qz), t };
}

function nearestPartInfo(
  at: V3,
  spec: Spec,
  built: Pick<Built, 'parts'>,
): { id?: string; label: string } {
  const specPartById = new Map(spec.parts.map(p => [p.id, p]));
  let bestId: string | undefined;
  let bestDist = Infinity;
  for (const bp of built.parts) {
    const [x0, x1, y0, y1, z0, z1] = bp.box;
    const dx = Math.max(x0 - at[0], 0, at[0] - x1);
    const dy = Math.max(y0 - at[1], 0, at[1] - y1);
    const dz = Math.max(z0 - at[2], 0, at[2] - z1);
    const d = Math.hypot(dx, dy, dz);
    if (d < bestDist) {
      bestDist = d;
      bestId = bp.id;
    }
  }
  if (!bestId) return { label: 'the circuit' };
  const sp = specPartById.get(bestId);
  return { id: bestId, label: sp?.label?.trim() || bestId };
}

function sharedClosePinPitchMm(
  spec: Spec,
  built: Pick<Built, 'parts'>,
  partsMeta: Parts | undefined,
  partId: string | undefined,
  plusNetName: string,
  groundNetName: string,
): number | null {
  if (!partId || !partsMeta) return null;
  const bp = built.parts.find(p => p.id === partId);
  const meta = bp ? partsMeta[bp.type] : undefined;
  if (!bp || !meta) return null;
  const plusSpec = spec.nets.find(n => n.name === plusNetName);
  const gndSpec = spec.nets.find(n => n.name === groundNetName);
  if (!plusSpec || !gndSpec) return null;
  const plusPins = plusSpec.pins.filter(([id]) => id === partId).map(([, pn]) => pn);
  const gndPins = gndSpec.pins.filter(([id]) => id === partId).map(([, pn]) => pn);
  if (plusPins.length === 0 || gndPins.length === 0) return null;

  const pinWorld = (pn: string): V3 | null => {
    const entry = meta.pins.find(([name]) => name === pn);
    const local: V3 | null = entry
      ? entry[1]
      : bp.type === 'power'
        ? (/gnd|vss|0v|-/i.test(pn) ? [1.27, 0, -5] : [-1.27, 0, -5])
        : null;
    if (!local) return null;
    const r = rotPt(bp.rot, local);
    return [bp.pos[0] + r[0], bp.pos[1] + r[1], bp.pos[2] + r[2]];
  };

  let minPitch = Infinity;
  for (const pp of plusPins) {
    const wp = pinWorld(pp);
    if (!wp) continue;
    for (const gp of gndPins) {
      const wg = pinWorld(gp);
      if (!wg) continue;
      const d = Math.hypot(wp[0] - wg[0], wp[1] - wg[1], wp[2] - wg[2]);
      if (d < minPitch) minPitch = d;
    }
  }
  return Number.isFinite(minPitch) ? minPitch : null;
}

const SAMPLE_STEP_MM = 0.5;
const MIN_REPORT_RUN_MM = 1.0;

/**
 * Measures every parallel or overhang stretch where opposite supply-side wires come closer
 * than `wantedGapMm` (surface-to-surface), excluding clean right-angle crossings with a height step.
 */
export function findClosePowerRuns(
  spec: Spec,
  built: Pick<Built, 'parts' | 'nets'>,
  partsMeta?: Parts,
  wantedGapMm = WANTED_POWER_GAP_MM,
): ClosePowerRun[] {
  if (wantedGapMm <= 0) return [];
  const sideMap = classifyBuiltSupplySides(spec, built, partsMeta);
  const plusNets = built.nets.filter(n => sideMap.get(n.name) === 1);
  const groundNets = built.nets.filter(n => sideMap.get(n.name) === -1);
  if (plusNets.length === 0 || groundNets.length === 0) return [];

  const specNetByName = new Map(spec.nets.map(n => [n.name, n]));
  const gndSegsByNet = new Map(groundNets.map(n => [n.name, makeSegInfos(n.paths, n.dia * 0.5)]));
  const runs: ClosePowerRun[] = [];

  for (const pNet of plusNets) {
    const rA = pNet.dia * 0.5;
    const pInsulated = Boolean(pNet.insulated || specNetByName.get(pNet.name)?.insulated);

    for (const gNet of groundNets) {
      const gSegs = gndSegsByNet.get(gNet.name)!;
      if (gSegs.length === 0) continue;
      const rB = gNet.dia * 0.5;
      const sumR = rA + rB;
      const gInsulated = Boolean(gNet.insulated || specNetByName.get(gNet.name)?.insulated);
      const eitherInsulated = pInsulated || gInsulated;
      const searchPadXY = wantedGapMm + sumR + 0.5;
      const searchPadZ = OVERHANG_MAX_DZ_MM + sumR + 0.5;

      for (const poly of pNet.paths) {
        if (poly.length < 2) continue;

        type ActiveStretch = {
          lengthMm: number;
          inGapLengthMm: number;
          overhangLengthMm: number;
          minGapMm: number;
          segments: [V3, V3][];
          weightedX: number;
          weightedY: number;
          weightedZ: number;
          gapRunMm: number;
        };
        let active: ActiveStretch | null = null;

        const flushActive = () => {
          if (!active) return;
          const isRealInGap = active.inGapLengthMm >= MIN_REPORT_RUN_MM;
          const isRealLongOverhang = active.overhangLengthMm >= LONG_OVERHANG_MIN_MM;
          if (isRealInGap || isRealLongOverhang) {
            const totalW = Math.max(1e-6, active.lengthMm);
            const at: V3 = [
              active.weightedX / totalW,
              active.weightedY / totalW,
              active.weightedZ / totalW,
            ];
            const near = nearestPartInfo(at, spec, built);
            const pitchMm = sharedClosePinPitchMm(spec, built, partsMeta, near.id, pNet.name, gNet.name);
            const pinLocked = pitchMm !== null && pitchMm - sumR < wantedGapMm;
            const overhang = active.overhangLengthMm >= 1.0;
            const minGapRounded = Math.max(0, Math.round(active.minGapMm * 10) / 10);
            const lenRounded = Math.round(active.lengthMm * 10) / 10;
            const reason = pinLocked
              ? `neighbouring pins on ${near.label} (${pitchMm!.toFixed(1)} mm apart)`
              : overhang
                ? `one wire runs above the other near ${near.label}`
                : `narrow pass near ${near.label}`;
            const text = overhang
              ? `Plus and ground run ${minGapRounded.toFixed(1)} mm apart for ${lenRounded.toFixed(1)} mm near ${near.label} (one above the other).`
              : `Plus and ground run ${minGapRounded.toFixed(1)} mm apart for ${lenRounded.toFixed(1)} mm near ${near.label}.`;
            runs.push({
              plusNet: pNet.name,
              groundNet: gNet.name,
              minGapMm: minGapRounded,
              lengthMm: lenRounded,
              overhang,
              insulated: eitherInsulated,
              ...(near.id ? { nearPartId: near.id } : {}),
              nearPartLabel: near.label,
              reason,
              at,
              segments: active.segments,
              text,
            });
          }
          active = null;
        };

        for (let sIdx = 0; sIdx < poly.length - 1; sIdx++) {
          const a = poly[sIdx];
          const b = poly[sIdx + 1];
          const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
          const segLen = Math.hypot(dx, dy, dz);
          if (segLen < 1e-4) continue;
          const uAx = dx / segLen, uAy = dy / segLen, uAz = dz / segLen;
          const steps = Math.max(1, Math.ceil(segLen / SAMPLE_STEP_MM));
          const ds = segLen / steps;

          for (let step = 0; step < steps; step++) {
            const t0 = step / steps;
            const t1 = (step + 1) / steps;
            const tm = (step + 0.5) / steps;
            const p0: V3 = [a[0] + dx * t0, a[1] + dy * t0, a[2] + dz * t0];
            const p1: V3 = [a[0] + dx * t1, a[1] + dy * t1, a[2] + dz * t1];
            const px = a[0] + dx * tm, py = a[1] + dy * tm, pz = a[2] + dz * tm;

            let hitInGap = false;
            let hitOverhang = false;
            let bestGap = Infinity;

            for (let gIdx = 0; gIdx < gSegs.length; gIdx++) {
              const gs = gSegs[gIdx];
              if (
                px < gs.minX - searchPadXY || px > gs.maxX + searchPadXY ||
                py < gs.minY - searchPadXY || py > gs.maxY + searchPadXY ||
                pz < gs.minZ - searchPadZ || pz > gs.maxZ + searchPadZ
              ) continue;

              const cp = closestPointOnSegment(px, py, pz, gs);
              const gap3d = cp.dist - sumR;
              const xyGap = Math.hypot(px - cp.qx, py - cp.qy) - sumR;
              const vDz = Math.abs(pz - cp.qz);
              const cosPar = Math.abs(uAx * gs.ux + uAy * gs.uy + uAz * gs.uz);

              // Exclude points purely retreating end-to-end away from an endpoint (e.g. opposite-direction pin exits).
              if ((cp.t <= 1e-4 || cp.t >= 1 - 1e-4) && cp.dist > 1e-4) {
                const axialCos = Math.abs(((cp.qx - px) * uAx + (cp.qy - py) * uAy + (cp.qz - pz) * uAz) / cp.dist);
                if (axialCos > 0.85) continue;
              }

              // Right-angle crossings (cosPar < 0.35) do not run alongside: wings away from the crossing
              // point (xyGap > 1.0 mm) are never a parallel close run, and crossings with a height step >= 1.5 mm are fine.
              if (cosPar < 0.35) {
                if (xyGap > 1.0) continue;
                if (vDz - sumR >= 1.5) continue;
              }

              const inGap3d = gap3d < wantedGapMm - 0.05;
              const isDirectOverhead =
                cosPar >= 0.35 &&
                xyGap <= OVERHANG_XY_GAP_MM &&
                vDz > 0.3 &&
                vDz <= OVERHANG_MAX_DZ_MM;

              if (inGap3d || isDirectOverhead) {
                if (inGap3d) hitInGap = true;
                if (xyGap <= OVERHANG_XY_GAP_MM && vDz > 0.3) hitOverhang = true;
                if (gap3d < bestGap) bestGap = gap3d;
              }
            }

            if (hitInGap || hitOverhang) {
              // Only merge high-overhang steps (gap3d >= wantedGapMm) with other high-overhang steps,
              // never mixing a tight 0.7 mm crossing point with a 9+ mm high span into one misleading minGap.
              if (hitInGap) {
                if (active && active.inGapLengthMm === 0) flushActive();
              } else if (hitOverhang) {
                if (active && active.inGapLengthMm > 0) flushActive();
              }
              if (!active) {
                active = {
                  lengthMm: 0,
                  inGapLengthMm: 0,
                  overhangLengthMm: 0,
                  minGapMm: Infinity,
                  segments: [],
                  weightedX: 0,
                  weightedY: 0,
                  weightedZ: 0,
                  gapRunMm: 0,
                };
              }
              active.gapRunMm = 0;
              active.lengthMm += ds;
              if (hitInGap) active.inGapLengthMm += ds;
              if (hitOverhang) active.overhangLengthMm += ds;
              if (bestGap < active.minGapMm) active.minGapMm = bestGap;
              active.weightedX += px * ds;
              active.weightedY += py * ds;
              active.weightedZ += pz * ds;
              // Merge collinear adjacent sample segments to keep amber mark list compact.
              const prevSeg = active.segments[active.segments.length - 1];
              if (
                prevSeg &&
                Math.hypot(prevSeg[1][0] - p0[0], prevSeg[1][1] - p0[1], prevSeg[1][2] - p0[2]) < 0.05 &&
                Math.abs((prevSeg[1][0] - prevSeg[0][0]) * uAy - (prevSeg[1][1] - prevSeg[0][1]) * uAx) < 1e-3 &&
                Math.abs((prevSeg[1][0] - prevSeg[0][0]) * uAz - (prevSeg[1][2] - prevSeg[0][2]) * uAx) < 1e-3
              ) {
                prevSeg[1] = p1;
              } else {
                active.segments.push([p0, p1]);
              }
            } else if (active) {
              active.gapRunMm += ds;
              if (active.gapRunMm > 1.5) flushActive();
            }
          }
        }
        flushActive();
      }
    }
  }

  // Sort worst first: overhang first, then longest, then tightest gap.
  runs.sort((a, b) => {
    if (a.overhang !== b.overhang) return a.overhang ? -1 : 1;
    if (Math.abs(b.lengthMm - a.lengthMm) > 0.5) return b.lengthMm - a.lengthMm;
    return a.minGapMm - b.minGapMm;
  });
  return runs;
}

/** Longest close power run length (mm) across a built sculpture (0 if none). */
export function longestClosePowerRunMm(runs: readonly ClosePowerRun[]): number {
  let worst = 0;
  for (const r of runs) {
    if (r.lengthMm > worst) worst = r.lengthMm;
  }
  return worst;
}

/**
 * Checks whether any candidate segment in `paths` creates or worsens a close power run against `oppositeSegs`
 * (used by Stage 7b buildable cleanup and Stage 9 strength bracing so post-routing passes never undo keep-apart).
 */
export function maxParallelCloseLengthMm(
  paths: readonly V3[][],
  wireRadiusMm: number,
  oppositeSegs: readonly FrameSegment[],
  wantedGapMm = WANTED_POWER_GAP_MM,
): number {
  if (wantedGapMm <= 0 || oppositeSegs.length === 0) return 0;
  const oppInfos: SegInfo[] = [];
  for (const s of oppositeSegs) {
    const dx = s.end[0] - s.start[0], dy = s.end[1] - s.start[1], dz = s.end[2] - s.start[2];
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-4) continue;
    oppInfos.push({
      a: s.start, b: s.end,
      ux: dx / len, uy: dy / len, uz: dz / len,
      len, r: s.radiusMm,
      minX: Math.min(s.start[0], s.end[0]), maxX: Math.max(s.start[0], s.end[0]),
      minY: Math.min(s.start[1], s.end[1]), maxY: Math.max(s.start[1], s.end[1]),
      minZ: Math.min(s.start[2], s.end[2]), maxZ: Math.max(s.start[2], s.end[2]),
    });
  }
  if (oppInfos.length === 0) return 0;

  let worst = 0;
  for (const poly of paths) {
    let runLen = 0;
    for (let i = 0; i < poly.length - 1; i++) {
      const a = poly[i], b = poly[i + 1];
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
      const segLen = Math.hypot(dx, dy, dz);
      if (segLen < 1e-4) continue;
      const uAx = dx / segLen, uAy = dy / segLen, uAz = dz / segLen;
      const steps = Math.max(1, Math.ceil(segLen / 1.0));
      const ds = segLen / steps;
      for (let st = 0; st < steps; st++) {
        const tm = (st + 0.5) / steps;
        const px = a[0] + dx * tm, py = a[1] + dy * tm, pz = a[2] + dz * tm;
        let close = false;
        for (const gs of oppInfos) {
          const sumR = wireRadiusMm + gs.r;
          const padXY = wantedGapMm + sumR + 0.5;
          if (
            px < gs.minX - padXY || px > gs.maxX + padXY ||
            py < gs.minY - padXY || py > gs.maxY + padXY ||
            pz < gs.minZ - OVERHANG_MAX_DZ_MM - sumR || pz > gs.maxZ + OVERHANG_MAX_DZ_MM + sumR
          ) continue;
          const cp = closestPointOnSegment(px, py, pz, gs);
          const gap3d = cp.dist - sumR;
          const xyGap = Math.hypot(px - cp.qx, py - cp.qy) - sumR;
          const vDz = Math.abs(pz - cp.qz);
          const cosPar = Math.abs(uAx * gs.ux + uAy * gs.uy + uAz * gs.uz);
          if ((cp.t <= 1e-4 || cp.t >= 1 - 1e-4) && cp.dist > 1e-4) {
            const axialCos = Math.abs(((cp.qx - px) * uAx + (cp.qy - py) * uAy + (cp.qz - pz) * uAz) / cp.dist);
            if (axialCos > 0.85) continue;
          }
          if (cosPar < 0.35) {
            if (xyGap > 1.0) continue;
            if (vDz - sumR >= 1.5) continue;
          }
          if (gap3d < wantedGapMm - 0.05 || (cosPar >= 0.35 && xyGap <= OVERHANG_XY_GAP_MM && vDz > 0.3 && vDz <= OVERHANG_MAX_DZ_MM)) {
            close = true;
            break;
          }
        }
        if (close) {
          runLen += ds;
          if (runLen > worst) worst = runLen;
        } else {
          runLen = 0;
        }
      }
    }
  }
  return worst;
}

export type RedBlackProximity = {
  minGapMm: number;
  close3Mm: number;
  close5Mm: number;
};

/**
 * Samples every red (`pwr`) wire every 0.5 mm against all black (`gnd`) wire and support segments,
 * returning the smallest surface-to-surface gap (mm) and mm of red wire closer than 3 mm and 5 mm.
 */
export function measureRedBlackProximity(
  redPaths: readonly V3[][],
  blackSegments: readonly FrameSegment[],
  wireRadiusMm: number,
): RedBlackProximity {
  if (redPaths.length === 0 || blackSegments.length === 0) {
    return { minGapMm: Infinity, close3Mm: 0, close5Mm: 0 };
  }
  const boxes = blackSegments.map(seg => ({
    seg,
    minX: Math.min(seg.start[0], seg.end[0]),
    maxX: Math.max(seg.start[0], seg.end[0]),
    minY: Math.min(seg.start[1], seg.end[1]),
    maxY: Math.max(seg.start[1], seg.end[1]),
    minZ: Math.min(seg.start[2], seg.end[2]),
    maxZ: Math.max(seg.start[2], seg.end[2]),
  }));
  let minGapMm = Infinity;
  let close3Mm = 0;
  let close5Mm = 0;
  for (const poly of redPaths) {
    for (let i = 1; i < poly.length; i++) {
      const a = poly[i - 1], b = poly[i];
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
      const length = Math.hypot(dx, dy, dz);
      if (length < 1e-4) continue;
      const steps = Math.max(1, Math.ceil(length / 0.5));
      const stepLength = length / steps;
      for (let step = 0; step < steps; step++) {
        const t = (step + 0.5) / steps;
        const px = a[0] + dx * t, py = a[1] + dy * t, pz = a[2] + dz * t;
        let bestGap = Infinity;
        for (let bi = 0; bi < boxes.length; bi++) {
          const item = boxes[bi];
          const sumR = wireRadiusMm + item.seg.radiusMm;
          if (bestGap < 5.0) {
            const cap = bestGap + sumR + 0.05;
            if (px < item.minX - cap || px > item.maxX + cap) continue;
            if (py < item.minY - cap || py > item.maxY + cap) continue;
            if (pz < item.minZ - cap || pz > item.maxZ + cap) continue;
          }
          const dist = segmentMinDist3(
            px, py, pz, px, py, pz,
            item.seg.start[0], item.seg.start[1], item.seg.start[2],
            item.seg.end[0], item.seg.end[1], item.seg.end[2],
          );
          const gap = dist - sumR;
          if (gap < bestGap) bestGap = gap;
        }
        if (bestGap < minGapMm) minGapMm = bestGap;
        if (bestGap < 3.0) close3Mm += stepLength;
        if (bestGap < 5.0) close5Mm += stepLength;
      }
    }
  }
  return { minGapMm, close3Mm, close5Mm };
}
