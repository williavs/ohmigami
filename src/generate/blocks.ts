import type {
  BlockId,
  BlockOption,
  BlockPart,
  BlockNet,
  BlockWish,
  BoardKnobWish,
  BuiltBlock,
  ButtonLedWish,
  LedBlockWish,
  LedCalculation,
  LedColour,
  Ne555BlinkerWish,
  PicoButtonLedsWish,
  PicoBuzzerWish,
  PicoKnobDimmerWish,
  PicoLedsWish,
  PicoOledWish,
  PicoScreenWish,
  PowerSwitchWish,
  ServoGateWish,
  SupplyOption,
  UsbLimiterWish,
} from './types.ts';
import {
  CMOS_555_OUTPUT_DROP_V,
  LED_FORWARD_VOLTAGE,
  NE555_OUTPUT_DROP_V,
  calculate555Timing,
  calculateLedResistor,
  formatCapacitanceUf,
  formatResistance,
} from './values.ts';

const PICO_LED_GPIOS = ['GP16', 'GP17', 'GP18', 'GP19', 'GP20'] as const;
const PICO_DIMMER_GPIOS = ['GP16', 'GP17', 'GP18', 'GP19'] as const;
const LED_WIRE_COLORS: Readonly<Record<LedColour, string>> = {
  red: 'red',
  orange: 'orange',
  yellow: 'yellow',
  green: 'green',
  blue: 'blue',
  white: 'orange',
};

export const BLOCK_DEFINITIONS: readonly BlockOption[] = [
  {
    id: 'ne555-blinker',
    name: 'NE555 blinker',
    description: 'A small timer chip that blinks one to four LEDs at the speed you choose.',
    requiredPartTypes: ['ne555', 'resistor', 'ecap', 'led', 'power'],
    supportedSupplies: ['usb-5v', 'usb-5v-limited', '18650-protected-5v', '18650-bare', 'coin-3v', 'aa-2x-3v', '9v'],
    supportsLedColour: true,
    ledCountRange: { min: 1, max: 4 },
    supportsSpeed: true,
  },
  {
    id: 'led',
    name: 'LED with resistor',
    description: 'One to eight LEDs, each with its own series current-limiting resistor.',
    requiredPartTypes: ['resistor', 'led', 'power'],
    supportedSupplies: ['3v3', 'usb-5v', 'usb-5v-limited', '18650-protected-5v', '18650-bare', 'coin-3v', 'aa-2x-3v', '9v'],
    supportsLedColour: true,
    ledCountRange: { min: 1, max: 8 },
    supportsSpeed: false,
  },
  {
    id: 'button-led',
    name: 'Push button with LED',
    description: 'A 6 mm tactile push button that lights one to four LEDs with no chip.',
    requiredPartTypes: ['kc-sw-push-6mm', 'resistor', 'led', 'power'],
    supportedSupplies: ['3v3', 'usb-5v', 'usb-5v-limited', '18650-protected-5v', '18650-bare', 'coin-3v', 'aa-2x-3v', '9v'],
    supportsLedColour: true,
    ledCountRange: { min: 1, max: 4 },
    supportsSpeed: false,
  },
  {
    id: 'power-switch',
    name: 'On/off slide switch',
    description: 'A 2.54 mm SPDT slide switch in the plus line to turn any piece on or off.',
    requiredPartTypes: ['sf-sw-slide-spdt'],
    supportedSupplies: ['3v3', 'usb-5v', 'usb-5v-limited', '18650-protected-5v', '18650-bare', 'coin-3v', 'aa-2x-3v', '9v'],
    supportsLedColour: false,
    supportsSpeed: false,
  },
  {
    id: 'usb-5v-limiter',
    name: 'USB 5 V in with a limiter',
    description: 'Adafruit 4090 USB-C socket feeding a Littelfuse TR5 500 mA fuse holder before the bare 5 V wire.',
    requiredPartTypes: ['af-4090-usbc-breakout', 'kc-fuseholder-tr5-littel'],
    supportedSupplies: ['usb-5v', 'usb-5v-limited'],
    supportsLedColour: false,
    supportsSpeed: false,
  },
  {
    id: 'pico-leds',
    name: 'Pico with LEDs',
    description: 'Raspberry Pi Pico driving one to five LEDs on GPIO pins with series resistors.',
    requiredPartTypes: ['pico', 'resistor', 'led'],
    supportedSupplies: ['usb-5v', 'usb-5v-limited', '18650-protected-5v', '18650-bare', 'aa-2x-3v', '3v3'],
    supportsLedColour: true,
    ledCountRange: { min: 1, max: PICO_LED_GPIOS.length },
    supportsSpeed: false,
  },
  {
    id: 'pico-button-leds',
    name: 'Pico with button and LEDs',
    description: 'Raspberry Pi Pico with a 6 mm push button on GP15 and one to five LEDs on GP16..GP20.',
    requiredPartTypes: ['pico', 'kc-sw-push-6mm', 'resistor', 'led'],
    supportedSupplies: ['usb-5v', 'usb-5v-limited', '18650-protected-5v', '18650-bare', 'aa-2x-3v', '3v3'],
    supportsLedColour: true,
    ledCountRange: { min: 1, max: PICO_LED_GPIOS.length },
    supportsSpeed: false,
  },
  {
    id: 'pico-buzzer',
    name: 'Pico with passive buzzer',
    description: 'Raspberry Pi Pico driving a 12 mm passive buzzer on GP15 through a 330 ohm series resistor.',
    requiredPartTypes: ['pico', 'resistor', 'kc-12x9-5rm7-6'],
    supportedSupplies: ['usb-5v', 'usb-5v-limited', '18650-protected-5v', '18650-bare', 'aa-2x-3v', '3v3'],
    supportsLedColour: false,
    supportsSpeed: false,
  },
  {
    id: 'pico-oled',
    name: 'Pico with OLED display',
    description: 'Raspberry Pi Pico wired over 4-wire SPI0 to an Adafruit 938 128x64 SSD1306 OLED.',
    requiredPartTypes: ['pico', 'af-938-oled-128x64'],
    supportedSupplies: ['usb-5v', 'usb-5v-limited', '18650-protected-5v', '18650-bare', 'aa-2x-3v', '3v3'],
    supportsLedColour: false,
    supportsSpeed: false,
  },
  {
    id: 'pico-knob-dimmer',
    name: 'Pico with knob and dimming LEDs',
    description: 'Raspberry Pi Pico with an Alps EC11E rotary encoder and one to four PWM-dimming LEDs.',
    requiredPartTypes: ['pico', 'mb-rotary-ec11e', 'resistor', 'led'],
    supportedSupplies: ['usb-5v', 'usb-5v-limited', '18650-protected-5v', '18650-bare', 'aa-2x-3v', '3v3'],
    supportsLedColour: true,
    ledCountRange: { min: 1, max: PICO_DIMMER_GPIOS.length },
    supportsSpeed: false,
  },
  {
    id: 'pico-screen',
    name: 'Pico with screen',
    description: 'Raspberry Pi Pico wired over SPI to an ST7789 240x240 display.',
    requiredPartTypes: ['pico', 'st7789'],
    supportedSupplies: ['usb-5v', 'usb-5v-limited', '18650-protected-5v', '18650-bare', 'aa-2x-3v', '3v3'],
    supportsLedColour: false,
    supportsSpeed: false,
  },
  {
    id: 'board-knob',
    name: 'Board with knob and LED',
    description: 'Adafruit QT Py ESP32-C3 wired to an Alps EC11E rotary encoder and a status LED.',
    requiredPartTypes: ['af-5405-qtpy-esp32c3', 'mb-rotary-ec11e', 'kc-r-axial-din0207-l6-3m', 'kc-led-d5-0mm'],
    supportedSupplies: ['usb-5v', 'usb-5v-limited', '18650-protected-5v'],
    supportsLedColour: false,
    supportsSpeed: false,
  },
  {
    id: 'servo-gate',
    name: 'Servo gate switch with LEDs',
    description: 'Pico tips an Adafruit 1143 micro servo wire gate onto a bare brass contact to light one to three LEDs.',
    requiredPartTypes: ['pico', 'af-1143-micro-servo', 'af-4090-usbc-breakout', 'kc-r-axial-din0414-l11-9', 'kc-1x03-p2-54mm-vertical', 'kc-1x02-p2-54mm-vertical', 'resistor', 'led'],
    supportedSupplies: ['usb-5v', 'usb-5v-limited'],
    supportsLedColour: true,
    ledCountRange: { min: 1, max: 3 },
    supportsSpeed: false,
  },
];

