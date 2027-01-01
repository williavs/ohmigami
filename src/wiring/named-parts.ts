// Datasheet-verified named hobby parts that share real through-hole meshes (TO-92, TO-220, DIP-8, DIP-16).
// Same-pinout families share one table below so there is zero copy-paste.

export const PINOUT_FAMILIES = {
  // TO-92 (flat face front, legs down: left=1, middle=2, right=3)
  'to92-ebc': ['E', 'B', 'C'],
  'to92-cbe': ['C', 'B', 'E'],
  'to92-sgd': ['S', 'G', 'D'],
  'to92-dgs': ['D', 'G', 'S'],
  'to92-ogi': ['OUT', 'GND', 'IN'],
  'to92-vog': ['VS', 'VOUT', 'GND'],
  'to92-gdv': ['GND', 'DQ', 'VDD'],
  'to92-rak': ['REF', 'A', 'K'],
  // TO-220 (plastic front, metal tab back, legs down: left=1, middle=2, right=3)
  'to220-gds': ['G', 'D', 'S'],
  'to220-bce': ['B', 'C', 'E'],
  'to220-igo': ['IN', 'GND', 'OUT'],
  'to220-aoi': ['ADJ', 'OUT', 'IN'],
  // DIP-8 (notch up, counter-clockwise pins 1..8)
  'dip8-dual-amp': ['OUT1', 'IN1-', 'IN1+', 'GND', 'IN2+', 'IN2-', 'OUT2', 'VCC'],
  'dip8-attiny85': ['PB5', 'PB3', 'PB4', 'GND', 'PB0', 'PB1', 'PB2', 'VCC'],
  // DIP-16 (notch up, counter-clockwise pins 1..16)
  'dip16-cd4017': ['Q5', 'Q1', 'Q0', 'Q2', 'Q6', 'Q7', 'Q3', 'VSS', 'Q8', 'Q4', 'Q9', 'CO', 'INH', 'CLK', 'RST', 'VDD'],
  'dip16-74hc595': ['QB', 'QC', 'QD', 'QE', 'QF', 'QG', 'QH', 'GND', "QH'", 'SRCLR', 'SRCLK', 'RCLK', 'OE', 'SER', 'QA', 'VCC'],
  'dip16-l293d': ['EN12', '1A', '1Y', 'GND1', 'GND2', '2Y', '2A', 'VCC2', 'EN34', '3A', '3Y', 'GND3', 'GND4', '4Y', '4A', 'VCC1'],
  'dip16-uln2003': ['IN1', 'IN2', 'IN3', 'IN4', 'IN5', 'IN6', 'IN7', 'GND', 'COM', 'OUT7', 'OUT6', 'OUT5', 'OUT4', 'OUT3', 'OUT2', 'OUT1'],
} as const;

export type PinoutFamilyId = keyof typeof PINOUT_FAMILIES;

export type NamedWiringFamily =
  | 'transistor-npn'
  | 'transistor-pnp'
  | 'transistor-mosfet'
  | 'power-reg-5v'
  | 'power-reg-adj'
  | 'sensor-analog-temp'
  | 'sensor-onewire'
  | 'ref-tl431'
  | 'ic-ne555'
  | 'ic-lm358'
  | 'ic-lm393'
  | 'ic-cd4017'
  | 'ic-74hc595'
  | 'ic-uln2003'
  | 'driver-hbridge'
  | 'board';

export type NamedPartSpec = {
  id: string;
  /** Short plain name a person calls this part (<= 24 chars). */
  name: string;
  /** Quiet second line with body shape and maker part number. */
  subtitle: string;
  kind: 'transistor' | 'power' | 'sensor' | 'ic' | 'driver' | 'board';
  /** Proven library base mesh whose solid & leg coordinates this part shares. */
  meshBase: 'kc-to-92-inline-wide' | 'kc-to-220-3-vertical' | 'kc-dip-8-w7-62mm' | 'kc-dip-16-w7-62mm' | 'ne555' | 'kc-ds18b20';
  pinoutFamily?: PinoutFamilyId;
  wiringFamily: NamedWiringFamily;
  /** One plain sentence explaining what the part does and how the app wires it. */
  purpose: string;
  /** Maker and official datasheet title (no URLs). */
  source: string;
  supplyV: 3.3 | 5;
  drawMa: number;
  minGpio?: number;
  minAdc?: number;
  worksAlone?: boolean;
  needsBoard?: boolean;
  isBoard?: boolean;
};

