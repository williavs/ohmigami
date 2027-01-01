// Physical buildability and safety checks for moving wire sculptures:
// 1-degree 360-deg swept clearance (with +-25 deg gondola swing), slip-contact isolation,
// static & counterweight balance, >= 3x motor torque reserve, axle/spoke bending stress,
// support-polygon tipping margin, shear/pinch gap check, and stall current vs supply & driver.
import { BRASS } from '../checks/beams.ts';
import { rotPt, type Box6 } from '../engine/math.ts';
import { makePartObb, segmentClosest3, segmentHitsObb, segmentMinDist3, type PartObb } from '../engine/obb.ts';
import type { Fault, Net, PartMesh, Parts, Spec, V3 } from '../types.ts';
import { centrifugalSwingRad, GRAVITY_M_PER_S2 } from './drive.ts';
import { motorMassGrams } from './motors.ts';
import {
  findFixedPartMeshClashes,
  findMountedPartClashes,
  prepareFixedPartMeshes,
} from './mounted-clearance.ts';
import { evaluateCarouselPose, resolveCarouselGeometry } from './carousel.ts';
import { evaluateFerrisWheelPose, resolveFerrisWheelGeometry } from './ferris-wheel.ts';
import { evaluateFlappingBirdPose, resolveFlappingBirdGeometry } from './flapping-bird.ts';
import { FLOOR_Z_MM, wireMassAndCentroid } from './geometry.ts';
import { evaluateHelicopterPose, resolveHelicopterGeometry } from './helicopter.ts';
import { evaluateOilRigPose, resolveOilRigGeometry } from './oil-rig.ts';
import { evaluateRadarPose, resolveRadarGeometry } from './radar.ts';
import { evaluateRocketPadPose, resolveRocketPadGeometry } from './rocket-pad.ts';
import {
  CONTACT_TOUCH_GAP_TOL_MM,
  evaluateServoGatePose,
  measureServoGateContactGapMm,
  resolveServoGateGeometry,
} from './servo-gate.ts';
import type { BuiltKinetic, IntentionalContact, KineticPose, KineticSpec } from './types.ts';

const MAX_SWING_RAD = (25 * Math.PI) / 180;
const MIN_CLEARANCE_MM = 0.8;
const SHEAR_PINCH_GAP_MM = 3.2;
const BEARING_HUB_EXEMPT_RADIUS_MM = 9.0;
const MIN_TIPPING_MARGIN_MM = 4.5;

type SegBox = {
  a: V3;
  b: V3;
  r: number;
  box: Box6;
  ownerId: string;
  label: string;
  netName: string | null;
};

function makeSegBoxes(
  paths: V3[][],
  wireDiaMm: number,
  ownerId: string,
  label: string,
  netName: string | null,
): SegBox[] {
  const r = wireDiaMm * 0.5;
  const out: SegBox[] = [];
  for (const poly of paths) {
    for (let i = 0; i < poly.length - 1; i++) {
      const a = poly[i];
      const b = poly[i + 1];
      if (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) < 0.02) continue;
      out.push({
        a,
        b,
        r,
        box: [
          Math.min(a[0], b[0]) - r,
          Math.max(a[0], b[0]) + r,
          Math.min(a[1], b[1]) - r,
          Math.max(a[1], b[1]) + r,
          Math.min(a[2], b[2]) - r,
          Math.max(a[2], b[2]) + r,
        ],
        ownerId,
        label,
        netName,
      });
    }
  }
  return out;
}

function unionBox(segs: SegBox[]): Box6 | null {
  if (segs.length === 0) return null;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const s of segs) {
    if (s.box[0] < x0) x0 = s.box[0];
    if (s.box[1] > x1) x1 = s.box[1];
    if (s.box[2] < y0) y0 = s.box[2];
    if (s.box[3] > y1) y1 = s.box[3];
    if (s.box[4] < z0) z0 = s.box[4];
    if (s.box[5] > z1) z1 = s.box[5];
  }
  return [x0, x1, y0, y1, z0, z1];
}

function boxesOverlap(a: Box6, b: Box6, pad: number): boolean {
  return (
    a[0] <= b[1] + pad && b[0] <= a[1] + pad &&
    a[2] <= b[3] + pad && b[2] <= a[3] + pad &&
    a[4] <= b[5] + pad && b[4] <= a[5] + pad
  );
}

function isIntentionalPairContact(
  contacts: IntentionalContact[],
  idA: string,
  idB: string,
  midX: number,
  midY: number,
  midZ: number,
): boolean {
  for (const c of contacts) {
    const matchesPair =
      (c.bodyIds[0] === idA && c.bodyIds[1] === idB) ||
      (c.bodyIds[0] === idB && c.bodyIds[1] === idA);
    if (!matchesPair) continue;
    const d = Math.hypot(midX - c.point[0], midY - c.point[1], midZ - c.point[2]);
    if (d <= c.zoneRadiusMm) return true;
  }
  return false;
}

/** Returns true if an insulator body belongs to the same seat or hub as `otherId` (so only its own bridge is exempt). */
function isOwnInsulatorContact(idA: string, idB: string): boolean {
  if (idA === 'wheel-hub-insulator') return idB === 'wheel-plus-side' || idB === 'wheel-ground-side';
  if (idB === 'wheel-hub-insulator') return idA === 'wheel-plus-side' || idA === 'wheel-ground-side';
  if (idA === 'helicopter-mast-insulator') return idB === 'helicopter-main-rotor' || idB === 'helicopter-rotor-plus';
  if (idB === 'helicopter-mast-insulator') return idA === 'helicopter-main-rotor' || idA === 'helicopter-rotor-plus';
  const mA = /^(seat-\d+)-insulator$/.exec(idA);
  if (mA) return idB.startsWith(`${mA[1]}-`);
  const mB = /^(seat-\d+)-insulator$/.exec(idB);
  if (mB) return idA.startsWith(`${mB[1]}-`);
  return false;
}

/**
 * Checks whether any conductive path (direct touch or transitive chain of conductive moving bodies
 * with gap < 1.0 mm) shorts the Ferris wheel left (+) rim to the right (GND) rim at `pose`.
 */
