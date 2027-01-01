// Simplified Brass Wire Helicopter sculpture driven directly by a tucked N20 micro metal gearmotor
// (Pololu #1097, 150:1 LP 6V, wcrl-n20-gearmotor) standing upright on the main rotor axis inside the slim cabin.
// No rubber bands, no countershaft, no grooved wheels. Dual brass roof bearings carry rotor weight and side bumps;
// the 3 mm D-shaft couples straight to the vertical rotor mast. Tail rotor stands still. Desk sculpture: does not fly.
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
import { filamentSpecFor } from './light-sticks.ts';
import type {
  BearingSpec,
  BuiltKinetic,
  HelicopterKineticSpec,
  IntentionalContact,
  KineticLedColor,
  KineticPose,
  KineticWireGroup,
  MountedMovingLed,
  MountedMovingPart,
  MovingWireBody,
  SweptKeepoutBox,
} from './types.ts';

const FRAME_WIRE_DIA_MM = 1.2;
const BLADE_WIRE_DIA_MM = 1.0;
const MAST_WIRE_DIA_MM = 1.6;
export const HELI_SLIP_RING_RADIUS_MM = 5.5;           // Ø 11.0 mm brass + slip ring (4.2 mm PTFE/air gap from 1.6 mm grounded mast!)
export const HELI_SLIP_CONTACT_MAX_RPM = 260;          // 0.15 m/s dry brass-on-brass chatter ceiling on Ø 11.0 mm ring
export const HELI_RECOMMENDED_MAX_RPM = 60;            // quiet display range (Pololu #1097 150:1 at 3.0-4.2 V runs ~41-58 RPM!)
export const HELI_BLADE_RESISTOR_TYPE = 'kc-r-axial-din0207-l6-3m';
const RESISTOR_SIDE_STEP_MM = 3;
const BLADE_STICK_AND_RES_MASS_G = 0.60;               // ~0.35 g COB stick + ~0.25 g 1/4 W resistor per blade

export type HelicopterGeometry = {
  scale: number;
  centerY: number;
  noseX: number;
  fuselageLengthMm: number;
  fuselageMidZ: number;
  fuselageHalfYMm: number;
  fuselageHalfZMm: number;
  mastX: number;
  couplingZ: number;
  lowerBearingZ: number;
  upperBearingZ: number;
  slipRingZ: number;
  rotorHubZ: number;
  rotorRadiusMm: number;
  bladeCount: number;
  bladeFilamentLengthMm: 18.5 | 26 | 38;
  bladeStickCenterR: number;
  boomStartX: number;
  boomEndX: number;
  tailRotorCenter: V3;
  tailRotorRadiusMm: number;
  finTopPoint: V3;
  motorShaftCenter: V3;
  motorShaftTip: V3;
  motorShaftAxis: V3;
};

function fuselageCrossSection(
  u: number,
  maxHalfY: number,
  maxHalfZ: number,
  midZ: number,
): { ry: number; rzUp: number; rzDown: number; zc: number } {
  if (u <= 0.42) {
    const t = Math.max(0.03, u / 0.42);
    const s = Math.sin((Math.PI * t) * 0.5);
    return {
      ry: maxHalfY * Math.pow(s, 0.72),
      rzUp: maxHalfZ * Math.pow(s, 0.76),
      rzDown: maxHalfZ * Math.pow(s, 0.64),
      zc: midZ,
    };
  }
  const t = (u - 0.42) / 0.58;
  const c = 0.5 * (1 + Math.cos(Math.PI * t));
  const tailHalf = 7.2;
  return {
    ry: tailHalf + (maxHalfY - tailHalf) * Math.pow(c, 0.75),
    rzUp: tailHalf + (maxHalfZ - tailHalf) * Math.pow(c, 0.72),
    rzDown: tailHalf + (maxHalfZ - tailHalf) * Math.pow(c, 0.95),
    zc: midZ + 4.0 * Math.pow(t, 1.2),
  };
}

function fuselagePoint(geom: HelicopterGeometry, u: number, angleRad: number): V3 {
  const { ry, rzUp, rzDown, zc } = fuselageCrossSection(
    u,
    geom.fuselageHalfYMm,
    geom.fuselageHalfZMm,
    geom.fuselageMidZ,
  );
  const x = geom.noseX + geom.fuselageLengthMm * u;
  const y = geom.centerY + ry * Math.cos(angleRad);
  const sinA = Math.sin(angleRad);
  const z = zc + (sinA >= 0 ? rzUp * sinA : rzDown * sinA);
  return pt3(x, y, z);
}

/** Closed round-ended wire rotor blade loop in local rotor frame (hub at origin, axis +Z). */
function buildRoundEndedRotorBladePaths(
  rotorCenter: V3,
  rotorRadiusMm: number,
  bladeCount: number,
  bladeHalfChordMm: number,
  pitchDeg: number,
): { paths: V3[][]; joints: V3[] } {
  const [mx, my, mz] = rotorCenter;
  const innerArcCenterR = 11.0;
  const outerArcCenterR = Math.max(innerArcCenterR + 8.0, rotorRadiusMm - bladeHalfChordMm);
  const pitchRad = (pitchDeg * Math.PI) / 180;
  const cosP = Math.cos(pitchRad);
  const sinP = Math.sin(pitchRad);
  const paths: V3[][] = [];
  const joints: V3[] = [];

  for (let b = 0; b < bladeCount; b++) {
    const bladeAzimuth = (2 * Math.PI * b) / bladeCount;
    const cosA = Math.cos(bladeAzimuth);
    const sinA = Math.sin(bladeAzimuth);

    const bladePt = (radialMm: number, chordOffsetMm: number): V3 => {
      const wy = chordOffsetMm * cosP;
      const wz = chordOffsetMm * sinP;
      return pt3(
        mx + radialMm * cosA - wy * sinA,
        my + radialMm * sinA + wy * cosA,
        mz + wz,
      );
    };

    const arcSteps = 8;
    const loop: V3[] = [];
    for (let i = 0; i <= arcSteps; i++) {
      const t = -Math.PI * 0.5 + (Math.PI * i) / arcSteps;
      loop.push(bladePt(outerArcCenterR + bladeHalfChordMm * Math.cos(t), bladeHalfChordMm * Math.sin(t)));
    }
    for (let i = 0; i <= arcSteps; i++) {
      const t = Math.PI * 0.5 + (Math.PI * i) / arcSteps;
      loop.push(bladePt(innerArcCenterR + bladeHalfChordMm * Math.cos(t), bladeHalfChordMm * Math.sin(t)));
    }
    loop.push(loop[0]);
    paths.push(loop);

    // One continuous central blade spar from 2-turn hub collar (r = 1.0) straight out to outer tip
    paths.push([bladePt(1.0, 0), bladePt(outerArcCenterR + bladeHalfChordMm, 0)]);
    joints.push(bladePt(1.0, 0), bladePt(innerArcCenterR - bladeHalfChordMm, 0), bladePt(outerArcCenterR + bladeHalfChordMm, 0));
  }

  return { paths, joints };
}

