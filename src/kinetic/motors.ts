// Single authoritative table of allowed motors & speed controller for moving wire sculptures.
// Continuous rotation: small N20 micro metal gearmotor (Pololu LP 6V datasheet, own STEP model).
// Speed control: 1803BK PWM DC motor speed controller board (own rev 2 model, 32x32 mm, 2.2-15 V, 2 A).
// Part-turn motion only: metal-gear micro servo (Adafruit #1143, MIT STEP model).
// Bare 130 DC toy motor (Adafruit #711) remains in public/lib as a general library part.
// Yellow plastic gearbox TT motors and brushless motors remain banned.
import type { V3 } from '../types.ts';

export type GearedRatioKey =
  | '15:1'
  | '30:1'
  | '50:1'
  | '75:1'
  | '100:1'
  | '150:1'
  | '210:1'
  | '250:1'
  | '298:1'
  | '380:1'
  | '1000:1';

/** Official Pololu Micro Metal Gearmotor LP 6V (Rev 6.2, Feb 2026) datasheet row per standard gear ratio. */
export type GearedRatioDatasheet = {
  ratioKey: GearedRatioKey;
  pololuItemNoEncoder: string;         // Column A: no encoder
  exactRatio: number;
  gearboxLengthMm: number;             // 9.0 mm for 15:1..380:1, 12.5 mm for 1000:1
  gearboxPlateMaterial: 'brass' | 'steel';
  gearboxMaxInstantTorqueMNm: number;  // 20 kg*mm (196.1 mN*m) for brass plates; 25 kg*mm (245.2 mN*m) for 380:1 & 1000:1
  noLoadRpmAt6V: number;
  noLoadRpmAt5V: number;
  noLoadRpmAt3V: number;
  noLoadCurrentAt6VAmps: number;
  stallCurrentAt6VAmps: number;        // 0.36 A across all LP 6V ratios (R_w = 16.67 ohm)
  stallCurrentAt5VAmps: number;        // 0.30 A
  stallCurrentAt3VAmps: number;        // 0.18 A
  stallTorqueAt6VMNm: number;          // converted from Pololu datasheet kg*mm * 9.80665
  stallTorqueAt5VMNm: number;
  stallTorqueAt3VMNm: number;
  maxEfficiencyPct: number;
};

const KG_MM_TO_MNM = 9.80665;
function lp6vRow(
  ratioKey: GearedRatioKey,
  pololuItemNoEncoder: string,
  exactRatio: number,
  gearboxLengthMm: number,
  gearboxPlateMaterial: 'brass' | 'steel',
  maxKgMm: number,
  noLoadRpmAt6V: number,
  stallKgMmAt6V: number,
  maxEfficiencyPct: number,
): GearedRatioDatasheet {
  const stall6 = Number((stallKgMmAt6V * KG_MM_TO_MNM).toFixed(2));
  return {
    ratioKey,
    pololuItemNoEncoder,
    exactRatio,
    gearboxLengthMm,
    gearboxPlateMaterial,
    gearboxMaxInstantTorqueMNm: Number((maxKgMm * KG_MM_TO_MNM).toFixed(2)),
    noLoadRpmAt6V,
    noLoadRpmAt5V: Number(((noLoadRpmAt6V * 5) / 6).toFixed(1)),
    noLoadRpmAt3V: Number(((noLoadRpmAt6V * 3) / 6).toFixed(1)),
    noLoadCurrentAt6VAmps: 0.04,
    stallCurrentAt6VAmps: 0.36,
    stallCurrentAt5VAmps: 0.30,
    stallCurrentAt3VAmps: 0.18,
    stallTorqueAt6VMNm: stall6,
    stallTorqueAt5VMNm: Number(((stall6 * 5) / 6).toFixed(2)),
    stallTorqueAt3VMNm: Number(((stall6 * 3) / 6).toFixed(2)),
    maxEfficiencyPct,
  };
}