export function getBlockDefinition(blockId: string): BlockOption | undefined {
  return BLOCK_DEFINITIONS.find(definition => definition.id === blockId);
}

type ResolvedColours = { ok: true; colours: LedColour[] } | { ok: false; error: string };

function resolveLedColours(
  blockLabel: string,
  range: { min: number; max: number },
  defaultCount: number,
  ledCount?: number,
  ledColour?: LedColour,
  ledColours?: LedColour[],
): ResolvedColours {
  const validColours = Object.keys(LED_FORWARD_VOLTAGE).join(', ');
  if (ledColours !== undefined) {
    if (!Array.isArray(ledColours) || ledColours.length < range.min || ledColours.length > range.max) {
      return {
        ok: false,
        error: `${blockLabel} needs between ${range.min} and ${range.max} LEDs.`,
      };
    }
    if (ledCount !== undefined && ledCount !== ledColours.length) {
      return {
        ok: false,
        error: `${blockLabel} got ledCount ${ledCount} but ${ledColours.length} entries in ledColours.`,
      };
    }
    for (const colour of ledColours) {
      if (!(colour in LED_FORWARD_VOLTAGE)) {
        return {
          ok: false,
          error: `Unknown LED colour "${String(colour)}". Choose one of ${validColours}.`,
        };
      }
    }
    return { ok: true, colours: [...ledColours] };
  }

  const count = ledCount ?? defaultCount;
  if (!Number.isInteger(count) || count < range.min || count > range.max) {
    return {
      ok: false,
      error: `${blockLabel} LED count must be a whole number from ${range.min} to ${range.max}.`,
    };
  }
  const colour = ledColour ?? 'red';
  if (!(colour in LED_FORWARD_VOLTAGE)) {
    return {
      ok: false,
      error: `Unknown LED colour "${String(colour)}". Choose one of ${validColours}.`,
    };
  }
  return { ok: true, colours: Array.from({ length: count }, () => colour) };
}

export type BlockBuildResult = { ok: true; block: BuiltBlock } | { ok: false; error: string };

/**
 * Block 1: NE555 astable blinker.
 * Source: test/specs/555-blink-3d.json and TI NE555 datasheet (SLFS022I, Astable Operation).
 * - Reset (pin 4) is tied to Vcc so the timer cannot spuriously reset.
 * - Control Voltage (pin 5) is left open, matching test/specs/555-blink-3d.json.
 * - NE555P supply range is 4.5 V to 16 V per TI NE555 datasheet.
 */
