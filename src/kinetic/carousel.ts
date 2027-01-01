// Simplified 1.0 mm brass Carousel sculpture driven directly by an N20 micro metal gearmotor
// (Pololu #1095, 250:1 LP 6V, wcrl-n20-gearmotor) tucked right under the turning axis inside a 4-leg
// brass pedestal cage. No rubber bands, no countershaft, no big grooved drive wheel, no side motor box.
// A separate 27 mm circular brass thrust/radial bearing ring on the 4-leg pedestal carries 100% of pavilion
// weight and any 2 N side push on the roof rim; the N20 3 mm D-shaft only turns the removable D-hub collar.
import type { Spec, SpecNet, SpecPart, V3 } from '../types.ts';
import {
  buildCarouselPieces,
  CAROUSEL_DEFAULT_CANOPY_MM,
  CAROUSEL_DEFAULT_HORSES,
  CAROUSEL_DEFAULT_RIBS,
  CAROUSEL_WIRE_DIA_MM,
  carouselNamedFreeEnds,
  type CarouselCutList,
  type CarouselLayoutDims,
} from './carousel-pieces.ts';
import { buildControlPanelStand, buildMotorControlPanel, kineticPart, makeKineticLibraryMark } from './control-panel.ts';
import { BRASS_BEARING_FRICTION_COEFF, computeGearedDriveSpecification, GEARED_LIMIT_RESISTOR_2W, GRAVITY_M_PER_S2 } from './drive.ts';
import {
  buildGearedMotorWrap,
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
  CarouselKineticSpec,
  IntentionalContact,
  KineticControlMode,
  KineticPose,
  KineticPowerSource,
  KineticWireGroup,
  MovingWireBody,
  SweptKeepoutBox,
} from './types.ts';

export type CarouselGeometry = CarouselLayoutDims;

export function resolveCarouselGeometry(spec: Spec, kinetic: CarouselKineticSpec): CarouselGeometry {
  const diameter = Math.max(70, Math.min(140, kinetic.canopyDiameterMm));
  const canopyRadiusMm = r3(diameter * 0.5);
  const horseOrbitRadiusMm = r3(Math.max(25.0, canopyRadiusMm * 0.715)); // 40.04 mm for 112 mm canopy
  const deckRadiusMm = r3(horseOrbitRadiusMm + 1.05);                     // 41.09 mm

  const motorPart = spec.parts.find(p => p.id === kinetic.motorPartId);
  const motorShaft = motorPart ? gearedMotorWorldShaft(motorPart) : null;
  const cx = motorShaft ? r3(motorShaft.hubCenter[0]) : (kinetic.canopyCenterXY?.[0] ?? 0);
  const cy = motorShaft ? r3(motorShaft.hubCenter[1]) : (kinetic.canopyCenterXY?.[1] ?? 0);
  const shaftTipZ = motorShaft ? r3(motorShaft.shaftTip[2]) : 25.8;

  // Deck hub collar sits right on the upper end of the 3.0 mm N20 D-shaft (shaft tip = z + 35.8 mm)
  const deckZ = r3(Math.max(23.0, shaftTipZ - 2.0));      // 23.8 mm (35.8 mm above wood z = -12.0)
  const rotRaceZ = r3(deckZ - 2.1);                       // 20.9 mm (1.05 mm below spokes at deckZ - 1.05)
  const bearingRingZ = r3(rotRaceZ - 1.4);                // 19.5 mm (0.40 mm running clearance under rotRaceZ)
  const eavesZ = r3(deckZ + 34.0);                        // 57.0 mm (34 mm headroom for ~29 mm galloping horses)
  const apexZ = r3(eavesZ + Math.max(24.0, Math.min(40.0, canopyRadiusMm * 0.643))); // 93.0 mm (36 mm cone rise)
  const finialTopZ = r3(apexZ + 13.0);                    // 106.0 mm (closed rounded top finial)

  const ribCount = Math.max(6, Math.min(12, Math.round(kinetic.ribCount)));
  const horseCount = Math.max(3, Math.min(8, Math.round(kinetic.seatCount)));

  return {
    center: [cx, cy],
    canopyRadiusMm,
    deckRadiusMm,
    horseOrbitRadiusMm,
    bearingRingRadiusMm: 13.5,
    guideRingRadiusMm: 12.0,
    hubCollarRadiusMm: 2.05,
    baseFootRadiusMm: 24.0,
    motorShaftCenter: pt3(cx, cy, deckZ),
    motorShaftTipZ: shaftTipZ,
    floorZ: FLOOR_Z_MM,
    bearingRingZ,
    rotRaceZ,
    deckZ,
    eavesZ,
    apexZ,
    finialTopZ,
    ribCount,
    horseCount,
  };
}