export const NAMED_PART_SPECS: readonly NamedPartSpec[] = [
  // --- TO-92 NPN transistors (low-side switches) ---
  {
    id: 'kc-2n2222',
    name: 'Transistor 2N2222',
    subtitle: 'TO-92 · PN2222A',
    kind: 'transistor',
    meshBase: 'kc-to-92-inline-wide',
    pinoutFamily: 'to92-ebc',
    wiringFamily: 'transistor-npn',
    purpose: 'Switches a light or small motor on and off from a low-power control wire through a resistor.',
    source: 'ON Semiconductor — PN2222A / MMBT2222A NPN General Purpose Amplifier',
    supplyV: 3.3,
    drawMa: 5,
    minGpio: 1,
    worksAlone: true,
  },
  {
    id: 'kc-2n3904',
    name: 'Transistor 2N3904',
    subtitle: 'TO-92 · 2N3904',
    kind: 'transistor',
    meshBase: 'kc-to-92-inline-wide',
    pinoutFamily: 'to92-ebc',
    wiringFamily: 'transistor-npn',
    purpose: 'Small everyday switch that turns a light or relay coil on from a board wire through a resistor.',
    source: 'ON Semiconductor — 2N3904 / MMBT3904 NPN General Purpose Amplifier',
    supplyV: 3.3,
    drawMa: 5,
    minGpio: 1,
    worksAlone: true,
  },
  {
    id: 'kc-bc547',
    name: 'Transistor BC547',
    subtitle: 'TO-92 · BC547B',
    kind: 'transistor',
    meshBase: 'kc-to-92-inline-wide',
    pinoutFamily: 'to92-cbe',
    wiringFamily: 'transistor-npn',
    purpose: 'Small switch that turns a light or relay coil on from a board wire through a resistor.',
    source: 'ON Semiconductor — BC546 / BC547 / BC548 Amplifier Transistors',
    supplyV: 3.3,
    drawMa: 5,
    minGpio: 1,
    worksAlone: true,
  },
  {
    id: 'kc-s8050',
    name: 'Transistor S8050',
    subtitle: 'TO-92 · SS8050',
    kind: 'transistor',
    meshBase: 'kc-to-92-inline-wide',
    pinoutFamily: 'to92-ebc',
    wiringFamily: 'transistor-npn',
    purpose: 'Stronger small switch for lights, buzzers, or small motors, driven through a resistor.',
    source: 'Fairchild / ON Semiconductor — SS8050 NPN Epitaxial Silicon Transistor',
    supplyV: 3.3,
    drawMa: 5,
    minGpio: 1,
    worksAlone: true,
  },

  // --- TO-92 PNP transistors (high-side switches) ---
  {
    id: 'kc-2n3906',
    name: 'Transistor 2N3906',
    subtitle: 'TO-92 · 2N3906',
    kind: 'transistor',
    meshBase: 'kc-to-92-inline-wide',
    pinoutFamily: 'to92-ebc',
    wiringFamily: 'transistor-pnp',
    purpose: 'Switches power from the plus side to a light when the control wire goes low.',
    source: 'ON Semiconductor — 2N3906 / MMBT3906 PNP General Purpose Amplifier',
    supplyV: 3.3,
    drawMa: 5,
    minGpio: 1,
    worksAlone: true,
  },
  {
    id: 'kc-bc557',
    name: 'Transistor BC557',
    subtitle: 'TO-92 · BC557B',
    kind: 'transistor',
    meshBase: 'kc-to-92-inline-wide',
    pinoutFamily: 'to92-cbe',
    wiringFamily: 'transistor-pnp',
    purpose: 'Switches power from the plus side to a light when the control wire goes low.',
    source: 'ON Semiconductor — BC556 / BC557 / BC558 Amplifier Transistors',
    supplyV: 3.3,
    drawMa: 5,
    minGpio: 1,
    worksAlone: true,
  },
  {
    id: 'kc-s8550',
    name: 'Transistor S8550',
    subtitle: 'TO-92 · SS8550',
    kind: 'transistor',
    meshBase: 'kc-to-92-inline-wide',
    pinoutFamily: 'to92-ebc',
    wiringFamily: 'transistor-pnp',
    purpose: 'Higher-current plus-side switch that powers a light when its control wire goes low.',
    source: 'Fairchild / ON Semiconductor — SS8550 PNP Epitaxial Silicon Transistor',
    supplyV: 3.3,
    drawMa: 5,
    minGpio: 1,
    worksAlone: true,
  },

  // --- TO-92 & TO-220 MOSFETs ---
  {
    id: 'kc-2n7000',
    name: 'MOSFET 2N7000',
    subtitle: 'TO-92 · 2N7000',
    kind: 'transistor',
    meshBase: 'kc-to-92-inline-wide',
    pinoutFamily: 'to92-sgd',
    wiringFamily: 'transistor-mosfet',
    purpose: 'Voltage-controlled small switch for lights, wired with a small protection resistor.',
    source: 'ON Semiconductor — 2N7000 / 2N7002 N-Channel Enhancement Mode Field Effect Transistor',
    supplyV: 3.3,
    drawMa: 2,
    minGpio: 1,
    worksAlone: true,
  },
  {
    id: 'kc-bs170',
    name: 'MOSFET BS170',
    subtitle: 'TO-92 · BS170',
    kind: 'transistor',
    meshBase: 'kc-to-92-inline-wide',
    pinoutFamily: 'to92-dgs',
    wiringFamily: 'transistor-mosfet',
    purpose: 'Small voltage-controlled switch for lights and buzzers, wired with a protection resistor.',
    source: 'ON Semiconductor — BS170 N-Channel Logic Level Enhancement Mode Field Effect Transistor',
    supplyV: 3.3,
    drawMa: 2,
    minGpio: 1,
    worksAlone: true,
  },
  {
    id: 'kc-irlz44n',
    name: 'MOSFET IRLZ44N',
    subtitle: 'TO-220 · IRLZ44N',
    kind: 'transistor',
    meshBase: 'kc-to-220-3-vertical',
    pinoutFamily: 'to220-gds',
    wiringFamily: 'transistor-mosfet',
    purpose: 'Heavy-duty switch that turns lights or motors on directly from a 3.3 V or 5 V board.',
    source: 'Infineon Technologies — IRLZ44N HEXFET Power MOSFET',
    supplyV: 3.3,
    drawMa: 2,
    minGpio: 1,
    worksAlone: true,
  },
  {
    id: 'kc-irf520',
    name: 'MOSFET IRF520',
    subtitle: 'TO-220 · IRF520',
    kind: 'transistor',
    meshBase: 'kc-to-220-3-vertical',
    pinoutFamily: 'to220-gds',
    wiringFamily: 'transistor-mosfet',
    purpose: 'Power switch for lights or motors (works best on 5 V or higher for heavier loads).',
    source: 'Vishay Siliconix — IRF520 Power MOSFET',
    supplyV: 3.3,
    drawMa: 2,
    minGpio: 1,
    worksAlone: true,
  },

  // --- TO-220 Power NPN / Darlington ---
  {
    id: 'kc-tip120',
    name: 'Darlington TIP120',
    subtitle: 'TO-220 · TIP120',
    kind: 'transistor',
    meshBase: 'kc-to-220-3-vertical',
    pinoutFamily: 'to220-bce',
    wiringFamily: 'transistor-npn',
    purpose: 'High-power switch that lets a tiny board signal drive motors, lamps, or solenoids.',
    source: 'ON Semiconductor — TIP120 / TIP121 / TIP122 NPN Silicon Darlington Transistors',
    supplyV: 3.3,
    drawMa: 5,
    minGpio: 1,
    worksAlone: true,
  },
  {
    id: 'kc-tip31',
    name: 'Transistor TIP31',
    subtitle: 'TO-220 · TIP31C',
    kind: 'transistor',
    meshBase: 'kc-to-220-3-vertical',
    pinoutFamily: 'to220-bce',
    wiringFamily: 'transistor-npn',
    purpose: 'Medium-power switch for brighter lights or small motors, driven through a resistor.',
    source: 'ON Semiconductor — TIP31A / TIP31B / TIP31C Complementary Silicon Power Transistors',
    supplyV: 3.3,
    drawMa: 5,
    minGpio: 1,
    worksAlone: true,
  },

  // --- Linear Voltage Regulators ---
  {
    id: 'kc-7805',
    name: '5 V regulator 7805',
    subtitle: 'TO-220 · LM7805',
    kind: 'power',
    meshBase: 'kc-to-220-3-vertical',
    pinoutFamily: 'to220-igo',
    wiringFamily: 'power-reg-5v',
    purpose: 'Turns a higher DC supply (like a 9 V battery) into steady 5 V power using two capacitors.',
    source: 'Texas Instruments — LM78xx / LM340 3-Terminal Positive Regulators',
    supplyV: 5,
    drawMa: 5,
    worksAlone: true,
  },
  {
    id: 'kc-78l05',
    name: '5 V regulator 78L05',
    subtitle: 'TO-92 · LM78L05',
    kind: 'power',
    meshBase: 'kc-to-92-inline-wide',
    pinoutFamily: 'to92-ogi',
    wiringFamily: 'power-reg-5v',
    purpose: 'Small steady 5 V regulator for light circuits up to 100 mA, wired with two capacitors.',
    source: 'Texas Instruments — LM78Lxx Series 3-Terminal Positive Regulators',
    supplyV: 5,
    drawMa: 5,
    worksAlone: true,
  },
  {
    id: 'kc-lm317',
    name: 'Regulator LM317',
    subtitle: 'TO-220 · LM317T',
    kind: 'power',
    meshBase: 'kc-to-220-3-vertical',
    pinoutFamily: 'to220-aoi',
    wiringFamily: 'power-reg-adj',
    purpose: 'Adjustable power regulator set to 5 V with two resistors and two smoothing capacitors.',
    source: 'Texas Instruments — LM317 3-Terminal Adjustable Regulator',
    supplyV: 5,
    drawMa: 5,
    worksAlone: true,
  },

  // --- TO-92 Temperature Sensors & Voltage Reference ---
  {
    id: 'kc-lm35',
    name: 'Temp sensor LM35',
    subtitle: 'TO-92 · LM35DZ',
    kind: 'sensor',
    meshBase: 'kc-to-92-inline-wide',
    pinoutFamily: 'to92-vog',
    wiringFamily: 'sensor-analog-temp',
    purpose: 'Measures room temperature as a simple voltage sent straight to an analog input on your board.',
    source: 'Texas Instruments — LM35 Precision Centigrade Temperature Sensors',
    supplyV: 5,
    drawMa: 1,
    minAdc: 1,
    needsBoard: true,
  },
  {
    id: 'kc-tmp36',
    name: 'Temp sensor TMP36',
    subtitle: 'TO-92 · TMP36GT9',
    kind: 'sensor',
    meshBase: 'kc-to-92-inline-wide',
    pinoutFamily: 'to92-vog',
    wiringFamily: 'sensor-analog-temp',
    purpose: 'Low-voltage temperature sensor that runs on 3.3 V and reports temperature to an analog input.',
    source: 'Analog Devices — TMP35 / TMP36 / TMP37 Low Voltage Temperature Sensors',
    supplyV: 3.3,
    drawMa: 1,
    minAdc: 1,
    needsBoard: true,
  },
  {
    id: 'kc-ds18b20',
    name: 'Temp sensor DS18B20',
    subtitle: 'TO-92 · DS18B20',
    kind: 'sensor',
    meshBase: 'kc-ds18b20',
    pinoutFamily: 'to92-gdv',
    wiringFamily: 'sensor-onewire',
    purpose: 'Digital temperature sensor that talks over one data wire with a pull-up resistor.',
    source: 'Analog Devices / Maxim — DS18B20 Programmable Resolution 1-Wire Digital Thermometer',
    supplyV: 3.3,
    drawMa: 2,
    minGpio: 1,
    needsBoard: true,
  },
  {
    id: 'kc-tl431',
    name: 'Voltage ref TL431',
    subtitle: 'TO-92 · TL431',
    kind: 'power',
    meshBase: 'kc-to-92-inline-wide',
    pinoutFamily: 'to92-rak',
    wiringFamily: 'ref-tl431',
    purpose: 'Holds a rock-steady 2.5 V reference point through a small resistor for checking voltages.',
    source: 'Texas Instruments — TL431 / TL432 Precision Programmable Reference',
    supplyV: 3.3,
    drawMa: 3,
    worksAlone: true,
  },

  // --- Classic DIP Chips ---
  {
    id: 'ne555',
    name: '555 timer NE555',
    subtitle: 'DIP-8 · NE555P',
    kind: 'ic',
    meshBase: 'ne555',
    wiringFamily: 'ic-ne555',
    purpose: 'Classic timer chip that blinks a light on its own with no programming needed.',
    source: 'Texas Instruments — NE555 Precision Timers',
    supplyV: 5,
    drawMa: 20,
    worksAlone: true,
  },
  {
    id: 'kc-lm358',
    name: 'Op-amp LM358',
    subtitle: 'DIP-8 · LM358P',
    kind: 'ic',
    meshBase: 'kc-dip-8-w7-62mm',
    pinoutFamily: 'dip8-dual-amp',
    wiringFamily: 'ic-lm358',
    purpose: 'Buffers and strengthens weak sensor signals before they reach an analog input.',
    source: 'Texas Instruments — LM358 Dual Operational Amplifiers',
    supplyV: 3.3,
    drawMa: 3,
    minGpio: 1,
    minAdc: 1,
    needsBoard: true,
  },
  {
    id: 'kc-lm393',
    name: 'Comparator LM393',
    subtitle: 'DIP-8 · LM393P',
    kind: 'ic',
    meshBase: 'kc-dip-8-w7-62mm',
    pinoutFamily: 'dip8-dual-amp',
    wiringFamily: 'ic-lm393',
    purpose: 'Compares a signal voltage against a mid-point reference and flips its output wire high or low.',
    source: 'Texas Instruments — LM393 Dual Differential Comparators',
    supplyV: 3.3,
    drawMa: 3,
    minGpio: 2,
    needsBoard: true,
  },
  {
    id: 'kc-cd4017',
    name: 'Step counter CD4017',
    subtitle: 'DIP-16 · CD4017BE',
    kind: 'ic',
    meshBase: 'kc-dip-16-w7-62mm',
    pinoutFamily: 'dip16-cd4017',
    wiringFamily: 'ic-cd4017',
    purpose: 'Turns on ten outputs one by one on each pulse, great for chasing lights.',
    source: 'Texas Instruments — CD4017B CMOS Counter/Dividers',
    supplyV: 3.3,
    drawMa: 10,
    minGpio: 1,
    needsBoard: true,
  },
  {
    id: 'kc-74hc595',
    name: 'Shift register 74HC595',
    subtitle: 'DIP-16 · SN74HC595N',
    kind: 'ic',
    meshBase: 'kc-dip-16-w7-62mm',
    pinoutFamily: 'dip16-74hc595',
    wiringFamily: 'ic-74hc595',
    purpose: 'Turns three control wires from your board into eight separate outputs for extra lights.',
    source: 'Texas Instruments — SN74HC595 8-Bit Shift Registers With 3-State Output Registers',
    supplyV: 3.3,
    drawMa: 5,
    minGpio: 3,
    needsBoard: true,
  },
  {
    id: 'kc-attiny85',
    name: 'Microchip ATtiny85',
    subtitle: 'DIP-8 · ATtiny85-20PU',
    kind: 'board',
    meshBase: 'kc-dip-8-w7-62mm',
    pinoutFamily: 'dip8-attiny85',
    wiringFamily: 'board',
    purpose: 'Tiny programmable 8-leg controller chip with 5 input/output wires and 5 V USB power.',
    source: 'Microchip Technology — ATtiny25/V / ATtiny45/V / ATtiny85/V 8-bit AVR Microcontroller',
    supplyV: 5,
    drawMa: 10,
    worksAlone: true,
    isBoard: true,
  },
  {
    id: 'kc-l293d',
    name: 'Motor driver L293D',
    subtitle: 'DIP-16 · L293D',
    kind: 'driver',
    meshBase: 'kc-dip-16-w7-62mm',
    pinoutFamily: 'dip16-l293d',
    wiringFamily: 'driver-hbridge',
    purpose: 'Runs small DC motors forward and backward safely from two board wires.',
    source: 'Texas Instruments — L293x Quadruple Half-H Drivers',
    supplyV: 5,
    drawMa: 60,
    minGpio: 2,
    needsBoard: true,
  },
  {
    id: 'kc-uln2003',
    name: 'Driver chip ULN2003',
    subtitle: 'DIP-16 · ULN2003AN',
    kind: 'ic',
    meshBase: 'kc-dip-16-w7-62mm',
    pinoutFamily: 'dip16-uln2003',
    wiringFamily: 'ic-uln2003',
    purpose: 'Drives heavier loads like stepper motors or relays from up to seven board wires.',
    source: 'Texas Instruments — ULN2003A High-Voltage High-Current Darlington Transistor Arrays',
    supplyV: 5,
    drawMa: 20,
    minGpio: 4,
    needsBoard: true,
  },
];