function buildNe555Blinker(wish: Ne555BlinkerWish, supply: SupplyOption): BlockBuildResult {
  // Low-voltage battery choices (3.7 V bare 18650, 3 V coin/AA) require a CMOS 555 (TLC555 / ICM7555, 2-15 V).
  const useCmos555 = supply.id === '18650-bare' || supply.id === 'coin-3v' || supply.id === 'aa-2x-3v';
  if (!useCmos555 && supply.voltageV < 4.5) {
    return {
      ok: false,
      error: `NE555P needs at least 4.5 V; a ${supply.voltageV} V supply is too low.`,
    };
  }
  if (supply.voltageV > (useCmos555 ? 15 : 16)) {
    return {
      ok: false,
      error: `NE555P accepts at most 16 V; a ${supply.voltageV} V supply will damage it.`,
    };
  }

  const timingResult = calculate555Timing(wish.speed ?? 'medium');
  if (!timingResult.ok) return timingResult;
  const timing = timingResult.timing;

  const colourResult = resolveLedColours(
    'NE555 blinker',
    { min: 1, max: 4 },
    1,
    wish.ledCount,
    wish.ledColour,
    wish.ledColours,
  );
  if (!colourResult.ok) return colourResult;
  const colours = colourResult.colours;

  const parts: BlockPart[] = [
    useCmos555
      ? { id: 'u1', type: 'ne555', label: 'TLC555 (CMOS 555)' }
      : { id: 'u1', type: 'ne555' },
    { id: 'r1', type: 'resistor', label: formatResistance(timing.r1Ohm) },
    { id: 'r2', type: 'resistor', label: formatResistance(timing.r2Ohm) },
    { id: 'c1', type: 'ecap', label: formatCapacitanceUf(timing.capacitanceUf) },
  ];

  const outputPins: [string, string][] = [['u1', 'Output']];
  const sharedGroundPins: [string, string][] = [
    ['c1', '-'],
    ['u1', 'Ground'],
  ];
  const nets: BlockNet[] = [
    {
      name: 'n1',
      color: 'green',
      pins: [
        ['r1', 'Pin 1'],
        ['r2', 'Pin 0'],
        ['u1', 'Discharge'],
      ],
      role: 'signal',
    },
    {
      name: 'n2',
      color: 'green',
      pins: [
        ['c1', '+'],
        ['r2', 'Pin 1'],
        ['u1', 'Threshold'],
        ['u1', 'Trigger'],
      ],
      role: 'signal',
    },
  ];

  const outputV = supply.voltageV - (useCmos555 ? CMOS_555_OUTPUT_DROP_V : NE555_OUTPUT_DROP_V);
  const targetMa = supply.id === 'coin-3v' ? 6 : 10;
  const leds: LedCalculation[] = [];
  const ledBranchNets: BlockNet[] = [];

  for (let i = 0; i < colours.length; i++) {
    const colour = colours[i];
    const calc = calculateLedResistor(outputV, colour, targetMa);
    if (!calc.ok) return calc;

    // Preserve exact part IDs from test/specs/555-blink-3d.json when there is one LED.
    const resistorId = colours.length === 1 ? 'rl' : `rl${i + 1}`;
    const ledId = `d${i + 1}`;

    parts.push({ id: resistorId, type: 'resistor', label: formatResistance(calc.resistanceOhm) });
    parts.push({ id: ledId, type: 'led', label: `LED ${colour}` });

    outputPins.push([resistorId, 'Pin 0']);
    ledBranchNets.push({
      name: `n${4 + i}`,
      color: 'orange',
      pins: [
        [ledId, 'anode'],
        [resistorId, 'Pin 1'],
      ],
      role: 'signal',
    });
    sharedGroundPins.push([ledId, 'cathode']);

    leds.push({
      ledId,
      resistorId,
      colour,
      forwardVoltageV: calc.forwardVoltageV,
      driveVoltageV: outputV,
      resistanceOhm: calc.resistanceOhm,
      currentMa: calc.currentMa,
      powerW: calc.powerW,
    });
  }

  nets.push({ name: 'n3', color: 'blue', pins: outputPins, role: 'signal' });
  nets.push(...ledBranchNets);

  // TLC555 CMOS draws ~0.5..2 mA; bipolar NE555P draws ~3..8 mA.
  const ledDrawMa = leds.reduce((sum, led) => sum + led.currentMa, 0);
  const chipQuiescentMa = useCmos555 ? 2 : supply.voltageV <= 5 ? 5 : 8;

  return {
    ok: true,
    block: {
      block: 'ne555-blinker',
      title: `NE555 blinker (${timing.actualHz.toFixed(1)} Hz)`,
      parts,
      nets,
      sharedPlusPins: [
        ['r1', 'Pin 0'],
        ['u1', 'Reset'],
        ['u1', 'Vcc Supply Voltage'],
      ],
      sharedGroundPins,
      selfPoweredOnUsb: false,
      timing,
      leds,
      knownDrawMa: ledDrawMa + chipQuiescentMa,
      unknownDrawParts: [],
    },
  };
}

/**
 * Block 2: LED(s) with individual series resistors.
 * Source: public/specs/led-array-3d.json and docs/POWER.md (one resistor per LED branch).
 */
function buildLedBlock(wish: LedBlockWish, supply: SupplyOption): BlockBuildResult {
  const colourResult = resolveLedColours(
    'LED block',
    { min: 1, max: 8 },
    1,
    wish.ledCount,
    wish.ledColour,
    wish.ledColours,
  );
  if (!colourResult.ok) return colourResult;
  const colours = colourResult.colours;

  const parts: BlockPart[] = [];
  const nets: BlockNet[] = [];
  const sharedPlusPins: [string, string][] = [];
  const sharedGroundPins: [string, string][] = [];
  const leds: LedCalculation[] = [];
  const ledTargetMa = supply.id === 'coin-3v' ? 6 : 10;

  for (let i = 0; i < colours.length; i++) {
    const colour = colours[i];
    const calc = calculateLedResistor(supply.voltageV, colour, ledTargetMa);
    if (!calc.ok) return calc;

    const resistorId = `r${i + 1}`;
    const ledId = `d${i + 1}`;
    parts.push({ id: resistorId, type: 'resistor', label: formatResistance(calc.resistanceOhm) });
    parts.push({ id: ledId, type: 'led', label: `LED ${colour}` });

    sharedPlusPins.push([resistorId, 'Pin 0']);
    nets.push({
      name: `n${i + 1}`,
      color: LED_WIRE_COLORS[colour],
      pins: [
        [ledId, 'anode'],
        [resistorId, 'Pin 1'],
      ],
      role: 'signal',
    });
    sharedGroundPins.push([ledId, 'cathode']);

    leds.push({
      ledId,
      resistorId,
      colour,
      forwardVoltageV: calc.forwardVoltageV,
      driveVoltageV: supply.voltageV,
      resistanceOhm: calc.resistanceOhm,
      currentMa: calc.currentMa,
      powerW: calc.powerW,
    });
  }

  return {
    ok: true,
    block: {
      block: 'led',
      title: colours.length === 1 ? `LED (${colours[0]})` : `${colours.length} LEDs`,
      parts,
      nets,
      sharedPlusPins,
      sharedGroundPins,
      selfPoweredOnUsb: false,
      leds,
      knownDrawMa: leds.reduce((sum, led) => sum + led.currentMa, 0),
      unknownDrawParts: [],
    },
  };
}

