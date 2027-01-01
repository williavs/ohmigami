import type { LedColour, SpeedPreset, SupplyId, SupplyOption, TimingCalculation } from './types.ts';

const E12_MANTISSAS = [1.0, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2] as const;

function buildResistorsOnHand(): readonly number[] {
  // Specific low values on hand, then E12 series above 330 ohm up to 10 M ohm.
  const values: number[] = [47, 100, 120, 150, 220, 330];
  for (const decade of [1e2, 1e3, 1e4, 1e5, 1e6]) {
    for (const mantissa of E12_MANTISSAS) {
      const ohm = Math.round(mantissa * decade);
      if (ohm > 330) values.push(ohm);
    }
  }
  values.push(10_000_000);
  return values;
}

export const RESISTORS_ON_HAND: readonly number[] = buildResistorsOnHand();

/** Standard aluminum electrolytic values available for the `ecap` part type (microfarads). */
export const ECAP_VALUES_UF: readonly number[] = [1, 2.2, 4.7, 10, 22, 47, 100, 220, 470];

/** Typical forward voltages for standard 5 mm through-hole LEDs (Vishay/Kingbright datasheets). */
export const LED_FORWARD_VOLTAGE: Readonly<Record<LedColour, number>> = {
  red: 2.0,
  orange: 2.0,
  yellow: 2.1,
  green: 2.2,
  blue: 3.0,
  white: 3.0,
};

export const SPEED_PRESETS_HZ: Readonly<Record<SpeedPreset, number>> = {
  'very-slow': 0.25,
  slow: 0.5,
  medium: 1.4,
  fast: 4.0,
  'very-fast': 10.0,
};

export const MIN_555_HZ = 0.1;
export const MAX_555_HZ = 50.0;

export const MIN_LED_CURRENT_MA = 1.0;
export const MAX_LED_CURRENT_MA = 15.0;
export const MAX_RESISTOR_POWER_W = 0.125;

export const SUPPLIES: Readonly<Record<SupplyId, SupplyOption>> = {
  'usb-5v': { id: 'usb-5v', label: '5V in', voltageV: 5.0, netName: 'v5' },
  'usb-5v-limited': {
    id: 'usb-5v-limited',
    label: 'USB-C socket (5 V, fused)',
    voltageV: 5.0,
    netName: 'v5',
    maxMa: 500,
    userFacing: true,
  },
  '18650-protected-5v': {
    id: '18650-protected-5v',
    label: '18650 cell in holder (5 V, protected)',
    voltageV: 5.0,
    netName: 'v5',
    maxMa: 550,
    userFacing: true,
  },
  '18650-bare': {
    id: '18650-bare',
    label: '18650 bare cell (3.7 V, hot glue + tabs)',
    voltageV: 3.7,
    netName: 'vbat',
    maxMa: 1000,
    userFacing: true,
  },
  'coin-3v': {
    id: 'coin-3v',
    label: 'Coin cell CR2032 (3 V, up to 20 mA)',
    voltageV: 3.0,
    netName: 'v3',
    maxMa: 20,
    userFacing: true,
  },
  'aa-2x-3v': {
    id: 'aa-2x-3v',
    label: '2 x AA holder (3 V)',
    voltageV: 3.0,
    netName: 'v3',
    maxMa: 500,
    userFacing: true,
  },
  '3v3': { id: '3v3', label: '3.3V in', voltageV: 3.3, netName: '3v3' },
  '9v': { id: '9v', label: '9V in', voltageV: 9.0, netName: 'v9' },
};

/** Normal power choices offered in Make your own and Details (USB-C default for 5 V things). */
export const USER_POWER_CHOICES: readonly SupplyOption[] = [
  SUPPLIES['usb-5v-limited'],
  SUPPLIES['18650-protected-5v'],
  SUPPLIES['18650-bare'],
  SUPPLIES['coin-3v'],
  SUPPLIES['aa-2x-3v'],
];

export function roundUpResistor(rawOhm: number): number | null {
  for (const ohm of RESISTORS_ON_HAND) {
    if (ohm >= rawOhm) return ohm;
  }
  return null;
}

export function formatResistance(ohm: number): string {
  if (ohm >= 1_000_000) {
    const mega = ohm / 1_000_000;
    return `${Number.isInteger(mega) ? mega : mega.toFixed(1)}M`;
  }
  if (ohm >= 1_000) {
    const kilo = ohm / 1_000;
    return `${Number.isInteger(kilo) ? kilo : kilo.toFixed(1)}k`;
  }
  return `${ohm}Ω`;
}

export function formatCapacitanceUf(microfarads: number): string {
  return `${microfarads}µF`;
}

export type LedResistorResult =
  | {
      ok: true;
      forwardVoltageV: number;
      resistanceOhm: number;
      currentMa: number;
      powerW: number;
    }
  | { ok: false; error: string };

/**
 * Calculates a series resistor for one LED, rounded UP to a value on hand,
 * keeping current within 1..15 mA and resistor dissipation under 0.125 W.
 */
/** An NE555 output that is high stays about this far below its supply (TI SLFS022I, typical 3.3 V out at 5 V; less drop at small currents). */
export const NE555_OUTPUT_DROP_V = 1.5;
/** A CMOS 555 (TLC555 / ICM7555, 2 to 15 V) swings nearly rail-to-rail (TI SLFS043). */
export const CMOS_555_OUTPUT_DROP_V = 0.3;
/** With less than this over the resistor, small differences between LEDs decide the brightness, or it hardly lights. */
export const MIN_RESISTOR_DROP_V = 0.6;

