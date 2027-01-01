// Generator recipes for every fun, complete still circuit in the Still circuits menu.
// Every circuit is generated here via joinBlocks() from real library/core models — never hand-wired.
// Default supply for every still circuit: one protected 18650 cell with an on/off slide switch.
import type { SurroundingsName } from '../surroundings.ts';
import type { Parts, RouterStyle } from '../types.ts';
import { joinBlocks } from './join.ts';
import type { BlockNet, BlockPart, BuiltBlock, GenerateResult, LedColour, SupplyId, SupplyOption } from './types.ts';
import {
  CMOS_555_OUTPUT_DROP_V,
  NE555_OUTPUT_DROP_V,
  SUPPLIES,
  calculateLedResistor,
  formatResistance,
} from './values.ts';

export type StillRecipeSlug =
  | 'light-theremin-3d'
  | 'reaction-game-3d'
  | 'electronic-dice-3d'
  | 'mood-lamp-3d'
  | 'blowout-candle-3d'
  | 'running-lights-3d'
  | 'morse-key-3d'
  | 'night-light-3d'
  | 'heartbeat-3d'
  | 'desk-thermometer-3d'
  | 'music-box-3d'
  | 'pixel-art-lamp-3d'
  | 'pico-triple-blink-3d'
  | '18650-lantern-3d';

export type StillCircuitRecipe = {
  slug: StillRecipeSlug;
  /** Plain name of at most 20 characters shown in the menu and welcome gallery. */
  menuLabel: string;
  title: string;
  /** One plain sentence shown on the welcome card and in Details. */
  oneLine: string;
  defaultSupply: SupplyId;
  galleryStyle: RouterStyle;
  galleryRoom: SurroundingsName;
  build: (supplyId: SupplyId, parts?: Parts) => GenerateResult;
};

const isCmos555Supply = (supply: SupplyOption): boolean =>
  supply.id === '18650-bare' || supply.id === 'coin-3v' || supply.id === 'aa-2x-3v';

function check555Supply(supply: SupplyOption): string | null {
  const cmos = isCmos555Supply(supply);
  if (!cmos && supply.voltageV < 4.5) {
    return `NE555P needs at least 4.5 V; use a CMOS TLC555 on ${supply.voltageV} V or pick a 5 V supply.`;
  }
  if (supply.voltageV > (cmos ? 15 : 16)) {
    return `555 timer accepts at most 15 V; ${supply.voltageV} V will damage it.`;
  }
  return null;
}

function checkPicoSupply(supply: SupplyOption): string | null {
  if (supply.voltageV > 5.5) {
    return `Raspberry Pi Pico VSYS accepts at most 5.5 V; ${supply.voltageV} V will damage it.`;
  }
  if (supply.voltageV < 1.8) {
    return `Raspberry Pi Pico VSYS needs at least 1.8 V; ${supply.voltageV} V is too low.`;
  }
  return null;
}

function finishRecipe(res: GenerateResult, description: string): GenerateResult {
  if (res.ok) res.spec.description = description;
  return res;
}

// 1. Light theremin: 555 + 5 mm phototransistor + 12 mm buzzer + mute switch.
function buildLightTheremin(supplyId: SupplyId, parts?: Parts): GenerateResult {
  const supply = SUPPLIES[supplyId];
  if (!supply) return { ok: false, error: `Unknown supply "${supplyId}".` };
  const err = check555Supply(supply);
  if (err) return { ok: false, error: err };

  const cmos = isCmos555Supply(supply);
  const block: BuiltBlock = {
    block: 'ne555-blinker',
    title: 'Light theremin',
    parts: [
      { id: 'u1', type: 'ne555', ...(cmos ? { label: 'TLC555 (CMOS 555)' } : {}) },
      { id: 'r1', type: 'resistor', label: '2.2k' },
      { id: 'pt1', type: 'kc-led-d5-0mm-irblack', label: 'TEPT5600 light sensor' },
      { id: 'r_dark', type: 'resistor', label: '100k' },
      { id: 'c1', type: 'kc-c-disc-d5-0mm-w2-5mm', label: '100nF' },
      { id: 'sw_mute', type: 'sf-sw-slide-spdt', label: 'Mute switch' },
      { id: 'r_bz', type: 'resistor', label: supply.voltageV <= 3.7 ? '150Ω' : '220Ω' },
      { id: 'bz1', type: 'kc-12x9-5rm7-6', label: '12mm buzzer' },
    ],
    nets: [
      { name: 'n_dis', color: 'green', pins: [['r1', 'Pin 1'], ['pt1', 'K'], ['r_dark', 'Pin 0'], ['u1', 'Discharge']], role: 'signal' },
      { name: 'n_trig', color: 'green', pins: [['pt1', 'A'], ['r_dark', 'Pin 1'], ['c1', '1'], ['u1', 'Threshold'], ['u1', 'Trigger']], role: 'signal' },
      { name: 'n_out', color: 'blue', pins: [['u1', 'Output'], ['sw_mute', '2']], role: 'signal' },
      { name: 'n_mute', color: 'blue', pins: [['sw_mute', '1'], ['r_bz', 'Pin 0']], role: 'signal' },
      { name: 'n_bz', color: 'blue', pins: [['r_bz', 'Pin 1'], ['bz1', '+']], role: 'signal' },
    ],
    sharedPlusPins: [['r1', 'Pin 0'], ['u1', 'Reset'], ['u1', 'Vcc Supply Voltage']],
    sharedGroundPins: [['c1', '2'], ['u1', 'Ground'], ['bz1', '-']],
    selfPoweredOnUsb: false,
    leds: [],
    knownDrawMa: (cmos ? 2 : 10) + 12 + 1,
    unknownDrawParts: [],
  };
  const res = joinBlocks([block], { supply: supplyId, title: 'Light theremin', parts });
  if (res.ok && supplyId === '18650-protected-5v') {
    const posMap: Record<string, [number, number, number]> = {
      bat1: [-50.8, -29.21, 0],
      fuse_cell: [-52.07, 0, -8.2],
      chg1: [-52.07, 27.94, 0],
      ptc1: [-110.49, 11.43, -9.2],
      sw_pwr: [-111.76, -7.62, 0],
      u1: [50.8, -1.27, 0],
      r1: [12.7, -27.94, 0],
      pt1: [80.01, -39.37, 0],
      r_dark: [62.23, 41.91, 0],
      c1: [11.43, 11.43, 0],
      sw_mute: [39.37, 29.21, 0],
      r_bz: [36.83, -34.29, 0],
      bz1: [86.36, 15.24, 0],
    };
    const rotMap: Record<string, number> = { u1: 180, r1: 180, r_bz: 90 };
    for (const p of res.spec.parts) {
      if (posMap[p.id]) p.pos = posMap[p.id];
      p.rot = [0, 0, rotMap[p.id] ?? 360];
    }
    res.spec.config = { ...res.spec.config, placed: true, style: 'minimal' };
  }
  return res;
}

