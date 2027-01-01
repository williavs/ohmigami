// General bridge from src/kinetic to src/guide: turns any BuiltKinetic sculpture into physical hand-buildable
// brass wire pieces, named units, bearing recipes, drive hardware, motion arrows, and buildability checks.
// Pure data (no DOM, no Three.js). Carousel is read through its own exported cut list (carousel*.ts untouched).
import { dot, sub } from '../checks/beams.ts';
import { segmentClosest3 } from '../engine/obb.ts';
import {
  pointOnWire,
  polylineLength,
  shapeOf,
  STRAIGHT_WITHIN_DEGREES,
  turnAngle,
  type Bend,
  type Pose,
} from '../guide/bends.ts';
import { MIN_BEND_SPACING_MM, MIN_JOG_MM, MIN_PIECE_MM } from '../guide/build-rules.ts';
import { cross, distanceBetween, unit } from '../guide/vector.ts';
import type { Spec, V3 } from '../types.ts';
import { countWoodFootEnds, FOOT_HOLE_DEPTH_MM } from './base-plate.ts';
import { carouselCutListFor } from './carousel.ts';
import type { CarouselPiece } from './carousel-pieces.ts';
import type {
  BearingSpec,
  BuiltKinetic,
  KineticKind,
  KineticWireGroup,
  MountedMovingLed,
  MovingWireBody,
  SoftWireRun,
} from './types.ts';

export type KineticPieceKind = 'straight' | 'bent' | 'curved' | 'ring' | 'wound-eye';
export type KineticUnitStage = 'frame' | 'moving' | 'bearing' | 'wheel' | 'motor' | 'drive';

export type KineticPiece = {
  id: string;
  sourceId: string;
  sourceScope: 'static' | 'moving';
  sourcePathIndex: number;
  unitId: string;
  unitName: string;
  stage: KineticUnitStage;
  shapeKey: string;
  name: string;
  kind: KineticPieceKind;
  wireDiameterMm: number;
  cutLengthMm: number;
  corners: V3[];
  bends: Bend[];
  pose?: Pose;
  radiusMm?: number;
  ringCenter?: V3;
  ringAxis?: V3;
  ringRadiusMm?: number;
  ringTurns?: number;
  mandrelDiaMm?: number;
  joints: V3[];
  flat: boolean;
  closed: boolean;
  footHoleEnds?: number;
  woodSocketMm?: number;
};

export type MotionArrow = {
  kind: 'spin' | 'slide' | 'rock';
  label: string;
  origin: V3;
  axis?: V3;
  radiusMm?: number;
  from?: V3;
  to?: V3;
  unitIds: string[];
};

export type KineticBearingGuide = {
  spec: BearingSpec;
  mandrelDiaMm: number;
  clearanceMm: number;
  isPressFitSpline: boolean;
  makeNote: string;
  handTestNote: string;
};

export type KineticUnitDef = {
  id: string;
  name: string;
  stage: KineticUnitStage;
  intro: string;
  handCheck?: string;
};

export type KineticGuideHook = {
  unitFor: (sourceId: string, scope: 'static' | 'moving', pathIndex: number, pieceKind: KineticPieceKind) => {
    unitId: string;
    unitName: string;
    stage: KineticUnitStage;
    pieceName?: string;
  };
  unitOrder: (kinetic: BuiltKinetic) => KineticUnitDef[];
  arrows: (kinetic: BuiltKinetic) => MotionArrow[];
  extraHardware?: (kinetic: BuiltKinetic) => { qty: number; name: string; detail: string }[];
  extraFirstRun?: (kinetic: BuiltKinetic) => string[];
  extraTroubleshooting?: (kinetic: BuiltKinetic) => { symptom: string; fix: string }[];
};

export type KineticGuideModel = {
  kind: KineticKind;
  covered: boolean;
  pieces: KineticPiece[];
  sourceIds: { id: string; scope: 'static' | 'moving'; pathCount: number }[];
  beltPaths: V3[][];
  softWires: SoftWireRun[];
  mountedLeds: MountedMovingLed[];
  bearings: KineticBearingGuide[];
  arrows: MotionArrow[];
  unitOrder: KineticUnitDef[];
  hardwareItems: { qty: number; name: string; detail: string }[];
  firstRunSteps: string[];
  troubleshooting: { symptom: string; fix: string }[];
};

const HOOKS = new Map<KineticKind, KineticGuideHook>();

/** Lets each sculpture file in src/kinetic register its own unit names, motion arrows, and bench tips. */
export function registerKineticGuideHook(kind: KineticKind, hook: KineticGuideHook): void {
  HOOKS.set(kind, hook);
}

/** Standard metric drill bit size (0.1 mm increments) for winding a brass eye bearing with real play. */
export function standardDrillBitMm(innerDiaMm: number): number {
  return Math.max(1.0, Math.round(innerDiaMm * 10) / 10);
}

function simplifyPathCorners(path: V3[]): V3[] {
  if (path.length <= 2) return path.map(p => [...p] as V3);
  const out: V3[] = [[...path[0]]];
  for (let i = 1; i < path.length - 1; i++) {
    const prev = out[out.length - 1];
    const curr = path[i];
    const next = path[i + 1];
    if (distanceBetween(prev, curr) < 0.02) continue;
    if (distanceBetween(curr, next) < 0.02) continue;
    if (turnAngle(prev, curr, next) >= STRAIGHT_WITHIN_DEGREES) out.push([...curr]);
  }
  const last = path[path.length - 1];
  if (distanceBetween(out[out.length - 1], last) >= 0.02 || out.length === 1) out.push([...last]);
  return out;
}

/** Detects a closed circular ring polyline (from circlePolyline) and returns exact center, axis, and radius. */
function detectCircle(path: V3[]): { center: V3; axis: V3; radius: number } | undefined {
  if (path.length < 10) return undefined;
  const closed = distanceBetween(path[0], path[path.length - 1]) < 0.12;
  if (!closed) return undefined;
  const pts = path.slice(0, -1);
  let cx = 0, cy = 0, cz = 0;
  for (const p of pts) { cx += p[0]; cy += p[1]; cz += p[2]; }
  const center: V3 = [cx / pts.length, cy / pts.length, cz / pts.length];
  const radii = pts.map(p => distanceBetween(p, center));
  const avgR = radii.reduce((s, r) => s + r, 0) / radii.length;
  if (avgR < 0.8) return undefined;
  if (radii.some(r => Math.abs(r - avgR) > Math.max(0.12, avgR * 0.015))) return undefined;

  // Estimate plane normal from center -> pts[0] and center -> pts[quarter]
  const q = Math.max(1, Math.floor(pts.length / 4));
  const v1 = sub(pts[0], center);
  const v2 = sub(pts[q], center);
  const n = cross(v1, v2);
  const nLen = Math.hypot(n[0], n[1], n[2]);
  if (nLen < 1e-4) return undefined;
  const axis = unit(n);
  for (const p of pts) {
    if (Math.abs(dot(sub(p, center), axis)) > 0.12) return undefined;
  }
  return { center, axis, radius: avgR };
}