export function carouselCutListFor(spec: Spec, kinetic: CarouselKineticSpec): CarouselCutList {
  return buildCarouselPieces(resolveCarouselGeometry(spec, kinetic));
}

let lastCarouselKey = '';
let lastCarouselPavilion: { paths0: V3[][]; joints0: V3[] } | null = null;

export function evaluateCarouselPose(
  _kinetic: CarouselKineticSpec,
  geom: CarouselGeometry,
  angleRad: number,
  circuitClosed = true,
): KineticPose {
  const [cx, cy] = geom.center;
  const axis: V3 = [0, 0, 1];
  const origin: V3 = [cx, cy, geom.deckZ];
  const cacheKey = `${cx},${cy},${geom.canopyRadiusMm},${geom.ribCount},${geom.horseCount},${geom.deckZ},${geom.eavesZ},${geom.apexZ}`;
  if (cacheKey !== lastCarouselKey || !lastCarouselPavilion) {
    const cutList = buildCarouselPieces(geom);
    const pavilionPieces = cutList.pieces.filter(p => p.group === 'pavilion');
    lastCarouselPavilion = {
      paths0: pavilionPieces.map(p => p.corners),
      joints0: pavilionPieces.flatMap(p => p.joints),
    };
    lastCarouselKey = cacheKey;
  }
  const { paths0, joints0 } = lastCarouselPavilion;

  const pavilionBody: MovingWireBody = {
    id: 'carousel-pavilion',
    label: 'Carousel steep scalloped canopy, 6 galloping horses, deck, and direct D-shaft hub',
    motionKind: 'spin',
    axisOrigin: origin,
    axisDirection: axis,
    netName: null,
    wireDiameterMm: CAROUSEL_WIRE_DIA_MM,
    material: 'brass',
    paths: rotatePathsAroundAxis(paths0, origin, axis, angleRad),
    joints: joints0.map(j => rotateAroundAxis(j, origin, axis, angleRad)),
  };

  return {
    primaryAngleRad: angleRad,
    gondolaSwingRad: 0,
    movingBodies: [pavilionBody],
    circuitClosed,
  };
}