export function resolveHelicopterGeometry(
  spec: Spec,
  kinetic: HelicopterKineticSpec,
): HelicopterGeometry {
  const scale = Math.max(0.85, Math.min(1.25, kinetic.bodyScale));
  const bladeCount = Math.max(2, Math.min(4, Math.round(kinetic.bladeCount)));
  const rotorRadiusMm = Math.max(48, Math.min(80, kinetic.rotorRadiusMm));

  const motorPart = spec.parts.find(part => part.id === kinetic.motorPartId);
  // N20 micro metal gearmotor stands upright directly under the main rotor mast inside the slim fuselage
  const motorShaft = motorPart ? gearedMotorWorldShaft(motorPart) : null;
  const mastX = motorShaft ? r3(motorShaft.hubCenter[0]) : -18.0;
  const centerY = motorShaft ? r3(motorShaft.hubCenter[1]) : 0;
  const couplingZ = motorShaft ? r3(motorShaft.hubCenter[2]) : 45.8;
  const shaftTipZ = motorShaft ? r3(motorShaft.shaftTip[2]) : 49.8;

  // Slimmer, cleaner fuselage now that bands, countershaft, and 26 mm pulleys are gone!
  const fuselageHalfYMm = r3(Math.max(18.5, 19.5 * scale));
  const fuselageHalfZMm = r3(Math.max(20.5, 21.5 * scale));
  const fuselageMidZ = r3(couplingZ - 19.0); // ~26.0 mm: N20 body sits centered inside cabin above belly
  const fuselageLengthMm = r3(Math.max(92.0, 96.0 * scale));
  const noseX = r3(mastX - fuselageLengthMm * 0.44);
  const boomStartX = r3(noseX + fuselageLengthMm * 0.98);
  const minFinClearX = mastX + rotorRadiusMm + 16.0;
  const boomEndX = r3(Math.max(minFinClearX + 6.0, boomStartX + 66.0 * scale));

  const roofTopZ = fuselageMidZ + fuselageHalfZMm;
  const lowerBearingZ = r3(Math.max(roofTopZ + 3.5, shaftTipZ + 5.0));
  const upperBearingZ = r3(lowerBearingZ + 9.0);
  const slipRingZ = r3(upperBearingZ + 6.5);
  const rotorHubZ = r3(upperBearingZ + 12.5);
  const bladeFilamentLengthMm: 18.5 | 26 | 38 =
    kinetic.bladeFilamentLengthMm ?? (rotorRadiusMm >= 64 ? 38 : rotorRadiusMm >= 52 ? 26 : 18.5);
  const bladeFil = filamentSpecFor(bladeFilamentLengthMm);
  // Leave room outboard of the stick for the >= 10 mm mid wire + 10.16 mm resistor pitch + >= 10 mm return brace to blade tip
  // Feeder anode tab (stick centre - solder offset) sits >= 10 mm outboard of the slip ring (piece >= 10+ mm)
  const minStickCenterR = HELI_SLIP_RING_RADIUS_MM + 10.0 + bladeFil.solderOffsetFromCenterMm;
  const maxStickCenterR = rotorRadiusMm - 22.8 - bladeFil.solderOffsetFromCenterMm;
  const bladeStickCenterR = r3(Math.max(minStickCenterR, Math.min(maxStickCenterR, rotorRadiusMm * 0.40)));

  const tailZ = r3(fuselageMidZ + 6.5);
  const tailRotorCenter: V3 = pt3(boomEndX, centerY - 6.5, tailZ);
  const tailRotorRadiusMm = r3(13.5 * Math.min(1.15, scale));
  const finTopPoint: V3 = pt3(boomEndX + 3.5, centerY, tailZ + 23.0 * scale);

  return {
    scale,
    centerY,
    noseX,
    fuselageLengthMm,
    fuselageMidZ,
    fuselageHalfYMm,
    fuselageHalfZMm,
    mastX,
    couplingZ,
    lowerBearingZ,
    upperBearingZ,
    slipRingZ,
    rotorHubZ,
    rotorRadiusMm,
    bladeCount,
    bladeFilamentLengthMm,
    bladeStickCenterR,
    boomStartX,
    boomEndX,
    tailRotorCenter,
    tailRotorRadiusMm,
    finTopPoint,
    motorShaftCenter: motorShaft ? motorShaft.hubCenter : pt3(mastX, centerY, couplingZ),
    motorShaftTip: motorShaft ? motorShaft.shaftTip : pt3(mastX, centerY, shaftTipZ),
    motorShaftAxis: motorShaft ? motorShaft.axis : [0, 0, 1],
  };
}

