// Real physical leg lengths and bendability for through-hole parts, with manufacturer datasheet sources.
// Chips, boards, switches, pots, connectors, headers, batteries, and power terminals have stiff short pins that never bend.
import type { PartMeta, V3 } from '../types.ts';

export type LegSpec = {
  /** Total real wire lead length from the component body as bought (mm). 0 when stiff / never bent. */
  legLengthMm: number;
  /** True only for soft tinned-copper THT wire leads that a builder bends and routes to a wire or pin. */
  bendable: boolean;
  /** Datasheet or physical standard behind the number. */
  source: string;
};

const RIGID_IC: LegSpec = {
  legLengthMm: 0,
  bendable: false,
  source: 'TI NE555 PDIP-8 datasheet (3.3 mm stiff DIP pins; never bend)',
};
const RIGID_BOARD: LegSpec = {
  legLengthMm: 0,
  bendable: false,
  source: 'PCB header pads / 2.54 mm square pins (stiff; never bend)',
};
const RIGID_OTHER: LegSpec = {
  legLengthMm: 0,
  bendable: false,
  source: 'Rigid component lugs or pins (never bend)',
};

const RESISTOR_AXIAL: LegSpec = {
  legLengthMm: 25.0,
  bendable: true,
  source: 'Yageo CFR-25 / Vishay SFR25 1/4 W axial resistor datasheet (28 +/- 2 mm, conservative 25 mm)',
};
const LED_ANODE: LegSpec = {
  legLengthMm: 25.0,
  bendable: true,
  source: 'Kingbright WP7113 / Vishay TLHR5400 5 mm LED datasheet (long leg anode min 25.4 mm)',
};
const LED_CATHODE: LegSpec = {
  legLengthMm: 23.0,
  bendable: true,
  source: 'Kingbright WP7113 / Vishay TLHR5400 5 mm LED datasheet (short leg cathode min 24.0 mm)',
};
const ECAP_PLUS: LegSpec = {
  legLengthMm: 19.0,
  bendable: true,
  source: 'Nichicon UVR / Panasonic ECA radial electrolytic datasheet (long + lead 19-20 mm)',
};
const ECAP_MINUS: LegSpec = {
  legLengthMm: 15.0,
  bendable: true,
  source: 'Nichicon UVR / Panasonic ECA radial electrolytic datasheet (short - lead 15 mm)',
};
const CERAMIC_CAP: LegSpec = {
  legLengthMm: 25.0,
  bendable: true,
  source: 'Vishay K series / Murata RDE radial ceramic capacitor datasheet (25.4 mm straight leads)',
};
const DIODE_AXIAL: LegSpec = {
  legLengthMm: 25.0,
  bendable: true,
  source: 'Vishay 1N4148 (DO-35) / 1N4007 (DO-41) datasheet (25.4 mm minimum axial lead)',
};
const TO92_TRANSISTOR: LegSpec = {
  legLengthMm: 12.7,
  bendable: true,
  source: 'ON Semiconductor 2N2222A / BC547 TO-92 datasheet (0.500 in = 12.7 mm minimum lead)',
};

const isLedCathode = (pin: string) => /^(cathode|k|1|-)$/i.test(pin.trim());
const isEcapMinus = (pin: string) => /^(-|minus|neg|cathode|2)$/i.test(pin.trim());

/** Real physical leg specification for a part type and pin name. */
export function partLegSpec(type: string, pin: string): LegSpec {
  if (type === 'resistor' || type.startsWith('kc-r-axial-')) return RESISTOR_AXIAL;
  if (type === 'led' || type.startsWith('kc-led-')) {
    return isLedCathode(pin) ? LED_CATHODE : LED_ANODE;
  }
  if (type === 'ecap' || type.startsWith('kc-cp-radial-')) {
    return isEcapMinus(pin) ? ECAP_MINUS : ECAP_PLUS;
  }
  if (type === 'cerc' || type.startsWith('kc-c-disc-') || type.startsWith('kc-c-axial-')) {
    return CERAMIC_CAP;
  }
  if (type === 'diode' || type.startsWith('kc-d-do-')) return DIODE_AXIAL;
  if (type === 'npn' || type.startsWith('kc-to-92')) return TO92_TRANSISTOR;

  if (type === 'ne555' || type.startsWith('kc-dip-')) return RIGID_IC;
  if (
    type === 'pico' || type === 'esp32c3supermini' || type === 'st7789' || type === 'tft28' ||
    type === 'inmp441' || type === 'charger' || type === 'ky040' ||
    type.startsWith('af-') || type.startsWith('kc-pico')
  ) {
    return RIGID_BOARD;
  }
  return RIGID_OTHER;
}

export function isBendablePin(type: string, pin: string): boolean {
  return partLegSpec(type, pin).bendable;
}

/** Length of the leg already drawn inside the STEP model (tip to body entry), in mm. */
export function modelLegLengthMm(meta: PartMeta | undefined, pin: string): number {
  const leg = meta?.legs?.[pin];
  if (!leg || leg.pts.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < leg.pts.length; i++) {
    const a: V3 = leg.pts[i - 1], b: V3 = leg.pts[i];
    total += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  return total;
}

/** Remaining real leg reach beyond the STEP model's pin tip (mm). Always 0 for rigid parts. */
export function availableExtraLegMm(meta: PartMeta | undefined, type: string, pin: string): number {
  const spec = partLegSpec(type, pin);
  if (!spec.bendable) return 0;
  return Math.max(0, spec.legLengthMm - modelLegLengthMm(meta, pin));
}