/**
 * Block 3: Raspberry Pi Pico driving one to five LEDs on GP16..GP20.
 * Source: public/specs/pico-triple-blink-3d.json, public/specs/pico-voice-gadget-3d.json (VSYS),
 * and Raspberry Pi Pico Datasheet (3.3 V GPIO logic, max 12 mA per pin, 50 mA total GPIO, VSYS 1.8..5.5 V).
 */
function buildPicoLeds(wish: PicoLedsWish, supply: SupplyOption): BlockBuildResult {
  if (supply.voltageV > 5.5) {
    return {
      ok: false,
      error: `Raspberry Pi Pico VSYS accepts at most 5.5 V; a ${supply.voltageV} V supply will damage it.`,
    };
  }
  if (supply.voltageV < 1.8) {
    return {
      ok: false,
      error: `Raspberry Pi Pico VSYS needs at least 1.8 V; a ${supply.voltageV} V supply is too low.`,
    };
  }

  const colourResult = resolveLedColours(
    'Pico with LEDs',
    { min: 1, max: PICO_LED_GPIOS.length },
    3,
    wish.ledCount,
    wish.ledColour,
    wish.ledColours,
  );
  if (!colourResult.ok) return colourResult;
  const colours = colourResult.colours;

  const parts: BlockPart[] = [{ id: 'mcu', type: 'pico', label: 'Pi Pico' }];
  const nets: BlockNet[] = [];
  const sharedGroundPins: [string, string][] = [['mcu', 'GND5']];
  const leds: LedCalculation[] = [];

  for (let i = 0; i < colours.length; i++) {
    const colour = colours[i];
    const gpio = PICO_LED_GPIOS[i];
    // Pico GPIO outputs 3.3 V; 8 mA target stays below the 12 mA per-pin and 50 mA total ratings.
    const calc = calculateLedResistor(3.3, colour, 8);
    if (!calc.ok) return calc;

    const resistorId = `r${i + 1}`;
    const ledId = `d${i + 1}`;
    parts.push({ id: resistorId, type: 'resistor', label: formatResistance(calc.resistanceOhm) });
    parts.push({ id: ledId, type: 'led', label: `LED ${colour}` });

    const wireColor = LED_WIRE_COLORS[colour];
    nets.push({
      name: gpio.toLowerCase(),
      color: wireColor,
      pins: [
        ['mcu', gpio],
        [resistorId, 'Pin 0'],
      ],
      role: 'signal',
      voltageV: 3.3,
    });
    nets.push({
      name: `n${i + 1}`,
      color: wireColor,
      pins: [
        [resistorId, 'Pin 1'],
        [ledId, 'anode'],
      ],
      role: 'signal',
    });
    sharedGroundPins.push([ledId, 'cathode']);

    leds.push({
      ledId,
      resistorId,
      colour,
      forwardVoltageV: calc.forwardVoltageV,
      driveVoltageV: 3.3,
      resistanceOhm: calc.resistanceOhm,
      currentMa: calc.currentMa,
      powerW: calc.powerW,
    });
  }

  return {
    ok: true,
    block: {
      block: 'pico-leds',
      title: `Pico with ${colours.length} LED${colours.length === 1 ? '' : 's'}`,
      parts,
      nets,
      sharedPlusPins: [['mcu', 'VSYS']],
      sharedGroundPins,
      selfPoweredOnUsb: true,
      leds,
      knownDrawMa: 45 + leds.reduce((sum, led) => sum + led.currentMa, 0),
      unknownDrawParts: [],
    },
  };
}

/**
 * Block 4: Raspberry Pi Pico with ST7789 240x240 SPI display.
 * Source: public/specs/pico-screen-3d.json (all display connections verbatim) and
 * public/specs/pico-voice-gadget-3d.json (VSYS for shared supply).
 */
function buildPicoScreen(_wish: PicoScreenWish, supply: SupplyOption): BlockBuildResult {
  if (supply.voltageV > 5.5) {
    return {
      ok: false,
      error: `Raspberry Pi Pico VSYS accepts at most 5.5 V; a ${supply.voltageV} V supply will damage it.`,
    };
  }
  if (supply.voltageV < 1.8) {
    return {
      ok: false,
      error: `Raspberry Pi Pico VSYS needs at least 1.8 V; a ${supply.voltageV} V supply is too low.`,
    };
  }

  return {
    ok: true,
    block: {
      block: 'pico-screen',
      title: 'Pico with ST7789 screen',
      parts: [
        { id: 'pico1', type: 'pico', label: 'Pico' },
        { id: 'lcd1', type: 'st7789', label: 'ST7789 240x240' },
      ],
      nets: [
        {
          name: '3v3',
          color: 'red',
          pins: [
            ['lcd1', 'LITE'],
            ['lcd1', 'VIN'],
            ['pico1', '3V3'],
          ],
          role: 'local-power',
          voltageV: 3.3,
        },
        { name: 'n1', color: 'green', pins: [['lcd1', 'SCK'], ['pico1', 'GP18']], role: 'signal' },
        { name: 'n2', color: 'blue', pins: [['lcd1', 'MOSI'], ['pico1', 'GP19']], role: 'signal' },
        { name: 'n3', color: 'orange', pins: [['lcd1', 'TFT_CS'], ['pico1', 'GP17']], role: 'signal' },
        { name: 'n4', color: 'violet', pins: [['lcd1', 'DC'], ['pico1', 'GP16']], role: 'signal' },
        { name: 'n5', color: 'brown', pins: [['lcd1', 'RST'], ['pico1', 'GP20']], role: 'signal' },
      ],
      sharedPlusPins: [['pico1', 'VSYS']],
      sharedGroundPins: [
        ['lcd1', 'GND'],
        ['pico1', 'GND1'],
      ],
      selfPoweredOnUsb: true,
      leds: [],
      knownDrawMa: 80,
      unknownDrawParts: [],
    },
  };
}

