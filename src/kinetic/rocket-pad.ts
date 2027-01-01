// Parametric 1.0 mm Brass Wire Rocket Launch Pad sculpture:
// - Stationary tapered ogive wire rocket (6 curved ribs, 4 hull rings, blunted nose loop, 4 swept delta fins)
//   standing on a circular launch pad ring and 4 splayed pad legs above 3 warm engine LEDs under the nozzle.
// - Stationary 4-post square lattice service tower with pyramidal crown and 2 wound guide bearings.
// - Adafruit #1143 metal-gear micro servo turning a vertical torque shaft with twin lattice umbilical gantry arms
//   that swing smoothly away (0 -> -swingAngleDeg) before the warm engine LEDs ignite under the nozzle.
// - Raspberry Pi Pico + 6 mm tactile start button (braced for 10 N push) + 3 countdown LEDs (T-3 red, T-2 yellow, T-1 green)
//   + 3 warm engine LEDs (orange, yellow, red) + 5 V >= 1.0 A USB-C supply with raised 1.2 ohm 2 W servo ballast.
// - Display sculpture only: the rocket stays fixed to the launch pad and DOES NOT FLY.
// - Every single brass wire piece is 1.0 mm diameter and >= 10.0 mm long.
import type { Spec, SpecNet, SpecPart, V3 } from '../types.ts';
import { buildTenMmPanelStand, kineticPart, makeKineticLibraryMark, type PanelSupportTarget } from './control-panel.ts';
import { BALLAST_RESISTOR_2W } from './drive.ts';
import {
  circlePolyline,
  continuousTwoTurnCollar,
  continuousTwoTurnEyelet,
  FLOOR_Z_MM,
  pt3,
  r3,
  rotateAroundAxis,
  rotatePathsAroundAxis,
  servoRibbonColours,
} from './geometry.ts';
import { SERVO_1143 } from './motors.ts';
import { registerKineticGuideHook } from './guide-model.ts';
import { ledResistorFor } from './light-sticks.ts';
import type {
  BearingSpec,
  BuiltKinetic,
  DriveSpecification,
  IntentionalContact,
  KineticPose,
  KineticPowerSource,
  KineticWireGroup,
  MovingWireBody,
  RocketPadKineticSpec,
  SoftWireRun,
  SweptKeepoutBox,
} from './types.ts';

export const ROCKET_WIRE_DIA_MM = 1.0;
export const ROCKET_DEFAULT_HEIGHT_MM = 120;
export const ROCKET_DEFAULT_TOWER_MM = 136;
export const ROCKET_DEFAULT_SWING_DEG = 55;
export const ROCKET_DOES_NOT_FLY_NOTE =
  'Display sculpture only: the rocket is soldered to the launch pad and does not fly.';

export type RocketPadGeometry = {
  rocketCenter: [number, number];
  rocketBaseZ: number;
  rocketHeightMm: number;
  rocketRadiusMm: number;
  padRingRadiusMm: number;
  padRingZ: number;
  padFootRadiusMm: number;
  towerCenter: [number, number];
  towerWidthMm: number;
  towerTopZ: number;
  servoShaftXY: [number, number];
  servoShaftTip: V3;
  servoHornZ: number;
  servoGrommetPoint: V3;
  lowerArmZ: number;
  upperArmZ: number;
  lowerGuideZ: number;
  upperGuideZ: number;
  swingAngleDeg: number;
};

export function rocketHullRadiusAt(t: number, maxRadiusMm: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  if (clamped < 0.42) {
    return maxRadiusMm * (0.74 + 0.26 * Math.sin((Math.PI * (clamped / 0.42)) / 2));
  }
  const frac = (clamped - 0.42) / 0.58;
  return Math.max(2.2, maxRadiusMm * Math.pow(Math.max(0, Math.cos((Math.PI / 2) * frac)), 0.72));
}

export function resolveRocketPadGeometry(spec: Spec, kinetic: RocketPadKineticSpec): RocketPadGeometry {
  const rocketHeightMm = Math.max(90, Math.min(150, kinetic.rocketHeightMm));
  const rocketRadiusMm = r3(Math.max(13.0, Math.min(20.0, rocketHeightMm * 0.145)));
  const rocketBaseZ = 26.0;
  const padRingRadiusMm = r3(rocketRadiusMm + 13.0);
  const padRingZ = 14.0;
  const padFootRadiusMm = r3(padRingRadiusMm + 5.0);

  const rocketCenter: [number, number] = kinetic.rocketCenterXY ?? [36.0, 14.0];
  const towerCenter: [number, number] = kinetic.towerCenterXY ?? [-32.0, 14.0];
  const towerWidthMm = 24.0;
  const requestedTowerZ = Math.max(104, Math.min(168, kinetic.towerHeightMm));
  const towerTopZ = r3(Math.max(requestedTowerZ, rocketBaseZ + rocketHeightMm * 0.88));

  const servoPart = spec.parts.find(p => p.id === kinetic.motorPartId);
  const sx = servoPart ? servoPart.pos[0] : -9.0;
  const sy = servoPart ? servoPart.pos[1] : -4.0;
  const sz = servoPart ? servoPart.pos[2] : 2.0;
  const servoShaftTip = pt3(sx, sy, sz + 30.68);
  const servoHornZ = r3(servoShaftTip[2] + 2.2);
  const servoGrommetPoint = pt3(sx, sy - 8.0, sz + 1.0);

  const lowerArmZ = r3(rocketBaseZ + rocketHeightMm * 0.42);
  const upperArmZ = r3(rocketBaseZ + rocketHeightMm * 0.74);
  const lowerGuideZ = r3(lowerArmZ - 9.0);
  const upperGuideZ = r3(upperArmZ - 9.0);
  const swingAngleDeg = Math.max(40, Math.min(70, Math.round(kinetic.swingAngleDeg || ROCKET_DEFAULT_SWING_DEG)));

  return {
    rocketCenter,
    rocketBaseZ,
    rocketHeightMm,
    rocketRadiusMm,
    padRingRadiusMm,
    padRingZ,
    padFootRadiusMm,
    towerCenter,
    towerWidthMm,
    towerTopZ,
    servoShaftXY: [sx, sy],
    servoShaftTip,
    servoHornZ,
    servoGrommetPoint,
    lowerArmZ,
    upperArmZ,
    lowerGuideZ,
    upperGuideZ,
    swingAngleDeg,
  };
}

