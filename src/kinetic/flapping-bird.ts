// Simplified Flapping-Wing Brass Bird sculpture: wireframe perched bird facing forward (-Y)
// with a central guided slider-crank driving left and right articulated feather-loop wings in exact symmetry,
// driven directly by a tucked Pololu #1095 250:1 LP 6V N20 micro metal gearmotor (wcrl-n20-gearmotor)
// behind the perch crank bearing. No rubber bands, no countershaft, and no big grooved wire wheels.
import type { Spec, SpecNet, SpecPart, V3 } from '../types.ts';
import { buildControlPanelStand, buildMotorControlPanel, kineticPart, makeKineticLibraryMark } from './control-panel.ts';
import {
  BRASS_BEARING_FRICTION_COEFF,
  computeGearedDriveSpecification,
  GEARED_LIMIT_RESISTOR_2W,
  GRAVITY_M_PER_S2,
} from './drive.ts';
import {
  bearingEyeletPaths,
  buildGearedMotorWrap,
  buildShaftCouplingHub,
  circlePolyline,
  FLOOR_Z_MM,
  gearedMotorWorldShaft,
  pt3,
  r3,
  rotateAroundAxis,
  rotatePathsAroundAxis,
  wireMassAndCentroid,
} from './geometry.ts';
import { ledResistorFor } from './light-sticks.ts';
import type {
  BearingSpec,
  BuiltKinetic,
  FlappingBirdKineticSpec,
  IntentionalContact,
  KineticControlMode,
  KineticPose,
  KineticPowerSource,
  KineticWireGroup,
  MovingWireBody,
  SweptKeepoutBox,
} from './types.ts';

const WING_WIRE_DIA_MM = 1.0;
const STAND_WIRE_DIA_MM = 1.6;

export type FlappingBirdGeometry = {
  birdY: number;
  conRodY: number;
  crankPlaneY: number;
  crankBearingY: number;
  couplingY: number;
  shoulderHalfXMm: number;
  shoulderZ: number;
  crankZ: number;
  guideZ: number;
  crankRadiusMm: number;
  conRodLengthMm: number;
  wingSpanHalfMm: number;
  motorShaftCenter: V3;
  motorShaftTip: V3;
  motorShaftAxis: V3;
};

export function resolveFlappingBirdGeometry(spec: Spec, kinetic: FlappingBirdKineticSpec): FlappingBirdGeometry {
  const wingspan = Math.max(90, Math.min(160, kinetic.wingspanMm));

  const motorPart = spec.parts.find(p => p.id === kinetic.motorPartId);
  const motorShaft = motorPart ? gearedMotorWorldShaft(motorPart) : null;
  const couplingY = motorShaft ? r3(motorShaft.hubCenter[1]) : 16.5;
  const crankZ = motorShaft ? r3(motorShaft.hubCenter[2]) : 22.0;
  const shaftTip: V3 = motorShaft ? motorShaft.shaftTip : pt3(0, couplingY - 4.0, crankZ);
  const shaftAxis: V3 = motorShaft ? motorShaft.axis : [0, -1, 0];

  // Keep stationary perch bearing clear of the stepped coupling coil past the shaft tip
  const crankBearingY = r3(shaftTip[1] - 5.8);  // 7.4 mm for shaftTip = 13.2
  const crankPlaneY = r3(crankBearingY - 4.2);  // 3.2 mm (crank arm, crosshead slider, wing push-links)
  const conRodY = r3(crankPlaneY - 3.8);        // -0.6 mm (con-rod clears crank hub & gives >= 3.8 mm L-bend legs!)
  const birdY = r3(crankPlaneY - 8.2);          // -5.0 mm (bird shoulders & ribcage)

  const conRodLengthMm = 20.0;
  const crankRadiusMm = 5.6;
  const guideZ = r3(crankZ + conRodLengthMm - 8.5);
  const shoulderZ = r3(crankZ + conRodLengthMm + 22.0);

  return {
    birdY,
    conRodY,
    crankPlaneY,
    crankBearingY,
    couplingY,
    shoulderHalfXMm: 9.5,
    shoulderZ,
    crankZ,
    guideZ,
    crankRadiusMm,
    conRodLengthMm,
    wingSpanHalfMm: r3(wingspan * 0.5 - 9.5),
    motorShaftCenter: motorShaft ? motorShaft.hubCenter : pt3(0, couplingY, crankZ),
    motorShaftTip: shaftTip,
    motorShaftAxis: shaftAxis,
  };
}

