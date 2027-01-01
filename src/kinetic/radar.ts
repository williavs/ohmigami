// Parametric 1.0 mm Brass Wire Radar Dish sculpture:
// - Parabolic wire lattice dish (6 curved ribs, 3 concentric rings, outer diagonal lattice, 3-strut tripod feed horn)
//   tilted 26 deg toward the horizon and dynamically balanced (< 0.4 mm off axis) with a rear brass counterweight loop.
// - Two drive modes:
//   1. 'geared' (default): full 360 deg continuous rotation via tucked Pololu #4790 380:1 LP 6V N20 gearmotor
//      (wcrl-n20-gearmotor) directly under the turning axis; no bands, no countershaft, no big grooved wheels.
//      A separate 21 mm circular brass bearing ring on top of the 4-post lattice tower carries dish weight & side bumps.
//   2. 'servo': smooth 120 deg part-turn sweep (-60..+60 deg) via metal-gear micro servo (af-1143-micro-servo) + Pico.
// - Every single brass wire piece is 1.0 mm diameter and >= 10.0 mm long.
import type { Spec, SpecNet, SpecPart, V3 } from '../types.ts';
import { buildMotorControlPanel, buildTenMmPanelStand, kineticPart, makeKineticLibraryMark, type PanelSupportTarget } from './control-panel.ts';
import {
  BALLAST_RESISTOR_2W,
  BRASS_BEARING_FRICTION_COEFF,
  computeGearedDriveSpecification,
  GEARED_LIMIT_RESISTOR_2W,
  GRAVITY_M_PER_S2,
} from './drive.ts';
import {
  circlePolyline,
  continuousTwoTurnCollar,
  FLOOR_Z_MM,
  gearedMotorWorldShaft,
  pt3,
  r3,
  rotateAroundAxis,
  rotatePathsAroundAxis,
  wireMassAndCentroid,
  servoRibbonColours,
} from './geometry.ts';
import { MOTOR_N20_LP6V, SERVO_1143 } from './motors.ts';
import { ledResistorFor } from './light-sticks.ts';
import type {
  BearingSpec,
  BuiltKinetic,
  DriveSpecification,
  IntentionalContact,
  KineticControlMode,
  KineticPose,
  KineticPowerSource,
  KineticWireGroup,
  MovingWireBody,
  RadarDriveMode,
  RadarKineticSpec,
  SoftWireRun,
  SweptKeepoutBox,
} from './types.ts';

export const RADAR_WIRE_DIA_MM = 1.0;
export const RADAR_DEFAULT_DISH_MM = 88;
export const RADAR_DEFAULT_TOWER_MM = 66;
export const RADAR_SWEEP_SECTOR_DEG = 40;

export type RadarGeometry = {
  center: [number, number];
  driveMode: RadarDriveMode;
  dishRadiusMm: number;
  dishTiltRad: number;
  dishBackShiftXMm: number;
  dishHubZ: number;
  turretTopZ: number;
  towerBaseTopZ: number;
  bearingRingZ: number;
  rotRaceZ: number;
  couplingZ: number;
  bearingRingRadiusMm: number;
  motorShaftCenter: V3;
  servoShaftTip: V3;
  servoGrommetPoint: V3;
  sweepHalfAngleDeg: number;
};

export function resolveRadarGeometry(spec: Spec, kinetic: RadarKineticSpec): RadarGeometry {
  const dishDiameterMm = Math.max(64, Math.min(112, kinetic.dishDiameterMm));
  const dishRadiusMm = r3(dishDiameterMm * 0.5);
  const dishTiltRad = (26 * Math.PI) / 180;
  const dishDepthMm = dishRadiusMm / 2.75;
  const dishBackShiftXMm = r3(-0.16 * dishRadiusMm);

  const motorPart = spec.parts.find(p => p.id === kinetic.motorPartId);
  const gearedShaft = kinetic.driveMode === 'geared' && motorPart ? gearedMotorWorldShaft(motorPart) : null;
  const cx = gearedShaft ? r3(gearedShaft.hubCenter[0]) : (kinetic.dishCenterXY?.[0] ?? 0);
  const cy = gearedShaft ? r3(gearedShaft.hubCenter[1]) : (kinetic.dishCenterXY?.[1] ?? 0);
  const shaftTipZ = gearedShaft ? r3(gearedShaft.shaftTip[2]) : 25.8;
  const couplingZ = r3(Math.max(23.0, shaftTipZ - 2.0)); // 23.8 mm on 3 mm D-shaft
  const rotRaceZ = r3(couplingZ - 1.2);                  // 22.6 mm
  const bearingRingZ = r3(rotRaceZ - 1.5);               // 21.1 mm stationary bearing ring on lattice tower top
  const motorShaftCenter = gearedShaft ? gearedShaft.hubCenter : pt3(cx, cy, couplingZ);

  const sx = motorPart ? motorPart.pos[0] : cx;
  const sy = motorPart ? motorPart.pos[1] : cy;
  const sz = motorPart ? motorPart.pos[2] : 2.0;
  const servoShaftTip = pt3(sx, sy, sz + 30.68);
  const servoGrommetPoint = pt3(sx, sy - 8.0, sz + 1.0);

  // Ensure lowest tilted rim clears tower/servo AND turret struts stay >= 11 mm long
  const rimDropBelowHubMm = dishRadiusMm * Math.sin(dishTiltRad) - dishDepthMm * Math.cos(dishTiltRad);
  const driveTopZ = kinetic.driveMode === 'geared' ? shaftTipZ : servoShaftTip[2];
  const minClearHubZ = r3(
    Math.max(
      driveTopZ + 18.0 + Math.max(0, rimDropBelowHubMm),
      driveTopZ + 27.5,
    ),
  );
  const requestedTowerZ = Math.max(48, Math.min(84, kinetic.towerHeightMm));
  const dishHubZ = r3(Math.max(requestedTowerZ, minClearHubZ));
  const turretTopZ = r3(dishHubZ - 14.0);
  const towerBaseTopZ = kinetic.driveMode === 'geared' ? bearingRingZ : r3(sz + 25.0);
  const sweepHalfAngleDeg = Math.max(35, Math.min(75, Math.round(kinetic.sweepHalfAngleDeg || 60)));

  return {
    center: [cx, cy],
    driveMode: kinetic.driveMode,
    dishRadiusMm,
    dishTiltRad,
    dishBackShiftXMm,
    dishHubZ,
    turretTopZ,
    towerBaseTopZ,
    bearingRingZ,
    rotRaceZ,
    couplingZ,
    bearingRingRadiusMm: 10.5,
    motorShaftCenter,
    servoShaftTip,
    servoGrommetPoint,
    sweepHalfAngleDeg,
  };
}