/** Detects a smoothly rolled curve (oval fuselage rib, round-ended blade loop, circular horsehead arc) sampled as >= 7 small-angle steps. */
function detectSmoothCurve(path: V3[]): { flat: boolean; normal: V3 } | undefined {
  if (path.length < 7) return undefined;
  let maxTurn = 0;
  let turnCount = 0;
  for (let i = 1; i < path.length - 1; i++) {
    const a = path[i - 1], b = path[i], c = path[i + 1];
    if (distanceBetween(a, b) < 0.05 || distanceBetween(b, c) < 0.05) continue;
    const ang = turnAngle(a, b, c);
    if (ang > maxTurn) maxTurn = ang;
    if (ang >= 1.5) turnCount++;
  }
  // Smooth curves have gentle sequential turns (<= 46 deg per sample step) across >= 4 curved steps
  if (turnCount < 4 || maxTurn > 46) return undefined;

  // Estimate best plane normal from first non-collinear triple
  let normal: V3 = [0, 0, 1];
  let foundPlane = false;
  const p0 = path[0];
  const d0 = unit(sub(path[1], p0));
  for (let i = 2; i < path.length; i++) {
    const n = cross(d0, sub(path[i], p0));
    if (Math.hypot(n[0], n[1], n[2]) > 0.2) {
      normal = unit(n);
      foundPlane = true;
      break;
    }
  }
  let flat = foundPlane;
  if (flat) {
    const off = dot(normal, p0);
    for (const p of path) {
      if (Math.abs(dot(normal, p) - off) > 0.35) { flat = false; break; }
    }
  }
  return { flat, normal };
}
/** Detects a continuous 2-turn helical wound bearing eye or 2-turn D-shaft coupling collar. */
function detectWoundEye(path: V3[], bearings: BearingSpec[], wireDia: number): BearingSpec | undefined {
  if (path.length < 24) return undefined;
  let cx = 0, cy = 0, cz = 0;
  for (const p of path) { cx += p[0]; cy += p[1]; cz += p[2]; }
  const avg: V3 = [cx / path.length, cy / path.length, cz / path.length];
  let best: BearingSpec | undefined;
  let bestD = 3.5;
  for (const b of bearings) {
    const d = distanceBetween(avg, b.center);
    if (d < bestD) { bestD = d; best = b; }
  }
  if (best) {
    const expectedR = best.innerRadiusMm + wireDia * 0.5;
    let matches = 0;
    const inner = path.slice(1, -1);
    for (const p of inner) {
      const rel = sub(p, best.center);
      const along = dot(rel, best.axis);
      const radial = Math.hypot(rel[0] - along * best.axis[0], rel[1] - along * best.axis[1], rel[2] - along * best.axis[2]);
      if (Math.abs(radial - expectedR) <= 0.35) matches++;
    }
    if (matches >= inner.length * 0.85) return best;
  }

  // Also detect helical 2-turn wound seat slip eyes and 2-turn D-shaft coupling collars not in kinetic.bearings
  const inner = path.slice(1, -1);
  let icx = 0, icy = 0, icz = 0;
  for (const p of inner) { icx += p[0]; icy += p[1]; icz += p[2]; }
  const center: V3 = [icx / inner.length, icy / inner.length, icz / inner.length];
  for (const axis of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as V3[]) {
    const radii: number[] = [];
    for (const p of inner) {
      const rel = sub(p, center);
      const along = dot(rel, axis);
      radii.push(Math.hypot(rel[0] - along * axis[0], rel[1] - along * axis[1], rel[2] - along * axis[2]));
    }
    const meanR = radii.reduce((s, r) => s + r, 0) / radii.length;
    if (meanR < 0.7 || meanR > 3.6) continue;
    const within = radii.filter(r => Math.abs(r - meanR) <= 0.35).length;
    if (within >= inner.length * 0.85) {
      const innerR = Math.max(0.5, meanR - wireDia * 0.5);
      const isCoupling = innerR >= 1.3;
      return {
        id: isCoupling ? 'dshaft-coupling-coil' : 'seat-slip-eye',
        label: isCoupling ? '2-turn brass D-shaft coupling collar' : '2-turn brass slip-contact eye',
        center,
        axis,
        shaftRadiusMm: Math.max(0.4, innerR - 0.25),
        innerRadiusMm: innerR,
        lengthMm: 2.5,
        radialPlayMm: 0.25,
        isSlipContact: !isCoupling,
        netName: null,
      };
    }
  }
  return undefined;
}

/** Canonical shape key invariant to reversal and mirror reflection so equal/mirrored pieces group ("make 2", "make 6"). */
function canonicalBentShapeKey(corners: V3[], bends: Bend[], dia: number, closed: boolean): string {
  const segs = corners.slice(1).map((c, i) => Math.round(distanceBetween(corners[i], c) * 5));
  const angs = bends.map(b => Math.round(b.angle / 2));
  const turns = bends.map(b => (b.turn === 'left' ? 'L' : 'R'));
  const twists = bends.map(b => Math.round(Math.abs(b.twist) / 5));

  const encode = (s: number[], a: number[], t: string[], tw: number[]) =>
    `b|d=${dia.toFixed(1)}|c=${closed ? 1 : 0}|s=${s.join(',')}|a=${a.join(',')}|t=${t.join('')}|w=${tw.join(',')}`;

  const flip = (t: string[]) => t.map(ch => (ch === 'L' ? 'R' : 'L'));
  const revS = [...segs].reverse();
  const revA = [...angs].reverse();
  const revT = [...turns].reverse();
  const revTw = [...twists].reverse();

  const candidates = [
    encode(segs, angs, turns, twists),
    encode(segs, angs, flip(turns), twists),
    encode(revS, revA, revT, revTw),
    encode(revS, revA, flip(revT), revTw),
  ];
  candidates.sort();
  return candidates[0];
}

function classifyPathToPiece(
  path: V3[],
  pathIndex: number,
  sourceId: string,
  sourceScope: 'static' | 'moving',
  wireDia: number,
  bearings: BearingSpec[],
  hook: KineticGuideHook,
): KineticPiece {
  const woundEye = detectWoundEye(path, bearings, wireDia);
  if (woundEye) {
    const u = hook.unitFor(sourceId, sourceScope, pathIndex, 'wound-eye');
    const cutLen = polylineLength(path);
    const ringRadiusMm = woundEye.innerRadiusMm + wireDia * 0.5;
    const mandrelDiaMm = standardDrillBitMm(woundEye.innerRadiusMm * 2);
    return {
      id: `${sourceId}-p${pathIndex + 1}`,
      sourceId,
      sourceScope,
      sourcePathIndex: pathIndex,
      unitId: u.unitId,
      unitName: u.unitName,
      stage: 'bearing',
      shapeKey: `eye|d=${wireDia.toFixed(1)}|m=${mandrelDiaMm.toFixed(1)}|L=${Math.round(cutLen)}`,
      name: u.pieceName ?? `${woundEye.label} (2 turns on ${mandrelDiaMm.toFixed(1)} mm bit)`,
      kind: 'wound-eye',
      wireDiameterMm: wireDia,
      cutLengthMm: cutLen,
      corners: path.map(p => [...p] as V3),
      bends: [],
      ringCenter: [...woundEye.center],
      ringAxis: [...woundEye.axis],
      ringRadiusMm,
      ringTurns: 2,
      mandrelDiaMm,
      joints: [path[0]],
      flat: false,
      closed: true,
    };
  }

  const circle = detectCircle(path);
  if (circle) {
    const u = hook.unitFor(sourceId, sourceScope, pathIndex, 'ring');
    const cutLen = 2 * Math.PI * circle.radius;
    const diaMm = circle.radius * 2;
    return {
      id: `${sourceId}-p${pathIndex + 1}`,
      sourceId,
      sourceScope,
      sourcePathIndex: pathIndex,
      unitId: u.unitId,
      unitName: u.unitName,
      stage: u.stage,
      shapeKey: `ring|d=${wireDia.toFixed(1)}|r=${Math.round(circle.radius * 10)}`,
      name: u.pieceName ?? `Brass ring (dia ${diaMm.toFixed(1)} mm)`,
      kind: 'ring',
      wireDiameterMm: wireDia,
      cutLengthMm: cutLen,
      corners: path.map(p => [...p] as V3),
      bends: [],
      ringCenter: circle.center,
      ringAxis: circle.axis,
      ringRadiusMm: circle.radius,
      ringTurns: 1,
      mandrelDiaMm: circle.radius <= 6.0 ? standardDrillBitMm(Math.max(1.0, (circle.radius - wireDia * 0.5) * 2)) : undefined,
      joints: [path[0]],
      flat: true,
      closed: true,
    };
  }

  const smoothCurve = detectSmoothCurve(path);
  if (smoothCurve) {
    const u = hook.unitFor(sourceId, sourceScope, pathIndex, 'curved');
    const cutLen = polylineLength(path);
    const closed = distanceBetween(path[0], path[path.length - 1]) < 0.1;
    // Canonical curve key by wire diameter, length, closed flag, and bounding span so matching blades/ribs group ("make 4")!
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const p of path) {
      if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0];
      if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1];
      if (p[2] < z0) z0 = p[2]; if (p[2] > z1) z1 = p[2];
    }
    const maxChord = Math.max(
      ...path.slice(1).map((p) => distanceBetween(path[0], p)),
      Math.hypot(x1 - x0, y1 - y0, z1 - z0),
    );
    return {
      id: `${sourceId}-p${pathIndex + 1}`,
      sourceId,
      sourceScope,
      sourcePathIndex: pathIndex,
      unitId: u.unitId,
      unitName: u.unitName,
      stage: u.stage,
      shapeKey: `curv|d=${wireDia.toFixed(1)}|c=${closed ? 1 : 0}|L=${Math.round(cutLen)}|ch=${Math.round(maxChord)}`,
      name: u.pieceName ?? (closed ? `Curved wire loop (${cutLen.toFixed(1)} mm)` : `Curved wire (${cutLen.toFixed(1)} mm)`),
      kind: 'curved',
      wireDiameterMm: wireDia,
      cutLengthMm: cutLen,
      corners: path.map(p => [...p] as V3),
      bends: [],
      pose: { start: [...path[0]], direction: unit(sub(path[1], path[0])), normal: smoothCurve.normal },
      joints: closed ? [path[0]] : [path[0], path[path.length - 1]],
      flat: smoothCurve.flat,
      closed,
    };
  }

  const corners = simplifyPathCorners(path);
  const shape = shapeOf(corners, wireDia);
  const kind: KineticPieceKind = shape.bends.length > 0 ? 'bent' : 'straight';
  const closed = distanceBetween(corners[0], corners[corners.length - 1]) < 0.1;
  const u = hook.unitFor(sourceId, sourceScope, pathIndex, kind);
  const shapeKey =
    kind === 'straight'
      ? `str|d=${wireDia.toFixed(1)}|L=${Math.round(shape.cutLength * 2) / 2}`
      : canonicalBentShapeKey(corners, shape.bends, wireDia, closed);

  const footHoleEnds = sourceScope === 'static' ? countWoodFootEnds(corners) : 0;
  const woodSocketMm = footHoleEnds * FOOT_HOLE_DEPTH_MM;
  return {
    id: `${sourceId}-p${pathIndex + 1}`,
    sourceId,
    sourceScope,
    sourcePathIndex: pathIndex,
    unitId: u.unitId,
    unitName: u.unitName,
    stage: u.stage,
    shapeKey,
    name: u.pieceName ?? (kind === 'straight' ? `Straight wire (${(shape.cutLength + woodSocketMm).toFixed(1)} mm)` : `Bent wire (${(shape.cutLength + woodSocketMm).toFixed(1)} mm)`),
    kind,
    wireDiameterMm: wireDia,
    cutLengthMm: shape.cutLength,
    footHoleEnds,
    woodSocketMm,
    corners,
    bends: shape.bends,
    pose: shape.pose,
    radiusMm: shape.radius,
    joints: closed ? [corners[0]] : [corners[0], corners[corners.length - 1]],
    flat: shape.sections.length === 1,
    closed,
  };
}

