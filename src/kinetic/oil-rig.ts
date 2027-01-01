// Simplified Oil Rig sculpture: tapered cross-braced drilling derrick with red top beacon + LEDs,
// beside a balanced Grashof four-bar nodding pumpjack driven directly by a tucked Pololu #4790 380:1 LP 6V
// N20 micro metal gearmotor (wcrl-n20-gearmotor) on the crank axis.
// No rubber bands, no countershaft, and no big grooved wire wheels. Twin stationary crank bearings carry
// crank & pitman radial load so the N20 3 mm D-shaft only transmits pure torque.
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
  buildVerticalLatticeTower,
  circlePolyline,
  FLOOR_Z_MM,
  gearedMotorWorldShaft,
  pt3,
  r3,
  wireMassAndCentroid,
} from './geometry.ts';
import type {
  BearingSpec,
  BuiltKinetic,
  IntentionalContact,
  KineticPose,
  KineticWireGroup,
  MovingWireBody,
  OilRigKineticSpec,
  SoftWireRun,
  SweptKeepoutBox,
} from './types.ts';

const LATTICE_WIRE_DIA_MM = 1.2;
const BEAM_WIRE_DIA_MM = 1.6;
const ROD_WIRE_DIA_MM = 1.2;

export type OilRigGeometry = {
  rigY: number;
  derrickX: number;
  towerHeightMm: number;
  wellX: number;
  pivotX: number;
  pivotZ: number;
  crankX: number;
  crankZ: number;
  crankPlaneY: number;
  pitmanPlaneY: number;
  couplingY: number;
  samsonHalfYMm: number;
  crankRadiusMm: number;
  beamRearArmMm: number;
  beamFrontArmMm: number;
  pushRodLengthMm: number;
  beamOffsetAngleRad: number;
  motorShaftCenter: V3;
  motorShaftTip: V3;
  motorShaftAxis: V3;
  guideZ: number;
  minTransmissionAngleDeg: number;
};

/** Exact Grashof rear-tail pin position `(tx, tz)` for crank angle `thetaRad`. */
function solveTailPinXZ(
  pivotX: number,
  pivotZ: number,
  crankPinX: number,
  crankPinZ: number,
  beamRearArmMm: number,
  pushRodLengthMm: number,
): [number, number] {
  const dx = crankPinX - pivotX;
  const dz = crankPinZ - pivotZ;
  const dist = Math.hypot(dx, dz) || 1e-6;
  const a = (beamRearArmMm * beamRearArmMm - pushRodLengthMm * pushRodLengthMm + dist * dist) / (2 * dist);
  const hSq = Math.max(0, beamRearArmMm * beamRearArmMm - a * a);
  const h = Math.sqrt(hSq);
  const ux = dx / dist;
  const uz = dz / dist;
  return [
    pivotX + a * ux - h * uz,
    pivotZ + a * uz + h * ux,
  ];
}