/** Builds one organic multi-feather brass wire wing extending outward along `side * +X` from `shoulder` at flap angle `0`. */
function buildWingZeroPaths(
  shoulder: V3,
  crankPlaneY: number,
  side: -1 | 1,
  halfSpanMm: number,
): { paths: V3[][]; joints: V3[]; innerPin0: V3 } {
  const [sx, sy, sz] = shoulder;
  const W = halfSpanMm;
  const wristX = sx + side * (W * 0.48);
  const tipX = sx + side * W;
  const leadWristY = sy - 8.5;
  const tipY = sy + 4.5;
  const trailMidY = sy + 14.0;
  const rootTrailY = crankPlaneY - 0.5;
  const innerPin0: V3 = pt3(side * (Math.abs(sx) - 5.2), crankPlaneY, sz - 1.5);

  const outline: V3[] = [
    [sx, sy - 3.5, sz],
    pt3(wristX, leadWristY, sz),
    pt3(sx + side * (W * 0.82), sy - 3.5, sz),
    pt3(tipX, tipY, sz),
    pt3(sx + side * (W * 0.72), trailMidY, sz),
    pt3(sx + side * (W * 0.38), trailMidY + 1.5, sz),
    pt3(sx, rootTrailY, sz),
  ];
  // One L-bent shoulder axle + inner crank lever (zero duplicate root wire, zero <10 mm stub!)
  const paths: V3[][] = [
    [pt3(sx, sy - 3.5, sz), pt3(sx, crankPlaneY, sz), innerPin0],
    outline,
    [pt3(wristX, leadWristY, sz), pt3(sx + side * (W * 0.72), trailMidY, sz)],
    [pt3(wristX, leadWristY, sz), pt3(sx + side * (W * 0.38), trailMidY + 1.5, sz)],
  ];
  return { paths, joints: [pt3(wristX, leadWristY, sz), pt3(tipX, tipY, sz), pt3(sx, crankPlaneY, sz)], innerPin0 };
}