export function findFerrisRimShortAtPose(
  pose: KineticPose,
  plusNetName: string,
  groundNetName: string,
  deg: number,
): Fault | null {
  const conductive = pose.movingBodies.filter(b => b.netName !== null);
  const segsByBody = conductive.map(b => makeSegBoxes(b.paths, b.wireDiameterMm, b.id, b.label, b.netName));
  const adj = new Map<string, { to: string; at: V3 }[]>();
  const link = (a: string, b: string, at: V3) => {
    let la = adj.get(a);
    if (!la) { la = []; adj.set(a, la); }
    if (!la.some(e => e.to === b)) la.push({ to: b, at });
  };

  for (let i = 0; i < conductive.length; i++) {
    for (let j = i + 1; j < conductive.length; j++) {
      const listA = segsByBody[i];
      const listB = segsByBody[j];
      let touchedAt: V3 | null = null;
      pairScan: for (const sa of listA) {
        for (const sb of listB) {
          if (!boxesOverlap(sa.box, sb.box, 1.0)) continue;
          const closest = segmentClosest3(
            sa.a[0], sa.a[1], sa.a[2], sa.b[0], sa.b[1], sa.b[2],
            sb.a[0], sb.a[1], sb.a[2], sb.b[0], sb.b[1], sb.b[2],
          );
          const gap = closest.dist - sa.r - sb.r;
          if (gap < 1.0) {
            touchedAt = [closest.midX, closest.midY, closest.midZ];
            break pairScan;
          }
        }
      }
      if (touchedAt) {
        link(conductive[i].id, conductive[j].id, touchedAt);
        link(conductive[j].id, conductive[i].id, touchedAt);
      }
    }
  }

  // BFS from wheel-plus-side across conductive contacts; reaching wheel-ground-side means a rim-to-rim short!
  const visited = new Set<string>(['wheel-plus-side']);
  const queue: { id: string; via: string[]; at: V3 }[] = [
    { id: 'wheel-plus-side', via: ['wheel-plus-side'], at: [0, 0, 0] },
  ];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const edge of adj.get(cur.id) ?? []) {
      if (edge.to === 'wheel-ground-side') {
        const pathDesc = [...cur.via, edge.to].join(' -> ');
        return {
          kind: 'short',
          extra: true,
          text: `Short between left (+) and right (GND) rims through a seat at ${deg} degrees (${pathDesc}).`,
          nets: [plusNetName, groundNetName],
          parts: [],
          at: edge.at,
        };
      }
      if (!visited.has(edge.to)) {
        visited.add(edge.to);
        queue.push({ id: edge.to, via: [...cur.via, edge.to], at: edge.at });
      }
    }
  }
  return null;
}

/** Monotone-chain 2D convex hull in XY (counter-clockwise). */
function convexHull2D(points: [number, number][]): [number, number][] {
  if (points.length <= 2) return points;
  const sorted = [...points].sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const lower: [number, number][] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: [number, number][] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/** Signed inward distance from (px, py) to convex polygon `hull` (> 0 means strictly inside). */
function signedHullMarginMm(hull: [number, number][], px: number, py: number): number {
  if (hull.length < 3) return -Infinity;
  let minSigned = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const [ax, ay] = hull[i];
    const [bx, by] = hull[(i + 1) % hull.length];
    const ex = bx - ax;
    const ey = by - ay;
    const edgeLen = Math.hypot(ex, ey);
    if (edgeLen < 1e-6) continue;
    // Left-hand inward normal for CCW hull: (-ey, ex) / edgeLen
    const signedDist = (ex * (py - ay) - ey * (px - ax)) / edgeLen;
    if (signedDist < minSigned) minSigned = signedDist;
  }
  return minSigned;
}

/** Evaluates a KineticSpec at an arbitrary primary angle and gondola swing. */
export function evaluateKineticPoseAt(
  spec: Spec,
  kineticSpec: KineticSpec,
  primaryAngleRad: number,
  gondolaSwingRad = 0,
  circuitClosed = true,
): KineticPose {
  if (kineticSpec.kind === 'ferris-wheel') {
    const geom = resolveFerrisWheelGeometry(spec, kineticSpec);
    return evaluateFerrisWheelPose(kineticSpec, geom, primaryAngleRad, gondolaSwingRad, circuitClosed);
  }
  if (kineticSpec.kind === 'oil-rig') {
    const geom = resolveOilRigGeometry(spec, kineticSpec);
    return evaluateOilRigPose(geom, primaryAngleRad, circuitClosed);
  }
  if (kineticSpec.kind === 'servo-gate') {
    const geom = resolveServoGateGeometry(spec, kineticSpec);
    return evaluateServoGatePose(kineticSpec, geom, primaryAngleRad).pose;
  }
  if (kineticSpec.kind === 'carousel') {
    const geom = resolveCarouselGeometry(spec, kineticSpec);
    return evaluateCarouselPose(kineticSpec, geom, primaryAngleRad, circuitClosed);
  }
  if (kineticSpec.kind === 'flapping-bird') {
    const geom = resolveFlappingBirdGeometry(spec, kineticSpec);
    return evaluateFlappingBirdPose(geom, primaryAngleRad, circuitClosed);
  }
  if (kineticSpec.kind === 'radar') {
    const geom = resolveRadarGeometry(spec, kineticSpec);
    return evaluateRadarPose(kineticSpec, geom, primaryAngleRad, circuitClosed);
  }
  if (kineticSpec.kind === 'rocket-pad') {
    const geom = resolveRocketPadGeometry(spec, kineticSpec);
    return evaluateRocketPadPose(kineticSpec, geom, primaryAngleRad, circuitClosed);
  }
  if (kineticSpec.kind === 'helicopter') {
    const geom = resolveHelicopterGeometry(spec, kineticSpec);
    return evaluateHelicopterPose(geom, primaryAngleRad, circuitClosed, kineticSpec);
  }
  const geom = resolveHelicopterGeometry(spec, kineticSpec);
  return evaluateHelicopterPose(geom, primaryAngleRad, circuitClosed, kineticSpec);
}

export type KineticCheckInput = {
  spec: Spec;
  kineticSpec: KineticSpec;
  builtKinetic: BuiltKinetic;
  partsMeta: Parts;
  meshes?: Record<string, PartMesh>;
  placedParts: { id: string; type: string; pos: V3; rot: V3 }[];
  routedNets: Net[];
  supports: { paths: V3[][]; dia: number }[];
  mode: 'full' | 'fast';
};