/**
 * Official Pololu Micro Metal Gearmotor LP 6V (Low-Power 6 V, precious-metal brushes, no encoder) table.
 * Source: Pololu Micro Metal Gearmotors Datasheet Rev 6.2 (February 2026), pololu.com/file/0J1487/pololu-micro-metal-gearmotors-rev-6-2.pdf.
 * Note: Pololu publishes no radial or axial shaft side-load limit; sculptures with heavy wheels or side push
 * carry load on a separate brass bearing so the gearbox shaft only turns.
 */
export const N20_LP_6V_RATIOS: Readonly<Record<GearedRatioKey, GearedRatioDatasheet>> = {
  '15:1': lp6vRow('15:1', '#4780', 15.25, 9.0, 'brass', 20, 860, 1.7, 40),
  '30:1': lp6vRow('30:1', '#993', 29.86, 9.0, 'brass', 20, 450, 2.9, 34),
  '50:1': lp6vRow('50:1', '#1098', 51.45, 9.0, 'brass', 20, 270, 4.4, 34),
  '75:1': lp6vRow('75:1', '#2360', 75.81, 9.0, 'brass', 20, 180, 6.4, 33),
  '100:1': lp6vRow('100:1', '#992', 100.37, 9.0, 'brass', 20, 130, 7.4, 28),
  '150:1': lp6vRow('150:1', '#1097', 150.58, 9.0, 'brass', 20, 90, 11.0, 28),
  '210:1': lp6vRow('210:1', '#1096', 210.59, 9.0, 'brass', 20, 65, 16.0, 27),
  '250:1': lp6vRow('250:1', '#1095', 248.98, 9.0, 'brass', 20, 54, 17.0, 26),
  '298:1': lp6vRow('298:1', '#1094', 297.92, 9.0, 'brass', 20, 45, 20.0, 27),
  '380:1': lp6vRow('380:1', '#4790', 379.17, 9.0, 'steel', 25, 36, 29.0, 34),
  '1000:1': lp6vRow('1000:1', '#1596', 986.41, 12.5, 'brass', 25, 13, 55.0, 24),
};

export type GearedMotorEntry = {
  partType: 'n20-gearmotor';
  role: 'continuous-rotation';
  displayName: string;
  datasheetSource: string;
  stepSource: string;
  ratedMinVoltageV: number;
  nominalVoltageV: number;
  ratedMaxVoltageV: number;
  minReliableStartVoltageV: number;
  windingResistanceOhms: number;       // 6.0 V / 0.36 A = 16.67 ohm
  noLoadCurrentAt6VAmps: number;
  coulombFrictionCurrentAmps: number;
  stallCurrentAt6VAmps: number;
  massGrams: number;
  mount: {
    bodyWideWidthMm: number;           // X: [-6.0, +6.0] (12.0 mm width)
    bodyFlatWidthMm: number;           // Y: [-5.0, +5.0] (10.0 mm flats)
    canBottomZMm: number;              // Z = 3.4 (rear tabs 0..1.8, end cap 1.8..3.4)
    canTopZMm: number;                 // Z = 16.8 (steel motor can)
    gearboxBottomZMm: number;          // Z = 16.8
    gearboxTopZMm: number;             // Z = 25.8 (9.0 mm gearbox)
    shaftDiameterMm: number;           // 3.000 mm D-shaft
    shaftFlatWidthMm: number;          // 2.500 mm flat-to-round
    shaftFlatNormalLocal: V3;          // [0, 1, 0] (flat cut at Y = +1.000 mm)
    shaftStartZMm: number;             // 25.8 mm
    shaftTipZMm: number;               // 35.8 mm (10.0 mm exposed D-shaft)
    shaftDriveMidZMm: number;          // 31.8 mm (center of hub/coupling on 10.0 mm exposed shaft)
    shaftAxisLocal: V3;                // [0, 0, 1]
    tabPinsLocal: readonly [readonly ['tab_a', V3], readonly ['tab_b', V3]];
    wrapClampZMm: readonly [number, number]; // brass wrap stations around 12x10 mm steel can
  };
};

