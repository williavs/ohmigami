// Parametric Ferris wheel generator and kinematics (diameter 60..160 mm, 6..16 spokes, 0..12 glowing seats).
// Driven directly by a tucked N20 micro metal gearmotor (Pololu #1596, 1000:1 LP 6V, wcrl-n20-gearmotor)
// behind the right A-frame bearing (~4.5..8.8 RPM). No rubber bands, no countershaft, no big grooved wire wheels.
// Left rim carries fused +5 V; right rim carries GND. Each seat hangs on two-turn brass slip-contact eyes on inward rim pins,
// split electrically across an insulating center break with its own 470 ohm floor resistor and roof LED (~5 mA each).
import type { Spec, V3 } from '../types.ts';
import { buildControlPanelStand } from './control-panel.ts';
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
  continuousTwoTurnCollar,
  FLOOR_Z_MM,
  gearedMotorWorldShaft,
  pt3,
  r3,
  rotateAroundAxis,
  rotatePathsAroundAxis,
  wireMassAndCentroid,
} from './geometry.ts';
import {
  DEFAULT_FERRIS_FILAMENT_MM,
  filamentSpecFor,
} from './light-sticks.ts';
import type {
  BearingSpec,
  BuiltKinetic,
  FerrisWheelKineticSpec,
  IntentionalContact,
  KineticLedColor,
  KineticPose,
  KineticWireGroup,
  MountedMovingLed,
  MountedMovingPart,
  MovingWireBody,
  SweptKeepoutBox,
  SoftWireRun,
} from './types.ts';

const WHEEL_WIRE_DIA_MM = 1.0;
const TOWER_WIRE_DIA_MM = 1.6;
const AXLE_WIRE_DIA_MM = 1.6;
const SEAT_PIN_RADIUS_MM = WHEEL_WIRE_DIA_MM * 0.5;
const SEAT_EYE_INNER_RADIUS_MM = 0.80; // 0.30 mm radial play on 1.0 mm rim pin so seat stays upright
const MAX_GONDOLA_SWING_RAD = (25 * Math.PI) / 180;
const HUB_INSULATOR_HALF_GAP_MM = 3.0; // 6.0 mm insulated hub gap keeping + and GND half-axles apart
const SEAT_INSULATOR_HALF_GAP_MM = 3.5; // 7.0 mm metal-to-metal insulating break across each seat

// Real 3 V rigid LED COB filament sticks (per-length current ceiling & resistor from led_filament.json).
export const SEAT_LED_STANDIN_TYPE = 'led-filament-18-5mm';
export const SEAT_LED_STANDIN_NAME = '3 V rigid LED COB filament stick (18.5 mm, 50 mA ceiling, 330 ohm)';
export const SEAT_RESISTOR_PART_TYPE = 'kc-r-axial-din0207-l6-3m';
export const SEAT_RESISTOR_OHMS = 330;
export const SEAT_LED_CURRENT_AMPS = 0.0061;
export const SEAT_EXTRA_PARTS_MASS_GRAMS = 0.75; // COB filament stick + 1/4 W resistor + PTFE bridge & solder

/** Minimal rim half-width so the chosen 3 V COB light stick and two-turn slip eyes fit cleanly between the rims. */
export function ferrisRimHalfWidthMm(radiusMm: number, filamentLengthMm: number = DEFAULT_FERRIS_FILAMENT_MM): number {
  const minForStick = filamentLengthMm * 0.5 + 3.4;
  return r3(Math.max(minForStick, Math.max(12.2, Math.min(13.5, radiusMm * 0.21))));
}

export type FerrisWheelGeometry = {
  wheelCenter: V3;
  wheelRadiusMm: number;
  rimHalfWidthMm: number;
  towerHalfSpanYMm: number;
  couplingY: number;
  motorShaftCenter: V3;
  motorShaftTip: V3;
  motorShaftAxis: V3;
  gondolaDropMm: number;
  gondolaHalfWidthMm: number;
  gondolaHalfDepthYMm: number;
};

export function resolveFerrisWheelGeometry(
  spec: Spec,
  kinetic: FerrisWheelKineticSpec,
): FerrisWheelGeometry {
  const diameter = Math.max(60, Math.min(160, kinetic.wheelDiameterMm));
  const radius = diameter * 0.5;
  const gondolas = Math.max(0, Math.min(12, Math.round(kinetic.gondolaCount)));
  const filament = filamentSpecFor(kinetic.seatFilamentLengthMm ?? DEFAULT_FERRIS_FILAMENT_MM);
  const rimHalfWidthMm = ferrisRimHalfWidthMm(radius, filament.overallLengthMm);
  const towerHalfSpanYMm = r3(rimHalfWidthMm + 7.5);
  const chord = gondolas >= 2 ? 2 * radius * Math.sin(Math.PI / gondolas) : radius;
  const gondolaDropMm = r3(Math.min(chord * 0.62, Math.max(15.2, Math.min(16.8, Math.min(radius * 0.28, chord * 0.56)))));
  const gondolaHalfWidthMm = r3(Math.min(chord * 0.22, Math.max(5.2, Math.min(5.8, radius * 0.097))));
  const gondolaHalfDepthYMm = r3(rimHalfWidthMm - 2.7);

  const motorPart = spec.parts.find(part => part.id === kinetic.motorPartId);
  const axleZ = r3(Math.max(34.0, radius + gondolaDropMm + 6.0));
  const cx = kinetic.wheelCenterXY?.[0] ?? 0;
  const cy = kinetic.wheelCenterXY?.[1] ?? 0;
  const couplingY = r3(cy + towerHalfSpanYMm + 6.0);

  const motorShaft = motorPart
    ? gearedMotorWorldShaft(motorPart)
    : { hubCenter: pt3(cx, couplingY, axleZ), shaftStart: pt3(cx, couplingY + 6.0, axleZ), shaftTip: pt3(cx, couplingY - 4.0, axleZ), axis: [0, -1, 0] as V3, flatNormal: [0, 0, 1] as V3, bodyBoxCenter: pt3(cx, couplingY + 17.8, axleZ) };

  return {
    wheelCenter: [cx, cy, axleZ],
    wheelRadiusMm: radius,
    rimHalfWidthMm,
    towerHalfSpanYMm,
    couplingY,
    motorShaftCenter: motorShaft.hubCenter,
    motorShaftTip: motorShaft.shaftTip,
    motorShaftAxis: motorShaft.axis,
    gondolaDropMm,
    gondolaHalfWidthMm,
    gondolaHalfDepthYMm,
  };
}

