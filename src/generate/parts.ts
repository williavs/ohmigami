import type { Parts } from '../types.ts';

/**
 * Real part types and pin names copied from public/parts/index.json.
 * Used as the default pin table when callers do not pass a Parts object.
 */
export const KNOWN_PART_PINS: Readonly<Record<string, readonly string[]>> = {
  cerc: ['0', '1'],
  diode: ['anode', 'cathode'],
  pot: ['leg1', 'wiper', 'leg2'],
  button: ['leg0', 'leg1'],
  speaker: ['pin1', 'pin2'],
  power: ['5.0V', 'GND'],
  resistor: ['Pin 0', 'Pin 1'],
  led: ['cathode', 'anode'],
  ecap: ['+', '-'],
  npn: ['E', 'B', 'C'],
  ne555: [
    'Ground',
    'Trigger',
    'Output',
    'Reset',
    'Control Voltage',
    'Threshold',
    'Discharge',
    'Vcc Supply Voltage',
  ],
  pico: [
    'GP0', 'GP1', 'GND1', 'GP2', 'GP3', 'GP4', 'GP5', 'GND2',
    'GP6', 'GP7', 'GP8', 'GP9', 'GND3', 'GP10', 'GP11', 'GP12',
    'GP13', 'GND4', 'GP14', 'GP15', 'GP16', 'GP17', 'GND5', 'GP18',
    'GP19', 'GP20', 'GP21', 'GND6', 'RUN', 'GP22', 'GND7', 'GP26',
    'GP27', 'GP28', 'ADC_VREF', '3V3', '3V3_EN', 'GND8', 'VSYS', 'VBUS',
  ],
  st7789: ['VIN', '3V3', 'GND', 'SCK', 'MISO', 'MOSI', 'TFT_CS', 'RST', 'DC', 'SD_CS', 'LITE'],
  inmp441: ['VDD', 'GND', 'SD', 'SCK', 'WS', 'L/R'],
  charger: ['USB', 'G1', 'BAT', 'EN', 'LBO', 'GND', '5V', 'G2'],
  tft28: ['VIN', '3V3', 'GND', 'SCK', 'MISO', 'MOSI', 'CS', 'RST', 'DC', 'SD_CS', 'LITE'],
  ky040: ['CLK', 'DT', 'SW', '+', 'GND'],
  cell18650: ['+', '-'],
  esp32c3supermini: [
    '5V', 'GND', '3V3', 'GP0', 'GP1', 'GP2', 'GP3', 'GP4',
    'GP5', 'GP6', 'GP7', 'GP8', 'GP9', 'GP10',
  ],
  // Proven library replacements (public/lib/index.json) for the four blocked parts in src/checks/unproven.ts.
  'af-5405-qtpy-esp32c3': [
    'A0', 'A1', 'A2', 'A3', 'SDA', 'SCL', 'TX',
    'RX', 'SCK', 'MISO', 'MOSI', '3V3', 'GND', '5V',
  ],
  'mb-rotary-ec11e': ['A', 'B', 'C', 'S1', 'S2'],
  'af-2090-tft-2-8': [
    'GND', 'VIN', '3V3', 'CLK', 'MISO', 'MOSI', 'CS', 'DC', 'RST', 'LITE',
    'GND2', 'IRQ', 'SDA', 'SCL', 'IM3', 'IM2', 'IM1', 'IM0', 'CCS', 'CD',
  ],
  'kc-batteryholder-18650': ['+', '-'],
  'holder-18650-open': ['+', '-'],
  'cell18650-tabs': ['+', '-'],
  'cell18650-tabs-blue': ['+', '-'],
  'cell18650-tabs-red': ['+', '-'],
  'cell18650-protected-tabs': ['+', '-'],
  // Proven library parts used by circuit blocks (public/lib/index.json).
  'kc-sw-push-6mm': ['1', '1b', '2', '2b'],
  'sf-sw-slide-spdt': ['1', '2', '3'],
  'kc-12x9-5rm7-6': ['+', '-'],
  'af-938-oled-128x64': ['DATA', 'CLK', 'DC', 'RST', 'CS', '3V3', 'VIN', 'GND'],
  'af-4090-usbc-breakout': ['GND', 'VBUS', 'SBU2', 'CC1', 'D-', 'D+', 'SBU1', 'CC2'],
  'af-2465-powerboost-1000c': ['USB', 'BAT', 'Vs', 'EN', 'GND', 'LBO', 'G', '5V'],
  'kc-fuseholder-tr5-littel': ['1', '2'],
  'af-1143-micro-servo': [],
  'kc-1x02-p2-54mm-vertical': ['1', '2'],
  'kc-1x03-p2-54mm-vertical': ['1', '2', '3'],
  'kc-r-axial-din0414-l11-9': ['1', '2'],
  'kc-ptc-0zre0025ff': ['1', '2'],
  'kc-ptc-0zre0055ff': ['1', '2'],
  'kc-keystone-103-1x20mm': ['+', '-'],
  'kc-keystone-2462-2xaa': ['+', '-'],
  'kc-bourns-3386w-horizont': ['1', '2', '3'],
  'kc-c-disc-d5-0mm-w2-5mm': ['1', '2'],
  'kc-d-do-35-sod27-p7-62mm': ['K', 'A'],
  'kc-d-do-41-sod81-p10-16m': ['K', 'A'],
  'af-6049-i2s-mic': ['SEL', 'WS', 'DOUT', 'BCLK', 'GND', 'VDD'],
  'kc-led-d5-0mm': ['K', 'A'],
  'kc-r-axial-din0207-l6-3m': ['1', '2'],
  'kc-to-92-inline-wide': ['1', '2', '3'],
  'af-4440-oled-0-91': ['SDA', 'SCL', 'RST', 'GND', '3V3', 'VIN'],
  'kc-dip-16-w7-62mm': ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16'],
  'kc-led-d8-0mm': ['K', 'A'],
  'kc-led-d10-0mm': ['K', 'A'],
  'kc-led-d5-0mm-irblack': ['K', 'A'],
  'kc-sw-push-12mm-wuerth-4': ['1', '1b', '2', '2b'],
  'af-5646-neopixel-5x5': ['A0', 'A1', 'A2', 'DIN', 'SDA', 'SCL', 'TX', 'RX', 'SCK', 'MISO', 'MOSI', '3V3', 'GND', '5V'],
  'kc-tdk-ps1240p02bt-d12-2': ['+', '-'],
  'kc-phoenix-mkds-1-5-2-5': ['1', '2'],
};

export function partPinNames(partType: string, parts?: Parts): readonly string[] | null {
  if (parts) {
    const meta = parts[partType];
    return meta ? meta.pins.map(([pinName]) => pinName) : null;
  }
  return KNOWN_PART_PINS[partType] ?? null;
}

export function missingPartTypes(required: readonly string[], parts?: Parts): string[] {
  const missing: string[] = [];
  for (const partType of required) {
    if (!partPinNames(partType, parts) && !missing.includes(partType)) {
      missing.push(partType);
    }
  }
  return missing;
}

export function hasPin(partType: string, pinName: string, parts?: Parts): boolean {
  const pins = partPinNames(partType, parts);
  return pins !== null && pins.includes(pinName);
}
