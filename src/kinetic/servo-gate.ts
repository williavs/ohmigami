// Parametric Servo Gate sculpture: a real Adafruit 1143 metal-gear micro servo driven by a Raspberry Pi Pico
// tips a brass wire gate arm down onto a stationary spring-wire contact arch, closing the LED circuit by pure geometry.
import { segmentMinDist3 } from '../engine/obb.ts';
import type { Spec, SpecLibraryMark, SpecNet, SpecPart, V3 } from '../types.ts';
import { BALLAST_RESISTOR_2W } from './drive.ts';
import { circlePolyline, FLOOR_Z_MM, pt3, r3, rotateAroundAxis, rotatePathsAroundAxis, servoRibbonColours } from './geometry.ts';
import { SERVO_1143 as SERVO_1143_DATASHEET } from './motors.ts';
import type {
  BearingSpec,
  BuiltKinetic,
  DriveSpecification,
  IntentionalContact,
  KineticLedColor,
  KineticPose,
  KineticWireGroup,
  MovingWireBody,
  ServoGateKineticSpec,
  SoftWireRun,
  SweptKeepoutBox,
} from './types.ts';

export { SERVO_1143_DATASHEET };

const GATE_WIRE_DIA_MM = 1.0;
const CRADLE_WIRE_DIA_MM = 1.6;
export const CONTACT_TOUCH_GAP_TOL_MM = 0.06; // center-to-center <= wireDia + 0.06 mm => physical spring touch!

export type ServoGateGeometry = {
  pivotOrigin: V3;
  pivotAxis: V3;
  shaftFacePoint: V3;
  cableGrommetPoint: V3;
  armLengthMm: number;
  openAngleDeg: number;
  closedAngleDeg: number;
  closedAngleRangeDeg: [number, number];
  contactCenter: V3;
  contactBarA: V3;
  contactBarB: V3;
};

export function resolveServoGateGeometry(
  spec: Spec,
  kinetic: ServoGateKineticSpec,
): ServoGateGeometry {
  const servoPart = spec.parts.find(p => p.id === kinetic.motorPartId);
  const sx = servoPart ? servoPart.pos[0] : 34.0;
  const sy = servoPart ? servoPart.pos[1] : 6.0;
  const sz = servoPart ? servoPart.pos[2] : 21.0;

  // Under rot = [90, 0, 0], af-1143 solid spline rim (outer r=2.4, screw hole r=1.0) at local (0, 1.6, 30.68) maps to (sx, sy - 30.68, sz + 1.6)
  const shaftFacePoint: V3 = pt3(sx, sy - 30.68, sz + 1.6);
  const gatePlaneY = r3(sy - 34.0);
  const pivotOrigin: V3 = pt3(sx, gatePlaneY, sz);
  const pivotAxis: V3 = [0, 1, 0];
  // Local cable grommet (0, -8.0, 1.0) under rot = [90, 0, 0] maps to world (sx, sy - 1.0, sz - 8.0)
  const cableGrommetPoint: V3 = pt3(sx, sy - 1.0, sz - 8.0);

  const armLengthMm = Math.max(32, Math.min(56, kinetic.armLengthMm));
  const openAngleDeg = kinetic.openAngleDeg;
  const closedAngleDeg = kinetic.closedAngleDeg;
  const [loDeg, hiDeg] = kinetic.closedAngleRangeDeg;

  // Place stationary brass spring-anvil bar so physical contact holds for all angles in [loDeg .. hiDeg]
  // and opens cleanly (> 0.06 mm surface gap) for every degree above hiDeg!
  const loZ = sz + armLengthMm * Math.sin((loDeg * Math.PI) / 180);
  const hiZ = sz + armLengthMm * Math.sin((hiDeg * Math.PI) / 180);
  const anvilZ = r3((loZ + hiZ) * 0.5);
  const anvilX = r3(sx - armLengthMm);

  return {
    pivotOrigin,
    pivotAxis,
    shaftFacePoint,
    cableGrommetPoint,
    armLengthMm,
    openAngleDeg,
    closedAngleDeg,
    closedAngleRangeDeg: [loDeg, hiDeg],
    contactCenter: [anvilX, gatePlaneY, anvilZ],
    contactBarA: pt3(anvilX - 2.0, gatePlaneY, anvilZ),
    contactBarB: pt3(anvilX + 2.0, gatePlaneY, anvilZ),
  };
}