export function buildCarouselKinetic(spec: Spec, kinetic: CarouselKineticSpec, supplyVoltageV = 5.0): BuiltKinetic {
  const geom = resolveCarouselGeometry(spec, kinetic);
  const [cx, cy] = geom.center;
  const cutList = buildCarouselPieces(geom);
  const mastPieces = cutList.pieces.filter(p => p.group === 'mast');
  const mastPaths: V3[][] = mastPieces.map(p => p.corners);
  const mastJoints: V3[] = mastPieces.flatMap(p => p.joints);

  // Brass wire wrap hugging the N20 motor can tucked inside the 4-leg pedestal, tied directly to the 4 splayed legs
  const motorPart = spec.parts.find(p => p.id === kinetic.motorPartId);
  if (motorPart) {
    const wrap = buildGearedMotorWrap(motorPart, { floorZMm: FLOOR_Z_MM, dropFeet: false });
    mastPaths.push(...wrap.paths);
    mastJoints.push(...wrap.joints);
    // Short horizontal struts soldering the two wrap collars directly into the 4 splayed pyramid legs
    const legTopR = geom.bearingRingRadiusMm;
    const legBotR = geom.baseFootRadiusMm;
    const legTopZ = geom.bearingRingZ - 1.05;
    const legBotZ = geom.floorZ;
    for (const corners of wrap.collarCorners) {
      const cz = corners[0][2];
      const frac = Math.max(0, Math.min(1, (cz - legBotZ) / Math.max(1, legTopZ - legBotZ)));
      const legRAtZ = legBotR + (legTopR - legBotR) * frac;
      for (let i = 0; i < 4; i++) {
        const a = Math.PI / 4 + i * (Math.PI / 2);
        const legPt = pt3(cx + Math.cos(a) * legRAtZ, cy + Math.sin(a) * legRAtZ, cz);
        // Connect nearest wrap corner to leg point
        const bestCorner = corners.reduce((best, c) =>
          Math.hypot(c[0] - legPt[0], c[1] - legPt[1]) < Math.hypot(best[0] - legPt[0], best[1] - legPt[1]) ? c : best,
        );
        mastPaths.push([bestCorner, legPt]);
        mastJoints.push(legPt);
      }
    }
  }

  // Solder-fillet ties bridging the 1.05 mm lap joints from the 4 splayed legs to the stationary bearing ring
  // (models physical lap solder joints in the 3D FEM strength check so mast-bearing-ring is rigidly grounded)
  const bearingRingPiece = mastPieces.find(p => p.id === 'mast-bearing-ring');
  if (bearingRingPiece) {
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + i * (Math.PI / 2);
      const legTop = pt3(cx + Math.cos(a) * geom.bearingRingRadiusMm, cy + Math.sin(a) * geom.bearingRingRadiusMm, geom.bearingRingZ - 1.05);
      // Connect leg top to the closest vertex on the stationary bearing ring polyline
      const ringPt = bearingRingPiece.corners.reduce((best, p) =>
        Math.hypot(p[0] - legTop[0], p[1] - legTop[1], p[2] - legTop[2]) <
        Math.hypot(best[0] - legTop[0], best[1] - legTop[1], best[2] - legTop[2])
          ? p
          : best,
      );
      mastPaths.push([legTop, ringPt]);
    }
  }

  // Grounded LED V-brace legs holding the 4 stationary uplight LEDs around the pedestal on the wood base
  const baseLegFeet = mastPieces
    .filter(p => p.shapeCode === 'M')
    .map(p => p.corners[0]);
  for (const ledPart of spec.parts) {
    if (ledPart.type !== 'led') continue;
    const lx = ledPart.pos[0];
    const ly = ledPart.pos[1];
    const lz = ledPart.pos[2];
    const grip = pt3(lx, ly + 2.6, lz + 3.0);
    const footA = pt3(lx - 2.5, ly + 4.0, FLOOR_Z_MM);
    const footB = pt3(lx + 2.5, ly + 4.0, FLOOR_Z_MM);
    const nearestMastFoot = baseLegFeet.reduce((best, f) =>
      Math.hypot(f[0] - lx, f[1] - ly) < Math.hypot(best[0] - lx, best[1] - ly) ? f : best,
    );
    mastPaths.push([nearestMastFoot, footA, grip, footB]);
    mastJoints.push(footA, footB, grip);
  }

  const restPose = evaluateCarouselPose(kinetic, geom, 0, true);
  const rotMass = wireMassAndCentroid(restPose.movingBodies[0].paths, CAROUSEL_WIRE_DIA_MM);

  // Thrust + light radial friction on the separate 27 mm brass bearing ring (zero belt pull, zero countershaft friction!)
  const weightN = (rotMass.massGrams / 1000) * GRAVITY_M_PER_S2;
  const thrustBearingMNm = BRASS_BEARING_FRICTION_COEFF * weightN * geom.bearingRingRadiusMm;
  const requiredPeakTorqueMNm = thrustBearingMNm + 0.55;

  const ledPartsCount = spec.parts.filter(p => p.type === 'led').length;
  const ledCurrentAmps = Math.min(0.04, ledPartsCount * 0.0085);
  const ctrlCurrentAmps = kinetic.controlMode === 'pico-knob' ? 0.045 : kinetic.controlMode === 'switch' ? 0.0 : 0.010;

  const drive = computeGearedDriveSpecification({
    supplyVoltageV,
    controlMode: kinetic.controlMode,
    ratioKey: '250:1',
    ballastResistanceOhms: GEARED_LIMIT_RESISTOR_2W.resistanceOhms,
    requiredPeakTorqueMNm,
    extraCircuitCurrentAmps: ctrlCurrentAmps + ledCurrentAmps,
    hangingPartRadiusMm: geom.horseOrbitRadiusMm,
    couplingDiameterMm: 5.1,
    separateLoadBearing: true,
    shaftSideLoadNote:
      'Pololu publishes no radial/axial shaft load limit for N20 gearmotors; the stationary 27 mm brass ring bearing on the 4-leg pedestal carries all pavilion weight and any 2 N canopy side push so the 3 mm D-shaft only turns.',
  });

  const maxR = geom.canopyRadiusMm + 2.5;
  const sweptPavilionBox: SweptKeepoutBox = [
    r3(cx - maxR),
    r3(cx + maxR),
    r3(cy - maxR),
    r3(cy + maxR),
    r3(geom.bearingRingZ - 1.0),
    r3(geom.finialTopZ + 1.5),
  ];

  const bearings: BearingSpec[] = [
    {
      id: 'carousel-bearing-ring',
      label: 'Separate 27 mm circular brass thrust & radial bearing ring on 4-leg pedestal',
      center: [cx, cy, geom.bearingRingZ],
      axis: [0, 0, 1],
      shaftRadiusMm: 1.5,
      innerRadiusMm: geom.bearingRingRadiusMm - 0.5,
      lengthMm: 2.5,
      radialPlayMm: 0.5,
      isSlipContact: false,
      netName: kinetic.groundNetName,
    },
  ];

  const intentionalContacts: IntentionalContact[] = [
    {
      id: 'carousel-bearing-thrust-contact',
      kind: 'bearing',
      description: 'Rotating 27 mm thrust race & inner guide ring ride on stationary pedestal bearing ring (carries weight & 2 N side push).',
      point: [cx, cy, geom.bearingRingZ + 0.7],
      zoneRadiusMm: geom.bearingRingRadiusMm + 3.0,
      bodyIds: ['carousel-mast', 'carousel-pavilion'],
      netName: null,
    },
    {
      id: 'carousel-dshaft-coupling',
      kind: 'shaft-coupling',
      description: 'Removable central D-hub collar (ID 3.10 mm) slips onto the N20 3.0 mm D-shaft to transmit pure torque.',
      point: [cx, cy, geom.deckZ],
      zoneRadiusMm: 10.0,
      bodyIds: ['carousel-mast', 'carousel-pavilion'],
      netName: null,
    },
  ];

  const legConnectSegs: [V3, V3][] = mastPieces
    .filter(p => p.shapeCode === 'M')
    .map(p => [p.corners[0], p.corners[1]] as [V3, V3]);

  const stationaryStructures: KineticWireGroup[] = [
    {
      id: 'carousel-mast',
      label: '4-leg brass bearing pedestal, 27 mm thrust ring, and tucked N20 motor wrap',
      netName: kinetic.groundNetName,
      wireDiameterMm: CAROUSEL_WIRE_DIA_MM,
      material: 'brass',
      paths: mastPaths,
      joints: mastJoints,
      connectSegments: legConnectSegs,
    },
    ...(buildControlPanelStand(spec, 'carousel') ? [buildControlPanelStand(spec, 'carousel')!] : []),
  ];

  return {
    kind: 'carousel',
    title: spec.title ?? 'Brass Carousel',
    summary:
      `Carousel (${Math.round(geom.canopyRadiusMm * 2)} mm steep pointed scalloped roof, ${geom.horseCount} galloping wire horses, 1.0 mm brass only): ` +
      `${drive.outputRpm.toFixed(1)} RPM direct drive from tucked Pololu #1095 250:1 LP 6V N20 gearmotor ` +
      `(${drive.torqueReserveRatio.toFixed(1)}x torque reserve at lowest speed, separate 27 mm pedestal bearing). ${ledPartsCount} stationary base uplight LEDs.`,
    safetyNotes: [
      `Direct-drive ${drive.outputRpm.toFixed(1)} RPM (Pololu #1095 250:1 LP 6V) with 1803BK speed board (>= 2.2 V) and 10 ohm 2 W limiter: finger-stop stall draws ${(drive.stallCurrentAmps * 1000).toFixed(0)} mA (<= 500 mA USB), heats limiter to ${drive.ballastStallWatts.toFixed(2)} W, and caps gearbox torque at ${drive.stalledOutputTorqueMNm?.toFixed(1)} mN*m (<= ${drive.gearboxTorqueLimitMNm?.toFixed(0)} mN*m Pololu limit).`,
      'Check the labels printed under your board before you solder. Motor tab_a and tab_b have no polarity: swap the two wires to reverse the motor.',
    ],
    drive,
    stationaryStructures,
    bearings,
    intentionalContacts,
    softWires: [],
    sweptBoxes: [sweptPavilionBox],
    restPose,
    namedFreeEnds: carouselNamedFreeEnds(geom),
  };
}