/**
 * Block 5: Adafruit QT Py ESP32-C3 (5405) with Alps EC11E rotary encoder + push switch.
 * Pin sources: adafruit/Adafruit-QT-Py-ESP32-C3-PCB (.brd/.sch: A0=GPIO4, A1=GPIO3, SDA=GPIO5, non-strapping)
 * and ebastler/marbastlib ROT_Alps_EC11E-Switch.kicad_mod / Alps EC11E datasheet (A/B to common C, push S1 to S2).
 * Active-low wiring using ESP32-C3 internal pull-ups on A0, A1 and SDA; C and S2 tied to shared GND.
 */
function buildBoardKnob(_wish: BoardKnobWish, supply: SupplyOption): BlockBuildResult {
  if (supply.id !== 'usb-5v' && supply.id !== 'usb-5v-limited' && supply.id !== '18650-protected-5v') {
    return {
      ok: false,
      error:
        supply.voltageV > 5.5
          ? `QT Py ESP32-C3 takes 5 V on its 5V input; a ${supply.voltageV} V supply will damage it.`
          : `QT Py ESP32-C3 takes 5 V on its 5V input; a ${supply.voltageV} V supply is not supported for this block.`,
    };
  }

  return {
    ok: true,
    block: {
      block: 'board-knob',
      title: 'QT Py ESP32-C3 with EC11E knob and LED',
      parts: [
        { id: 'esp1', type: 'af-5405-qtpy-esp32c3', label: 'QT Py ESP32-C3' },
        { id: 'enc1', type: 'mb-rotary-ec11e', label: 'EC11E encoder' },
        { id: 'r1', type: 'kc-r-axial-din0207-l6-3m', label: '150Ω' },
        { id: 'd1', type: 'kc-led-d5-0mm', label: 'LED green' },
      ],
      nets: [
        { name: 'n1', color: 'green', pins: [['enc1', 'A'], ['esp1', 'A0']], role: 'signal' },
        { name: 'n2', color: 'blue', pins: [['enc1', 'B'], ['esp1', 'A1']], role: 'signal' },
        { name: 'n3', color: 'orange', pins: [['enc1', 'S1'], ['esp1', 'SDA']], role: 'signal' },
        { name: 'n4', color: 'green', pins: [['esp1', 'A2'], ['r1', '1']], role: 'signal', voltageV: 3.3 },
        { name: 'n5', color: 'green', pins: [['r1', '2'], ['d1', 'A']], role: 'signal' },
      ],
      sharedPlusPins: [['esp1', '5V']],
      sharedGroundPins: [
        ['enc1', 'C'],
        ['enc1', 'S2'],
        ['d1', 'K'],
        ['esp1', 'GND'],
      ],
      selfPoweredOnUsb: true,
      leds: [],
      knownDrawMa: 74,
      unknownDrawParts: [],
    },
  };
}

/**
 * Block 6: Push button lighting one to four LEDs (no chip).
 * Source: KiCad 10.0.9 SW_PUSH_6mm.kicad_mod (pins 1/1b and 2/2b internally joined; pressing closes 1 to 2)
 * and Omron B3F tactile switch datasheet (50 mA max DC rating; 1..4 LEDs at <=10 mA stays <=40 mA).
 */
function buildButtonLed(wish: ButtonLedWish, supply: SupplyOption): BlockBuildResult {
  const colourResult = resolveLedColours(
    'Push button with LED',
    { min: 1, max: 4 },
    1,
    wish.ledCount,
    wish.ledColour,
    wish.ledColours,
  );
  if (!colourResult.ok) return colourResult;
  const colours = colourResult.colours;

  const parts: BlockPart[] = [{ id: 'sw1', type: 'kc-sw-push-6mm', label: 'Push button' }];
  const switchedPins: [string, string][] = [['sw1', '2']];
  const sharedGroundPins: [string, string][] = [];
  const nets: BlockNet[] = [];
  const leds: LedCalculation[] = [];
  const btnLedTargetMa = supply.id === 'coin-3v' ? 6 : 10;

  for (let i = 0; i < colours.length; i++) {
    const colour = colours[i];
    const calc = calculateLedResistor(supply.voltageV, colour, btnLedTargetMa);
    if (!calc.ok) return calc;

    const resistorId = `r${i + 1}`;
    const ledId = `d${i + 1}`;
    parts.push({ id: resistorId, type: 'resistor', label: formatResistance(calc.resistanceOhm) });
    parts.push({ id: ledId, type: 'led', label: `LED ${colour}` });

    switchedPins.push([resistorId, 'Pin 0']);
    nets.push({
      name: `n${i + 1}`,
      color: LED_WIRE_COLORS[colour],
      pins: [
        [resistorId, 'Pin 1'],
        [ledId, 'anode'],
      ],
      role: 'signal',
    });
    sharedGroundPins.push([ledId, 'cathode']);
    leds.push({
      ledId,
      resistorId,
      colour,
      forwardVoltageV: calc.forwardVoltageV,
      driveVoltageV: supply.voltageV,
      resistanceOhm: calc.resistanceOhm,
      currentMa: calc.currentMa,
      powerW: calc.powerW,
    });
  }

  nets.unshift({
    name: 'sw_out',
    color: 'orange',
    pins: switchedPins,
    role: 'signal',
    voltageV: supply.voltageV,
  });

  return {
    ok: true,
    block: {
      block: 'button-led',
      title: `Push button with ${colours.length} LED${colours.length === 1 ? '' : 's'}`,
      parts,
      nets,
      sharedPlusPins: [['sw1', '1']],
      sharedGroundPins,
      selfPoweredOnUsb: false,
      leds,
      knownDrawMa: leds.reduce((sum, led) => sum + led.currentMa, 0),
      unknownDrawParts: [],
    },
  };
}