export function evaluateHelicopterPose(
  geom: HelicopterGeometry,
  rotorAngleRad: number,
  circuitClosed = true,
  kinetic?: HelicopterKineticSpec,
): KineticPose {
  const hubCenter: V3 = [geom.mastX, geom.centerY, geom.rotorHubZ];
  const mastAxis: V3 = [0, 0, 1];
  const hasBladeLights = Boolean(kinetic?.rotorPlusNetName);
  const blades0 = buildRoundEndedRotorBladePaths(
    hubCenter,
    geom.rotorRadiusMm,
    geom.bladeCount,
    3.6,
    7.0,
  );

  // Stepped D-shaft coupling coil at shaftTip joining the N20 shaft to the butt-jointed vertical rotor mast
  const coupling = buildShaftCouplingHub(geom.motorShaftTip, geom.motorShaftAxis, {
    wireDiameterMm: BLADE_WIRE_DIA_MM,
  });
  const mastPaths0: V3[][] = [
    [coupling.rodButtPoint, pt3(geom.mastX, geom.centerY, geom.rotorHubZ + 2.5)],
    continuousTwoTurnCollar(hubCenter, 1.0, mastAxis, 0.65, 14),
    ...coupling.paths,
    ...blades0.paths,
  ];
  const mastJoints0: V3[] = [
    hubCenter,
    pt3(geom.mastX, geom.centerY, geom.rotorHubZ + 2.5),
    ...coupling.joints,
    ...blades0.joints,
  ];

  const mainRotorBody: MovingWireBody = {
    id: 'helicopter-main-rotor',
    label: `Main rotor (${geom.bladeCount} round-ended wire blades on grounded mast)`,
    motionKind: 'spin',
    axisOrigin: hubCenter,
    axisDirection: mastAxis,
    netName: hasBladeLights ? (kinetic?.groundNetName ?? 'gnd') : null,
    wireDiameterMm: BLADE_WIRE_DIA_MM,
    material: 'brass',
    paths: rotatePathsAroundAxis(mastPaths0, hubCenter, mastAxis, rotorAngleRad),
    joints: mastJoints0.map(j => rotateAroundAxis(j, hubCenter, mastAxis, rotorAngleRad)),
  };

  if (!hasBladeLights || !kinetic?.rotorPlusNetName) {
    return {
      primaryAngleRad: rotorAngleRad,
      gondolaSwingRad: 0,
      movingBodies: [mainRotorBody],
      circuitClosed,
    };
  }

  // Rotating + slip ring (Ø 11.0 mm) separated from grounded 1.6 mm mast by PTFE/heat-shrink insulating sleeve,
  // feeding identical real COB LED filament light sticks along every rotor blade for 0.00 mm rotational balance!
  // Each blade forms a complete closed series branch:
  //   slip ring (+) -> feeder wire -> COB stick anode (A) -> COB stick cathode (K) -> L-bent mid wire (blade_N_mid)
  //   -> blade resistor Pin 1 -> blade resistor Pin 2 -> diagonal return brace -> grounded rotor blade tip (gnd).
  const filament = filamentSpecFor(geom.bladeFilamentLengthMm);
  const stickZ = r3(geom.rotorHubZ - 2.4);
  // Low enough that the straight ground brace from the resistor up to the blade tip is 10 mm or longer
  const resPinZ = r3(geom.rotorHubZ - 8.8);
  const resZ = r3(resPinZ + 3.0);
  const resLeadHalfSpanMm = 5.08;
  const FEEDER_LAG_RAD = (54 * Math.PI) / 180;
  const slipRingCenter: V3 = [geom.mastX, geom.centerY, geom.slipRingZ];
  const plusPaths0: V3[][] = [circlePolyline(slipRingCenter, HELI_SLIP_RING_RADIUS_MM, mastAxis, 20)];
  const plusJoints0: V3[] = [];
  const mountedLeds: MountedMovingLed[] = [];
  const mountedParts: MountedMovingPart[] = [];
  const bladeMidBodies: MovingWireBody[] = [];
  const groundReturnPaths0: V3[][] = [];
  const groundReturnJoints0: V3[] = [];
  const bladeColor: KineticLedColor = kinetic.bladeLedColor ?? 'warm-white';
  const bladeLedType = kinetic.bladeLedPartType ?? filament.partType;
  const bladeResOhms = kinetic.bladeResistorOhms ?? filament.recommendedResistorCellOhms ?? 33;

  for (let b = 0; b < geom.bladeCount; b++) {
    const bladeNum = b + 1;
    const midNetName = `blade_${bladeNum}_mid`;
    const az0 = (2 * Math.PI * b) / geom.bladeCount;
    const cosA = Math.cos(az0);
    const sinA = Math.sin(az0);
    const stickInnerTabR = r3(geom.bladeStickCenterR - filament.solderOffsetFromCenterMm);
    const stickOuterTabR = r3(geom.bladeStickCenterR + filament.solderOffsetFromCenterMm);
    // The feeder leaves the ring 54 deg (3 of its 20 sides) behind the blade: straight under the blade it would be 6 mm long
    const feederX = geom.mastX + HELI_SLIP_RING_RADIUS_MM * Math.cos(az0 - FEEDER_LAG_RAD);
    const feederY = geom.centerY + HELI_SLIP_RING_RADIUS_MM * Math.sin(az0 - FEEDER_LAG_RAD);
    const ringPt = pt3(feederX, feederY, geom.slipRingZ);
    const elbowPt = pt3(feederX, feederY, stickZ);
    const anodePt = pt3(geom.mastX + stickInnerTabR * cosA, geom.centerY + stickInnerTabR * sinA, stickZ);
    // Continuous >= 10 mm L-bent + feeder wire from Ø 11 mm slip ring up to the stick's inner anode tab
    plusPaths0.push([ringPt, elbowPt, anodePt]);
    plusJoints0.push(ringPt, anodePt);

    const stickPos0 = pt3(geom.mastX + geom.bladeStickCenterR * cosA, geom.centerY + geom.bladeStickCenterR * sinA, stickZ);
    const cathodePt0 = pt3(geom.mastX + stickOuterTabR * cosA, geom.centerY + stickOuterTabR * sinA, stickZ);
    const midKnee0 = pt3(geom.mastX + stickOuterTabR * cosA, geom.centerY + stickOuterTabR * sinA, resPinZ);
    // Resistor Pin 2 sits outboard of the mid wire and >= 10 mm inboard of the blade tip (the return brace).
    // On a short blade the tip limit pulls the resistor in until Pin 1 lands almost under the stick's outer tab:
    // the sideways leg of the mid wire would be under 3 mm (a 0.7-1.8 mm jog, or a wire under 10 mm). Then Pin 1
    // sits MID_LEG inboard of the cathode instead: the mid wire goes down and in by a leg it can be bent to.
    const MID_LEG_MM = 4.5;
    const braceLimitPin2R = r3(geom.rotorRadiusMm - 10.8);
    const preferredPin2R = r3(Math.max(stickOuterTabR + 5.4 + 2 * resLeadHalfSpanMm, 20.0));
    const clampedPin2R = Math.min(preferredPin2R, braceLimitPin2R);
    const clampedLeg = clampedPin2R - 2 * resLeadHalfSpanMm - stickOuterTabR;
    const resPin2R = Math.abs(clampedLeg) < MID_LEG_MM && clampedPin2R < preferredPin2R
      ? r3(stickOuterTabR - MID_LEG_MM + 2 * resLeadHalfSpanMm)
      : clampedPin2R;
    const resPin1R = r3(resPin2R - 2 * resLeadHalfSpanMm);
    const resR = r3(resPin1R + resLeadHalfSpanMm);
    // Pin 1 inboard of the mid wire puts the resistor's body in that wire's way: stand the resistor beside it.
    const resSideMm = resPin1R < stickOuterTabR ? RESISTOR_SIDE_STEP_MM : 0;
    const besideBlade = (radius: number, z: number): V3 =>
      pt3(geom.mastX + radius * cosA - resSideMm * sinA, geom.centerY + radius * sinA + resSideMm * cosA, z);
    const resPin1Pt0 = besideBlade(resPin1R, resPinZ);
    const resPin2Pt0 = besideBlade(resPin2R, resPinZ);
    const bladeTipPt0 = pt3(geom.mastX + geom.rotorRadiusMm * cosA, geom.centerY + geom.rotorRadiusMm * sinA, geom.rotorHubZ);
    const totalDeg = ((az0 + rotorAngleRad) * 180) / Math.PI;

    mountedLeds.push({
      id: `blade_led_${bladeNum}`,
      color: bladeColor,
      position: rotateAroundAxis(stickPos0, hubCenter, mastAxis, rotorAngleRad),
      axisDirection: [Math.cos(az0 + rotorAngleRad + Math.PI), Math.sin(az0 + rotorAngleRad + Math.PI), 0],
      plusContactPoint: rotateAroundAxis(anodePt, hubCenter, mastAxis, rotorAngleRad),
      groundContactPoint: rotateAroundAxis(cathodePt0, hubCenter, mastAxis, rotorAngleRad),
      partType: bladeLedType,
      label: `${filament.lengthMm} mm 3 V COB blade light stick`,
      rotationDeg: [0, 0, r3(totalDeg + 180)],
      pinNets: { A: kinetic.rotorPlusNetName, K: midNetName },
    });

    const resPos0 = besideBlade(resR, resZ);
    mountedParts.push({
      id: `blade_r_${bladeNum}`,
      partType: HELI_BLADE_RESISTOR_TYPE,
      label: `${bladeResOhms} ohm blade light-stick resistor`,
      position: rotateAroundAxis(resPos0, hubCenter, mastAxis, rotorAngleRad),
      rotationDeg: [0, 0, r3(totalDeg)],
      pinNets: { '1': midNetName, '2': kinetic.groundNetName },
    });

    // Series brass wire from COB cathode tab (K) down and out to blade resistor Pin 1 (>= 10.8 mm, bends >= 4.8 mm)
    bladeMidBodies.push({
      id: `helicopter-blade-${bladeNum}-mid`,
      label: `Blade ${bladeNum} series link (COB cathode to ${bladeResOhms} ohm resistor)`,
      motionKind: 'spin',
      axisOrigin: hubCenter,
      axisDirection: mastAxis,
      netName: midNetName,
      wireDiameterMm: BLADE_WIRE_DIA_MM,
      material: 'brass',
      paths: rotatePathsAroundAxis([[cathodePt0, midKnee0, resPin1Pt0]], hubCenter, mastAxis, rotorAngleRad),
      joints: [cathodePt0, resPin1Pt0].map(j => rotateAroundAxis(j, hubCenter, mastAxis, rotorAngleRad)),
    });

    // Grounded return brace from blade resistor Pin 2 straight up-and-out to grounded blade tip (>= 10 mm, zero bends)
    groundReturnPaths0.push([resPin2Pt0, bladeTipPt0]);
    groundReturnJoints0.push(resPin2Pt0, bladeTipPt0);
  }

  mainRotorBody.paths.push(...rotatePathsAroundAxis(groundReturnPaths0, hubCenter, mastAxis, rotorAngleRad));
  mainRotorBody.joints.push(...groundReturnJoints0.map(j => rotateAroundAxis(j, hubCenter, mastAxis, rotorAngleRad)));

  const rotorPlusBody: MovingWireBody = {
    id: 'helicopter-rotor-plus',
    label: `Rotating + slip ring (Ø ${(HELI_SLIP_RING_RADIUS_MM * 2).toFixed(0)} mm) and ${geom.bladeCount} COB light-stick feeders`,
    motionKind: 'spin',
    axisOrigin: hubCenter,
    axisDirection: mastAxis,
    netName: kinetic.rotorPlusNetName,
    wireDiameterMm: BLADE_WIRE_DIA_MM,
    material: 'pwr',
    paths: rotatePathsAroundAxis(plusPaths0, hubCenter, mastAxis, rotorAngleRad),
    joints: plusJoints0.map(j => rotateAroundAxis(j, hubCenter, mastAxis, rotorAngleRad)),
    mountedLeds,
    mountedParts,
  };

  // Non-conductive PTFE / heat-shrink sleeve on the mast insulating the Ø 11 mm + slip ring from the 1.6 mm grounded mast
  const mastInsulatorBody: MovingWireBody = {
    id: 'helicopter-mast-insulator',
    label: 'PTFE / heat-shrink insulating sleeve between grounded mast and + slip ring',
    motionKind: 'spin',
    axisOrigin: hubCenter,
    axisDirection: mastAxis,
    netName: null,
    wireDiameterMm: 2.6,
    material: 'belt',
    paths: [[pt3(geom.mastX, geom.centerY, r3(geom.slipRingZ - 2.0)), pt3(geom.mastX, geom.centerY, r3(geom.slipRingZ + 2.0))]],
    joints: [],
  };

  return {
    primaryAngleRad: rotorAngleRad,
    gondolaSwingRad: 0,
    movingBodies: [mainRotorBody, rotorPlusBody, ...bladeMidBodies, mastInsulatorBody],
    circuitClosed,
  };
}