export function makeCarouselSpec(
  opts: {
    canopyDiameterMm?: number;
    ribCount?: number;
    seatCount?: number;
    controlMode?: KineticControlMode;
    powerSource?: KineticPowerSource;
  } = {},
): Spec {
  const canopyDiameterMm = Math.max(70, Math.min(140, Math.round(opts.canopyDiameterMm ?? CAROUSEL_DEFAULT_CANOPY_MM)));
  const ribCount = Math.max(6, Math.min(12, Math.round(opts.ribCount ?? CAROUSEL_DEFAULT_RIBS)));
  const seatCount = Math.max(3, Math.min(8, Math.round(opts.seatCount ?? CAROUSEL_DEFAULT_HORSES)));
  const controlMode: KineticControlMode = opts.controlMode ?? 'speed-board';
  const powerSource: KineticPowerSource = opts.powerSource ?? 'cell-18650';

  const canopyR = canopyDiameterMm * 0.5;

  // N20 micro metal gearmotor (Pololu #1095 250:1 LP 6V, own 35.8 mm model) stands directly under the turning axis (0, 0)
  // with rear solder tabs tab_a / tab_b at X = +-3.45, z = -9.25 mm (2.75 mm above wood top z = -12) so sleeved wires run straight to the speed board.
  const motorPos: V3 = [0, 0, -10.0];

  // 4 stationary base LEDs standing around the pedestal (r = 19.0 mm, outside the 24 x 22 mm N20 motor keepout)
  const ledRingR = 19.0;
  const compact150 = controlMode === 'speed-board' && powerSource === 'cell-18650' && canopyDiameterMm <= 120;
  const ledDefs: { id: string; resId: string; color: string; angleDeg: number; resX: number }[] = compact150
    ? [
        { id: 'led_1', resId: 'r_l1', color: 'yellow', angleDeg: 180, resX: -38 },
        { id: 'led_2', resId: 'r_l2', color: 'orange', angleDeg: 255, resX: -18 },
        { id: 'led_3', resId: 'r_l3', color: 'white', angleDeg: 0, resX: 2 },
        { id: 'led_4', resId: 'r_l4', color: 'red', angleDeg: 90, resX: 18 },
      ]
    : [
        { id: 'led_1', resId: 'r_l1', color: 'yellow', angleDeg: 180, resX: -34 },
        { id: 'led_2', resId: 'r_l2', color: 'orange', angleDeg: 255, resX: -16 },
        { id: 'led_3', resId: 'r_l3', color: 'white', angleDeg: 0, resX: 12 },
        { id: 'led_4', resId: 'r_l4', color: 'red', angleDeg: 90, resX: 34 },
      ];

  // Compact layout fitting every part outline and every wood foot hole >= 4 mm inside one 150 x 150 mm wood plate!
  const panelY = Math.round(-Math.max(canopyR, 54.0) - 8.0); // -64 mm for 112 mm canopy
  const resRowY = compact150 ? -42 : panelY + 22;
  const ledParts: SpecPart[] = [];
  const ledNets: SpecNet[] = [];
  const extraPlusPins: [string, string][] = [];
  const extraGroundPins: [string, string][] = [];

  for (const ld of ledDefs) {
    const rad = (ld.angleDeg * Math.PI) / 180;
    const lx = r3(Math.cos(rad) * ledRingR);
    const ly = r3(Math.sin(rad) * ledRingR);
    const rOhms = ledResistorFor(ld.color, powerSource);
    ledParts.push(
      kineticPart(ld.id, 'led', [lx, ly, -2], [0, 0, 360], `LED ${ld.color} uplight`),
      kineticPart(ld.resId, 'resistor', [ld.resX, resRowY, -2], [0, 0, 360], `${rOhms} ohm ${ld.color} uplight`),
    );
    extraPlusPins.push([ld.resId, 'Pin 0']);
    extraGroundPins.push([ld.id, 'cathode']);
    ledNets.push({ name: `n_${ld.id}`, pins: [[ld.resId, 'Pin 1'], [ld.id, 'anode']] });
  }

  const panel = buildMotorControlPanel({
    controlMode,
    powerSource,
    centerX: 0,
    panelY: panelY - 2,
    knobLabel: '1803BK carousel speed board',
    ballastOhms: GEARED_LIMIT_RESISTOR_2W.resistanceOhms,
    ballastLabel: '10 ohm 2W N20 motor current limit',
    extraSwitchedPlusPins: extraPlusPins,
    extraGroundPins: extraGroundPins,
  });

  if (compact150) {
    // Pack the 18650 cell + front controls cleanly inside one 150 x 150 mm wood plate (X = [-75, +75], Y = [-88, +62])
    // so every part outline, motor pocket, and brass wood foot hole stays >= 4 mm inside all four plate edges.
    const byId = new Map(panel.parts.map(p => [p.id, p]));
    const bat = byId.get('bat1');
    if (bat) { bat.pos = [-24, -73, -2.85]; bat.rot = [0, 0, 360]; }
    const fuse = byId.get('fuse_cell');
    if (fuse) fuse.pos = [22, -55, -2];
    const sw = byId.get('sw_pwr');
    if (sw) sw.pos = [25, -72, 0];
    const spd = byId.get('spd1');
    if (spd) spd.pos = [48, -50, -7.5];
    const rLim = byId.get('r_lim');
    if (rLim) rLim.pos = [56, -24, 0];
  }

  const kinetic: CarouselKineticSpec = {
    kind: 'carousel',
    motorPartId: 'm1',
    canopyDiameterMm,
    ribCount,
    seatCount,
    controlMode,
    powerSource,
    ...(panel.switchPartId ? { switchPartId: panel.switchPartId } : {}),
    ...(panel.speedKnobPartId ? { speedKnobPartId: panel.speedKnobPartId } : {}),
    groundNetName: 'gnd',
    canopyCenterXY: [0, 0],
  };

  const parts: SpecPart[] = [
    kineticPart('m1', 'n20-gearmotor', motorPos, [0, 0, 0], 'Pololu #1095 250:1 LP 6V N20 gearmotor'),
    ...panel.parts,
    ...ledParts,
  ];
  const nets: SpecNet[] = [...panel.nets, ...ledNets];
  const library = makeKineticLibraryMark(parts);

  return {
    title: `Brass Carousel (${canopyDiameterMm} mm)`,
    defaults: { wire_dia_mm: CAROUSEL_WIRE_DIA_MM, lead_len_mm: 5.0 },
    config: { placed: true, style: 'minimal' },
    ...(library ? { library } : {}),
    parts,
    nets,
    kinetic,
  };
}