/** Evaluates the moving wire gate arm & servo horn at `gateAngleRad` (0 = horizontal closed, +openRad = lifted open). */
export function evaluateServoGatePose(
  kinetic: ServoGateKineticSpec,
  geom: ServoGateGeometry,
  gateAngleRad: number,
): { pose: KineticPose; contactSurfaceGapMm: number } {
  const [px, py, pz] = geom.pivotOrigin;
  const L = geom.armLengthMm;
  const tipX = px - L;

  // Build gate arm in horizontal closed pose (angle = 0), then rotate by gateAngleRad around pivotAxis [0, 1, 0]!
  // Note: for axis [0, 1, 0], +angleRad lifts (-L, 0, 0) UPWARD (+Z)!
  // Every piece is >= 10 mm with bends >= 3 mm so the entire gate arm solders flat on paper.
  const armPaths0: V3[][] = [
    // Servo horn hub collar ring (circumference 20.1 mm)
    circlePolyline(geom.pivotOrigin, 3.2, geom.pivotAxis, 14),
    // Continuous L-bent horn pin + lower main contact chord (3.32 mm + L >= 35 mm)
    [geom.shaftFacePoint, geom.pivotOrigin, pt3(tipX, py, pz)],
    // Continuous root vertical + upper stiffening truss chord + rounded gate tip arch (all segments >= 4.4 mm)
    [pt3(px - 3.2, py, pz), pt3(px - 3.2, py, pz + 4.8), pt3(tipX + 3.0, py, pz + 3.4), pt3(tipX, py, pz)],
    // Continuous flat Warren-truss zigzag brace (all segments >= 10 mm, zero tiny vertical stubs!)
    [pt3(px - 3.2, py, pz + 4.8), pt3(px - L * 0.36, py, pz), pt3(px - L * 0.68, py, pz + 3.9), pt3(tipX + 2.0, py, pz)],
    // Transverse brass wiper contact bar at the gate tip (10.4 mm >= 10 mm; crosses stationary anvil cleanly at 0..hiDeg!)
    [pt3(tipX, py - 5.2, pz), pt3(tipX, py + 5.2, pz)],
  ];
  const armJoints0: V3[] = [
    geom.pivotOrigin,
    pt3(tipX, py, pz),
    pt3(px - L * 0.36, py, pz),
    pt3(px - L * 0.68, py, pz),
  ];

  const rotatedPaths = rotatePathsAroundAxis(armPaths0, geom.pivotOrigin, geom.pivotAxis, gateAngleRad);
  const rotatedJoints = armJoints0.map(j => rotateAroundAxis(j, geom.pivotOrigin, geom.pivotAxis, gateAngleRad));

  // Exact 3D Euclidean surface-to-surface gap between the rotated wiper bar (last path) and stationary anvil bar!
  const wiperPoly = rotatedPaths[rotatedPaths.length - 1];
  const centerDist = segmentMinDist3(
    wiperPoly[0][0], wiperPoly[0][1], wiperPoly[0][2],
    wiperPoly[1][0], wiperPoly[1][1], wiperPoly[1][2],
    geom.contactBarA[0], geom.contactBarA[1], geom.contactBarA[2],
    geom.contactBarB[0], geom.contactBarB[1], geom.contactBarB[2],
  );
  const contactSurfaceGapMm = centerDist - GATE_WIRE_DIA_MM;
  const isClosed = contactSurfaceGapMm <= CONTACT_TOUCH_GAP_TOL_MM;

  const gateBody: MovingWireBody = {
    id: 'servo-gate-arm',
    label: 'Brass wire gate arm on servo horn',
    motionKind: 'linkage',
    axisOrigin: geom.pivotOrigin,
    axisDirection: geom.pivotAxis,
    netName: kinetic.gateInNetName,
    wireDiameterMm: GATE_WIRE_DIA_MM,
    material: 'brass',
    paths: rotatedPaths,
    joints: rotatedJoints,
  };

  return {
    pose: {
      primaryAngleRad: gateAngleRad,
      gondolaSwingRad: 0,
      movingBodies: [gateBody],
      circuitClosed: isClosed,
    },
    contactSurfaceGapMm,
  };
}