// 2. Reaction game: Pico + 0.91" I2C OLED + big 12 mm button + 10 mm green lamp + buzzer.
function buildReactionGame(supplyId: SupplyId, parts?: Parts): GenerateResult {
  const supply = SUPPLIES[supplyId];
  if (!supply) return { ok: false, error: `Unknown supply "${supplyId}".` };
  const err = checkPicoSupply(supply);
  if (err) return { ok: false, error: err };

  const block: BuiltBlock = {
    block: 'pico-oled',
    title: 'Reaction game',
    parts: [
      { id: 'pico1', type: 'pico', label: 'Pi Pico' },
      { id: 'oled1', type: 'af-4440-oled-0-91', label: '0.91in I2C OLED' },
      { id: 'sw1', type: 'kc-sw-push-6mm', label: 'Game button' },
      { id: 'r1', type: 'resistor', label: '150Ω' },
      { id: 'd1', type: 'kc-led-d10-0mm', label: 'LED green' },
      { id: 'r_bz', type: 'resistor', label: '330Ω' },
      { id: 'bz1', type: 'kc-12x9-5rm7-6', label: '12mm buzzer' },
    ],
    nets: [
      { name: '3v3', color: 'red', insulated: true, pins: [['oled1', 'VIN'], ['pico1', '3V3']], role: 'local-power', voltageV: 3.3 },
      { name: 'n_sda', color: 'green', pins: [['oled1', 'SDA'], ['pico1', 'GP4']], role: 'signal' },
      { name: 'n_scl', color: 'blue', pins: [['oled1', 'SCL'], ['pico1', 'GP5']], role: 'signal' },
      { name: 'n_btn', color: 'yellow', pins: [['sw1', '1'], ['pico1', 'GP15']], role: 'signal', voltageV: 3.3 },
      { name: 'n_gp16', color: 'green', pins: [['pico1', 'GP16'], ['r1', 'Pin 0']], role: 'signal', voltageV: 3.3 },
      { name: 'n_led', color: 'green', pins: [['r1', 'Pin 1'], ['d1', 'A']], role: 'signal' },
      { name: 'n_spk', color: 'blue', pins: [['pico1', 'GP14'], ['r_bz', 'Pin 0']], role: 'signal', voltageV: 3.3 },
      { name: 'n_bz', color: 'blue', pins: [['r_bz', 'Pin 1'], ['bz1', '+']], role: 'signal' },
    ],
    sharedPlusPins: [['pico1', 'VSYS']],
    sharedGroundPins: [['oled1', 'GND'], ['sw1', '2'], ['d1', 'K'], ['bz1', '-'], ['pico1', 'GND1']],
    selfPoweredOnUsb: true,
    leds: [],
    knownDrawMa: 77,
    unknownDrawParts: [],
  };
  const res = joinBlocks([block], { supply: supplyId, title: 'Reaction game', parts });
  if (res.ok && supplyId === '18650-protected-5v') {
    const posMap: Record<string, [number, number, number]> = {
      pico1: [0, 17.78, 0],
      oled1: [-30.48, 27.94, 0],
      sw1: [22.86, -5.08, 0],
      r1: [25.4, 15.24, 0],
      d1: [40.64, 17.78, 0],
      r_bz: [-22.86, 5.08, 0],
      bz1: [-38.1, 5.08, 0],
      sw_pwr: [-40.64, -22.86, 0],
      ptc1: [-25.4, -22.86, 0],
      chg1: [-2.54, -22.86, 0],
      fuse_cell: [25.4, -22.86, 0],
      bat1: [0, -55.88, 0],
    };
    for (const p of res.spec.parts) {
      if (posMap[p.id]) p.pos = posMap[p.id];
      if (p.id === 'chg1' || p.id === 'bat1') p.rot = [0, 0, 180];
      else if (p.id === 'r1' || p.id === 'r_bz') p.rot = [0, 0, 90];
      else p.rot = [0, 0, 360];
    }
    res.spec.config = { ...res.spec.config, placed: true, style: 'minimal' };
  }
  return res;
}

// 3. Electronic dice: Pico + 12 mm roll button + 7 red LEDs in a real die face (active-low on GP16..GP22).
function buildElectronicDice(supplyId: SupplyId, parts?: Parts): GenerateResult {
  const supply = SUPPLIES[supplyId];
  if (!supply) return { ok: false, error: `Unknown supply "${supplyId}".` };
  const err = checkPicoSupply(supply);
  if (err) return { ok: false, error: err };

  // Active-low 7-pip die (3V3 -> 220 ohm -> LED -> GP16..GP22): each pip gets its own resistor (~5.9 mA, <= 35 mA for face 6).
  const gpios = ['GP16', 'GP17', 'GP18', 'GP19', 'GP20', 'GP21', 'GP22'] as const;
  const blockParts: BlockPart[] = [
    { id: 'mcu', type: 'pico', label: 'Pi Pico' },
    { id: 'sw1', type: 'kc-sw-push-6mm', label: 'Roll button' },
  ];
  const v3Pins: [string, string][] = [['mcu', '3V3']];
  const blockNets: BlockNet[] = [
    { name: 'n_btn', color: 'violet', pins: [['mcu', 'GP15'], ['sw1', '1']], role: 'signal', voltageV: 3.3 },
  ];

  for (let i = 0; i < gpios.length; i++) {
    const rId = `r${i + 1}`;
    const dId = `d${i + 1}`;
    blockParts.push(
      { id: rId, type: 'resistor', label: '220Ω' },
      { id: dId, type: 'led', label: 'LED red' },
    );
    v3Pins.push([rId, 'Pin 0']);
    blockNets.push(
      { name: `n_pip${i + 1}a`, color: 'red', pins: [[rId, 'Pin 1'], [dId, 'anode']], role: 'signal' },
      { name: `n_pip${i + 1}b`, color: 'red', pins: [[dId, 'cathode'], ['mcu', gpios[i]]], role: 'signal', voltageV: 3.3 },
    );
  }
  blockNets.unshift({ name: '3v3', color: 'red', insulated: true, pins: v3Pins, role: 'local-power', voltageV: 3.3 });

  const block: BuiltBlock = {
    block: 'pico-button-leds',
    title: 'Electronic dice',
    parts: blockParts,
    nets: blockNets,
    sharedPlusPins: [['mcu', 'VSYS']],
    sharedGroundPins: [['mcu', 'GND5'], ['sw1', '2']],
    selfPoweredOnUsb: true,
    leds: [],
    knownDrawMa: 86,
    unknownDrawParts: [],
  };
  const res = joinBlocks([block], { supply: supplyId, title: 'Electronic dice', parts });
  if (res.ok && supplyId === '18650-protected-5v') {
    const posMap: Record<string, [number, number, number]> = {
      mcu: [-5.08, 0, 0],
      sw1: [30.48, -5.08, 0],
      r7: [-2.54, 22.86, 0], r6: [5.08, 22.86, 0], r5: [12.7, 22.86, 0], r4: [20.32, 22.86, 0],
      r3: [27.94, 22.86, 0], r2: [35.56, 22.86, 0], r1: [43.18, 22.86, 0],
      d7: [-2.54, 33.02, 0], d6: [5.08, 33.02, 0], d5: [12.7, 33.02, 0], d4: [20.32, 33.02, 0],
      d3: [27.94, 33.02, 0], d2: [35.56, 33.02, 0], d1: [43.18, 33.02, 0],
      sw_pwr: [-40.64, -22.86, 0],
      ptc1: [-25.4, -22.86, 0],
      chg1: [-2.54, -22.86, 0],
      fuse_cell: [25.4, -22.86, 0],
      bat1: [0, -55.88, 0],
    };
    for (const p of res.spec.parts) {
      if (posMap[p.id]) p.pos = posMap[p.id];
      if (p.id === 'mcu') p.rot = [0, 0, 90];
      else if (p.id === 'chg1' || p.id === 'bat1') p.rot = [0, 0, 180];
      else if (p.id.startsWith('d')) p.rot = [0, 0, 270];
      else p.rot = [0, 0, 360];
    }
    res.spec.config = { ...res.spec.config, placed: true, style: 'minimal' };
  }
  return res;
}