export const NAMED_PART_BY_ID: Readonly<Record<string, NamedPartSpec>> = Object.fromEntries(
  NAMED_PART_SPECS.map(spec => [spec.id, spec]),
);

/** Named parts offered when someone views a generic blank body in the Parts shelf. */
export type PackageChoiceGroup = {
  question: string;
  choices: readonly string[];
};

const TO220_CHOICES: PackageChoiceGroup = {
  question: 'Which one do you have? Pick the real part printed on the front:',
  choices: ['kc-7805', 'kc-lm317', 'kc-irlz44n', 'kc-irf520', 'kc-tip120', 'kc-tip31'],
};

const TO92_CHOICES: PackageChoiceGroup = {
  question: 'Which one do you have? Pick the real part printed on the flat face:',
  choices: [
    'kc-2n2222', 'kc-2n3904', 'kc-2n3906', 'kc-bc547', 'kc-bc557', 'kc-s8050', 'kc-s8550',
    'kc-2n7000', 'kc-bs170', 'kc-78l05', 'kc-lm35', 'kc-tmp36', 'kc-ds18b20', 'kc-tl431',
  ],
};

const DIP8_CHOICES: PackageChoiceGroup = {
  question: 'Which 8-leg chip do you have?',
  choices: ['ne555', 'kc-lm358', 'kc-lm393', 'kc-attiny85'],
};

