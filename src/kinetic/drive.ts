// Direct geared-motor drive physics for Pololu Micro Metal Gearmotors LP 6V (wcrl-n20-gearmotor):
// speed at full duty & lowest knob speed, torque reserve at lowest speed, 500 mA USB stall survival,
// series current-limiting resistor dissipation, finger-stop gearbox torque survival, and centrifugal swing.
import { MOTOR_N20_LP6V, N20_LP_6V_RATIOS, SPEED_BOARD_1803BK, type GearedRatioKey } from './motors.ts';
import type { DriveSpecification, KineticControlMode, KineticPowerSource } from './types.ts';

export const BALLAST_RESISTOR_2W = {
  partType: 'kc-r-axial-din0414-l11-9' as const,
  resistanceOhms: 10.0,
  ratedWatts: 2.0,
} as const;

/** Series current limiter for Pololu LP 6V N20 gearmotors (15:1..380:1: 10 ohm 2 W -> 187 mA stall, 0.35 W). */
export const GEARED_LIMIT_RESISTOR_2W = {
  partType: 'kc-r-axial-din0414-l11-9' as const,
  resistanceOhms: 10.0,
  highRatioResistanceOhms: 22.0,       // for 1000:1 (#1596): caps finger-stop stall torque at 193 mN*m < 245 mN*m limit
  ratedWatts: 2.0,
} as const;

export const DRIVER_LIMITS = {
  usbSupplyMaxAmps: 0.50,              // standard USB 2.0 500 mA port budget (survives continuous locked-rotor stall)
  slideSwitchMaxAmps: 0.50,            // SPDT slide switch contact rating (500 mA @ 50 VDC)
  to220MosfetMaxAmps: 5.0,             // logic-level TO-220 N-MOSFET (IRLZ44N / IRL540N)
  to92TransistorMaxAmps: 0.60,         // PN2222A / 2N2222A TO-92 collector current rating
} as const;

export const BRASS_DENSITY_G_PER_MM3 = 0.0085; // 8.5 g/cm^3 half-hard C260 brass
export const GRAVITY_M_PER_S2 = 9.81;
export const BRASS_BEARING_FRICTION_COEFF = 0.22; // dry brass wire shaft in brass wire bearing
export const PICO_KICK_START_MS = 150;

/** Outward centrifugal swing angle (rad) of a freely hanging part at radius hangRadiusMm and speed outputRpm. */
export function centrifugalSwingRad(outputRpm: number, hangRadiusMm: number): number {
  if (outputRpm <= 0 || hangRadiusMm <= 0) return 0;
  const omega = (outputRpm * 2 * Math.PI) / 60;
  const radiusM = hangRadiusMm / 1000;
  return Math.atan((omega * omega * radiusM) / GRAVITY_M_PER_S2);
}

export type GearedDriveCalcInput = {
  supplyVoltageV: number;
  powerSource?: KineticPowerSource;
  controlMode: KineticControlMode;
  ratioKey: GearedRatioKey;
  ballastResistanceOhms?: number;
  ballastRatedWatts?: number;
  requiredPeakTorqueMNm: number;
  extraCircuitCurrentAmps?: number;
  hangingPartRadiusMm?: number;
  couplingDiameterMm?: number;
  separateLoadBearing: boolean;
  shaftSideLoadNote: string;
  extraCellNote?: string;
};

/**
 * Computes honest electrical, speed, torque-reserve (at lowest knob speed), stall-budget,
 * 3.0-4.2 V single-18650 estimate RPM & 2500 mAh runtime, and finger-stop gearbox-survival numbers
 * for a Pololu Micro Metal Gearmotor LP 6V driving directly on its 3 mm D-shaft.
 */