// 4. RGB mood lamp: 3 symmetrical channel blocks (knob + wide-pitch NPN follower + resistor + 10 mm R/G/B lamp).
function buildMoodLamp(supplyId: SupplyId, parts?: Parts): GenerateResult {
  const supply = SUPPLIES[supplyId];
  if (!supply) return { ok: false, error: `Unknown supply "${supplyId}".` };

  const maxEmitterV = supply.voltageV - 0.7;
  const colours: readonly LedColour[] = ['red', 'green', 'blue'];
  const channelBlocks: BuiltBlock[] = [];

  for (const colour of colours) {
    const calc = calculateLedResistor(maxEmitterV, colour, 10);
    if (!calc.ok) return calc;
    channelBlocks.push({
      block: 'led',
      title: `${colour} channel`,
      parts: [
        { id: 'pot', type: 'kc-bourns-3386w-horizont', label: `10k ${colour} knob` },
        { id: 'q', type: 'kc-to-92-inline-wide', label: `2N2222 ${colour}` },
        { id: 'r', type: 'resistor', label: formatResistance(calc.resistanceOhm) },
        { id: 'd', type: 'kc-led-d10-0mm', label: `LED ${colour}` },
      ],
      nets: [
        { name: 'base', color: colour, pins: [['pot', '2'], ['q', '2']], role: 'signal' },
        { name: 'emit', color: colour, pins: [['q', '1'], ['r', 'Pin 0']], role: 'signal' },
        { name: 'led', color: colour, pins: [['r', 'Pin 1'], ['d', 'A']], role: 'signal' },
      ],
      sharedPlusPins: [['pot', '3'], ['q', '3']],
      sharedGroundPins: [['pot', '1'], ['d', 'K']],
      selfPoweredOnUsb: false,
      leds: [],
      knownDrawMa: 3 + calc.currentMa,
      unknownDrawParts: [],
    });
  }
  const res = joinBlocks(channelBlocks, { supply: supplyId, title: 'RGB mood lamp', parts });
  // Arrange the 3 RGB mixer channels into 3 symmetrical sculptural columns on default 18650 power.
  if (res.ok && supplyId === '18650-protected-5v') {
    const cols = [-15.24, 0, 15.24];
    const posMap: Record<string, [number, number, number]> = {
      sw_pwr: [-38.1, -25.4, 0],
      ptc1: [-22.86, -25.4, 0],
      chg1: [-2.54, -25.4, 0],
      fuse_cell: [25.4, -25.4, 0],
      bat1: [-2.54, -60.96, 0],
    };
    for (let i = 0; i < 3; i++) {
      const pre = `b${i + 1}_`;
      posMap[`${pre}d`] = [cols[i], 27.94, 0];
      posMap[`${pre}r`] = [cols[i], 15.24, 0];
      posMap[`${pre}q`] = [cols[i], 5.08, 0];
      posMap[`${pre}pot`] = [cols[i], -10.16, 0];
    }
    for (const p of res.spec.parts) {
      if (posMap[p.id]) p.pos = posMap[p.id];
      if (p.id === 'chg1' || p.id === 'bat1') p.rot = [0, 0, 180];
      else if (p.id.endsWith('_d')) p.rot = [0, 0, 270];
      else p.rot = [0, 0, 360];
    }
    res.spec.config = { ...res.spec.config, placed: true, style: 'minimal' };
  }
  return res;
}

// 5. Flicker candle: Pico + 3 warm PWM flame LEDs + real I2S MEMS mic blow-out + relight button.
function buildBlowoutCandle(supplyId: SupplyId, parts?: Parts): GenerateResult {
  const supply = SUPPLIES[supplyId];
  if (!supply) return { ok: false, error: `Unknown supply "${supplyId}".` };
  const err = checkPicoSupply(supply);
  if (err) return { ok: false, error: err };

  const block: BuiltBlock = {
    block: 'pico-button-leds',
    title: 'Flicker candle',
    parts: [
      { id: 'pico1', type: 'pico', label: 'Pi Pico' },
      { id: 'mic1', type: 'af-6049-i2s-mic', label: 'Blow-out mic' },
      { id: 'sw1', type: 'kc-sw-push-6mm', label: 'Relight button' },
      { id: 'r1', type: 'resistor', label: '150Ω' },
      { id: 'd1', type: 'kc-led-d10-0mm', label: 'LED yellow' },
      { id: 'r2', type: 'resistor', label: '150Ω' },
      { id: 'd2', type: 'kc-led-d8-0mm', label: 'LED orange' },
      { id: 'r3', type: 'resistor', label: '150Ω' },
      { id: 'd3', type: 'led', label: 'LED yellow' },
    ],
    nets: [
      { name: '3v3', color: 'red', insulated: true, pins: [['mic1', 'VDD'], ['pico1', '3V3']], role: 'local-power', voltageV: 3.3 },
      { name: 'n_bclk', color: 'green', pins: [['mic1', 'BCLK'], ['pico1', 'GP2']], role: 'signal' },
      { name: 'n_ws', color: 'blue', pins: [['mic1', 'WS'], ['pico1', 'GP3']], role: 'signal' },
      { name: 'n_dout', color: 'orange', pins: [['mic1', 'DOUT'], ['pico1', 'GP4']], role: 'signal' },
      { name: 'n_btn', color: 'violet', pins: [['sw1', '1'], ['pico1', 'GP15']], role: 'signal', voltageV: 3.3 },
      { name: 'n_fl1a', color: 'yellow', pins: [['pico1', 'GP16'], ['r1', 'Pin 0']], role: 'signal', voltageV: 3.3 },
      { name: 'n_fl1b', color: 'yellow', pins: [['r1', 'Pin 1'], ['d1', 'A']], role: 'signal' },
      { name: 'n_fl2a', color: 'orange', pins: [['pico1', 'GP17'], ['r2', 'Pin 0']], role: 'signal', voltageV: 3.3 },
      { name: 'n_fl2b', color: 'orange', pins: [['r2', 'Pin 1'], ['d2', 'A']], role: 'signal' },
      { name: 'n_fl3a', color: 'yellow', pins: [['pico1', 'GP18'], ['r3', 'Pin 0']], role: 'signal', voltageV: 3.3 },
      { name: 'n_fl3b', color: 'yellow', pins: [['r3', 'Pin 1'], ['d3', 'anode']], role: 'signal' },
    ],
    sharedPlusPins: [['pico1', 'VSYS']],
    sharedGroundPins: [['mic1', 'GND'], ['mic1', 'SEL'], ['sw1', '2'], ['d1', 'K'], ['d2', 'K'], ['d3', 'cathode'], ['pico1', 'GND1']],
    selfPoweredOnUsb: true,
    leds: [],
    knownDrawMa: 72,
    unknownDrawParts: [],
  };
  return joinBlocks([block], { supply: supplyId, title: 'Flicker candle', parts });
}