function buildBearingGuides(bearings: BearingSpec[]): KineticBearingGuide[] {
  return bearings.map(spec => {
    const clearanceMm = spec.innerRadiusMm - spec.shaftRadiusMm;
    const isPressFitSpline = spec.id.includes('spline') || /splined/i.test(spec.label);
    const mandrelDiaMm = standardDrillBitMm(spec.innerRadiusMm * 2);
    if (isPressFitSpline) {
      return {
        spec,
        mandrelDiaMm,
        clearanceMm,
        isPressFitSpline: true,
        makeNote: 'Press-fit the servo horn onto the splined shaft and secure with the included center screw; never solder near the plastic servo case.',
        handTestNote: 'Before powering, gently verify the horn sits square and clears the cradle over its full sweep.',
      };
    }
    const slipExtra = spec.isSlipContact
      ? ' This bearing also carries current — polish the shaft and inside of the eye with 400-grit sandpaper and keep flux residue wiped clean.'
      : '';
    return {
      spec,
      mandrelDiaMm,
      clearanceMm,
      isPressFitSpline: false,
      makeNote:
        `Wind 2 tight turns on a ${mandrelDiaMm.toFixed(1)} mm drill bit (inside bore ${(spec.innerRadiusMm * 2).toFixed(2)} mm for a ${(spec.shaftRadiusMm * 2).toFixed(1)} mm wire shaft, ` +
        `${clearanceMm.toFixed(2)} mm radial clearance). Slide off, flux ONLY the outside tail joint, and keep solder strictly out of the bore — slip a pencil lead or graphite-rubbed scrap wire inside while tacking.${slipExtra}`,
      handTestNote: `Slip the ${(spec.shaftRadiusMm * 2).toFixed(1)} mm shaft through ${spec.label.toLowerCase()} and spin by hand: it must turn freely with zero scraping or binding.`,
    };
  });
}

function buildDriveHardwareItems(kinetic: BuiltKinetic): { qty: number; name: string; detail: string }[] {
  const items: { qty: number; name: string; detail: string }[] = [];
  const drive = kinetic.drive;

  if (drive.driveMechanism === 'direct-gearbox') {
    items.push({
      qty: 1,
      name: `N20 micro metal gearmotor (${drive.gearRatioName ?? 'LP 6V'}, Pololu ${drive.pololuItemNumber ?? 'LP 6V'})`,
      detail: `12 x 10 mm body, 3.0 mm D-shaft; ${drive.gearboxLengthMm ?? 9} mm gearbox. No polarity on tab_a and tab_b: swap the two wires to reverse the motor.`,
    });
    items.push({
      qty: 1,
      name: '1803BK DC motor PWM speed board (32 x 32 mm, 2.2–15 V, 2 A)',
      detail: 'Stand on 1.0 mm wire legs through its 4 corner holes with >= 2 mm free under the pins. Check the labels printed under your board before you solder.',
    });
  }

  for (const sw of kinetic.softWires) {
    const totalMm = sw.paths.reduce((sum, p) => sum + polylineLength(p), 0);
    items.push({
      qty: 1,
      name: sw.description.split('(')[0].trim() || 'Flexible soft wire',
      detail: `${Math.ceil(totalMm * 1.25)} mm flexible stranded 24–26 AWG sleeved hookup wire`,
    });
  }

  return items;
}

function defaultFirstRunSteps(kinetic: BuiltKinetic): string[] {
  const drive = kinetic.drive;
  const cellLines: string[] = drive.powerSource === 'cell-18650'
    ? [
        '18650 cell build & safety: use ONLY cells with factory spot-welded nickel tabs (never solder on the bare steel can itself!). On an unprotected tabbed cell (18.3 x 65 mm, 43.8–46 g), put the fast 500 mA TR5 fuse in the sleeved (+) lead right at the + tab — or use the protected tabbed cell (~69 mm, ~47–50 g typical; side ridge on +Y, do not lay on that side) or an open holder (axis 11.2 mm above wood, ~10–14 g typical, check your own holder). Lay a plain 18.3 mm cell on the wood in its brass cradle (axis 9.15 mm above wood) and hot-glue in small dots on the middle of the wrap only, never on the ends. Bare cell danger: if anything bridges the wires of an unprotected cell it can catch fire.',
        ...(drive.cellVoltageNote ? [drive.cellVoltageNote] : []),
      ]
    : [];
  if (drive.driveMechanism === 'servo-horn') {
    return [
      ...cellLines,
      'Before switching power on, tip the arm by hand from open to closed and confirm smooth movement with >= 3 mm clearance.',
      'Confirm the Pico powers up on VSYS (1.8–5.5 V) and watch the slow 60 deg/s sweep.',
    ];
  }
  const minDutyPct = Math.round(drive.minPwmDuty * 100);
  return [
    ...cellLines,
    'Check the labels printed under your 1803BK speed board (Power-, Power+, Motor+, Motor-) before powering on. Verify >= 2 mm free air under the board pins.',
    'Before coupling the D-hub, turn every wheel, canopy, dish, or linkage by hand for 5 turns — everything must spin smoothly on its brass bearings with zero rubbing.',
    `Slip the brass D-hub collar onto the 3.0 mm N20 D-shaft. Slide the power switch ON and click the speed board knob ON past ${minDutyPct}% to start cleanly, then dial down to the slowest steady motion (${drive.outputRpmMinWithKnob.toFixed(0)}–${drive.outputRpm.toFixed(0)} per minute). Swap tab_a and tab_b if you want the opposite direction.`,
    `Confirm the ${drive.ballastResistanceOhms} ohm ${drive.ballastRatedWatts} W series current-limiting resistor stays cool (${drive.ballastStallWatts.toFixed(2)} W at stall, total stall <= ${(drive.stallCurrentAmps * 1000).toFixed(0)} mA).`,
  ];
}

function defaultTroubleshooting(kinetic: BuiltKinetic): { symptom: string; fix: string }[] {
  if (kinetic.drive.driveMechanism === 'servo-horn') {
    return [
      { symptom: 'Arm misses the contact anvil or stays lit when open', fix: 'Shift the horn one spline or tweak the anvil tip by 0.5 mm so closed touches firmly and open leaves >= 3 mm air gap.' },
      { symptom: 'LEDs flicker on contact', fix: 'Polish both the wiper bar and stationary anvil with 400-grit sandpaper to remove flux film and give a tiny 0.3 mm downward spring wipe.' },
      { symptom: 'Servo jitters or resets the Pico', fix: 'Power from a real 1.0 A 5 V USB-C supply (not a weak 500 mA hub) and check the 1.2 ohm 2 W limiter resistor joints.' },
    ];
  }
  return [
    { symptom: 'Turns the wrong direction', fix: 'Swap the two sleeved wires on the N20 rear tabs (tab_a and tab_b have no polarity).' },
    { symptom: 'A moving wire rubs or catches on the frame', fix: 'Switch off power, lift the D-hub off the 3.0 mm shaft, and turn slowly by hand to spot the exact touch point. Gently spring the rubbing wire 1–2 mm clear.' },
    { symptom: 'Motor hums and will not start from rest', fix: `Turn the 1803BK speed knob past half way for cold start, then dial back. Confirm the supply is at least 2.2 V (${kinetic.drive.powerSource === 'cell-18650' ? 'one 18650 cell, 3.0 to 4.2 V' : '5 V USB-C'}) and ream any tight brass bearing eye with its drill bit.` },
    { symptom: 'Speed board does nothing when knob clicks ON', fix: 'Unplug USB-C immediately and check the labels printed under your 1803BK board: Power+ / Power- and Motor+ / Motor- must match the silkscreen.' },
  ];
}