// 3.4 mm, not 3: the shaft wire ends on the collar and needs 3 mm of straight wire before its bend
const HORN_COLLAR_RADIUS_MM = 3.4;

/** Builds rest-pose (0 deg = docked 5 mm clear of rocket hull) paths for the vertical torque shaft & twin lattice gantry arms. */
function buildRocketArmsRestPaths(geom: RocketPadGeometry): { paths: V3[][]; joints: V3[] } {
  const [sx, sy] = geom.servoShaftXY;
  const [rcx, rcy] = geom.rocketCenter;
  const paths: V3[][] = [];
  const joints: V3[] = [];

  // Servo horn hub collar + vertical torque shaft rising through both tower guide bearings
  const hornOrigin = pt3(sx, sy, geom.servoHornZ);
  const hornCollarWeld = pt3(sx + HORN_COLLAR_RADIUS_MM, sy, geom.servoHornZ);
  const shaftTop = pt3(sx, sy, r3(geom.upperArmZ + 9.0));
  paths.push(continuousTwoTurnCollar(hornOrigin, HORN_COLLAR_RADIUS_MM, [0, 0, 1], 0.65, 14), [hornCollarWeld, hornOrigin, shaftTop]);
  joints.push(hornCollarWeld, hornOrigin, shaftTop);

  const dx = rcx - sx;
  const dy = rcy - sy;
  const distCenter = Math.hypot(dx, dy) || 1;
  const dirX = dx / distCenter;
  const dirY = dy / distCenter;
  const perpX = -dirY;
  const perpY = dirX;

  const standoffMm = 5.0; // >= 3.2 mm pinch clearance from rocket hull at docked 0 deg
  for (const armZ of [geom.lowerArmZ, geom.upperArmZ]) {
    const tHull = (armZ - geom.rocketBaseZ) / geom.rocketHeightMm;
    const hullR = rocketHullRadiusAt(tHull, geom.rocketRadiusMm);
    const armLen = Math.max(18.0, distCenter - hullR - standoffMm);
    const rootHalfW = 4.2;
    const tipHalfW = 2.2;

    const rL = pt3(sx + perpX * rootHalfW, sy + perpY * rootHalfW, armZ);
    const rR = pt3(sx - perpX * rootHalfW, sy - perpY * rootHalfW, armZ);
    const eL = pt3(sx + dirX * armLen + perpX * tipHalfW, sy + dirY * armLen + perpY * tipHalfW, armZ);
    const eR = pt3(sx + dirX * armLen - perpX * tipHalfW, sy + dirY * armLen - perpY * tipHalfW, armZ);
    const tipMid = pt3(sx + dirX * armLen, sy + dirY * armLen, armZ);
    const topAnchor = pt3(sx, sy, r3(armZ + 8.0));
    const rootMid = pt3(sx, sy, armZ);

    // 1. Continuous U-frame gantry arm perimeter (>= 50 mm) anchored at rootMid
    paths.push([rootMid, rL, eL, eR, rR, rootMid]);
    // 2. Continuous upper stiffening stay + zig-zag lattice truss (>= 48 mm)
    const m1 = pt3(sx + dirX * armLen * 0.34 - perpX * 2.7, sy + dirY * armLen * 0.34 - perpY * 2.7, armZ);
    const m2 = pt3(sx + dirX * armLen * 0.68 + perpX * 2.4, sy + dirY * armLen * 0.68 + perpY * 2.4, armZ);
    paths.push([topAnchor, tipMid, m2, m1, rL]);
    joints.push(rootMid, topAnchor, tipMid, eL, eR);
  }

  return { paths, joints };
}

let lastRocketKey = '';
let lastRocketArms: { paths: V3[][]; joints: V3[] } | null = null;

export function evaluateRocketPadPose(
  _kinetic: RocketPadKineticSpec,
  geom: RocketPadGeometry,
  angleRad: number,
  circuitClosed = true,
): KineticPose {
  const [sx, sy] = geom.servoShaftXY;
  const origin: V3 = [sx, sy, geom.servoHornZ];
  const axis: V3 = [0, 0, 1];
  const key = `${sx},${sy},${geom.servoHornZ},${geom.rocketCenter[0]},${geom.rocketCenter[1]},${geom.rocketHeightMm},${geom.lowerArmZ},${geom.upperArmZ}`;
  if (key !== lastRocketKey || !lastRocketArms) {
    lastRocketArms = buildRocketArmsRestPaths(geom);
    lastRocketKey = key;
  }

  const armsBody: MovingWireBody = {
    id: 'rocket-gantry-arms',
    label: 'Servo-driven lattice umbilical gantry arms and vertical torque shaft',
    motionKind: 'linkage',
    axisOrigin: origin,
    axisDirection: axis,
    netName: null,
    wireDiameterMm: ROCKET_WIRE_DIA_MM,
    material: 'brass',
    paths: rotatePathsAroundAxis(lastRocketArms.paths, origin, axis, angleRad),
    joints: lastRocketArms.joints.map(j => rotateAroundAxis(j, origin, axis, angleRad)),
  };

  return {
    primaryAngleRad: angleRad,
    gondolaSwingRad: 0,
    movingBodies: [armsBody],
    circuitClosed,
  };
}