export function resolveOilRigGeometry(
  spec: Spec,
  kinetic: OilRigKineticSpec,
): OilRigGeometry {
  const towerHeightMm = Math.max(65, Math.min(130, kinetic.towerHeightMm));
  const strokeLengthMm = Math.max(14, Math.min(32, kinetic.strokeLengthMm));

  const samsonHalfYMm = 6.0;
  const beamRearArmMm = 32.0;
  const beamFrontArmMm = 35.0;
  const pushRodLengthMm = 54.0;
  const crankRadiusMm = r3(Math.max(6.4, Math.min(14.6, strokeLengthMm * (beamRearArmMm / (2 * beamFrontArmMm)))));

  const motorPart = spec.parts.find(part => part.id === kinetic.motorPartId);
  // N20 gearmotor sits behind the crank bearings (+Y) with shaft pointing -Y straight onto the crank shaft!
  const motorShaft = motorPart ? gearedMotorWorldShaft(motorPart) : null;

  const crankX = motorShaft ? r3(motorShaft.hubCenter[0]) : 36.0;
  const crankZ = motorShaft ? r3(motorShaft.hubCenter[2]) : 22.0;
  const couplingY = motorShaft ? r3(motorShaft.hubCenter[1]) : 13.5;
  const rigY = r3(couplingY - 13.5);       // 0.0 mm
  const crankPlaneY = r3(rigY - 14.0);     // -14.0 mm (clean >= 4.5 mm pinch clearance from front crank pedestal!)
  const pitmanPlaneY = r3(crankPlaneY - 3.4); // -17.4 mm (clears crank & counterweight at BDC)

  const pivotZ = r3(crankZ + 44.0);
  const pivotX = r3(crankX - 28.0);
  const wellX = r3(pivotX - beamFrontArmMm);
  const derrickX = r3(wellX - 24.0);
  const guideZ = 16.0;

  let minRearAngle = Infinity;
  let maxRearAngle = -Infinity;
  let minGammaDeg = 180;
  for (let deg = 0; deg < 360; deg += 2) {
    const rad = (deg * Math.PI) / 180;
    const kx = crankX + Math.cos(rad) * crankRadiusMm;
    const kz = crankZ + Math.sin(rad) * crankRadiusMm;
    const [tx, tz] = solveTailPinXZ(pivotX, pivotZ, kx, kz, beamRearArmMm, pushRodLengthMm);
    const rearAngle = Math.atan2(tz - pivotZ, tx - pivotX);
    if (rearAngle < minRearAngle) minRearAngle = rearAngle;
    if (rearAngle > maxRearAngle) maxRearAngle = rearAngle;

    const dSq = (kx - pivotX) ** 2 + (kz - pivotZ) ** 2;
    const cosGamma = (beamRearArmMm ** 2 + pushRodLengthMm ** 2 - dSq) / (2 * beamRearArmMm * pushRodLengthMm);
    const gammaDeg = (Math.acos(Math.max(-1, Math.min(1, cosGamma))) * 180) / Math.PI;
    const acute = Math.min(gammaDeg, 180 - gammaDeg);
    if (acute < minGammaDeg) minGammaDeg = acute;
  }
  const midRearAngle = (minRearAngle + maxRearAngle) * 0.5;

  return {
    rigY,
    derrickX,
    towerHeightMm,
    wellX,
    pivotX,
    pivotZ,
    crankX,
    crankZ,
    crankPlaneY,
    pitmanPlaneY,
    couplingY,
    samsonHalfYMm,
    crankRadiusMm,
    beamRearArmMm,
    beamFrontArmMm,
    pushRodLengthMm,
    beamOffsetAngleRad: midRearAngle,
    motorShaftCenter: motorShaft ? motorShaft.hubCenter : pt3(crankX, couplingY, crankZ),
    motorShaftTip: motorShaft ? motorShaft.shaftTip : pt3(crankX, couplingY - 4.0, crankZ),
    motorShaftAxis: motorShaft ? motorShaft.axis : [0, -1, 0],
    guideZ,
    minTransmissionAngleDeg: r3(minGammaDeg),
  };
}