// 6. Running lights: 555 clock + 50k speed knob + CD4017BE decade counter (DIP-16) + 8 chasing LEDs.
function buildRunningLights(supplyId: SupplyId, parts?: Parts): GenerateResult {
  const supply = SUPPLIES[supplyId];
  if (!supply) return { ok: false, error: `Unknown supply "${supplyId}".` };
  const err = check555Supply(supply);
  if (err) return { ok: false, error: err };

  const cmos = isCmos555Supply(supply);
  const qPins = ['3', '2', '4', '7', '10', '1', '5', '6'] as const; // TI CD4017BE Q0..Q7
  const ledColours: readonly LedColour[] = ['red', 'orange', 'yellow', 'green', 'red', 'orange', 'yellow', 'green'];
  const rComOhm = supply.voltageV <= 3.7 ? '100Ω' : '220Ω';

  const blockParts: BlockPart[] = [
    { id: 'u1', type: 'ne555', ...(cmos ? { label: 'TLC555 (CMOS 555)' } : {}) },
    { id: 'r1', type: 'resistor', label: '10k' },
    { id: 'pot1', type: 'kc-bourns-3386w-horizont', label: '50k speed knob' },
    { id: 'c1', type: 'ecap', label: '10µF' },
    { id: 'u2', type: 'kc-dip-16-w7-62mm', label: 'CD4017BE counter' },
    { id: 'r_rst', type: 'resistor', label: '10k' },
    { id: 'r_com', type: 'resistor', label: rComOhm },
  ];
  const blockNets: BlockNet[] = [
    { name: 'n_dis', color: 'green', pins: [['r1', 'Pin 1'], ['pot1', '1'], ['u1', 'Discharge']], role: 'signal' },
    { name: 'n_trig', color: 'green', pins: [['pot1', '2'], ['c1', '+'], ['u1', 'Threshold'], ['u1', 'Trigger']], role: 'signal' },
    { name: 'n_clk', color: 'blue', pins: [['u1', 'Output'], ['u2', '14']], role: 'signal' },
    // Both RESET (15) and CLK INH (13) are high-impedance CMOS inputs pulled low together via 10k r_rst.
    { name: 'n_rst', color: 'violet', pins: [['u2', '13'], ['u2', '15'], ['r_rst', 'Pin 0']], role: 'signal' },
  ];
  const cathPins: [string, string][] = [['r_com', 'Pin 0']];

  for (let i = 0; i < qPins.length; i++) {
    const dId = `d${i + 1}`;
    const col = ledColours[i];
    blockParts.push({ id: dId, type: 'led', label: `LED ${col}` });
    blockNets.push({
      name: `n_q${i}`,
      color: col,
      pins: [['u2', qPins[i]], [dId, 'anode']],
      role: 'signal',
    });
    cathPins.push([dId, 'cathode']);
  }
  blockNets.push({ name: 'n_cath', color: 'orange', pins: cathPins, role: 'signal' });

  const block: BuiltBlock = {
    block: 'ne555-blinker',
    title: 'Running lights',
    parts: blockParts,
    nets: blockNets,
    sharedPlusPins: [['r1', 'Pin 0'], ['u1', 'Reset'], ['u1', 'Vcc Supply Voltage'], ['u2', '16']],
    sharedGroundPins: [['c1', '-'], ['u1', 'Ground'], ['u2', '8'], ['r_rst', 'Pin 1'], ['r_com', 'Pin 1']],
    selfPoweredOnUsb: false,
    leds: [],
    knownDrawMa: (cmos ? 2 : 10) + 5 + 1 + 8,
    unknownDrawParts: [],
  };
  const res = joinBlocks([block], { supply: supplyId, title: 'Running lights', parts });
  // On default 18650 power, arrange the 8 chasing LEDs in a compact straight front row aligned with CD4017BE pins.
  if (res.ok && supplyId === '18650-protected-5v') {
    const ledRowOrder = ['d4', 'd8', 'd7', 'd3', 'd1', 'd2', 'd6', 'd5'];
    const posMap: Record<string, [number, number, number]> = {
      r_com: [38.1, 27.94, 0],
      r_rst: [-25.4, -7.62, 0],
      u2: [0, 0, 0],
      u1: [30.48, 20.32, 0],
      r1: [43.18, 22.86, 0],
      pot1: [43.18, 7.62, 0],
      c1: [25.4, -5.08, 0],
      sw_pwr: [-38.1, -20.32, 0],
      ptc1: [-25.4, -22.86, 0],
      chg1: [-2.54, -20.32, 0],
      fuse_cell: [25.4, -20.32, 0],
      bat1: [2.54, -60.96, 0],
    };
    ledRowOrder.forEach((id, i) => {
      posMap[id] = [Math.round(((i - 3.5) * 7.62) / 2.54) * 2.54, 33.02, 0];
    });
    for (const p of res.spec.parts) {
      if (posMap[p.id]) p.pos = posMap[p.id];
      if (p.id.startsWith('d') || p.id === 'u2') p.rot = [0, 0, 270];
      else if (p.id === 'chg1' || p.id === 'bat1') p.rot = [0, 0, 180];
      else if (p.id === 'pot1') p.rot = [0, 0, 270];
      else if (p.id === 'c1' || p.id === 'u1' || p.id === 'ptc1') p.rot = [0, 0, 90];
      else p.rot = [0, 0, 360];
    }
    res.spec.config = { ...res.spec.config, placed: true, style: 'minimal' };
  }
  return res;
}