/** Builds stationary tapered wire rocket + circular launch pad + 4 splayed pad legs (every piece >= 10 mm). */
function buildRocketAndPadPaths(geom: RocketPadGeometry): { paths: V3[][]; joints: V3[] } {
  const [rcx, rcy] = geom.rocketCenter;
  const rz0 = geom.rocketBaseZ;
  const rh = geom.rocketHeightMm;
  const rr = geom.rocketRadiusMm;
  const paths: V3[][] = [];
  const joints: V3[] = [];

  const hullPt = (t: number, ang: number): V3 => {
    const r = rocketHullRadiusAt(t, rr);
    return pt3(rcx + Math.cos(ang) * r, rcy + Math.sin(ang) * r, rz0 + rh * t);
  };

  // 6 continuous curved longitudinal ribs (8 steps = exact shared vertices with rings at t = 0, 0.25, 0.50, 0.75, 1.0!)
  const ribSteps = 8;
  for (let k = 0; k < 6; k++) {
    const ang = (k * Math.PI) / 3;
    const pts: V3[] = [];
    for (let s = 0; s <= ribSteps; s++) {
      pts.push(hullPt(s / ribSteps, ang));
    }
    paths.push(pts);
    joints.push(pts[0], pts[4], pts[pts.length - 1]);
  }

  // 5 horizontal hull rings (24 segments = exact shared vertices at both 60-deg ribs and 45-deg fins!)
  for (const t of [0.0, 0.25, 0.50, 0.75, 1.0]) {
    const r = rocketHullRadiusAt(t, rr);
    paths.push(circlePolyline([rcx, rcy, r3(rz0 + rh * t)], r, [0, 0, 1], 24));
  }
  // Nose loop on top of the nose cap ring: two bends, no sharp tip
  const noseZ = r3(rz0 + rh);
  paths.push([
    pt3(rcx - 2.2, rcy, noseZ),
    pt3(rcx - 1.8, rcy, noseZ + 5.0),
    pt3(rcx + 1.8, rcy, noseZ + 5.0),
    pt3(rcx + 2.2, rcy, noseZ),
  ]);

  // Launch pad elevated ring + floor base ring (24 segments -> exact vertices at 45, 135, 225, 315 deg!)
  paths.push(
    circlePolyline([rcx, rcy, geom.padRingZ], geom.padRingRadiusMm, [0, 0, 1], 24),
    circlePolyline([rcx, rcy, FLOOR_Z_MM], geom.padFootRadiusMm, [0, 0, 1], 24),
  );
  for (let i = 0; i < 4; i++) {
    const ang = (i * Math.PI) / 2 + Math.PI / 4;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    // Anchor fin top & bottom directly on the t=0.25 and t=0.0 hull rings so the FEM truss is rigidly welded!
    const finTop = hullPt(0.25, ang);
    const finBot = hullPt(0.0, ang);
    const ringPt = pt3(rcx + ca * geom.padRingRadiusMm, rcy + sa * geom.padRingRadiusMm, geom.padRingZ);
    const footPt = pt3(rcx + ca * geom.padFootRadiusMm, rcy + sa * geom.padFootRadiusMm, FLOOR_Z_MM);
    const kneePt = pt3(rcx + ca * (rr + 6.5), rcy + sa * (rr + 6.5), r3(rz0 + rh * 0.14));
    // Continuous swept delta fin + splayed launch leg (>= 70 mm)
    paths.push([finTop, kneePt, ringPt, footPt], [ringPt, finBot]);
    joints.push(finTop, finBot, ringPt, footPt);
  }

  return { paths, joints };
}

/** Builds stationary 4-post square lattice service tower + pyramidal crown + servo cradle + 2 guide bearings. */
function buildServiceTowerPaths(spec: Spec, geom: RocketPadGeometry, motorPartId: string): { paths: V3[][]; joints: V3[] } {
  const [tx, ty] = geom.towerCenter;
  const hw = geom.towerWidthMm * 0.5;
  const bays = 6;
  const signs: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const levelCorners: V3[][] = [];
  for (let b = 0; b <= bays; b++) {
    const z = FLOOR_Z_MM + ((geom.towerTopZ - FLOOR_Z_MM) * b) / bays;
    levelCorners.push(signs.map(([sx, sy]) => pt3(tx + sx * hw, ty + sy * hw, z)));
  }

  const paths: V3[][] = [];
  const joints: V3[] = [];
  // 4 continuous vertical corner posts
  for (let c = 0; c < 4; c++) {
    paths.push(levelCorners.map(lvl => lvl[c]));
    for (let b = 0; b <= bays; b++) joints.push(levelCorners[b][c]);
  }
  // Floor ring + horizontal girts + one diagonal per side and bay, zig-zag up the tower (crossed wires cannot be built straight)
  const base = levelCorners[0];
  paths.push([base[0], base[1], base[2], base[3], base[0]]);
  for (let b = 0; b < bays; b++) {
    const lo = levelCorners[b];
    const hi = levelCorners[b + 1];
    paths.push([hi[0], hi[1], hi[2], hi[3], hi[0]]);
    for (let side = 0; side < 4; side++) {
      const next = (side + 1) % 4;
      paths.push(b % 2 === 0 ? [lo[side], hi[next]] : [hi[side], lo[next]]);
    }
  }

  // Pyramidal crown cap with rounded beacon ring (16 segments -> exact shared vertices at 45, 135, 225, 315 deg!)
  const crownZ = r3(geom.towerTopZ + 12.0);
  const topLv = levelCorners[bays];
  const crownR = 2.6;
  const crownDiag = crownR * Math.SQRT1_2;
  paths.push(circlePolyline([tx, ty, crownZ], crownR, [0, 0, 1], 16));
  for (let c = 0; c < 4; c++) {
    const [sx, sy] = signs[c];
    const crownPt = pt3(tx + sx * crownDiag, ty + sy * crownDiag, crownZ);
    paths.push([topLv[c], crownPt]);
    joints.push(crownPt);
  }

  // Two continuous 2-turn wound guide bearings anchored directly on the tower's front-right corner post (tx + hw, ty - hw)
  const [sx, sy] = geom.servoShaftXY;
  for (const bz of [geom.lowerGuideZ, geom.upperGuideZ]) {
    const postAnchor = pt3(tx + hw, ty - hw, bz);
    const eye = continuousTwoTurnEyelet(pt3(sx, sy, bz), [0, 0, 1], 0.72, ROCKET_WIRE_DIA_MM, postAnchor);
    paths.push(...eye.paths);
    joints.push(...eye.joints);
  }

  // Grounded U-arch servo mounting cradle holding af-1143-micro-servo rigidly to the table
  const servoPart = spec.parts.find(p => p.id === motorPartId);
  const sz = servoPart ? servoPart.pos[2] : 2.0;
  const clampZ = r3(sz + 16.0);
  const yFront = r3(sy - 11.5);
  const yBack = r3(sy + 21.8);
  paths.push(
    [
      pt3(sx - 9.0, yFront, FLOOR_Z_MM),
      pt3(sx - 6.6, yFront, clampZ),
      pt3(sx - 6.6, yBack, clampZ),
      pt3(sx - 9.0, yBack, FLOOR_Z_MM),
    ],
    [
      pt3(sx + 9.0, yFront, FLOOR_Z_MM),
      pt3(sx + 6.6, yFront, clampZ),
      pt3(sx + 6.6, yBack, clampZ),
      pt3(sx + 9.0, yBack, FLOOR_Z_MM),
    ],
    [
      pt3(sx - 12.0, sy + 5.0, FLOOR_Z_MM),
      pt3(sx - 6.6, sy + 5.0, r3(sz - 0.8)),
      pt3(sx + 6.6, sy + 5.0, r3(sz - 0.8)),
      pt3(sx + 12.0, sy + 5.0, FLOOR_Z_MM),
    ],
  );

  return { paths, joints };
}