export function evaluateFlappingBirdPose(
  geom: FlappingBirdGeometry,
  crankAngleRad: number,
  circuitClosed = true,
): KineticPose {
  const {
    birdY, conRodY, crankPlaneY, couplingY, shoulderHalfXMm,
    shoulderZ, crankZ, guideZ, crankRadiusMm, conRodLengthMm,
    wingSpanHalfMm,
  } = geom;

  // 1. Crank + Direct D-Shaft Coupling: crank arm laps 1.65 mm tangent to 1.6 mm shaft and bends cleanly into crank pin
  const cosA = Math.cos(crankAngleRad);
  const sinA = Math.sin(crankAngleRad);
  const lapX = -sinA * 1.65;
  const lapZ = cosA * 1.65;
  const kx = cosA * crankRadiusMm + lapX;
  const kz = crankZ + sinA * crankRadiusMm + lapZ;
  const cwx = -cosA * (crankRadiusMm * 0.9) + lapX;
  const cwz = crankZ - sinA * (crankRadiusMm * 0.9) + lapZ;

  const coupling = buildShaftCouplingHub(geom.motorShaftTip, geom.motorShaftAxis, {
    wireDiameterMm: STAND_WIRE_DIA_MM,
  });
  const crankPaths: V3[][] = [
    [pt3(0, crankPlaneY - 0.8, crankZ), coupling.rodButtPoint],
    [pt3(cwx, crankPlaneY, cwz), pt3(kx, crankPlaneY, kz), pt3(kx, conRodY - 0.6, kz)],
    ...coupling.paths,
  ];

  // 2. Central vertical slider crosshead driven by con-rod (exact symmetric stroke!)
  const crossZ = kz + Math.sqrt(Math.max(4, conRodLengthMm * conRodLengthMm - kx * kx));
  const midCrossZ = crankZ + conRodLengthMm;
  const strokeFrac = Math.max(-1, Math.min(1, (midCrossZ - crossZ) / Math.hypot(crankRadiusMm, 1.65)));
  const flapRad = strokeFrac * ((25 * Math.PI) / 180);

  const spreaderHalfX = 5.2; // 10.4 mm spreader bar (>= 10 mm hand-buildable!)
  const sliderPaths: V3[][] = [
    [pt3(kx, conRodY, kz), pt3(0, conRodY, crossZ), pt3(0, crankPlaneY, crossZ)],
    [pt3(0, crankPlaneY, guideZ - 6.0), pt3(0, crankPlaneY, crossZ + 4.5)],
    // Crosshead spreader bar driving both wing root links symmetrically (>= 10 mm hand-buildable!)
    [pt3(-spreaderHalfX, crankPlaneY, crossZ + 4.5), pt3(spreaderHalfX, crankPlaneY, crossZ + 4.5)],
  ];

  // 3. Left & Right Wings pivoting symmetrically around [+-shoulderHalfXMm, birdY, shoulderZ]
  const wingBodies: MovingWireBody[] = [];
  for (const side of [-1, 1] as const) {
    const shoulder: V3 = [side * shoulderHalfXMm, birdY, shoulderZ];
    const rotAngle = side === -1 ? flapRad : -flapRad;
    const baseWing = buildWingZeroPaths(shoulder, crankPlaneY, side, wingSpanHalfMm);

    const rotatedPaths = rotatePathsAroundAxis(baseWing.paths, shoulder, [0, 1, 0], rotAngle);
    const rotatedJoints = baseWing.joints.map(j => rotateAroundAxis(j, shoulder, [0, 1, 0], rotAngle));
    const rotatedInnerPin = rotateAroundAxis(baseWing.innerPin0, shoulder, [0, 1, 0], rotAngle);

    // Push-link from crosshead spreader end to rotated inner wing lever pin
    sliderPaths.push([pt3(side * spreaderHalfX, crankPlaneY, crossZ + 4.5), rotatedInnerPin]);

    wingBodies.push({
      id: side < 0 ? 'bird-wing-left' : 'bird-wing-right',
      label: side < 0 ? 'Left articulated wire wing' : 'Right articulated wire wing',
      motionKind: 'linkage',
      axisOrigin: shoulder,
      axisDirection: [0, 1, 0],
      netName: null,
      wireDiameterMm: WING_WIRE_DIA_MM,
      material: 'brass',
      paths: rotatedPaths,
      joints: rotatedJoints,
    });
  }

  return {
    primaryAngleRad: crankAngleRad,
    gondolaSwingRad: 0,
    movingBodies: [
      { id: 'bird-crank', label: 'Crank arm and direct D-shaft coupling', motionKind: 'spin', axisOrigin: [0, crankPlaneY, crankZ], axisDirection: [0, 1, 0], netName: null, wireDiameterMm: STAND_WIRE_DIA_MM, material: 'brass', paths: crankPaths, joints: [pt3(kx, crankPlaneY, kz)] },
      { id: 'bird-slider-links', label: 'Guided crosshead slider and symmetric wing links', motionKind: 'linkage', axisOrigin: [0, crankPlaneY, guideZ], axisDirection: [0, 0, 1], netName: null, wireDiameterMm: WING_WIRE_DIA_MM, material: 'brass', paths: sliderPaths, joints: [pt3(0, crankPlaneY, crossZ + 4.5)] },
      ...wingBodies,
    ],
    circuitClosed,
  };
}