/**
 * N20 micro metal gearmotor (Pololu Micro Metal Gearmotor LP 6V datasheet; own STEP geometry).
 * Mechanical STEP: own n20_gearmotor.step (12 x 10 x 35.8 mm, 26 solids, 6 colours; gears are decorative).
 * Rear terminals: tab_a (-3.45, 0, 0.75) and tab_b (+3.45, 0, 0.75), no polarity (swap to reverse).
 */
export const MOTOR_N20_LP6V: GearedMotorEntry = {
  partType: 'n20-gearmotor',
  role: 'continuous-rotation',
  displayName: 'N20 micro metal gearmotor (Pololu LP 6V, 12x10x35.8 mm, 3 mm D-shaft)',
  datasheetSource:
    'Pololu Micro Metal Gearmotors Datasheet Rev 6.2 (Feb 2026, pololu.com/file/0J1487): ' +
    'LP 6V precious-metal-brush winding (R_w = 16.67 ohm; 40 mA free / 360 mA stall @ 6 V; ' +
    '300 mA stall @ 5 V; 180 mA stall @ 3 V); 12x10 mm body (9.0 mm gearbox for 15:1..380:1, ' +
    '12.5 mm for 1000:1), 3.0 mm D-shaft (2.5 mm flat, 10.0 mm exposed), max instantaneous gearbox torque 20 kg*mm (25 kg*mm on 380:1 & 1000:1). ' +
    'Model gears are decorative (not a real ratio); tab_a and tab_b have no polarity (swap to reverse).',
  stepSource: 'n20_gearmotor.step (own model after Pololu LP/MP/HP drawing; id kept: parts-library.ts and catalog.ts read stepSource)',
  ratedMinVoltageV: 2.0,
  nominalVoltageV: 6.0,
  ratedMaxVoltageV: 6.0,
  minReliableStartVoltageV: 1.8,
  windingResistanceOhms: 16.67,
  noLoadCurrentAt6VAmps: 0.04,
  coulombFrictionCurrentAmps: 0.025,
  stallCurrentAt6VAmps: 0.36,
  massGrams: 9.5,
  mount: {
    bodyWideWidthMm: 12.0,
    bodyFlatWidthMm: 10.0,
    canBottomZMm: 3.4,
    canTopZMm: 16.8,
    gearboxBottomZMm: 16.8,
    gearboxTopZMm: 25.8,
    shaftDiameterMm: 3.0,
    shaftFlatWidthMm: 2.5,
    shaftFlatNormalLocal: [0, 1, 0],
    shaftStartZMm: 25.8,
    shaftTipZMm: 35.8,
    shaftDriveMidZMm: 31.8,
    shaftAxisLocal: [0, 0, 1],
    tabPinsLocal: [
      ['tab_a', [-3.45, 0, 0.75]],
      ['tab_b', [3.45, 0, 0.75]],
    ],
    wrapClampZMm: [5.5, 16.0],
  },
};

/**
 * 1803BK DC motor PWM speed controller board (own rev 2 model, 32 x 32 mm PCB, knob with built-in power switch, 4 screw terminals).
 * Dimensions and terminal order match pwm_speed_board_1803bk.json revision 2.
 */
export const SPEED_BOARD_1803BK = {
  partType: 'pwm-speed-board-1803bk' as const,
  displayName: '1803BK DC motor speed board (32x32 mm, knob w/ switch)',
  revision: 2,
  boardSizeMm: [32.0, 32.0, 1.6] as readonly [number, number, number],
  belowBoardBottomMm: 1.9,
  minClearanceUnderBoardMm: 2.0,       // pins extend 1.9 mm below PCB; stand on wire legs with >= 2 mm free below pins
  shaftTipXMm: 32.6,
  mountingHolesXY: [
    [-13.1, -13.1],
    [13.1, -13.1],
    [13.1, 13.1],
    [-13.1, 13.1],
  ] as readonly (readonly [number, number])[],
  mountingHoleDiameterMm: 3.2,
  terminalOrder: ['Power-', 'Power+', 'Motor+', 'Motor-'] as const,
  minSupplyVoltageV: 2.2,              // sellers say 1.8 or 2.2 V; under 2.2 V not supported
  maxSupplyVoltageV: 15.0,
  maxCurrentAmps: 2.0,                 // onboard 2 A resettable fuse does NOT protect 500 mA USB -> series limiter still required!
  quiescentCurrentAmps: 0.010,
  labelCheckNote: 'Check the labels printed under your board before you solder.',
  source: 'pwm_speed_board_1803bk.step rev 2 (KiCad packages3D CC BY-SA 4.0, Alps Alpine RK0971111-5R1211 drawing, a real board)',
} as const;