export function checkKineticBuildability(input: KineticCheckInput): Fault[] {
  const { spec, kineticSpec, builtKinetic, partsMeta, meshes, placedParts, routedNets, supports, mode } = input;
  const faults: Fault[] = [];
  const { drive } = builtKinetic;

  // 1. Motor & drive electrical / torque / speed checks
  if (spec.parts.some(p => /brushless|bldc/i.test(`${p.type} ${p.label ?? ''}`))) {
    faults.push({
      kind: 'power',
      extra: true,
      text: 'Brushless motors spin too fast for bare wire blades and are never allowed here.',
      nets: [],
      parts: [],
    });
  }

  if (spec.parts.some(p => p.type === 'af-3777-tt-motor' || /tt\s*motor|tt\s*gear/i.test(`${p.type} ${p.label ?? ''}`))) {
    faults.push({
      kind: 'power',
      extra: true,
      text: 'Yellow plastic gearbox TT motors are not allowed; use the small metal N20 gearmotor (n20-gearmotor).',
      nets: [],
      parts: [kineticSpec.motorPartId],
    });
  }

  if (spec.parts.some(p => p.type === 'pwm-speed-board-1803bk') && drive.supplyVoltageV < 2.2) {
    faults.push({
      kind: 'power',
      extra: true,
      text: `1803BK speed board supply is ${drive.supplyVoltageV.toFixed(2)} V (under 2.2 V is not supported).`,
      nets: [],
      parts: ['spd1'],
    });
  }

  // Finger-access check: every 1803BK speed knob must be reachable cleanly by a finger from outside (never blocked by a battery or part!).
  for (const spd of placedParts) {
    if (spd.type !== 'pwm-speed-board-1803bk') continue;
    const axisOut = rotPt(spd.rot, [1, 0, 0]);
    const lateral = rotPt(spd.rot, [0, 1, 0]);
    const knobTip = rotPt(spd.rot, [32.6, 0, 7.2]);
    const tipW: V3 = [spd.pos[0] + knobTip[0], spd.pos[1] + knobTip[1], spd.pos[2] + knobTip[2]];
    for (const other of placedParts) {
      if (other.id === spd.id) continue;
      const om = partsMeta[other.type];
      if (!om) continue;
      const otherObb = makePartObb(other.id, other.pos, other.rot, om);
      const [x0, x1, y0, y1, z0, z1] = otherObb.worldBody;
      // Check 8 samples along a 30 mm outward corridor from the knob face (finger reach +-11 mm wide, +-9 mm tall)
      let blocked = false;
      for (let d = 2.0; d <= 30.0 && !blocked; d += 4.0) {
        const px = tipW[0] + axisOut[0] * d;
        const py = tipW[1] + axisOut[1] * d;
        const pz = tipW[2] + axisOut[2] * d;
        const halfX = Math.abs(lateral[0]) * 11.0 + Math.abs(axisOut[0]) * 2.0 + 1.0;
        const halfY = Math.abs(lateral[1]) * 11.0 + Math.abs(axisOut[1]) * 2.0 + 1.0;
        if (
          x1 >= px - halfX && x0 <= px + halfX &&
          y1 >= py - halfY && y0 <= py + halfY &&
          z1 >= pz - 9.0 && z0 <= pz + 9.0
        ) {
          blocked = true;
        }
      }
      if (blocked) {
        const blockerName = spec.parts.find(p => p.id === other.id)?.label ?? other.id;
        faults.push({
          kind: 'touch',
          extra: true,
          text: `Speed knob is blocked by ${blockerName}: a finger must be able to reach the knob from outside.`,
          nets: [],
          parts: [spd.id, other.id],
          at: tipW,
        });
      }
    }
  }

  if (
    drive.driveMechanism === 'direct-gearbox' &&
    drive.gearboxTorqueLimitMNm !== undefined &&
    drive.stalledOutputTorqueMNm !== undefined &&
    drive.stalledOutputTorqueMNm > drive.gearboxTorqueLimitMNm + 1e-3
  ) {
    faults.push({
      kind: 'power',
      extra: true,
      text: `Stalled gearbox torque (${drive.stalledOutputTorqueMNm.toFixed(1)} mN*m) exceeds the Pololu ${drive.gearRatioName ?? ''} limit (${drive.gearboxTorqueLimitMNm.toFixed(1)} mN*m); raise the series current-limiting resistor.`,
      nets: [],
      parts: [kineticSpec.motorPartId],
    });
  }

  if (drive.motorTerminalVoltageV < drive.minStartVoltageV) {
    faults.push({
      kind: 'power',
      extra: true,
      text: `Motor terminal voltage drops to ${drive.motorTerminalVoltageV.toFixed(2)} V under load (needs at least ${drive.minStartVoltageV.toFixed(2)} V to start reliably).`,
      nets: [],
      parts: [kineticSpec.motorPartId],
    });
  }

  if (drive.torqueReserveRatio < 3.0) {
    faults.push({
      kind: 'stand',
      extra: true,
      text: `Motor torque reserve is only ${drive.torqueReserveRatio.toFixed(1)}x (${drive.availableOutputTorqueMNm.toFixed(1)} mN*m available vs ${drive.requiredPeakTorqueMNm.toFixed(1)} mN*m peak load; needs at least 3.0x).`,
      nets: [],
      parts: [kineticSpec.motorPartId],
    });
  }

  if (drive.stallCurrentAmps > drive.supplyMaxCurrentAmps + 1e-4) {
    faults.push({
      kind: 'power',
      extra: true,
      text: `Stalled motor and LEDs would draw ${(drive.stallCurrentAmps * 1000).toFixed(0)} mA, over the ${(drive.supplyMaxCurrentAmps * 1000).toFixed(0)} mA supply limit.`,
      nets: [],
      parts: [kineticSpec.motorPartId],
    });
  }

  if (drive.stallCurrentAmps > drive.driverMaxCurrentAmps + 1e-4) {
    faults.push({
      kind: 'power',
      extra: true,
      text: `Motor stall current ${(drive.stallCurrentAmps * 1000).toFixed(0)} mA exceeds the switch or transistor rating of ${(drive.driverMaxCurrentAmps * 1000).toFixed(0)} mA.`,
      nets: [],
      parts: [kineticSpec.motorPartId],
    });
  }

  if (drive.ballastStallWatts > drive.ballastRatedWatts + 1e-4) {
    faults.push({
      kind: 'power',
      extra: true,
      text: `A stalled motor would heat the current-limiting resistor to ${drive.ballastStallWatts.toFixed(2)} W (rated ${drive.ballastRatedWatts.toFixed(1)} W).`,
      nets: [],
      parts: [kineticSpec.motorPartId],
    });
  }

  if (kineticSpec.kind === 'helicopter' && drive.outputRpm > 125.0) {
    faults.push({
      kind: 'power',
      extra: true,
      text: `Main rotor turns at ${drive.outputRpm.toFixed(1)} RPM, above the 120 RPM limit for exposed wire blades.`,
      nets: [],
      parts: [kineticSpec.motorPartId],
    });
  }

  if (kineticSpec.kind === 'ferris-wheel' && (drive.outputRpm < 4.0 || drive.outputRpm > 22.0)) {
    faults.push({
      kind: 'stand',
      extra: true,
      text: `Ferris wheel speed is ${drive.outputRpm.toFixed(1)} RPM (target up to about 20 turns a minute).`,
      nets: [],
      parts: [kineticSpec.motorPartId],
    });
  }

  if (kineticSpec.kind === 'carousel' && (drive.outputRpm < 10.0 || drive.outputRpm > 62.0)) {
    faults.push({
      kind: 'stand',
      extra: true,
      text: `Carousel speed is ${drive.outputRpm.toFixed(1)} RPM (target 30 to 60 turns a minute).`,
      nets: [],
      parts: [kineticSpec.motorPartId],
    });
  }

  if (kineticSpec.kind === 'oil-rig' && (drive.outputRpm < 6.0 || drive.outputRpm > 32.0)) {
    faults.push({
      kind: 'stand',
      extra: true,
      text: `Oil rig speed is ${drive.outputRpm.toFixed(1)} strokes/min (target up to about 30 strokes a minute).`,
      nets: [],
      parts: [kineticSpec.motorPartId],
    });
  }

  if (kineticSpec.kind === 'flapping-bird' && (drive.outputRpm < 14.0 || drive.outputRpm > 62.0)) {
    faults.push({
      kind: 'stand',
      extra: true,
      text: `Flapping bird speed is ${drive.outputRpm.toFixed(1)} flaps/min (target up to about 60 flaps a minute).`,
      nets: [],
      parts: [kineticSpec.motorPartId],
    });
  }

  if (kineticSpec.kind === 'radar' && kineticSpec.driveMode === 'geared' && (drive.outputRpm < 10.0 || drive.outputRpm > 48.0)) {
    faults.push({
      kind: 'stand',
      extra: true,
      text: `Radar dish speed is ${drive.outputRpm.toFixed(1)} RPM (target 12 to 45 turns a minute).`,
      nets: [],
      parts: [kineticSpec.motorPartId],
    });
  }

  if (kineticSpec.kind === 'oil-rig') {
    const rigGeom = resolveOilRigGeometry(spec, kineticSpec);
    if (rigGeom.minTransmissionAngleDeg < 28.0) {
      faults.push({
        kind: 'stand',
        extra: true,
        text: `Pumpjack four-bar transmission angle drops to ${rigGeom.minTransmissionAngleDeg.toFixed(1)} deg, risking a dead-point stall.`,
        nets: [],
        parts: [kineticSpec.motorPartId],
      });
    }
  }

  if (kineticSpec.kind === 'servo-gate') {
    const openGapMm = measureServoGateContactGapMm(spec, kineticSpec, kineticSpec.openAngleDeg);
    if (openGapMm < 3.0) {
      faults.push({
        kind: 'close',
        extra: true,
        text: `Open gate contact gap is only ${openGapMm.toFixed(2)} mm at +${kineticSpec.openAngleDeg} deg (needs at least 3.0 mm).`,
        nets: [kineticSpec.gateInNetName, kineticSpec.gateOutNetName],
        parts: [kineticSpec.motorPartId],
      });
    }
    const [loClosed, hiClosed] = kineticSpec.closedAngleRangeDeg;
    for (let deg = loClosed; deg <= hiClosed; deg++) {
      const g = measureServoGateContactGapMm(spec, kineticSpec, deg);
      if (g > CONTACT_TOUCH_GAP_TOL_MM) {
        faults.push({
          kind: 'open',
          extra: true,
          text: `Gate contact misses the anvil by ${g.toFixed(2)} mm at ${deg} deg (stated closed range [${loClosed}..${hiClosed}] deg).`,
          nets: [kineticSpec.gateInNetName, kineticSpec.gateOutNetName],
          parts: [kineticSpec.contactPostPartId],
        });
        break;
      }
    }
  }

  if (
    kineticSpec.kind === 'ferris-wheel' &&
    builtKinetic.softWires.some(sw => sw.id !== 'ferris-motor-sleeved-leads')
  ) {
    faults.push({
      kind: 'stand',
      extra: true,
      text: 'Ferris wheel must not run soft wires onto the spinning wheel or seats (they would wind up).',
      nets: [],
      parts: [kineticSpec.motorPartId],
    });
  }

  // 2. Static & rotational balance check (per spinning shaft) + main axle bending strength check
  if (
    kineticSpec.kind === 'ferris-wheel' ||
    kineticSpec.kind === 'helicopter' ||
    kineticSpec.kind === 'carousel' ||
    kineticSpec.kind === 'radar'
  ) {
    const restBodies = builtKinetic.restPose.movingBodies.filter(
      b => (b.motionKind === 'spin' || kineticSpec.kind === 'radar') && b.material === 'brass',
    );
    const shaftGroups: { origin: V3; axis: V3; bodies: typeof restBodies }[] = [];
    for (const body of restBodies) {
      const existing = shaftGroups.find(g => {
        const dx = body.axisOrigin[0] - g.origin[0];
        const dy = body.axisOrigin[1] - g.origin[1];
        const dz = body.axisOrigin[2] - g.origin[2];
        const dotAxis = Math.abs(
          body.axisDirection[0] * g.axis[0] +
          body.axisDirection[1] * g.axis[1] +
          body.axisDirection[2] * g.axis[2],
        );
        if (dotAxis < 0.99) return false;
        const along = dx * g.axis[0] + dy * g.axis[1] + dz * g.axis[2];
        const perp = Math.hypot(dx - g.axis[0] * along, dy - g.axis[1] * along, dz - g.axis[2] * along);
        return perp < 1.0;
      });
      if (existing) existing.bodies.push(body);
      else shaftGroups.push({ origin: body.axisOrigin, axis: body.axisDirection, bodies: [body] });
    }

    for (let gi = 0; gi < shaftGroups.length; gi++) {
      const group = shaftGroups[gi];
      const { origin, axis, bodies } = group;
      const allSpinPaths = bodies.flatMap(b => b.paths);
      const { massGrams, centroid } = wireMassAndCentroid(allSpinPaths, bodies[0].wireDiameterMm);
      const dx = centroid[0] - origin[0];
      const dy = centroid[1] - origin[1];
      const dz = centroid[2] - origin[2];
      const along = dx * axis[0] + dy * axis[1] + dz * axis[2];
      const radialImbalanceMm = Math.hypot(dx - axis[0] * along, dy - axis[1] * along, dz - axis[2] * along);
      if (radialImbalanceMm > 1.8) {
        faults.push({
          kind: 'stand',
          extra: true,
          text: `Spinning rotor/wheel center of mass is ${radialImbalanceMm.toFixed(1)} mm off its axle, so it is unbalanced.`,
          nets: [],
          parts: [kineticSpec.motorPartId],
          at: origin,
        });
      }

      // Main axle bending stress check (primary shaft group only) under 3x rotating weight + 1.0 N belt pull
      if (gi === 0) {
        const b0 = builtKinetic.bearings[0];
        const b1 = builtKinetic.bearings[1];
        if (b0 && b1) {
          const spanMm = Math.hypot(
            b1.center[0] - b0.center[0],
            b1.center[1] - b0.center[1],
            b1.center[2] - b0.center[2],
          );
          const axleDiaMm = b0.shaftRadiusMm * 2;
          const peakLoadN = (massGrams / 1000) * GRAVITY_M_PER_S2 * 3.0 + 1.0;
          const bendingMomentNmm = (peakLoadN * Math.max(8.0, spanMm)) * 0.25;
          const sectionModulusMm3 = (Math.PI * Math.pow(axleDiaMm, 3)) / 32;
          const axleStressMpa = bendingMomentNmm / sectionModulusMm3;
          if (axleStressMpa > BRASS.yield * 0.5) {
            faults.push({
              kind: 'stand',
              extra: true,
              text: `Main axle stress reaches ${axleStressMpa.toFixed(0)} MPa under load and belt tension; needs a thicker shaft or closer bearings.`,
              nets: [],
              parts: [kineticSpec.motorPartId],
              at: origin,
            });
          }
        }
      }
    }
  }

  // 3. Build segment tables for stationary structures, routed circuit wires, and part OBBs
  const stationaryByGroup = builtKinetic.stationaryStructures.map(st => {
    const segs = makeSegBoxes(st.paths, st.wireDiameterMm, st.id, st.label, st.netName);
    return { segs, box: unionBox(segs) };
  });
  const stationarySegs: SegBox[] = stationaryByGroup.flatMap(g => g.segs);
  const circuitSegs: SegBox[] = [];
  for (const net of routedNets) {
    circuitSegs.push(...makeSegBoxes(net.paths, net.dia, `net:${net.name}`, `the ${net.name} wire`, net.name));
  }
  for (let s = 0; s < supports.length; s++) {
    circuitSegs.push(...makeSegBoxes(supports[s].paths, supports[s].dia, `support:${s}`, 'a support leg', null));
  }
  const circuitBox = unionBox(circuitSegs);

  const partObbs: PartObb[] = [];
  for (const p of placedParts) {
    const meta = partsMeta[p.type];
    if (!meta) continue;
    partObbs.push(makePartObb(p.id, p.pos, p.rot, meta, meshes?.[p.type]));
  }

  // Check stationary kinetic metal vs foreign circuit nets (e.g., if a routed wire grazes a kinetic tower of another net)
  for (const stSeg of stationarySegs) {
    if (!stSeg.netName) continue;
    for (const cSeg of circuitSegs) {
      if (!cSeg.netName || cSeg.netName === stSeg.netName) continue;
      if (!boxesOverlap(stSeg.box, cSeg.box, 0.5)) continue;
      const closest = segmentClosest3(
        stSeg.a[0], stSeg.a[1], stSeg.a[2], stSeg.b[0], stSeg.b[1], stSeg.b[2],
        cSeg.a[0], cSeg.a[1], cSeg.a[2], cSeg.b[0], cSeg.b[1], cSeg.b[2],
      );
      const gap = closest.dist - stSeg.r - cSeg.r;
      if (gap < 0.45) {
        faults.push({
          kind: gap <= 0 ? 'short' : 'close',
          extra: true,
          text: `${stSeg.label} comes within ${Math.max(0, gap).toFixed(2)} mm of ${cSeg.label}.`,
          nets: [stSeg.netName, cSeg.netName],
          parts: [],
          at: [closest.midX, closest.midY, closest.midZ],
        });
        break;
      }
    }
    if (faults.length >= 6) break;
  }

  // 4. Full 360-degree swept clearance, slip-contact +/GND isolation, floor clearance, centrifugal swing, and pinch-gap check
  const isServoGate = kineticSpec.kind === 'servo-gate';
  const isServoRadar = kineticSpec.kind === 'radar' && kineticSpec.driveMode === 'servo';
  const isRocketPad = kineticSpec.kind === 'rocket-pad';
  const isServoDriven = isServoGate || isServoRadar || isRocketPad;
  const gcdInt = (a: number, b: number): number => {
    let x = Math.abs(Math.round(a)), y = Math.abs(Math.round(b));
    while (y !== 0) { const t = x % y; x = y; y = t; }
    return Math.max(1, x);
  };
  // Exploit exact rotational symmetry of symmetric Ferris wheels (no spoke LEDs) and Helicopter rotors (identical blades):
  const symFold =
    kineticSpec.kind === 'ferris-wheel' && kineticSpec.rimLeds.length === 0 && kineticSpec.gondolaCount > 0
      ? gcdInt(kineticSpec.spokeCount, kineticSpec.gondolaCount)
      : kineticSpec.kind === 'helicopter' && kineticSpec.bladeCount >= 2
        ? kineticSpec.bladeCount
        : 1;
  const minDeg = isServoGate
    ? Math.min(kineticSpec.closedAngleRangeDeg[0], kineticSpec.closedAngleDeg)
    : isServoRadar
      ? -kineticSpec.sweepHalfAngleDeg
      : isRocketPad
        ? -kineticSpec.swingAngleDeg
        : 0;
  const maxDeg = isServoGate
    ? Math.max(kineticSpec.openAngleDeg, kineticSpec.closedAngleRangeDeg[1])
    : isServoRadar
      ? kineticSpec.sweepHalfAngleDeg
      : isRocketPad
        ? 0
        : symFold > 1
          ? Math.min(359, Math.ceil(360 / symFold))
          : 359;
  const degreeStep = isServoDriven ? 1 : (mode === 'full' ? 1 : 30);
  // Add steady centrifugal swing atan(omega^2 * R / g) on top of dynamic start/stop pendulum swing for hanging gondolas
  const ferrisCentrifugalRad =
    kineticSpec.kind === 'ferris-wheel'
      ? centrifugalSwingRad(drive.outputRpm, kineticSpec.wheelDiameterMm * 0.5)
      : 0;
  const peakSwingRad = MAX_SWING_RAD + ferrisCentrifugalRad;
  const swingAngles = kineticSpec.kind === 'ferris-wheel'
    ? (mode === 'full' ? [-peakSwingRad, 0, peakSwingRad] : [-peakSwingRad, peakSwingRad])
    : [0];

  let sweepCollisionFault: Fault | null = null;
  let slipShortFault: Fault | null = null;
  let pinchFault: Fault | null = null;
  let mountedClash: Fault | undefined;
  const preparedFixedParts =
    meshes && mode === 'full'
      ? prepareFixedPartMeshes(placedParts, spec, partsMeta, meshes)
      : [];
  const stationaryFixedMeshClashes =
    preparedFixedParts.length > 0
      ? findFixedPartMeshClashes(builtKinetic.stationaryStructures, preparedFixedParts)
      : [];
  let movingFixedMeshClash: Fault | undefined;

  const plusNetName =
    kineticSpec.kind === 'ferris-wheel'
      ? kineticSpec.plusNetName
      : kineticSpec.kind === 'helicopter'
        ? (kineticSpec.rotorPlusNetName ?? null)
        : null;
  const groundNetName = kineticSpec.groundNetName;

  // Identify rigid co-moving body groups (e.g. left+right wheel+hub, helicopter rotor+slip ring, or the 4 pieces of one seat)
  // whose mutual relative distances are strictly invariant across all rotation/swing angles: check them ONCE!
  const rigidGroupOf = (bodyId: string): string | null => {
    if (bodyId === 'wheel-plus-side' || bodyId === 'wheel-ground-side' || bodyId === 'hub-insulator') return 'wheel';
    if (bodyId === 'helicopter-main-rotor' || bodyId === 'helicopter-rotor-plus' || bodyId === 'helicopter-mast-insulator' || bodyId.startsWith('helicopter-blade-')) return 'heli-rotor';
    const seatMatch = /^(seat-\d+)-/.exec(bodyId);
    if (seatMatch) return seatMatch[1];
    return null;
  };
  const restRigidChecked = new Set<string>();

  sweepLoop: for (let deg = minDeg; deg <= maxDeg; deg += degreeStep) {
    const angleRad = (deg * Math.PI) / 180;
    for (let sIdx = 0; sIdx < swingAngles.length; sIdx++) {
      const swingRad = swingAngles[sIdx];
      const pose = evaluateKineticPoseAt(spec, kineticSpec, angleRad, swingRad, true);
      mountedClash ??= findMountedPartClashes(pose, builtKinetic.stationaryStructures, partsMeta)[0];
      const meshAngleStep = isServoDriven ? 15 : 30;
      if (
        !movingFixedMeshClash &&
        preparedFixedParts.length > 0 &&
        (deg === minDeg || deg === maxDeg || (deg - minDeg) % meshAngleStep === 0)
      ) {
        const bodiesToCheck = swingRad === 0
          ? pose.movingBodies
          : pose.movingBodies.filter(body => body.motionKind === 'pendulum');
        movingFixedMeshClash = findFixedPartMeshClashes(bodiesToCheck, preparedFixedParts, {
          stopAfterFirst: true,
        })[0];
      }
      const movingSegsByBody = pose.movingBodies.map(body =>
        makeSegBoxes(body.paths, body.wireDiameterMm, body.id, body.label, body.netName),
      );
      const movingBoxesByBody = movingSegsByBody.map(unionBox);
      const allMovingSegs = movingSegsByBody.flat();

      // 4a. Floor clearance check on every moving segment
      for (let bi = 0; bi < movingSegsByBody.length; bi++) {
        const bBox = movingBoxesByBody[bi];
        if (!bBox || bBox[4] >= FLOOR_Z_MM + 0.5) continue;
        for (const mSeg of movingSegsByBody[bi]) {
          if (mSeg.box[4] < FLOOR_Z_MM + 0.5) {
            sweepCollisionFault = {
              kind: 'through',
              extra: true,
              text: `${mSeg.label} hits the table at ${deg} degrees of turn.`,
              nets: [],
              parts: [kineticSpec.motorPartId],
              at: mSeg.a[2] < mSeg.b[2] ? mSeg.a : mSeg.b,
            };
            break sweepLoop;
          }
        }
      }

      // 4b. Moving segments vs Part OBBs (exempting direct shaft-coupling / servo-horn mount zone on motorPartId)
      for (let bi = 0; bi < movingSegsByBody.length; bi++) {
        const bBox = movingBoxesByBody[bi];
        if (!bBox) continue;
        for (const obb of partObbs) {
          if (!boxesOverlap(bBox, obb.worldBody, MIN_CLEARANCE_MM)) continue;
          for (const mSeg of movingSegsByBody[bi]) {
            if (obb.id === kineticSpec.motorPartId && mSeg.ownerId.includes('belt')) continue;
            if (!boxesOverlap(mSeg.box, obb.worldBody, MIN_CLEARANCE_MM)) continue;
            if (!segmentHitsObb(mSeg.a[0], mSeg.a[1], mSeg.a[2], mSeg.b[0], mSeg.b[1], mSeg.b[2], obb, mSeg.r + MIN_CLEARANCE_MM)) {
              continue;
            }
            if (obb.id === kineticSpec.motorPartId) {
              const couplingContacts = builtKinetic.intentionalContacts.filter(
                c => c.kind === 'shaft-coupling' || (isServoDriven && c.id.includes('servo-horn-mount')),
              );
              let allInsideCoupling = false;
              if (couplingContacts.length > 0) {
                const steps = 8;
                allInsideCoupling = true;
                for (let k = 0; k <= steps; k++) {
                  const t = k / steps;
                  const px = mSeg.a[0] + (mSeg.b[0] - mSeg.a[0]) * t;
                  const py = mSeg.a[1] + (mSeg.b[1] - mSeg.a[1]) * t;
                  const pz = mSeg.a[2] + (mSeg.b[2] - mSeg.a[2]) * t;
                  if (!segmentHitsObb(px, py, pz, px, py, pz, obb, mSeg.r + MIN_CLEARANCE_MM)) continue;
                  const inZone = couplingContacts.some(
                    c => Math.hypot(px - c.point[0], py - c.point[1], pz - c.point[2]) <= c.zoneRadiusMm,
                  );
                  if (!inZone) {
                    allInsideCoupling = false;
                    break;
                  }
                }
              }
              if (allInsideCoupling) continue;
            }
            sweepCollisionFault = {
              kind: 'through',
              extra: true,
              text: `${mSeg.label} hits part ${obb.id} at ${deg} degrees${swingRad !== 0 ? ` (with ${Math.round((swingRad * 180) / Math.PI)} deg swing)` : ''}.`,
              nets: [],
              parts: [obb.id],
              at: [(mSeg.a[0] + mSeg.b[0]) * 0.5, (mSeg.a[1] + mSeg.b[1]) * 0.5, (mSeg.a[2] + mSeg.b[2]) * 0.5],
            };
            break sweepLoop;
          }
        }
      }

      // 4c. Moving segments vs Routed circuit wires
      if (circuitBox) {
        for (let bi = 0; bi < movingSegsByBody.length; bi++) {
          const bBox = movingBoxesByBody[bi];
          if (!bBox || !boxesOverlap(bBox, circuitBox, MIN_CLEARANCE_MM)) continue;
          for (const mSeg of movingSegsByBody[bi]) {
            if (!boxesOverlap(mSeg.box, circuitBox, MIN_CLEARANCE_MM)) continue;
            for (const cSeg of circuitSegs) {
              if (!boxesOverlap(mSeg.box, cSeg.box, MIN_CLEARANCE_MM)) continue;
              const closest = segmentClosest3(
                mSeg.a[0], mSeg.a[1], mSeg.a[2], mSeg.b[0], mSeg.b[1], mSeg.b[2],
                cSeg.a[0], cSeg.a[1], cSeg.a[2], cSeg.b[0], cSeg.b[1], cSeg.b[2],
              );
              const gap = closest.dist - mSeg.r - cSeg.r;
              if (gap < MIN_CLEARANCE_MM) {
                sweepCollisionFault = {
                  kind: gap <= 0 && mSeg.netName && cSeg.netName && mSeg.netName !== cSeg.netName ? 'short' : 'touch',
                  extra: true,
                  text: `${mSeg.label} sweeps within ${Math.max(0, gap).toFixed(2)} mm of ${cSeg.label} at ${deg} degrees.`,
                  nets: cSeg.netName ? [cSeg.netName] : [],
                  parts: [],
                  at: [closest.midX, closest.midY, closest.midZ],
                };
                break sweepLoop;
              }
            }
          }
        }
      }

      // 4d. Moving segments vs Stationary kinetic structures (exempting intentional bearings/slip/belt/guide!)
      const activeContacts = pose.poseContacts?.length
        ? [...builtKinetic.intentionalContacts, ...pose.poseContacts]
        : builtKinetic.intentionalContacts;
      for (let bi = 0; bi < movingSegsByBody.length; bi++) {
        const bBox = movingBoxesByBody[bi];
        if (!bBox) continue;
        for (const stGroup of stationaryByGroup) {
          const checkRadius = SHEAR_PINCH_GAP_MM;
          if (!stGroup.box || !boxesOverlap(bBox, stGroup.box, checkRadius)) continue;
          for (const mSeg of movingSegsByBody[bi]) {
            if (!boxesOverlap(mSeg.box, stGroup.box, checkRadius)) continue;
            for (const stSeg of stGroup.segs) {
              if (!boxesOverlap(mSeg.box, stSeg.box, checkRadius)) continue;
              const closest = segmentClosest3(
                mSeg.a[0], mSeg.a[1], mSeg.a[2], mSeg.b[0], mSeg.b[1], mSeg.b[2],
                stSeg.a[0], stSeg.a[1], stSeg.a[2], stSeg.b[0], stSeg.b[1], stSeg.b[2],
              );
              if (isIntentionalPairContact(activeContacts, mSeg.ownerId, stSeg.ownerId, closest.midX, closest.midY, closest.midZ)) {
                continue;
              }
              const gap = closest.dist - mSeg.r - stSeg.r;

              // Slip-contact plus vs ground isolation check
              if (
                plusNetName &&
                ((mSeg.netName === plusNetName && stSeg.netName === groundNetName) ||
                  (mSeg.netName === groundNetName && stSeg.netName === plusNetName)) &&
                gap < 1.0
              ) {
                slipShortFault = {
                  kind: 'short',
                  extra: true,
                  text: `Plus and ground come within ${Math.max(0, gap).toFixed(2)} mm between ${mSeg.label} and ${stSeg.label} at ${deg} degrees.`,
                  nets: [plusNetName, groundNetName],
                  parts: [],
                  at: [closest.midX, closest.midY, closest.midZ],
                };
                break sweepLoop;
              }

              if (gap < MIN_CLEARANCE_MM) {
                sweepCollisionFault = {
                  kind: 'touch',
                  extra: true,
                  text: `${mSeg.label} strikes ${stSeg.label} (${Math.max(0, gap).toFixed(2)} mm gap) at ${deg} degrees.`,
                  nets: [],
                  parts: [kineticSpec.motorPartId],
                  at: [closest.midX, closest.midY, closest.midZ],
                };
                break sweepLoop;
              }

              // Finger pinch / shear check on driven rigid metal passing a stationary frame away from bearing hubs
              if (
                !pinchFault &&
                swingRad === 0 &&
                gap < SHEAR_PINCH_GAP_MM &&
                !mSeg.ownerId.startsWith('gondola-') &&
                !mSeg.ownerId.startsWith('seat-') &&
                !mSeg.ownerId.includes('belt') &&
                !stSeg.ownerId.includes('belt')
              ) {
                const nearBearing = builtKinetic.bearings.some(
                  b => Math.hypot(closest.midX - b.center[0], closest.midY - b.center[1], closest.midZ - b.center[2]) <= BEARING_HUB_EXEMPT_RADIUS_MM,
                );
                const nearGuide = activeContacts.some(
                  c => Math.hypot(closest.midX - c.point[0], closest.midY - c.point[1], closest.midZ - c.point[2]) <= c.zoneRadiusMm + 6.0,
                );
                if (!nearBearing && !nearGuide) {
                  pinchFault = {
                    kind: 'close',
                    extra: true,
                    text: `Pinching shear gap of ${gap.toFixed(1)} mm between driven ${mSeg.label} and ${stSeg.label} at ${deg} degrees (keep at least ${SHEAR_PINCH_GAP_MM} mm clear).`,
                    nets: [],
                    parts: [kineticSpec.motorPartId],
                    at: [closest.midX, closest.midY, closest.midZ],
                  };
                }
              }
            }
          }
        }
      }
      void allMovingSegs;

      // 4e. Moving body vs other Moving body (including plus-side vs ground-side wheel rims/axles and split seats!)
      const activeMovingContacts = activeContacts;
      // Conductive contact graph for Ferris wheel rim-to-rim short check through any seat at every degree
      const ferrisConductiveAdj = kineticSpec.kind === 'ferris-wheel' ? new Map<string, { to: string; at: V3 }[]>() : null;
      const addFerrisEdge = (a: string, b: string, at: V3) => {
        if (!ferrisConductiveAdj) return;
        let la = ferrisConductiveAdj.get(a);
        if (!la) { la = []; ferrisConductiveAdj.set(a, la); }
        if (!la.some(e => e.to === b)) la.push({ to: b, at });
        let lb = ferrisConductiveAdj.get(b);
        if (!lb) { lb = []; ferrisConductiveAdj.set(b, lb); }
        if (!lb.some(e => e.to === a)) lb.push({ to: a, at });
      };

      for (let bi = 0; bi < movingSegsByBody.length; bi++) {
        const boxA = movingBoxesByBody[bi];
        if (!boxA) continue;
        const idA = pose.movingBodies[bi].id;
        const grpA = rigidGroupOf(idA);
        for (let bj = bi + 1; bj < movingSegsByBody.length; bj++) {
          const boxB = movingBoxesByBody[bj];
          if (!boxB || !boxesOverlap(boxA, boxB, 1.0)) continue;
          const idB = pose.movingBodies[bj].id;
          const grpB = rigidGroupOf(idB);
          // Skip invariant rigid-body pairs after they have been checked at the initial pose (0% accuracy loss!)
          if (grpA !== null && grpA === grpB) {
            const pairKey = `${idA}\0${idB}`;
            if (restRigidChecked.has(pairKey)) continue;
            restRigidChecked.add(pairKey);
          }
          const listA = movingSegsByBody[bi];
          const listB = movingSegsByBody[bj];
          for (const sa of listA) {
            if (!boxesOverlap(sa.box, boxB, 1.0)) continue;
            for (const sb of listB) {
              if (!boxesOverlap(sa.box, sb.box, 1.0)) continue;
              const closest = segmentClosest3(
                sa.a[0], sa.a[1], sa.a[2], sa.b[0], sa.b[1], sa.b[2],
                sb.a[0], sb.a[1], sb.a[2], sb.b[0], sb.b[1], sb.b[2],
              );
              const gap = closest.dist - sa.r - sb.r;
              if (ferrisConductiveAdj && sa.netName && sb.netName && gap < 1.0) {
                addFerrisEdge(sa.ownerId, sb.ownerId, [closest.midX, closest.midY, closest.midZ]);
              }
              if (isIntentionalPairContact(activeMovingContacts, sa.ownerId, sb.ownerId, closest.midX, closest.midY, closest.midZ)) {
                continue;
              }
              // Non-conductive insulator bridge only touches its own seat halves or half-axles
              if (isOwnInsulatorContact(sa.ownerId, sb.ownerId)) {
                continue;
              }
              if (
                plusNetName &&
                sa.netName &&
                sb.netName &&
                sa.netName !== sb.netName &&
                gap < 1.0
              ) {
                slipShortFault = {
                  kind: 'short',
                  extra: true,
                  text: `Spinning ${sa.netName} and ${sb.netName} touch or come within ${Math.max(0, gap).toFixed(2)} mm (${sa.label} vs ${sb.label}) at ${deg} degrees.`,
                  nets: [sa.netName, sb.netName],
                  parts: [],
                  at: [closest.midX, closest.midY, closest.midZ],
                };
                break sweepLoop;
              }
              if (gap < 0.6) {
                sweepCollisionFault = {
                  kind: 'touch',
                  extra: true,
                  text: `${sa.label} hits ${sb.label} at ${deg} degrees${swingRad !== 0 ? ` (${Math.round((swingRad * 180) / Math.PI)} deg swing)` : ''}.`,
                  nets: [],
                  parts: [kineticSpec.motorPartId],
                  at: [closest.midX, closest.midY, closest.midZ],
                };
                break sweepLoop;
              }
            }
          }
        }
      }

      // Verify no transitive conductive path shorts left (+) rim to right (GND) rim through any seat at this degree
      if (ferrisConductiveAdj && plusNetName) {
        const visited = new Set<string>(['wheel-plus-side']);
        const queue: { id: string; via: string[]; at: V3 }[] = [
          { id: 'wheel-plus-side', via: ['wheel-plus-side'], at: [0, 0, 0] },
        ];
        while (queue.length > 0) {
          const cur = queue.shift()!;
          for (const edge of ferrisConductiveAdj.get(cur.id) ?? []) {
            if (edge.to === 'wheel-ground-side') {
              slipShortFault = {
                kind: 'short',
                extra: true,
                text: `Short between left (+) and right (GND) rims through a seat at ${deg} degrees (${[...cur.via, edge.to].join(' -> ')}).`,
                nets: [plusNetName, groundNetName],
                parts: [],
                at: edge.at,
              };
              break sweepLoop;
            }
            if (!visited.has(edge.to)) {
              visited.add(edge.to);
              queue.push({ id: edge.to, via: [...cur.via, edge.to], at: edge.at });
            }
          }
        }
      }
    }
  }

  if (slipShortFault) faults.push(slipShortFault);
  if (sweepCollisionFault) faults.push(sweepCollisionFault);
  if (pinchFault) faults.push(pinchFault);
  if (mountedClash) faults.push(mountedClash);
  faults.push(...stationaryFixedMeshClashes);
  if (movingFixedMeshClash) faults.push(movingFixedMeshClash);

  // 5. Standing stability (tipping check): CG of parts + wires + kinetic assembly must stay well inside floor feet polygon
  const floorFeet: [number, number][] = [];
  const collectFloorFeet = (paths: V3[][]) => {
    for (const poly of paths) {
      for (const pt of poly) {
        if (pt[2] <= FLOOR_Z_MM + 0.6) {
          floorFeet.push([pt[0], pt[1]]);
        }
      }
    }
  };
  for (const net of routedNets) collectFloorFeet(net.paths);
  for (const sup of supports) collectFloorFeet(sup.paths);
  for (const st of builtKinetic.stationaryStructures) collectFloorFeet(st.paths);

  const hull = convexHull2D(floorFeet);
  if (hull.length < 3) {
    faults.push({
      kind: 'stand',
      extra: true,
      text: 'Tips over: fewer than three non-collinear feet touch the table.',
      nets: [],
      parts: [kineticSpec.motorPartId],
    });
  } else {
    // Sum mass * position across parts (130 motor 17.5 g, servo 13.4 g, Pico 4 g, small parts 1 g) + stationary & moving brass
    let totalMassG = 0;
    let mx = 0;
    let my = 0;
    for (const p of placedParts) {
      const partMassG = motorMassGrams(p.type) ?? (p.type.includes('pico') ? 4.0 : 1.0);
      totalMassG += partMassG;
      mx += p.pos[0] * partMassG;
      my += p.pos[1] * partMassG;
    }
    for (const st of builtKinetic.stationaryStructures) {
      const m = wireMassAndCentroid(st.paths, st.wireDiameterMm);
      totalMassG += m.massGrams;
      mx += m.centroid[0] * m.massGrams;
      my += m.centroid[1] * m.massGrams;
    }
    for (const mb of builtKinetic.restPose.movingBodies) {
      const m = wireMassAndCentroid(mb.paths, mb.wireDiameterMm);
      totalMassG += m.massGrams;
      mx += m.centroid[0] * m.massGrams;
      my += m.centroid[1] * m.massGrams;
    }
    const cgX = mx / Math.max(1e-3, totalMassG);
    const cgY = my / Math.max(1e-3, totalMassG);
    const marginMm = signedHullMarginMm(hull, cgX, cgY);
    if (marginMm < MIN_TIPPING_MARGIN_MM) {
      faults.push({
        kind: 'stand',
        extra: true,
        text: marginMm < 0
          ? `Tips over: center of gravity lies ${Math.abs(marginMm).toFixed(1)} mm outside the floor feet.`
          : `Nearly tips over: center of gravity is only ${marginMm.toFixed(1)} mm inside the foot edge (needs at least ${MIN_TIPPING_MARGIN_MM} mm).`,
        nets: [],
        parts: [kineticSpec.motorPartId],
        at: [cgX, cgY, FLOOR_Z_MM],
      });
    }
  }

  return faults;
}
