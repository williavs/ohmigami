// Net voltage tracer, 3.3 V overvoltage detector, and supply-vs-load current budget (docs/POWER.md).
import type { Built, Spec } from '../types.ts';
import {
  AUDIO_TABLE,
  BATTERY_TABLE,
  BOARD_PROFILES,
  DISPLAY_TABLE,
  DRIVER_TABLE,
  MODULE_TABLE,
  POWER_MODULE_TABLE,
  SENSOR_TABLE,
} from '../wiring/tables.ts';

export type NetVoltageInfo = {
  netName: string;
  nominalVoltageV: number;
  maxVoltageV: number;
  label: string;
};

export type PowerBudgetSummary = {
  supplyLabel: string | null;
  supplyLimitMa: number | null;
  knownDrawMa: number;
  unknownDrawLabels: string[];
  netVoltages: NetVoltageInfo[];
  overvoltageErrors: string[];
  estimatedRuntimeHours: number | null;
  runtimeNote: string | null;
  summaryLine: string;
};

const FUSE_PART_LIMIT_MA: Readonly<Record<string, number>> = {
  'kc-ptc-0zre0025ff': 250,
  'kc-ptc-0zre0055ff': 550,
  'kc-fuseholder-tr5-littel': 500,
};

const KNOWN_PART_DRAW_MA: Readonly<Record<string, number>> = {
  resistor: 0,
  cerc: 0,
  ecap: 0,
  diode: 0,
  'kc-d-do-35-sod27-p7-62mm': 0,
  'kc-d-do-41-sod81-p10-16m': 0,
  'kc-r-axial-din0414-l11-9': 0,
  'sf-sw-slide-spdt': 0,
  'kc-sw-slide-ck-os102011': 0,
  'kc-sw-push-6mm': 0,
  button: 0,
  pot: 1,
  'kc-bourns-3386w-horizont': 1,
  'mb-rotary-ec11e': 1,
  led: 8,
  ne555: 10,
  'kc-dip-8-w7-62mm': 10,
  'kc-dip-16-w7-62mm': 5,
  npn: 2,
  'kc-to-92-inline': 2,
  'kc-to-220-3-vertical': 0,
  'kc-2n2222': 5,
  'kc-2n3904': 5,
  'kc-2n3906': 5,
  'kc-bc547': 5,
  'kc-bc557': 5,
  'kc-s8050': 5,
  'kc-s8550': 5,
  'kc-2n7000': 2,
  'kc-bs170': 2,
  'kc-irlz44n': 2,
  'kc-irf520': 2,
  'kc-tip120': 5,
  'kc-tip31': 5,
  'kc-7805': 5,
  'kc-78l05': 5,
  'kc-lm317': 5,
  'kc-lm35': 1,
  'kc-tmp36': 1,
  'kc-ds18b20': 2,
  'kc-tl431': 3,
  'kc-lm358': 3,
  'kc-lm393': 3,
  'kc-cd4017': 10,
  'kc-74hc595': 5,
  'kc-attiny85': 10,
  'kc-l293d': 60,
  'kc-uln2003': 20,
  'kc-max7219': 40,
  'kc-1n4148': 0,
  'kc-1n4007': 0,
  'kc-1n5819': 0,
  'kc-1n5822': 0,
  pico: 45,
  'kc-pico-2-w': 55,
  'af-5405-qtpy-esp32c3': 65,
  'af-4600-qtpy-samd21': 25,
  'af-4062-feather-nrf52': 30,
  'af-4481-itsybitsy-nrf52': 25,
  'af-5302-kb2040': 45,
  st7789: 35,
  'af-4313-tft-1-3': 35,
  'af-2090-tft-2-8': 70,
  'kc-adafruit-ssd1306': 18,
  'af-938-oled-128x64': 18,
  'af-4440-oled-0-91': 12,
  'af-5646-neopixel-5x5': 120,
  inmp441: 3,
  'af-6049-i2s-mic': 3,
  'kc-12x9-5rm7-6': 12,
  'kc-15x7-5rm7-6': 12,
  'kc-tdk-ps1240p02bt-d12-2': 10,
  'kc-indicator-pui-ai-1440': 24,
  'af-711-dc-toy-motor': 200,
  'n20-gearmotor': 80,
  'pwm-speed-board-1803bk': 10,
  'led-filament-18-5mm': 15,
  'led-filament-26mm': 15,
  'led-filament-38mm': 25,
  'led-filament-40mm': 25,
  'led-filament-54mm': 0,
  'led-filament-68mm': 25,
  'af-858-stepper-5v': 240,
  'af-1143-micro-servo': 650, // docs/POWER.md: servos count at stall current
};