export type ContinuousMotorEntry = {
  partType: 'af-711-dc-toy-motor';
  role: 'continuous-rotation';
  displayName: string;
  datasheetSource: string;
  ratedMinVoltageV: number;
  nominalVoltageV: number;
  ratedMaxVoltageV: number;
  minReliableStartVoltageV: number;
  noLoadRpmAtNominalV: number;
  noLoadRpmAtMaxV: number;
  loadedRpmAtNominalV: number;
  speedConstantRpmPerV: number;
  noLoadCurrentAtNominalAmps: number;
  loadedCurrentAtNominalAmps: number;
  coulombFrictionCurrentAmps: number;
  stallCurrentAtNominalAmps: number;
  stallTorqueAtNominalMNm: number;
  windingResistanceOhms: number;
  torqueConstantMNmPerAmp: number;
  massGrams: number;
  mount: {
    bodyFlatWidthMm: number;      // X: [-7.5, +7.5]
    bodyRoundWidthMm: number;     // Y: [-10.0, +10.0]
    canBottomZMm: number;         // Z = 8.0 in imported local frame (rear boss 0..3, endbell 3..8)
    canTopZMm: number;            // Z = 28.0 (front bearing boss 28..30)
    shaftDiameterMm: number;      // 2.00 mm round steel shaft
    shaftStartZMm: number;        // 29.8 mm
    shaftTipZMm: number;          // 38.0 mm
    shaftDriveMidZMm: number;     // 34.0 mm (center of sleeve on 8.2 mm exposed shaft)
    shaftAxisLocal: V3;           // [0, 0, 1]
    tabPinsLocal: readonly [readonly ['M1', V3], readonly ['M2', V3]];
    cradleClampZMm: readonly [number, number]; // safe clamp Z stations on steel can, clear of tabs at Z=5.5
  };
};

export type PartTurnMotorEntry = {
  partType: 'af-1143-micro-servo';
  role: 'part-turn-only';
  displayName: string;
  source: string;
  minSupplyVoltageV: number;
  nominalSupplyVoltageV: number;
  runningCurrentAmps: number;
  stallCurrentAmps: number;
  requiredUsbCSupplyAmps: number;
  stallTorqueAt4V8MNm: number;
  controlledSweepDegPerSec: number;
  massGrams: number;
  mount: {
    bodyBoxMm: readonly [number, number, number, number, number, number];
    splineAxisLocal: V3;
  };
};

export type KineticMotorEntry = GearedMotorEntry | ContinuousMotorEntry | PartTurnMotorEntry;

/**
 * Bare 130-size DC toy motor (Adafruit #711 / Mabuchi FA-130RA-14150 class, 3.0 V nominal, 1.5-4.5 V range).
 * Mechanical dimensions measured directly from Adafruit_CAD_Parts "711 DC Toy Motor/711 DC Toy Motor.step"
 * (MIT, sha256 ad6fe7f4b652afb001be35bc2ad2f70d671f6d16e48b3424591783d4e20398b8).
 * Electrical parameters from Adafruit #711 product specification (adafruit.com/product/711) and
 * Mabuchi Motor FA-130RA-14150 datasheet (3.0 V nominal wind: 6600 RPM free / 5180 RPM loaded @ 0.45 A /
 * 1.40 A stall / 3.92 mN*m stall torque; 9100 +/- 1800 RPM free @ 4.5 V).
 */
