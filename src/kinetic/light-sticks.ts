// Authoritative catalog of 3 V rigid LED COB filament light sticks (from the project's own led_filament.json).
// Current ceiling and series resistor are strictly PER LENGTH (never one shared value).
// Any length whose seller current ceiling is null (54 mm) is NOT offered to users.

export type LedFilamentLengthMm = 18.5 | 26 | 38 | 40 | 54 | 68;
export type OfferedFilamentLengthMm = 18.5 | 26 | 38 | 40 | 68;

export type LedFilamentSpec = {
  lengthMm: LedFilamentLengthMm;
  partType: string;
  label: string;
  offered: boolean;
  refusalReason?: string;
  overallLengthMm: number;
  litLengthMm: number;
  coatingDiameterMm: number;
  tabLengthMm: number;
  solderOffsetFromCenterMm: number;    // +X = anode (A, tab with hole), -X = cathode (K)
  nominalVoltageV: number;
  forwardDropV: number;                // 2.56 V listed for 38 mm; 3.0 V nominal for others
  maxCurrentMa: number | null;         // seller ceiling from led_filament.json (null -> never offered!)
  recommendedResistor5VOhms: number | null; // per-length series resistor for 5 V USB-C well inside ceiling & 250 mA PTC
  recommendedResistorCellOhms: number | null; // per-length series resistor for 18650 cell (3.0-4.2 V) safe at 4.2 V full charge
  operatingCurrent5VMa: number | null; // exact (5 - forwardDropV) / R * 1000
  operatingCurrent4_2VMa: number | null; // exact (4.2 - forwardDropV) / R_cell * 1000 at full 4.2 V charge
  operatingCurrent3_7VMa: number | null; // exact (3.7 - forwardDropV) / R_cell * 1000 at nominal 3.7 V
  cellEmptyBehavior?: string;          // plain honesty on what happens as the 18650 cell drops toward 3.0 V
  minFerrisWheelDiaMm: number | null;  // minimum wheel diameter where this length fits cleanly between rims (null = never fits)
};

export const LED_FILAMENTS: readonly LedFilamentSpec[] = [
  {
    lengthMm: 18.5,
    partType: 'led-filament-18-5mm',
    label: '18.5 mm (3 V COB stick, 50 mA ceiling)',
    offered: true,
    overallLengthMm: 18.5,
    litLengthMm: 10.5,
    coatingDiameterMm: 1.6,
    tabLengthMm: 4.0,
    solderOffsetFromCenterMm: 7.65,
    nominalVoltageV: 3.0,
    forwardDropV: 3.0,
    maxCurrentMa: 50,
    recommendedResistor5VOhms: 330,    // (5.0 - 3.0) / 330 = 6.1 mA per seat
    recommendedResistorCellOhms: 47,   // (4.2 - 3.0) / 47 = 25.5 mA @ 4.2 V (<= 50 mA ceiling); 14.9 mA @ 3.7 V
    operatingCurrent5VMa: 6.1,
    operatingCurrent4_2VMa: 25.5,
    operatingCurrent3_7VMa: 14.9,
    cellEmptyBehavior: '3 V light sticks glow brightly from 4.2 V down to ~3.4 V, dim noticeably below 3.2 V, and go out near 3.0 V while the motor keeps turning.',
    minFerrisWheelDiaMm: 60,
  },
  {
    lengthMm: 26,
    partType: 'led-filament-26mm',
    label: '26 mm (3 V COB stick, 50 mA ceiling)',
    offered: true,
    overallLengthMm: 26.0,
    litLengthMm: 18.0,
    coatingDiameterMm: 1.6,
    tabLengthMm: 4.0,
    solderOffsetFromCenterMm: 11.4,
    nominalVoltageV: 3.0,
    forwardDropV: 3.0,
    maxCurrentMa: 50,
    recommendedResistor5VOhms: 220,    // (5.0 - 3.0) / 220 = 9.1 mA per seat
    recommendedResistorCellOhms: 47,   // (4.2 - 3.0) / 47 = 25.5 mA @ 4.2 V (<= 50 mA ceiling); 14.9 mA @ 3.7 V
    operatingCurrent5VMa: 9.1,
    operatingCurrent4_2VMa: 25.5,
    operatingCurrent3_7VMa: 14.9,
    cellEmptyBehavior: '3 V light sticks glow brightly from 4.2 V down to ~3.4 V, dim noticeably below 3.2 V, and go out near 3.0 V while the motor keeps turning.',
    minFerrisWheelDiaMm: 100,
  },
  {
    lengthMm: 38,
    partType: 'led-filament-38mm',
    label: '38 mm (3 V COB stick, 100 mA ceiling)',
    offered: true,
    overallLengthMm: 38.0,
    litLengthMm: 30.0,
    coatingDiameterMm: 1.6,
    tabLengthMm: 4.0,
    solderOffsetFromCenterMm: 17.4,
    nominalVoltageV: 3.0,
    forwardDropV: 2.56,                // Tindie / Brickstuff listing in led_filament.json
    maxCurrentMa: 100,
    recommendedResistor5VOhms: 150,    // (5.0 - 2.56) / 150 = 16.3 mA per seat
    recommendedResistorCellOhms: 33,   // (4.2 - 2.56) / 33 = 49.7 mA @ 4.2 V (<= 100 mA); 34.5 mA @ 3.7 V; 13.3 mA @ 3.0 V
    operatingCurrent5VMa: 16.3,
    operatingCurrent4_2VMa: 49.7,
    operatingCurrent3_7VMa: 34.5,
    cellEmptyBehavior: '38 mm sticks (2.56 V Vf) stay lit all the way down to 3.0 V, dimming to ~13 mA as the cell empties.',
    minFerrisWheelDiaMm: 140,
  },
  {
    lengthMm: 40,
    partType: 'led-filament-40mm',
    label: '40 mm (3 V COB stick, 100 mA ceiling)',
    offered: true,
    overallLengthMm: 40.0,
    litLengthMm: 30.0,
    coatingDiameterMm: 2.0,
    tabLengthMm: 5.0,
    solderOffsetFromCenterMm: 18.0,
    nominalVoltageV: 3.0,
    forwardDropV: 3.0,
    maxCurrentMa: 100,
    recommendedResistor5VOhms: 150,    // (5.0 - 3.0) / 150 = 13.3 mA per seat
    recommendedResistorCellOhms: 33,   // (4.2 - 3.0) / 33 = 36.4 mA @ 4.2 V (<= 100 mA); 21.2 mA @ 3.7 V
    operatingCurrent5VMa: 13.3,
    operatingCurrent4_2VMa: 36.4,
    operatingCurrent3_7VMa: 21.2,
    cellEmptyBehavior: '3 V light sticks glow brightly from 4.2 V down to ~3.4 V, dim noticeably below 3.2 V, and go out near 3.0 V while the motor keeps turning.',
    minFerrisWheelDiaMm: 150,
  },
  {
    lengthMm: 54,
    partType: 'led-filament-54mm',
    label: '54 mm (not offered — current limit unknown)',
    offered: false,
    refusalReason: '54 mm is not offered because sellers give no current limit (maxCurrentmA is null in led_filament.json).',
    overallLengthMm: 54.0,
    litLengthMm: 46.0,
    coatingDiameterMm: 1.6,
    tabLengthMm: 4.0,
    solderOffsetFromCenterMm: 25.4,
    nominalVoltageV: 3.0,
    forwardDropV: 3.0,
    maxCurrentMa: null,
    recommendedResistor5VOhms: null,
    recommendedResistorCellOhms: null,
    operatingCurrent5VMa: null,
    operatingCurrent4_2VMa: null,
    operatingCurrent3_7VMa: null,
    minFerrisWheelDiaMm: null,
  },
  {
    lengthMm: 68,
    partType: 'led-filament-68mm',
    label: '68 mm (3 V COB stick, 100 mA ceiling)',
    offered: true,
    overallLengthMm: 68.0,
    litLengthMm: 60.0,
    coatingDiameterMm: 1.6,
    tabLengthMm: 4.0,
    solderOffsetFromCenterMm: 32.4,
    nominalVoltageV: 3.0,
    forwardDropV: 3.0,
    maxCurrentMa: 100,
    recommendedResistor5VOhms: 150,
    recommendedResistorCellOhms: 33,
    operatingCurrent5VMa: 13.3,
    operatingCurrent4_2VMa: 36.4,
    operatingCurrent3_7VMa: 21.2,
    cellEmptyBehavior: '3 V light sticks glow brightly from 4.2 V down to ~3.4 V, dim noticeably below 3.2 V, and go out near 3.0 V while the motor keeps turning.',
    minFerrisWheelDiaMm: null,         // 68 mm is too wide for any Ferris wheel seat
  },
];