/**
 * Block 7: SPDT slide switch as an on/off switch in the positive supply rail for any piece.
 * Source: SparkFun-KiCad-Libraries Slide_SPDT_PTH_11.6x4.0mm.step (2.54 mm pitch, pin 2 = common,
 * pin 1 = ON throw, pin 3 left open for OFF) and docs/POWER.md (slide switch always after any fuse).
 */
function buildPowerSwitch(_wish: PowerSwitchWish, _supply: SupplyOption): BlockBuildResult {
  return {
    ok: true,
    block: {
      block: 'power-switch',
      title: 'On/off slide switch',
      role: 'power-switch',
      parts: [{ id: 'sw_pwr', type: 'sf-sw-slide-spdt', label: 'On/off switch' }],
      nets: [],
      sharedPlusPins: [],
      sharedGroundPins: [],
      selfPoweredOnUsb: false,
      leds: [],
      knownDrawMa: 0,
      unknownDrawParts: [],
    },
  };
}

/**
 * Block 8: USB 5 V supply with a real series current limiter (TR5 fast-acting fuse holder).
 * Source: Adafruit 4090 USB-C Breakout guide (learn.adafruit.com/adafruit-usb-c-breakout-board, 5 V with
 * onboard 5.1 kOhm CC1/CC2 pulldown resistors) and Littelfuse TR5 No. 560/460 fuse holder datasheet
 * (fitted with a 500 mA fast-acting TR5 radial fuse immediately after VBUS, per docs/POWER.md).
 */
function buildUsbLimiter(_wish: UsbLimiterWish, supply: SupplyOption): BlockBuildResult {
  if (supply.voltageV !== 5.0) {
    return {
      ok: false,
      error: `USB 5 V limiter delivers 5 V; it cannot be combined with a ${supply.voltageV} V supply.`,
    };
  }
  return {
    ok: true,
    block: {
      block: 'usb-5v-limiter',
      title: 'USB 5 V in with limiter',
      role: 'usb-limiter',
      parts: [
        { id: 'usb1', type: 'af-4090-usbc-breakout', label: 'USB-C 5V in' },
        { id: 'fuse1', type: 'kc-fuseholder-tr5-littel', label: '500mA TR5 fuse' },
      ],
      nets: [],
      sharedPlusPins: [],
      sharedGroundPins: [],
      selfPoweredOnUsb: false,
      leds: [],
      knownDrawMa: 0,
      unknownDrawParts: [],
    },
  };
}

/**
 * Block 9: Raspberry Pi Pico with a push button and one to five LEDs.
 * Source: Raspberry Pi Pico Datasheet (Section 2.1 Pinout) and Raspberry Pi Pico Python SDK
 * (active-low push button with internal Pin.PULL_UP on GP15 to GND; LEDs with series resistors on GP16..GP20,
 * matching public/specs/pico-triple-blink-3d.json).
 */
function buildPicoButtonLeds(wish: PicoButtonLedsWish, supply: SupplyOption): BlockBuildResult {
  if (supply.voltageV > 5.5) {
    return {
      ok: false,
      error: `Raspberry Pi Pico VSYS accepts at most 5.5 V; a ${supply.voltageV} V supply will damage it.`,
    };
  }
  if (supply.voltageV < 1.8) {
    return {
      ok: false,
      error: `Raspberry Pi Pico VSYS needs at least 1.8 V; a ${supply.voltageV} V supply is too low.`,
    };
  }

  const colourResult = resolveLedColours(
    'Pico with button and LEDs',
    { min: 1, max: PICO_LED_GPIOS.length },
    3,
    wish.ledCount,
    wish.ledColour,
    wish.ledColours,
  );
  if (!colourResult.ok) return colourResult;
  const colours = colourResult.colours;

  const parts: BlockPart[] = [
    { id: 'mcu', type: 'pico', label: 'Pi Pico' },
    { id: 'sw1', type: 'kc-sw-push-6mm', label: 'Push button' },
  ];
  const nets: BlockNet[] = [
    {
      name: 'gp15',
      color: 'violet',
      pins: [
        ['mcu', 'GP15'],
        ['sw1', '1'],
      ],
      role: 'signal',
      voltageV: 3.3,
    },
  ];
  const sharedGroundPins: [string, string][] = [
    ['mcu', 'GND5'],
    ['sw1', '2'],
  ];
  const leds: LedCalculation[] = [];

  for (let i = 0; i < colours.length; i++) {
    const colour = colours[i];
    const gpio = PICO_LED_GPIOS[i];
    const calc = calculateLedResistor(3.3, colour, 8);
    if (!calc.ok) return calc;

    const resistorId = `r${i + 1}`;
    const ledId = `d${i + 1}`;
    parts.push({ id: resistorId, type: 'resistor', label: formatResistance(calc.resistanceOhm) });
    parts.push({ id: ledId, type: 'led', label: `LED ${colour}` });

    const wireColor = LED_WIRE_COLORS[colour];
    nets.push({
      name: gpio.toLowerCase(),
      color: wireColor,
      pins: [
        ['mcu', gpio],
        [resistorId, 'Pin 0'],
      ],
      role: 'signal',
      voltageV: 3.3,
    });
    nets.push({
      name: `n${i + 1}`,
      color: wireColor,
      pins: [
        [resistorId, 'Pin 1'],
        [ledId, 'anode'],
      ],
      role: 'signal',
    });
    sharedGroundPins.push([ledId, 'cathode']);
    leds.push({
      ledId,
      resistorId,
      colour,
      forwardVoltageV: calc.forwardVoltageV,
      driveVoltageV: 3.3,
      resistanceOhm: calc.resistanceOhm,
      currentMa: calc.currentMa,
      powerW: calc.powerW,
    });
  }

  return {
    ok: true,
    block: {
      block: 'pico-button-leds',
      title: `Pico with button and ${colours.length} LED${colours.length === 1 ? '' : 's'}`,
      parts,
      nets,
      sharedPlusPins: [['mcu', 'VSYS']],
      sharedGroundPins,
      selfPoweredOnUsb: true,
      leds,
      knownDrawMa: 45 + leds.reduce((sum, led) => sum + led.currentMa, 0),
      unknownDrawParts: [],
    },
  };
}