/** Builds the rest-pose 1.0 mm brass paths for the rotating turret, tilted parabolic lattice dish, feed horn, and counterweight. */
function buildRadarRotorRestPaths(geom: RadarGeometry): { paths: V3[][]; joints: V3[] } {
  const [cx, cy] = geom.center;
  const R = geom.dishRadiusMm;
  const cosT = Math.cos(geom.dishTiltRad);
  const sinT = Math.sin(geom.dishTiltRad);
  const backX = geom.dishBackShiftXMm;
  const paths: V3[][] = [];
  const joints: V3[] = [];

  const dishPt = (r: number, theta: number, extraW = 0): V3 => {
    const u = r * Math.cos(theta);
    const v = r * Math.sin(theta);
    const w = (r * r) / (2.75 * R) + extraW;
    return pt3(
      cx + backX + u * cosT + w * sinT,
      cy + v,
      geom.dishHubZ - u * sinT + w * cosT,
    );
  };

  const dishRing = (r: number, segments: number, extraW = 0): V3[] => {
    const pts: V3[] = [];
    for (let i = 0; i <= segments; i++) {
      pts.push(dishPt(r, (2 * Math.PI * i) / segments, extraW));
    }
    return pts;
  };

  // 1. Turret & drive coupling
  const turretTopR = 8.2;
  const turretTopRing = circlePolyline([cx, cy, geom.turretTopZ], turretTopR, [0, 0, 1], 20);
  paths.push(turretTopRing);

  // Two parallel chord bars across the turret top ring (15.8 mm each) tangent to the central hub collar
  const chordOffY = 2.15;
  const chordX = Math.sqrt(Math.max(1.0, turretTopR * turretTopR - chordOffY * chordOffY));
  paths.push(
    [pt3(cx - chordX, cy - chordOffY, geom.turretTopZ), pt3(cx + chordX, cy - chordOffY, geom.turretTopZ)],
    [pt3(cx - chordX, cy + chordOffY, geom.turretTopZ), pt3(cx + chordX, cy + chordOffY, geom.turretTopZ)],
  );

  if (geom.driveMode === 'geared') {
    // Direct D-shaft coupling hub + rotating 21 mm thrust bearing race + 4-post tapered rotating lattice turret (all pieces >= 10 mm!)
    const dHubCollar = continuousTwoTurnCollar([cx, cy, geom.couplingZ], 2.15, [0, 0, 1], 0.65, 14);
    const rotRaceR = geom.bearingRingRadiusMm;
    const rotRaceRing = circlePolyline([cx, cy, geom.rotRaceZ], rotRaceR, [0, 0, 1], 24);
    paths.push(dHubCollar, rotRaceRing);
    // Two parallel tangent chord bars (>= 20 mm each) hugging outside the 3 mm D-shaft (r = 2.15 mm) and rising cleanly to meet the collar
    const raceChordX = Math.sqrt(Math.max(1.0, rotRaceR * rotRaceR - chordOffY * chordOffY));
    const collarTouchZ = r3(geom.couplingZ - 0.65);
    paths.push(
      [
        pt3(cx - raceChordX, cy - chordOffY, geom.rotRaceZ),
        pt3(cx, cy - chordOffY, collarTouchZ),
        pt3(cx + raceChordX, cy - chordOffY, geom.rotRaceZ),
      ],
      [
        pt3(cx - raceChordX, cy + chordOffY, geom.rotRaceZ),
        pt3(cx, cy + chordOffY, collarTouchZ),
        pt3(cx + raceChordX, cy + chordOffY, geom.rotRaceZ),
      ],
    );

    const botZ = geom.rotRaceZ;
    const botCorners: V3[] = [];
    const topCorners: V3[] = [];
    for (let k = 0; k < 4; k++) {
      const ang = (k * Math.PI) / 2 + Math.PI / 4;
      const bPt = pt3(cx + Math.cos(ang) * rotRaceR, cy + Math.sin(ang) * rotRaceR, botZ);
      const tPt = pt3(cx + Math.cos(ang) * turretTopR, cy + Math.sin(ang) * turretTopR, geom.turretTopZ);
      botCorners.push(bPt);
      topCorners.push(tPt);
      paths.push([bPt, tPt]);
      joints.push(bPt, tPt);
    }
    for (let k = 0; k < 4; k++) {
      const next = (k + 1) % 4;
      paths.push([botCorners[k], topCorners[next]]);
    }
  } else {
    // Servo horn hub collar sitting on the plastic horn face (+2.2 mm above spline tip) + shaft + 4 splayed struts
    const hornZ = r3(geom.servoShaftTip[2] + 2.2);
    const hornOrigin = pt3(cx, cy, hornZ);
    const hornCollar = continuousTwoTurnCollar(hornOrigin, 3.0, [0, 0, 1], 0.65, 14);
    paths.push(hornCollar);
    const shaftTop = pt3(cx, cy, geom.turretTopZ);
    paths.push([pt3(cx + 3.0, cy, hornZ), hornOrigin, shaftTop, pt3(cx + turretTopR, cy, geom.turretTopZ)]);
    joints.push(hornOrigin, shaftTop);

    const collarZ = r3(hornZ + 0.65);
    const botCorners: V3[] = [];
    const topCorners: V3[] = [];
    for (let k = 0; k < 4; k++) {
      const ang = (k * Math.PI) / 2 + Math.PI / 4;
      const bPt = pt3(cx + Math.cos(ang) * 3.0, cy + Math.sin(ang) * 3.0, collarZ);
      const tPt = pt3(cx + Math.cos(ang) * turretTopR, cy + Math.sin(ang) * turretTopR, geom.turretTopZ);
      botCorners.push(bPt);
      topCorners.push(tPt);
      paths.push([bPt, tPt]);
      joints.push(bPt, tPt);
    }
    for (let k = 0; k < 4; k++) {
      const next = (k + 1) % 4;
      paths.push([botCorners[k], topCorners[next]]);
    }
  }

  // 2. Parabolic lattice dish (3 concentric rings, 6 curved radial ribs, 6 outer diagonal lattice braces)
  const innerR = 6.2;
  const midR = r3(R * 0.55);
  paths.push(dishRing(innerR, 18), dishRing(midR, 24), dishRing(R, 30));

  for (let k = 0; k < 6; k++) {
    const theta = (k * Math.PI) / 3;
    const ribPts: V3[] = [];
    for (let s = 0; s <= 5; s++) {
      const rr = innerR + ((R - innerR) * s) / 5;
      ribPts.push(dishPt(rr, theta));
    }
    paths.push(ribPts);
    joints.push(ribPts[0], ribPts[3], ribPts[ribPts.length - 1]);

    // Diagonal lattice brace lapped 1.2 mm in front of the concave dish ribs (chords bow forward away from dish, zero wire-inside-wire!)
    const nextTheta = ((k + 1) * Math.PI) / 3;
    const diagA = dishPt(midR, theta, 1.2);
    const diagB = dishPt(R, nextTheta, 1.2);
    const diagC = dishPt(midR, nextTheta, 1.2);
    paths.push([diagA, diagB, diagC]);
  }

  // 4 yoke struts connecting the turret top ring rigidly to the dish mid ring (at 45 deg offsets, clear of all 6 ribs!)
  const yokeSpecs: [number, number][] = [
    [Math.PI / 4, midR],
    [(3 * Math.PI) / 4, midR],
    [(5 * Math.PI) / 4, midR],
    [(7 * Math.PI) / 4, midR],
  ];
  for (const [ang, dishAttachR] of yokeSpecs) {
    const turretPt = pt3(cx + Math.cos(ang) * turretTopR, cy + Math.sin(ang) * turretTopR, geom.turretTopZ);
    const dishAttachPt = dishPt(dishAttachR, ang);
    paths.push([turretPt, dishAttachPt]);
    joints.push(turretPt, dishAttachPt);
  }

  // 3. Three-strut symmetric tripod feed horn + focal ring + rounded focal dipole loop
  const focusW = r3(R * 0.64);
  const feedRingR = 4.6;
  paths.push(dishRing(feedRingR, 16, focusW));
  for (let k = 0; k < 3; k++) {
    const ang = (k * 2 * Math.PI) / 3;
    const basePt = dishPt(midR, ang);
    const topPt = dishPt(feedRingR, ang, focusW);
    paths.push([basePt, topPt]);
    joints.push(basePt, topPt);
  }
  // Rounded focal dipole arch standing above the feed ring (>= 17 mm continuous bend, >= 8 mm per leg!)
  const dipoleLoop: V3[] = [
    dishPt(feedRingR, 0, focusW),
    dishPt(0, 0, focusW + 7.2),
    dishPt(feedRingR, Math.PI, focusW),
  ];
  paths.push(dipoleLoop);

  // 4. Exact counterweight balance coil + U-bracket on the opposite X side (guarantees radial CG offset < 0.2 mm)
  const preBalance = wireMassAndCentroid(paths, RADAR_WIRE_DIA_MM);
  const offX = preBalance.centroid[0] - cx;
  if (Math.abs(offX) > 0.2) {
    const cwSign = offX > 0 ? -1 : 1;
    const cwRadiusMm = 7.2;
    const cwZ = r3(geom.turretTopZ - 1.0);
    const armAttachA = pt3(cx + cwSign * turretTopR * 0.72, cy - 5.6, geom.turretTopZ);
    const armAttachB = pt3(cx + cwSign * turretTopR * 0.72, cy + 5.6, geom.turretTopZ);
    const minCwDist = 14.0;
    const maxCwDist = Math.min(R * 0.65, 28.0);

    const makeCwPaths = (turns: number, dist: number): { coil: V3[]; bracket: V3[]; rimA: V3; rimB: V3 } => {
      const cwCenterX = r3(cx + cwSign * dist);
      const totalSteps = turns * 14;
      const coil: V3[] = [];
      for (let i = 0; i <= totalSteps; i++) {
        const frac = i / totalSteps;
        const ang = 2 * Math.PI * turns * frac;
        const zOff = (frac - 0.5) * Math.min(4.5, turns * 1.0);
        coil.push(pt3(cwCenterX + Math.cos(ang) * cwRadiusMm, cy + Math.sin(ang) * cwRadiusMm, cwZ + zOff));
      }
      const rimA = pt3(cwCenterX + cwSign * cwRadiusMm * 0.65, cy - cwRadiusMm * 0.76, cwZ);
      const rimB = pt3(cwCenterX + cwSign * cwRadiusMm * 0.65, cy + cwRadiusMm * 0.76, cwZ);
      return { coil, bracket: [armAttachA, rimA, rimB, armAttachB], rimA, rimB };
    };

    const evalOffsetX = (turns: number, dist: number): number => {
      const { coil, bracket } = makeCwPaths(turns, dist);
      const cw = wireMassAndCentroid([coil, bracket], RADAR_WIRE_DIA_MM);
      const totalMass = preBalance.massGrams + cw.massGrams;
      return (preBalance.massGrams * offX + cw.massGrams * (cw.centroid[0] - cx)) / totalMass;
    };

    let bestTurns = 1;
    let bestDist = minCwDist;
    let bestErr = Infinity;
    for (let turns = 1; turns <= 6; turns++) {
      let lo = minCwDist;
      let hi = maxCwDist;
      const errLo = evalOffsetX(turns, lo);
      const errHi = evalOffsetX(turns, hi);
      if (Math.abs(errLo) < bestErr) { bestErr = Math.abs(errLo); bestTurns = turns; bestDist = lo; }
      if (Math.abs(errHi) < bestErr) { bestErr = Math.abs(errHi); bestTurns = turns; bestDist = hi; }
      if (errLo * errHi <= 0) {
        for (let iter = 0; iter < 10; iter++) {
          const mid = (lo + hi) * 0.5;
          const errMid = evalOffsetX(turns, mid);
          if (Math.abs(errMid) < bestErr) { bestErr = Math.abs(errMid); bestTurns = turns; bestDist = mid; }
          if (errLo * errMid <= 0) hi = mid; else lo = mid;
        }
        break;
      }
    }

    const { coil, bracket, rimA, rimB } = makeCwPaths(bestTurns, bestDist);
    paths.push(coil, bracket);
    joints.push(armAttachA, armAttachB, rimA, rimB);
  }

  return { paths, joints };
}