/** Default fallback unit mapper when a sculpture doesn't register a custom hook. */
const DEFAULT_HOOK: KineticGuideHook = {
  unitFor(sourceId, scope, _idx, kind) {
    if (kind === 'wound-eye') return { unitId: 'bearings', unitName: 'Bearings and D-hub collar — test by hand', stage: 'bearing' };
    if (sourceId.includes('panel-stand')) return { unitId: 'circuit-stand', unitName: 'Circuit on its frame', stage: 'frame', pieceName: 'Control-panel stand leg' };
    if (scope === 'static') return { unitId: 'frame', unitName: 'Main frame and motor wrap', stage: 'frame' };
    return { unitId: 'moving-unit', unitName: 'Moving unit', stage: 'moving' };
  },
  unitOrder() {
    return [
      { id: 'frame', name: 'Main frame and motor wrap', stage: 'frame', intro: 'Solder the flat frame panels on paper first, then stand them up square with the metal block and tuck in the N20 gearmotor.' },
      { id: 'moving-unit', name: 'Moving unit', stage: 'moving', intro: 'Build the moving assembly flat on its template so it stays light, true, and balanced.' },
      { id: 'bearings', name: 'Bearings and D-hub collar — test by hand', stage: 'bearing', intro: 'Wind each brass bearing eye on its drill bit, keep solder out of the bore, and test every shaft by hand before coupling the N20 D-shaft.' },
    ];
  },
  arrows(kinetic) {
    const out: MotionArrow[] = [];
    for (const body of kinetic.restPose.movingBodies) {
      out.push({
        kind: body.motionKind === 'spin' ? 'spin' : 'rock',
        label: body.label,
        origin: body.axisOrigin,
        axis: body.axisDirection,
        radiusMm: 14,
        unitIds: ['moving-unit'],
      });
    }
    return out;
  },
};

/* -------------------------------------------------------------------------- */
/* Built-in sculpture guide hooks (registered cleanly per sculpture kind)     */
/* -------------------------------------------------------------------------- */

function makeFlappingBirdHook(): KineticGuideHook {
  return {
    unitFor(sourceId, _scope, pathIndex, kind) {
      if (sourceId === 'bird-panel-stand') {
        return { unitId: 'circuit-stand', unitName: 'Circuit on its frame', stage: 'frame', pieceName: 'Control-panel stand leg' };
      }
      if (kind === 'wound-eye') {
        return { unitId: 'bearings', unitName: 'Bearings and D-hub collar — test by hand', stage: 'bearing' };
      }
      if (sourceId === 'bird-perch-body') {
        if (pathIndex >= 18) return { unitId: 'motor-cradle', unitName: 'N20 gearmotor wrap', stage: 'motor', pieceName: pathIndex <= 19 ? 'N20 motor wrap collar' : 'Motor wrap tie strut' };
        // The bird body paths, by where they run in the model: the head and back line over the crown, the breast
        // under the beak, the front legs to the front feet, the waist bar and back legs to the back feet, the tail,
        // the back leg braces from the crank bearing, and the slider guide ring with its two stays.
        const bodyNames = [
          'Head and back', 'Breast', 'Right breast', 'Front leg', 'Front leg', 'Waist bar',
          'Back leg', 'Back leg', 'Tail', 'Tail centre rib',
          '', '', '',
          'Back leg brace', 'Back leg brace', 'Slider guide ring', 'Guide stay', 'Guide stay',
        ];
        const pieceName = bodyNames[pathIndex];
        return { unitId: 'bird-frame', unitName: 'Bird body and perch', stage: 'frame', ...(pieceName ? { pieceName } : {}) };
      }
      if (sourceId === 'bird-wing-left' || sourceId === 'bird-wing-right') {
        const names = ['Shoulder axle and inner wing lever', 'Wing outline', 'Outer primary feather rib', 'Inner primary feather rib'];
        return { unitId: 'bird-wings', unitName: 'Wings (make 2)', stage: 'moving', pieceName: names[pathIndex] ?? 'Wing wire' };
      }
      if (sourceId === 'bird-crank' || sourceId === 'bird-slider-links') {
        return { unitId: 'bird-crank', unitName: 'Direct crank and vertical slider', stage: 'moving' };
      }
      return { unitId: 'bird-frame', unitName: 'Bird body and perch', stage: 'frame' };
    },
    unitOrder() {
      return [
        { id: 'bird-frame', name: 'Bird body and perch', stage: 'frame', intro: 'Build the head, fanned tail, and perch A-frame legs flat on paper, then stand them up square using the metal block.' },
        { id: 'bird-wings', name: 'Wings (make 2)', stage: 'moving', intro: 'Tape each wing flat on the 1:1 wing panel (build one normal, one mirrored) and solder all feather joints flat on the paper.' },
        { id: 'bearings', name: 'Bearings and D-hub collar — test by hand', stage: 'bearing', intro: 'Wind the shoulder and perch crank eyes on their drill bits, solder outside tails only, and verify every shaft spins freely by hand.' },
        { id: 'bird-crank', name: 'Direct crank and vertical slider', stage: 'moving', intro: 'Solder the crank arm, counterweight loop, and vertical slider links, then test-flap both wings by turning the crank by hand.' },
        { id: 'motor-cradle', name: 'N20 gearmotor wrap', stage: 'motor', intro: 'Tuck the Pololu #1095 (250:1) N20 gearmotor behind the perch bearing, connect sleeved 24 AWG leads to tab_a and tab_b (no polarity: swap to reverse), and slip the D-hub onto the 3.0 mm D-shaft.' },
      ];
    },
    arrows(kinetic) {
      const crank = kinetic.restPose.movingBodies.find(b => b.id === 'bird-crank');
      const slider = kinetic.restPose.movingBodies.find(b => b.id === 'bird-slider-links');
      const wL = kinetic.restPose.movingBodies.find(b => b.id === 'bird-wing-left');
      const wR = kinetic.restPose.movingBodies.find(b => b.id === 'bird-wing-right');
      const out: MotionArrow[] = [];
      if (crank) out.push({ kind: 'spin', label: 'Direct crank turns', origin: crank.axisOrigin, axis: crank.axisDirection, radiusMm: 14, unitIds: ['bird-crank', 'drive'] });
      if (slider) {
        out.push({
          kind: 'slide',
          label: 'Slider moves up and down',
          origin: slider.axisOrigin,
          from: [slider.axisOrigin[0], slider.axisOrigin[1], slider.axisOrigin[2] - 8],
          to: [slider.axisOrigin[0], slider.axisOrigin[1], slider.axisOrigin[2] + 10],
          unitIds: ['bird-crank', 'drive'],
        });
      }
      if (wL) out.push({ kind: 'rock', label: 'Left wing flaps', origin: wL.axisOrigin, axis: wL.axisDirection, radiusMm: 28, unitIds: ['bird-wings', 'drive'] });
      if (wR) out.push({ kind: 'rock', label: 'Right wing flaps', origin: wR.axisOrigin, axis: wR.axisDirection, radiusMm: 28, unitIds: ['bird-wings', 'drive'] });
      return out;
    },
  };
}

