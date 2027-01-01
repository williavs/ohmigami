// Pure power-source switcher for still circuits (used by Details and "Add a protection board").
// Never hand-edits wire routes: swaps the supply chain cleanly via recipes or joinBlocks() so
// fuses, sleeved stubs, on/off switch, 555 type (NE555 vs TLC555 CMOS), and LED resistors stay right.
import { selfPoweredBoardNote, USB_BOARD_NAMES } from '../checks/complete.ts';
import { computePowerBudget } from '../checks/power-budget.ts';
import type { Parts, Spec, SpecPart } from '../types.ts';
import { joinBlocks } from './join.ts';
import { STILL_RECIPE_BY_SLUG } from './recipes.ts';
import type { BlockNet, BlockPart, BuiltBlock, LedColour, SupplyId } from './types.ts';
import {
  CMOS_555_OUTPUT_DROP_V,
  LED_FORWARD_VOLTAGE,
  NE555_OUTPUT_DROP_V,
  SUPPLIES,
  calculateLedResistor,
  formatResistance,
} from './values.ts';

export type PowerChoiceId =
  | 'usb-5v-limited'
  | '18650-protected-5v'
  | '18650-bare'
  | 'coin-3v'
  | 'aa-2x-3v'
  | 'board-usb';

export type PowerChoiceOption = {
  id: PowerChoiceId;
  label: string;
};

const COIN_HOLDER_TYPES = new Set([
  'kc-keystone-103-1x20mm',
  'kc-keystone-104-1x23mm',
  'kc-keystone-105-1x2430',
  'kc-keystone-106-1x20mm',
  'kc-keystone-107-1x23mm',
  'kc-keystone-500',
]);

const AA_HOLDER_TYPES = new Set([
  'kc-keystone-2462-2xaa',
  'kc-keystone-2468-2xaaa',
  'kc-keystone-2479-3xaaa',
  'kc-eagle-12bh611-gr',
]);

const SUPPLY_CHAIN_TYPES = new Set([
  'af-4090-usbc-breakout',
  'power',
  'kc-batteryholder-18650',
  'holder-18650-open',
  'cell18650',
  'cell18650-bare',
  'cell18650-tabs',
  'cell18650-tabs-blue',
  'cell18650-tabs-red',
  'cell18650-protected-tabs',
  'af-2465-powerboost-1000c',
  'af-4410-microlipo-usbc',
  'af-1904-microlipo-usb',
  'charger',
  ...COIN_HOLDER_TYPES,
  ...AA_HOLDER_TYPES,
]);

const isFuseType = (type: string) => type.includes('fuse') || type.startsWith('kc-ptc-');
const isSlideSwitchType = (type: string) => type === 'sf-sw-slide-spdt' || type === 'kc-sw-slide-ck-os102011';
const isResistorType = (type: string) => type === 'resistor' || type.startsWith('kc-r-');
const isLedType = (type: string) => type === 'led' || type.startsWith('kc-led-');

const PRE_SWITCH_NETS = new Set([
  'vbus_in',
  'vbat_raw',
  'vbat_fused',
  'v5_boost',
  'vbat_in',
  'v5_in',
  'v3_in',
  '3v3_in',
  'v9_in',
]);

const MAIN_PLUS_RAIL_RE = /^(v5|vbat|v3|v33|v9|v10|v15|vcc|vdd)$/i;

/** Returns the active power choice for a circuit, or null if not recognized. */
export function detectCurrentPowerChoice(spec: Spec): PowerChoiceId | null {
  const has18650 = spec.parts.some(
    p =>
      p.type === 'kc-batteryholder-18650' ||
      p.type === 'holder-18650-open' ||
      p.type === 'cell18650' ||
      p.type.startsWith('cell18650-'),
  );
  if (has18650) {
    const hasProtection = spec.parts.some(p => p.type === 'af-2465-powerboost-1000c' || p.type === 'charger');
    return hasProtection ? '18650-protected-5v' : '18650-bare';
  }
  if (spec.parts.some(p => COIN_HOLDER_TYPES.has(p.type))) return 'coin-3v';
  if (spec.parts.some(p => AA_HOLDER_TYPES.has(p.type))) return 'aa-2x-3v';
  if (spec.parts.some(p => p.type === 'af-4090-usbc-breakout' || p.type === 'power')) return 'usb-5v-limited';
  if (selfPoweredBoardNote(spec)) return 'board-usb';
  return null;
}

/** Lists power choices for the unified Details / Make control. Adds board USB option when a USB board is present. */
export function powerChoicesForSpec(spec: Spec): PowerChoiceOption[] {
  const usbBoard = spec.parts.find(p => p.type in USB_BOARD_NAMES);
  const choices: PowerChoiceOption[] = [];
  if (usbBoard) {
    choices.push({
      id: 'board-usb',
      label: `${USB_BOARD_NAMES[usbBoard.type]}'s own USB plug (5 V)`,
    });
  }
  choices.push(
    { id: 'usb-5v-limited', label: SUPPLIES['usb-5v-limited'].label },
    { id: '18650-protected-5v', label: SUPPLIES['18650-protected-5v'].label },
    { id: '18650-bare', label: SUPPLIES['18650-bare'].label },
    { id: 'coin-3v', label: SUPPLIES['coin-3v'].label },
    { id: 'aa-2x-3v', label: SUPPLIES['aa-2x-3v'].label },
  );
  return choices;
}