// 7. Brass Morse key: springy brass wire paddle between hinge/anvil posts gating a 680 Hz 555 tone + 8 mm amber lamp.
function buildMorseKey(supplyId: SupplyId, parts?: Parts): GenerateResult {
  const supply = SUPPLIES[supplyId];
  if (!supply) return { ok: false, error: `Unknown supply "${supplyId}".` };
  const err = check555Supply(supply);
  if (err) return { ok: false, error: err };

  const cmos = isCmos555Supply(supply);
  const rLed = calculateLedResistor(supply.voltageV, 'orange', 10);
  if (!rLed.ok) return rLed;

  const block: BuiltBlock = {
    block: 'ne555-blinker',
    title: 'Brass Morse key',
    parts: [
      { id: 'key1', type: 'kc-phoenix-mkds-1-5-2-5', label: 'Morse key contact pair' },
      { id: 'r_pd', type: 'resistor', label: '10k' },
      { id: 'u1', type: 'ne555', ...(cmos ? { label: 'TLC555 (CMOS 555)' } : {}) },
      { id: 'r1', type: 'resistor', label: '4.7k' },
      { id: 'r2', type: 'resistor', label: '8.2k' },
      { id: 'c1', type: 'kc-c-disc-d5-0mm-w2-5mm', label: '100nF' },
      { id: 'r_bz', type: 'resistor', label: supply.voltageV <= 3.7 ? '150Ω' : '220Ω' },
      { id: 'bz1', type: 'kc-12x9-5rm7-6', label: '12mm buzzer' },
      { id: 'r_led', type: 'resistor', label: formatResistance(rLed.resistanceOhm) },
      { id: 'd1', type: 'kc-led-d8-0mm', label: 'LED orange' },
    ],
    // Springy 35 mm brass paddle clamped in key1 pin 1 hovers 2 mm over brass anvil loop in key1 pin 2.
    // Tapping it closed pulls Reset high -> ~684 Hz CW tone + 8 mm amber lamp.
    nets: [
      { name: 'n_key', color: 'orange', pins: [['key1', '2'], ['u1', 'Reset'], ['r_pd', 'Pin 0'], ['r_led', 'Pin 0']], role: 'signal' },
      { name: 'n_dis', color: 'green', pins: [['r1', 'Pin 1'], ['r2', 'Pin 0'], ['u1', 'Discharge']], role: 'signal' },
      { name: 'n_trig', color: 'green', pins: [['r2', 'Pin 1'], ['c1', '1'], ['u1', 'Threshold'], ['u1', 'Trigger']], role: 'signal' },
      { name: 'n_out', color: 'blue', pins: [['u1', 'Output'], ['r_bz', 'Pin 0']], role: 'signal' },
      { name: 'n_bz', color: 'blue', pins: [['r_bz', 'Pin 1'], ['bz1', '+']], role: 'signal' },
      { name: 'n_lamp', color: 'orange', pins: [['r_led', 'Pin 1'], ['d1', 'A']], role: 'signal' },
    ],
    sharedPlusPins: [['key1', '1'], ['r1', 'Pin 0'], ['u1', 'Vcc Supply Voltage']],
    sharedGroundPins: [['r_pd', 'Pin 1'], ['c1', '2'], ['u1', 'Ground'], ['bz1', '-'], ['d1', 'K']],
    selfPoweredOnUsb: false,
    leds: [],
    knownDrawMa: (cmos ? 2 : 10) + 12 + rLed.currentMa,
    unknownDrawParts: [],
  };
  return joinBlocks([block], { supply: supplyId, title: 'Brass Morse key', parts });
}

// 8. Night light: 5 mm phototransistor + 100k dusk knob + 2x wide-pitch NPN inverter/driver + 3 warm 8 mm lamp LEDs.
function buildNightLight(supplyId: SupplyId, parts?: Parts): GenerateResult {
  const supply = SUPPLIES[supplyId];
  if (!supply) return { ok: false, error: `Unknown supply "${supplyId}".` };

  const lampDriveV = supply.voltageV - 0.2; // saturated Q2 Vce_sat ~0.2 V
  const lampColours: readonly LedColour[] = ['yellow', 'orange', 'white'];
  const blockParts: BlockPart[] = [
    { id: 'pt1', type: 'kc-led-d5-0mm-irblack', label: 'TEPT5600 light sensor' },
    { id: 'pot1', type: 'kc-bourns-3386w-horizont', label: '100k dusk knob' },
    { id: 'q1', type: 'kc-to-92-inline-wide', label: '2N2222 sensor' },
    { id: 'r_pull', type: 'resistor', label: '10k' },
    { id: 'q2', type: 'kc-to-92-inline-wide', label: '2N2222 lamp driver' },
  ];
  const blockNets: BlockNet[] = [
    { name: 'n_sense', color: 'green', pins: [['pt1', 'A'], ['pot1', '1'], ['q1', '2']], role: 'signal' },
    { name: 'n_inv', color: 'violet', pins: [['r_pull', 'Pin 1'], ['q1', '3'], ['q2', '2']], role: 'signal' },
  ];
  const plusPins: [string, string][] = [['pt1', 'K'], ['r_pull', 'Pin 0']];
  const sinkPins: [string, string][] = [['q2', '3']];
  let ledDrawMa = 0;

  for (let i = 0; i < lampColours.length; i++) {
    const col = lampColours[i];
    const calc = calculateLedResistor(lampDriveV, col, 10);
    if (!calc.ok) return calc;
    const rId = `r${i + 1}`;
    const dId = `d${i + 1}`;
    blockParts.push(
      { id: rId, type: 'resistor', label: formatResistance(calc.resistanceOhm) },
      { id: dId, type: 'kc-led-d8-0mm', label: `LED ${col}` },
    );
    plusPins.push([rId, 'Pin 0']);
    blockNets.push({ name: `n_led${i + 1}`, color: col === 'white' ? 'orange' : col, pins: [[rId, 'Pin 1'], [dId, 'A']], role: 'signal' });
    sinkPins.push([dId, 'K']);
    ledDrawMa += calc.currentMa;
  }
  blockNets.push({ name: 'n_sink', color: 'orange', pins: sinkPins, role: 'signal' });

  const block: BuiltBlock = {
    block: 'led',
    title: 'Night light',
    parts: blockParts,
    nets: blockNets,
    sharedPlusPins: plusPins,
    sharedGroundPins: [['pot1', '2'], ['q1', '1'], ['q2', '1']],
    selfPoweredOnUsb: false,
    leds: [],
    knownDrawMa: 5 + ledDrawMa,
    unknownDrawParts: [],
  };
  return joinBlocks([block], { supply: supplyId, title: 'Night light', parts });
}

// 9. Heartbeat lamp: Pico PWM breathing lub-dub red heart lamp (10 mm + 8 mm LEDs) with live BPM speed knob.
function buildHeartbeat(supplyId: SupplyId, parts?: Parts): GenerateResult {
  const supply = SUPPLIES[supplyId];
  if (!supply) return { ok: false, error: `Unknown supply "${supplyId}".` };
  const err = checkPicoSupply(supply);
  if (err) return { ok: false, error: err };

  const block: BuiltBlock = {
    block: 'pico-leds',
    title: 'Heartbeat lamp',
    parts: [
      { id: 'mcu', type: 'pico', label: 'Pi Pico' },
      { id: 'pot1', type: 'kc-bourns-3386w-horizont', label: '10k BPM knob' },
      { id: 'r1', type: 'resistor', label: '150Ω' },
      { id: 'd1', type: 'kc-led-d10-0mm', label: 'LED red' },
      { id: 'r2', type: 'resistor', label: '150Ω' },
      { id: 'd2', type: 'kc-led-d8-0mm', label: 'LED red' },
    ],
    nets: [
      { name: '3v3', color: 'red', insulated: true, pins: [['mcu', '3V3'], ['pot1', '3']], role: 'local-power', voltageV: 3.3 },
      { name: 'n_bpm', color: 'violet', pins: [['pot1', '2'], ['mcu', 'GP26']], role: 'signal', voltageV: 3.3 },
      { name: 'n_h1a', color: 'red', pins: [['mcu', 'GP16'], ['r1', 'Pin 0']], role: 'signal', voltageV: 3.3 },
      { name: 'n_h1b', color: 'red', pins: [['r1', 'Pin 1'], ['d1', 'A']], role: 'signal' },
      { name: 'n_h2a', color: 'red', pins: [['mcu', 'GP17'], ['r2', 'Pin 0']], role: 'signal', voltageV: 3.3 },
      { name: 'n_h2b', color: 'red', pins: [['r2', 'Pin 1'], ['d2', 'A']], role: 'signal' },
    ],
    sharedPlusPins: [['mcu', 'VSYS']],
    sharedGroundPins: [['pot1', '1'], ['d1', 'K'], ['d2', 'K'], ['mcu', 'GND5']],
    selfPoweredOnUsb: true,
    leds: [],
    knownDrawMa: 62,
    unknownDrawParts: [],
  };
  return joinBlocks([block], { supply: supplyId, title: 'Heartbeat lamp', parts });
}