export function filamentResistorFor(spec: LedFilamentSpec, powerSource: 'cell-18650' | 'usb-5v' = 'cell-18650'): number {
  return (powerSource === 'cell-18650' ? spec.recommendedResistorCellOhms : spec.recommendedResistor5VOhms) ?? 47;
}

export function ledResistorFor(color: string, powerSource: 'cell-18650' | 'usb-5v' = 'cell-18650'): number {
  const highVf = /blue|white|warm/i.test(color);
  if (powerSource === 'cell-18650') return highVf ? 100 : 150;
  return highVf ? 150 : 220;
}

export const DEFAULT_FERRIS_FILAMENT_MM: OfferedFilamentLengthMm = 18.5;

export function filamentSpecFor(lengthMm: number): LedFilamentSpec {
  const found = LED_FILAMENTS.find(f => f.lengthMm === lengthMm && f.offered && f.maxCurrentMa !== null);
  return found ?? LED_FILAMENTS[0];
}

/** Returns fitting offered light sticks for a Ferris wheel of `wheelDiameterMm`, plus plain reasons for every excluded length. */
export function ferrisFilamentOptionsFor(wheelDiameterMm: number): {
  fitting: LedFilamentSpec[];
  excludedReasons: string[];
} {
  const fitting: LedFilamentSpec[] = [];
  const excludedReasons: string[] = [];
  for (const f of LED_FILAMENTS) {
    if (!f.offered || f.maxCurrentMa === null) {
      excludedReasons.push(f.refusalReason ?? `${f.lengthMm} mm is not offered (unknown current limit).`);
      continue;
    }
    if (f.minFerrisWheelDiaMm === null) {
      excludedReasons.push(`${f.lengthMm} mm is too long for Ferris wheel seats.`);
      continue;
    }
    if (wheelDiameterMm < f.minFerrisWheelDiaMm) {
      excludedReasons.push(`${f.lengthMm} mm needs at least a ${f.minFerrisWheelDiaMm} mm wheel (yours is ${wheelDiameterMm} mm).`);
      continue;
    }
    fitting.push(f);
  }
  return { fitting, excludedReasons };
}