/** Evaluates all moving bodies of the Ferris wheel at `wheelAngleRad` and `gondolaSwingRad`. */
export function evaluateFerrisWheelPose(
  kinetic: FerrisWheelKineticSpec,
  geom: FerrisWheelGeometry,
  wheelAngleRad: number,
  gondolaSwingRad = 0,
  circuitClosed = true,
): KineticPose {
  const [cx, cy, cz] = geom.wheelCenter;
  const axis: V3 = [0, 1, 0];
  const R = geom.wheelRadiusMm;
  const spokes = Math.max(6, Math.min(16, Math.round(kinetic.spokeCount)));
  const gondolas = Math.max(0, Math.min(12, Math.round(kinetic.gondolaCount)));
  const leftY = r3(cy - geom.rimHalfWidthMm);
  const rightY = r3(cy + geom.rimHalfWidthMm);
  const yEye = geom.gondolaHalfDepthYMm;
  const leftPinTipY = r3(cy - yEye + 1.55);
  const rightPinTipY = r3(cy + yEye - 1.55);

  const rimSegs = spokes * Math.max(4, Math.ceil(48 / spokes));
  // 1. Left half-wheel (fused PLUS via left slip bearing) + inward left rim pivot pins
  const leftPaths0: V3[][] = [
    circlePolyline([cx, leftY, cz], R, axis, rimSegs),
    [pt3(cx, cy - geom.towerHalfSpanYMm - 2.5, cz), pt3(cx, cy - HUB_INSULATOR_HALF_GAP_MM, cz)],
    continuousTwoTurnCollar([cx, leftY, cz], 1.0, axis, 0.65, 14),
  ];
  const leftJoints0: V3[] = [pt3(cx, leftY, cz)];
  for (let i = 0; i < spokes; i++) {
    const theta = (2 * Math.PI * i) / spokes;
    const rimPt = pt3(cx + Math.cos(theta) * R, leftY, cz + Math.sin(theta) * R);
    const hubPt = pt3(cx + Math.cos(theta) * 1.0, leftY, cz + Math.sin(theta) * 1.0);
    leftPaths0.push([hubPt, rimPt]);
    leftJoints0.push(rimPt);
  }

  // 2. Right half-wheel + stepped D-shaft coupling coil (GROUND via right slip bearing; rod butts at shaft tip)
  const coupling = buildShaftCouplingHub(geom.motorShaftTip, geom.motorShaftAxis, {
    wireDiameterMm: WHEEL_WIRE_DIA_MM,
    rodTurns: 0.75,
  });
  const rightPaths0: V3[][] = [
    circlePolyline([cx, rightY, cz], R, axis, rimSegs),
    [pt3(cx, cy + HUB_INSULATOR_HALF_GAP_MM, cz), coupling.rodButtPoint],
    continuousTwoTurnCollar([cx, rightY, cz], 1.0, axis, 0.65, 14),
    ...coupling.paths,
  ];
  const rightJoints0: V3[] = [pt3(cx, rightY, cz), coupling.rodButtPoint, ...coupling.joints];
  for (let i = 0; i < spokes; i++) {
    const theta = (2 * Math.PI * i) / spokes;
    const rimPt = pt3(cx + Math.cos(theta) * R, rightY, cz + Math.sin(theta) * R);
    const hubPt = pt3(cx + Math.cos(theta) * 1.0, rightY, cz + Math.sin(theta) * 1.0);
    rightPaths0.push([hubPt, rimPt]);
    rightJoints0.push(rimPt);
  }

  // L-bent inward brass pivot pins (>= 10.6 mm each: 7.8 mm rim-lapped chord + 3.6 mm inward pin, welds to rim for any spoke/seat count!)
  const lapArcRad = 7.8 / R;
  for (let g = 0; g < gondolas; g++) {
    const pinTheta = (2 * Math.PI * g) / gondolas;
    const px0 = cx + Math.cos(pinTheta) * R;
    const pz0 = cz + Math.sin(pinTheta) * R;
    const tailTheta = pinTheta - lapArcRad;
    const tailX = cx + Math.cos(tailTheta) * R;
    const tailZ = cz + Math.sin(tailTheta) * R;
    const leftPinBase = pt3(px0, leftY + 0.90, pz0);
    const rightPinBase = pt3(px0, rightY - 0.90, pz0);
    leftPaths0.push([pt3(tailX, leftY + 0.90, tailZ), leftPinBase, pt3(px0, leftPinTipY + 0.25, pz0)]);
    rightPaths0.push([pt3(tailX, rightY - 0.90, tailZ), rightPinBase, pt3(px0, rightPinTipY - 0.25, pz0)]);
    leftJoints0.push(leftPinBase);
    rightJoints0.push(rightPinBase);
  }

  // 3. Central insulating hub sleeve (non-conductive PTFE keeping + and GND half-axles apart)
  const insulatorPaths0: V3[][] = [
    [pt3(cx, cy - HUB_INSULATOR_HALF_GAP_MM - 0.8, cz), pt3(cx, cy + HUB_INSULATOR_HALF_GAP_MM + 0.8, cz)],
  ];

  // Optional legacy spoke star LEDs (empty on the default glowing-seat wheel; never stacked with seat LEDs)
  const starLedRadius = r3(Math.max(9.5, Math.min(R - geom.gondolaDropMm - 6.5, R * 0.35)));
  const rimMountedLeds: MountedMovingLed[] = kinetic.rimLeds.map(led => {
    const theta = ((2 * Math.PI * (led.spokeIndex % spokes)) / spokes) + wheelAngleRad;
    const x = cx + Math.cos(theta) * starLedRadius;
    const z = cz + Math.sin(theta) * starLedRadius;
    return {
      id: led.id,
      color: led.color,
      position: pt3(x, cy, z),
      axisDirection: [0, -1, 0],
      plusContactPoint: pt3(x, leftY, z),
      groundContactPoint: pt3(x, rightY, z),
    };
  });
  // Rim LEDs solder by their own 25 mm leads directly across the left (+) and right (-) spokes (no short cut-brass stubs).

  const leftWheelBody: MovingWireBody = {
    id: 'wheel-plus-side',
    label: 'Ferris wheel plus rim, spokes, and left seat pins',
    motionKind: 'spin',
    axisOrigin: geom.wheelCenter,
    axisDirection: axis,
    netName: kinetic.plusNetName,
    wireDiameterMm: WHEEL_WIRE_DIA_MM,
    material: 'brass',
    paths: rotatePathsAroundAxis(leftPaths0, geom.wheelCenter, axis, wheelAngleRad),
    joints: leftJoints0.map(j => rotateAroundAxis(j, geom.wheelCenter, axis, wheelAngleRad)),
    ...(rimMountedLeds.length > 0 ? { mountedLeds: rimMountedLeds } : {}),
  };

  const rightWheelBody: MovingWireBody = {
    id: 'wheel-ground-side',
    label: 'Ferris wheel ground rim, spokes, right seat pins, and direct D-shaft coupling',
    motionKind: 'spin',
    axisOrigin: geom.wheelCenter,
    axisDirection: axis,
    netName: kinetic.groundNetName,
    wireDiameterMm: WHEEL_WIRE_DIA_MM,
    material: 'brass',
    paths: rotatePathsAroundAxis(rightPaths0, geom.wheelCenter, axis, wheelAngleRad),
    joints: rightJoints0.map(j => rotateAroundAxis(j, geom.wheelCenter, axis, wheelAngleRad)),
  };

  const hubInsulatorBody: MovingWireBody = {
    id: 'wheel-hub-insulator',
    label: 'Insulating PTFE hub sleeve between plus and ground half-axles',
    motionKind: 'spin',
    axisOrigin: geom.wheelCenter,
    axisDirection: axis,
    netName: null,
    wireDiameterMm: 2.6,
    material: 'belt',
    paths: rotatePathsAroundAxis(insulatorPaths0, geom.wheelCenter, axis, wheelAngleRad),
    joints: [],
  };

  const movingBodies: MovingWireBody[] = [leftWheelBody, rightWheelBody, hubInsulatorBody];
  const poseContacts: IntentionalContact[] = [];

  // 4. Hanging seats: split electrically across an insulating break, powered via two-turn brass slip eyes
  // riding on left (+) and right (GND) rim pins. Each seat stays upright under gravity (never winds up).
  const drop = geom.gondolaDropMm;
  const hw = geom.gondolaHalfWidthMm;
  const filament = filamentSpecFor(kinetic.seatFilamentLengthMm ?? DEFAULT_FERRIS_FILAMENT_MM);
  const seatLedColor: KineticLedColor = kinetic.seatLedColor ?? 'warm-white';
  const seatLedType = kinetic.seatLedPartType ?? filament.partType;
  const seatResistorType = kinetic.seatResistorPartType ?? SEAT_RESISTOR_PART_TYPE;
  // The cell build (3.0 to 4.2 V) uses the per-length cell resistor; the USB build uses the 5 V one.
  const isCellBuild = (kinetic.powerSource ?? 'cell-18650') === 'cell-18650';
  const seatResOhms = kinetic.seatResistorOhms ?? (isCellBuild ? filament.recommendedResistorCellOhms : filament.recommendedResistor5VOhms) ?? SEAT_RESISTOR_OHMS;
  const yL = r3(cy - yEye);
  const yR = r3(cy + yEye);
  const yInsL = r3(cy - SEAT_INSULATOR_HALF_GAP_MM);
  const yInsR = r3(cy + SEAT_INSULATOR_HALF_GAP_MM);
  const stickPlusY = r3(cy - filament.solderOffsetFromCenterMm);
  const stickMinusY = r3(cy + filament.solderOffsetFromCenterMm);
  const resLeadHalfY = 5.08;

  for (let g = 0; g < gondolas; g++) {
    const seatNum = g + 1;
    const pinTheta = (2 * Math.PI * g) / gondolas;
    const pivotOrigin = rotateAroundAxis(
      pt3(cx + Math.cos(pinTheta) * R, cy, cz + Math.sin(pinTheta) * R),
      geom.wheelCenter,
      axis,
      wheelAngleRad,
    );
    const [px, , pz] = pivotOrigin;

    const roofZ = r3(pz - Math.max(2.6, drop * 0.23));
    const backTopZ = r3(pz - Math.max(5.0, drop * 0.48));
    const armZ = r3(pz - Math.max(6.4, drop * 0.63));
    const benchZ = r3(pz - Math.max(7.6, drop * 0.76));
    const floorZ = r3(pz - drop);
    const xBack = r3(px - hw);
    const xBenchFront = r3(px + hw * 0.25);
    const xFront = r3(px + hw);
    const xResOrigin = r3(px + hw * 0.55);
    const xResLead = r3(xResOrigin - 3.0);

    const leftEyeCenter: V3 = pt3(px, yL, pz);
    const rightEyeCenter: V3 = pt3(px, yR, pz);
    const leftEyeAnchor: V3 = pt3(px, yL, roofZ);
    const rightEyeAnchor: V3 = pt3(px, yR, roofZ);

    const leftEye = bearingEyeletPaths(leftEyeCenter, axis, SEAT_EYE_INNER_RADIUS_MM, WHEEL_WIRE_DIA_MM, leftEyeAnchor);
    const rightEye = bearingEyeletPaths(rightEyeCenter, axis, SEAT_EYE_INNER_RADIUS_MM, WHEEL_WIRE_DIA_MM, rightEyeAnchor);

    // 4a. Left half of seat (PLUS, net = wheel_plus): two-turn eye, V-bent roof+COB tap closed down to front post, continuous U-slats
    const seatPlusPaths0: V3[][] = [
      ...leftEye.paths,
      [pt3(xBack, yL, roofZ), pt3(xFront, yL, roofZ), pt3(xFront, yL, armZ)],
      [pt3(xBack, yL, roofZ), pt3(px, stickPlusY, roofZ), pt3(xFront, yL, roofZ)],
      [pt3(xBack, yL, roofZ), pt3(xBack, yL, benchZ), pt3(xBenchFront, yL, benchZ), pt3(xFront, yL, floorZ)],
      [pt3(xBack, yL, armZ), pt3(xFront, yL, armZ), pt3(xFront, yL, floorZ)],
      [pt3(xBack - 1.05, yInsL, backTopZ), pt3(xBack - 1.05, yL, backTopZ), pt3(xBack - 1.05, yL, benchZ), pt3(xBack - 1.05, yInsL, benchZ)],
      [pt3(xBenchFront, yInsL, benchZ), pt3(xBenchFront, yL, benchZ), pt3(xFront, yL, armZ), pt3(xFront, yInsL, armZ)],
    ];
    const seatPlusJoints0: V3[] = [
      ...leftEye.joints,
      pt3(xBack, yL, roofZ),
      pt3(xFront, yL, armZ),
      pt3(xBack, yL, benchZ),
      pt3(xBenchFront, yL, benchZ),
      pt3(px, stickPlusY, roofZ),
    ];

    // Real 3 V COB filament stick centered on the seat roof along Y (+X anode tab faces -Y plus rim via rot [0, 0, -90])
    const seatLedPos = rotateAroundAxis(pt3(px, cy, roofZ), pivotOrigin, axis, gondolaSwingRad);
    const seatLedPlusPt = rotateAroundAxis(pt3(px, stickPlusY, roofZ), pivotOrigin, axis, gondolaSwingRad);
    const seatLedMidPt = rotateAroundAxis(pt3(px, stickMinusY, roofZ), pivotOrigin, axis, gondolaSwingRad);
    const seatLed: MountedMovingLed = {
      id: `seat_led_${seatNum}`,
      color: seatLedColor,
      position: seatLedPos,
      axisDirection: [0, -1, 0],
      plusContactPoint: seatLedPlusPt,
      groundContactPoint: seatLedMidPt,
      partType: seatLedType,
      label: filament.label,
      rotationDeg: [0, 0, -90],
      swingRad: gondolaSwingRad,
      pinNets: { A: kinetic.plusNetName, K: `seat_${seatNum}_mid` },
    };

    // 4b. Right half of seat (GROUND, net = gnd): two-turn eye, closed roof+front post, continuous U-slat frames, resistor ground tap
    const seatGroundPaths0: V3[][] = [
      ...rightEye.paths,
      [pt3(xBack, yR, roofZ), pt3(xFront, yR, roofZ), pt3(xFront, yR, armZ)],
      [pt3(xBack, yR, roofZ), pt3(xBack, yR, benchZ), pt3(xBenchFront, yR, benchZ), pt3(xFront, yR, floorZ)],
      [pt3(xBack, yR, armZ), pt3(xFront, yR, armZ), pt3(xFront, yR, floorZ)],
      [pt3(xBack - 1.05, yInsR, backTopZ), pt3(xBack - 1.05, yR, backTopZ), pt3(xBack - 1.05, yR, benchZ), pt3(xBack - 1.05, yInsR, benchZ)],
      [pt3(xBenchFront, yInsR, benchZ), pt3(xBenchFront, yR, benchZ), pt3(xFront, yR, armZ), pt3(xFront, yInsR, armZ)],
      [pt3(xBack, yR, benchZ), pt3(xBack, yR, floorZ), pt3(xResLead, yR, floorZ), pt3(xResLead, r3(cy + resLeadHalfY), floorZ)],
    ];
    const seatGroundJoints0: V3[] = [
      ...rightEye.joints,
      pt3(xBack, yR, roofZ),
      pt3(xFront, yR, roofZ),
      pt3(xBack, yR, benchZ),
      pt3(xBenchFront, yR, benchZ),
      pt3(xResLead, r3(cy + resLeadHalfY), floorZ),
    ];

    const seatResistorPos = rotateAroundAxis(pt3(xResOrigin, cy, floorZ), pivotOrigin, axis, gondolaSwingRad);
    const seatResistor: MountedMovingPart = {
      id: `seat_r_${seatNum}`,
      partType: seatResistorType,
      label: `${seatResOhms} ohm 1/4 W seat ${seatNum} floor resistor`,
      position: seatResistorPos,
      rotationDeg: [0, 90, 90],
      swingRad: gondolaSwingRad,
      pinNets: { '1': `seat_${seatNum}_mid`, '2': kinetic.groundNetName },
    };

    // 4c. Series link inside seat (COB cathode tab K at +stickMinusY -> center backrest spine -> floor resistor left lead)
    const seatMidPaths0: V3[][] = [
      [
        pt3(px, stickMinusY, roofZ),
        pt3(xBack, stickMinusY, roofZ),
        pt3(xBack, cy, roofZ),
        pt3(xBack, cy, floorZ),
        pt3(xResLead, cy, floorZ),
        pt3(xResLead, r3(cy - resLeadHalfY), floorZ),
      ],
    ];
    const seatMidJoints0: V3[] = [
      pt3(px, stickMinusY, roofZ),
      pt3(xResLead, r3(cy - resLeadHalfY), floorZ),
    ];

    // 4d. Non-conductive PTFE insulating bridges tying the left (+) and right (GND) seat halves rigidly together
    const seatInsulatorPaths0: V3[][] = [
      [pt3(xFront, yInsL, armZ), pt3(xFront, yInsR, armZ)],
      [pt3(xBenchFront, yInsL, benchZ), pt3(xBenchFront, yInsR, benchZ)],
      [pt3(xBack - 1.05, yInsL, backTopZ), pt3(xBack - 1.05, yInsR, backTopZ)],
      [pt3(xBack - 1.05, yInsL, benchZ), pt3(xBack - 1.05, yInsR, benchZ)],
    ];

    movingBodies.push(
      {
        id: `seat-${seatNum}-plus`,
        label: `Seat ${seatNum} left frame (plus, two-turn slip eye, roof, bench)`,
        motionKind: 'pendulum',
        axisOrigin: pivotOrigin,
        axisDirection: axis,
        netName: kinetic.plusNetName,
        wireDiameterMm: WHEEL_WIRE_DIA_MM,
        material: 'brass',
        paths: rotatePathsAroundAxis(seatPlusPaths0, pivotOrigin, axis, gondolaSwingRad),
        joints: seatPlusJoints0.map(j => rotateAroundAxis(j, pivotOrigin, axis, gondolaSwingRad)),
        mountedLeds: [seatLed],
      },
      {
        id: `seat-${seatNum}-ground`,
        label: `Seat ${seatNum} right frame (ground, two-turn slip eye, roof, bench)`,
        motionKind: 'pendulum',
        axisOrigin: pivotOrigin,
        axisDirection: axis,
        netName: kinetic.groundNetName,
        wireDiameterMm: WHEEL_WIRE_DIA_MM,
        material: 'brass',
        paths: rotatePathsAroundAxis(seatGroundPaths0, pivotOrigin, axis, gondolaSwingRad),
        joints: seatGroundJoints0.map(j => rotateAroundAxis(j, pivotOrigin, axis, gondolaSwingRad)),
        mountedParts: [seatResistor],
      },
      {
        id: `seat-${seatNum}-mid`,
        label: `Seat ${seatNum} series link (LED cathode to ${seatResOhms} ohm floor resistor)`,
        motionKind: 'pendulum',
        axisOrigin: pivotOrigin,
        axisDirection: axis,
        netName: `seat_${seatNum}_mid`,
        wireDiameterMm: WHEEL_WIRE_DIA_MM,
        material: 'brass',
        paths: rotatePathsAroundAxis(seatMidPaths0, pivotOrigin, axis, gondolaSwingRad),
        joints: seatMidJoints0.map(j => rotateAroundAxis(j, pivotOrigin, axis, gondolaSwingRad)),
      },
      {
        id: `seat-${seatNum}-insulator`,
        label: `Seat ${seatNum} insulating PTFE center bridge`,
        motionKind: 'pendulum',
        axisOrigin: pivotOrigin,
        axisDirection: axis,
        netName: null,
        wireDiameterMm: 1.8,
        material: 'belt',
        paths: rotatePathsAroundAxis(seatInsulatorPaths0, pivotOrigin, axis, gondolaSwingRad),
        joints: [],
      },
    );

    poseContacts.push(
      {
        id: `seat-${seatNum}-slip-plus`,
        kind: 'slip-contact',
        description: `Seat ${seatNum} left two-turn brass eye sliding on left plus rim pin.`,
        point: leftEyeCenter,
        zoneRadiusMm: 2.4,
        bodyIds: ['wheel-plus-side', `seat-${seatNum}-plus`],
        netName: kinetic.plusNetName,
      },
      {
        id: `seat-${seatNum}-slip-ground`,
        kind: 'slip-contact',
        description: `Seat ${seatNum} right two-turn brass eye sliding on right ground rim pin.`,
        point: rightEyeCenter,
        zoneRadiusMm: 2.4,
        bodyIds: ['wheel-ground-side', `seat-${seatNum}-ground`],
        netName: kinetic.groundNetName,
      },
    );
  }

  return {
    primaryAngleRad: wheelAngleRad,
    gondolaSwingRad,
    movingBodies,
    circuitClosed,
    poseContacts,
  };
}