export function evaluateOilRigPose(
  geom: OilRigGeometry,
  crankAngleRad: number,
  circuitClosed = true,
): KineticPose {
  const {
    rigY, wellX, pivotX, pivotZ, crankX, crankZ,
    crankPlaneY, pitmanPlaneY, couplingY, samsonHalfYMm,
    crankRadiusMm, beamRearArmMm, beamFrontArmMm, pushRodLengthMm,
    beamOffsetAngleRad, guideZ,
  } = geom;

  // 1. Crank + Counterweight + Direct D-Shaft Coupling: crank arm laps 1.65 mm tangent to 1.6 mm shaft and bends into crank pin
  const cosA = Math.cos(crankAngleRad);
  const sinA = Math.sin(crankAngleRad);
  const lapX = -sinA * 1.65;
  const lapZ = cosA * 1.65;
  const kx = crankX + cosA * crankRadiusMm + lapX;
  const kz = crankZ + sinA * crankRadiusMm + lapZ;
  const cwRadius = crankRadiusMm * 1.22;
  const cwx = crankX - cosA * cwRadius + lapX;
  const cwz = crankZ - sinA * cwRadius + lapZ;
  const cwPerpX = -sinA * 5.5;
  const cwPerpZ = cosA * 5.5;

  const coupling = buildShaftCouplingHub(geom.motorShaftTip, geom.motorShaftAxis, {
    wireDiameterMm: BEAM_WIRE_DIA_MM,
    rodTurns: 0.75,
  });

  const crankPaths: V3[][] = [
    // Crank shaft running from crank arm through both stationary bearings to butt at the N20 D-shaft tip
    [pt3(crankX, crankPlaneY - 1.0, crankZ), coupling.rodButtPoint],
    // Continuous L-bent crank throw arm + crank pin out to pitman plane (laps 1.65 mm outside shaft, zero X-cross!)
    [pt3(cwx, crankPlaneY, cwz), pt3(kx, crankPlaneY, kz), pt3(kx, pitmanPlaneY - 0.8, kz)],
    [
      pt3(crankX + lapX, crankPlaneY, crankZ + lapZ),
      pt3(cwx + cwPerpX, crankPlaneY, cwz + cwPerpZ),
      pt3(cwx - cwPerpX, crankPlaneY, cwz - cwPerpZ),
      pt3(crankX + lapX, crankPlaneY, crankZ + lapZ),
    ],
    // Extra brass counterweight mass bar (11.0 mm >= 10 mm) so static torque unbalance ~ 0
    [
      pt3(cwx + cwPerpX, crankPlaneY + 1.6, cwz + cwPerpZ),
      pt3(cwx - cwPerpX, crankPlaneY + 1.6, cwz - cwPerpZ),
    ],
    ...coupling.paths,
  ];

  // 2. Solve rear tail pin (tx, tz) and walking-beam pitch angle psi
  const [tx, tz] = solveTailPinXZ(pivotX, pivotZ, kx, kz, beamRearArmMm, pushRodLengthMm);
  const rearAngle = Math.atan2(tz - pivotZ, tx - pivotX);
  const psi = beamOffsetAngleRad - rearAngle;

  // 3. Pitman push-rod in pitmanPlaneY (clears crank shaft & counterweight at BDC!)
  const pushRodPaths: V3[][] = [
    [pt3(kx, pitmanPlaneY, kz), pt3(tx, pitmanPlaneY, tz)],
    [pt3(tx, rigY, tz), pt3(tx, pitmanPlaneY - 0.4, tz)],
  ];

  // 4. Walking beam + circular-arc horsehead rocking around (pivotX, rigY, pivotZ)
  const frontTipX = pivotX - Math.cos(psi) * (beamFrontArmMm - 2.0);
  const frontTipZ = pivotZ + Math.sin(psi) * (beamFrontArmMm - 2.0);
  const beamTopBackZ = pivotZ + 10.2;

  const arcHalfSpan = 0.54;
  const arcSamples = 12;
  const horseheadArc: V3[] = [];
  for (let i = 0; i <= arcSamples; i++) {
    const ang = Math.PI - psi - arcHalfSpan + (2 * arcHalfSpan * i) / arcSamples;
    horseheadArc.push(pt3(
      pivotX + Math.cos(ang) * beamFrontArmMm,
      rigY,
      pivotZ + Math.sin(ang) * beamFrontArmMm,
    ));
  }
  const horseTop = horseheadArc[0];
  const horseBot = horseheadArc[horseheadArc.length - 1];

  const beamPaths: V3[][] = [
    [pt3(pivotX, rigY - samsonHalfYMm - 1.8, pivotZ), pt3(pivotX, rigY + samsonHalfYMm + 1.8, pivotZ)],
    [pt3(tx, rigY, tz), pt3(pivotX, rigY, pivotZ), pt3(frontTipX, rigY, frontTipZ)],
    [pt3(tx, rigY, tz), pt3(pivotX, rigY, beamTopBackZ), pt3(frontTipX, rigY, frontTipZ)],
    [pt3(pivotX, rigY, pivotZ), pt3(pivotX, rigY, beamTopBackZ)],
    horseheadArc,
    [pt3(frontTipX, rigY, frontTipZ), horseTop],
    [pt3(frontTipX, rigY, frontTipZ), horseBot],
  ];

  // 5. Flexible bridle + straight vertical polished pump rod through stationary wellhead guide
  const strokeOffsetZ = beamFrontArmMm * psi;
  const rodCarrierZ = r3(guideZ + 21.0 + strokeOffsetZ);
  const rodBottomZ = r3(Math.max(3.5, guideZ - 18.0 + strokeOffsetZ));

  const bridleWrapPts: V3[] = [];
  const startWrapAng = Math.PI - psi - arcHalfSpan;
  const wrapSteps = 6;
  for (let i = 0; i <= wrapSteps; i++) {
    const ang = startWrapAng + ((Math.PI - startWrapAng) * i) / wrapSteps;
    bridleWrapPts.push(pt3(
      pivotX + Math.cos(ang) * (beamFrontArmMm + 0.6),
      rigY,
      pivotZ + Math.sin(ang) * (beamFrontArmMm + 0.6),
    ));
  }
  bridleWrapPts.push(pt3(wellX, rigY, rodCarrierZ));

  const pumpRodPaths: V3[][] = [
    bridleWrapPts,
    // Rigid straight vertical polished rod going through the stationary wellhead guide ring at guideZ
    [pt3(wellX, rigY, rodCarrierZ), pt3(wellX, rigY, rodBottomZ)],
    circlePolyline([wellX, rigY, rodCarrierZ], 2.0, [0, 0, 1], 12),
  ];

  const movingBodies: MovingWireBody[] = [
    {
      id: 'pumpjack-crank',
      label: 'Crank arm, counterweight, and direct D-shaft coupling',
      motionKind: 'spin',
      axisOrigin: [crankX, crankPlaneY, crankZ],
      axisDirection: [0, 1, 0],
      netName: null,
      wireDiameterMm: BEAM_WIRE_DIA_MM,
      material: 'brass',
      paths: crankPaths,
      joints: [pt3(crankX, crankPlaneY, crankZ), pt3(kx, crankPlaneY, kz), pt3(cwx, crankPlaneY, cwz)],
    },
    {
      id: 'pumpjack-push-rod',
      label: 'Pitman push rod',
      motionKind: 'linkage',
      axisOrigin: [kx, pitmanPlaneY, kz],
      axisDirection: [0, 1, 0],
      netName: null,
      wireDiameterMm: ROD_WIRE_DIA_MM,
      material: 'brass',
      paths: pushRodPaths,
      joints: [pt3(kx, pitmanPlaneY, kz), pt3(tx, pitmanPlaneY, tz), pt3(tx, rigY, tz)],
    },
    {
      id: 'pumpjack-walking-beam',
      label: 'Walking beam and curved horsehead',
      motionKind: 'linkage',
      axisOrigin: [pivotX, rigY, pivotZ],
      axisDirection: [0, 1, 0],
      netName: null,
      wireDiameterMm: BEAM_WIRE_DIA_MM,
      material: 'brass',
      paths: beamPaths,
      joints: [pt3(pivotX, rigY, pivotZ), pt3(frontTipX, rigY, frontTipZ), horseTop, horseBot],
    },
    {
      id: 'pumpjack-polished-rod',
      label: 'Horsehead bridle and vertical polished pump rod',
      motionKind: 'linkage',
      axisOrigin: [wellX, rigY, guideZ],
      axisDirection: [0, 0, 1],
      netName: null,
      wireDiameterMm: ROD_WIRE_DIA_MM,
      material: 'brass',
      paths: pumpRodPaths,
      joints: [pt3(wellX, rigY, rodCarrierZ)],
    },
  ];

  return {
    primaryAngleRad: crankAngleRad,
    gondolaSwingRad: 0,
    movingBodies,
    circuitClosed,
  };
}