export function buildFlappingBirdKinetic(spec: Spec, kinetic: FlappingBirdKineticSpec, supplyVoltageV = 5.0): BuiltKinetic {
  const geom = resolveFlappingBirdGeometry(spec, kinetic);
  const { birdY, crankPlaneY, crankBearingY, couplingY, shoulderHalfXMm, shoulderZ, crankZ, guideZ } = geom;

  const beakTip: V3 = pt3(0, birdY - 26.0, shoulderZ + 4.5);
  const crown: V3 = pt3(0, birdY - 16.0, shoulderZ + 9.5);
  const throat: V3 = pt3(0, birdY - 17.0, shoulderZ + 1.0);
  const chest: V3 = pt3(0, birdY - 8.0, shoulderZ - 6.0);
  const tailRoot: V3 = pt3(0, birdY + 5.5, shoulderZ + 3.0);
  const leftSh = bearingEyeletPaths([-shoulderHalfXMm, birdY, shoulderZ], [0, 1, 0], 1.05, STAND_WIRE_DIA_MM, [-shoulderHalfXMm, birdY, shoulderZ - 3.2]);
  const rightSh = bearingEyeletPaths([shoulderHalfXMm, birdY, shoulderZ], [0, 1, 0], 1.05, STAND_WIRE_DIA_MM, [shoulderHalfXMm, birdY, shoulderZ - 3.2]);
  const crankBear = bearingEyeletPaths([0, crankBearingY, crankZ], [0, 1, 0], 1.05, STAND_WIRE_DIA_MM, [0, crankBearingY, crankZ - 3.0]);
  const sliderGuide = circlePolyline([0, crankPlaneY, guideZ], 2.4, [0, 0, 1], 16);

  const footFL: V3 = [-18, birdY - 12, FLOOR_Z_MM], footFR: V3 = [18, birdY - 12, FLOOR_Z_MM];
  const footBL: V3 = [-18, crankBearingY + 4, FLOOR_Z_MM], footBR: V3 = [18, crankBearingY + 4, FLOOR_Z_MM];
  const waistL: V3 = [-9.5, birdY, shoulderZ - 12.0], waistR: V3 = [9.5, birdY, shoulderZ - 12.0];

  const bodyPaths: V3[][] = [
    [beakTip, crown, pt3(0, birdY - 4.0, shoulderZ + 4.0), tailRoot],
    [beakTip, throat, chest, waistL, tailRoot],
    [chest, waistR, tailRoot],
    [[-shoulderHalfXMm, birdY, shoulderZ - 3.2], waistL, footFL],
    [[shoulderHalfXMm, birdY, shoulderZ - 3.2], waistR, footFR],
    [waistL, waistR],
    [waistL, footBL],
    [waistR, footBR],
    [tailRoot, pt3(-9.0, birdY + 24.0, shoulderZ + 12.0), pt3(0, birdY + 27.0, shoulderZ + 13.5), pt3(9.0, birdY + 24.0, shoulderZ + 12.0), tailRoot],
    [tailRoot, pt3(0, birdY + 27.0, shoulderZ + 13.5)],
    ...leftSh.paths,
    ...rightSh.paths,
    ...crankBear.paths,
    [[0, crankBearingY, crankZ - 3.0], footBL],
    [[0, crankBearingY, crankZ - 3.0], footBR],
    sliderGuide,
    [sliderGuide[0], waistR],
    [sliderGuide[8], waistL],
  ];

  const motorPart = spec.parts.find(p => p.id === kinetic.motorPartId);
  const motorWrap = motorPart
    ? buildGearedMotorWrap(motorPart, {
        floorZMm: FLOOR_Z_MM,
        dropFeet: true,
        wireRadiusClearMm: STAND_WIRE_DIA_MM * 0.5 + 0.05,
      })
    : { paths: [], joints: [] };
  bodyPaths.push(...motorWrap.paths);

  let sx0 = Infinity, sx1 = -Infinity, sy0 = Infinity, sy1 = -Infinity, sz0 = Infinity, sz1 = -Infinity;
  let maxGravTorque = 0;
  for (let deg = 0; deg < 360; deg += 10) {
    const pose0 = evaluateFlappingBirdPose(geom, (deg * Math.PI) / 180, true);
    const pose1 = evaluateFlappingBirdPose(geom, (deg * Math.PI) / 180 + 0.02, true);
    let pe0 = 0, pe1 = 0;
    for (let i = 0; i < pose0.movingBodies.length; i++) {
      for (const poly of pose0.movingBodies[i].paths) {
        for (const p of poly) {
          if (p[0] < sx0) sx0 = p[0]; if (p[0] > sx1) sx1 = p[0];
          if (p[1] < sy0) sy0 = p[1]; if (p[1] > sy1) sy1 = p[1];
          if (p[2] < sz0) sz0 = p[2]; if (p[2] > sz1) sz1 = p[2];
        }
      }
      const m0 = wireMassAndCentroid(pose0.movingBodies[i].paths, WING_WIRE_DIA_MM);
      const m1 = wireMassAndCentroid(pose1.movingBodies[i].paths, WING_WIRE_DIA_MM);
      pe0 += (m0.massGrams / 1000) * GRAVITY_M_PER_S2 * m0.centroid[2];
      pe1 += (m1.massGrams / 1000) * GRAVITY_M_PER_S2 * m1.centroid[2];
    }
    maxGravTorque = Math.max(maxGravTorque, Math.abs((pe1 - pe0) / 0.02));
  }

  const requiredPeakTorqueMNm = maxGravTorque + BRASS_BEARING_FRICTION_COEFF * 0.6 * 0.8 * 2.0;
  const ctrlDraw = kinetic.controlMode === 'pico-knob' ? 0.045 : kinetic.controlMode === 'switch' ? 0.0 : 0.010;
  const drive = computeGearedDriveSpecification({
    supplyVoltageV,
    controlMode: kinetic.controlMode,
    ratioKey: '250:1',
    ballastResistanceOhms: GEARED_LIMIT_RESISTOR_2W.resistanceOhms,
    requiredPeakTorqueMNm,
    extraCircuitCurrentAmps: ctrlDraw + 0.016,
    couplingDiameterMm: 4.6,
    separateLoadBearing: true,
    shaftSideLoadNote:
      'Stationary perch crank bearing carries crank and slider-link radial loads; Pololu #1095 250:1 N20 3 mm D-shaft only turns.',
  });

  const restPose = evaluateFlappingBirdPose(geom, 0, true);
  const sweptBox: SweptKeepoutBox = [r3(sx0 - 2), r3(sx1 + 2), r3(sy0 - 2), r3(sy1 + 2), r3(Math.max(4.0, sz0 - 2)), r3(sz1 + 2)];

  const bearings: BearingSpec[] = [
    { id: 'bird-shoulder-left', label: 'Left wing shoulder bearing', center: [-shoulderHalfXMm, birdY, shoulderZ], axis: [0, 1, 0], shaftRadiusMm: 0.5, innerRadiusMm: 1.05, lengthMm: 2.5, radialPlayMm: 0.25, isSlipContact: false, netName: kinetic.groundNetName },
    { id: 'bird-shoulder-right', label: 'Right wing shoulder bearing', center: [shoulderHalfXMm, birdY, shoulderZ], axis: [0, 1, 0], shaftRadiusMm: 0.5, innerRadiusMm: 1.05, lengthMm: 2.5, radialPlayMm: 0.25, isSlipContact: false, netName: kinetic.groundNetName },
    { id: 'bird-crank-bearing', label: 'Crank shaft bearing', center: [0, crankBearingY, crankZ], axis: [0, 1, 0], shaftRadiusMm: 0.8, innerRadiusMm: 1.05, lengthMm: 2.5, radialPlayMm: 0.25, isSlipContact: false, netName: kinetic.groundNetName },
  ];
  const intentionalContacts: IntentionalContact[] = [
    { id: 'bird-sh-l', kind: 'bearing', description: 'Left wing pivots in left shoulder bearing.', point: [-shoulderHalfXMm, birdY + 4, shoulderZ], zoneRadiusMm: 12.0, bodyIds: ['bird-perch-body', 'bird-wing-left'], netName: null },
    { id: 'bird-sh-r', kind: 'bearing', description: 'Right wing pivots in right shoulder bearing.', point: [shoulderHalfXMm, birdY + 4, shoulderZ], zoneRadiusMm: 12.0, bodyIds: ['bird-perch-body', 'bird-wing-right'], netName: null },
    { id: 'bird-crank-j', kind: 'bearing', description: 'Crank shaft turns in perch crank bearing.', point: [0, crankBearingY, crankZ], zoneRadiusMm: 8.0, bodyIds: ['bird-perch-body', 'bird-crank'], netName: null },
    { id: 'bird-dshaft-coupling', kind: 'shaft-coupling', description: 'Direct D-shaft coupling connecting the Pololu #1095 250:1 N20 3 mm D-shaft to the bird crank shaft.', point: [0, couplingY, crankZ], zoneRadiusMm: 9.0, bodyIds: ['bird-perch-body', 'bird-crank'], netName: null },
    { id: 'bird-crank-pin', kind: 'bearing', description: 'Slider con-rod rides on crank pin.', point: [0, crankPlaneY, crankZ], zoneRadiusMm: geom.crankRadiusMm + 5.5, bodyIds: ['bird-crank', 'bird-slider-links'], netName: null },
    { id: 'bird-slider-guide', kind: 'rod-guide', description: 'Vertical crosshead stem slides through brass guide ring.', point: [0, crankPlaneY, guideZ], zoneRadiusMm: 9.0, bodyIds: ['bird-perch-body', 'bird-slider-links'], netName: null },
    { id: 'bird-wing-link-l', kind: 'bearing', description: 'Left push-link drives left inner wing root.', point: [-6.0, crankPlaneY, shoulderZ - 2], zoneRadiusMm: 10.0, bodyIds: ['bird-slider-links', 'bird-wing-left'], netName: null },
    { id: 'bird-wing-link-r', kind: 'bearing', description: 'Right push-link drives right inner wing root.', point: [6.0, crankPlaneY, shoulderZ - 2], zoneRadiusMm: 10.0, bodyIds: ['bird-slider-links', 'bird-wing-right'], netName: null },
  ];

  const panelStand = buildControlPanelStand(spec, 'bird');
  if (panelStand) {
    for (const lid of ['led_1', 'led_2']) {
      const lp = spec.parts.find(p => p.id === lid);
      if (!lp) continue;
      const grip = pt3(lp.pos[0], lp.pos[1] + 3.3, lp.pos[2] + 3.5);
      const f1 = pt3(lp.pos[0] - 4.0, lp.pos[1] + 6.5, FLOOR_Z_MM);
      const f2 = pt3(lp.pos[0] + 4.0, lp.pos[1] + 6.5, FLOOR_Z_MM);
      const f3 = pt3(lp.pos[0], lp.pos[1] + 3.3, FLOOR_Z_MM);
      panelStand.paths.push([f1, grip, f2], [grip, f3]);
      panelStand.joints.push(f1, f2, f3, grip);
    }
  }

  const stationaryStructures: KineticWireGroup[] = [
    { id: 'bird-perch-body', label: 'Wireframe bird body, tail, perch stand, and tucked N20 motor wrap', netName: kinetic.groundNetName, wireDiameterMm: STAND_WIRE_DIA_MM, material: 'brass', paths: bodyPaths, joints: [beakTip, footFL, footFR, footBL, footBR, ...motorWrap.joints] },
    ...(panelStand ? [panelStand] : []),
  ];

  return {
    kind: 'flapping-bird',
    title: spec.title ?? 'Flapping-Wing Brass Bird',
    summary: `Flapping-wing bird (${Math.round((shoulderHalfXMm + geom.wingSpanHalfMm) * 2)} mm wingspan): ${drive.outputRpm.toFixed(1)} wingbeats/min via symmetric guided slider-crank direct from tucked Pololu #1095 250:1 LP 6V N20 gearmotor (${drive.torqueReserveRatio.toFixed(1)}x torque reserve).`,
    safetyNotes: [
      `Direct-drive ${drive.outputRpm.toFixed(1)} wingbeats/min with closed rounded feather loops, 1803BK speed board, and 10 ohm 2 W limiter (${(drive.stallCurrentAmps * 1000).toFixed(0)} mA stall, ${drive.stalledOutputTorqueMNm?.toFixed(1)} <= ${drive.gearboxTorqueLimitMNm?.toFixed(0)} mN*m gear limit).`,
      'Check the labels printed under your board before you solder. Motor tab_a and tab_b have no polarity: swap the two wires to reverse.',
    ],
    drive,
    stationaryStructures,
    bearings,
    intentionalContacts,
    softWires: [],
    sweptBoxes: [sweptBox],
    restPose,
    namedFreeEnds: (() => {
      const ends: { bodyId: string; label: string; point: V3 }[] = [];
      const crank = restPose.movingBodies.find(b => b.id === 'bird-crank');
      const slider = restPose.movingBodies.find(b => b.id === 'bird-slider-links');
      const wingL = restPose.movingBodies.find(b => b.id === 'bird-wing-left');
      const wingR = restPose.movingBodies.find(b => b.id === 'bird-wing-right');
      if (crank?.paths[0]) ends.push({ bodyId: 'bird-crank', label: 'crank shaft front bearing tip', point: crank.paths[0][0] });
      if (crank?.paths[1]) {
        ends.push(
          { bodyId: 'bird-crank', label: 'crank counterweight tail', point: crank.paths[1][0] },
          { bodyId: 'bird-crank', label: 'crank throw pin tip', point: crank.paths[1][crank.paths[1].length - 1] },
        );
      }
      if (slider?.paths[0]) ends.push({ bodyId: 'bird-slider-links', label: 'con-rod crank-pin eye', point: slider.paths[0][0] });
      if (slider?.paths[1]) ends.push({ bodyId: 'bird-slider-links', label: 'guided vertical slider rod bottom end', point: slider.paths[1][0] });
      if (slider?.paths[3]) ends.push({ bodyId: 'bird-slider-links', label: 'left wing push-link hinge eye', point: slider.paths[3][slider.paths[3].length - 1] });
      if (slider?.paths[4]) ends.push({ bodyId: 'bird-slider-links', label: 'right wing push-link hinge eye', point: slider.paths[4][slider.paths[4].length - 1] });
      if (wingL?.paths[0]) ends.push({ bodyId: 'bird-wing-left', label: 'left wing inner crank hinge pin', point: wingL.paths[0][wingL.paths[0].length - 1] });
      if (wingR?.paths[0]) ends.push({ bodyId: 'bird-wing-right', label: 'right wing inner crank hinge pin', point: wingR.paths[0][wingR.paths[0].length - 1] });
      return ends;
    })(),
  };
}