export type SwapSupplyResult =
  | { ok: true; spec: Spec; note: string }
  | { ok: false; error: string };

function ledColourFromLabel(label: string | undefined): LedColour {
  const m = /(red|orange|yellow|green|blue|white)/i.exec(label ?? '');
  if (m) {
    const c = m[1].toLowerCase() as LedColour;
    if (c in LED_FORWARD_VOLTAGE) return c;
  }
  return 'red';
}

/** Rebuilds a still circuit on a different power source with proper fuse, switch, 555 type, and LED resistors. */
export function swapCircuitSupply(
  spec: Spec,
  target: PowerChoiceId,
  parts: Parts,
  slug?: string,
): SwapSupplyResult {
  if (spec.kinetic) {
    return { ok: false, error: 'Moving sculptures use a fixed motor supply.' };
  }

  // Fast exact path: known still-circuit recipe regenerates cleanly on the chosen supply.
  const recipe = slug ? STILL_RECIPE_BY_SLUG[slug] : undefined;
  if (recipe) {
    if (target === 'board-usb') {
      const hasUsbBoard = spec.parts.some(p => p.type in USB_BOARD_NAMES);
      if (!hasUsbBoard) {
        return { ok: false, error: 'This circuit has no USB board. Choose USB-C, 18650, coin cell, or 2 x AA.' };
      }
      const res = recipe.build('usb-5v', parts);
      if (!res.ok) return res;
      res.spec.config = { ...spec.config, placed: false, style: spec.config?.style ?? 'minimal' };
      return { ok: true, spec: res.spec, note: selfPoweredBoardNote(res.spec) ?? res.power.supplyLimitNote };
    }
    const res = recipe.build(target as SupplyId, parts);
    if (!res.ok) return res;
    res.spec.config = {
      ...spec.config,
      placed: false,
      style: target === '18650-bare' ? 'minimal' : (spec.config?.style ?? 'minimal'),
    };
    return { ok: true, spec: res.spec, note: res.power.supplyLimitNote };
  }

  // Generic still circuit path (Make your own / Pick parts / saved JSON).
  const usbBoard = spec.parts.find(p => p.type in USB_BOARD_NAMES);
  if (target === 'board-usb' && !usbBoard) {
    return { ok: false, error: 'This circuit has no USB board. Choose USB-C, 18650, coin cell, or 2 x AA.' };
  }

  const targetSupplyId: SupplyId = target === 'board-usb' ? 'usb-5v' : target;
  const supply = SUPPLIES[targetSupplyId];
  const cmos555 = target === '18650-bare' || target === 'coin-3v' || target === 'aa-2x-3v';

  // Identify existing supply-chain parts to strip.
  const stripIds = new Set<string>();
  for (const part of spec.parts) {
    if (SUPPLY_CHAIN_TYPES.has(part.type) || isFuseType(part.type)) {
      stripIds.add(part.id);
    }
  }
  // Strip any power slide switch connected to the supply chain or named sw_pwr.
  for (const part of spec.parts) {
    if (!isSlideSwitchType(part.type)) continue;
    const touchesSupply =
      part.id === 'sw_pwr' ||
      spec.nets.some(
        n =>
          (PRE_SWITCH_NETS.has(n.name) || n.pins.some(([id]) => stripIds.has(id))) &&
          n.pins.some(([id]) => id === part.id),
      );
    if (touchesSupply) stripIds.add(part.id);
  }

  const loadParts: SpecPart[] = spec.parts.filter(p => !stripIds.has(p.id));
  if (loadParts.length === 0) {
    return { ok: false, error: 'No load parts found to power.' };
  }

  // Check board voltage constraints.
  if (loadParts.some(p => p.type === 'af-5405-qtpy-esp32c3' || p.type === 'af-4600-qtpy-samd21') && supply.voltageV < 4.5) {
    return { ok: false, error: `QT Py expects 5 V on its 5V pin; ${supply.label} (${supply.voltageV} V) is too low.` };
  }

  const loadById = new Map(loadParts.map(p => [p.id, p]));
  const gndPins: [string, string][] = [];
  const plusPins: [string, string][] = [];
  const keptNets: BlockNet[] = [];

  for (const net of spec.nets) {
    if (PRE_SWITCH_NETS.has(net.name)) continue;
    const remaining = net.pins.filter(([id]) => !stripIds.has(id));
    if (remaining.length === 0) continue;

    if (/^(gnd|vss|0v)$/i.test(net.name)) {
      gndPins.push(...remaining);
      continue;
    }

    const touchedStripped = remaining.length < net.pins.length;
    if (touchedStripped && MAIN_PLUS_RAIL_RE.test(net.name)) {
      plusPins.push(...remaining);
      continue;
    }

    if (remaining.length >= 2) {
      keptNets.push({
        name: net.name,
        color: typeof net.color === 'string' ? net.color : 'green',
        pins: remaining,
        role: /^3v3$/i.test(net.name) ? 'local-power' : 'signal',
      });
    }
  }

  // If switching from self-powered board-usb to an external supply, feed the board's VSYS / 5V pin.
  if (plusPins.length === 0 && usbBoard && target !== 'board-usb') {
    const feedPin = usbBoard.type === 'pico' || usbBoard.type === 'kc-pico-2-w' ? 'VSYS' : '5V';
    plusPins.push([usbBoard.id, feedPin]);
  }

  // Update 555 chip labels (NE555P at 5 V vs TLC555 CMOS at 3.7 V / 3.0 V) and resize direct-rail / 555 LED resistors.
  const blockParts: BlockPart[] = loadParts.map(p => {
    if (p.type === 'ne555') {
      return {
        id: p.id,
        type: p.type,
        ...(cmos555 ? { label: 'TLC555 (CMOS 555)' } : {}),
      };
    }
    return { id: p.id, type: p.type, ...(p.label ? { label: p.label } : {}) };
  });
  const blockPartById = new Map(blockParts.map(p => [p.id, p]));

  // Resize LED resistors driven by the main supply rail or a 555 Output so current matches the new voltage.
  const has555 = blockParts.some(p => p.type === 'ne555');
  const fiveFiveDriveV = supply.voltageV - (cmos555 ? CMOS_555_OUTPUT_DROP_V : NE555_OUTPUT_DROP_V);
  const targetLedMa = target === 'coin-3v' ? 6 : 10;

  for (const ledPart of blockParts) {
    if (!isLedType(ledPart.type)) continue;
    const ledNet = keptNets.find(n => n.pins.some(([id, pin]) => id === ledPart.id && /^(anode|a)$/i.test(pin)));
    if (!ledNet) continue;
    const resRef = ledNet.pins.find(([id]) => id !== ledPart.id && isResistorType(loadById.get(id)?.type ?? ''));
    if (!resRef) continue;
    const [resId, resLedPin] = resRef;
    const resBlockPart = blockPartById.get(resId);
    if (!resBlockPart) continue;

    // Check what drives the resistor's other end (skip Pico 3.3 V GPIO LEDs — their drive is always 3.3 V).
    const onPlusRail = plusPins.some(([id, pin]) => id === resId && pin !== resLedPin);
    const otherNet = keptNets.find(n => n !== ledNet && n.pins.some(([id, pin]) => id === resId && pin !== resLedPin));
    const on555Out = Boolean(
      has555 && otherNet?.pins.some(([id, pin]) => blockPartById.get(id)?.type === 'ne555' && pin === 'Output'),
    );
    if (!onPlusRail && !on555Out) continue;

    const driveV = on555Out ? fiveFiveDriveV : supply.voltageV;
    const colour = ledColourFromLabel(ledPart.label);
    const calc = calculateLedResistor(driveV, colour, targetLedMa);
    if (!calc.ok) return calc;
    resBlockPart.label = formatResistance(calc.resistanceOhm);
  }

  // Estimate current draw cleanly using power-budget's exact part draw table.
  const tempSpec: Spec = {
    parts: blockParts.map(p => ({ id: p.id, type: p.type, pos: [0, 0, 0], label: p.label })),
    nets: [
      { name: 'gnd', pins: gndPins },
      ...(plusPins.length >= 2 ? [{ name: 'v5', pins: plusPins }] : []),
      ...keptNets.map(n => ({ name: n.name, pins: n.pins })),
    ],
  };
  const budget = computePowerBudget(tempSpec, { nets: [] });
  const estimatedDrawMa = Math.max(6, budget.knownDrawMa);

  const loadBlock: BuiltBlock = {
    block: 'led',
    title: spec.title ?? 'Circuit',
    parts: blockParts,
    nets: keptNets,
    sharedPlusPins: plusPins,
    sharedGroundPins: gndPins,
    selfPoweredOnUsb: Boolean(usbBoard),
    leds: [],
    knownDrawMa: estimatedDrawMa,
    unknownDrawParts: [],
  };

  const joined = joinBlocks([loadBlock], {
    supply: targetSupplyId,
    title: spec.title,
    parts,
    ...(target === 'board-usb' ? { powerSwitch: false } : {}),
  });
  if (!joined.ok) return joined;

  joined.spec.config = {
    ...spec.config,
    placed: false,
    style: target === '18650-bare' ? 'minimal' : (spec.config?.style ?? 'minimal'),
  };
  const note =
    target === 'board-usb'
      ? (selfPoweredBoardNote(joined.spec) ?? joined.power.supplyLimitNote)
      : has555 && cmos555
        ? `${joined.power.supplyLimitNote} Uses a CMOS 555 (TLC555, runs from 2 V; a standard NE555P needs 4.5 V).`
        : joined.power.supplyLimitNote;

  return { ok: true, spec: joined.spec, note };
}