export function buildOilRigKinetic(
  spec: Spec,
  kinetic: OilRigKineticSpec,
  supplyVoltageV = 5.0,
): BuiltKinetic {
  const geom = resolveOilRigGeometry(spec, kinetic);
  const {
    rigY, derrickX, towerHeightMm, wellX, pivotX, pivotZ,
    crankX, crankZ, couplingY, samsonHalfYMm, guideZ,
  } = geom;

  // 1. Tapered 4-leg wire lattice drilling derrick with cross-braces + LED lantern brackets
  const bays = Math.max(4, Math.min(7, Math.round(towerHeightMm / 18)));
  const derrick = buildVerticalLatticeTower({
    centerX: derrickX,
    centerY: rigY,
    bottomWidthMm: 20.0,
    topWidthMm: 8.0,
    bottomZMm: FLOOR_Z_MM,
    topZMm: towerHeightMm,
    bays,
  });
  const ledIds = [
    ...(kinetic.beaconLedPartId ? [kinetic.beaconLedPartId] : []),
    ...(kinetic.towerLedPartIds ?? []),
  ];
  for (const ledId of ledIds) {
    const ledPart = spec.parts.find(p => p.id === ledId);
    if (!ledPart || ledPart.pos[2] <= 4) continue;
    // Carry each LED by its grounded cathode lead below the body (z = +1.5 < rim +3.0, above tip -2.5 so router exit stays open)
    const gripPt = pt3(ledPart.pos[0] - 1.27, ledPart.pos[1], ledPart.pos[2] + 1.5);
    const snapLevel = derrick.levelCorners.find(
      lvl => lvl[0][2] >= ledPart.pos[2] - 2.0 && lvl[0][2] <= ledPart.pos[2] + 2.5,
    );
    const anchorZ = snapLevel ? snapLevel[0][2] : Math.min(towerHeightMm, gripPt[2]);
    const t = Math.max(0, Math.min(1, (anchorZ - FLOOR_Z_MM) / (towerHeightMm - FLOOR_Z_MM)));
    const halfW = (20.0 + (8.0 - 20.0) * t) * 0.5;
    const postCorners: V3[] = snapLevel ?? [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) =>
      pt3(derrickX + sx * halfW, rigY + sy * halfW, anchorZ),
    );
    const cornerOrder = postCorners
      .map((pt, ci) => ({ pt, ci, d: Math.hypot(pt[0] - gripPt[0], pt[1] - gripPt[1], pt[2] - gripPt[2]) }))
      .sort((a, b) => a.d - b.d);
    const anchorA = anchorZ >= towerHeightMm - 0.01 && cornerOrder[0].d < 6.5
      ? cornerOrder[3].pt
      : cornerOrder[0].pt;
    const anchorB = cornerOrder[1].pt;
    derrick.paths.push([anchorA, gripPt, anchorB]);
    derrick.joints.push(anchorA, gripPt, anchorB);
  }

  // 2. Samson post A-frame + Crank pedestal + Wellhead rod-guide frame
  const samsonLeftBearing = bearingEyeletPaths(
    [pivotX, rigY - samsonHalfYMm, pivotZ],
    [0, 1, 0],
    1.05,
    BEAM_WIRE_DIA_MM,
    [pivotX, rigY - samsonHalfYMm, pivotZ - 3.0],
  );
  const samsonRightBearing = bearingEyeletPaths(
    [pivotX, rigY + samsonHalfYMm, pivotZ],
    [0, 1, 0],
    1.05,
    BEAM_WIRE_DIA_MM,
    [pivotX, rigY + samsonHalfYMm, pivotZ - 3.0],
  );
  const crankLeftBearing = bearingEyeletPaths(
    [crankX, rigY - samsonHalfYMm, crankZ],
    [0, 1, 0],
    1.05,
    BEAM_WIRE_DIA_MM,
    [crankX, rigY - samsonHalfYMm, crankZ - 3.0],
  );
  const crankRightBearing = bearingEyeletPaths(
    [crankX, rigY + samsonHalfYMm, crankZ],
    [0, 1, 0],
    1.05,
    BEAM_WIRE_DIA_MM,
    [crankX, rigY + samsonHalfYMm, crankZ - 3.0],
  );

  const guideRing = circlePolyline([wellX, rigY, guideZ], 2.4, [0, 0, 1], 16);
  const wellheadSupportPaths: V3[][] = [
    guideRing,
    [guideRing[0], pt3(wellX - 4.0, rigY - 7.0, FLOOR_Z_MM)],
    [guideRing[8], pt3(wellX - 4.0, rigY + 7.0, FLOOR_Z_MM)],
    [guideRing[12], pt3(derrickX + 10.0, rigY - 10.0, FLOOR_Z_MM)],
  ];

  const samsonPaths: V3[][] = [
    ...samsonLeftBearing.paths,
    ...samsonRightBearing.paths,
    ...crankLeftBearing.paths,
    ...crankRightBearing.paths,
    ...wellheadSupportPaths,
  ];
  const samsonJoints: V3[] = [
    ...samsonLeftBearing.joints,
    ...samsonRightBearing.joints,
    ...crankLeftBearing.joints,
    ...crankRightBearing.joints,
  ];

  for (const side of [-1, 1] as const) {
    const sy = r3(rigY + side * samsonHalfYMm);
    const footY = r3(rigY + side * (samsonHalfYMm + 3.0));
    const apex: V3 = pt3(pivotX, sy, pivotZ - 3.0);
    const midLeft: V3 = pt3(pivotX - 7.5, r3((sy + footY) * 0.5), r3((pivotZ - 3.0 + FLOOR_Z_MM) * 0.5));
    const frontFoot: V3 = pt3(pivotX - 14.0, footY, FLOOR_Z_MM);
    const rearFoot: V3 = pt3(pivotX + 14.0, footY, FLOOR_Z_MM);
    samsonPaths.push([frontFoot, midLeft, apex, rearFoot]);
    samsonJoints.push(frontFoot, rearFoot);

    const crankApex: V3 = pt3(crankX, sy, crankZ - 3.0);
    const crankMid: V3 = pt3(crankX + 4.0, r3((sy + footY) * 0.5), r3((crankZ - 3.0 + FLOOR_Z_MM) * 0.5));
    const crankFrontFoot: V3 = pt3(crankX - 8.0, footY, FLOOR_Z_MM);
    const crankRearFoot: V3 = pt3(crankX + 9.0, footY, FLOOR_Z_MM);
    // Tie rearFoot -> crankFrontFoot continuously into the crank A-frame (zero loose 5 mm stub!)
    samsonPaths.push([rearFoot, crankFrontFoot, crankApex, crankMid, crankRearFoot]);
    samsonJoints.push(crankFrontFoot, crankRearFoot);
  }
  samsonPaths.push([
    pt3(crankX + 4.0, r3(rigY - samsonHalfYMm - 1.5), r3((crankZ - 3.0 + FLOOR_Z_MM) * 0.5)),
    pt3(crankX + 4.0, r3(rigY + samsonHalfYMm + 1.5), r3((crankZ - 3.0 + FLOOR_Z_MM) * 0.5)),
  ]);
  samsonPaths.push([
    pt3(pivotX - 7.5, r3(rigY - samsonHalfYMm - 1.5), r3((pivotZ - 3.0 + FLOOR_Z_MM) * 0.5)),
    pt3(pivotX - 7.5, r3(rigY + samsonHalfYMm + 1.5), r3((pivotZ - 3.0 + FLOOR_Z_MM) * 0.5)),
  ]);

  const motorPart = spec.parts.find(part => part.id === kinetic.motorPartId);
  const motorWrap = motorPart
    ? buildGearedMotorWrap(motorPart, {
        floorZMm: FLOOR_Z_MM,
        dropFeet: true,
        wireRadiusClearMm: BEAM_WIRE_DIA_MM * 0.5 + 0.05,
      })
    : { paths: [], joints: [] };

  const stationaryStructures: KineticWireGroup[] = [
    {
      id: 'oil-rig-derrick',
      label: 'Tapered wire-lattice drilling derrick',
      netName: kinetic.groundNetName,
      wireDiameterMm: LATTICE_WIRE_DIA_MM,
      material: 'brass',
      paths: derrick.paths,
      joints: derrick.joints,
      connectSegments: derrick.levelCorners.slice(0, -1).map((lvl, idx) => [
        lvl[0],
        derrick.levelCorners[idx + 1][0],
      ]),
    },
    {
      id: 'oil-rig-samson-frame',
      label: 'Pumpjack Samson post, crank pedestals, wellhead guide, and tucked N20 motor wrap',
      netName: kinetic.groundNetName,
      wireDiameterMm: BEAM_WIRE_DIA_MM,
      material: 'brass',
      paths: [...samsonPaths, ...motorWrap.paths],
      joints: [...samsonJoints, ...motorWrap.joints],
    },
    ...(buildControlPanelStand(spec, 'oil-rig') ? [buildControlPanelStand(spec, 'oil-rig')!] : []),
  ];

  // Sweep 360 deg to measure exact swept envelope and peak unbalanced crank torque
  let sx0 = Infinity, sx1 = -Infinity, sy0 = Infinity, sy1 = -Infinity, sz0 = Infinity, sz1 = -Infinity;
  let maxCrankGravityTorqueMNm = 0;

  for (let deg = 0; deg < 360; deg += 6) {
    const pose = evaluateOilRigPose(geom, (deg * Math.PI) / 180, true);
    for (const body of pose.movingBodies) {
      for (const poly of body.paths) {
        for (const p of poly) {
          if (p[0] < sx0) sx0 = p[0];
          if (p[0] > sx1) sx1 = p[0];
          if (p[1] < sy0) sy0 = p[1];
          if (p[1] > sy1) sy1 = p[1];
          if (p[2] < sz0) sz0 = p[2];
          if (p[2] > sz1) sz1 = p[2];
        }
      }
    }
    const dTheta = 0.02;
    const poseNext = evaluateOilRigPose(geom, (deg * Math.PI) / 180 + dTheta, true);
    let pe0 = 0;
    let pe1 = 0;
    for (let b = 0; b < pose.movingBodies.length; b++) {
      const m0 = wireMassAndCentroid(pose.movingBodies[b].paths, pose.movingBodies[b].wireDiameterMm);
      const m1 = wireMassAndCentroid(poseNext.movingBodies[b].paths, poseNext.movingBodies[b].wireDiameterMm);
      pe0 += (m0.massGrams / 1000) * GRAVITY_M_PER_S2 * m0.centroid[2];
      pe1 += (m1.massGrams / 1000) * GRAVITY_M_PER_S2 * m1.centroid[2];
    }
    const gravTorqueMNm = Math.abs((pe1 - pe0) / dTheta);
    if (gravTorqueMNm > maxCrankGravityTorqueMNm) maxCrankGravityTorqueMNm = gravTorqueMNm;
  }

  const frictionTorqueMNm = BRASS_BEARING_FRICTION_COEFF * 0.6 * (BEAM_WIRE_DIA_MM * 0.5) * 2.2;
  const requiredPeakTorqueMNm = maxCrankGravityTorqueMNm + frictionTorqueMNm;

  const ledCount = (kinetic.beaconLedPartId ? 1 : 0) + (kinetic.towerLedPartIds?.length ?? 0);
  const ctrlDraw = kinetic.controlMode === 'pico-knob' ? 0.045 : kinetic.controlMode === 'switch' ? 0.0 : 0.010;
  const drive = computeGearedDriveSpecification({
    supplyVoltageV,
    controlMode: kinetic.controlMode,
    ratioKey: '380:1',
    ballastResistanceOhms: GEARED_LIMIT_RESISTOR_2W.resistanceOhms,
    requiredPeakTorqueMNm,
    extraCircuitCurrentAmps: ctrlDraw + ledCount * 0.008,
    couplingDiameterMm: 4.6,
    separateLoadBearing: true,
    shaftSideLoadNote:
      'Twin stationary brass crank-pedestal bearings carry all crank and pitman radial loads; Pololu #4790 380:1 steel-plate gearbox shaft only turns.',
  });

  const restPose = evaluateOilRigPose(geom, 0, true);
  const sweptBox: SweptKeepoutBox = [
    r3(sx0 - 2.0),
    r3(sx1 + 2.0),
    r3(sy0 - 2.0),
    r3(sy1 + 2.0),
    r3(Math.max(FLOOR_Z_MM + 3.0, sz0 - 2.0)),
    r3(sz1 + 2.0),
  ];

  const bearings: BearingSpec[] = [
    {
      id: 'samson-bearing-left',
      label: 'Samson post walking-beam bearing (left)',
      center: [pivotX, rigY - samsonHalfYMm, pivotZ],
      axis: [0, 1, 0],
      shaftRadiusMm: BEAM_WIRE_DIA_MM * 0.5,
      innerRadiusMm: 1.05,
      lengthMm: 3.0,
      radialPlayMm: 0.25,
      isSlipContact: false,
      netName: kinetic.groundNetName,
    },
    {
      id: 'samson-bearing-right',
      label: 'Samson post walking-beam bearing (right)',
      center: [pivotX, rigY + samsonHalfYMm, pivotZ],
      axis: [0, 1, 0],
      shaftRadiusMm: BEAM_WIRE_DIA_MM * 0.5,
      innerRadiusMm: 1.05,
      lengthMm: 3.0,
      radialPlayMm: 0.25,
      isSlipContact: false,
      netName: kinetic.groundNetName,
    },
    {
      id: 'crank-bearing-left',
      label: 'Crank pedestal bearing (left)',
      center: [crankX, rigY - samsonHalfYMm, crankZ],
      axis: [0, 1, 0],
      shaftRadiusMm: BEAM_WIRE_DIA_MM * 0.5,
      innerRadiusMm: 1.05,
      lengthMm: 3.0,
      radialPlayMm: 0.25,
      isSlipContact: false,
      netName: kinetic.groundNetName,
    },
    {
      id: 'crank-bearing-right',
      label: 'Crank pedestal bearing (right)',
      center: [crankX, rigY + samsonHalfYMm, crankZ],
      axis: [0, 1, 0],
      shaftRadiusMm: BEAM_WIRE_DIA_MM * 0.5,
      innerRadiusMm: 1.05,
      lengthMm: 3.0,
      radialPlayMm: 0.25,
      isSlipContact: false,
      netName: kinetic.groundNetName,
    },
  ];

  const intentionalContacts: IntentionalContact[] = [
    {
      id: 'samson-pivot',
      kind: 'bearing',
      description: 'Walking-beam axle rocks in the two Samson-post brass eyelet bearings.',
      point: [pivotX, rigY, pivotZ],
      zoneRadiusMm: samsonHalfYMm + 4.0,
      bodyIds: ['oil-rig-samson-frame', 'pumpjack-walking-beam'],
      netName: null,
    },
    {
      id: 'crank-pivot',
      kind: 'bearing',
      description: 'Crank shaft turns in the two crank-pedestal brass eyelet bearings.',
      point: [crankX, rigY, crankZ],
      zoneRadiusMm: samsonHalfYMm + 4.0,
      bodyIds: ['oil-rig-samson-frame', 'pumpjack-crank'],
      netName: null,
    },
    {
      id: 'oil-rig-dshaft-coupling',
      kind: 'shaft-coupling',
      description: 'Direct D-shaft coupling connecting the Pololu #4790 380:1 N20 3 mm D-shaft to the pumpjack crank shaft.',
      point: [crankX, couplingY, crankZ],
      zoneRadiusMm: 9.0,
      bodyIds: ['oil-rig-samson-frame', 'pumpjack-crank'],
      netName: null,
    },
    {
      id: 'crank-pin-joint',
      kind: 'bearing',
      description: 'Pitman push-rod lower eye turns on the eccentric crank pin.',
      point: [crankX, geom.pitmanPlaneY, crankZ],
      zoneRadiusMm: geom.crankRadiusMm + 6.0,
      bodyIds: ['pumpjack-crank', 'pumpjack-push-rod'],
      netName: null,
    },
    {
      id: 'tail-pin-joint',
      kind: 'bearing',
      description: 'Pitman push-rod upper eye turns on the walking-beam rear tail pin.',
      point: [pivotX + geom.beamRearArmMm * 0.88, (rigY + geom.pitmanPlaneY) * 0.5, pivotZ + 4.0],
      zoneRadiusMm: 28.0,
      bodyIds: ['pumpjack-push-rod', 'pumpjack-walking-beam'],
      netName: null,
    },
    {
      id: 'horsehead-bridle',
      kind: 'rod-guide',
      description: 'Flexible wire bridle wraps off the curved horsehead arc onto the vertical polished rod.',
      point: [wellX + 6.0, rigY, pivotZ + 8.0],
      zoneRadiusMm: 36.0,
      bodyIds: ['pumpjack-walking-beam', 'pumpjack-polished-rod'],
      netName: null,
    },
    {
      id: 'wellhead-rod-guide',
      kind: 'rod-guide',
      description: 'Polished pump rod slides straight up and down through the stationary brass wellhead guide ring.',
      point: [wellX, rigY, guideZ],
      zoneRadiusMm: 5.0,
      bodyIds: ['oil-rig-samson-frame', 'pumpjack-polished-rod'],
      netName: null,
    },
  ];

  const softWires: SoftWireRun[] = [
    {
      id: 'horsehead-bridle',
      netName: null,
      description: 'Flexible brass-braid horsehead bridle wrapping smoothly around the curved horsehead arc.',
      diameterMm: 0.6,
      paths: [restPose.movingBodies[3].paths[0]],
    },
  ];

  return {
    kind: 'oil-rig',
    title: spec.title ?? 'Oil Rig and Pumpjack',
    summary:
      `Drilling derrick (${towerHeightMm} mm) + nodding pumpjack (${kinetic.strokeLengthMm} mm vertical stroke at ${drive.outputRpm.toFixed(1)} strokes/min ` +
      `direct from tucked Pololu #4790 380:1 LP 6V N20 gearmotor; ${drive.torqueReserveRatio.toFixed(1)}x torque reserve, min transmission angle ${geom.minTransmissionAngleDeg.toFixed(0)} deg).`,
    safetyNotes: [
      `Balanced Grashof four-bar linkage (no dead points; min transmission angle ${geom.minTransmissionAngleDeg.toFixed(1)} deg) direct-driven at ${drive.outputRpm.toFixed(1)} spm with 1803BK speed board and 10 ohm 2 W limiter (${(drive.stallCurrentAmps * 1000).toFixed(0)} mA stall, ${drive.stalledOutputTorqueMNm?.toFixed(1)} <= ${drive.gearboxTorqueLimitMNm?.toFixed(0)} mN*m steel-plate gear limit).`,
      'Check the labels printed under your board before you solder. Motor current stays on sleeved feed and return; derrick LEDs run behind 330 ohm resistors.',
    ],
    drive,
    stationaryStructures,
    bearings,
    intentionalContacts,
    softWires,
    sweptBoxes: [sweptBox],
    restPose,
    namedFreeEnds: (() => {
      const ends: { bodyId: string; label: string; point: V3 }[] = [];
      const crank = restPose.movingBodies.find(b => b.id === 'pumpjack-crank');
      const pushRod = restPose.movingBodies.find(b => b.id === 'pumpjack-push-rod');
      const beam = restPose.movingBodies.find(b => b.id === 'pumpjack-walking-beam');
      const polished = restPose.movingBodies.find(b => b.id === 'pumpjack-polished-rod');
      if (crank?.paths[0]) ends.push({ bodyId: 'pumpjack-crank', label: 'crank shaft front bearing tip', point: crank.paths[0][0] });
      if (crank?.paths[1]) ends.push({ bodyId: 'pumpjack-crank', label: 'crank throw pin tip', point: crank.paths[1][crank.paths[1].length - 1] });
      if (pushRod?.paths[0]) ends.push({ bodyId: 'pumpjack-push-rod', label: 'pitman crank-pin eye', point: pushRod.paths[0][0] });
      if (pushRod?.paths[1]) ends.push({ bodyId: 'pumpjack-push-rod', label: 'pitman walking-beam tail-pin pivot', point: pushRod.paths[1][0] });
      if (beam?.paths[0]) {
        ends.push(
          { bodyId: 'pumpjack-walking-beam', label: 'walking-beam pivot axle -Y tip', point: beam.paths[0][0] },
          { bodyId: 'pumpjack-walking-beam', label: 'walking-beam pivot axle +Y tip', point: beam.paths[0][beam.paths[0].length - 1] },
        );
      }
      if (polished?.paths[0]) ends.push({ bodyId: 'pumpjack-polished-rod', label: 'horsehead bridle top anchor hook', point: polished.paths[0][0] });
      if (polished?.paths[1]) ends.push({ bodyId: 'pumpjack-polished-rod', label: 'polished pump rod plunger tip', point: polished.paths[1][polished.paths[1].length - 1] });
      return ends;
    })(),
  };
}