export function calculateLedResistor(
  driveVoltageV: number,
  colour: LedColour,
  targetCurrentMa = 10,
): LedResistorResult {
  const forwardVoltageV = LED_FORWARD_VOLTAGE[colour];
  if (forwardVoltageV === undefined) {
    return { ok: false, error: `Unknown LED colour "${String(colour)}".` };
  }
  const dropV = driveVoltageV - forwardVoltageV;
  if (dropV < MIN_RESISTOR_DROP_V) {
    return {
      ok: false,
      error: `A ${colour} LED needs about ${forwardVoltageV} V and gets only ${driveVoltageV} V here, too little to light well. Choose red, orange, yellow or green, or a higher supply.`,
    };
  }
  if (!Number.isFinite(targetCurrentMa) || targetCurrentMa <= 0) {
    return { ok: false, error: 'Target LED current must be a positive number.' };
  }

  const rawOhm = dropV / (targetCurrentMa / 1000);
  const startIndex = RESISTORS_ON_HAND.findIndex(ohm => ohm >= rawOhm);
  if (startIndex === -1) {
    return {
      ok: false,
      error: `No on-hand resistor is large enough for a ${colour} LED at ${driveVoltageV} V.`,
    };
  }

  for (let i = startIndex; i < RESISTORS_ON_HAND.length; i++) {
    const resistanceOhm = RESISTORS_ON_HAND[i];
    const currentMa = (dropV / resistanceOhm) * 1000;
    const powerW = (dropV * dropV) / resistanceOhm;
    if (currentMa < MIN_LED_CURRENT_MA) break;
    if (currentMa <= MAX_LED_CURRENT_MA && powerW < MAX_RESISTOR_POWER_W) {
      return { ok: true, forwardVoltageV, resistanceOhm, currentMa, powerW };
    }
  }

  return {
    ok: false,
    error: `Cannot keep a ${colour} LED within 1 to 15 mA and under 0.125 W at ${driveVoltageV} V with on-hand resistors.`,
  };
}

export type TimingResult =
  | { ok: true; timing: TimingCalculation }
  | { ok: false; error: string };

/**
 * TI NE555 datasheet (SLFS022I) astable formula:
 *   f = 1 / (ln(2) * (R1 + 2 * R2) * C)
 *   dutyCycle = (R1 + R2) / (R1 + 2 * R2)
 * Keeps R1 >= 1 kOhm (discharge pin current limit) and R2 >= 2 * R1 (duty cycle 50%..60%).
 */
export function calculate555Timing(speed: SpeedPreset | number): TimingResult {
  let targetHz: number;
  if (typeof speed === 'string') {
    const presetHz = SPEED_PRESETS_HZ[speed];
    if (presetHz === undefined) {
      return {
        ok: false,
        error: `Unknown speed "${speed}". Use one of ${Object.keys(SPEED_PRESETS_HZ).join(', ')} or a frequency between ${MIN_555_HZ} and ${MAX_555_HZ} Hz.`,
      };
    }
    targetHz = presetHz;
  } else if (typeof speed === 'number' && Number.isFinite(speed)) {
    targetHz = speed;
  } else {
    return {
      ok: false,
      error: `Speed must be a preset name or a finite frequency between ${MIN_555_HZ} and ${MAX_555_HZ} Hz.`,
    };
  }

  if (targetHz < MIN_555_HZ || targetHz > MAX_555_HZ) {
    return {
      ok: false,
      error: `NE555 blink speed ${targetHz} Hz is out of range. Choose between ${MIN_555_HZ} and ${MAX_555_HZ} Hz.`,
    };
  }

  const timingResistors = RESISTORS_ON_HAND.filter(ohm => ohm >= 1_000 && ohm <= 1_000_000);
  const r1Candidates = timingResistors.filter(ohm => ohm <= 100_000);

  let best: { timing: TimingCalculation; score: number } | null = null;
  for (const capacitanceUf of ECAP_VALUES_UF) {
    const capacitanceF = capacitanceUf * 1e-6;
    for (const r1Ohm of r1Candidates) {
      for (const r2Ohm of timingResistors) {
        if (r2Ohm < 2 * r1Ohm) continue;
        const actualHz = 1 / (Math.LN2 * (r1Ohm + 2 * r2Ohm) * capacitanceF);
        const relativeError = Math.abs(actualHz - targetHz) / targetHz;
        // Prefer 10 uF and 10k when error is already within ~1%, matching 555-blink-3d.json at medium speed.
        const preferencePenalty = (capacitanceUf === 10 ? 0 : 0.01) + (r1Ohm === 10_000 ? 0 : 0.005);
        const score = relativeError + preferencePenalty;
        if (!best || score < best.score) {
          best = {
            score,
            timing: {
              targetHz,
              actualHz,
              dutyCycle: (r1Ohm + r2Ohm) / (r1Ohm + 2 * r2Ohm),
              r1Ohm,
              r2Ohm,
              capacitanceUf,
            },
          };
        }
      }
    }
  }

  if (!best) {
    return { ok: false, error: `Could not find NE555 timing parts for ${targetHz} Hz.` };
  }
  return { ok: true, timing: best.timing };
}