export function buildRocketPadKinetic(
  spec: Spec,
  kinetic: RocketPadKineticSpec,
  supplyVoltageV = 5.0,
): BuiltKinetic {
  const geom = resolveRocketPadGeometry(spec, kinetic);
  const rocketPad = buildRocketAndPadPaths(geom);
  const serviceTower = buildServiceTowerPaths(spec, geom, kinetic.motorPartId);
  const restPose = evaluateRocketPadPose(kinetic, geom, 0, true);

  const has18650 = spec.parts.some(
    p =>
      p.type === 'kc-batteryholder-18650' ||
      p.type === 'holder-18650-open' ||
      p.type === 'cell18650' ||
      p.type.startsWith('cell18650-'),
  );
  const hasBoost5V = spec.parts.some(p => p.type === 'af-2465-powerboost-1000c' || p.type === 'charger');
  const isCell = has18650;
  const powerSource: KineticPowerSource = isCell ? 'cell-18650' : 'usb-5v';
  const effectiveV = hasBoost5V ? 5.2 : supplyVoltageV;
  const worstCaseV = isCell && !hasBoost5V ? 4.2 : 5.25;
  const ballastOhms = 1.2;
  const servoStallOhms = 5.0 / SERVO_1143.stallCurrentAmps;
  const limitedStallAmps = worstCaseV / (servoStallOhms + ballastOhms);
  const ledCount = spec.parts.filter(p => p.type === 'led').length;
  const extraAmps = 0.045 + ledCount * 0.0085;
  const totalStallAmps = limitedStallAmps + extraAmps;
  const terminalV = effectiveV - SERVO_1143.runningCurrentAmps * ballastOhms;
  const availableTorqueMNm = SERVO_1143.stallTorqueAt4V8MNm * (limitedStallAmps / SERVO_1143.stallCurrentAmps);
  const requiredPeakTorqueMNm = 12.0; // twin lightweight 1.0 mm wire gantry arms + 2 wire-eye guide bearings
  const equivRpm = SERVO_1143.controlledSweepDegPerSec / 6.0;
  // Estimate 18650 cell draw including boost conversion (~85% efficiency at 5.2V/3.7V) for idle Pico + LEDs + brief sweeps
  const avgCellDrawAmps = hasBoost5V ? (extraAmps + 0.025) * (5.2 / (3.7 * 0.85)) : (extraAmps + 0.025);
  const estimatedRuntimeHours2500mAh = isCell
    ? Number(((2500 * 0.85) / (avgCellDrawAmps * 1000)).toFixed(1))
    : undefined;
  const servoUndervoltageNote = isCell
    ? hasBoost5V
      ? `One 18650 cell (3.0–4.2 V) + fast TR5 fuse + PowerBoost 1000C 5 V boost + PTC + slide switch. ` +
        `Why the 5 V boost board is needed: 3.7 V runs Pico VSYS (1.8–5.5 V) fine, but is too low for the Adafruit #1143 micro servo (rated 4.8–6.0 V). ` +
        `PowerBoost 1000C supplies 5.2 V so the gantry arms lift at full torque (est. ~${estimatedRuntimeHours2500mAh} h on a 2500 mAh cell, estimate).`
      : `One 18650 cell (3.0–4.2 V) feeds Pico VSYS cleanly (1.8–5.5 V), est. ~${estimatedRuntimeHours2500mAh} h on 2500 mAh (estimate). ` +
        `HOWEVER, the Adafruit #1143 micro servo is rated 4.8–6.0 V: 3.7 V is too little for it — add a PowerBoost 1000C 5 V boost board or USB-C 5 V 1 A.`
    : undefined;

  const drive: DriveSpecification = {
    motorPartType: 'af-1143-micro-servo',
    motorDatasheetSource: SERVO_1143.source,
    supplyVoltageV: r3(effectiveV),
    powerSource,
    supplyMinVoltageV: isCell ? 3.0 : 4.75,
    supplyMaxVoltageV: isCell ? 4.2 : 5.25,
    ...(estimatedRuntimeHours2500mAh !== undefined ? { estimatedRuntimeHours2500mAh } : {}),
    ...(servoUndervoltageNote ? { cellVoltageNote: servoUndervoltageNote } : {}),
    ballastResistanceOhms: ballastOhms,
    ballastRatedWatts: 2.0,
    ballastStallWatts: r3(limitedStallAmps * limitedStallAmps * ballastOhms),
    runningCurrentAmps: r3(SERVO_1143.runningCurrentAmps + extraAmps),
    stallCurrentAmps: r3(totalStallAmps),
    supplyMaxCurrentAmps: SERVO_1143.requiredUsbCSupplyAmps,
    driverMaxCurrentAmps: SERVO_1143.requiredUsbCSupplyAmps,
    motorTerminalVoltageV: r3(terminalV),
    minStartVoltageV: SERVO_1143.minSupplyVoltageV,
    minPwmDuty: 1.0,
    motorShaftRpm: equivRpm,
    driveMechanism: 'servo-horn',
    driveRollerDiameterMm: 6.4,
    drivenPulleyDiameterMm: 6.4,
    reductionRatio: 1.0,
    transmissionEfficiency: 0.95,
    outputRpm: equivRpm,
    outputRpmMinWithKnob: equivRpm,
    availableOutputTorqueMNm: r3(availableTorqueMNm),
    requiredPeakTorqueMNm,
    torqueReserveRatio: r3(availableTorqueMNm / requiredPeakTorqueMNm),
  };

  const [sx, sy] = geom.servoShaftXY;
  const bearings: BearingSpec[] = [
    {
      id: 'rocket-servo-spline',
      label: 'Adafruit #1143 metal-gear servo splined output shaft',
      center: geom.servoShaftTip,
      axis: [0, 0, 1],
      shaftRadiusMm: 2.5,
      innerRadiusMm: 2.5,
      lengthMm: 3.5,
      radialPlayMm: 0.05,
      isSlipContact: false,
      netName: null,
    },
    {
      id: 'rocket-guide-lo',
      label: 'Lower wound 1.0 mm wire shaft guide bearing on service tower',
      center: [sx, sy, geom.lowerGuideZ],
      axis: [0, 0, 1],
      shaftRadiusMm: 0.5,
      innerRadiusMm: 0.72,
      lengthMm: 2.3,
      radialPlayMm: 0.22,
      isSlipContact: false,
      netName: kinetic.groundNetName,
    },
    {
      id: 'rocket-guide-hi',
      label: 'Upper wound 1.0 mm wire shaft guide bearing on service tower',
      center: [sx, sy, geom.upperGuideZ],
      axis: [0, 0, 1],
      shaftRadiusMm: 0.5,
      innerRadiusMm: 0.72,
      lengthMm: 2.3,
      radialPlayMm: 0.22,
      isSlipContact: false,
      netName: kinetic.groundNetName,
    },
  ];

  const intentionalContacts: IntentionalContact[] = [
    {
      id: 'rocket-servo-horn-mount',
      kind: 'bearing',
      description: 'Vertical torque shaft horn collar couples onto the insulated servo spline.',
      point: geom.servoShaftTip,
      zoneRadiusMm: 5.5,
      bodyIds: ['rocket-service-tower', 'rocket-gantry-arms'],
      netName: null,
    },
    {
      id: 'rocket-guide-contact-lo',
      kind: 'bearing',
      description: 'Vertical torque shaft turns inside lower tower wire-eye guide bearing.',
      point: [sx, sy, geom.lowerGuideZ],
      zoneRadiusMm: 4.5,
      bodyIds: ['rocket-service-tower', 'rocket-gantry-arms'],
      netName: null,
    },
    {
      id: 'rocket-guide-contact-hi',
      kind: 'bearing',
      description: 'Vertical torque shaft turns inside upper tower wire-eye guide bearing.',
      point: [sx, sy, geom.upperGuideZ],
      zoneRadiusMm: 4.5,
      bodyIds: ['rocket-service-tower', 'rocket-gantry-arms'],
      netName: null,
    },
  ];

  const hdr = spec.parts.find(p => p.id === kinetic.servoHeaderPartId);
  const hdrPos: V3 = hdr ? hdr.pos : [sx, sy - 24.0, 0];
  const softWires: SoftWireRun[] = [
    {
      id: 'rocket-servo-ribbon',
      netName: null,
      description: 'Flexible 3-wire silicone servo cable (GND, 5V, PWM) from 3-pin header into servo grommet.',
      diameterMm: 0.9,
      paths: [
        [pt3(hdrPos[0], hdrPos[1] + 2.54, hdrPos[2] + 3.0), pt3(sx - 1.5, (hdrPos[1] + geom.servoGrommetPoint[1]) * 0.5, 5.0), pt3(geom.servoGrommetPoint[0] - 1.0, geom.servoGrommetPoint[1], geom.servoGrommetPoint[2])],
        [pt3(hdrPos[0], hdrPos[1], hdrPos[2] + 3.0), pt3(sx, (hdrPos[1] + geom.servoGrommetPoint[1]) * 0.5, 5.8), geom.servoGrommetPoint],
        [pt3(hdrPos[0], hdrPos[1] - 2.54, hdrPos[2] + 3.0), pt3(sx + 1.5, (hdrPos[1] + geom.servoGrommetPoint[1]) * 0.5, 6.6), pt3(geom.servoGrommetPoint[0] + 1.0, geom.servoGrommetPoint[1], geom.servoGrommetPoint[2])],
      ],
      colours: servoRibbonColours(spec, kinetic.servoHeaderPartId),
    },
  ];

  // Swept keepout box covering the twin gantry arms across [-swingAngleDeg .. 0]
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let deg = -geom.swingAngleDeg; deg <= 0; deg += 5) {
    const pose = evaluateRocketPadPose(kinetic, geom, (deg * Math.PI) / 180, true);
    for (const body of pose.movingBodies) {
      for (const poly of body.paths) {
        for (const pt of poly) {
          if (pt[0] < x0) x0 = pt[0];
          if (pt[0] > x1) x1 = pt[0];
          if (pt[1] < y0) y0 = pt[1];
          if (pt[1] > y1) y1 = pt[1];
          if (pt[2] < z0) z0 = pt[2];
          if (pt[2] > z1) z1 = pt[2];
        }
      }
    }
  }
  const sweptBox: SweptKeepoutBox = [
    r3(x0 - 2.0),
    r3(x1 + 2.0),
    r3(y0 - 2.0),
    r3(y1 + 2.0),
    r3(Math.max(geom.servoHornZ - 1.0, z0 - 2.0)),
    r3(z1 + 2.0),
  ];

  const extraTargets: PanelSupportTarget[] = [];
  for (const part of spec.parts) {
    if (part.type === 'led') {
      extraTargets.push({ id: part.id, dx: 0, dy: 2.8, dz: 3.0, style: 'vleg-back' });
    } else if (part.type === 'resistor') {
      extraTargets.push({ id: part.id, dx: 0, dy: -2.2, dz: 1.5, style: 'vleg-front' });
    } else if (part.id === 'sw_pwr') {
      extraTargets.push({ id: part.id, dx: 0, dy: -6.35, dz: 3.5, style: 'tripod-front' });
    } else if (part.id === 'ptc_pwr') {
      extraTargets.push({ id: part.id, dx: 0, dy: 2.2, dz: 14.0, style: 'vleg-back' });
    }
  }
  const panelStand = buildTenMmPanelStand(spec, 'rocket', extraTargets);

  const stationaryStructures: KineticWireGroup[] = [
    {
      id: 'rocket-hull-and-pad',
      label: 'Stationary tapered brass rocket, delta fins, and circular launch pad',
      netName: kinetic.groundNetName,
      wireDiameterMm: ROCKET_WIRE_DIA_MM,
      material: 'brass',
      paths: rocketPad.paths,
      joints: rocketPad.joints,
    },
    {
      id: 'rocket-service-tower',
      label: 'Lattice service tower, servo mount cradle, and shaft guide bearings',
      netName: kinetic.groundNetName,
      wireDiameterMm: ROCKET_WIRE_DIA_MM,
      material: 'brass',
      paths: serviceTower.paths,
      joints: serviceTower.joints,
    },
    ...(panelStand ? [panelStand] : []),
  ];

  return {
    kind: 'rocket-pad',
    title: spec.title ?? 'Rocket Launch Pad',
    summary:
      `Rocket launch pad (${Math.round(geom.rocketHeightMm)} mm tapered wire rocket, ${Math.round(geom.towerTopZ)} mm lattice service tower, 1.0 mm brass): ` +
      `${ROCKET_DOES_NOT_FLY_NOTE} Press the start button for a 3-LED countdown, then the Adafruit #1143 micro servo swings both umbilical arms ${geom.swingAngleDeg} deg clear ` +
      `(${drive.torqueReserveRatio.toFixed(1)}x torque reserve) and lights 3 warm engine LEDs under the nozzle. Needs a 5 V >= 1.0 A USB-C supply.`,
    safetyNotes: [
      'Static launch-pad display: the rocket stays fixed to the pad and does not fly; only the service-tower umbilical arms swing away and the countdown and warm engine LEDs light.',
      ...(servoUndervoltageNote
        ? [servoUndervoltageNote]
        : [`Requires a 5 V >= 1.0 A USB-C power supply for the Adafruit #1143 micro servo (${(drive.stallCurrentAmps * 1000).toFixed(0)} mA peak stall with raised 1.2 ohm 2 W ballast).`]),
    ],
    drive,
    stationaryStructures,
    bearings,
    intentionalContacts,
    softWires,
    sweptBoxes: [sweptBox],
    restPose,
  };
}