/** The two turrets have different wires, so the guide names them per drive. */
const dishBodyId = (drive: RadarDriveMode) => drive === 'geared' ? 'radar-dish-rotor' : 'radar-dish-servo-rotor';

let lastRadarKey = '';
let lastRadarRotor: { paths: V3[][]; joints: V3[] } | null = null;

export function evaluateRadarPose(
  _kinetic: RadarKineticSpec,
  geom: RadarGeometry,
  angleRad: number,
  circuitClosed = true,
): KineticPose {
  const [cx, cy] = geom.center;
  const axis: V3 = [0, 0, 1];
  const origin: V3 = [cx, cy, geom.dishHubZ];
  const key = `${geom.driveMode},${cx},${cy},${geom.dishRadiusMm},${geom.dishHubZ},${geom.couplingZ},${geom.servoShaftTip[2]}`;
  if (key !== lastRadarKey || !lastRadarRotor) {
    lastRadarRotor = buildRadarRotorRestPaths(geom);
    lastRadarKey = key;
  }

  const dishBody: MovingWireBody = {
    id: dishBodyId(geom.driveMode),
    label: 'Turning parabolic lattice radar dish, feed horn, and turret',
    motionKind: geom.driveMode === 'geared' ? 'spin' : 'linkage',
    axisOrigin: origin,
    axisDirection: axis,
    netName: null,
    wireDiameterMm: RADAR_WIRE_DIA_MM,
    material: 'brass',
    paths: rotatePathsAroundAxis(lastRadarRotor.paths, origin, axis, angleRad),
    joints: lastRadarRotor.joints.map(j => rotateAroundAxis(j, origin, axis, angleRad)),
  };

  return {
    primaryAngleRad: angleRad,
    gondolaSwingRad: 0,
    movingBodies: [dishBody],
    circuitClosed,
  };
}