// 10. Desk thermometer: Pico built-in ADC4 temp sensor + 0.91" I2C OLED + C/F button + 3 comfort LEDs.
function buildDeskThermometer(supplyId: SupplyId, parts?: Parts): GenerateResult {
  const supply = SUPPLIES[supplyId];
  if (!supply) return { ok: false, error: `Unknown supply "${supplyId}".` };
  const err = checkPicoSupply(supply);
  if (err) return { ok: false, error: err };

  const block: BuiltBlock = {
    block: 'pico-oled',
    title: 'Desk thermometer',
    parts: [
      { id: 'pico1', type: 'pico', label: 'Pi Pico' },
      { id: 'oled1', type: 'af-4440-oled-0-91', label: '0.91in I2C OLED' },
      { id: 'sw1', type: 'kc-sw-push-6mm', label: 'C/F button' },
      { id: 'r1', type: 'resistor', label: '150Ω' },
      { id: 'd1', type: 'led', label: 'LED yellow' },
      { id: 'r2', type: 'resistor', label: '150Ω' },
      { id: 'd2', type: 'led', label: 'LED green' },
      { id: 'r3', type: 'resistor', label: '150Ω' },
      { id: 'd3', type: 'led', label: 'LED red' },
    ],
    nets: [
      { name: '3v3', color: 'red', insulated: true, pins: [['oled1', 'VIN'], ['pico1', '3V3']], role: 'local-power', voltageV: 3.3 },
      { name: 'n_sda', color: 'green', pins: [['oled1', 'SDA'], ['pico1', 'GP4']], role: 'signal' },
      { name: 'n_scl', color: 'blue', pins: [['oled1', 'SCL'], ['pico1', 'GP5']], role: 'signal' },
      { name: 'n_btn', color: 'violet', pins: [['sw1', '1'], ['pico1', 'GP15']], role: 'signal', voltageV: 3.3 },
      { name: 'n_gp16', color: 'yellow', pins: [['pico1', 'GP16'], ['r1', 'Pin 0']], role: 'signal', voltageV: 3.3 },
      { name: 'n_led1', color: 'yellow', pins: [['r1', 'Pin 1'], ['d1', 'anode']], role: 'signal' },
      { name: 'n_gp17', color: 'green', pins: [['pico1', 'GP17'], ['r2', 'Pin 0']], role: 'signal', voltageV: 3.3 },
      { name: 'n_led2', color: 'green', pins: [['r2', 'Pin 1'], ['d2', 'anode']], role: 'signal' },
      { name: 'n_gp18', color: 'red', pins: [['pico1', 'GP18'], ['r3', 'Pin 0']], role: 'signal', voltageV: 3.3 },
      { name: 'n_led3', color: 'red', pins: [['r3', 'Pin 1'], ['d3', 'anode']], role: 'signal' },
    ],
    sharedPlusPins: [['pico1', 'VSYS']],
    sharedGroundPins: [['oled1', 'GND'], ['sw1', '2'], ['d1', 'cathode'], ['d2', 'cathode'], ['d3', 'cathode'], ['pico1', 'GND1']],
    selfPoweredOnUsb: true,
    leds: [],
    knownDrawMa: 81,
    unknownDrawParts: [],
  };
  return joinBlocks([block], { supply: supplyId, title: 'Desk thermometer', parts });
}

// 11. Brass music box: Pico + 12 mm play button + 12 mm buzzer + 3 dancing LEDs.
function buildMusicBox(supplyId: SupplyId, parts?: Parts): GenerateResult {
  const supply = SUPPLIES[supplyId];
  if (!supply) return { ok: false, error: `Unknown supply "${supplyId}".` };
  const err = checkPicoSupply(supply);
  if (err) return { ok: false, error: err };

  const colours: readonly LedColour[] = ['red', 'yellow', 'green'];
  const gpios = ['GP16', 'GP17', 'GP18'] as const;
  const blockParts: BlockPart[] = [
    { id: 'mcu', type: 'pico', label: 'Pi Pico' },
    { id: 'sw1', type: 'kc-sw-push-6mm', label: 'Play button' },
    { id: 'r_bz', type: 'resistor', label: '220Ω' },
    { id: 'bz1', type: 'kc-12x9-5rm7-6', label: '12mm buzzer' },
  ];
  const blockNets: BlockNet[] = [
    { name: 'n_btn', color: 'violet', pins: [['mcu', 'GP15'], ['sw1', '1']], role: 'signal', voltageV: 3.3 },
    { name: 'n_spk', color: 'blue', pins: [['mcu', 'GP14'], ['r_bz', 'Pin 0']], role: 'signal', voltageV: 3.3 },
    { name: 'n_bz', color: 'blue', pins: [['r_bz', 'Pin 1'], ['bz1', '+']], role: 'signal' },
  ];
  const groundPins: [string, string][] = [['mcu', 'GND5'], ['sw1', '2'], ['bz1', '-']];

  for (let i = 0; i < colours.length; i++) {
    const rId = `r${i + 1}`;
    const dId = `d${i + 1}`;
    blockParts.push(
      { id: rId, type: 'resistor', label: '220Ω' },
      { id: dId, type: 'led', label: `LED ${colours[i]}` },
    );
    blockNets.push(
      { name: `n_note${i + 1}a`, color: colours[i], pins: [['mcu', gpios[i]], [rId, 'Pin 0']], role: 'signal', voltageV: 3.3 },
      { name: `n_note${i + 1}b`, color: colours[i], pins: [[rId, 'Pin 1'], [dId, 'anode']], role: 'signal' },
    );
    groundPins.push([dId, 'cathode']);
  }

  const block: BuiltBlock = {
    block: 'pico-buzzer',
    title: 'Brass music box',
    parts: blockParts,
    nets: blockNets,
    sharedPlusPins: [['mcu', 'VSYS']],
    sharedGroundPins: groundPins,
    selfPoweredOnUsb: true,
    leds: [],
    knownDrawMa: 81,
    unknownDrawParts: [],
  };
  return joinBlocks([block], { supply: supplyId, title: 'Brass music box', parts });
}