/**
 * Block 10: Raspberry Pi Pico driving a 12 mm passive buzzer with PWM.
 * Source: Raspberry Pi RP2040 Datasheet (Section 4.5.2 PWM, Section 5.5.3.1 max 12 mA per GPIO pin)
 * and KiCad Buzzer_12x9.5RM7.6 (12 mm passive magnetic buzzer, 7.6 mm pitch).
 * The 330 ohm series resistor caps peak GPIO current at 3.3 V / 330 ohm = 10 mA (< 12 mA rating).
 */
function buildPicoBuzzer(_wish: PicoBuzzerWish, supply: SupplyOption): BlockBuildResult {
  if (supply.voltageV > 5.5) {
    return {
      ok: false,
      error: `Raspberry Pi Pico VSYS accepts at most 5.5 V; a ${supply.voltageV} V supply will damage it.`,
    };
  }
  if (supply.voltageV < 1.8) {
    return {
      ok: false,
      error: `Raspberry Pi Pico VSYS needs at least 1.8 V; a ${supply.voltageV} V supply is too low.`,
    };
  }

  return {
    ok: true,
    block: {
      block: 'pico-buzzer',
      title: 'Pico with passive buzzer',
      parts: [
        { id: 'mcu', type: 'pico', label: 'Pi Pico' },
        { id: 'r1', type: 'resistor', label: '330Ω' },
        { id: 'bz1', type: 'kc-12x9-5rm7-6', label: 'Passive buzzer' },
      ],
      nets: [
        {
          name: 'gp15',
          color: 'blue',
          pins: [
            ['mcu', 'GP15'],
            ['r1', 'Pin 0'],
          ],
          role: 'signal',
          voltageV: 3.3,
        },
        {
          name: 'bz_in',
          color: 'blue',
          pins: [
            ['r1', 'Pin 1'],
            ['bz1', '+'],
          ],
          role: 'signal',
        },
      ],
      sharedPlusPins: [['mcu', 'VSYS']],
      sharedGroundPins: [
        ['mcu', 'GND4'],
        ['bz1', '-'],
      ],
      selfPoweredOnUsb: true,
      leds: [],
      knownDrawMa: 57,
      unknownDrawParts: [],
    },
  };
}

/**
 * Block 11: Raspberry Pi Pico with Adafruit 938 1.3" 128x64 SSD1306 OLED over 4-wire SPI0.
 * Source: Adafruit 938 Monochrome OLED Breakouts guide (learn.adafruit.com/monochrome-oled-breakouts/wiring-128x64-oleds,
 * default 4-wire SPI mode: DATA=MOSI, CLK=SCK, CS, DC, RST, VIN=3.3V, GND) and Raspberry Pi Pico Datasheet SPI0 pins
 * (GP16=DC, GP17=CS, GP18=SCK, GP19=MOSI, GP20=RST, matching public/specs/pico-screen-3d.json).
 */
function buildPicoOled(_wish: PicoOledWish, supply: SupplyOption): BlockBuildResult {
  if (supply.voltageV > 5.5) {
    return {
      ok: false,
      error: `Raspberry Pi Pico VSYS accepts at most 5.5 V; a ${supply.voltageV} V supply will damage it.`,
    };
  }
  if (supply.voltageV < 1.8) {
    return {
      ok: false,
      error: `Raspberry Pi Pico VSYS needs at least 1.8 V; a ${supply.voltageV} V supply is too low.`,
    };
  }

  return {
    ok: true,
    block: {
      block: 'pico-oled',
      title: 'Pico with SSD1306 OLED',
      parts: [
        { id: 'pico1', type: 'pico', label: 'Pi Pico' },
        { id: 'oled1', type: 'af-938-oled-128x64', label: 'SSD1306 128x64 OLED' },
      ],
      nets: [
        {
          name: '3v3',
          color: 'red',
          pins: [
            ['oled1', 'VIN'],
            ['pico1', '3V3'],
          ],
          role: 'local-power',
          voltageV: 3.3,
        },
        { name: 'n1', color: 'green', pins: [['oled1', 'CLK'], ['pico1', 'GP18']], role: 'signal' },
        { name: 'n2', color: 'blue', pins: [['oled1', 'DATA'], ['pico1', 'GP19']], role: 'signal' },
        { name: 'n3', color: 'orange', pins: [['oled1', 'CS'], ['pico1', 'GP17']], role: 'signal' },
        { name: 'n4', color: 'violet', pins: [['oled1', 'DC'], ['pico1', 'GP16']], role: 'signal' },
        { name: 'n5', color: 'brown', pins: [['oled1', 'RST'], ['pico1', 'GP20']], role: 'signal' },
      ],
      sharedPlusPins: [['pico1', 'VSYS']],
      sharedGroundPins: [
        ['oled1', 'GND'],
        ['pico1', 'GND1'],
      ],
      selfPoweredOnUsb: true,
      leds: [],
      knownDrawMa: 63,
      unknownDrawParts: [],
    },
  };
}

/**
 * Block 12: Raspberry Pi Pico with Alps EC11E rotary encoder and one to four PWM-dimming LEDs.
 * Source: Raspberry Pi RP2040 Datasheet (Section 2.1 GPIO, Section 4.5.2 hardware PWM on all GPIOs)
 * and Alps EC11E datasheet / ebastler/marbastlib ROT_Alps_EC11E-Switch.kicad_mod (A/B to common C,
 * push switch S1 to S2, active-low with Pico internal Pin.PULL_UP).
 */