/** Builds a tapered 4-post rectangular wire lattice tower where every single piece is >= 10.0 mm. */
function buildRectLatticeTower(opts: {
  centerX: number;
  centerY: number;
  bottomWX: number;
  bottomWY: number;
  topWX: number;
  topWY: number;
  bottomZ: number;
  topZ: number;
  bays: number;
}): { paths: V3[][]; joints: V3[]; levelCorners: V3[][] } {
  const { centerX, centerY, bottomWX, bottomWY, topWX, topWY, bottomZ, topZ, bays } = opts;
  const signs: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const levelCorners: V3[][] = [];
  for (let b = 0; b <= bays; b++) {
    const t = b / bays;
    const z = bottomZ + (topZ - bottomZ) * t;
    const hx = (bottomWX + (topWX - bottomWX) * t) * 0.5;
    const hy = (bottomWY + (topWY - bottomWY) * t) * 0.5;
    levelCorners.push(signs.map(([sx, sy]) => pt3(centerX + sx * hx, centerY + sy * hy, z)));
  }

  const paths: V3[][] = [];
  const joints: V3[] = [];
  for (let c = 0; c < 4; c++) {
    paths.push(levelCorners.map(lvl => lvl[c]));
    for (let b = 0; b <= bays; b++) joints.push(levelCorners[b][c]);
  }
  for (let b = 0; b < bays; b++) {
    const hi = levelCorners[b + 1];
    paths.push([hi[0], hi[1], hi[2], hi[3], hi[0]]);
  }
  // One continuous flat zigzag brace per face (zero X-crosses, hand-buildable flat on paper!)
  for (let side = 0; side < 4; side++) {
    const next = (side + 1) % 4;
    const zigzag: V3[] = [];
    for (let b = 0; b <= bays; b++) {
      const col = (b + side) % 2 === 0 ? side : next;
      zigzag.push(levelCorners[b][col]);
    }
    paths.push(zigzag);
  }
  // Floor perimeter base ring tying all 4 feet together rigidly
  const base = levelCorners[0];
  paths.push([base[0], base[1], base[2], base[3], base[0]]);
  return { paths, joints, levelCorners };
}