// 12. Pixel art lamp: Pico + Adafruit 5x5 WS2812 NeoPixel RGB matrix + Alps EC11E rotary dial.
function buildPixelArtLamp(supplyId: SupplyId, parts?: Parts): GenerateResult {
  const supply = SUPPLIES[supplyId];
  if (!supply) return { ok: false, error: `Unknown supply "${supplyId}".` };
  if (supply.voltageV < 4.5 || supply.voltageV > 5.5) {
    return { ok: false, error: `5x5 NeoPixel RGB matrix needs 5 V; ${supply.label} (${supply.voltageV} V) will not run WS2812 LEDs cleanly.` };
  }

  const block: BuiltBlock = {
    block: 'pico-knob-dimmer',
    title: 'Pixel art lamp',
    parts: [
      { id: 'pico1', type: 'pico', label: 'Pi Pico' },
      { id: 'mat1', type: 'af-5646-neopixel-5x5', label: '5x5 NeoPixel matrix' },
      { id: 'r_din', type: 'resistor', label: '330Ω' },
      { id: 'enc1', type: 'mb-rotary-ec11e', label: 'Scene dial' },
    ],
    nets: [
      { name: 'n_gp16', color: 'green', pins: [['pico1', 'GP16'], ['r_din', 'Pin 0']], role: 'signal', voltageV: 3.3 },
      { name: 'n_din', color: 'green', pins: [['r_din', 'Pin 1'], ['mat1', 'DIN']], role: 'signal' },
      { name: 'n_enca', color: 'blue', pins: [['enc1', 'A'], ['pico1', 'GP13']], role: 'signal', voltageV: 3.3 },
      { name: 'n_encb', color: 'orange', pins: [['enc1', 'B'], ['pico1', 'GP14']], role: 'signal', voltageV: 3.3 },
      { name: 'n_encsw', color: 'violet', pins: [['enc1', 'S1'], ['pico1', 'GP15']], role: 'signal', voltageV: 3.3 },
    ],
    sharedPlusPins: [['pico1', 'VSYS'], ['mat1', '5V']],
    sharedGroundPins: [['pico1', 'GND5'], ['mat1', 'GND'], ['enc1', 'C'], ['enc1', 'S2']],
    selfPoweredOnUsb: false,
    leds: [],
    knownDrawMa: 166,
    unknownDrawParts: [],
  };
  return joinBlocks([block], { supply: supplyId, title: 'Pixel art lamp', parts });
}

// 13. Traffic lights (kept from old set, upgraded to default protected 18650 + slide switch).
function buildTrafficLights(supplyId: SupplyId, parts?: Parts): GenerateResult {
  const supply = SUPPLIES[supplyId];
  if (!supply) return { ok: false, error: `Unknown supply "${supplyId}".` };
  const err = checkPicoSupply(supply);
  if (err) return { ok: false, error: err };

  const colours: LedColour[] = ['red', 'yellow', 'green'];
  const gpios = ['GP16', 'GP17', 'GP18'] as const;
  const blockParts: BlockPart[] = [
    { id: 'mcu', type: 'pico', label: 'Pi Pico' },
    { id: 'sw1', type: 'kc-sw-push-6mm', label: 'Walk button' },
  ];
  const blockNets: BlockNet[] = [
    { name: 'gp15', color: 'violet', pins: [['mcu', 'GP15'], ['sw1', '1']], role: 'signal', voltageV: 3.3 },
  ];
  const groundPins: [string, string][] = [['mcu', 'GND5'], ['sw1', '2']];
  let ledDrawMa = 0;

  for (let i = 0; i < colours.length; i++) {
    const colour = colours[i];
    const calc = calculateLedResistor(3.3, colour, 8);
    if (!calc.ok) return calc;
    const rId = `r${i + 1}`;
    const dId = `d${i + 1}`;
    blockParts.push(
      { id: rId, type: 'resistor', label: formatResistance(calc.resistanceOhm) },
      { id: dId, type: 'led', label: `LED ${colour}` },
    );
    blockNets.push(
      { name: gpios[i].toLowerCase(), color: colour, pins: [['mcu', gpios[i]], [rId, 'Pin 0']], role: 'signal', voltageV: 3.3 },
      { name: `n_led${i + 1}`, color: colour, pins: [[rId, 'Pin 1'], [dId, 'anode']], role: 'signal' },
    );
    groundPins.push([dId, 'cathode']);
    ledDrawMa += calc.currentMa;
  }

  const block: BuiltBlock = {
    block: 'pico-button-leds',
    title: 'Traffic lights',
    parts: blockParts,
    nets: blockNets,
    sharedPlusPins: [['mcu', 'VSYS']],
    sharedGroundPins: groundPins,
    selfPoweredOnUsb: true,
    leds: [],
    knownDrawMa: 45 + ledDrawMa,
    unknownDrawParts: [],
  };
  return joinBlocks([block], { supply: supplyId, title: 'Traffic lights', parts });
}

// 14. Brass lantern (kept from old set, exact test/power.ts fixture).
function build18650Lantern(supplyId: SupplyId, parts?: Parts): GenerateResult {
  const supply = SUPPLIES[supplyId];
  if (!supply) return { ok: false, error: `Unknown supply "${supplyId}".` };

  const colours: LedColour[] = ['yellow', 'orange', 'white'];
  const targetMa = supply.id === 'coin-3v' ? 5 : 10;
  const blockParts: BlockPart[] = [];
  const blockNets: BlockNet[] = [];
  const plusPins: [string, string][] = [];
  const groundPins: [string, string][] = [];
  let drawMa = 0;

  for (let i = 0; i < colours.length; i++) {
    const colour = colours[i];
    const calc = calculateLedResistor(supply.voltageV, colour, targetMa);
    if (!calc.ok) return calc;
    const rId = `r${i + 1}`;
    const dId = `d${i + 1}`;
    blockParts.push(
      { id: rId, type: 'resistor', label: formatResistance(calc.resistanceOhm) },
      { id: dId, type: 'led', label: `LED ${colour}` },
    );
    plusPins.push([rId, 'Pin 0']);
    blockNets.push({
      name: `n${i + 1}`,
      color: colour === 'white' ? 'orange' : colour,
      pins: [[dId, 'anode'], [rId, 'Pin 1']],
      role: 'signal',
    });
    groundPins.push([dId, 'cathode']);
    drawMa += calc.currentMa;
  }

  const block: BuiltBlock = {
    block: 'led',
    title: 'Brass lantern',
    parts: blockParts,
    nets: blockNets,
    sharedPlusPins: plusPins,
    sharedGroundPins: groundPins,
    selfPoweredOnUsb: false,
    leds: [],
    knownDrawMa: drawMa,
    unknownDrawParts: [],
  };
  return joinBlocks([block], { supply: supplyId, title: 'Brass lantern', parts });
}

const wrap = (fn: (s: SupplyId, p?: Parts) => GenerateResult, oneLine: string) =>
  (s: SupplyId, p?: Parts) => finishRecipe(fn(s, p), oneLine);

