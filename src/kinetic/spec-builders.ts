// Spec builders for Ferris wheel, Oil rig, and Helicopter moving sculptures.
// All three use the small N20 micro metal gearmotor (wcrl-n20-gearmotor, Pololu LP 6V) on direct drive
// with 555 PWM knob (default), Pico PWM knob, or slide-switch control.
import type { Spec, SpecNet, SpecPart, V3 } from '../types.ts';
import { buildMotorControlPanel, kineticPart, makeKineticLibraryMark } from './control-panel.ts';
import {
  ferrisRimHalfWidthMm,
  resolveFerrisWheelGeometry,
  SEAT_LED_STANDIN_TYPE,
  SEAT_RESISTOR_OHMS,
  SEAT_RESISTOR_PART_TYPE,
} from './ferris-wheel.ts';
import { pt3, r3 } from './geometry.ts';
import {
  DEFAULT_FERRIS_FILAMENT_MM,
  ferrisFilamentOptionsFor,
  filamentResistorFor,
  filamentSpecFor,
  ledResistorFor,
} from './light-sticks.ts';
import { resolveHelicopterGeometry } from './helicopter.ts';
import { resolveOilRigGeometry } from './oil-rig.ts';
import type {
  FerrisWheelKineticSpec,
  HelicopterKineticSpec,
  KineticControlMode,
  KineticLedColor,
  KineticPowerSource,
  OilRigKineticSpec,
} from './types.ts';

export type FerrisWheelBuildOptions = {
  wheelDiameterMm?: number;
  spokeCount?: number;
  gondolaCount?: number;
  controlMode?: KineticControlMode;
  powerSource?: KineticPowerSource;
  seatLedColor?: KineticLedColor;
  seatFilamentLengthMm?: 18.5 | 26 | 38 | 40;
  ledColors?: KineticLedColor[];
};