export function buildHelicopterKinetic(
  spec: Spec,
  kinetic: HelicopterKineticSpec,
  supplyVoltageV = 5.0,
): BuiltKinetic {
  const geom = resolveHelicopterGeometry(spec, kinetic);
  const {
    centerY, noseX, fuselageMidZ, mastX, couplingZ,
    lowerBearingZ, upperBearingZ, slipRingZ, rotorHubZ, rotorRadiusMm,
    boomStartX, boomEndX, tailRotorCenter, tailRotorRadiusMm, finTopPoint,
  } = geom;

  const airframePaths: V3[][] = [];
  const airframeJoints: V3[] = [pt3(noseX, centerY, fuselageMidZ)];

  // 1. Clean see-through bubble cockpit & fuselage cage: 6 longitudinal ribs + 4 cross-section rings + roof hatch around shaft
  const uSamples = [0.0, 0.08, 0.18, 0.30, 0.44, 0.58, 0.72, 0.85, 0.98];
  const lowerLeftAngle = (-2 * Math.PI) / 3;
  const lowerRightAngle = -Math.PI / 3;
  const roofHatchZ = fuselagePoint(geom, 0.44, Math.PI / 2)[2];
  const roofHatchRing = circlePolyline([mastX, centerY, roofHatchZ], 6.5, [0, 0, 1], 16);
  airframePaths.push(roofHatchRing);
  const ribAngles = [
    Math.PI / 6,
    Math.PI / 2,
    (5 * Math.PI) / 6,
    lowerLeftAngle,
    -Math.PI / 2,
    lowerRightAngle,
  ];
  for (const angle of ribAngles) {
    if (Math.abs(angle - Math.PI / 2) < 1e-6) {
      // Split the top spine around the roof hatch ring so no stationary cockpit wire touches the turning motor shaft
      airframePaths.push(
        [...uSamples.filter(u => u < 0.44).map(u => fuselagePoint(geom, u, angle)), roofHatchRing[12]],
        [roofHatchRing[4], ...uSamples.filter(u => u > 0.44).map(u => fuselagePoint(geom, u, angle))],
      );
    } else {
      airframePaths.push(uSamples.map(u => fuselagePoint(geom, u, angle)));
    }
  }
  const ringUs = [0.0, 0.18, 0.44, 0.72, 0.98];
  for (const u of ringUs) {
    if (Math.abs(u - 0.44) < 1e-6) {
      // Open C-ring at u = 0.44 ending on both sides of the roof hatch ring, completely clear of the spinning shaft
      const cRing: V3[] = [roofHatchRing[0]];
      for (let i = 3; i <= 13; i++) {
        cRing.push(fuselagePoint(geom, u, (2 * Math.PI * (i % 12)) / 12 + Math.PI / 6));
      }
      cRing.push(roofHatchRing[8]);
      airframePaths.push(cRing);
    } else {
      const ring: V3[] = [];
      for (let i = 0; i <= 12; i++) {
        ring.push(fuselagePoint(geom, u, (2 * Math.PI * i) / 12 + Math.PI / 6));
      }
      airframePaths.push(ring);
    }
    for (const angle of ribAngles) {
      if (Math.abs(u - 0.44) < 1e-6 && Math.abs(angle - Math.PI / 2) < 1e-6) continue;
      airframeJoints.push(fuselagePoint(geom, u, angle));
    }
  }

  // 2. Landing skids resting on FLOOR_Z_MM (-12 mm) + 4 angled struts + 2 belly cross-ties
  const skidHalfY = r3(geom.fuselageHalfYMm + 3.0);
  const skidFrontX = r3(noseX + geom.fuselageLengthMm * 0.14);
  const skidRearX = r3(noseX + geom.fuselageLengthMm * 0.84);
  const strutUs: [number, number] = [0.30, 0.72];

  for (const side of [-1, 1] as const) {
    const sy = r3(centerY + side * skidHalfY);
    const runner: V3[] = [
      pt3(skidRearX, sy, FLOOR_Z_MM),
      pt3(skidFrontX, sy, FLOOR_Z_MM),
      pt3(skidFrontX - 5.5, sy, FLOOR_Z_MM + 2.2),
      pt3(skidFrontX - 9.0, sy, FLOOR_Z_MM + 6.0),
    ];
    airframePaths.push(runner);
    airframeJoints.push(runner[0], runner[1], runner[3]);

    for (const fu of strutUs) {
      const ribAngle = side > 0 ? lowerRightAngle : lowerLeftAngle;
      const topAttach = fuselagePoint(geom, fu, ribAngle);
      const sx = r3(noseX + geom.fuselageLengthMm * fu);
      const botAttach = pt3(sx, sy, FLOOR_Z_MM);
      airframePaths.push([botAttach, topAttach]);
      airframeJoints.push(botAttach, topAttach);
    }
  }
  for (const fu of strutUs) {
    const sx = r3(noseX + geom.fuselageLengthMm * fu);
    airframePaths.push([pt3(sx, centerY - skidHalfY, FLOOR_Z_MM), pt3(sx, centerY + skidHalfY, FLOOR_Z_MM)]);
  }

  // 3. Tucked N20 motor brass wrap soldered directly inside the cabin + dual brass mast bearings on roof
  const motorPart = spec.parts.find(part => part.id === kinetic.motorPartId);
  if (motorPart) {
    const wrap = buildGearedMotorWrap(motorPart, { floorZMm: FLOOR_Z_MM, dropFeet: true });
    airframePaths.push(...wrap.paths);
    airframeJoints.push(...wrap.joints);
    // Tie upper wrap corners to the fuselage frame at u = 0.44
    const leftRib = fuselagePoint(geom, 0.44, (5 * Math.PI) / 6);
    const rightRib = fuselagePoint(geom, 0.44, Math.PI / 6);
    const topCollar = wrap.collarCorners[1];
    airframePaths.push([topCollar[0], leftRib], [topCollar[2], rightRib]);
  }

  const roofFwdL = fuselagePoint(geom, 0.18, (5 * Math.PI) / 6);
  const roofFwdR = fuselagePoint(geom, 0.18, Math.PI / 6);
  const roofAftL = fuselagePoint(geom, 0.72, (5 * Math.PI) / 6);
  const roofAftR = fuselagePoint(geom, 0.72, Math.PI / 6);
  const lowerAnchor = pt3(mastX, centerY - 3.6, lowerBearingZ);
  const upperAnchor = pt3(mastX, centerY - 3.6, upperBearingZ);
  const lowerBearing = bearingEyeletPaths([mastX, centerY, lowerBearingZ], [0, 0, 1], 1.05, MAST_WIRE_DIA_MM, lowerAnchor);
  const upperBearing = bearingEyeletPaths([mastX, centerY, upperBearingZ], [0, 0, 1], 1.05, MAST_WIRE_DIA_MM, upperAnchor);
  airframePaths.push(
    ...lowerBearing.paths,
    ...upperBearing.paths,
    [roofFwdL, lowerAnchor, roofAftL],
    [roofFwdR, pt3(mastX, centerY + 3.6, lowerBearingZ), roofAftR],
    [roofFwdL, upperAnchor, roofAftL],
    [roofFwdR, upperBearing.rimPointB, lowerBearing.rimPointB],
  );

  // 4. Tapered 4-rail tail boom with continuous flat zigzag Warren-truss braces (zero X-crosses, zero 3 mm root stubs!)
  const boomBays = 4;
  const tailEndZ = tailRotorCenter[2];
  const boomRootZ = fuselageMidZ + 4.0;
  const fuseAngles = [lowerLeftAngle, lowerRightAngle, Math.PI / 6, (5 * Math.PI) / 6];
  const boomCorners: V3[][] = [];
  const signs: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  // Bay 0 sits directly on the rear fuselage hoop vertices (zero tiny connector stubs!)
  boomCorners.push(fuseAngles.map(a => fuselagePoint(geom, 0.98, a)));
  for (let b = 1; b <= boomBays; b++) {
    const t = b / boomBays;
    const x = boomStartX + (boomEndX - boomStartX) * t;
    const zc = boomRootZ + (tailEndZ - boomRootZ) * t;
    const halfW = (13.5 * (1 - t) + 5.8 * t) * 0.5;
    boomCorners.push(signs.map(([sy, sz]) => pt3(x, centerY + sy * halfW, zc + sz * halfW)));
  }
  for (let c = 0; c < 4; c++) {
    airframePaths.push(boomCorners.map(lvl => lvl[c]));
  }
  for (let b = 0; b < boomBays; b++) {
    const hi = boomCorners[b + 1];
    airframePaths.push([hi[0], hi[1], hi[2], hi[3], hi[0]]);
  }
  // One continuous zigzag brace per face of the tapered tail boom (solders flat on paper, zero wire-inside-wire!)
  for (let side = 0; side < 4; side++) {
    const next = (side + 1) % 4;
    const zigzag: V3[] = [];
    for (let b = 0; b <= boomBays; b++) {
      const col = (b + side) % 2 === 0 ? side : next;
      zigzag.push(boomCorners[b][col]);
    }
    airframePaths.push(zigzag);
  }

  // Horizontal stabilizer wings welded onto boom bay 3 & 4
  const bayPrev = boomCorners[boomBays - 1];
  const tipCorners = boomCorners[boomBays];
  airframePaths.push(
    [bayPrev[3], pt3(bayPrev[3][0] + 3.0, centerY - 14.5, bayPrev[3][2]), pt3(tipCorners[3][0] - 2.0, centerY - 14.5, tipCorners[3][2]), tipCorners[3]],
    [bayPrev[2], pt3(bayPrev[2][0] + 3.0, centerY + 14.5, bayPrev[2][2]), pt3(tipCorners[2][0] - 2.0, centerY + 14.5, tipCorners[2][2]), tipCorners[2]],
  );

  // Vertical tail fin truss
  const finTrailTop: V3 = pt3(finTopPoint[0] + 6.5, centerY, finTopPoint[2]);
  const finTrailMid: V3 = pt3(boomEndX + 6.2, centerY, tailEndZ);
  const finVentral: V3 = pt3(boomEndX - 1.0, centerY, tailEndZ - 11.5);
  airframePaths.push(
    [bayPrev[3], finTopPoint, bayPrev[2]],
    [tipCorners[3], finTopPoint, finTrailTop, finTrailMid, finVentral, tipCorners[0]],
    [tipCorners[2], finTrailMid, tipCorners[1]],
  );

  // 5. Stationary round-ended tail rotor on -Y side of boom tip (loops meet tail hub ring directly — zero 2 mm root stubs!)
  const [tx, ty, tz] = tailRotorCenter;
  const tailHubRing = circlePolyline(tailRotorCenter, 2.2, [0, 1, 0], 16);
  airframePaths.push([bayPrev[0], tailHubRing[0], bayPrev[3]], tailHubRing);
  for (let b = 0; b < 2; b++) {
    const sign = b === 0 ? 1 : -1;
    const bw = 1.9;
    const rOut = tailRotorRadiusMm - bw;
    const rIn = 4.1; // inner arc bottom reaches 4.1 - 1.9 = 2.2 mm right onto tailHubRing!
    const loop: V3[] = [];
    for (let i = 0; i <= 6; i++) {
      const a = -Math.PI * 0.5 + (Math.PI * i) / 6;
      loop.push(pt3(tx + bw * Math.sin(a), ty, tz + sign * (rOut + bw * Math.cos(a))));
    }
    for (let i = 0; i <= 6; i++) {
      const a = Math.PI * 0.5 + (Math.PI * i) / 6;
      loop.push(pt3(tx + bw * Math.sin(a), ty, tz + sign * (rIn + bw * Math.cos(a))));
    }
    loop.push(loop[0]);
    airframePaths.push(loop);
  }

  // 5b. Welded V-brackets carrying elevated cockpit, landing, and tail LEDs by their grounded cathode lead below the body
  const allHeliLedIds = [
    ...(kinetic.cockpitLedPartIds ?? []),
    ...(kinetic.landingLedPartIds ?? []),
    ...(kinetic.tailLedPartId ? [kinetic.tailLedPartId] : []),
  ];
  for (const ledId of allHeliLedIds) {
    const ledPart = spec.parts.find(p => p.id === ledId);
    if (!ledPart) continue;
    const cathodeGrip = pt3(ledPart.pos[0] - 1.27, ledPart.pos[1], ledPart.pos[2] + 0.8);
    if (ledId === kinetic.tailLedPartId) {
      airframePaths.push([tipCorners[0], cathodeGrip, tipCorners[1]]);
    } else if (ledPart.pos[2] > 5) {
      const clearElbow = pt3(ledPart.pos[0] - 4.5, ledPart.pos[1] - 4.0, ledPart.pos[2] + 0.8);
      airframePaths.push([
        fuselagePoint(geom, 0.18, (-5 * Math.PI) / 6),
        cathodeGrip,
        clearElbow,
        fuselagePoint(geom, 0.44, (-5 * Math.PI) / 6),
      ]);
    } else {
      const clearElbow = pt3(ledPart.pos[0] - 1.27, ledPart.pos[1] + 5.8, ledPart.pos[2] + 0.8);
      airframePaths.push([
        pt3(skidFrontX, centerY - skidHalfY, FLOOR_Z_MM),
        clearElbow,
        cathodeGrip,
        pt3(skidFrontX - 9.0, centerY - skidHalfY, FLOOR_Z_MM + 6.0),
      ]);
    }
    airframeJoints.push(cathodeGrip);
  }

  // 5c. Physical brass ground return strap tying the cabin nose hoop directly to led_landing cathode bracket elbow
  // (stays strictly clear of the LED lens/rim and closes rotor return to supply -)
  const gndTieLed =
    (kinetic.landingLedPartIds ?? []).map(id => spec.parts.find(p => p.id === id)).find(Boolean) ??
    spec.parts.find(p => p.id === 'bat1');
  if (gndTieLed) {
    if (gndTieLed.type === 'led') {
      const noseAnchor = fuselagePoint(geom, 0.18, lowerLeftAngle);
      const tieElbow = pt3(gndTieLed.pos[0] - 1.27, gndTieLed.pos[1] + 5.8, gndTieLed.pos[2] + 0.8);
      airframePaths.push([noseAnchor, tieElbow]);
      airframeJoints.push(noseAnchor, tieElbow);
    } else if (gndTieLed.type.startsWith('cell18650-tabs') || gndTieLed.type === 'cell18650-protected-tabs') {
      const skidTiePt = pt3(skidFrontX, r3(centerY - skidHalfY), FLOOR_Z_MM);
      const tabX = r3(gndTieLed.pos[0] - (gndTieLed.type === 'cell18650-protected-tabs' ? 39.5 : 37.5));
      const tabY = r3(gndTieLed.pos[1]);
      const tabZ = r3(gndTieLed.pos[2]);
      const elbowFloor = pt3(tabX, r3(centerY - skidHalfY), FLOOR_Z_MM);
      const elbowY = pt3(tabX, tabY, FLOOR_Z_MM);
      const tieTarget = pt3(tabX, tabY, tabZ);
      airframePaths.push([skidTiePt, elbowFloor, elbowY, tieTarget]);
      airframeJoints.push(skidTiePt, tieTarget);
    }
  }

  const hasBladeLights = Boolean(kinetic.rotorPlusNetName);
  const wiperGroup: KineticWireGroup | null = (() => {
    if (!hasBladeLights || !kinetic.rotorPlusNetName) return null;
    const ptcPart = kinetic.rotorPtcPartId ? spec.parts.find(p => p.id === kinetic.rotorPtcPartId) : undefined;
    const wiperX = r3(mastX);
    const sideY = r3(centerY - geom.fuselageHalfYMm - 4.5);
    // Anchor wiper directly onto ptc_rotor Pin 2 upper leg (local [2.55, -0.9, -2.5..+0.15]) at z = -0.2,
    // stepping cleanly out in +Y before dropping to the floor so Pin 2 tip (-4.5) stays completely open for rotor_plus routing.
    const baseX = ptcPart ? r3(ptcPart.pos[0] + 2.55) : r3(mastX + 4);
    const baseY = ptcPart ? r3(ptcPart.pos[1] - 0.9) : r3(sideY - 8.0);
    const pinShoulderZ = ptcPart ? r3(ptcPart.pos[2] - 0.2) : FLOOR_Z_MM + 2.5;
    // Clean continuous 1.0 mm spring brass wiper rising outside the -Y cabin wall, dipping 7.2 mm below the slip ring
    // so rotating blade sticks & mid links clear it by >= 3.6 mm (above 3.2 mm pinch limit!), then springing up to touch the Ø 11 mm ring
    const wiperContact = pt3(wiperX, r3(centerY - HELI_SLIP_RING_RADIUS_MM - 0.5), slipRingZ);
    const wiperBend = pt3(wiperX, r3(centerY - HELI_SLIP_RING_RADIUS_MM - 5.0), r3(slipRingZ - 7.2));
    const wiperElbowHi = pt3(wiperX, sideY, r3(slipRingZ - 7.2));
    const wiperElbowLo = pt3(wiperX, sideY, FLOOR_Z_MM + 2.5);
    const wiperBaseFoot = pt3(wiperX, sideY, FLOOR_Z_MM);
    const wiperAnchor = pt3(baseX, baseY, pinShoulderZ);
    const wiperAnchorOut = pt3(baseX, r3(baseY + 3.4), pinShoulderZ);
    const wiperAnchorKnee = pt3(baseX, r3(baseY + 3.4), FLOOR_Z_MM + 2.5);
    return {
      id: 'helicopter-plus-wiper',
      label: 'Spring brass + slip-ring wiper (fed via 250 mA PTC)',
      netName: kinetic.rotorPlusNetName,
      wireDiameterMm: BLADE_WIRE_DIA_MM,
      material: 'pwr',
      paths: [
        [wiperBaseFoot, wiperElbowLo, wiperElbowHi, wiperBend, wiperContact],
        [wiperAnchor, wiperAnchorOut, wiperAnchorKnee, wiperElbowLo],
      ],
      joints: [wiperBaseFoot, wiperElbowLo, wiperAnchor],
      connectSegments: [[wiperAnchorKnee, wiperElbowLo]],
    };
  })();

  const panelStand = buildControlPanelStand(spec, 'helicopter');
  const stationaryStructures: KineticWireGroup[] = [
    {
      id: 'helicopter-airframe',
      label: 'Wire-frame cockpit, landing skids, tucked N20 wrap, dual roof bearings, tail boom, and stationary tail rotor',
      netName: kinetic.groundNetName,
      wireDiameterMm: FRAME_WIRE_DIA_MM,
      material: 'brass',
      paths: airframePaths,
      joints: airframeJoints,
      connectSegments: [
        [pt3(skidRearX, centerY - skidHalfY, FLOOR_Z_MM), pt3(skidFrontX, centerY - skidHalfY, FLOOR_Z_MM)],
        [pt3(skidRearX, centerY + skidHalfY, FLOOR_Z_MM), pt3(skidFrontX, centerY + skidHalfY, FLOOR_Z_MM)],
      ],
    },
    ...(wiperGroup ? [wiperGroup] : []),
    ...(panelStand ? [panelStand] : []),
  ];

  const restPose = evaluateHelicopterPose(geom, 0, true, kinetic);
  const rotorMass = wireMassAndCentroid(restPose.movingBodies[0].paths, BLADE_WIRE_DIA_MM);
  const bladeLightsMassG = hasBladeLights ? geom.bladeCount * BLADE_STICK_AND_RES_MASS_G : 0;
  const normalForceN = ((rotorMass.massGrams + bladeLightsMassG) / 1000) * GRAVITY_M_PER_S2;
  const bearingFrictionMNm = BRASS_BEARING_FRICTION_COEFF * normalForceN * (MAST_WIRE_DIA_MM * 0.5);
  const wiperFrictionMNm = hasBladeLights ? BRASS_BEARING_FRICTION_COEFF * 0.12 * HELI_SLIP_RING_RADIUS_MM : 0;
  const requiredPeakTorqueMNm = bearingFrictionMNm + wiperFrictionMNm + 0.40;

  const ledCount =
    (kinetic.cockpitLedPartIds?.length ?? 0) +
    (kinetic.landingLedPartIds?.length ?? 0) +
    (kinetic.tailLedPartId ? 1 : 0);
  const filament = filamentSpecFor(geom.bladeFilamentLengthMm);
  const isCell = supplyVoltageV <= 4.3;
  const perBladeMa = hasBladeLights
    ? ((isCell ? filament.operatingCurrent3_7VMa : filament.operatingCurrent5VMa) ?? 15)
    : 0;
  const totalBladeLightAmps = (geom.bladeCount * perBladeMa) / 1000;
  const ctrlDraw = kinetic.controlMode === 'pico-knob' ? 0.045 : kinetic.controlMode === 'switch' ? 0.0 : 0.010;

  const peakRpmForPull = isCell ? 58 : 70;
  const omegaPeak = (peakRpmForPull * 2 * Math.PI) / 60;
  const centrifugalPullN = (BLADE_STICK_AND_RES_MASS_G / 1000) * omegaPeak * omegaPeak * (geom.bladeStickCenterR / 1000);
  const centrifugalPullGrams = centrifugalPullN / (GRAVITY_M_PER_S2 / 1000);
  const slipSurfaceSpeedMs = Math.PI * ((HELI_SLIP_RING_RADIUS_MM * 2) / 1000) * (peakRpmForPull / 60);
  const bladeLightNote = hasBladeLights
    ? `Rotor blade lights: ${geom.bladeCount}x ${filament.lengthMm} mm 3 V COB sticks (${(geom.bladeCount * perBladeMa).toFixed(0)} mA @ ${supplyVoltageV.toFixed(1)} V, ` +
      `${(geom.bladeCount * ((isCell ? filament.operatingCurrent4_2VMa : filament.operatingCurrent5VMa) ?? perBladeMa)).toFixed(0)} mA peak <= 250 mA PTC) via Ø ${(HELI_SLIP_RING_RADIUS_MM * 2).toFixed(0)} mm brass slip ring + wiper. ` +
      `Balance: identical stick + ${kinetic.bladeResistorOhms ?? 33} ohm resistor on every blade (0.00 mm CG offset). ` +
      `Outward centrifugal pull at ${peakRpmForPull} RPM: ${(centrifugalPullN * 1000).toFixed(2)} mN (${centrifugalPullGrams.toFixed(2)} g-force) per stick vs >30 N solder joint shear. ` +
      `Slip contact speed: ${slipSurfaceSpeedMs.toFixed(3)} m/s (good up to ${HELI_SLIP_CONTACT_MAX_RPM} RPM; keep knob <= ${HELI_RECOMMENDED_MAX_RPM} RPM). ${filament.cellEmptyBehavior ?? ''}`
    : undefined;

  const drive = computeGearedDriveSpecification({
    supplyVoltageV,
    powerSource: isCell ? 'cell-18650' : 'usb-5v',
    controlMode: kinetic.controlMode,
    ratioKey: '150:1',
    ballastResistanceOhms: GEARED_LIMIT_RESISTOR_2W.resistanceOhms,
    requiredPeakTorqueMNm,
    extraCircuitCurrentAmps: ctrlDraw + ledCount * 0.008 + totalBladeLightAmps,
    couplingDiameterMm: 4.6,
    separateLoadBearing: true,
    shaftSideLoadNote:
      'Dual stationary brass roof bearings carry rotor weight and side bumps; N20 3 mm D-shaft transmits pure torque through the coupling hub.',
    extraCellNote: bladeLightNote,
  });

  const sweptRotorBox: SweptKeepoutBox = [
    r3(mastX - rotorRadiusMm - 2.0),
    r3(mastX + rotorRadiusMm + 2.0),
    r3(centerY - rotorRadiusMm - 2.0),
    r3(centerY + rotorRadiusMm + 2.0),
    r3(slipRingZ - 2.0),
    r3(rotorHubZ + 5.0),
  ];

  const bearings: BearingSpec[] = [
    {
      id: 'mast-bearing-lower',
      label: 'Lower brass mast bearing ring (ground slip contact)',
      center: [mastX, centerY, lowerBearingZ],
      axis: [0, 0, 1],
      shaftRadiusMm: MAST_WIRE_DIA_MM * 0.5,
      innerRadiusMm: 1.05,
      lengthMm: 2.5,
      radialPlayMm: 0.25,
      isSlipContact: hasBladeLights,
      netName: kinetic.groundNetName,
    },
    {
      id: 'mast-bearing-upper',
      label: 'Upper brass mast bearing ring (ground slip contact)',
      center: [mastX, centerY, upperBearingZ],
      axis: [0, 0, 1],
      shaftRadiusMm: MAST_WIRE_DIA_MM * 0.5,
      innerRadiusMm: 1.05,
      lengthMm: 2.5,
      radialPlayMm: 0.25,
      isSlipContact: hasBladeLights,
      netName: kinetic.groundNetName,
    },
    ...(hasBladeLights
      ? [{
          id: 'rotor-plus-slip-ring',
          label: `Rotor + brass slip ring (Ø ${(HELI_SLIP_RING_RADIUS_MM * 2).toFixed(0)} mm) & spring wiper`,
          center: [mastX, centerY, slipRingZ] as V3,
          axis: [0, 0, 1] as V3,
          shaftRadiusMm: HELI_SLIP_RING_RADIUS_MM,
          innerRadiusMm: HELI_SLIP_RING_RADIUS_MM + 0.5,
          lengthMm: 2.0,
          radialPlayMm: 0.25,
          isSlipContact: true,
          netName: kinetic.rotorPlusNetName ?? null,
        }]
      : []),
  ];

  const intentionalContacts: IntentionalContact[] = [
    {
      id: 'mast-lower-journal',
      kind: hasBladeLights ? 'slip-contact' : 'bearing',
      description: 'Vertical grounded rotor mast turns inside the lower brass bearing ring.',
      point: [mastX, centerY, lowerBearingZ],
      zoneRadiusMm: 4.5,
      bodyIds: ['helicopter-airframe', 'helicopter-main-rotor'],
      netName: hasBladeLights ? kinetic.groundNetName : null,
    },
    {
      id: 'mast-upper-journal',
      kind: hasBladeLights ? 'slip-contact' : 'bearing',
      description: 'Vertical grounded rotor mast turns inside the upper brass bearing ring.',
      point: [mastX, centerY, upperBearingZ],
      zoneRadiusMm: 4.5,
      bodyIds: ['helicopter-airframe', 'helicopter-main-rotor'],
      netName: hasBladeLights ? kinetic.groundNetName : null,
    },
    ...(hasBladeLights
      ? ([{
          id: 'rotor-plus-wiper-contact',
          kind: 'slip-contact',
          description: 'Stationary spring brass + wiper rubs on the rotating Ø 11 mm + slip ring (4.2 mm PTFE/air gap to grounded mast).',
          point: [mastX, r3(centerY - HELI_SLIP_RING_RADIUS_MM), slipRingZ],
          zoneRadiusMm: 3.5,
          bodyIds: ['helicopter-plus-wiper', 'helicopter-rotor-plus'],
          netName: kinetic.rotorPlusNetName ?? null,
        }] as IntentionalContact[])
      : []),
    {
      id: 'helicopter-dshaft-coupling',
      kind: 'shaft-coupling',
      description: 'Direct D-shaft coupling hub connecting the Pololu #1097 150:1 N20 3 mm D-shaft to the vertical rotor mast.',
      point: [mastX, centerY, couplingZ],
      zoneRadiusMm: 8.5,
      bodyIds: ['helicopter-airframe', 'helicopter-main-rotor'],
      netName: null,
    },
  ];

  return {
    kind: 'helicopter',
    title: spec.title ?? 'Brass Wire Helicopter',
    summary:
      `Wire-frame helicopter (${Math.round(rotorRadiusMm * 2)} mm ${geom.bladeCount}-blade round-ended main rotor` +
      `${hasBladeLights ? ` with ${geom.bladeCount}x ${filament.lengthMm} mm 3 V COB light sticks via Ø 11 mm brass slip ring` : ''} ` +
      `at ${drive.outputRpm.toFixed(1)} RPM direct from tucked Pololu #1097 150:1 LP 6V N20 gearmotor; ${drive.torqueReserveRatio.toFixed(1)}x torque reserve). ` +
      `Tail rotor stands still. Desk sculpture: does not fly.`,
    safetyNotes: [
      `Controlled ${drive.outputRpm.toFixed(1)} RPM (<= ${HELI_RECOMMENDED_MAX_RPM} RPM display cap; slip contacts rated to ${HELI_SLIP_CONTACT_MAX_RPM} RPM) with closed semicircular blade tips; Pololu #1097 150:1 N20 gearmotor with 1803BK speed board and 10 ohm 2 W limiter (${(drive.stallCurrentAmps * 1000).toFixed(0)} mA stall, ${drive.stalledOutputTorqueMNm?.toFixed(1)} <= ${drive.gearboxTorqueLimitMNm?.toFixed(0)} mN*m gear limit).`,
      ...(bladeLightNote ? [bladeLightNote] : []),
      'Check the labels printed under your board before you solder. Desk sculpture only — does not fly. Tail rotor stands still.',
    ],
    drive,
    stationaryStructures,
    bearings,
    intentionalContacts,
    softWires: [],
    sweptBoxes: [sweptRotorBox],
    restPose,
    namedFreeEnds: [
      { bodyId: 'helicopter-airframe', label: 'left landing skid upturned tip', point: pt3(skidFrontX - 9.0, r3(centerY - skidHalfY), FLOOR_Z_MM + 6.0) },
      { bodyId: 'helicopter-airframe', label: 'right landing skid upturned tip', point: pt3(skidFrontX - 9.0, r3(centerY + skidHalfY), FLOOR_Z_MM + 6.0) },
      { bodyId: 'helicopter-main-rotor', label: 'rotor mast cap finial', point: pt3(mastX, centerY, rotorHubZ + 2.5) },
      ...(wiperGroup
        ? [{ bodyId: 'helicopter-plus-wiper', label: 'spring brass slip-ring wiper brush tip', point: pt3(r3(mastX), r3(centerY - HELI_SLIP_RING_RADIUS_MM - 0.5), slipRingZ) }]
        : []),
    ],
  };
}