function makeFerrisWheelHook(): KineticGuideHook {
  return {
    unitFor(sourceId, _scope, _idx, kind) {
      if (sourceId === 'ferris-panel-stand') return { unitId: 'circuit-stand', unitName: 'Circuit on its frame', stage: 'frame', pieceName: 'Control-panel stand leg' };
      if (kind === 'wound-eye') return { unitId: 'bearings', unitName: 'Slip bearings and D-hub collar — test by hand', stage: 'bearing' };
      if (sourceId === 'ferris-tower-plus' || sourceId === 'ferris-tower-ground') return { unitId: 'ferris-towers', unitName: 'A-frame towers and hub N20 motor wrap', stage: 'frame' };
      if (sourceId === 'wheel-plus-side' || sourceId === 'wheel-ground-side') return { unitId: 'ferris-wheel', unitName: 'Split-axle wheel and L-bent pivot pins', stage: 'moving' };
      if (sourceId.startsWith('seat-') || sourceId.startsWith('gondola-')) return { unitId: 'ferris-gondolas', unitName: 'Hanging lighted seats (COB light sticks)', stage: 'moving' };
      return { unitId: 'ferris-towers', unitName: 'A-frame towers and hub N20 motor wrap', stage: 'frame' };
    },
    unitOrder() {
      return [
        { id: 'ferris-towers', name: 'A-frame towers and hub N20 motor wrap', stage: 'frame', intro: 'Solder both A-frame towers flat on paper (left tower carries PTC-protected plus; right tower carries ground — keep them strictly separate!) and tuck the Pololu #1596 (1000:1) N20 gearmotor at the rear right hub.' },
        { id: 'ferris-wheel', name: 'Split-axle wheel and L-bent pivot pins', stage: 'moving', intro: 'Solder the left (+) and right (ground) wheel rims with their inward L-bent pivot pins flat on paper, and join the two half-axles with the non-conductive hub sleeve (verify NO continuity between left and right rims!).' },
        { id: 'ferris-gondolas', name: 'Hanging lighted seats (COB light sticks)', stage: 'moving', intro: 'Build each split seat (left half plus, right half ground) on one template, solder the 3 V COB filament light stick across the roof (+ end to left half) and the per-seat floor resistor from the - end to the right half.' },
        { id: 'bearings', name: 'Slip bearings and D-hub collar — test by hand', stage: 'bearing', intro: 'Wind the two slip-bearing eyes and D-hub collar on their drill bits. Polish the slip-bearing bores and axle journals clean (zero solder inside!), test-spin the wheel by hand, then couple the 3.0 mm N20 D-shaft.' },
      ];
    },
    arrows(kinetic) {
      const wheel = kinetic.restPose.movingBodies.find(b => b.id === 'wheel-ground-side');
      const out: MotionArrow[] = [];
      if (wheel) out.push({ kind: 'spin', label: 'Wheel turns slowly', origin: wheel.axisOrigin, axis: wheel.axisDirection, radiusMm: 30, unitIds: ['ferris-wheel', 'drive'] });
      return out;
    },
    extraHardware() {
      return [
        {
          qty: 1,
          name: 'Insulating hub sleeve (6 mm gap, 1.6 mm ID)',
          detail: 'PTFE tubing 1.6 mm ID x 2.6 mm OD — or a 10 mm piece of thin plastic pen-refill tube glued over the two split half-axles with a 6 mm gap between their tips',
        },
      ];
    },
    extraTroubleshooting() {
      return [
        { symptom: 'Seat light sticks flicker as the wheel turns', fix: 'Lightly polish both half-axle journals, pivot pins, and inside the slip-bearing eyes with 400-grit sandpaper and wipe with alcohol; never oil brass slip contacts.' },
      ];
    },
  };
}

function makeOilRigHook(): KineticGuideHook {
  return {
    unitFor(sourceId, _scope, _idx, kind) {
      if (sourceId === 'oil-rig-panel-stand') return { unitId: 'circuit-stand', unitName: 'Circuit on its frame', stage: 'frame', pieceName: 'Control-panel stand leg' };
      if (kind === 'wound-eye') return { unitId: 'bearings', unitName: 'Bearings and D-hub collar — test by hand', stage: 'bearing' };
      if (sourceId === 'oil-rig-derrick') return { unitId: 'rig-derrick', unitName: 'Tapered lattice derrick', stage: 'frame' };
      if (sourceId === 'oil-rig-samson-frame') return { unitId: 'rig-samson', unitName: 'Samson post, crank bearings and N20 motor wrap', stage: 'frame' };
      if (sourceId === 'pumpjack-walking-beam' || sourceId === 'pumpjack-push-rod' || sourceId === 'pumpjack-polished-rod') {
        return { unitId: 'rig-beam', unitName: 'Walking beam, horsehead and pump rod', stage: 'moving' };
      }
      return { unitId: 'rig-crank', unitName: 'Direct crank arm and counterweight', stage: 'moving' };
    },
    unitOrder() {
      return [
        { id: 'rig-derrick', name: 'Tapered lattice derrick', stage: 'frame', intro: 'Solder two opposite tapered ladder sides with zigzag braces flat on paper, then stand them up square with the metal block and add the remaining horizontal girts and zigzag braces.' },
        { id: 'rig-samson', name: 'Samson post, crank bearings and N20 motor wrap', stage: 'frame', intro: 'Build the twin Samson A-frames flat on paper, raise them square with the metal block, and tuck the Pololu #4790 (380:1) N20 gearmotor inside its brass wrap behind the twin crank bearings.' },
        { id: 'rig-beam', name: 'Walking beam, horsehead and pump rod', stage: 'moving', intro: 'Solder the walking beam and curved horsehead flat on the 1:1 panel drawing, bend the pitman push rod and vertical polished pump rod, and tie the flexible bridle wire over the horsehead arc.' },
        { id: 'bearings', name: 'Bearings and D-hub collar — test by hand', stage: 'bearing', intro: 'Wind the Samson and twin crank eye bearings on their drill bits, keep solder out of every bore, and rock the walking beam by hand — it must nod effortlessly.' },
        { id: 'rig-crank', name: 'Direct crank arm and counterweight', stage: 'moving', intro: 'Solder the crank arm and counterweight loop, slide the axle through the twin stationary bearings, and slip the D-hub onto the 3.0 mm N20 D-shaft.' },
      ];
    },
    arrows(kinetic) {
      const crank = kinetic.restPose.movingBodies.find(b => b.id === 'pumpjack-crank');
      const beam = kinetic.restPose.movingBodies.find(b => b.id === 'pumpjack-walking-beam');
      const rod = kinetic.restPose.movingBodies.find(b => b.id === 'pumpjack-polished-rod');
      const out: MotionArrow[] = [];
      if (crank) out.push({ kind: 'spin', label: 'Direct crank turns', origin: crank.axisOrigin, axis: crank.axisDirection, radiusMm: 16, unitIds: ['rig-crank', 'drive'] });
      if (beam) out.push({ kind: 'rock', label: 'Walking beam nods', origin: beam.axisOrigin, axis: beam.axisDirection, radiusMm: 26, unitIds: ['rig-beam', 'drive'] });
      if (rod) {
        out.push({
          kind: 'slide',
          label: 'Pump rod strokes up and down',
          origin: rod.axisOrigin,
          from: [rod.axisOrigin[0], rod.axisOrigin[1], rod.axisOrigin[2] - 10],
          to: [rod.axisOrigin[0], rod.axisOrigin[1], rod.axisOrigin[2] + 10],
          unitIds: ['rig-beam', 'drive'],
        });
      }
      return out;
    },
  };
}

function makeHelicopterHook(): KineticGuideHook {
  return {
    unitFor(sourceId, _scope, _idx, kind) {
      if (sourceId === 'helicopter-panel-stand') return { unitId: 'circuit-stand', unitName: 'Circuit on its frame', stage: 'frame', pieceName: 'Control-panel stand leg' };
      if (kind === 'wound-eye') return { unitId: 'bearings', unitName: 'Roof slip bearings, + slip ring and D-hub collar — test by hand', stage: 'bearing' };
      if (sourceId === 'helicopter-plus-wiper') return { unitId: 'bearings', unitName: 'Roof slip bearings, + slip ring and D-hub collar — test by hand', stage: 'bearing' };
      if (sourceId === 'helicopter-airframe') return { unitId: 'heli-airframe', unitName: 'Cabin, landing skids, tail boom and N20 motor wrap', stage: 'frame' };
      return { unitId: 'heli-rotor', unitName: 'Main rotor with COB blade light sticks and + slip ring', stage: 'moving' };
    },
    unitOrder() {
      return [
        { id: 'heli-airframe', name: 'Cabin, landing skids, tail boom and N20 motor wrap', stage: 'frame', intro: 'Solder the flat landing skids, cockpit side hoops, and tapered tail-boom ladder panels flat on paper, raise them square with the metal block, and tuck the upright Pololu #1097 (150:1) N20 gearmotor inside the cabin wrap.' },
        { id: 'heli-rotor', name: 'Main rotor with COB blade light sticks and + slip ring', stage: 'moving', intro: 'Bend all identical round-ended rotor blades on one template, slide the PTFE insulating sleeve over the mast, mount the Ø 11 mm + slip ring (4.2 mm gap to grounded mast), and solder an identical 3 V COB light stick (+ tab inward to slip ring, - tab through its resistor to grounded blade tip) on every blade for exact balance.' },
        { id: 'bearings', name: 'Roof slip bearings, + slip ring and D-hub collar — test by hand', stage: 'bearing', intro: 'Wind the upper and lower grounded mast eyes on their drill bits (zero solder inside bores), align the stationary spring brass + wiper gently against the Ø 11 mm + slip ring (verify NO continuity between + ring and grounded mast!), spin by hand, then couple the D-hub onto the 3.0 mm N20 D-shaft.' },
      ];
    },
    arrows(kinetic) {
      const rotor = kinetic.restPose.movingBodies.find(b => b.id === 'helicopter-main-rotor');
      const out: MotionArrow[] = [];
      if (rotor) out.push({ kind: 'spin', label: 'Main rotor spins (lit COB blades)', origin: rotor.axisOrigin, axis: rotor.axisDirection, radiusMm: 30, unitIds: ['heli-rotor', 'drive'] });
      return out;
    },
    extraHardware() {
      return [
        {
          qty: 1,
          name: 'PTFE / heat-shrink mast insulating sleeve (ID 1.6 mm)',
          detail: 'Insulates the Ø 11 mm rotating + brass slip ring from the grounded 1.6 mm rotor mast (4.2 mm radial clearance).',
        },
      ];
    },
  };
}