export function makeFerrisWheelSpec(opts: FerrisWheelBuildOptions = {}): Spec {
  const wheelDiameterMm = Math.max(60, Math.min(160, Math.round(opts.wheelDiameterMm ?? 120)));
  const spokeCount = Math.max(6, Math.min(16, Math.round(opts.spokeCount ?? 8)));
  const gondolaCount = Math.max(0, Math.min(12, Math.round(opts.gondolaCount ?? 8)));
  const controlMode: KineticControlMode = opts.controlMode ?? 'speed-board';
  const powerSource: KineticPowerSource = opts.powerSource ?? 'cell-18650';
  const seatLedColor: KineticLedColor = opts.seatLedColor ?? opts.ledColors?.[0] ?? 'warm-white';
  const towerColor1: KineticLedColor = opts.ledColors?.[0] ?? seatLedColor;
  const towerColor2: KineticLedColor = opts.ledColors?.[1] ?? seatLedColor;

  const { fitting } = ferrisFilamentOptionsFor(wheelDiameterMm);
  const requestedLen = opts.seatFilamentLengthMm ?? DEFAULT_FERRIS_FILAMENT_MM;
  const chosenFilament = fitting.find(f => f.lengthMm === requestedLen) ?? filamentSpecFor(DEFAULT_FERRIS_FILAMENT_MM);
  const seatFilamentLengthMm = chosenFilament.lengthMm as 18.5 | 26 | 38 | 40;
  const seatResOhms = filamentResistorFor(chosenFilament, powerSource);
  const towerRes1 = ledResistorFor(towerColor1, powerSource);
  const towerRes2 = ledResistorFor(towerColor2, powerSource);

  const radius = wheelDiameterMm * 0.5;
  const rimHalfWidth = ferrisRimHalfWidthMm(radius, chosenFilament.overallLengthMm);
  const towerHalfSpanY = rimHalfWidth + 7.5;
  const chord = gondolaCount >= 2 ? 2 * radius * Math.sin(Math.PI / gondolaCount) : radius;
  const gondolaDropMm = r3(Math.min(chord * 0.62, Math.max(15.2, Math.min(16.8, Math.min(radius * 0.28, chord * 0.56)))));
  const axleZ = r3(Math.max(34.0, radius + gondolaDropMm + 6.0));

  const wheelCenterXY: [number, number] = [0, 0];
  // Pololu #1596 1000:1 LP 6V N20 gearmotor (35.8 mm own model) tucked right behind the right A-frame tower bearing, shaft pointing -Y onto axle!
  const motorPos: V3 = [0, r3(towerHalfSpanY + 38.5), axleZ];

  const panelY = Math.round(-towerHalfSpanY - 40.0);
  const ledRowY = r3(panelY + 22.0);
  // Replace the old shared 150 ohm wheel resistor with a 250 mA resettable PTC polyfuse on the wheel rail,
  // and give each base tower LED its own 560 ohm (~5 mA) resistor so wheel_plus stays at full ~5 V for the
  // per-seat 470 ohm + LED branches (~5 mA each). Spoke star LEDs are replaced (never stacked).
  const ledParts: SpecPart[] = [
    kineticPart('ptc_wheel', 'kc-ptc-0zre0025ff', [-50, ledRowY, -4], [0, 0, 360], '250 mA PTC polyfuse (wheel rail)'),
    kineticPart('r_t1', 'resistor', [-32, ledRowY, -2], [0, 0, 90], `${towerRes1} ohm left tower LED`),
    kineticPart('led_t1', 'led', [-18, ledRowY, -3], [0, 0, 360], `LED ${towerColor1}`),
    kineticPart('j_mot', 'kc-1x02-p2-54mm-vertical', [12, ledRowY, -4], [0, 0, 360], '2-pin sleeved motor lead header'),
    kineticPart('r_t2', 'resistor', [34, ledRowY, -2], [0, 0, 90], `${towerRes2} ohm right tower LED`),
    kineticPart('led_t2', 'led', [48, ledRowY, -3], [0, 0, 360], `LED ${towerColor2}`),
  ];

  const panel = buildMotorControlPanel({
    controlMode,
    powerSource,
    centerX: 0,
    panelY: r3(panelY - 10),
    motorPartId: 'j_mot',
    motorPinNames: ['1', '2'],
    knobLabel: 'Wheel speed knob',
    ballastOhms: 22.0,
    ballastLabel: '22 ohm 2W N20 1000:1 current limit',
    extraSwitchedPlusPins: [['ptc_wheel', '1'], ['r_t2', 'Pin 0']],
    extraGroundPins: [['led_t1', 'cathode'], ['led_t2', 'cathode']],
  });

  const kinetic: FerrisWheelKineticSpec = {
    kind: 'ferris-wheel',
    motorPartId: 'm1',
    motorHeaderPartId: 'j_mot',
    wheelDiameterMm,
    spokeCount,
    gondolaCount,
    controlMode,
    powerSource,
    ...(panel.switchPartId ? { switchPartId: panel.switchPartId } : {}),
    ...(panel.speedKnobPartId ? { speedKnobPartId: panel.speedKnobPartId } : {}),
    plusTowerAnchorPartId: 'ptc_wheel',
    plusNetName: 'wheel_plus',
    groundNetName: 'gnd',
    rimLeds: [],
    seatLedColor,
    seatFilamentLengthMm,
    seatResistorOhms: seatResOhms,
    seatLedPartType: chosenFilament.partType,
    seatResistorPartType: SEAT_RESISTOR_PART_TYPE,
    wheelCenterXY,
  };

  const parts: SpecPart[] = [
    kineticPart('m1', 'n20-gearmotor', motorPos, [90, 0, 0], 'Pololu #1596 1000:1 LP 6V N20 gearmotor'),
    ...panel.parts,
    ...ledParts,
  ];
  const nets: SpecNet[] = [
    ...panel.nets,
    { name: 'wheel_plus', pins: [['ptc_wheel', '2'], ['r_t1', 'Pin 0']] },
    { name: 'n_tower1', pins: [['r_t1', 'Pin 1'], ['led_t1', 'anode']] },
    { name: 'n_tower2', pins: [['r_t2', 'Pin 1'], ['led_t2', 'anode']] },
  ];

  const specDraft: Spec = {
    title: `Brass Ferris Wheel (${wheelDiameterMm} mm)`,
    defaults: { wire_dia_mm: 1.0, lead_len_mm: 5.0 },
    config: { placed: true, style: 'minimal' },
    parts,
    nets,
    kinetic,
  };
  void resolveFerrisWheelGeometry(specDraft, kinetic);
  const libraryBase = makeKineticLibraryMark(parts);
  const extraLib = gondolaCount > 0 ? [chosenFilament.partType, SEAT_RESISTOR_PART_TYPE] : [];
  const mergedLibParts = [...new Set([...(libraryBase?.parts ?? []), ...extraLib])].sort();
  const library = mergedLibParts.length
    ? {
        format: 'wire-studio-library-v1' as const,
        note: 'Uses verified real-STEP parts from public/lib/index.json.',
        parts: mergedLibParts,
      }
    : undefined;
  return library ? { ...specDraft, library } : specDraft;
}