export function makeFlappingBirdSpec(opts: { wingspanMm?: number; flapsPerMinuteTarget?: number; controlMode?: KineticControlMode; powerSource?: KineticPowerSource } = {}): Spec {
  const wingspanMm = Math.max(90, Math.min(160, Math.round(opts.wingspanMm ?? 128)));
  const flapsPerMinuteTarget = Math.max(16, Math.min(60, Math.round(opts.flapsPerMinuteTarget ?? 42)));
  const controlMode: KineticControlMode = opts.controlMode ?? 'speed-board';
  const powerSource: KineticPowerSource = opts.powerSource ?? 'cell-18650';
  const rYellow = ledResistorFor('yellow', powerSource);
  const rWhite = ledResistorFor('white', powerSource);

  // Pololu #1095 250:1 LP 6V N20 gearmotor (35.8 mm own model) tucked directly behind the bird perch crank bearing, shaft pointing -Y!
  const motorPos: V3 = [0, 49.0, 22.0];
  const panelY = controlMode === 'pico-knob' ? -52.0 : -44.0;
  const ledRowY = r3(-24.0);

  const ledParts: SpecPart[] = [
    kineticPart('r_l1', 'resistor', [-30, ledRowY, 0], [0, 0, 90], `${rYellow} ohm perch light`),
    kineticPart('led_1', 'led', [-16, ledRowY, 0], [0, 0, 360], 'LED yellow'),
    kineticPart('r_l2', 'resistor', [10, ledRowY, 0], [0, 0, 90], `${rWhite} ohm perch light`),
    kineticPart('led_2', 'led', [24, ledRowY, 0], [0, 0, 360], 'LED white'),
  ];
  const panel = buildMotorControlPanel({
    controlMode,
    powerSource,
    centerX: 0,
    panelY: r3(panelY - 8),
    knobLabel: '1803BK wingbeat speed board',
    ballastOhms: GEARED_LIMIT_RESISTOR_2W.resistanceOhms,
    ballastLabel: '10 ohm 2W N20 motor current limit',
    extraSwitchedPlusPins: [['r_l1', 'Pin 0'], ['r_l2', 'Pin 0']],
    extraGroundPins: [['led_1', 'cathode'], ['led_2', 'cathode']],
  });

  const kinetic: FlappingBirdKineticSpec = {
    kind: 'flapping-bird',
    motorPartId: 'm1',
    wingspanMm,
    flapsPerMinuteTarget,
    controlMode,
    powerSource,
    ...(panel.switchPartId ? { switchPartId: panel.switchPartId } : {}),
    ...(panel.speedKnobPartId ? { speedKnobPartId: panel.speedKnobPartId } : {}),
    groundNetName: 'gnd',
  };

  const parts: SpecPart[] = [
    kineticPart('m1', 'n20-gearmotor', motorPos, [90, 0, 0], 'Pololu #1095 250:1 LP 6V N20 gearmotor'),
    ...panel.parts,
    ...ledParts,
  ];
  const nets: SpecNet[] = [
    ...panel.nets,
    { name: 'n_l1', pins: [['r_l1', 'Pin 1'], ['led_1', 'anode']] },
    { name: 'n_l2', pins: [['r_l2', 'Pin 1'], ['led_2', 'anode']] },
  ];
  const library = makeKineticLibraryMark(parts);
  return {
    title: `Flapping-Wing Brass Bird (${wingspanMm} mm)`,
    defaults: { wire_dia_mm: 1.0, lead_len_mm: 5.0 },
    config: { placed: true, style: 'minimal' },
    ...(library ? { library } : {}),
    parts,
    nets,
    kinetic,
  };
}