/** Curated 14 still circuits ordered most fun first; every name <= 20 characters, 18650 + slide switch default. */
export const STILL_CIRCUIT_RECIPES: readonly StillCircuitRecipe[] = [
  {
    slug: 'light-theremin-3d',
    menuLabel: 'Light theremin',
    title: 'Light theremin',
    oneLine: 'Wave your hand over the sensor to sweep the pitch, with a mute switch.',
    defaultSupply: '18650-protected-5v',
    galleryStyle: 'minimal',
    galleryRoom: 'studio',
    build: wrap(buildLightTheremin, 'Wave your hand over the sensor to sweep the pitch, with a mute switch.'),
  },
  {
    slug: 'reaction-game-3d',
    menuLabel: 'Reaction game',
    title: 'Reaction game',
    oneLine: 'Wait for the green lamp, slap the button, and see your reaction time in ms.',
    defaultSupply: '18650-protected-5v',
    galleryStyle: 'minimal',
    galleryRoom: 'studio',
    build: wrap(buildReactionGame, 'Wait for the green lamp, slap the button, and see your reaction time in ms.'),
  },
  {
    slug: 'electronic-dice-3d',
    menuLabel: 'Electronic dice',
    title: 'Electronic dice',
    oneLine: 'Press to roll seven red LEDs in a die face until they settle on 1 to 6.',
    defaultSupply: '18650-protected-5v',
    galleryStyle: 'minimal',
    galleryRoom: 'night',
    build: wrap(buildElectronicDice, 'Press to roll seven red LEDs in a die face until they settle on 1 to 6.'),
  },
  {
    slug: 'mood-lamp-3d',
    menuLabel: 'RGB mood lamp',
    title: 'RGB mood lamp',
    oneLine: 'Turn three knobs to mix red, green, and blue light into any colour.',
    defaultSupply: '18650-protected-5v',
    galleryStyle: 'lighthouse',
    galleryRoom: 'night',
    build: wrap(buildMoodLamp, 'Turn three knobs to mix red, green, and blue light into any colour.'),
  },
  {
    slug: 'blowout-candle-3d',
    menuLabel: 'Flicker candle',
    title: 'Flicker candle',
    oneLine: 'Warm flame flickers like a real candle — blow on the mic to put it out.',
    defaultSupply: '18650-protected-5v',
    galleryStyle: 'lighthouse',
    galleryRoom: 'night',
    build: wrap(buildBlowoutCandle, 'Warm flame flickers like a real candle — blow on the mic to put it out.'),
  },
  {
    slug: 'running-lights-3d',
    menuLabel: 'Running lights',
    title: 'Running lights',
    oneLine: 'Eight LEDs chase in a loop on a 555 and CD4017 counter with a speed knob.',
    defaultSupply: '18650-protected-5v',
    galleryStyle: 'arcs',
    galleryRoom: 'night',
    build: wrap(buildRunningLights, 'Eight LEDs chase in a loop on a 555 and CD4017 counter with a speed knob.'),
  },
  {
    slug: 'morse-key-3d',
    menuLabel: 'Brass Morse key',
    title: 'Brass Morse key',
    oneLine: 'Tap the springy brass wire key to send dots and dashes in tone and amber light.',
    defaultSupply: '18650-protected-5v',
    galleryStyle: 'minimal',
    galleryRoom: 'walnut',
    build: wrap(buildMorseKey, 'Tap the springy brass wire key to send dots and dashes in tone and amber light.'),
  },
  {
    slug: 'night-light-3d',
    menuLabel: 'Night light',
    title: 'Night light',
    oneLine: 'Comes on by itself when the room gets dark, with a knob to set dusk level.',
    defaultSupply: '18650-protected-5v',
    galleryStyle: 'minimal',
    galleryRoom: 'night',
    build: wrap(buildNightLight, 'Comes on by itself when the room gets dark, with a knob to set dusk level.'),
  },
  {
    slug: 'heartbeat-3d',
    menuLabel: 'Heartbeat lamp',
    title: 'Heartbeat lamp',
    oneLine: 'A glowing red lamp that pulses in a steady lub-dub heartbeat rhythm.',
    defaultSupply: '18650-protected-5v',
    galleryStyle: 'lighthouse',
    galleryRoom: 'night',
    build: wrap(buildHeartbeat, 'A glowing red lamp that pulses in a steady lub-dub heartbeat rhythm.'),
  },
  {
    slug: 'desk-thermometer-3d',
    menuLabel: 'Desk thermometer',
    title: 'Desk thermometer',
    oneLine: 'Shows room temperature in C or F on an OLED screen (Pico sensor) with three LEDs.',
    defaultSupply: '18650-protected-5v',
    galleryStyle: 'minimal',
    galleryRoom: 'walnut',
    build: wrap(buildDeskThermometer, 'Shows room temperature in C or F on an OLED screen (Pico sensor) with three LEDs.'),
  },
  {
    slug: 'music-box-3d',
    menuLabel: 'Brass music box',
    title: 'Brass music box',
    oneLine: 'Press the button to play melodies on a piezo while three LEDs dance to the notes.',
    defaultSupply: '18650-protected-5v',
    galleryStyle: 'lighthouse',
    galleryRoom: 'night',
    build: wrap(buildMusicBox, 'Press the button to play melodies on a piezo while three LEDs dance to the notes.'),
  },
  {
    slug: 'pixel-art-lamp-3d',
    menuLabel: 'Pixel art lamp',
    title: 'Pixel art lamp',
    oneLine: 'Turn and click the rotary dial to cycle 25-pixel colour scenes on a 5x5 matrix.',
    defaultSupply: '18650-protected-5v',
    galleryStyle: 'minimal',
    galleryRoom: 'night',
    build: wrap(buildPixelArtLamp, 'Turn and click the rotary dial to cycle 25-pixel colour scenes on a 5x5 matrix.'),
  },
  {
    slug: 'pico-triple-blink-3d',
    menuLabel: 'Traffic lights',
    title: 'Traffic lights',
    oneLine: 'Red, yellow, and green lamps cycle like a street crossing with a walk button.',
    defaultSupply: '18650-protected-5v',
    galleryStyle: 'lighthouse',
    galleryRoom: 'night',
    build: wrap(buildTrafficLights, 'Red, yellow, and green lamps cycle like a street crossing with a walk button.'),
  },
  {
    slug: '18650-lantern-3d',
    menuLabel: 'Brass lantern',
    title: 'Brass lantern',
    oneLine: 'Flip the switch for a portable warm three-lamp brass lantern on one 18650 cell.',
    defaultSupply: '18650-protected-5v',
    galleryStyle: 'minimal',
    galleryRoom: 'night',
    build: wrap(build18650Lantern, 'Flip the switch for a portable warm three-lamp brass lantern on one 18650 cell.'),
  },
];

export const STILL_RECIPE_BY_SLUG: Readonly<Record<string, StillCircuitRecipe>> = Object.fromEntries(
  STILL_CIRCUIT_RECIPES.map(recipe => [recipe.slug, recipe]),
);