export type OilRigBuildOptions = {
  towerHeightMm?: number;
  strokeLengthMm?: number;
  strokesPerMinuteTarget?: number;
  controlMode?: KineticControlMode;
  powerSource?: KineticPowerSource;
};

export function makeOilRigSpec(opts: OilRigBuildOptions = {}): Spec {
  const towerHeightMm = Math.max(65, Math.min(130, Math.round(opts.towerHeightMm ?? 88)));
  const strokeLengthMm = Math.max(14, Math.min(32, Math.round(opts.strokeLengthMm ?? 22)));
  const strokesPerMinuteTarget = Math.max(6, Math.min(30, Math.round(opts.strokesPerMinuteTarget ?? 24)));
  const controlMode: KineticControlMode = opts.controlMode ?? 'speed-board';
  const powerSource: KineticPowerSource = opts.powerSource ?? 'cell-18650';
  const rigLedR = ledResistorFor('red', powerSource);

  // Pololu #4790 380:1 LP 6V N20 gearmotor (35.8 mm own model) tucked behind crank bearings (+Y), shaft pointing -Y onto crank shaft
  const motorPos: V3 = [36.0, 46.0, 22.0];
  const draftKinetic: OilRigKineticSpec = {
    kind: 'oil-rig',
    motorPartId: 'm1',
    towerHeightMm,
    strokeLengthMm,
    strokesPerMinuteTarget,
    controlMode,
    powerSource,
    beaconLedPartId: 'led_beacon',
    towerLedPartIds: ['led_mid', 'led_low'],
    groundNetName: 'gnd',
  };

  const tempSpec: Spec = {
    parts: [kineticPart('m1', 'n20-gearmotor', motorPos, [90, 0, 0], 'Pololu #4790 380:1 LP 6V N20 gearmotor')],
    nets: [],
    kinetic: draftKinetic,
  };
  const geom = resolveOilRigGeometry(tempSpec, draftKinetic);

  const panelY = r3(geom.rigY - 46.0);
  const ledResY = r3(panelY + 20.0);
  const panelCenterX = r3((geom.derrickX + geom.crankX) * 0.5);

  const ledParts: SpecPart[] = [
    kineticPart('led_beacon', 'led', pt3(geom.derrickX - 6.0, geom.rigY - 7.5, towerHeightMm + 2.0), [0, 0, 360], 'LED red'),
    kineticPart('led_mid', 'led', pt3(geom.derrickX + 9.0, geom.rigY - 11.0, Math.round(towerHeightMm * 0.54)), [0, 0, 360], 'LED yellow'),
    kineticPart('led_low', 'led', pt3(geom.derrickX - 13.5, geom.rigY - 14.0, 18.0), [0, 0, 360], 'LED orange'),
    kineticPart('r_low', 'resistor', [r3(geom.derrickX - 12), ledResY, 0], [0, 0, 90], `${rigLedR} ohm base tower`),
    kineticPart('r_beacon', 'resistor', [r3(geom.derrickX + 4), ledResY, 0], [0, 0, 90], `${rigLedR} ohm top beacon`),
    kineticPart('r_mid', 'resistor', [r3(geom.derrickX + 20), ledResY, 0], [0, 0, 90], `${rigLedR} ohm mid tower`),
  ];

  const panel = buildMotorControlPanel({
    controlMode,
    powerSource,
    centerX: panelCenterX,
    panelY: r3(panelY - 8),
    knobLabel: 'Stroke speed knob',
    ballastOhms: 10.0,
    ballastLabel: '10 ohm 2W N20 motor current limit',
    extraSwitchedPlusPins: [['r_beacon', 'Pin 0'], ['r_mid', 'Pin 0'], ['r_low', 'Pin 0']],
    extraGroundPins: [['led_beacon', 'cathode'], ['led_mid', 'cathode'], ['led_low', 'cathode']],
  });

  const kinetic: OilRigKineticSpec = {
    ...draftKinetic,
    ...(panel.switchPartId ? { switchPartId: panel.switchPartId } : {}),
    ...(panel.speedKnobPartId ? { speedKnobPartId: panel.speedKnobPartId } : {}),
  };

  const parts: SpecPart[] = [
    kineticPart('m1', 'n20-gearmotor', motorPos, [90, 0, 0], 'Pololu #4790 380:1 LP 6V N20 gearmotor'),
    ...panel.parts,
    ...ledParts,
  ];
  const nets: SpecNet[] = [
    ...panel.nets,
    { name: 'n_beacon', pins: [['r_beacon', 'Pin 1'], ['led_beacon', 'anode']] },
    { name: 'n_mid', pins: [['r_mid', 'Pin 1'], ['led_mid', 'anode']] },
    { name: 'n_low', pins: [['r_low', 'Pin 1'], ['led_low', 'anode']] },
  ];

  const library = makeKineticLibraryMark(parts);
  return {
    title: `Oil Rig and Pumpjack (${towerHeightMm} mm)`,
    defaults: { wire_dia_mm: 1.0, lead_len_mm: 5.0 },
    config: { placed: true, style: 'minimal' },
    ...(library ? { library } : {}),
    parts,
    nets,
    kinetic,
  };
}