export function buildFerrisWheelKinetic(
  spec: Spec,
  kinetic: FerrisWheelKineticSpec,
  supplyVoltageV = 5.0,
): BuiltKinetic {
  const geom = resolveFerrisWheelGeometry(spec, kinetic);
  const [cx, cy, cz] = geom.wheelCenter;
  const R = geom.wheelRadiusMm;
  const gondolas = Math.max(0, Math.min(12, Math.round(kinetic.gondolaCount)));
  const leftTowerY = r3(cy - geom.towerHalfSpanYMm);
  const rightTowerY = r3(cy + geom.towerHalfSpanYMm);
  const footSpreadX = r3(Math.max(24.0, R * 0.56));

  const leftBearingCenter: V3 = [cx, leftTowerY, cz];
  const rightBearingCenter: V3 = [cx, rightTowerY, cz];
  const leftEyelet = bearingEyeletPaths(
    leftBearingCenter,
    [0, 1, 0],
    1.05,
    TOWER_WIRE_DIA_MM,
    [cx, leftTowerY, cz - 3.2],
  );
  const rightEyelet = bearingEyeletPaths(
    rightBearingCenter,
    [0, 1, 0],
    1.05,
    TOWER_WIRE_DIA_MM,
    [cx, rightTowerY, cz - 3.2],
  );

  const anchorPart = spec.parts.find(part => part.id === kinetic.plusTowerAnchorPartId);
  const buildBracedTower = (ty: number, signY: -1 | 1) => {
    const apex: V3 = pt3(cx, ty, cz - 3.2);
    // Keep inner foot >= 5.5 mm clear of the wheel rim (-2.0 inward) and splay outward (+6.2) for a 4.1 mm mid-brace (bends 3.3 mm >= 3 mm!)
    const fIn: V3 = pt3(cx - footSpreadX, ty - signY * 2.0, FLOOR_Z_MM);
    const rIn: V3 = pt3(cx + footSpreadX, ty - signY * 2.0, FLOOR_Z_MM);
    const fOut: V3 = pt3(cx - footSpreadX, ty + signY * 6.2, FLOOR_Z_MM);
    const rOut: V3 = pt3(cx + footSpreadX, ty + signY * 6.2, FLOOR_Z_MM);
    const mFIn: V3 = pt3((cx + fIn[0]) * 0.5, (ty + fIn[1]) * 0.5, (apex[2] + FLOOR_Z_MM) * 0.5);
    const mRIn: V3 = pt3((cx + rIn[0]) * 0.5, (ty + rIn[1]) * 0.5, (apex[2] + FLOOR_Z_MM) * 0.5);
    const mFOut: V3 = pt3((cx + fOut[0]) * 0.5, (ty + fOut[1]) * 0.5, (apex[2] + FLOOR_Z_MM) * 0.5);
    const mROut: V3 = pt3((cx + rOut[0]) * 0.5, (ty + rOut[1]) * 0.5, (apex[2] + FLOOR_Z_MM) * 0.5);
    return {
      apex,
      footFront: fOut,
      footRear: rOut,
      paths: [
        [fIn, mFIn, apex, mRIn, rIn],
        [fOut, mFOut, apex, mROut, rOut],
        [mFIn, mRIn, mROut, mFOut, mFIn],
      ] as V3[][],
      joints: [fIn, rIn, fOut, rOut, mFOut, mROut, apex] as V3[],
    };
  };

  const leftBuilt = buildBracedTower(leftTowerY, -1);
  const leftFootFront = leftBuilt.footFront;
  const leftApexBelow = leftBuilt.apex;
  const leftFootRear = leftBuilt.footRear;
  const leftTowerPaths: V3[][] = [...leftEyelet.paths, ...leftBuilt.paths];
  const leftTowerJoints: V3[] = [...leftEyelet.joints, ...leftBuilt.joints];
  // Physical + feed strap from left A-frame front foot directly to ptc_wheel Pin 2 upper leg (closes supply + to left slip bearing)
  if (anchorPart) {
    const pinX = r3(anchorPart.pos[0] + (anchorPart.type.startsWith('kc-ptc-') ? 2.55 : 0));
    const pinY = r3(anchorPart.pos[1] + (anchorPart.type.startsWith('kc-ptc-') ? -0.9 : 0));
    const pinZ = r3(anchorPart.pos[2] - 0.2);
    const kneeFloor = pt3(pinX, leftFootFront[1], FLOOR_Z_MM);
    const kneeOut = pt3(pinX, r3(pinY + 3.4), FLOOR_Z_MM);
    const kneeUp = pt3(pinX, r3(pinY + 3.4), pinZ);
    const pinHit = pt3(pinX, pinY, pinZ);
    leftTowerPaths.push([leftFootFront, kneeFloor, kneeOut, kneeUp, pinHit]);
    leftTowerJoints.push(leftFootFront, pinHit);
  }

  const rightBuilt = buildBracedTower(rightTowerY, 1);
  const rightFootFront = rightBuilt.footFront;
  const rightApexBelow = rightBuilt.apex;
  const rightFootRear = rightBuilt.footRear;
  const motorPart = spec.parts.find(part => part.id === kinetic.motorPartId);
  const motorWrap = motorPart
    ? buildGearedMotorWrap(motorPart, {
        floorZMm: FLOOR_Z_MM,
        dropFeet: false,
        wireRadiusClearMm: TOWER_WIRE_DIA_MM * 0.5 + 0.05,
      })
    : { paths: [], joints: [], collarCorners: [] };
  const motorTiePaths: V3[][] = [];
  if (motorWrap.collarCorners.length >= 2) {
    // Solder the tucked N20 motor wrap directly onto the right A-frame tower legs, stepping around the gearbox flat side
    const frontCollar = motorWrap.collarCorners[1]; // closer to tower (-Y)
    const rearCollar = motorWrap.collarCorners[0];  // rear (+Y)
    const midF: V3 = pt3((cx + rightFootFront[0]) * 0.5, (rightTowerY + rightFootFront[1]) * 0.5, (rightApexBelow[2] + FLOOR_Z_MM) * 0.5);
    const midR: V3 = pt3((cx + rightFootRear[0]) * 0.5, (rightTowerY + rightFootRear[1]) * 0.5, (rightApexBelow[2] + FLOOR_Z_MM) * 0.5);
    const kneeL: V3 = pt3(frontCollar[0][0], rightTowerY, frontCollar[0][2]);
    const kneeR: V3 = pt3(frontCollar[1][0], rightTowerY, frontCollar[1][2]);
    motorTiePaths.push(
      [rightApexBelow, kneeL, frontCollar[0]],
      [rightApexBelow, kneeR, frontCollar[1]],
      [midF, rearCollar[0]],
      [midR, rearCollar[1]],
    );
  }
  const rightTowerPaths: V3[][] = [...rightEyelet.paths, ...rightBuilt.paths, ...motorWrap.paths, ...motorTiePaths];
  const rightTowerJoints: V3[] = [...rightEyelet.joints, ...rightBuilt.joints, ...motorWrap.joints];
  // Physical ground return bus along the wood floor from right A-frame rear foot to led_t2 cathode upper leg (5 mm above tip)
  const gndTiePart = spec.parts.find(p => p.id === 'led_t2') ?? spec.parts.find(p => p.id === 'led_t1');
  if (gndTiePart && gndTiePart.type === 'led') {
    const pinX = r3(gndTiePart.pos[0] - 1.27);
    const pinY = r3(gndTiePart.pos[1]);
    const pinZ = r3(gndTiePart.pos[2] + 2.5);
    // The bus runs 6 mm right of the rear foot. When the foot sits almost under the LED leg the bus column would
    // leave a jog under 3 mm to reach the leg: then the foot goes straight into the leg's own column (no jog).
    const footBusX = rightFootRear[0] + 6.0;
    const busX = footBusX >= pinX + 3.0 || footBusX <= pinX ? r3(Math.max(footBusX, pinX)) : pinX;
    const c1 = pt3(busX, rightFootRear[1], FLOOR_Z_MM);
    const c2 = pt3(busX, r3(pinY + 4.5), FLOOR_Z_MM);
    const c3 = pt3(pinX, r3(pinY + 4.5), FLOOR_Z_MM);
    const c4 = pt3(pinX, r3(pinY + 4.5), pinZ);
    const pinHit = pt3(pinX, pinY, pinZ);
    rightTowerPaths.push([rightFootRear, c1, c2, c3, c4, pinHit]);
    rightTowerJoints.push(rightFootRear, pinHit);
  }

  const stationaryStructures: KineticWireGroup[] = [
    {
      id: 'ferris-tower-plus',
      label: 'Left A-frame tower (fused plus to left slip bearing)',
      netName: kinetic.plusNetName,
      wireDiameterMm: TOWER_WIRE_DIA_MM,
      material: 'pwr',
      paths: leftTowerPaths,
      joints: leftTowerJoints,
      connectSegments: [
        [leftFootFront, leftApexBelow],
        [leftFootRear, leftApexBelow],
      ],
    },
    {
      id: 'ferris-tower-ground',
      label: 'Right A-frame tower and tucked N20 gearmotor wrap (ground to right slip bearing)',
      netName: kinetic.groundNetName,
      wireDiameterMm: TOWER_WIRE_DIA_MM,
      material: 'gnd',
      paths: rightTowerPaths,
      joints: rightTowerJoints,
      connectSegments: [
        [rightFootFront, rightApexBelow],
        [rightFootRear, rightApexBelow],
      ],
    },
    ...(buildControlPanelStand(spec, 'ferris') ? [buildControlPanelStand(spec, 'ferris')!] : []),
  ];

  const restPose = evaluateFerrisWheelPose(kinetic, geom, 0, 0, true);

  // Physical mass & peak torque including full seat weight (brass + floor resistor + roof LED + PTFE bridge)
  const wheelBrassPaths = restPose.movingBodies
    .filter(body => body.material === 'brass' && body.motionKind === 'spin')
    .flatMap(body => body.paths);
  const wheelBrassGrams = wireMassAndCentroid(wheelBrassPaths, WHEEL_WIRE_DIA_MM).massGrams;

  const seat1BrassPaths = restPose.movingBodies
    .filter(body => body.material === 'brass' && body.id.startsWith('seat-1-'))
    .flatMap(body => body.paths);
  const singleSeatBrassGrams = seat1BrassPaths.length > 0
    ? wireMassAndCentroid(seat1BrassPaths, WHEEL_WIRE_DIA_MM).massGrams
    : 1.0;
  const singleSeatGrams = gondolas > 0 ? singleSeatBrassGrams + SEAT_EXTRA_PARTS_MASS_GRAMS : 0;
  const allSeatsGrams = gondolas * singleSeatGrams;
  const rimLedMassGrams = kinetic.rimLeds.length * 0.32;
  const totalRotatingGrams = wheelBrassGrams + allSeatsGrams + rimLedMassGrams;

  // Worst unbalance: 1 missing seat (or +0.5 g build tolerance) at rim pivot radius R
  const unbalanceMassGrams = gondolas > 0 ? singleSeatGrams + 0.5 : 0.8;
  const unbalanceForceN = (unbalanceMassGrams / 1000) * GRAVITY_M_PER_S2;
  const unbalanceTorqueMNm = unbalanceForceN * Math.max(10, R);

  // Main axle bearing friction (total rotating weight, ZERO rubber band radial pre-tension!)
  const bearingNormalN = (totalRotatingGrams / 1000) * GRAVITY_M_PER_S2;
  const bearingFrictionMNm = BRASS_BEARING_FRICTION_COEFF * bearingNormalN * (AXLE_WIRE_DIA_MM * 0.5);

  // Slip-eye pivot friction: each seat's two-turn brass eyes turn 1 full revolution per wheel turn on 1.0 mm rim pins
  const seatPivotFrictionMNm =
    gondolas * BRASS_BEARING_FRICTION_COEFF * ((singleSeatGrams / 1000) * GRAVITY_M_PER_S2) * SEAT_PIN_RADIUS_MM;

  const requiredPeakTorqueMNm = unbalanceTorqueMNm + bearingFrictionMNm + seatPivotFrictionMNm;

  const ctrlDraw = kinetic.controlMode === 'pico-knob' ? 0.045 : kinetic.controlMode === 'switch' ? 0.0 : 0.010;
  const towerLedDraw = 0.010;
  const filament = filamentSpecFor(kinetic.seatFilamentLengthMm ?? DEFAULT_FERRIS_FILAMENT_MM);
  const isCell = supplyVoltageV <= 4.3;
  const perSeatCurrentAmps = ((isCell ? filament.operatingCurrent3_7VMa : filament.operatingCurrent5VMa) ?? 15) / 1000;
  const seatLedDraw = gondolas * perSeatCurrentAmps;
  const rimLedDraw = kinetic.rimLeds.length * 0.005;
  const drive = computeGearedDriveSpecification({
    supplyVoltageV,
    powerSource: isCell ? 'cell-18650' : 'usb-5v',
    controlMode: kinetic.controlMode,
    ratioKey: '1000:1',
    ballastResistanceOhms: GEARED_LIMIT_RESISTOR_2W.highRatioResistanceOhms,
    requiredPeakTorqueMNm,
    extraCircuitCurrentAmps: ctrlDraw + towerLedDraw + seatLedDraw + rimLedDraw,
    hangingPartRadiusMm: R,
    couplingDiameterMm: 4.6,
    separateLoadBearing: true,
    shaftSideLoadNote:
      'Dual stationary A-frame brass eyelet bearings carry 100% of wheel and seat weight; Pololu #1596 1000:1 (12.5 mm gearbox) 3 mm D-shaft transmits pure torque behind the right bearing.',
    extraCellNote: filament.cellEmptyBehavior,
  });

  const maxSwingExtent = Math.sin(MAX_GONDOLA_SWING_RAD) * geom.gondolaDropMm + geom.gondolaHalfWidthMm + 2.0;
  const sweptWheelBox: SweptKeepoutBox = [
    r3(cx - R - maxSwingExtent),
    r3(cx + R + maxSwingExtent),
    r3(leftTowerY + 2.2),
    r3(rightTowerY - 2.2),
    r3(cz - R - geom.gondolaDropMm - 2.0),
    r3(cz + R + 3.0),
  ];
  const sweptCouplingBox: SweptKeepoutBox = [
    r3(cx - 5.5),
    r3(cx + 5.5),
    r3(rightTowerY - 1.0),
    r3(geom.couplingY + 3.0),
    r3(cz - 5.5),
    r3(cz + 5.5),
  ];

  const bearings: BearingSpec[] = [
    {
      id: 'bearing-left-plus',
      label: 'Left brass eyelet slip bearing (fused plus)',
      center: leftBearingCenter,
      axis: [0, 1, 0],
      shaftRadiusMm: AXLE_WIRE_DIA_MM * 0.5,
      innerRadiusMm: 1.05,
      lengthMm: 3.2,
      radialPlayMm: 0.25,
      isSlipContact: true,
      netName: kinetic.plusNetName,
    },
    {
      id: 'bearing-right-ground',
      label: 'Right brass eyelet slip bearing (ground)',
      center: rightBearingCenter,
      axis: [0, 1, 0],
      shaftRadiusMm: AXLE_WIRE_DIA_MM * 0.5,
      innerRadiusMm: 1.05,
      lengthMm: 3.2,
      radialPlayMm: 0.25,
      isSlipContact: true,
      netName: kinetic.groundNetName,
    },
  ];

  const intentionalContacts: IntentionalContact[] = [
    {
      id: 'slip-plus',
      kind: 'slip-contact',
      description: 'Left brass eyelet bearing feeds fused plus into the left half-axle and rim.',
      point: leftBearingCenter,
      zoneRadiusMm: 4.5,
      bodyIds: ['ferris-tower-plus', 'wheel-plus-side'],
      netName: kinetic.plusNetName,
    },
    {
      id: 'slip-ground',
      kind: 'slip-contact',
      description: 'Right brass eyelet bearing returns ground from the right half-axle and rim.',
      point: rightBearingCenter,
      zoneRadiusMm: 8.0,
      bodyIds: ['ferris-tower-ground', 'wheel-ground-side'],
      netName: kinetic.groundNetName,
    },
    {
      id: 'ferris-dshaft-coupling',
      kind: 'shaft-coupling',
      description: 'Direct D-shaft coupling connecting the Pololu #1596 1000:1 N20 3 mm D-shaft to the grounded right half-axle.',
      point: [cx, geom.couplingY, cz],
      zoneRadiusMm: 9.0,
      bodyIds: ['ferris-tower-ground', 'wheel-ground-side'],
      netName: kinetic.groundNetName,
    },
  ];

  void anchorPart;

  const seatResOhms = kinetic.seatResistorOhms ?? (isCell ? filament.recommendedResistorCellOhms : filament.recommendedResistor5VOhms) ?? SEAT_RESISTOR_OHMS;
  // Flexible sleeved 24 AWG motor leads running cleanly along the base under the wheel and up the rear right tower leg to hub motor tabs tab_a/tab_b
  const softWires: SoftWireRun[] = [];
  const jMot = kinetic.motorHeaderPartId ? spec.parts.find(p => p.id === kinetic.motorHeaderPartId) : undefined;
  if (jMot && motorPart) {
    const jx = jMot.pos[0], jy = jMot.pos[1], jz = jMot.pos[2];
    const mx = motorPart.pos[0], my = motorPart.pos[1] - 0.75, mz = motorPart.pos[2];
    const legFootX = rightFootRear[0] + 2.0;
    const legFootY = rightFootRear[1] + 2.5;
    softWires.push({
      id: 'ferris-motor-sleeved-leads',
      netName: null,
      description: 'Two 24 AWG sleeved hookup wires (v_motor, m_drain) from base header j_mot up the right A-frame leg to hub N20 tabs tab_a/tab_b.',
      diameterMm: 1.2,
      colours: ['red', 'black'],
      paths: [
        [
          pt3(jx, jy + 1.27, jz + 1.5),
          pt3(jx, jy + 1.27, FLOOR_Z_MM + 4.0),
          pt3(legFootX, legFootY, FLOOR_Z_MM + 4.0),
          pt3(mx - 3.45, my, mz),
        ],
        [
          pt3(jx, jy - 1.27, jz + 1.5),
          pt3(jx, jy - 1.27, FLOOR_Z_MM + 2.5),
          pt3(legFootX + 2.0, legFootY + 1.5, FLOOR_Z_MM + 2.5),
          pt3(mx + 3.45, my, mz),
        ],
      ],
    });
  }

  // Seat light stick current at the real supply: cell (3.0 to 4.2 V) through its resistor, or 5 V USB-C.
  const seatStick = isCell
    ? (() => {
        const maAt = (v: number) => (Math.max(0, v - filament.forwardDropV) / seatResOhms) * 1000;
        return {
          summary: `${maAt(3.0).toFixed(1)} to ${maAt(4.2).toFixed(1)} mA each as the cell runs 3.0 to 4.2 V (${maAt(4.2) <= (filament.maxCurrentMa ?? 50) ? 'under' : 'OVER'} the ${filament.maxCurrentMa} mA ceiling)`,
          note: `${maAt(3.0).toFixed(1)} mA at 3.0 V, ${maAt(3.7).toFixed(1)} mA at 3.7 V, ${maAt(4.2).toFixed(1)} mA at 4.2 V (${filament.maxCurrentMa} mA ceiling)` +
            (maAt(3.0) <= 0 ? `; the ${filament.forwardDropV.toFixed(1)} V stick is out at 3.0 V and lights from ${filament.forwardDropV.toFixed(1)} V up` : ''),
        };
      })()
    : (() => {
        const ma = (Math.max(0, 5.0 - filament.forwardDropV) / seatResOhms) * 1000;
        return { summary: `${ma.toFixed(1)} mA each`, note: `${ma.toFixed(1)} mA at 5.0 V (${filament.maxCurrentMa} mA ceiling)` };
      })();
  const supplyText = isCell ? 'one 18650 cell, 3.0 to 4.2 V' : '5 V USB-C';
  return {
    kind: 'ferris-wheel',
    title: spec.title ?? 'Brass Ferris Wheel',
    summary:
      `Ferris wheel (${Math.round(R * 2)} mm, ${kinetic.spokeCount} spokes, ${gondolas} seats, rims ${(geom.rimHalfWidthMm * 2).toFixed(1)} mm apart): ` +
      `${drive.outputRpm.toFixed(1)} RPM direct drive from tucked Pololu #1596 1000:1 LP 6V N20 gearmotor ` +
      `(${drive.torqueReserveRatio.toFixed(1)}x torque reserve with ${allSeatsGrams.toFixed(1)} g seat load). ` +
      `Each seat carries a real ${filament.overallLengthMm} mm 3 V COB light stick (${filament.maxCurrentMa} mA ceiling) with its own ` +
      `${seatResOhms} ohm floor resistor (${seatStick.summary}) powered through two-turn slip eyes behind a 250 mA PTC polyfuse.`,
    safetyNotes: [
      `Fused plus from ${supplyText} (250 mA resettable PTC polyfuse) enters left slip bearing; ground returns on right slip bearing; PTFE hub sleeve keeps plus and ground 6 mm apart.`,
      `Each seat hangs on two-turn brass slip eyes with a 7 mm insulating center break, a ${filament.overallLengthMm} mm 3 V COB light stick (${filament.maxCurrentMa} mA ceiling), and its own ${seatResOhms} ohm floor resistor (${seatStick.note}).`,
      `Direct-drive ${drive.outputRpm.toFixed(1)} RPM (Pololu #1596 1000:1, 12.5 mm gearbox) with 1803BK speed board and 22 ohm 2 W current limiter: ${(drive.stallCurrentAmps * 1000).toFixed(0)} mA worst-case stall at ${drive.supplyMaxVoltageV ?? 4.2} V${isCell ? ' cell' : ' USB-C'} (<= 500 mA), ${drive.ballastStallWatts.toFixed(2)} W limiter heat, and ${drive.stalledOutputTorqueMNm?.toFixed(1)} mN*m finger-stop torque (<= ${drive.gearboxTorqueLimitMNm?.toFixed(0)} mN*m Pololu gear limit). Check the labels printed under your board before you solder.`,
    ],
    drive,
    stationaryStructures,
    bearings,
    intentionalContacts,
    softWires,
    sweptBoxes: [sweptWheelBox, sweptCouplingBox],
    restPose,
    namedFreeEnds: (() => {
      const ends: { bodyId: string; label: string; point: V3 }[] = [];
      const plusBody = restPose.movingBodies.find(b => b.id === 'wheel-plus-side');
      const gndBody = restPose.movingBodies.find(b => b.id === 'wheel-ground-side');
      if (plusBody && plusBody.paths[1]?.length) {
        ends.push({ bodyId: 'wheel-plus-side', label: 'plus-side axle outer journal end', point: plusBody.paths[1][0] });
      }
      const rimPinY = r3(geom.rimHalfWidthMm - 4.5);
      for (let g = 0; g < gondolas; g++) {
        const theta = (2 * Math.PI * g) / gondolas;
        const px = r3(cx + Math.cos(theta) * R);
        const pz = r3(cz + Math.sin(theta) * R);
        ends.push(
          { bodyId: 'wheel-plus-side', label: `seat ${g + 1} plus rim hanger pin`, point: pt3(px, cy - rimPinY, pz) },
          { bodyId: 'wheel-ground-side', label: `seat ${g + 1} ground rim hanger pin`, point: pt3(px, cy + rimPinY, pz) },
        );
      }
      if (gndBody) {
        // wheel-ground-side inner axle end enters wheel-hub-insulator (already checked by insulating bridge rule)
      }
      return ends;
    })(),
  };
}