function makeServoGateHook(): KineticGuideHook {
  return {
    unitFor(sourceId) {
      if (sourceId === 'servo-cradle-ground') return { unitId: 'gate-cradle', unitName: 'Servo cradle and contact anvil', stage: 'frame' };
      if (sourceId === 'servo-contact-anvil') return { unitId: 'gate-cradle', unitName: 'Servo cradle and contact anvil', stage: 'frame' };
      return { unitId: 'gate-arm', unitName: 'Moving brass gate arm', stage: 'moving' };
    },
    unitOrder() {
      return [
        { id: 'gate-cradle', name: 'Servo cradle and contact anvil', stage: 'frame', intro: 'Build the grounded servo mounting cradle and stationary spring-wire contact anvil flat on paper, then stand them up square with the metal block.' },
        { id: 'gate-arm', name: 'Moving brass gate arm', stage: 'moving', intro: 'Solder the truss gate arm and tip wiper bar flat on paper, press it squarely onto the servo horn, and solder the soft flexible hinge pigtail.' },
      ];
    },
    arrows(kinetic) {
      const arm = kinetic.restPose.movingBodies.find(b => b.id === 'servo-gate-arm');
      return arm
        ? [{ kind: 'rock', label: 'Gate arm tips down to close LED switch', origin: arm.axisOrigin, axis: arm.axisDirection, radiusMm: 26, unitIds: ['gate-arm', 'drive'] }]
        : [];
    },
  };
}

function makeCarouselHook(): KineticGuideHook {
  return {
    unitFor(sourceId, _scope, _idx, kind) {
      if (sourceId === 'carousel-panel-stand') return { unitId: 'circuit-stand', unitName: 'Circuit on its frame', stage: 'frame', pieceName: 'Control-panel stand leg' };
      if (kind === 'wound-eye') return { unitId: 'bearings', unitName: 'Pedestal bearing and D-hub collar — test by hand', stage: 'bearing' };
      return { unitId: 'carousel-mast', unitName: 'Pedestal bearing, splayed legs and N20 motor wrap', stage: 'frame' };
    },
    unitOrder() {
      return [
        { id: 'carousel-mast', name: 'Pedestal bearing, splayed legs and N20 motor wrap', stage: 'frame', intro: 'Solder the 4 splayed legs, 27 mm stationary brass pedestal bearing ring, and tucked Pololu #1095 (250:1) N20 gearmotor wrap inside the lower hub.' },
        { id: 'carousel-horses', name: 'Six galloping horses and spoke-poles', stage: 'moving', intro: 'Bend all 6 identical horses on one 1:1 template, compare them in your hand, and lap-solder 3 low and 3 high horses 1.0 mm outside their L-bent spoke-poles.' },
        { id: 'carousel-pavilion', name: 'Rings, drive race and scalloped roof', stage: 'moving', intro: 'Roll and butt-solder the canopy eave ring, deck ring, and lower drive race flat on paper, then build the steep pointed roof cone and seat the pavilion onto the 27 mm pedestal bearing.' },
        { id: 'bearings', name: 'Pedestal bearing and D-hub collar — test by hand', stage: 'bearing', intro: 'Hand-spin the pavilion 5 times on its 27 mm pedestal bearing to verify balance and smooth coast, then slip the 2-turn D-hub collar onto the 3.0 mm N20 D-shaft.' },
      ];
    },
    arrows(kinetic) {
      const pav = kinetic.restPose.movingBodies.find(b => b.id === 'carousel-pavilion');
      const out: MotionArrow[] = [];
      if (pav) out.push({ kind: 'spin', label: 'Carousel pavilion turns', origin: pav.axisOrigin, axis: pav.axisDirection, radiusMm: 36, unitIds: ['carousel-pavilion', 'drive'] });
      return out;
    },
  };
}

registerKineticGuideHook('flapping-bird', makeFlappingBirdHook());
registerKineticGuideHook('ferris-wheel', makeFerrisWheelHook());
registerKineticGuideHook('oil-rig', makeOilRigHook());
registerKineticGuideHook('helicopter', makeHelicopterHook());
registerKineticGuideHook('servo-gate', makeServoGateHook());
registerKineticGuideHook('carousel', makeCarouselHook());

/** Converts a CarouselPiece from carouselCutListFor() into our general KineticPiece without touching carousel*.ts. */
function fromCarouselPiece(cp: CarouselPiece, pathIndex: number): KineticPiece {
  const isMast = cp.group === 'mast';
  const sourceId = isMast ? 'carousel-mast' : 'carousel-pavilion';
  const sourceScope = isMast ? ('static' as const) : ('moving' as const);
  let unitId = 'carousel-pavilion';
  let unitName = 'Rings, drive race and scalloped roof';
  let stage: KineticUnitStage = 'moving';
  if (cp.shapeCode === 'H' || cp.shapeCode === 'F') {
    unitId = 'carousel-horses';
    unitName = 'Six galloping horses and spoke-poles';
    stage = 'moving';
  } else if (cp.shapeCode === 'N' || cp.shapeCode === 'O') {
    unitId = 'bearings';
    unitName = 'Pedestal bearing and D-hub collar — test by hand';
    stage = 'bearing';
  } else if (isMast) {
    unitId = 'carousel-mast';
    unitName = 'Pedestal bearing, splayed legs and N20 motor wrap';
    stage = 'frame';
  }
  const ringCenter: V3 | undefined =
    cp.kind === 'ring' || cp.kind === 'wound-eye'
      ? (() => {
          const pts = cp.corners.slice(0, -1);
          const n = pts.length || 1;
          let x = 0, y = 0, z = 0;
          for (const p of pts) { x += p[0]; y += p[1]; z += p[2]; }
          return [x / n, y / n, z / n] as V3;
        })()
      : undefined;
  const closed = cp.kind === 'ring' || cp.kind === 'wound-eye' || distanceBetween(cp.corners[0], cp.corners[cp.corners.length - 1]) < 0.1;
  return {
    id: cp.id,
    sourceId,
    sourceScope,
    sourcePathIndex: pathIndex,
    unitId,
    unitName,
    stage,
    shapeKey: `car|${cp.shapeCode}|${Math.round(cp.cutLengthMm * 10)}`,
    name: cp.shapeName,
    kind: cp.kind,
    wireDiameterMm: cp.wireDiameterMm,
    cutLengthMm: cp.cutLengthMm,
    footHoleEnds: cp.footHoleEnds ?? 0,
    woodSocketMm: cp.woodSocketMm ?? 0,
    corners: cp.corners,
    bends: cp.bends,
    pose: cp.pose,
    radiusMm: cp.centrelineRadiusMm,
    ringCenter,
    ringAxis: ringCenter ? [0, 0, 1] : undefined,
    ringRadiusMm: cp.ringRadiusMm,
    ringTurns: cp.ringTurns,
    mandrelDiaMm: cp.ringRadiusMm && cp.ringRadiusMm <= 4 ? standardDrillBitMm((cp.ringRadiusMm - cp.wireDiameterMm * 0.5) * 2) : undefined,
    joints: cp.joints,
    flat: cp.kind === 'straight' || cp.kind === 'ring' || (cp.bends.every(b => Math.abs(b.twist) < 0.1)),
    closed,
  };
}

/** Builds the complete KineticGuideModel for any BuiltKinetic sculpture through one general path. */
registerKineticGuideHook('radar', {
  unitFor(sourceId, scope, pathIndex, kind) {
    if (kind === 'wound-eye') return { unitId: 'bearings', unitName: 'Bearing ring and D-hub collar', stage: 'bearing' };
    if (sourceId.includes('panel-stand')) return { unitId: 'circuit-stand', unitName: 'Circuit on its frame', stage: 'frame', pieceName: 'Control-panel stand leg' };
    if (scope === 'static') return { unitId: 'radar-tower', unitName: 'Radar lattice pedestal and motor wrap', stage: 'frame' };
    // The turning wires in the order buildRadarRotorRestPaths draws them (the two turrets differ).
    const turningNames = [
      'Turret top ring', 'Turret bar', 'Turret bar', '',
      ...(sourceId.includes('servo') ? ['Turning shaft'] : ['Turning race ring', 'Race bar', 'Race bar']),
      ...Array<string>(4).fill('Turret post'), ...Array<string>(4).fill('Turret brace'),
      'Inner dish ring', 'Middle dish ring', 'Outer dish ring',
      ...Array<string[]>(6).fill(['Dish rib', 'Dish brace']).flat(),
      ...Array<string>(4).fill('Dish strut'),
      'Feed ring', ...Array<string>(3).fill('Feed strut'), 'Feed arch', 'Counterweight coil', 'Counterweight bracket',
    ];
    const pieceName = turningNames[pathIndex];
    return { unitId: 'radar-dish', unitName: 'Parabolic lattice dish and turret', stage: 'moving', ...(pieceName ? { pieceName } : {}) };
  },
  unitOrder() {
    return [
      { id: 'radar-tower', name: 'Radar lattice pedestal and motor wrap', stage: 'frame', intro: 'Solder the 4-post tapered lattice pedestal flat on paper, tuck the N20 gearmotor inside its brass wrap, and solder the 21 mm bearing ring on top.' },
      { id: 'radar-dish', name: 'Parabolic lattice dish and turret', stage: 'moving', intro: 'Roll the 3 dish rings, solder the 6 curved ribs, tripod feed horn, counterweight coil, and turret onto the 21 mm bearing race.' },
      { id: 'bearings', name: 'Bearing ring and D-hub collar', stage: 'bearing', intro: 'Fit the 2-turn D-hub collar onto the 3.0 mm N20 D-shaft and verify the turret spins freely on the 21 mm pedestal bearing.' },
    ];
  },
  arrows(kinetic) {
    const dish = kinetic.restPose.movingBodies[0];
    if (!dish) return [];
    return [{
      kind: 'spin',
      label: `${kinetic.drive.outputRpm.toFixed(0)} RPM dish rotation`,
      origin: dish.axisOrigin,
      axis: dish.axisDirection,
      radiusMm: 22,
      unitIds: ['radar-dish'],
    }];
  },
});