function buildPicoKnobDimmer(wish: PicoKnobDimmerWish, supply: SupplyOption): BlockBuildResult {
  if (supply.voltageV > 5.5) {
    return {
      ok: false,
      error: `Raspberry Pi Pico VSYS accepts at most 5.5 V; a ${supply.voltageV} V supply will damage it.`,
    };
  }
  if (supply.voltageV < 1.8) {
    return {
      ok: false,
      error: `Raspberry Pi Pico VSYS needs at least 1.8 V; a ${supply.voltageV} V supply is too low.`,
    };
  }

  const colourResult = resolveLedColours(
    'Pico with knob and dimming LEDs',
    { min: 1, max: PICO_DIMMER_GPIOS.length },
    3,
    wish.ledCount,
    wish.ledColour,
    wish.ledColours,
  );
  if (!colourResult.ok) return colourResult;
  const colours = colourResult.colours;

  const parts: BlockPart[] = [
    { id: 'mcu', type: 'pico', label: 'Pi Pico' },
    { id: 'enc1', type: 'mb-rotary-ec11e', label: 'EC11E knob' },
  ];
  const nets: BlockNet[] = [
    { name: 'enc_a', color: 'green', pins: [['enc1', 'A'], ['mcu', 'GP13']], role: 'signal', voltageV: 3.3 },
    { name: 'enc_b', color: 'blue', pins: [['enc1', 'B'], ['mcu', 'GP14']], role: 'signal', voltageV: 3.3 },
    { name: 'enc_sw', color: 'violet', pins: [['enc1', 'S1'], ['mcu', 'GP15']], role: 'signal', voltageV: 3.3 },
  ];
  const sharedGroundPins: [string, string][] = [
    ['mcu', 'GND5'],
    ['enc1', 'C'],
    ['enc1', 'S2'],
  ];
  const leds: LedCalculation[] = [];

  for (let i = 0; i < colours.length; i++) {
    const colour = colours[i];
    const gpio = PICO_DIMMER_GPIOS[i];
    const calc = calculateLedResistor(3.3, colour, 8);
    if (!calc.ok) return calc;

    const resistorId = `r${i + 1}`;
    const ledId = `d${i + 1}`;
    parts.push({ id: resistorId, type: 'resistor', label: formatResistance(calc.resistanceOhm) });
    parts.push({ id: ledId, type: 'led', label: `LED ${colour}` });

    const wireColor = LED_WIRE_COLORS[colour];
    nets.push({
      name: gpio.toLowerCase(),
      color: wireColor,
      pins: [
        ['mcu', gpio],
        [resistorId, 'Pin 0'],
      ],
      role: 'signal',
      voltageV: 3.3,
    });
    nets.push({
      name: `n${i + 1}`,
      color: wireColor,
      pins: [
        [resistorId, 'Pin 1'],
        [ledId, 'anode'],
      ],
      role: 'signal',
    });
    sharedGroundPins.push([ledId, 'cathode']);
    leds.push({
      ledId,
      resistorId,
      colour,
      forwardVoltageV: calc.forwardVoltageV,
      driveVoltageV: 3.3,
      resistanceOhm: calc.resistanceOhm,
      currentMa: calc.currentMa,
      powerW: calc.powerW,
    });
  }

  return {
    ok: true,
    block: {
      block: 'pico-knob-dimmer',
      title: `Pico with knob and ${colours.length} dimming LED${colours.length === 1 ? '' : 's'}`,
      parts,
      nets,
      sharedPlusPins: [['mcu', 'VSYS']],
      sharedGroundPins,
      selfPoweredOnUsb: true,
      leds,
      knownDrawMa: 46 + leds.reduce((sum, led) => sum + led.currentMa, 0),
      unknownDrawParts: [],
    },
  };
}

export function buildBlock(wish: BlockWish, supply: SupplyOption): BlockBuildResult {
  switch (wish.block) {
    case 'ne555-blinker':
      return buildNe555Blinker(wish, supply);
    case 'led':
      return buildLedBlock(wish, supply);
    case 'button-led':
      return buildButtonLed(wish, supply);
    case 'power-switch':
      return buildPowerSwitch(wish, supply);
    case 'usb-5v-limiter':
      return buildUsbLimiter(wish, supply);
    case 'pico-leds':
      return buildPicoLeds(wish, supply);
    case 'pico-button-leds':
      return buildPicoButtonLeds(wish, supply);
    case 'pico-buzzer':
      return buildPicoBuzzer(wish, supply);
    case 'pico-oled':
      return buildPicoOled(wish, supply);
    case 'pico-knob-dimmer':
      return buildPicoKnobDimmer(wish, supply);
    case 'pico-screen':
      return buildPicoScreen(wish, supply);
    case 'board-knob':
      return buildBoardKnob(wish, supply);
    case 'servo-gate': {
      if (supply.id !== 'usb-5v' && supply.id !== 'usb-5v-limited') {
        return {
          ok: false,
          error: `Servo gate needs 5 V USB-C power (>= 1.0 A for 700 mA servo peak stall current); ${supply.label} (${supply.voltageV} V) is outside the 4.8-6.0 V servo rating.`,
        };
      }
      const resolved = resolveLedColours('Servo gate', { min: 1, max: 3 }, 2, wish.ledCount, wish.ledColour, wish.ledColours);
      if (!resolved.ok) return resolved;
      return {
        ok: true,
        block: {
          block: 'servo-gate',
          title: `Pico Servo Gate (${resolved.colours.length} LED${resolved.colours.length === 1 ? '' : 's'})`,
          parts: [],
          nets: [],
          sharedPlusPins: [],
          sharedGroundPins: [],
          selfPoweredOnUsb: true,
          leds: [],
          knownDrawMa: 180,
          unknownDrawParts: [],
        },
      };
    }
    default: {
      const unknown = (wish as { block?: unknown }).block;
      return { ok: false, error: `Unknown circuit block "${String(unknown)}".` };
    }
  }
}

export function blockRequiredPartTypes(blockId: BlockId, needsExternalPower: boolean, useUsbLimiter = false): string[] {
  const def = getBlockDefinition(blockId);
  if (!def) return [];
  const required = [...def.requiredPartTypes];
  if (useUsbLimiter) {
    for (const partType of ['af-4090-usbc-breakout', 'kc-fuseholder-tr5-littel']) {
      if (!required.includes(partType)) required.push(partType);
    }
  } else if (needsExternalPower && !required.includes('power')) {
    required.push('power');
  }
  return required;
}