const BATTERY_18650_TYPES = new Set([
  'kc-batteryholder-18650',
  'holder-18650-open',
  'cell18650',
  'cell18650-bare',
  'cell18650-tabs',
  'cell18650-tabs-blue',
  'cell18650-tabs-red',
  'cell18650-protected-tabs',
]);

const COIN_HOLDER_TYPES = new Set([
  'kc-keystone-103-1x20mm',
  'kc-keystone-104-1x23mm',
  'kc-keystone-105-1x2430',
  'kc-keystone-106-1x20mm',
  'kc-keystone-107-1x23mm',
  'kc-keystone-500',
]);

const ALKALINE_HOLDER_SPECS: Readonly<Record<string, { label: string; volts: number; maxMa: number }>> = {
  'kc-keystone-2462-2xaa': { label: '2 x AA holder (3 V)', volts: 3.0, maxMa: 500 },
  'kc-keystone-2468-2xaaa': { label: '2 x AAA holder (3 V)', volts: 3.0, maxMa: 350 },
  'kc-keystone-2479-3xaaa': { label: '3 x AAA holder (4.5 V)', volts: 4.5, maxMa: 350 },
  'kc-eagle-12bh611-gr': { label: 'AA battery holder (3 V)', volts: 3.0, maxMa: 500 },
};

const USB_BOARD_LABELS: Readonly<Record<string, string>> = {
  pico: "Pico's USB plug",
  'kc-pico-2-w': "Pico's USB plug",
  'af-5405-qtpy-esp32c3': "QT Py's USB plug",
  'af-4600-qtpy-samd21': "QT Py's USB plug",
  'af-4062-feather-nrf52': "Feather's USB plug",
  'af-4481-itsybitsy-nrf52': "ItsyBitsy's USB plug",
  'af-5302-kb2040': "KB2040's USB plug",
};
const SUPPLY_TYPES = new Set([
  'power',
  'af-4090-usbc-breakout',
  'af-2465-powerboost-1000c',
  'af-4410-microlipo-usbc',
  'af-1904-microlipo-usb',
  'charger',
  ...BATTERY_18650_TYPES,
  ...COIN_HOLDER_TYPES,
  ...Object.keys(ALKALINE_HOLDER_SPECS),
]);

/** Strict 3.3 V-only parts with no onboard 5 V LDO on their VDD/3V3 supply pin. */
const STRICT_3V3_POWER_PINS: Readonly<Record<string, readonly string[]>> = {
  inmp441: ['VDD'],
  'af-6049-i2s-mic': ['VDD'],
  st7789: ['3V3'],
  'af-4313-tft-1-3': ['3V3'],
};

const isPassThrough = (type: string): boolean =>
  type.includes('fuse') ||
  type.startsWith('kc-ptc-') ||
  type === 'sf-sw-slide-spdt' ||
  type === 'kc-sw-slide-ck-os102011';