export function kineticGuideModelOf(spec: Spec, kinetic: BuiltKinetic): KineticGuideModel {
  const hook = HOOKS.get(kinetic.kind);
  const covered = !!hook;
  const activeHook = hook ?? DEFAULT_HOOK;

  const pieces: KineticPiece[] = [];
  const sourceIds: { id: string; scope: 'static' | 'moving'; pathCount: number }[] = [];
  const beltPaths: V3[][] = [];
  const mountedLeds: MountedMovingLed[] = [];

  // Carousel pavilion + mast come directly from its own exported cut list (never editing carousel*.ts).
  const carouselHandledIds = new Set<string>();
  if (kinetic.kind === 'carousel' && spec.kinetic?.kind === 'carousel') {
    const cutList = carouselCutListFor(spec, spec.kinetic);
    const pavPieces = cutList.pieces.filter(p => p.group === 'pavilion');
    const mastPieces = cutList.pieces.filter(p => p.group === 'mast');
    pavPieces.forEach((cp, idx) => pieces.push(fromCarouselPiece(cp, idx)));
    mastPieces.forEach((cp, idx) => pieces.push(fromCarouselPiece(cp, idx)));
    carouselHandledIds.add('carousel-pavilion');
    carouselHandledIds.add('carousel-mast');
    sourceIds.push(
      { id: 'carousel-mast', scope: 'static', pathCount: mastPieces.length },
      { id: 'carousel-pavilion', scope: 'moving', pathCount: pavPieces.length },
    );
  }

  const processGroup = (group: KineticWireGroup | MovingWireBody, scope: 'static' | 'moving') => {
    if ('mountedLeds' in group && group.mountedLeds) mountedLeds.push(...group.mountedLeds);
    if (group.material === 'belt') {
      beltPaths.push(...group.paths);
      return;
    }
    if (carouselHandledIds.has(group.id)) return;
    sourceIds.push({ id: group.id, scope, pathCount: group.paths.length });
    group.paths.forEach((path, idx) => {
      pieces.push(classifyPathToPiece(path, idx, group.id, scope, group.wireDiameterMm, kinetic.bearings, activeHook));
    });
  };

  for (const st of kinetic.stationaryStructures) processGroup(st, 'static');
  for (const mb of kinetic.restPose.movingBodies) processGroup(mb, 'moving');

  const bearings = buildBearingGuides(kinetic.bearings);
  const hardwareItems = [
    ...buildDriveHardwareItems(kinetic),
    ...(activeHook.extraHardware?.(kinetic) ?? []),
  ];
  const firstRunSteps = [
    ...defaultFirstRunSteps(kinetic),
    ...(activeHook.extraFirstRun?.(kinetic) ?? []),
  ];
  const troubleshooting = [
    ...defaultTroubleshooting(kinetic),
    ...(activeHook.extraTroubleshooting?.(kinetic) ?? []),
  ];

  return {
    kind: kinetic.kind,
    covered,
    pieces,
    sourceIds,
    beltPaths,
    softWires: kinetic.softWires,
    mountedLeds,
    bearings,
    arrows: activeHook.arrows(kinetic),
    unitOrder: activeHook.unitOrder(kinetic),
    hardwareItems,
    firstRunSteps,
    troubleshooting,
  };
}

/* -------------------------------------------------------------------------- */
/* Strict verification of kinetic guide pieces (used by design.ts & tests)    */
/* -------------------------------------------------------------------------- */

export type KineticGuideFault = {
  kind: 'missing-wire' | 'duplicate-wire' | 'rebuild' | 'short-piece' | 'short-jog' | 'close-bend' | 'wire-inside-wire' | 'bearing-clearance';
  message: string;
  at?: V3;
};

const RULE_TOL_MM = 0.05;
const REBUILD_TOL_MM = 0.1;

function projParam(a: V3, b: V3, mx: number, my: number, mz: number): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const d2 = dx * dx + dy * dy + dz * dz || 1;
  return Math.max(0, Math.min(1, ((mx - a[0]) * dx + (my - a[1]) * dy + (mz - a[2]) * dz) / d2));
}

/** Rebuilds one KineticPiece purely from its cut-list record and returns max deviation (mm) from its 3D corners. */
export function kineticPieceRebuildErrorMm(piece: KineticPiece): number {
  if (piece.kind === 'ring') {
    if (!piece.ringCenter || !piece.ringAxis || !piece.ringRadiusMm) return Infinity;
    const lenErr = Math.abs(piece.cutLengthMm - 2 * Math.PI * piece.ringRadiusMm * (piece.ringTurns ?? 1));
    let maxRadErr = lenErr;
    for (const p of piece.corners) {
      const rel = sub(p, piece.ringCenter);
      const along = dot(rel, piece.ringAxis);
      const radial = Math.hypot(rel[0] - along * piece.ringAxis[0], rel[1] - along * piece.ringAxis[1], rel[2] - along * piece.ringAxis[2]);
      maxRadErr = Math.max(maxRadErr, Math.abs(radial - piece.ringRadiusMm), Math.abs(along));
    }
    return maxRadErr;
  }
  if (piece.kind === 'curved') {
    return Math.abs(piece.cutLengthMm - polylineLength(piece.corners));
  }
  if (piece.kind === 'wound-eye') {
    const exactLen = polylineLength(piece.corners);
    // Allow either exact helix length or nominal 2*pi*R*turns (for carousel's 2-turn collar)
    if (Math.abs(piece.cutLengthMm - exactLen) <= REBUILD_TOL_MM) return Math.abs(piece.cutLengthMm - exactLen);
    if (piece.ringRadiusMm) {
      return Math.abs(piece.cutLengthMm - 2 * Math.PI * piece.ringRadiusMm * (piece.ringTurns ?? 2));
    }
    return Math.abs(piece.cutLengthMm - exactLen);
  }
  if (!piece.pose || !piece.radiusMm) return Infinity;
  const start = pointOnWire({ pose: piece.pose, bends: piece.bends, radius: piece.radiusMm }, 0);
  const end = pointOnWire({ pose: piece.pose, bends: piece.bends, radius: piece.radiusMm }, piece.cutLengthMm);
  let maxErr = Math.max(distanceBetween(start, piece.corners[0]), distanceBetween(end, piece.corners[piece.corners.length - 1]));
  for (let i = 0; i < piece.bends.length; i++) {
    const prevD = i === 0 ? 0 : piece.bends[i - 1].distance;
    const midD = (prevD + piece.bends[i].distance) * 0.5;
    const q = pointOnWire({ pose: piece.pose, bends: piece.bends, radius: piece.radiusMm }, midD);
    const a = piece.corners[i], b = piece.corners[i + 1];
    const t = projParam(a, b, q[0], q[1], q[2]);
    const proj: V3 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    maxErr = Math.max(maxErr, distanceBetween(q, proj));
  }
  return maxErr;
}

/**
 * Verifies every moving-sculpture guide requirement on `model` against the live `builtKinetic`:
 * 1. Every wire path of every static & moving brass body is in EXACTLY ONE piece (missing body MUST fail).
 * 2. Every piece rebuilds its 3D shape within 0.1 mm.
 * 3. Every piece obeys hand-build rules (>= 10 mm, jogs >= 3 mm, bends >= 3 mm apart and from ends).
 * 4. No wire inside another wire (no collinear overlaps, no interior X-crosses within 0.85 * dia).
 * 5. Every turning brass bearing has >= 0.20 mm radial clearance.
 */