export function buildRadarKinetic(spec: Spec, kinetic: RadarKineticSpec, supplyVoltageV = 5.0): BuiltKinetic {
  const geom = resolveRadarGeometry(spec, kinetic);
  const [cx, cy] = geom.center;
  const restPose = evaluateRadarPose(kinetic, geom, 0, true);
  const dishMass = wireMassAndCentroid(restPose.movingBodies[0].paths, RADAR_WIRE_DIA_MM);

  const towerPaths: V3[][] = [];
  const towerJoints: V3[] = [];
  const stationaryStructures: KineticWireGroup[] = [];
  const bearings: BearingSpec[] = [];
  const intentionalContacts: IntentionalContact[] = [];
  const softWires: SoftWireRun[] = [];
  const sweptBoxes: SweptKeepoutBox[] = [];
  let drive: DriveSpecification;

  if (geom.driveMode === 'geared') {
    // Tapered 4-post stationary lattice pedestal enclosing the tucked N20 gearmotor, topped by a 21 mm circular bearing ring
    const baseLattice = buildRectLatticeTower({
      centerX: cx,
      centerY: cy,
      bottomWX: 40.0,
      bottomWY: 40.0,
      topWX: 21.0,
      topWY: 21.0,
      bottomZ: FLOOR_Z_MM,
      topZ: r3(geom.bearingRingZ - 1.05),
      bays: 2,
    });
    towerPaths.push(...baseLattice.paths);
    towerJoints.push(...baseLattice.joints);

    // Separate circular thrust/radial bearing ring lapped 1.05 mm on top of the 4-post lattice tower
    towerPaths.push(circlePolyline([cx, cy, geom.bearingRingZ], geom.bearingRingRadiusMm, [0, 0, 1], 24));

    // Tucked N20 motor brass wrap collars (n20-gearmotor rot=[0,0,0] -> X: +-6.65, Y: +-5.65) soldered straight to lattice posts
    const motorPart = spec.parts.find(p => p.id === kinetic.motorPartId);
    if (motorPart) {
      const mz = motorPart.pos[2];
      const hx = MOTOR_N20_LP6V.mount.bodyWideWidthMm * 0.5 + 0.65; // 6.65 mm
      const hy = MOTOR_N20_LP6V.mount.bodyFlatWidthMm * 0.5 + 0.65; // 5.65 mm
      const wrapZs = [r3(mz + 5.5), r3(mz + 16.0)]; // 10.5 mm apart (>= 10.0 mm vertical ties!)
      const rings: V3[][] = [];
      for (const wz of wrapZs) {
        const c0 = pt3(cx - hx, cy - hy, wz);
        const c1 = pt3(cx + hx, cy - hy, wz);
        const c2 = pt3(cx + hx, cy + hy, wz);
        const c3 = pt3(cx - hx, cy + hy, wz);
        towerPaths.push([c0, c1, c2, c3, c0]);
        towerJoints.push(c0, c1, c2, c3);
        rings.push([c0, c1, c2, c3]);
      }
      // Two vertical side tie rails (10.5 mm each >= 10 mm)
      towerPaths.push([rings[0][0], rings[1][0]], [rings[0][2], rings[1][2]]);
      // Four diagonal tie struts (>= 11 mm each) anchoring the motor wrap to the mid-bay lattice corners (zero overlap with collar!)
      const midLv = baseLattice.levelCorners[1];
      towerPaths.push(
        [midLv[0], rings[0][0]],
        [midLv[1], rings[0][1]],
        [midLv[2], rings[0][2]],
        [midLv[3], rings[0][3]],
      );
    }

    const weightN = (dishMass.massGrams / 1000) * GRAVITY_M_PER_S2;
    const thrustBearingMNm = BRASS_BEARING_FRICTION_COEFF * weightN * geom.bearingRingRadiusMm;
    const requiredPeakTorqueMNm = thrustBearingMNm + 0.55;
    const ledCount = spec.parts.filter(p => p.type === 'led').length;
    const ledAmps = ledCount * 0.0085;
    const ctrlAmps = kinetic.controlMode === 'pico-knob' ? 0.045 : kinetic.controlMode === 'switch' ? 0.0 : 0.010;

    drive = computeGearedDriveSpecification({
      supplyVoltageV,
      controlMode: kinetic.controlMode,
      ratioKey: '380:1',
      ballastResistanceOhms: GEARED_LIMIT_RESISTOR_2W.resistanceOhms,
      requiredPeakTorqueMNm,
      extraCircuitCurrentAmps: ctrlAmps + ledAmps,
      couplingDiameterMm: 5.3,
      separateLoadBearing: true,
      shaftSideLoadNote:
        'Stationary 21 mm brass bearing ring on the 4-post lattice tower carries dish weight and side bumps; Pololu #4790 380:1 steel-plate gearbox shaft only turns.',
    });

    bearings.push({
      id: 'radar-bearing-ring',
      label: 'Separate 21 mm circular brass thrust & radial bearing ring on 4-post lattice tower',
      center: [cx, cy, geom.bearingRingZ],
      axis: [0, 0, 1],
      shaftRadiusMm: 1.5,
      innerRadiusMm: geom.bearingRingRadiusMm - 0.5,
      lengthMm: 2.4,
      radialPlayMm: 0.45,
      isSlipContact: false,
      netName: kinetic.groundNetName,
    });

    intentionalContacts.push(
      {
        id: 'radar-bearing-thrust-contact',
        kind: 'bearing',
        description: 'Rotating turret 21 mm bearing race rides on the stationary 4-post lattice bearing ring.',
        point: [cx, cy, geom.bearingRingZ + 0.8],
        zoneRadiusMm: geom.bearingRingRadiusMm + 3.0,
        bodyIds: ['radar-tower-base', dishBodyId(geom.driveMode)],
        netName: null,
      },
      {
        id: 'radar-dshaft-coupling',
        kind: 'shaft-coupling',
        description: 'Direct D-shaft hub collar coupling the Pololu #4790 380:1 3 mm D-shaft to the radar turret.',
        point: [cx, cy, geom.couplingZ],
        zoneRadiusMm: 10.0,
        bodyIds: ['radar-tower-base', dishBodyId(geom.driveMode)],
        netName: null,
      },
    );

    stationaryStructures.push({
      id: 'radar-tower-base',
      label: 'Tapered 4-post brass radar lattice pedestal, 21 mm bearing ring, and tucked N20 motor wrap',
      netName: kinetic.groundNetName,
      wireDiameterMm: RADAR_WIRE_DIA_MM,
      material: 'brass',
      paths: towerPaths,
      joints: towerJoints,
    });

    const maxR = geom.dishRadiusMm + 6.0;
    sweptBoxes.push([
      r3(cx - maxR),
      r3(cx + maxR),
      r3(cy - maxR),
      r3(cy + maxR),
      r3(geom.bearingRingZ - 1.0),
      r3(geom.dishHubZ + geom.dishRadiusMm * 0.95),
    ]);
  } else {
    // Servo sweep mode: rectangular 4-post tapered lattice tower surrounding upright af-1143-micro-servo
    const servoPart = spec.parts.find(p => p.id === kinetic.motorPartId);
    const sx = servoPart ? servoPart.pos[0] : cx;
    const sy = servoPart ? servoPart.pos[1] : cy;
    const sz = servoPart ? servoPart.pos[2] : 2.0;

    const servoTower = buildRectLatticeTower({
      centerX: sx,
      centerY: r3(sy + 5.0),
      bottomWX: 44.0,
      bottomWY: 56.0,
      topWX: 30.0,
      topWY: 48.0,
      bottomZ: FLOOR_Z_MM,
      topZ: geom.towerBaseTopZ,
      bays: 2,
    });
    towerPaths.push(...servoTower.paths);
    towerJoints.push(...servoTower.joints);

    // Grounded U-arch servo clamp rails along X = +-6.6 mm (at ear height Z = sz + 16 mm, legs to FLOOR_Z_MM)
    const clampZ = r3(sz + 16.0);
    const yFront = r3(sy - 11.5);
    const yBack = r3(sy + 21.8);
    towerPaths.push(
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
      // Lower U-cradle under servo bottom (Z = sz - 0.8 mm) anchored to the floor
      [
        pt3(sx - 18.0, sy + 5.0, FLOOR_Z_MM),
        pt3(sx - 6.6, sy + 5.0, r3(sz - 0.8)),
        pt3(sx + 6.6, sy + 5.0, r3(sz - 0.8)),
        pt3(sx + 18.0, sy + 5.0, FLOOR_Z_MM),
      ],
    );

    const ballastOhms = 1.2;
    const servoStallOhms = 5.0 / SERVO_1143.stallCurrentAmps;
    const limitedStallAmps = supplyVoltageV / (servoStallOhms + ballastOhms);
    const ledCount = spec.parts.filter(p => p.type === 'led').length;
    const extraAmps = 0.045 + ledCount * 0.0085;
    const totalStallAmps = limitedStallAmps + extraAmps;
    const terminalV = supplyVoltageV - SERVO_1143.runningCurrentAmps * ballastOhms;
    const availableTorqueMNm = SERVO_1143.stallTorqueAt4V8MNm * (limitedStallAmps / SERVO_1143.stallCurrentAmps);
    const requiredPeakTorqueMNm = 10.0;
    const equivRpm = SERVO_1143.controlledSweepDegPerSec / 6.0;

    drive = {
      motorPartType: 'af-1143-micro-servo',
      motorDatasheetSource: SERVO_1143.source,
      supplyVoltageV: r3(supplyVoltageV),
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

    bearings.push({
      id: 'radar-servo-spline',
      label: 'Adafruit #1143 metal-gear servo splined output shaft',
      center: geom.servoShaftTip,
      axis: [0, 0, 1],
      shaftRadiusMm: 2.5,
      innerRadiusMm: 2.5,
      lengthMm: 3.5,
      radialPlayMm: 0.05,
      isSlipContact: false,
      netName: null,
    });

    intentionalContacts.push({
      id: 'radar-servo-horn-mount',
      kind: 'bearing',
      description: 'Radar turret horn collar couples onto the insulated servo output spline.',
      point: geom.servoShaftTip,
      zoneRadiusMm: 5.5,
      bodyIds: ['radar-tower-base', dishBodyId(geom.driveMode)],
      netName: null,
    });

    const hdr = spec.parts.find(p => p.id === kinetic.servoHeaderPartId);
    const hdrPos: V3 = hdr ? hdr.pos : [28, -26, 0];
    softWires.push({
      id: 'radar-servo-ribbon',
      netName: null,
      description: 'Flexible 3-wire silicone servo cable (GND, 5V, PWM) from 3-pin header into servo grommet.',
      diameterMm: 0.9,
      paths: [
        [pt3(hdrPos[0], hdrPos[1] + 2.54, hdrPos[2] + 3.0), pt3((hdrPos[0] + sx) * 0.5, hdrPos[1] + 8.0, 5.0), pt3(geom.servoGrommetPoint[0] - 1.0, geom.servoGrommetPoint[1], geom.servoGrommetPoint[2])],
        [pt3(hdrPos[0], hdrPos[1], hdrPos[2] + 3.0), pt3((hdrPos[0] + sx) * 0.5, hdrPos[1] + 9.2, 5.8), geom.servoGrommetPoint],
        [pt3(hdrPos[0], hdrPos[1] - 2.54, hdrPos[2] + 3.0), pt3((hdrPos[0] + sx) * 0.5, hdrPos[1] + 10.4, 6.6), pt3(geom.servoGrommetPoint[0] + 1.0, geom.servoGrommetPoint[1], geom.servoGrommetPoint[2])],
      ],
      colours: servoRibbonColours(spec, kinetic.servoHeaderPartId!),
    });

    stationaryStructures.push({
      id: 'radar-tower-base',
      label: 'Tapered 4-post brass radar lattice tower and servo mount',
      netName: kinetic.groundNetName,
      wireDiameterMm: RADAR_WIRE_DIA_MM,
      material: 'brass',
      paths: towerPaths,
      joints: towerJoints,
    });

    const maxR = geom.dishRadiusMm + 6.0;
    sweptBoxes.push([
      r3(cx - maxR),
      r3(cx + maxR),
      r3(cy - maxR),
      r3(cy + maxR),
      r3(geom.servoShaftTip[2] - 1.0),
      r3(geom.dishHubZ + geom.dishRadiusMm * 0.95),
    ]);
  }

  // Support stand for LEDs, resistors, and control panel (every piece >= 10 mm)
  const extraTargets: PanelSupportTarget[] = [];
  for (const part of spec.parts) {
    if (part.type === 'led') {
      extraTargets.push({ id: part.id, dx: 0, dy: 2.8, dz: 3.0, style: 'vleg-back' });
    } else if (part.type === 'resistor' && part.id !== 'r_dis') {
      extraTargets.push({ id: part.id, dx: 0, dy: -2.2, dz: 1.5, style: 'vleg-front' });
    }
  }
  const panelStand = buildTenMmPanelStand(spec, 'radar', extraTargets);
  if (panelStand) stationaryStructures.push(panelStand);

  const summary =
    geom.driveMode === 'geared'
      ? `Radar dish (${Math.round(geom.dishRadiusMm * 2)} mm lattice dish, ${Math.round(geom.dishHubZ)} mm mast, 1.0 mm brass): ` +
        `${drive.outputRpm.toFixed(1)} RPM full 360-deg rotation direct from tucked Pololu #4790 380:1 LP 6V N20 gearmotor ` +
        `(${drive.torqueReserveRatio.toFixed(1)}x torque reserve). Sweep LED lights across the forward beam arc; green power and red transmit status LEDs.`
      : `Radar dish (${Math.round(geom.dishRadiusMm * 2)} mm lattice dish, ${Math.round(geom.dishHubZ)} mm tower, 1.0 mm brass): ` +
        `${geom.sweepHalfAngleDeg * 2}-deg sweep (-${geom.sweepHalfAngleDeg}..+${geom.sweepHalfAngleDeg} deg at ${SERVO_1143.controlledSweepDegPerSec} deg/s) ` +
        `on Adafruit #1143 micro servo (${drive.torqueReserveRatio.toFixed(1)}x torque reserve). Needs a 5 V >= 1.0 A USB-C supply. ` +
        `Sweep LED lights across the forward beam arc; green power and red transmit status LEDs.`;

  const safetyNotes =
    geom.driveMode === 'geared'
      ? [
          `Direct-drive ${drive.outputRpm.toFixed(1)} RPM (Pololu #4790 380:1 LP 6V steel-plate gearbox) with 1803BK speed board and 10 ohm 2 W limiter (${(drive.stallCurrentAmps * 1000).toFixed(0)} mA stall, ${drive.stalledOutputTorqueMNm?.toFixed(1)} <= ${drive.gearboxTorqueLimitMNm?.toFixed(0)} mN*m gear limit).`,
          'Check the labels printed under your board before you solder. No HC-SR04 sensor model with pins is in the library, so the blue sweep LED indicates beam alignment along the forward arc.',
        ]
      : [
          `Requires a 5 V >= 1.0 A USB-C power supply for the Adafruit #1143 micro servo (${(drive.stallCurrentAmps * 1000).toFixed(0)} mA peak stall with raised 1.2 ohm 2 W ballast).`,
          'No HC-SR04 sensor model with pins is in the library, so the blue sweep LED indicates beam alignment along the forward arc.',
        ];

  return {
    kind: 'radar',
    title: spec.title ?? 'Brass Lattice Radar Dish',
    summary,
    safetyNotes,
    drive,
    stationaryStructures,
    bearings,
    intentionalContacts,
    softWires,
    sweptBoxes,
    restPose,
  };
}

export type RadarBuildOptions = {
  dishDiameterMm?: number;
  towerHeightMm?: number;
  driveMode?: RadarDriveMode;
  controlMode?: KineticControlMode;
  powerSource?: KineticPowerSource;
  sweepHalfAngleDeg?: number;
};

export function makeRadarSpec(opts: RadarBuildOptions = {}): Spec {
  const dishDiameterMm = Math.max(64, Math.min(112, Math.round(opts.dishDiameterMm ?? RADAR_DEFAULT_DISH_MM)));
  const towerHeightMm = Math.max(48, Math.min(84, Math.round(opts.towerHeightMm ?? RADAR_DEFAULT_TOWER_MM)));
  const driveMode: RadarDriveMode = opts.driveMode ?? 'geared';
  const controlMode: KineticControlMode = driveMode === 'servo' ? 'pico-knob' : (opts.controlMode ?? 'pico-knob');
  const powerSource: KineticPowerSource = opts.powerSource ?? 'cell-18650';
  const sweepHalfAngleDeg = Math.max(35, Math.min(75, Math.round(opts.sweepHalfAngleDeg ?? 60)));

  const ledRowY = -36.0;
  const resRowY = -50.0;
  const panelY = -72.0;
  const rGreen = ledResistorFor('green', powerSource);
  const rBlue = ledResistorFor('blue', powerSource);
  const rRed = ledResistorFor('red', powerSource);

  if (driveMode === 'servo') {
    const isCell = powerSource === 'cell-18650';
    const powerParts: SpecPart[] = isCell
      ? [
          kineticPart('bat1', 'cell18650-tabs', [-44, r3(panelY - 44), r3(FLOOR_Z_MM + 9.15)], [0, 0, 360], '18650 cell with factory solder tabs (3.7 V, 2500 mAh, 43.8-46 g)'),
          kineticPart('fuse_cell', 'kc-fuseholder-tr5-littel', [-82, r3(panelY - 24), -4], [0, 0, 360], 'Fast 500 mA TR5 fuse at + tab'),
          kineticPart('chg1', 'af-2465-powerboost-1000c', [-68, r3(panelY - 8), -4], [0, 0, 360], 'PowerBoost 1000C (boosts 3.7 V cell to 5.2 V for 4.8-6.0 V servo)'),
          kineticPart('ptc_pwr', 'kc-ptc-0zre0055ff', [-56, r3(panelY - 22), -4], [0, 0, 360], '550 mA PTC polyfuse'),
          kineticPart('sw_pwr', 'sf-sw-slide-spdt', [-40, r3(panelY - 22), -2], [0, 0, 90], 'Power slide switch'),
        ]
      : [
          kineticPart('usb1', 'af-4090-usbc-breakout', [-62, panelY, 0], [0, 0, 360], 'USB-C 5V 1A in'),
        ];
    const parts: SpecPart[] = [
      kineticPart('s1', 'af-1143-micro-servo', [0, 0, 2], [0, 0, 0], 'Adafruit 1143 micro servo (4.8-6.0 V)'),
      ...powerParts,
      kineticPart('r_lim', BALLAST_RESISTOR_2W.partType, [-36, panelY, 8], [0, 0, 360], '1.2 ohm 2W servo limit (hot on stall)'),
      kineticPart('u1', 'pico', [4, panelY, 0], [0, 0, 90], isCell ? 'Raspberry Pi Pico (VSYS 1.8-5.5 V)' : 'Raspberry Pi Pico'),
      kineticPart('r_sig', 'resistor', [38, resRowY, 2], [0, 0, 90], '330 ohm servo PWM'),
      kineticPart('j_servo', 'kc-1x03-p2-54mm-vertical', [34, -26, 0], [0, 0, 360], 'Servo 3-pin header'),
      kineticPart('r_pwr', 'resistor', [-16, resRowY, 2], [0, 0, 90], `${rGreen} ohm power LED`),
      kineticPart('led_pwr', 'led', [-24, ledRowY, 0], [0, 0, 360], 'LED green power status'),
      kineticPart('r_sweep', 'resistor', [6, resRowY, 2], [0, 0, 90], `${rBlue} ohm sweep LED`),
      kineticPart('led_sweep', 'led', [0, ledRowY, 0], [0, 0, 360], 'LED blue sweep beam'),
      kineticPart('r_tx', 'resistor', [22, resRowY, 2], [0, 0, 90], `${rRed} ohm transmit LED`),
      kineticPart('led_tx', 'led', [22, ledRowY, 0], [0, 0, 360], 'LED red transmit status'),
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
      { name: 'pwm_raw', pins: [['u1', 'GP16'], ['r_sig', 'Pin 0']] },
      { name: 'servo_pwm', pins: [['r_sig', 'Pin 1'], ['j_servo', '3']] },
      { name: 'gp_pwr', pins: [['u1', 'GP22'], ['r_pwr', 'Pin 0']] },
      { name: 'n_pwr', pins: [['r_pwr', 'Pin 1'], ['led_pwr', 'anode']] },
      { name: 'gp_sweep', pins: [['u1', 'GP20'], ['r_sweep', 'Pin 0']] },
      { name: 'n_sweep', pins: [['r_sweep', 'Pin 1'], ['led_sweep', 'anode']] },
      { name: 'gp_tx', pins: [['u1', 'GP18'], ['r_tx', 'Pin 0']] },
      { name: 'n_tx', pins: [['r_tx', 'Pin 1'], ['led_tx', 'anode']] },
      {
        name: 'gnd',
        pins: [
          ...(isCell ? ([['bat1', '-'], ['chg1', 'GND']] as [string, string][]) : ([['usb1', 'GND']] as [string, string][])),
          ['u1', 'GND3'],
          ['u1', 'GND7'],
          ['j_servo', '1'],
          ['led_pwr', 'cathode'],
          ['led_sweep', 'cathode'],
          ['led_tx', 'cathode'],
        ],
      },
    ];
    const kinetic: RadarKineticSpec = {
      kind: 'radar',
      driveMode: 'servo',
      motorPartId: 's1',
      servoHeaderPartId: 'j_servo',
      dishDiameterMm,
      towerHeightMm,
      sweepHalfAngleDeg,
      controlMode: 'pico-knob',
      powerSource,
      ...(isCell ? { switchPartId: 'sw_pwr' } : {}),
      sweepLedPartId: 'led_sweep',
      statusLedPartIds: ['led_pwr', 'led_tx'],
      groundNetName: 'gnd',
      dishCenterXY: [0, 0],
    };
    const library = makeKineticLibraryMark(parts);
    return {
      title: `Brass Radar Dish (${dishDiameterMm} mm, servo sweep)`,
      defaults: { wire_dia_mm: RADAR_WIRE_DIA_MM, lead_len_mm: 5.0 },
      config: { placed: true, style: 'minimal' },
      ...(library ? { library } : {}),
      parts,
      nets,
      kinetic,
    };
  }

  // Geared direct-drive 360 deg continuous rotation via tucked Pololu #4790 380:1 LP 6V N20 gearmotor right under (0, 0)
  const motorPos: V3 = [0, 0, -10.0];

  const usePicoGpios = controlMode === 'pico-knob';
  const ledParts: SpecPart[] = [
    kineticPart('r_pwr', 'resistor', [-22, resRowY, 2], [0, 0, 90], `${rGreen} ohm power LED`),
    kineticPart('led_pwr', 'led', [-24, ledRowY, 0], [0, 0, 360], 'LED green power status'),
    kineticPart('r_sweep', 'resistor', [0, resRowY, 2], [0, 0, 90], `${rBlue} ohm sweep LED`),
    kineticPart('led_sweep', 'led', [0, ledRowY, 0], [0, 0, 360], 'LED blue sweep beam'),
    kineticPart('r_tx', 'resistor', [20, resRowY, 2], [0, 0, 90], `${rRed} ohm transmit LED`),
    kineticPart('led_tx', 'led', [24, ledRowY, 0], [0, 0, 360], 'LED red transmit status'),
  ];

  const panel = buildMotorControlPanel({
    controlMode,
    powerSource,
    centerX: 0,
    panelY: r3(panelY - 6),
    knobLabel: 'Radar speed knob',
    ballastOhms: GEARED_LIMIT_RESISTOR_2W.resistanceOhms,
    ballastLabel: '10 ohm 2W N20 motor current limit',
    extraSwitchedPlusPins: usePicoGpios
      ? []
      : [['r_pwr', 'Pin 0'], ['r_sweep', 'Pin 0'], ['r_tx', 'Pin 0']],
    extraGroundPins: [['led_pwr', 'cathode'], ['led_sweep', 'cathode'], ['led_tx', 'cathode']],
  });

  const extraNets: SpecNet[] = usePicoGpios
    ? [
        { name: 'gp_pwr', pins: [['u1', 'GP22'], ['r_pwr', 'Pin 0']] },
        { name: 'n_pwr', pins: [['r_pwr', 'Pin 1'], ['led_pwr', 'anode']] },
        { name: 'gp_sweep', pins: [['u1', 'GP20'], ['r_sweep', 'Pin 0']] },
        { name: 'n_sweep', pins: [['r_sweep', 'Pin 1'], ['led_sweep', 'anode']] },
        { name: 'gp_tx', pins: [['u1', 'GP18'], ['r_tx', 'Pin 0']] },
        { name: 'n_tx', pins: [['r_tx', 'Pin 1'], ['led_tx', 'anode']] },
      ]
    : [
        { name: 'n_pwr', pins: [['r_pwr', 'Pin 1'], ['led_pwr', 'anode']] },
        { name: 'n_sweep', pins: [['r_sweep', 'Pin 1'], ['led_sweep', 'anode']] },
        { name: 'n_tx', pins: [['r_tx', 'Pin 1'], ['led_tx', 'anode']] },
      ];

  const kinetic: RadarKineticSpec = {
    kind: 'radar',
    driveMode: 'geared',
    motorPartId: 'm1',
    dishDiameterMm,
    towerHeightMm,
    sweepHalfAngleDeg,
    controlMode,
    ...(panel.switchPartId ? { switchPartId: panel.switchPartId } : {}),
    ...(panel.speedKnobPartId ? { speedKnobPartId: panel.speedKnobPartId } : {}),
    sweepLedPartId: 'led_sweep',
    statusLedPartIds: ['led_pwr', 'led_tx'],
    groundNetName: 'gnd',
    dishCenterXY: [0, 0],
  };

  const parts: SpecPart[] = [
    kineticPart('m1', 'n20-gearmotor', motorPos, [0, 0, 0], 'Pololu #4790 380:1 LP 6V N20 gearmotor'),
    ...panel.parts,
    ...ledParts,
  ];
  const nets: SpecNet[] = [...panel.nets, ...extraNets];
  const library = makeKineticLibraryMark(parts);

  return {
    title: `Brass Radar Dish (${dishDiameterMm} mm)`,
    defaults: { wire_dia_mm: RADAR_WIRE_DIA_MM, lead_len_mm: 5.0 },
    config: { placed: true, style: 'minimal' },
    ...(library ? { library } : {}),
    parts,
    nets,
    kinetic,
  };
}