/** Exact geometric contact gap (mm) between moving gate arm and stationary contact anvil at `angleDeg`. */
export function measureServoGateContactGapMm(
  spec: Spec,
  kinetic: ServoGateKineticSpec,
  angleDeg: number,
): number {
  const geom = resolveServoGateGeometry(spec, kinetic);
  return evaluateServoGatePose(kinetic, geom, (angleDeg * Math.PI) / 180).contactSurfaceGapMm;
}

export function buildServoGateKinetic(
  spec: Spec,
  kinetic: ServoGateKineticSpec,
  supplyVoltageV = 5.0,
): BuiltKinetic {
  const geom = resolveServoGateGeometry(spec, kinetic);
  const servoPart = spec.parts.find(p => p.id === kinetic.motorPartId);
  const sx = servoPart ? servoPart.pos[0] : 34.0;
  const sy = servoPart ? servoPart.pos[1] : 6.0;
  const sz = servoPart ? servoPart.pos[2] : 21.0;

  // 1. Stationary grounded brass servo cradle hugging the underside and sides of af-1143 (under rot [90,0,0], bottom = sz - 8, sides = sx +- 6)
  const cradleSideX = 6.85;
  const cradleBottomZ = r3(sz - 8.85);
  const cradleFrontY = r3(sy - 15.5);
  const cradleRearY = r3(sy - 5.0);
  const cradlePaths: V3[][] = [
    [
      pt3(sx - 9.5, sy - 6.0, FLOOR_Z_MM),
      pt3(sx - cradleSideX, cradleRearY, cradleBottomZ),
      pt3(sx + cradleSideX, cradleRearY, cradleBottomZ),
      pt3(sx + 9.5, sy - 6.0, FLOOR_Z_MM),
    ],
    [
      pt3(sx - 9.5, sy - 18.0, FLOOR_Z_MM),
      pt3(sx - cradleSideX, cradleFrontY, cradleBottomZ),
      pt3(sx + cradleSideX, cradleFrontY, cradleBottomZ),
      pt3(sx + 9.5, sy - 18.0, FLOOR_Z_MM),
    ],
    [pt3(sx - cradleSideX, cradleRearY, cradleBottomZ), pt3(sx - cradleSideX, cradleFrontY, cradleBottomZ)],
    [pt3(sx + cradleSideX, cradleRearY, cradleBottomZ), pt3(sx + cradleSideX, cradleFrontY, cradleBottomZ)],
    [pt3(sx - cradleSideX, cradleRearY, cradleBottomZ), pt3(sx + cradleSideX, cradleFrontY, cradleBottomZ)],
  ];
  const cradleJoints: V3[] = [
    pt3(sx - 9.5, sy - 6.0, FLOOR_Z_MM),
    pt3(sx + 9.5, sy - 6.0, FLOOR_Z_MM),
    pt3(sx - 9.5, sy - 18.0, FLOOR_Z_MM),
    pt3(sx + 9.5, sy - 18.0, FLOOR_Z_MM),
  ];

  // 2. Stationary brass spring-contact tripod tower rising beside the +Y face of contactPostPartId (header ends at +2.54) to geom.contactBarA..B
  const contactPost = spec.parts.find(p => p.id === kinetic.contactPostPartId);
  const postGrip: V3 = contactPost
    ? pt3(contactPost.pos[0], contactPost.pos[1] + 3.1, contactPost.pos[2] + 1.5)
    : pt3(geom.contactCenter[0], geom.contactCenter[1] - 2.9, 1.5);
  const anvilFootL: V3 = pt3(geom.contactCenter[0] - 4.5, postGrip[1] + 1.5, FLOOR_Z_MM);
  const anvilFootR: V3 = pt3(geom.contactCenter[0] + 4.5, postGrip[1] + 1.5, FLOOR_Z_MM);
  const anvilFootBack: V3 = pt3(geom.contactCenter[0], geom.contactCenter[1] + 3.5, FLOOR_Z_MM);
  const anvilKnee: V3 = pt3(geom.contactBarA[0], postGrip[1], geom.contactCenter[2] - 4.0);
  const anvilPaths: V3[][] = [
    [anvilFootL, postGrip, anvilFootR],
    [postGrip, anvilFootBack],
    [postGrip, anvilKnee, geom.contactBarA, geom.contactBarB],
    [anvilFootBack, geom.contactBarB],
  ];
  const anvilJoints: V3[] = [anvilFootL, anvilFootR, anvilFootBack, postGrip, geom.contactBarA, geom.contactBarB];

  const stationaryStructures: KineticWireGroup[] = [
    {
      id: 'servo-cradle-ground',
      label: 'Grounded brass servo mounting cradle',
      netName: kinetic.groundNetName,
      wireDiameterMm: CRADLE_WIRE_DIA_MM,
      material: 'gnd',
      paths: cradlePaths,
      joints: cradleJoints,
    },
    {
      id: 'servo-contact-anvil',
      label: 'Stationary brass spring-wire contact anvil (switched LED side)',
      netName: kinetic.gateOutNetName,
      wireDiameterMm: GATE_WIRE_DIA_MM,
      material: 'brass',
      paths: anvilPaths,
      joints: anvilJoints,
    },
  ];

  // 3. Soft flexible wires: 3-wire servo ribbon (GND, 5V, SIG) + flexible silicone gate-arm feed pigtail!
  const servoHdr = spec.parts.find(p => p.id === kinetic.servoHeaderPartId);
  const hingeHdr = spec.parts.find(p => p.id === kinetic.hingeFeedPartId);
  const hdrPos: V3 = servoHdr ? servoHdr.pos : [sx + 18, sy - 8, 0];
  const hingePos: V3 = hingeHdr ? hingeHdr.pos : [sx + 10, geom.pivotOrigin[1] - 8, 0];

  const softWires: SoftWireRun[] = [
    {
      id: 'servo-gate-servo-ribbon',
      netName: null,
      description: 'Flexible 3-wire silicone servo cable (GND, 5V, PWM signal) from 3-pin header into servo grommet.',
      diameterMm: 0.9,
      paths: [
        [pt3(hdrPos[0], hdrPos[1] + 2.54, hdrPos[2] + 3.0), pt3((hdrPos[0] + sx) * 0.5, sy + 4.0, 8.0), pt3(geom.cableGrommetPoint[0] - 1.0, geom.cableGrommetPoint[1], geom.cableGrommetPoint[2])],
        [pt3(hdrPos[0], hdrPos[1], hdrPos[2] + 3.0), pt3((hdrPos[0] + sx) * 0.5, sy + 5.2, 8.8), geom.cableGrommetPoint],
        [pt3(hdrPos[0], hdrPos[1] - 2.54, hdrPos[2] + 3.0), pt3((hdrPos[0] + sx) * 0.5, sy + 6.4, 9.6), pt3(geom.cableGrommetPoint[0] + 1.0, geom.cableGrommetPoint[1], geom.cableGrommetPoint[2])],
      ],
      colours: servoRibbonColours(spec, kinetic.servoHeaderPartId),
    },
    {
      id: 'gate-hinge-soft-lead',
      netName: kinetic.gateInNetName,
      description: 'Flexible silicone pigtail carrying current-limited LED feed onto the moving brass gate arm.',
      diameterMm: 0.85,
      paths: [
        [
          pt3(hingePos[0], hingePos[1] + 1.27, hingePos[2] + 3.0),
          pt3(hingePos[0] + 2.0, (hingePos[1] + geom.pivotOrigin[1]) * 0.5, geom.pivotOrigin[2] - 6.0),
          pt3(geom.pivotOrigin[0] - 3.2, geom.pivotOrigin[1], geom.pivotOrigin[2]),
        ],
      ],
    },
  ];

  // Sweep from closedAngleRangeDeg[0]..openAngleDeg to compute exact 3D swept keepout envelope!
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  const minSweepDeg = Math.min(kinetic.closedAngleRangeDeg[0], kinetic.closedAngleDeg);
  const maxSweepDeg = Math.max(kinetic.openAngleDeg, kinetic.closedAngleRangeDeg[1]);
  for (let deg = minSweepDeg; deg <= maxSweepDeg; deg += 2) {
    const { pose } = evaluateServoGatePose(kinetic, geom, (deg * Math.PI) / 180);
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
    r3(Math.max(6.0, z0 - 2.0)),
    r3(z1 + 2.0),
  ];

  // Build rest pose in OPEN position (openAngleDeg = +36 deg, >= 3 mm clear of stationary contact!)
  const { pose: restPose } = evaluateServoGatePose(kinetic, geom, (kinetic.openAngleDeg * Math.PI) / 180);

  // Datasheet power & torque specification:
  // 1.2 ohm 2W ballast resistor drops 0.19 V at 160 mA running current (4.81 V >= 4.80 V rated min)
  // and caps worst-case servo stall current at 5.0 / (7.14 + 1.2) = 0.60 A (+ 0.035 A Pico/LEDs = 0.635 A <= 1.0 A USB-C!)
  const ballastOhms = 1.2;
  const servoEffectiveStallOhms = 5.0 / SERVO_1143_DATASHEET.stallCurrentAmps;
  const limitedServoStallAmps = supplyVoltageV / (servoEffectiveStallOhms + ballastOhms);
  const extraAmps = 0.02 + kinetic.switchedLedPartIds.length * 0.01;
  const totalStallAmps = limitedServoStallAmps + extraAmps;
  const terminalV = supplyVoltageV - SERVO_1143_DATASHEET.runningCurrentAmps * ballastOhms;
  // Gate arm (~2.2 g brass at ~22 mm lever arm + 0.3 N contact wipe at 44 mm => ~13.7 mN*m peak vs 176.6 mN*m stall torque!)
  const requiredPeakTorqueMNm = 14.0;
  const availableTorqueMNm = SERVO_1143_DATASHEET.stallTorqueAt4V8MNm * (limitedServoStallAmps / SERVO_1143_DATASHEET.stallCurrentAmps);
  const equivRpm = SERVO_1143_DATASHEET.controlledSweepDegPerSec / 6.0; // 60 deg/s = 10 RPM

  const drive: DriveSpecification = {
    motorPartType: 'af-1143-micro-servo',
    motorDatasheetSource: SERVO_1143_DATASHEET.source,
    supplyVoltageV: r3(supplyVoltageV),
    ballastResistanceOhms: ballastOhms,
    ballastRatedWatts: 2.0,
    ballastStallWatts: r3(limitedServoStallAmps * limitedServoStallAmps * ballastOhms),
    runningCurrentAmps: r3(SERVO_1143_DATASHEET.runningCurrentAmps + extraAmps),
    stallCurrentAmps: r3(totalStallAmps),
    supplyMaxCurrentAmps: SERVO_1143_DATASHEET.requiredUsbCSupplyAmps,
    driverMaxCurrentAmps: SERVO_1143_DATASHEET.requiredUsbCSupplyAmps,
    motorTerminalVoltageV: r3(terminalV),
    minStartVoltageV: SERVO_1143_DATASHEET.minSupplyVoltageV,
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

  const bearings: BearingSpec[] = [
    {
      id: 'servo-output-spline',
      label: 'Adafruit #1143 metal-gear servo splined output shaft',
      center: geom.shaftFacePoint,
      axis: geom.pivotAxis,
      shaftRadiusMm: 2.5,
      innerRadiusMm: 2.5,
      lengthMm: 3.5,
      radialPlayMm: 0.05,
      isSlipContact: false,
      netName: null,
    },
  ];

  const intentionalContacts: IntentionalContact[] = [
    {
      id: 'servo-horn-mount',
      kind: 'bearing',
      description: 'Brass gate horn hub mounts onto the insulated servo horn spline.',
      point: geom.shaftFacePoint,
      zoneRadiusMm: 5.5,
      bodyIds: ['servo-cradle-ground', 'servo-gate-arm'],
      netName: null,
    },
    {
      id: 'gate-switch-contact',
      kind: 'slip-contact',
      description: `Gate wiper touches the stationary contact anvil on purpose in [${kinetic.closedAngleRangeDeg[0]}..${kinetic.closedAngleRangeDeg[1]}] deg to light the LEDs.`,
      point: geom.contactCenter,
      zoneRadiusMm: 4.5,
      bodyIds: ['servo-contact-anvil', 'servo-gate-arm'],
      netName: kinetic.gateOutNetName,
    },
  ];

  return {
    kind: 'servo-gate',
    title: spec.title ?? 'Pico Servo Gate Switch',
    summary:
      `Servo gate (${Math.round(geom.armLengthMm)} mm brass arm on Adafruit #1143 metal-gear micro servo, ${SERVO_1143_DATASHEET.controlledSweepDegPerSec} deg/s): ` +
      `open at +${kinetic.openAngleDeg} deg, closes bare contact in [${kinetic.closedAngleRangeDeg[0]}..${kinetic.closedAngleRangeDeg[1]}] deg to light ${kinetic.switchedLedPartIds.length} LED${kinetic.switchedLedPartIds.length === 1 ? '' : 's'}. ` +
      `Needs a 5 V >= 1.0 A USB-C supply (servo peak stall draw ${(totalStallAmps * 1000).toFixed(0)} mA; ${drive.torqueReserveRatio.toFixed(1)}x torque reserve). ` +
      `Lit means a closed path from plus to ground, not an electrical simulation.`,
    safetyNotes: [
      `Requires a 5 V >= 1.0 A USB-C power supply for the Adafruit #1143 servo's ${(totalStallAmps * 1000).toFixed(0)} mA peak stall current.`,
      'LED current limit sits in series before the bare brass gate contact; servo power runs through insulated soft cable and never crosses the contact.',
    ],
    drive,
    stationaryStructures,
    bearings,
    intentionalContacts,
    softWires,
    sweptBoxes: [sweptBox],
    restPose,
    namedFreeEnds: (() => {
      const wiperPoly = restPose.movingBodies[0]?.paths.at(-1);
      if (!wiperPoly || wiperPoly.length < 2) return [];
      return [
        { bodyId: 'servo-gate-arm', label: 'gate wiper bar -Y tip', point: wiperPoly[0] },
        { bodyId: 'servo-gate-arm', label: 'gate wiper bar +Y tip', point: wiperPoly[wiperPoly.length - 1] },
      ];
    })(),
  };
}

export type ServoGateBuildOptions = {
  armLengthMm?: number;
  ledCount?: number;
  ledColor?: KineticLedColor;
};

const SERVO_GATE_LIB_PARTS = [
  'af-1143-micro-servo',
  'af-4090-usbc-breakout',
  'kc-1x02-p2-54mm-vertical',
  'kc-1x03-p2-54mm-vertical',
  'kc-r-axial-din0414-l11-9',
];

export function makeServoGateSpec(opts: ServoGateBuildOptions = {}): Spec {
  const armLengthMm = Math.max(32, Math.min(56, Math.round(opts.armLengthMm ?? 42)));
  const ledCount = Math.max(1, Math.min(3, Math.round(opts.ledCount ?? 2)));
  const ledColor: KineticLedColor = opts.ledColor ?? 'yellow';
  const openAngleDeg = 36;
  const closedAngleDeg = 0;
  // Exact integer degree range where |L * sin(deg) - anvilOffset| <= 1.06 mm
  const maxClosedDeg = Math.max(2, Math.floor((Math.asin(2.0 / armLengthMm) * 180) / Math.PI));
  const closedAngleRangeDeg: [number, number] = [0, maxClosedDeg];

  const servoX = 36.0;
  const servoY = 12.0;
  const servoZ = 21.0;
  const gatePlaneY = r3(servoY - 33.4); // -21.4 mm
  const contactX = r3(servoX - armLengthMm); // -6.0 mm for L=42

  const switchedLedIds = Array.from({ length: ledCount }, (_, idx) => `led_g${idx + 1}`);

  const kinetic: ServoGateKineticSpec = {
    kind: 'servo-gate',
    motorPartId: 's1',
    servoHeaderPartId: 'j_servo',
    hingeFeedPartId: 'j_hinge',
    contactPostPartId: 'j_contact',
    armLengthMm,
    openAngleDeg,
    closedAngleDeg,
    closedAngleRangeDeg,
    gateInNetName: 'gate_in',
    gateOutNetName: 'gate_out',
    groundNetName: 'gnd',
    switchedLedPartIds: switchedLedIds,
  };

  const panelY = r3(gatePlaneY - 26.0); // -47.4 mm
  const frontY = r3(panelY - 14.0);     // -61.4 mm

  const parts: SpecPart[] = [
    { id: 's1', type: 'af-1143-micro-servo', pos: [servoX, servoY, servoZ], rot: [90, 0, 0], label: 'Adafruit 1143 micro servo', part_source: 'library' },
    { id: 'usb1', type: 'af-4090-usbc-breakout', pos: [-66, frontY, 0], rot: [0, 0, 360], label: 'USB-C 5V 1A in', part_source: 'library' },
    { id: 'r_lim', type: BALLAST_RESISTOR_2W.partType, pos: [-40, frontY, 2], rot: [0, 0, 360], label: '1.2 ohm 2W servo limit', part_source: 'library' },
    { id: 'u1', type: 'pico', pos: [2, frontY, 0], rot: [0, 0, 90], label: 'Raspberry Pi Pico' },
    { id: 'r_sig', type: 'resistor', pos: [38, panelY, 2], rot: [0, 0, 90], label: '330 ohm servo PWM' },
    { id: 'j_servo', type: 'kc-1x03-p2-54mm-vertical', pos: [52, r3(servoY - 10), 0], rot: [0, 0, 360], label: 'Servo 3-pin header', part_source: 'library' },
    { id: 'r_gate', type: 'resistor', pos: [18, r3(gatePlaneY - 10), 2], rot: [0, 0, 90], label: '180 ohm gate LED limit' },
    { id: 'j_hinge', type: 'kc-1x02-p2-54mm-vertical', pos: [24, r3(gatePlaneY - 10), 0], rot: [0, 0, 360], label: 'Gate soft-lead post', part_source: 'library' },
    { id: 'j_contact', type: 'kc-1x02-p2-54mm-vertical', pos: [contactX, r3(gatePlaneY - 6.0), 0], rot: [0, 0, 360], label: 'Gate contact post', part_source: 'library' },
  ];

  for (let i = 0; i < ledCount; i++) {
    parts.push({
      id: switchedLedIds[i],
      type: 'led',
      pos: [r3(contactX - 18 - i * 14), r3(gatePlaneY - 6.0), 0],
      rot: [0, 0, 360],
      label: `LED ${ledColor}`,
    });
  }

  const nets: SpecNet[] = [
    { name: 'vbus_in', insulated: true, pins: [['usb1', 'VBUS'], ['r_lim', '1']] },
    { name: 'v5_lim', insulated: true, pins: [['r_lim', '2'], ['u1', 'VBUS'], ['j_servo', '2'], ['r_gate', 'Pin 0']] },
    { name: 'pwm_raw', pins: [['u1', 'GP16'], ['r_sig', 'Pin 0']] },
    { name: 'servo_pwm', pins: [['r_sig', 'Pin 1'], ['j_servo', '3']] },
    // Current-limited side A of the bare gate switch (feeds moving gate arm via soft wire from j_hinge pin 1; pin 2 anchors to ground frame!)
    { name: 'gate_in', pins: [['r_gate', 'Pin 1'], ['j_hinge', '1']] },
    // Switched side B of the bare gate switch (stationary contact anvil -> row of LEDs!)
    {
      name: 'gate_out',
      pins: [
        ['j_contact', '1'],
        ...switchedLedIds.map((id): [string, string] => [id, 'anode']),
      ],
    },
    {
      name: 'gnd',
      pins: [
        ['usb1', 'GND'],
        ['u1', 'GND3'],
        ['u1', 'GND7'],
        ['j_servo', '1'],
        ['j_hinge', '2'],
        ...switchedLedIds.map((id): [string, string] => [id, 'cathode']),
      ],
    },
  ];

  // Also include the declarative ROADMAP Section 2 `switches` metadata so spec.switches survives open/save!
  const geom = resolveServoGateGeometry({ parts, nets }, kinetic);
  const switches = [
    {
      id: 'gate1',
      servoPartId: 's1',
      axisOrigin: geom.pivotOrigin,
      axisDirection: geom.pivotAxis,
      positions: [
        { name: 'open', angleDeg: openAngleDeg },
        { name: 'closed', angleDeg: closedAngleDeg },
      ],
      contacts: [
        {
          nets: ['gate_in', 'gate_out'],
          at: geom.contactCenter,
          closedPositions: ['closed'],
          closedAngleRangeDeg,
        },
      ],
    },
  ];

  const library: SpecLibraryMark = {
    format: 'wire-studio-library-v1',
    note: 'Uses verified real-STEP parts from public/lib/index.json.',
    parts: SERVO_GATE_LIB_PARTS,
  };

  return {
    title: `Pico Servo Gate (${armLengthMm} mm arm, ${ledCount} LED${ledCount === 1 ? '' : 's'})`,
    defaults: { wire_dia_mm: 1.0, lead_len_mm: 5.0 },
    config: { placed: true, style: 'minimal' },
    library,
    parts,
    nets,
    switches,
    kinetic,
  };
}