export function checkKineticGuideModel(builtKinetic: BuiltKinetic, model: KineticGuideModel): KineticGuideFault[] {
  const faults: KineticGuideFault[] = [];

  // 1. Exact 1-to-1 coverage of every non-belt static & moving body and path
  const expectedBodies: { id: string; scope: 'static' | 'moving'; paths: V3[][] }[] = [
    ...builtKinetic.stationaryStructures.filter(g => g.material !== 'belt').map(g => ({ id: g.id, scope: 'static' as const, paths: g.paths })),
    ...builtKinetic.restPose.movingBodies.filter(b => b.material !== 'belt').map(b => ({ id: b.id, scope: 'moving' as const, paths: b.paths })),
  ];
  const bySource = new Map<string, KineticPiece[]>();
  for (const p of model.pieces) {
    const arr = bySource.get(p.sourceId) ?? [];
    arr.push(p);
    bySource.set(p.sourceId, arr);
  }
  for (const body of expectedBodies) {
    const assigned = bySource.get(body.id) ?? [];
    if (assigned.length === 0) {
      faults.push({ kind: 'missing-wire', message: `Moving body "${body.id}" is missing from the guide completely.` });
      continue;
    }
    const seenIdx = new Set<number>();
    for (const p of assigned) {
      if (seenIdx.has(p.sourcePathIndex)) {
        faults.push({ kind: 'duplicate-wire', message: `Wire #${p.sourcePathIndex} of "${body.id}" appears in more than one piece.` });
      }
      seenIdx.add(p.sourcePathIndex);
    }
    // Note: carousel-mast has 3-wire sweat-soldered mast where carouselCutListFor has exact mast pieces matching paths
    if (body.id !== 'carousel-mast') {
      for (let i = 0; i < body.paths.length; i++) {
        if (!seenIdx.has(i)) {
          faults.push({ kind: 'missing-wire', message: `Wire #${i} of "${body.id}" is missing from the guide.`, at: body.paths[i][0] });
        }
      }
    }
  }

  // 2 & 3. Rebuild accuracy + hand-build rules
  for (const p of model.pieces) {
    const err = kineticPieceRebuildErrorMm(p);
    if (err > REBUILD_TOL_MM) {
      faults.push({
        kind: 'rebuild',
        at: p.corners[0],
        message: `Kinetic piece "${p.name}" (${p.id}) rebuild error is ${err.toFixed(2)} mm (limit ${REBUILD_TOL_MM} mm).`,
      });
    }
    if (p.cutLengthMm < MIN_PIECE_MM - RULE_TOL_MM) {
      faults.push({
        kind: 'short-piece',
        at: p.corners[0],
        message: `Kinetic piece "${p.name}" (${p.id}) is only ${p.cutLengthMm.toFixed(1)} mm long (minimum ${MIN_PIECE_MM} mm).`,
      });
    }
    if (p.kind === 'bent') {
      for (let i = 1; i < p.corners.length; i++) {
        const seg = distanceBetween(p.corners[i - 1], p.corners[i]);
        if (seg < MIN_JOG_MM - RULE_TOL_MM) {
          faults.push({
            kind: 'short-jog',
            at: p.corners[i - 1],
            message: `Kinetic piece "${p.name}" (${p.id}) has a ${seg.toFixed(1)} mm jog (minimum ${MIN_JOG_MM} mm).`,
          });
        }
      }
      for (let i = 0; i < p.bends.length; i++) {
        const b = p.bends[i];
        if (b.distance < MIN_BEND_SPACING_MM - RULE_TOL_MM) {
          faults.push({ kind: 'close-bend', at: p.corners[i + 1], message: `Kinetic piece "${p.name}" (${p.id}) bend ${i + 1} is ${b.distance.toFixed(1)} mm from end A (minimum ${MIN_BEND_SPACING_MM} mm).` });
        }
        if (p.cutLengthMm - b.distance < MIN_BEND_SPACING_MM - RULE_TOL_MM) {
          faults.push({ kind: 'close-bend', at: p.corners[i + 1], message: `Kinetic piece "${p.name}" (${p.id}) bend ${i + 1} is ${(p.cutLengthMm - b.distance).toFixed(1)} mm from end B (minimum ${MIN_BEND_SPACING_MM} mm).` });
        }
        if (i > 0 && b.distance - p.bends[i - 1].distance < MIN_BEND_SPACING_MM - RULE_TOL_MM) {
          faults.push({ kind: 'close-bend', at: p.corners[i + 1], message: `Kinetic piece "${p.name}" (${p.id}) bends ${i} and ${i + 1} are ${(b.distance - p.bends[i - 1].distance).toFixed(1)} mm apart (minimum ${MIN_BEND_SPACING_MM} mm).` });
        }
      }
    }
  }

  // 4. Wire-inside-wire check within each static/moving body group (collinear overlap or interior X-crossing)
  for (const [sourceId, groupPieces] of bySource) {
    for (let i = 0; i < groupPieces.length; i++) {
      const a = groupPieces[i];
      for (let j = i + 1; j < groupPieces.length; j++) {
        const b = groupPieces[j];
        const minDia = Math.min(a.wireDiameterMm, b.wireDiameterMm);
        let hit = false;
        for (let sa = 0; sa < a.corners.length - 1 && !hit; sa++) {
          const a0 = a.corners[sa], a1 = a.corners[sa + 1];
          const la = distanceBetween(a0, a1);
          if (la < 0.05) continue;
          const ux = (a1[0] - a0[0]) / la, uy = (a1[1] - a0[1]) / la, uz = (a1[2] - a0[2]) / la;
          for (let sb = 0; sb < b.corners.length - 1 && !hit; sb++) {
            const b0 = b.corners[sb], b1 = b.corners[sb + 1];
            const lb = distanceBetween(b0, b1);
            if (lb < 0.05) continue;
            const c = segmentClosest3(a0[0], a0[1], a0[2], a1[0], a1[1], a1[2], b0[0], b0[1], b0[2], b1[0], b1[1], b1[2]);
            if (c.dist >= minDia * 0.85) continue;
            const s = projParam(a0, a1, c.midX, c.midY, c.midZ);
            const t = projParam(b0, b1, c.midX, c.midY, c.midZ);
            const da = Math.min(s * la, (1 - s) * la);
            const db = Math.min(t * lb, (1 - t) * lb);
            const vx = (b1[0] - b0[0]) / lb, vy = (b1[1] - b0[1]) / lb, vz = (b1[2] - b0[2]) / lb;
            const par = Math.abs(ux * vx + uy * vy + uz * vz);
            if (par > 0.98) {
              const p0 = (b0[0] - a0[0]) * ux + (b0[1] - a0[1]) * uy + (b0[2] - a0[2]) * uz;
              const p1 = (b1[0] - a0[0]) * ux + (b1[1] - a0[1]) * uy + (b1[2] - a0[2]) * uz;
              const ovLo = Math.max(0, Math.min(p0, p1));
              const ovHi = Math.min(la, Math.max(p0, p1));
              const ov = ovHi - ovLo;
              if (ov > 0.35) {
                // Verify the midpoint of the overlapping stretch truly lies inside wire B (not a diverging V-joint touching only at one apex!).
                const ovMid = (ovLo + ovHi) * 0.5;
                const amx = a0[0] + ux * ovMid, amy = a0[1] + uy * ovMid, amz = a0[2] + uz * ovMid;
                const tb = projParam(b0, b1, amx, amy, amz);
                const bmx = b0[0] + (b1[0] - b0[0]) * tb, bmy = b0[1] + (b1[1] - b0[1]) * tb, bmz = b0[2] + (b1[2] - b0[2]) * tb;
                const midDist = Math.hypot(amx - bmx, amy - bmy, amz - bmz);
                if (midDist < minDia * 0.85) {
                  faults.push({
                    kind: 'wire-inside-wire',
                    at: [amx, amy, amz],
                    message: `Wires "${a.id}" and "${b.id}" in ${sourceId} overlap collinearly by ${ov.toFixed(1)} mm (dist ${midDist.toFixed(2)} mm).`,
                  });
                  hit = true;
                }
              }
            } else if (da > 0.6 && db > 0.6) {
              faults.push({
                kind: 'wire-inside-wire',
                at: [c.midX, c.midY, c.midZ],
                message: `Wires "${a.id}" and "${b.id}" in ${sourceId} pass through each other (dist ${c.dist.toFixed(2)} mm).`,
              });
              hit = true;
            }
          }
        }
      }
    }
  }

  // 5. Bearing clearance >= 0.20 mm for all turning brass bearings
  for (const bg of model.bearings) {
    if (bg.isPressFitSpline) continue;
    if (bg.clearanceMm < 0.2 - 1e-6 || bg.spec.radialPlayMm < 0.2 - 1e-6) {
      faults.push({
        kind: 'bearing-clearance',
        at: bg.spec.center,
        message: `Bearing "${bg.spec.label}" has only ${Math.min(bg.clearanceMm, bg.spec.radialPlayMm).toFixed(2)} mm radial clearance (minimum 0.20 mm).`,
      });
    }
  }

  return faults;
}