export function computeGearedDriveSpecification(input: GearedDriveCalcInput): DriveSpecification {
  const row = N20_LP_6V_RATIOS[input.ratioKey];
  const powerSource: KineticPowerSource = input.powerSource ?? (input.supplyVoltageV <= 4.3 ? 'cell-18650' : 'usb-5v');
  const supplyV = input.supplyVoltageV;
  const supplyMinV = powerSource === 'cell-18650' ? 3.0 : 4.75;
  const supplyMaxV = powerSource === 'cell-18650' ? 4.2 : 5.25;
  const worstCaseStallV = Math.max(supplyV, supplyMaxV);
  const ballastOhms =
    input.ballastResistanceOhms ??
    (input.ratioKey === '1000:1'
      ? GEARED_LIMIT_RESISTOR_2W.highRatioResistanceOhms
      : GEARED_LIMIT_RESISTOR_2W.resistanceOhms);
  const ballastWatts = input.ballastRatedWatts ?? GEARED_LIMIT_RESISTOR_2W.ratedWatts;
  const driverDropV = input.controlMode === 'switch' ? 0.0 : 0.025;
  const hasKnob =
    input.controlMode === 'speed-board' ||
    input.controlMode === '555-knob' ||
    input.controlMode === 'pico-knob';
  const minEffectiveSupplyV =
    input.controlMode === 'speed-board'
      ? Math.max(MOTOR_N20_LP6V.minReliableStartVoltageV, SPEED_BOARD_1803BK.minSupplyVoltageV)
      : MOTOR_N20_LP6V.minReliableStartVoltageV;

  // Size stall current, resistor heat, and gearbox torque at worst-case peak voltage (4.2 V full 18650 or 5.25 V USB).
  const totalStallOhms = ballastOhms + MOTOR_N20_LP6V.windingResistanceOhms;
  const motorStallCurrentAmps = Math.max(0, (worstCaseStallV - driverDropV) / totalStallOhms);
  const ballastStallWatts = motorStallCurrentAmps * motorStallCurrentAmps * ballastOhms;
  const motorStallWatts = motorStallCurrentAmps * motorStallCurrentAmps * MOTOR_N20_LP6V.windingResistanceOhms;

  const stalledOutputTorqueMNm = row.stallTorqueAt6VMNm * (motorStallCurrentAmps / row.stallCurrentAt6VAmps);

  const extraCurrentAmps =
    input.extraCircuitCurrentAmps ??
    (input.controlMode === 'pico-knob' ? 0.055 : input.controlMode === '555-knob' ? 0.045 : 0.020);

  const netStallCurrent6V = row.stallCurrentAt6VAmps - row.noLoadCurrentAt6VAmps;
  const torquePerAmpMNm = row.stallTorqueAt6VMNm / Math.max(0.05, netStallCurrent6V);
  const loadCurrentAmps = input.requiredPeakTorqueMNm / Math.max(1, torquePerAmpMNm);
  const motorRunningCurrentAmps = row.noLoadCurrentAt6VAmps * (supplyV / 6.0) + loadCurrentAmps;
  const totalRunningCurrentAmps = motorRunningCurrentAmps + extraCurrentAmps;

  const rpmAtVoltage = (vSup: number) => {
    const iRun = row.noLoadCurrentAt6VAmps * (vSup / 6.0) + loadCurrentAmps;
    const vTerm = Math.max(0, vSup - driverDropV - iRun * ballastOhms);
    if (vTerm < MOTOR_N20_LP6V.minReliableStartVoltageV) return 0;
    const nl = row.noLoadRpmAt6V * (vTerm / 6.0);
    const st = row.stallTorqueAt6VMNm * (vTerm / 6.0);
    const droop = Math.min(0.85, input.requiredPeakTorqueMNm / Math.max(0.1, st));
    return Math.max(0, nl * (1 - droop));
  };

  const motorTerminalVoltageV = Math.max(0, supplyV - driverDropV - motorRunningCurrentAmps * ballastOhms);
  const outputRpm = rpmAtVoltage(supplyV);
  const estimatedRpmAt3V = round2(rpmAtVoltage(3.0));
  const estimatedRpmAt4_2V = round2(rpmAtVoltage(4.2));
  const estimatedRuntimeHours2500mAh =
    powerSource === 'cell-18650' && totalRunningCurrentAmps > 0
      ? Number(((2500 * 0.85) / (totalRunningCurrentAmps * 1000)).toFixed(1))
      : undefined;

  const rawMinDuty =
    (MOTOR_N20_LP6V.minReliableStartVoltageV + motorRunningCurrentAmps * ballastOhms + driverDropV) /
    Math.max(0.1, supplyV);
  const minPwmDuty = hasKnob ? Math.min(1.0, Math.max(0.45, Math.ceil(rawMinDuty * 100) / 100)) : 1.0;

  const minSupplyEffV = supplyV * minPwmDuty - driverDropV;
  const minMotorTerminalV = Math.max(
    MOTOR_N20_LP6V.minReliableStartVoltageV,
    minSupplyEffV - motorRunningCurrentAmps * ballastOhms,
  );
  const loadDroopNom = Math.min(0.85, input.requiredPeakTorqueMNm / Math.max(0.1, row.stallTorqueAt6VMNm * (motorTerminalVoltageV / 6.0)));
  const outputRpmMinWithKnob = hasKnob
    ? Math.max(0, row.noLoadRpmAt6V * (minMotorTerminalV / 6.0) * (1 - loadDroopNom))
    : outputRpm;

  const startCurrentAtLowestSpeedAmps = Math.max(0, minSupplyEffV / totalStallOhms);
  const netStartCurrentAmps = Math.max(0, startCurrentAtLowestSpeedAmps - MOTOR_N20_LP6V.coulombFrictionCurrentAmps);
  const availableOutputTorqueMNm = Math.min(
    row.gearboxMaxInstantTorqueMNm,
    netStartCurrentAmps * torquePerAmpMNm,
  );

  const driverMaxCurrentAmps =
    input.controlMode === 'speed-board'
      ? SPEED_BOARD_1803BK.maxCurrentAmps
      : hasKnob
        ? DRIVER_LIMITS.to220MosfetMaxAmps
        : DRIVER_LIMITS.slideSwitchMaxAmps;

  const safeRequired = Math.max(0.05, input.requiredPeakTorqueMNm);
  const torqueReserveRatio = availableOutputTorqueMNm / safeRequired;
  const swingDeg =
    input.hangingPartRadiusMm && input.hangingPartRadiusMm > 0
      ? round2((centrifugalSwingRad(outputRpm, input.hangingPartRadiusMm) * 180) / Math.PI)
      : 0;

  const cellVoltageNote =
    powerSource === 'cell-18650'
      ? `One 18650 cell (3.0–4.2 V, 3.7 V nominal) + fast 500 mA TR5 fuse + slide switch. ` +
        `1803BK speed board works from 2.2 V. Estimated speed scaled from Pololu 6 V datasheet: ` +
        `${estimatedRpmAt3V.toFixed(1)} RPM at 3.0 V to ${estimatedRpmAt4_2V.toFixed(1)} RPM at 4.2 V (estimate). ` +
        `Estimated run time: ~${estimatedRuntimeHours2500mAh} h on a 2500 mAh cell (estimate).` +
        (input.extraCellNote ? ` ${input.extraCellNote}` : '')
      : undefined;

  return {
    motorPartType: MOTOR_N20_LP6V.partType,
    motorDatasheetSource:
      `Pololu ${row.ratioKey} Micro Metal Gearmotor LP 6V (${row.pololuItemNoEncoder}, exact ${row.exactRatio}:1, ` +
      `${row.gearboxLengthMm} mm ${row.gearboxPlateMaterial}-plate gearbox): ` +
      `at 6 V ${row.noLoadRpmAt6V} RPM / ${row.stallTorqueAt6VMNm} mN*m / 360 mA; ` +
      `at 5 V ${row.noLoadRpmAt5V} RPM / ${row.stallTorqueAt5VMNm} mN*m / 300 mA; ` +
      `at 3 V ${row.noLoadRpmAt3V} RPM / ${row.stallTorqueAt3VMNm} mN*m / 180 mA.`,
    pololuItemNumber: row.pololuItemNoEncoder,
    gearRatioName: row.ratioKey,
    gearboxLengthMm: row.gearboxLengthMm,
    gearboxTorqueLimitMNm: row.gearboxMaxInstantTorqueMNm,
    stalledOutputTorqueMNm: round2(stalledOutputTorqueMNm),
    separateLoadBearing: input.separateLoadBearing,
    shaftSideLoadNote: input.shaftSideLoadNote,
    supplyVoltageV: round3(supplyV),
    powerSource,
    supplyMinVoltageV: supplyMinV,
    supplyMaxVoltageV: supplyMaxV,
    estimatedRpmAt3V,
    estimatedRpmAt4_2V,
    ...(estimatedRuntimeHours2500mAh !== undefined ? { estimatedRuntimeHours2500mAh } : {}),
    ...(cellVoltageNote ? { cellVoltageNote } : {}),
    ballastResistanceOhms: round3(ballastOhms),
    ballastRatedWatts: round3(ballastWatts),
    ballastStallWatts: round3(ballastStallWatts),
    motorStallWatts: round3(motorStallWatts),
    runningCurrentAmps: round3(totalRunningCurrentAmps),
    stallCurrentAmps: round3(motorStallCurrentAmps + extraCurrentAmps),
    supplyMaxCurrentAmps: DRIVER_LIMITS.usbSupplyMaxAmps,
    driverMaxCurrentAmps: round3(driverMaxCurrentAmps),
    motorTerminalVoltageV: round3(motorTerminalVoltageV),
    minStartVoltageV: minEffectiveSupplyV,
    minPwmDuty: round3(minPwmDuty),
    ...(input.controlMode === 'pico-knob' ? { picoKickStartMs: PICO_KICK_START_MS } : {}),
    motorShaftRpm: round2(outputRpm * row.exactRatio),
    driveMechanism: 'direct-gearbox',
    driveRollerDiameterMm: MOTOR_N20_LP6V.mount.shaftDiameterMm,
    drivenPulleyDiameterMm: round2(input.couplingDiameterMm ?? 5.0),
    reductionRatio: round2(row.exactRatio),
    transmissionEfficiency: round2(row.maxEfficiencyPct / 100),
    outputRpm: round2(outputRpm),
    outputRpmMinWithKnob: round2(outputRpmMinWithKnob),
    ...(swingDeg > 0 ? { centrifugalSwingDeg: swingDeg } : {}),
    availableOutputTorqueMNm: round2(availableOutputTorqueMNm),
    requiredPeakTorqueMNm: round2(input.requiredPeakTorqueMNm),
    torqueReserveRatio: round2(torqueReserveRatio),
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