export type RocketPadBuildOptions = {
  rocketHeightMm?: number;
  towerHeightMm?: number;
  swingAngleDeg?: number;
  powerSource?: KineticPowerSource;
};

export function makeRocketPadSpec(opts: RocketPadBuildOptions = {}): Spec {
  const rocketHeightMm = Math.max(90, Math.min(150, Math.round(opts.rocketHeightMm ?? ROCKET_DEFAULT_HEIGHT_MM)));
  const towerHeightMm = Math.max(104, Math.min(168, Math.round(opts.towerHeightMm ?? ROCKET_DEFAULT_TOWER_MM)));
  const swingAngleDeg = Math.max(40, Math.min(70, Math.round(opts.swingAngleDeg ?? ROCKET_DEFAULT_SWING_DEG)));
  const powerSource: KineticPowerSource = opts.powerSource ?? 'cell-18650';
  const isCell = powerSource === 'cell-18650';
  const rLed = ledResistorFor('red', 'usb-5v'); // 5.2 V PowerBoost or 5 V USB-C (3.7 V alone is too low for 4.8-6.0 V servo!)

  const rcx = 36.0;
  const rcy = 14.0;
  const tx = -32.0;
  const ty = 14.0;
  const sx = -9.0;
  const sy = -4.0;

  const panelY = -74.0;
  const resBackY = -48.0;
  const resFrontY = -94.0;
  const ledFrontY = -108.0;

  const powerParts: SpecPart[] = isCell
    ? [
        kineticPart(
          'bat1',
          'cell18650-tabs',
          [-46, r3(ledFrontY - 26), r3(FLOOR_Z_MM + 9.15)],
          [0, 0, 360],
          '18650 cell with factory solder tabs (3.7 V, 2500 mAh, 43.8-46 g)',
        ),
        kineticPart('fuse_cell', 'kc-fuseholder-tr5-littel', [-82, r3(panelY - 28), -4], [0, 0, 360], 'Fast 500 mA TR5 fuse at + tab'),
        kineticPart('chg1', 'af-2465-powerboost-1000c', [-68, panelY, -4], [0, 0, 360], 'PowerBoost 1000C (boosts 3.7 V cell to 5.2 V for 4.8-6.0 V servo)'),
        kineticPart('ptc_pwr', 'kc-ptc-0zre0055ff', [-56, r3(panelY - 24), -4], [0, 0, 360], '550 mA PTC polyfuse'),
        kineticPart('sw_pwr', 'sf-sw-slide-spdt', [-40, r3(panelY - 24), -2], [0, 0, 90], 'Power slide switch'),
      ]
    : [
        kineticPart('usb1', 'af-4090-usbc-breakout', [-66, panelY, 0], [0, 0, 360], 'USB-C 5V 1A in'),
      ];

  const parts: SpecPart[] = [
    kineticPart('s1', 'af-1143-micro-servo', [sx, sy, 2], [0, 0, 0], 'Adafruit 1143 micro servo (4.8-6.0 V)'),
    ...powerParts,
    kineticPart('r_lim', BALLAST_RESISTOR_2W.partType, [-36, panelY, 8], [0, 0, 360], '1.2 ohm 2W servo limit (hot on stall)'),
    kineticPart('u1', 'pico', [0, panelY, 0], [0, 0, 90], isCell ? 'Raspberry Pi Pico (VSYS 1.8-5.5 V)' : 'Raspberry Pi Pico'),
    kineticPart('r_sig', 'resistor', [-12, resBackY, 2], [0, 0, 90], '330 ohm servo PWM'),
    kineticPart('j_servo', 'kc-1x03-p2-54mm-vertical', [-12, -28, 0], [0, 0, 360], 'Servo 3-pin header'),
    // Start button on front-left of control panel (tested at 10 N push!)
    kineticPart('btn_start', 'kc-sw-push-6mm', [-18, resFrontY, 0], [0, 0, 360], 'Launch start button'),
    // 3 Countdown LEDs along front edge: T-3 red, T-2 yellow, T-1 green
    kineticPart('r_cd1', 'resistor', [2, resFrontY, 2], [0, 0, 90], `${rLed} ohm T-3 red`),
    kineticPart('led_cd1', 'led', [2, ledFrontY, 0], [0, 0, 360], 'LED red countdown T-3'),
    kineticPart('r_cd2', 'resistor', [14, resFrontY, 2], [0, 0, 90], `${rLed} ohm T-2 yellow`),
    kineticPart('led_cd2', 'led', [16, ledFrontY, 0], [0, 0, 360], 'LED yellow countdown T-2'),
    kineticPart('r_cd3', 'resistor', [26, resFrontY, 2], [0, 0, 90], `${rLed} ohm T-1 green`),
    kineticPart('led_cd3', 'led', [30, ledFrontY, 0], [0, 0, 360], 'LED green countdown T-1'),
    // 3 Warm Engine LEDs directly under the rocket nozzle (orange, yellow, red)
    kineticPart('r_eng1', 'resistor', [12, resBackY, 2], [0, 0, 90], `${rLed} ohm engine orange`),
    kineticPart('led_eng1', 'led', [r3(rcx - 9.0), r3(rcy - 4.0), 0], [0, 0, 360], 'LED orange engine plume'),
    kineticPart('r_eng2', 'resistor', [24, resBackY, 2], [0, 0, 90], `${rLed} ohm engine yellow`),
    kineticPart('led_eng2', 'led', [r3(rcx), r3(rcy - 9.5), 0], [0, 0, 360], 'LED yellow engine plume'),
    kineticPart('r_eng3', 'resistor', [36, resBackY, 2], [0, 0, 90], `${rLed} ohm engine red`),
    kineticPart('led_eng3', 'led', [r3(rcx + 9.0), r3(rcy - 4.0), 0], [0, 0, 360], 'LED red engine core'),
  ];

  const powerNets: SpecNet[] = isCell
    ? [
        { name: 'vbat_raw', insulated: true, pins: [['bat1', '+'], ['fuse_cell', '1']] },
        { name: 'vbat_fused', insulated: true, pins: [['fuse_cell', '2'], ['chg1', 'BAT']] },
        { name: 'v5_boost', insulated: true, pins: [['chg1', '5V'], ['ptc_pwr', '1']] },
        { name: 'v5_ptc', insulated: true, pins: [['ptc_pwr', '2'], ['sw_pwr', '1']] },
        { name: 'vbus_in', insulated: true, pins: [['sw_pwr', '2'], ['r_lim', '1']] },
        { name: 'v5_lim', insulated: true, pins: [['r_lim', '2'], ['u1', 'VSYS'], ['j_servo', '2']] },
      ]
    : [
        { name: 'vbus_in', insulated: true, pins: [['usb1', 'VBUS'], ['r_lim', '1']] },
        { name: 'v5_lim', insulated: true, pins: [['r_lim', '2'], ['u1', 'VBUS'], ['j_servo', '2']] },
      ];

  const nets: SpecNet[] = [
    ...powerNets,
    { name: 'pwm_raw', pins: [['u1', 'GP26'], ['r_sig', 'Pin 0']] },
    { name: 'servo_pwm', pins: [['r_sig', 'Pin 1'], ['j_servo', '3']] },
    { name: 'btn_sig', pins: [['u1', 'GP2'], ['btn_start', '1']] },
    { name: 'gp_cd1', pins: [['u1', 'GP8'], ['r_cd1', 'Pin 0']] },
    { name: 'n_cd1', pins: [['r_cd1', 'Pin 1'], ['led_cd1', 'anode']] },
    { name: 'gp_cd2', pins: [['u1', 'GP11'], ['r_cd2', 'Pin 0']] },
    { name: 'n_cd2', pins: [['r_cd2', 'Pin 1'], ['led_cd2', 'anode']] },
    { name: 'gp_cd3', pins: [['u1', 'GP14'], ['r_cd3', 'Pin 0']] },
    { name: 'n_cd3', pins: [['r_cd3', 'Pin 1'], ['led_cd3', 'anode']] },
    { name: 'gp_eng1', pins: [['u1', 'GP21'], ['r_eng1', 'Pin 0']] },
    { name: 'n_eng1', pins: [['r_eng1', 'Pin 1'], ['led_eng1', 'anode']] },
    { name: 'gp_eng2', pins: [['u1', 'GP19'], ['r_eng2', 'Pin 0']] },
    { name: 'n_eng2', pins: [['r_eng2', 'Pin 1'], ['led_eng2', 'anode']] },
    { name: 'gp_eng3', pins: [['u1', 'GP17'], ['r_eng3', 'Pin 0']] },
    { name: 'n_eng3', pins: [['r_eng3', 'Pin 1'], ['led_eng3', 'anode']] },
    {
      name: 'gnd',
      pins: [
        ...(isCell ? ([['bat1', '-'], ['chg1', 'GND']] as [string, string][]) : ([['usb1', 'GND']] as [string, string][])),
        ['u1', 'GND3'],
        ['u1', 'GND7'],
        ['j_servo', '1'],
        ['btn_start', '2'],
        ['led_cd1', 'cathode'],
        ['led_cd2', 'cathode'],
        ['led_cd3', 'cathode'],
        ['led_eng1', 'cathode'],
        ['led_eng2', 'cathode'],
        ['led_eng3', 'cathode'],
      ],
    },
  ];

  const kinetic: RocketPadKineticSpec = {
    kind: 'rocket-pad',
    powerSource,
    motorPartId: 's1',
    servoHeaderPartId: 'j_servo',
    startButtonPartId: 'btn_start',
    rocketHeightMm,
    towerHeightMm,
    swingAngleDeg,
    countdownLedPartIds: ['led_cd1', 'led_cd2', 'led_cd3'],
    engineLedPartIds: ['led_eng1', 'led_eng2', 'led_eng3'],
    groundNetName: 'gnd',
    rocketCenterXY: [rcx, rcy],
    towerCenterXY: [tx, ty],
  };

  const library = makeKineticLibraryMark(parts);
  return {
    title: `Rocket Launch Pad (${rocketHeightMm} mm, static display — does not fly)`,
    defaults: { wire_dia_mm: ROCKET_WIRE_DIA_MM, lead_len_mm: 5.0 },
    config: { placed: true, style: 'minimal' },
    ...(library ? { library } : {}),
    parts,
    nets,
    kinetic,
  };
}