const DIP16_CHOICES: PackageChoiceGroup = {
  question: 'Which 16-leg chip do you have?',
  choices: ['kc-74hc595', 'kc-cd4017', 'kc-l293d', 'kc-uln2003'],
};

const LED3_CHOICES: PackageChoiceGroup = {
  question: 'Which light do you have? Pick a single-colour LED or the 4-leg RGB LED:',
  choices: ['kc-led-d5-0mm', 'kc-led-d5-0mm-green', 'kc-led-d5-0mm-blue', 'kc-led-d5-0mm-rgb'],
};

export function packageChoicesFor(id: string): PackageChoiceGroup | undefined {
  if (/^kc-to-220/.test(id)) return TO220_CHOICES;
  if (/^kc-to-92/.test(id) || id === 'npn') return TO92_CHOICES;
  if (/^kc-dip-8-/.test(id)) return DIP8_CHOICES;
  if (/^kc-dip-16-/.test(id)) return DIP16_CHOICES;
  if (id === 'kc-led-d3-0mm-3' || id === 'kc-led-d5-0mm-3') return LED3_CHOICES;
  return undefined;
}

/** Generic bare pin headers & pin sockets that have no fixed electrical job on their own. */
export function isGenericPinHeader(id: string): boolean {
  return /^kc-(1x|2x)\d+-p2-54mm-/.test(id);
}
