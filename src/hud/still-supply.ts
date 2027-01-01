// Which lamps, buzzers and screens in a circuit get power, by following its wires. Pure: no three.js, no DOM.
// It answers "can this light?", not "how bright?": no voltages and no simulator.
import { EXTERNAL_POWER_SOURCE_TYPES, USB_BOARD_NAMES } from '../checks/complete.ts';
import type { Fault, Spec, SpecPart } from '../types.ts';

/** The part of a built circuit the wires are judged by. */
export type Rendered = { faults: Fault[] };

/** A light sensor in an LED body is not a lamp: it never glows. */
export const isLightSensor = (type: string) => type.startsWith('kc-led-') && type.endsWith('-irblack');
export const isLampType = (type: string) => (type === 'led' || type.startsWith('kc-led-')) && !isLightSensor(type);
export const isPixelMatrix = (type: string) => type === 'af-5646-neopixel-5x5';
export const isTextScreen = (type: string) => type === 'af-4440-oled-0-91' || type === 'af-938-oled-128x64';
export const isBuzzerType = (type: string) => /buzzer|piezo|^kc-12x9-|^kc-tdk-ps/.test(type);
export const isTimerType = (type: string) => type === 'ne555' || type === 'kc-dip-8-w7-62mm';
const isSwitchType = (type: string) => /^(kc-sw-|sf-sw-)/.test(type) || type === 'button';
const isKnobType = (type: string) => type.startsWith('kc-bourns-');
const isCapacitorType = (type: string) => /^(ecap|capacitor)$|^kc-cp?-/.test(type);
const isDiodeType = (type: string) => /^kc-(d-|1n)/.test(type);

const ANODES = ['anode', 'A', '2'], CATHODES = ['cathode', 'K', '1'];
const GROUND_PIN = /^(a?gnd|ground|vss)\s?\d*$/i;
const SUPPLY_PIN = /^(vin|vcc|vdd|5v|3v3|\+5v|\+3v3)$/i;

/** The + and - pins of a power source; batteries and holders all use "+" and "-". */
const SOURCE_PINS: Record<string, [string, string]> = {
  'af-4090-usbc-breakout': ['VBUS', 'GND'],
  power: ['5.0V', 'GND'],
};
/** Boards that pass a battery's or a USB plug's power on. */
const POWER_BOARD_TYPES = new Set(['af-2465-powerboost-1000c', 'af-4410-microlipo-usbc', 'af-1904-microlipo-usb', 'charger']);

const isSource = (type: string) => EXTERNAL_POWER_SOURCE_TYPES.has(type);
const isUsbBoard = (type: string) => Object.hasOwn(USB_BOARD_NAMES, type);
export const hasPowerSource = (spec: Spec) => spec.parts.some(part => isSource(part.type) || isUsbBoard(part.type));
export const hasSwitch = (spec: Spec) => spec.parts.some(part => isSwitchType(part.type));

/** The parts that have a complete path from plus, through themselves, to ground. */
export type PoweredParts = { lamps: string[]; buzzers: string[]; matrices: string[]; screens: string[] };

/** Pin name to net name for every pin of every part. A net with an open wire is left out. */
function liveNets(spec: Spec, rendered: Rendered): Map<string, Map<string, string>> {
  const open = new Set(rendered.faults.filter(fault => fault.kind === 'open').flatMap(fault => fault.nets));
  const byPart = new Map(spec.parts.map(part => [part.id, new Map<string, string>()]));
  for (const net of spec.nets) {
    if (open.has(net.name)) continue;
    for (const [partId, pin] of net.pins) byPart.get(partId)?.set(pin, net.name);
  }
  return byPart;
}