// Printed-guide hook: units, motion arrow and bench checks come from the real tower, gantry arms and servo above.
registerKineticGuideHook('rocket-pad', {
  unitFor(sourceId, _scope, _idx, kind) {
    if (sourceId === 'rocket-panel-stand') return { unitId: 'rocket-stand', unitName: 'Control stand legs', stage: 'frame' };
    if (kind === 'wound-eye') return { unitId: 'rocket-bearings', unitName: 'Tower guide bearings and horn collar — test by hand', stage: 'bearing' };
    if (sourceId === 'rocket-service-tower') return { unitId: 'rocket-tower', unitName: 'Lattice service tower, servo cradle and guide bearings', stage: 'frame' };
    if (sourceId === 'rocket-hull-and-pad') return { unitId: 'rocket-hull', unitName: 'Rocket hull, fins and launch pad', stage: 'frame' };
    return { unitId: 'rocket-arms', unitName: 'Gantry arms and vertical torque shaft', stage: 'moving' };
  },
  unitOrder() {
    return [
      { id: 'rocket-hull', name: 'Rocket hull, fins and launch pad', stage: 'frame', intro: 'Roll the five hull rings and the two pad rings on formers, solder the six curved ribs and the rounded nose loop between them, then bend the four swept delta fins down to the splayed pad feet flat on the 1:1 template.' },
      { id: 'rocket-tower', name: 'Lattice service tower, servo cradle and guide bearings', stage: 'frame', intro: 'Solder the 4 corner posts with horizontal girts and one diagonal brace per side flat on paper, add the pyramidal crown, wind both 2-turn shaft guide eyes on their drill bit and tuck the servo in its U-arch cradle.' },
      { id: 'rocket-arms', name: 'Gantry arms and vertical torque shaft', stage: 'moving', intro: 'Solder both U-frame gantry arms with their zig-zag lattice flat on the 1:1 template, wind the 2-turn horn collar, then solder the horn and the vertical torque shaft up through the upper stay of both arms.' },
      { id: 'rocket-stand', name: 'Control stand legs', stage: 'frame', intro: 'Bend each stand leg on its drilling template and solder the Pico, header, resistors, LEDs and start button onto their grips.' },
      { id: 'rocket-bearings', name: 'Tower guide bearings and horn collar — test by hand', stage: 'bearing', intro: 'Slide the torque shaft down through the upper and lower guide eyes on the tower, seat the 2-turn horn collar on the servo spline, and swing the arms by hand — they must turn freely with no rubbing.' },
    ];
  },
  arrows(kinetic) {
    const arms = kinetic.restPose.movingBodies.find(b => b.id === 'rocket-gantry-arms');
    return arms
      ? [{ kind: 'spin', label: 'Gantry arms swing clear of the rocket', origin: arms.axisOrigin, axis: arms.axisDirection, radiusMm: 30, unitIds: ['rocket-arms', 'drive'] }]
      : [];
  },
  extraFirstRun() {
    return [
      'Swing the gantry arms by hand from docked to fully open and back: the shaft must turn in both tower guide eyes with no side play and the arm tips must clear the hull by at least 3 mm the whole way.',
      'Press the start button: the three countdown LEDs light in turn, then the servo swings the arms clear and the three engine LEDs light under the nozzle.',
    ];
  },
  extraTroubleshooting() {
    return [
      { symptom: 'Gantry arms bind or judder when swinging', fix: 'Switch off, ream both tower guide eyes with the drill bit, and check the torque shaft is straight and turns freely by hand.' },
      { symptom: 'Servo buzzes and the arms do not move', fix: 'Check the 3-wire servo cable sits on header pins 1 ground, 2 plus, 3 signal and the supply is 5 V 1 A; one 18650 cell without its boost board is too low for this servo.' },
      { symptom: 'Arms rest against the rocket hull at power off', fix: 'Lift the horn collar off the servo spline and turn it one spline so the docked arms sit 5 mm off the hull.' },
    ];
  },
});