export type HelicopterBuildOptions = {
  rotorRadiusMm?: number;
  bladeCount?: 2 | 3 | 4;
  bodyScale?: number;
  controlMode?: KineticControlMode;
  powerSource?: KineticPowerSource;
};

export function makeHelicopterSpec(opts: HelicopterBuildOptions = {}): Spec {
  const rotorRadiusMm = Math.max(48, Math.min(80, Math.round(opts.rotorRadiusMm ?? 64)));
  const bladeCount = (opts.bladeCount ?? 4) as 2 | 3 | 4;
  const bodyScale = Math.max(0.85, Math.min(1.25, Number((opts.bodyScale ?? 1.0).toFixed(2))));
  const controlMode: KineticControlMode = opts.controlMode ?? 'speed-board';
  const powerSource: KineticPowerSource = opts.powerSource ?? 'cell-18650';
  const heliWhiteR = ledResistorFor('white', powerSource);
  const heliWarmR = ledResistorFor('red', powerSource);
  const bladeFilamentLengthMm: 18.5 | 26 | 38 = rotorRadiusMm >= 64 ? 38 : rotorRadiusMm >= 52 ? 26 : 18.5;
  const bladeFilament = filamentSpecFor(bladeFilamentLengthMm);
  const bladeResOhms = filamentResistorFor(bladeFilament, powerSource);

  // N20 micro metal gearmotor (Pololu #1097 150:1 LP 6V, 35.8 mm own model) stands upright right under the main rotor mast inside the slim cabin
  const motorPos: V3 = [-18.0, 0, 14.0];
  const draftKinetic: HelicopterKineticSpec = {
    kind: 'helicopter',
    motorPartId: 'm1',
    rotorRadiusMm,
    bladeCount,
    bodyScale,
    controlMode,
    powerSource,
    cockpitLedPartIds: ['led_cockpit'],
    landingLedPartIds: ['led_landing'],
    tailLedPartId: 'led_tail',
    groundNetName: 'gnd',
    rotorPlusNetName: 'rotor_plus',
    rotorPtcPartId: 'ptc_rotor',
    bladeFilamentLengthMm,
    bladeLedPartType: bladeFilament.partType,
    bladeResistorOhms: bladeResOhms,
    bladeLedColor: 'warm-white',
  };

  const tempSpec: Spec = {
    parts: [kineticPart('m1', 'n20-gearmotor', motorPos, [0, 0, 0], 'Pololu #1097 150:1 LP 6V N20 gearmotor')],
    nets: [],
    kinetic: draftKinetic,
  };
  const geom = resolveHelicopterGeometry(tempSpec, draftKinetic);
  const skidFrontX = r3(geom.noseX + geom.fuselageLengthMm * 0.14);
  const skidHalfY = r3(geom.fuselageHalfYMm + 3.0);
  const panelY = Math.round(geom.centerY - skidHalfY - 34.0);
  const ledResY = panelY + 18;
  const panelCenterX = Math.round(geom.mastX + 10.0);
  const cockpitLedX = r3(geom.noseX + 12.0);
  const rTailX = controlMode === 'switch' ? r3(panelCenterX + 6) : controlMode === 'pico-knob' ? r3(panelCenterX + 72) : r3(panelCenterX + 44);
  const rTailY = controlMode === 'switch' ? r3(ledResY + 6) : ledResY;
  const rTailZ = controlMode === 'switch' ? 4 : 0;

  const ledParts: SpecPart[] = [
    kineticPart('ptc_rotor', 'kc-ptc-0zre0025ff', [r3(panelCenterX - 14), r3(ledResY + 2), -2], [0, 0, 360], '250 mA PTC polyfuse (rotor blade light-stick slip ring)'),
    kineticPart('led_cockpit', 'led', pt3(cockpitLedX, geom.centerY - 7.5, geom.fuselageMidZ - 9.0), [0, 0, 360], 'LED orange'),
    kineticPart('led_landing', 'led', pt3(skidFrontX - 10.0, geom.centerY - skidHalfY - 5.0, -2.0), [0, 0, 360], 'LED white'),
    kineticPart('led_tail', 'led', pt3(geom.boomEndX + 7.5, geom.centerY - 5.5, geom.tailRotorCenter[2] + 5.0), [0, 0, 360], 'LED red'),
    kineticPart('r_landing', 'resistor', [r3(panelCenterX - 50), r3(ledResY + 2), 0], [0, 0, 90], `${heliWhiteR} ohm landing light`),
    kineticPart('r_cockpit', 'resistor', [r3(panelCenterX - 30), ledResY, 0], [0, 0, 90], `${heliWarmR} ohm cockpit light`),
    kineticPart('r_tail', 'resistor', [rTailX, rTailY, rTailZ], [0, 0, 90], `${heliWarmR} ohm tail beacon`),
  ];

  const panel = buildMotorControlPanel({
    controlMode,
    powerSource,
    centerX: panelCenterX,
    panelY: r3(panelY - 10),
    knobLabel: 'Rotor speed knob',
    ballastOhms: 10.0,
    ballastLabel: '10 ohm 2W N20 motor current limit',
    extraSwitchedPlusPins: [['ptc_rotor', '1'], ['r_landing', 'Pin 0'], ['r_tail', 'Pin 0']],
    extraGroundPins: [['led_cockpit', 'cathode'], ['led_landing', 'cathode'], ['led_tail', 'cathode']],
  });

  const kinetic: HelicopterKineticSpec = {
    ...draftKinetic,
    ...(panel.switchPartId ? { switchPartId: panel.switchPartId } : {}),
    ...(panel.speedKnobPartId ? { speedKnobPartId: panel.speedKnobPartId } : {}),
  };

  const parts: SpecPart[] = [
    kineticPart('m1', 'n20-gearmotor', motorPos, [0, 0, 0], 'Pololu #1097 150:1 LP 6V N20 gearmotor'),
    ...panel.parts,
    ...ledParts,
  ];
  const nets: SpecNet[] = [
    ...panel.nets,
    { name: 'rotor_plus', pins: [['ptc_rotor', '2'], ['r_cockpit', 'Pin 0']] },
    { name: 'n_cockpit', pins: [['r_cockpit', 'Pin 1'], ['led_cockpit', 'anode']] },
    { name: 'n_landing', pins: [['r_landing', 'Pin 1'], ['led_landing', 'anode']] },
    { name: 'n_tail', pins: [['r_tail', 'Pin 1'], ['led_tail', 'anode']] },
  ];

  const libraryBase = makeKineticLibraryMark(parts);
  const mergedLibParts = [...new Set([...(libraryBase?.parts ?? []), bladeFilament.partType, 'kc-r-axial-din0207-l6-3m'])].sort();
  const library = mergedLibParts.length
    ? {
        format: 'wire-studio-library-v1' as const,
        note: 'Uses verified real-STEP parts from public/lib/index.json.',
        parts: mergedLibParts,
      }
    : undefined;
  return {
    title: `Brass Wire Helicopter (${rotorRadiusMm * 2} mm rotor)`,
    defaults: { wire_dia_mm: 1.0, lead_len_mm: 5.0 },
    config: { placed: true, style: 'minimal' },
    ...(library ? { library } : {}),
    parts,
    nets,
    kinetic,
  };
}