/** Follows power out from the sources with every switch closed, until nothing new is reached. */
export function poweredParts(spec: Spec, rendered: Rendered): PoweredParts {
  const live = liveNets(spec, rendered);
  const pinsOf = (part: SpecPart) => live.get(part.id)!;
  const firstNet = (part: SpecPart, names: readonly string[]) => names.map(name => pinsOf(part).get(name)).find(Boolean);

  /** Nets plus can reach, and nets that can reach ground. A chip's output is in both: it goes high and low. */
  const fed = new Set<string>(), returned = new Set<string>();
  const plusRails = new Set<string>(), groundRails = new Set<string>();
  let grew = true;
  const feed = (net: string | undefined) => { if (net && !fed.has(net) && !groundRails.has(net)) { fed.add(net); grew = true; } };
  const giveReturn = (net: string | undefined) => { if (net && !returned.has(net) && !plusRails.has(net)) { returned.add(net); grew = true; } };

  // A Pico on its own USB plug is a source too, but only when nothing else powers the circuit.
  const wallFed = !spec.parts.some(part => isSource(part.type));
  for (const part of spec.parts) {
    if (isSource(part.type)) {
      const [plus, minus] = SOURCE_PINS[part.type] ?? ['+', '-'];
      const plusNet = pinsOf(part).get(plus), minusNet = pinsOf(part).get(minus);
      if (plusNet) plusRails.add(plusNet);
      if (minusNet) groundRails.add(minusNet);
    } else if (wallFed && isUsbBoard(part.type)) {
      for (const [pin, net] of pinsOf(part)) if (GROUND_PIN.test(pin)) groundRails.add(net);
    }
  }
  plusRails.forEach(feed);
  groundRails.forEach(giveReturn);

  const step = (part: SpecPart) => {
    const { type } = part, nets = [...pinsOf(part).values()];
    if (isSource(type) || isCapacitorType(type) || isPixelMatrix(type) || isTextScreen(type)) return;
    if (isLampType(type) || isDiodeType(type)) {
      const anode = firstNet(part, ANODES), cathode = firstNet(part, CATHODES);
      if (fed.has(anode ?? '')) feed(cathode);
      if (returned.has(cathode ?? '')) giveReturn(anode);
      return;
    }
    if (wallFed && isUsbBoard(type)) { nets.forEach(feed); nets.forEach(giveReturn); return; }
    const anyFed = nets.some(net => fed.has(net)), anyReturned = nets.some(net => returned.has(net));
    if (nets.length <= 2 || isSwitchType(type) || isKnobType(type)) {
      if (anyFed) nets.forEach(feed);
      if (anyReturned) nets.forEach(giveReturn);
      return;
    }
    if (POWER_BOARD_TYPES.has(type)) {
      if (anyFed && anyReturned) nets.forEach(feed);
      return;
    }
    // A transistor with its base and collector fed passes plus to its emitter.
    if (nets.length === 3 && nets.filter(net => fed.has(net)).length === 2) nets.forEach(feed);
    // Any other chip, transistor or board with both plus and ground on it drives its remaining pins.
    if (anyFed && anyReturned) { nets.forEach(feed); nets.forEach(giveReturn); }
  };
  while (grew) { grew = false; spec.parts.forEach(step); }

  const displayWorks = (part: SpecPart) => {
    const pins = [...pinsOf(part)];
    return pins.some(([pin, net]) => SUPPLY_PIN.test(pin) && fed.has(net))
      && pins.some(([pin, net]) => GROUND_PIN.test(pin) && returned.has(net))
      && pins.some(([pin, net]) => !SUPPLY_PIN.test(pin) && !GROUND_PIN.test(pin) && fed.has(net));
  };
  const across = (part: SpecPart, plus: readonly string[], minus: readonly string[]) =>
    fed.has(firstNet(part, plus) ?? '') && returned.has(firstNet(part, minus) ?? '');
  const idsWhere = (test: (part: SpecPart) => boolean) => spec.parts.filter(test).map(part => part.id);
  return {
    lamps: idsWhere(part => isLampType(part.type) && across(part, ANODES, CATHODES)),
    buzzers: idsWhere(part => isBuzzerType(part.type) && across(part, ['+', '1'], ['-', '2'])),
    matrices: idsWhere(part => isPixelMatrix(part.type) && displayWorks(part)),
    screens: idsWhere(part => isTextScreen(part.type) && displayWorks(part)),
  };
}

/** One plain sentence for why the circuit cannot be turned on, or undefined when it can. */
export function offReason(spec: Spec, rendered: Rendered, powered = poweredParts(spec, rendered)): string | undefined {
  if (!hasPowerSource(spec)) return 'No power source. Add a battery or USB-C.';
  if (rendered.faults.some(fault => fault.kind === 'short' || fault.kind === 'touch')) return 'Fix the red wires first.';
  if (Object.values(powered).some(ids => ids.length)) return undefined;
  if (rendered.faults.some(fault => fault.kind === 'open')) return 'A wire is missing. Fix the red wires first.';
  return 'Nothing here can light up or sound. Add an LED or a buzzer.';
}