export const MOTOR_130_711: ContinuousMotorEntry = {
  partType: 'af-711-dc-toy-motor',
  role: 'continuous-rotation',
  displayName: 'Bare 130 DC toy motor (Adafruit 711)',
  datasheetSource:
    'Adafruit #711 DC Toy Motor (130 size) & Mabuchi FA-130RA-14150 (3.0 V nominal, 1.5-4.5 V): ' +
    '6600 RPM free @ 3.0 V / 0.14 A (9100 RPM free @ 4.5 V / 0.18 A); ' +
    '5180 RPM loaded @ 3.0 V / 0.45 A (1.08 mN*m); ' +
    'stall 1.40 A and 3.92 mN*m (40 g*cm) @ 3.0 V (winding resistance 2.2 ohm).',
  ratedMinVoltageV: 1.5,
  nominalVoltageV: 3.0,
  ratedMaxVoltageV: 4.5,
  minReliableStartVoltageV: 1.5,
  noLoadRpmAtNominalV: 6600,
  noLoadRpmAtMaxV: 9100,
  loadedRpmAtNominalV: 5180,
  speedConstantRpmPerV: 2150,
  noLoadCurrentAtNominalAmps: 0.14,
  loadedCurrentAtNominalAmps: 0.45,
  coulombFrictionCurrentAmps: 0.12,
  stallCurrentAtNominalAmps: 1.40,
  stallTorqueAtNominalMNm: 3.92,
  windingResistanceOhms: 2.2,
  torqueConstantMNmPerAmp: 3.11,
  massGrams: 17.5,
  mount: {
    bodyFlatWidthMm: 15.0,
    bodyRoundWidthMm: 20.0,
    canBottomZMm: 8.0,
    canTopZMm: 28.0,
    shaftDiameterMm: 2.0,
    shaftStartZMm: 29.8,
    shaftTipZMm: 38.0,
    shaftDriveMidZMm: 34.0,
    shaftAxisLocal: [0, 0, 1],
    tabPinsLocal: [
      ['M1', [8.0, 6.225, 5.5]],
      ['M2', [8.0, -6.225, 5.5]],
    ],
    cradleClampZMm: [13.0, 24.0],
  },
};

/** Micro servo for part-turn mechanisms (gate switch) only. */
export const SERVO_1143: PartTurnMotorEntry = {
  partType: 'af-1143-micro-servo',
  role: 'part-turn-only',
  displayName: 'Micro servo, metal gear (Adafruit 1143)',
  source:
    'Adafruit #1143 Micro Servo - High Torque Metal Gear (MG90S class): 4.8-6.0 VDC; ' +
    'speed 0.10 s/60 deg (600 deg/s unloaded), driven at 60 deg/s smooth ramp; ' +
    'stall torque 1.8 kg*cm (176.6 mN*m) @ 4.8 V; running current ~160 mA, peak stall current 700 mA @ 5 V.',
  minSupplyVoltageV: 4.8,
  nominalSupplyVoltageV: 5.0,
  runningCurrentAmps: 0.16,
  stallCurrentAmps: 0.70,
  requiredUsbCSupplyAmps: 1.0,
  stallTorqueAt4V8MNm: 176.6,
  controlledSweepDegPerSec: 60.0,
  massGrams: 13.4,
  mount: {
    bodyBoxMm: [-6, 6, -10.5, 20.8, 0, 30.68],
    splineAxisLocal: [0, 0, 1],
  },
};

export const KINETIC_MOTORS: Readonly<Record<KineticMotorEntry['partType'], KineticMotorEntry>> = {
  'n20-gearmotor': MOTOR_N20_LP6V,
  'af-711-dc-toy-motor': MOTOR_130_711,
  'af-1143-micro-servo': SERVO_1143,
};

export function motorMassGrams(partType: string): number | undefined {
  if (partType === 'n20-gearmotor') return MOTOR_N20_LP6V.massGrams;
  if (partType === 'af-711-dc-toy-motor') return MOTOR_130_711.massGrams;
  if (partType === 'af-1143-micro-servo') return SERVO_1143.massGrams;
  return undefined;
}