export function computePowerBudget(spec: Spec, built: Pick<Built, 'nets'>): PowerBudgetSummary {
  const partById = new Map(spec.parts.map(p => [p.id, p]));
  const voltageByNet = new Map<string, NetVoltageInfo>();

  const setVoltage = (netName: string, nominalVoltageV: number, maxVoltageV: number, label: string) => {
    const prev = voltageByNet.get(netName);
    if (!prev || maxVoltageV > prev.maxVoltageV) {
      voltageByNet.set(netName, { netName, nominalVoltageV, maxVoltageV, label });
    }
  };

  for (const net of built.nets) {
    if (net.kind === 'gnd') setVoltage(net.name, 0, 0, '0 V (ground)');
  }

  for (const net of spec.nets) {
    for (const [partId, pin] of net.pins) {
      const part = partById.get(partId);
      if (!part) continue;
      if (/^gnd|^g$|^vss$/i.test(pin)) {
        setVoltage(net.name, 0, 0, '0 V (ground)');
      } else if (BATTERY_18650_TYPES.has(part.type) && pin === '+') {
        setVoltage(net.name, 3.7, 4.2, '3.7–4.2 V (18650 Li-ion)');
      } else if (part.type === 'cell18650' && pin !== 'GND' && pin !== '-') {
        setVoltage(net.name, 3.7, 4.2, '3.7–4.2 V (bare 18650)');
      } else if (COIN_HOLDER_TYPES.has(part.type) && pin === '+') {
        setVoltage(net.name, 3.0, 3.0, '3.0 V (CR2032 coin cell)');
      } else if (part.type in ALKALINE_HOLDER_SPECS && pin === '+') {
        const alk = ALKALINE_HOLDER_SPECS[part.type];
        setVoltage(net.name, alk.volts, alk.volts, `${alk.volts.toFixed(1)} V (${alk.label})`);
      } else if (part.type === 'af-4090-usbc-breakout' && pin === 'VBUS') {
        setVoltage(net.name, 5.0, 5.25, '5.0 V (USB-C)');
      } else if ((part.type === 'af-2465-powerboost-1000c' || part.type === 'charger') && pin === '5V') {
        setVoltage(net.name, 5.2, 5.25, '5.2 V (PowerBoost 5V)');
      } else if (part.type === 'af-2465-powerboost-1000c' && pin === 'BAT') {
        setVoltage(net.name, 3.7, 4.2, '3.7–4.2 V (Li-ion BAT)');
      } else if (part.type === 'af-2465-powerboost-1000c' && pin === 'Vs') {
        setVoltage(net.name, 4.2, 5.2, '3.7–5.2 V (load-shared Vs)');
      } else if ((part.type === 'power' || (part.id === 'power' && part.type.startsWith('kc-phoenix-'))) && !/gnd/i.test(pin) && !(part.type.startsWith('kc-phoenix-') && pin === '1')) {
        const m = /(\d+(?:\.\d+)?)\s*v/i.exec(`${pin} ${part.label ?? ''} ${net.name}`);
        const v = m ? Number(m[1]) : net.name === '3v3' ? 3.3 : net.name === 'v9' ? 9.0 : 5.0;
        setVoltage(net.name, v, v, `${v.toFixed(1)} V`);
      } else if ((part.type === 'pico' || part.type === 'kc-pico-2-w' || part.type === 'af-5405-qtpy-esp32c3') && pin === '3V3') {
        setVoltage(net.name, 3.3, 3.3, '3.3 V (board LDO)');
      } else if ((part.type === 'pico' || part.type === 'kc-pico-2-w') && pin === 'VBUS') {
        setVoltage(net.name, 5.0, 5.25, '5.0 V (USB VBUS)');
      }
    }
  }

  // Propagate rail voltages across inline fuses, PTC polyfuses, and slide power switches (up to 4 hops).
  for (let pass = 0; pass < 4; pass++) {
    for (const part of spec.parts) {
      if (!isPassThrough(part.type)) continue;
      const touched = spec.nets.filter(n => n.pins.some(([id]) => id === part.id));
      const known = touched.map(n => voltageByNet.get(n.name)).find(v => v && v.maxVoltageV > 0);
      if (!known) continue;
      for (const n of touched) {
        if (!voltageByNet.has(n.name)) {
          setVoltage(n.name, known.nominalVoltageV, known.maxVoltageV, known.label);
        }
      }
    }
  }

  // Overvoltage check: 3.3 V-only pins connected to > 3.6 V (5 V or raw 3.7-4.2 V lithium cell).
  const overvoltageErrors: string[] = [];
  for (const net of spec.nets) {
    const vInfo = voltageByNet.get(net.name);
    if (!vInfo || vInfo.maxVoltageV <= 3.6) continue;
    for (const [partId, pin] of net.pins) {
      const part = partById.get(partId);
      if (!part) continue;
      const pins3v3 = STRICT_3V3_POWER_PINS[part.type];
      if (pins3v3?.includes(pin)) {
        const partName = part.label ?? part.id;
        overvoltageErrors.push(
          `${partName} (${pin}) is a 3.3 V pin wired to ${net.name} (${vInfo.label}). Above 3.6 V will destroy it.`,
        );
      }
    }
  }

  // Supply limit & known/unknown part draws (never guess an unknown part's draw).
  let supplyLabel: string | null = null;
  let supplyLimitMa: number | null = null;
  let hasRealFuse = false;
  for (const part of spec.parts) {
    if (part.type in FUSE_PART_LIMIT_MA) {
      hasRealFuse = true;
      const lim = FUSE_PART_LIMIT_MA[part.type];
      supplyLimitMa = supplyLimitMa === null ? lim : Math.min(supplyLimitMa, lim);
    }
    if (!supplyLabel) {
      if (part.type.startsWith('cell18650-') && part.type !== 'cell18650-bare') supplyLabel = '18650 tabbed cell';
      else if (part.type === 'kc-batteryholder-18650' || part.type === 'holder-18650-open') supplyLabel = '18650 battery';
      else if (part.type === 'cell18650' || part.type === 'cell18650-bare') supplyLabel = '18650 bare cell (3.7 V)';
      else if (COIN_HOLDER_TYPES.has(part.type)) supplyLabel = 'CR2032 coin cell (3 V)';
      else if (part.type in ALKALINE_HOLDER_SPECS) supplyLabel = ALKALINE_HOLDER_SPECS[part.type].label;
      else if (part.type === 'af-4090-usbc-breakout') supplyLabel = 'USB-C 5 V';
      else if (part.type === 'af-2465-powerboost-1000c' || part.type === 'charger') supplyLabel = 'PowerBoost 1000C 5 V';
      else if (part.type === 'power' || (part.id === 'power' && part.type.startsWith('kc-phoenix-'))) supplyLabel = part.label ?? 'power terminals';
    }
  }
  let selfPoweredNote: string | null = null;
  let hasBoardOnlySupply = false;
  if (!supplyLabel) {
    const usbBoard = spec.parts.find(p => p.type in USB_BOARD_LABELS && spec.nets.some(n => n.pins.some(([id]) => id === p.id)));
    if (usbBoard) {
      hasBoardOnlySupply = true;
      selfPoweredNote = `Powered through the ${USB_BOARD_LABELS[usbBoard.type]}`;
      supplyLabel = USB_BOARD_LABELS[usbBoard.type];
      supplyLimitMa = 500;
    }
  }
  if (supplyLimitMa === null && supplyLabel) {
    if (spec.parts.some(p => COIN_HOLDER_TYPES.has(p.type))) supplyLimitMa = 20;
    else {
      const alkPart = spec.parts.find(p => p.type in ALKALINE_HOLDER_SPECS);
      if (alkPart) supplyLimitMa = ALKALINE_HOLDER_SPECS[alkPart.type].maxMa;
      else if (spec.parts.some(p => p.type === 'af-2465-powerboost-1000c' || p.type === 'charger')) supplyLimitMa = 1000;
      else if (spec.parts.some(p => p.type === 'af-4090-usbc-breakout') || hasBoardOnlySupply) supplyLimitMa = 500;
    }
  } else if (supplyLimitMa !== null) {
    if (spec.parts.some(p => COIN_HOLDER_TYPES.has(p.type))) supplyLimitMa = Math.min(supplyLimitMa, 20);
    const alkPart = spec.parts.find(p => p.type in ALKALINE_HOLDER_SPECS);
    if (alkPart) supplyLimitMa = Math.min(supplyLimitMa, ALKALINE_HOLDER_SPECS[alkPart.type].maxMa);
  }

  let knownDrawMa = 0;
  const unknownDrawLabels: string[] = [];
  for (const part of spec.parts) {
    if (SUPPLY_TYPES.has(part.type) || isPassThrough(part.type)) continue;
    const wired = spec.nets.some(n => n.pins.some(([id]) => id === part.id));
    if (!wired) continue;
    if (part.type === 'ne555' && /tlc555|cmos|7555/i.test(part.label ?? '')) {
      knownDrawMa += 2;
    } else if (part.type in KNOWN_PART_DRAW_MA) {
      knownDrawMa += KNOWN_PART_DRAW_MA[part.type];
    } else if (part.type === 'kc-led-d5-0mm-irblack' && /photo|light|sensor|tept/i.test(part.label ?? '')) {
      knownDrawMa += 1;
    } else if (part.type in DISPLAY_TABLE) {
      knownDrawMa += DISPLAY_TABLE[part.type].drawMa;
    } else if (part.type in SENSOR_TABLE) {
      knownDrawMa += SENSOR_TABLE[part.type].drawMa;
    } else if (part.type in AUDIO_TABLE) {
      knownDrawMa += AUDIO_TABLE[part.type].drawMa;
    } else if (part.type in DRIVER_TABLE) {
      knownDrawMa += DRIVER_TABLE[part.type].drawMa;
    } else if (part.type in MODULE_TABLE) {
      knownDrawMa += MODULE_TABLE[part.type].drawMa;
    } else if (part.type in BOARD_PROFILES) {
      knownDrawMa += 40;
    } else if (part.type in POWER_MODULE_TABLE || part.type in BATTERY_TABLE) {
      knownDrawMa += 0;
    } else if (part.type.startsWith('kc-led-')) {
      knownDrawMa += 8;
    } else if (
      part.type.startsWith('kc-r-') ||
      part.type.startsWith('kc-c-') ||
      part.type.startsWith('kc-cp-') ||
      part.type.startsWith('kc-d-') ||
      part.type.startsWith('kc-sw-') ||
      part.type.startsWith('kc-1x') ||
      part.type.startsWith('kc-2x') ||
      part.type.startsWith('kc-jst-') ||
      part.type.startsWith('kc-phoenix-') ||
      part.type.startsWith('kc-jack-') ||
      part.type.startsWith('kc-sma-') ||
      part.type.startsWith('kc-crystal-')
    ) {
      knownDrawMa += 0;
    } else if (part.type.startsWith('kc-bourns-')) {
      knownDrawMa += 1;
    } else if (part.type.startsWith('kc-to-92') || part.type.startsWith('kc-to-220')) {
      knownDrawMa += 2;
    } else if (part.type.startsWith('kc-magneticbuzzer-')) {
      knownDrawMa += 25;
    } else if (part.type.startsWith('kc-dcdc-')) {
      knownDrawMa += 10;
    } else if (/^kc-(spst|spdt|dpst|dpdt|3pst)-/.test(part.type)) {
      knownDrawMa += 40;
    } else {
      unknownDrawLabels.push(part.label ?? part.id);
    }
  }

  const has18650 = spec.parts.some(p => BATTERY_18650_TYPES.has(p.type));
  const hasBoost5V = spec.parts.some(p => p.type === 'af-2465-powerboost-1000c' || p.type === 'charger');
  const hasServoOnCell =
    has18650 && !hasBoost5V && spec.parts.some(p => p.type === 'af-1143-micro-servo');
  const estHours =
    has18650 && knownDrawMa > 0 ? ((2500 * 0.85) / knownDrawMa).toFixed(1) : null;
  const drawText = unknownDrawLabels.length > 0
    ? `${knownDrawMa} mA known + unknown (${unknownDrawLabels.join(', ')})`
    : `${knownDrawMa} mA`;
  const supplyText = supplyLabel
    ? `${supplyLabel}${hasRealFuse && supplyLimitMa !== null ? ` (${supplyLimitMa} mA fuse)` : supplyLimitMa !== null ? ` (${supplyLimitMa} mA limit)` : ' (no fuse)'}`
    : '';
  // Estimate battery run time when powered from a cell (2500 mAh 18650, 2000 mAh 2xAA, 220 mAh CR2032).
  let estimatedRuntimeHours: number | null = null;
  let runtimeNote: string | null = null;
  if (knownDrawMa > 0 && unknownDrawLabels.length === 0) {
    if (spec.parts.some(p => BATTERY_18650_TYPES.has(p.type)) && hasBoost5V) {
      // 2500 mAh * 3.7 V * 0.85 boost efficiency / 5.0 V ~= 1572 mAh at 5 V.
      estimatedRuntimeHours = Math.round((1572 / knownDrawMa) * 10) / 10;
      const hrs = estimatedRuntimeHours >= 10 ? Math.round(estimatedRuntimeHours) : estimatedRuntimeHours.toFixed(1);
      runtimeNote = `~${hrs} h on one 2500 mAh 18650`;
    } else if (spec.parts.some(p => BATTERY_18650_TYPES.has(p.type))) {
      estimatedRuntimeHours = Math.round(((2500 * 0.85) / knownDrawMa) * 10) / 10;
      const hrs = estimatedRuntimeHours >= 10 ? Math.round(estimatedRuntimeHours) : estimatedRuntimeHours.toFixed(1);
      runtimeNote = `~${hrs} h on one 2500 mAh 18650`;
    } else if (spec.parts.some(p => p.type === 'kc-keystone-2462-2xaa')) {
      estimatedRuntimeHours = Math.round((2000 / knownDrawMa) * 10) / 10;
      const hrs = estimatedRuntimeHours >= 10 ? Math.round(estimatedRuntimeHours) : estimatedRuntimeHours.toFixed(1);
      runtimeNote = `~${hrs} h on 2 x AA (2000 mAh)`;
    } else if (spec.parts.some(p => COIN_HOLDER_TYPES.has(p.type))) {
      estimatedRuntimeHours = Math.round((220 / knownDrawMa) * 10) / 10;
      const hrs = estimatedRuntimeHours >= 10 ? Math.round(estimatedRuntimeHours) : estimatedRuntimeHours.toFixed(1);
      runtimeNote = `~${hrs} h on one CR2032`;
    }
  }

  const hasHolder = spec.parts.some(p => p.type === 'kc-batteryholder-18650' || p.type === 'holder-18650-open');
  const hasUsbc = spec.parts.some(p => p.type === 'af-4090-usbc-breakout');
  const plugInNote = hasHolder
    ? ' Check for shorts first, fit the 18650 cell last, and charge via the board USB port.'
    : hasUsbc
      ? hasRealFuse
        ? ' Check for shorts first, then plug into any 5 V USB port or adapter.'
        : ' Check for shorts first, then plug into a computer USB port (500 mA limit) rather than a fast phone charger.'
      : hasBoardOnlySupply
        ? ' Check for shorts first, then plug the board into a computer USB port.'
        : supplyLabel
          ? ' Check for shorts first before switching on.'
          : '';
  const servoCellNote = hasServoOnCell
    ? ' · Servo (#1143) needs 4.8–6.0 V: 3.7 V single 18650 is below rated servo voltage (use a 5 V boost board or USB-C 5 V 1 A for full torque)'
    : '';
  const runSuffix = runtimeNote ? ` · ${runtimeNote}` : estHours ? ` · Est. ~${estHours} h on 2500 mAh cell` : '';
  const voltages = [...new Set([...voltageByNet.values()].filter(v => v.maxVoltageV > 0).map(v => v.label))];
  const summaryLine = selfPoweredNote
    ? `${selfPoweredNote} · ${drawText} of ${supplyLimitMa} mA.${plugInNote}`
    : supplyLabel
      ? `Power: ${drawText} on ${supplyText}${runSuffix}.${plugInNote}${servoCellNote}`
      : `Power: ${drawText}. No power source in this circuit yet.${voltages.length ? ` (${voltages.join(', ')})` : ''}`;

  return {
    supplyLabel,
    supplyLimitMa,
    knownDrawMa,
    unknownDrawLabels,
    netVoltages: [...voltageByNet.values()],
    overvoltageErrors,
    estimatedRuntimeHours,
    runtimeNote,
    summaryLine,
  };
}
