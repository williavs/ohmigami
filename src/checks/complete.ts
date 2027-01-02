// Rule 1 completeness check: every offered or generated circuit must be a complete, buildable thing:
// (a) power source, (b) on/off switch in the plus line (or USB-powered board), (c) visible/audible output,
// (d) every part with a job, (e) power budget within the source, (f) zero faults.
import type { Built, Parts, Spec, SpecPart } from '../types.ts';
import { computePowerBudget } from './power-budget.ts';

export const EXTERNAL_POWER_SOURCE_TYPES = new Set([
  'af-4090-usbc-breakout',
  'kc-batteryholder-18650',
  'holder-18650-open',
  'cell18650',
  'cell18650-bare',
  'cell18650-tabs',
  'cell18650-tabs-blue',
  'cell18650-tabs-red',
  'cell18650-protected-tabs',
  'kc-keystone-103-1x20mm',
  'kc-keystone-104-1x23mm',
  'kc-keystone-105-1x2430',
  'kc-keystone-106-1x20mm',
  'kc-keystone-107-1x23mm',
  'kc-keystone-500',
  'kc-keystone-2462-2xaa',
  'kc-keystone-2468-2xaaa',
  'kc-keystone-2479-3xaaa',
  'kc-eagle-12bh611-gr',
  'power',
]);

export const USB_BOARD_NAMES: Readonly<Record<string, string>> = {
  pico: 'Pico',
  'kc-pico-2-w': 'Pico',
  'af-5405-qtpy-esp32c3': 'QT Py',
  'af-4600-qtpy-samd21': 'QT Py',
  'af-4062-feather-nrf52': 'Feather',
  'af-4481-itsybitsy-nrf52': 'ItsyBitsy',
  'af-5302-kb2040': 'KB2040',
};

const POWER_SWITCH_TYPES = new Set([
  'sf-sw-slide-spdt',
  'kc-sw-slide-ck-os102011',
  'kc-sw-push-6mm',
  'kc-sw-push-12mm-wuerth-4',
  'kc-sw-nkk-bb15ah',
  'kc-sw-xkb-dm1-16uc-1',
  'kc-sw-xkb-dm1-16ud-1',
  'kc-sw-xkb-dm1-16up-1',
  'button',
]);

const PASS_THROUGH_POWER_TYPES = new Set([
  'af-2465-powerboost-1000c',
  'af-4410-microlipo-usbc',
  'af-1904-microlipo-usb',
  'charger',
]);

const isFuseOrPtc = (type: string) => type.includes('fuse') || type.startsWith('kc-ptc-');
const isDcdc = (type: string) => type.startsWith('kc-dcdc-');

const isVisibleOrAudibleOutput = (type: string): boolean =>
  type === 'led' ||
  type.startsWith('kc-led-') ||
  type === 'af-5646-neopixel-5x5' ||
  type === 'st7789' ||
  type === 'af-4313-tft-1-3' ||
  type === 'af-2090-tft-2-8' ||
  type === 'af-938-oled-128x64' ||
  type === 'af-4440-oled-0-91' ||
  type === 'kc-adafruit-ssd1306' ||
  type.startsWith('kc-ea-') ||
  type.startsWith('kc-7segmentled-') ||
  type.startsWith('kc-hdsp-') ||
  type.startsWith('kc-man') ||
  type.startsWith('kc-da') ||
  type.startsWith('kc-sbc') ||
  type === 'speaker' ||
  type === 'kc-12x9-5rm7-6' ||
  type === 'kc-15x7-5rm7-6' ||
  type === 'kc-tdk-ps1240p02bt-d12-2' ||
  type.startsWith('kc-magneticbuzzer-') ||
  type.startsWith('kc-indicator-') ||
  type === 'af-711-dc-toy-motor' ||
  type === 'af-858-stepper-5v' ||
  type === 'af-1143-micro-servo' ||
  /^kc-(spst|spdt|dpst|dpdt|3pst)-/.test(type);

const isGroundPin = (pin: string) => /^(gnd\d*|g\d*|vss|0v|-)$/i.test(pin);

const isSourcePlusPin = (part: SpecPart, pin: string): boolean => {
  if (part.type === 'af-4090-usbc-breakout') return pin === 'VBUS';
  if (part.type === 'power') return !isGroundPin(pin);
  return pin === '+';
};

/** Returns e.g. "Pico" when a USB board is the circuit's own power source (no external supply wired). */
export function selfPoweredBoardName(spec: Spec): string | null {
  const hasExternal = spec.parts.some(
    p => EXTERNAL_POWER_SOURCE_TYPES.has(p.type) && spec.nets.some(n => n.pins.some(([id]) => id === p.id)),
  );
  if (hasExternal) return null;
  const board = spec.parts.find(
    p => p.type in USB_BOARD_NAMES && spec.nets.some(n => n.pins.some(([id]) => id === p.id)),
  );
  if (!board) return null;
  return USB_BOARD_NAMES[board.type];
}

/** Returns e.g. "Powered through the Pico's USB plug" when a USB board is the circuit's own power source. */
export function selfPoweredBoardNote(spec: Spec): string | null {
  const name = selfPoweredBoardName(spec);
  return name ? `Powered through the ${name}'s USB plug` : null;
}

/** True when a real switch sits in series in the plus path from an external power source to the load rail. */
function hasSwitchInPlusLine(spec: Spec): boolean {
  const partById = new Map(spec.parts.map(p => [p.id, p]));
  const sources = spec.parts.filter(p => EXTERNAL_POWER_SOURCE_TYPES.has(p.type));
  if (sources.length === 0) return false;

  // Walk downstream from every external source's plus pin through fuses, PTCs, boost/charger boards, and DC-DC converters.
  const visitedNets = new Set<string>();
  const queue: string[] = [];
  for (const src of sources) {
    for (const net of spec.nets) {
      if (net.pins.some(([id, pin]) => id === src.id && isSourcePlusPin(src, pin))) {
        if (!visitedNets.has(net.name)) {
          visitedNets.add(net.name);
          queue.push(net.name);
        }
      }
    }
  }

  while (queue.length > 0) {
    const netName = queue.shift()!;
    const net = spec.nets.find(n => n.name === netName);
    if (!net) continue;

    for (const [partId, pin] of net.pins) {
      const part = partById.get(partId);
      if (!part) continue;

      if (POWER_SWITCH_TYPES.has(part.type)) {
        // Switch must feed a DIFFERENT non-ground downstream net on another pin.
        const feedsDownstream = spec.nets.some(
          other =>
            other.name !== netName &&
            !/^(gnd|vss|0v)$/i.test(other.name) &&
            other.pins.some(([id, p]) => id === part.id && p !== pin) &&
            other.pins.some(([id]) => id !== part.id),
        );
        if (feedsDownstream) return true;
      }

      if (isFuseOrPtc(part.type) || PASS_THROUGH_POWER_TYPES.has(part.type) || isDcdc(part.type)) {
        for (const other of spec.nets) {
          if (visitedNets.has(other.name) || /^(gnd|vss|0v)$/i.test(other.name)) continue;
          const touchesOtherPin = other.pins.some(
            ([id, p]) => id === part.id && p !== pin && !isGroundPin(p),
          );
          if (touchesOtherPin) {
            visitedNets.add(other.name);
            queue.push(other.name);
          }
        }
      }
    }
  }
  return false;
}

export type CompletenessReport = {
  ok: boolean;
  failures: string[];
  selfPoweredNote: string | null;
  hasExternalPower: boolean;
  hasPowerSwitch: boolean;
  outputParts: string[];
};

/** Checks Rule 1 (a)-(f) on any spec + full Built result. */
export function checkCompleteness(
  spec: Spec,
  built: Pick<Built, 'nets' | 'faults'> & Partial<Pick<Built, 'kinetic'>>,
  parts?: Parts,
): CompletenessReport {
  const failures: string[] = [];

  // (a) Power source (external wired source OR USB-powered board)
  const wiredSources = spec.parts.filter(
    p =>
      EXTERNAL_POWER_SOURCE_TYPES.has(p.type) &&
      spec.nets.some(n => n.pins.some(([id, pin]) => id === p.id && isSourcePlusPin(p, pin))) &&
      spec.nets.some(n => n.pins.some(([id, pin]) => id === p.id && isGroundPin(pin))),
  );
  const selfPoweredNote = selfPoweredBoardNote(spec);
  const hasExternalPower = wiredSources.length > 0;
  if (!hasExternalPower && !selfPoweredNote) {
    failures.push('(a) Missing power source: add a USB-C socket, battery holder/cell, or USB-powered board.');
  }

  // (b) On/off switch in the plus line (required whenever an external power source is used;
  // a USB board powered through its own USB plug needs no extra switch).
  const hasPowerSwitch = hasExternalPower ? hasSwitchInPlusLine(spec) : false;
  const isKineticServoGate = Boolean(spec.kinetic && spec.parts.some(p => p.type === 'af-1143-micro-servo'));
  if (hasExternalPower && !hasPowerSwitch && !isKineticServoGate) {
    failures.push('(b) Missing on/off switch in the plus line.');
  }

  // (c) Something it visibly or audibly DOES
  const outputParts = spec.parts
    .filter(p => {
      if (!isVisibleOrAudibleOutput(p.type)) return false;
      const meta = parts?.[p.type];
      if (meta && meta.pins.length === 0) return true; // mechanical servo body coupled via header
      return spec.nets.some(n => n.pins.some(([id]) => id === p.id));
    })
    .map(p => p.id);
  if (outputParts.length === 0) {
    failures.push('(c) Nothing visible or audible: add an LED, display, buzzer, speaker, or motor.');
  }

  // (d) Every part has a job (every electrical part has >= 2 distinct pins connected)
  const pinsByPart = new Map<string, Set<string>>();
  for (const part of spec.parts) pinsByPart.set(part.id, new Set());
  for (const net of spec.nets) {
    if (net.pins.length < 2) {
      failures.push(`(d) Net "${net.name}" connects fewer than two pins.`);
    }
    for (const [id, pin] of net.pins) {
      pinsByPart.get(id)?.add(pin);
    }
  }
  for (const part of spec.parts) {
    const meta = parts?.[part.type];
    if (meta && meta.pins.length === 0) continue; // zero-pin mechanical model (e.g. servo body)
    // Kinetic motors fed by insulated flexible soft wires (e.g. Ferris wheel N20) are wired through built.kinetic.softWires.
    if (spec.kinetic && part.id === spec.kinetic.motorPartId && built.kinetic?.softWires?.length) continue;
    const connectedCount = pinsByPart.get(part.id)?.size ?? 0;
    const minPins = spec.kinetic && part.id === 'j_contact' ? 1 : 2;
    if (connectedCount < minPins) {
      failures.push(`(d) Part "${part.label ?? part.id}" (${part.type}) has only ${connectedCount} wired pin(s).`);
    }
  }

  // (e) Power budget within the source
  const budget = computePowerBudget(spec, built);
  if (budget.overvoltageErrors.length > 0) {
    failures.push(`(e) Overvoltage: ${budget.overvoltageErrors.join('; ')}`);
  }
  if (budget.unknownDrawLabels.length > 0) {
    failures.push(`(e) Unknown current draw for: ${budget.unknownDrawLabels.join(', ')}`);
  }
  if (budget.supplyLimitMa !== null && budget.knownDrawMa > budget.supplyLimitMa) {
    failures.push(
      `(e) Power draw (${budget.knownDrawMa} mA) exceeds ${budget.supplyLabel ?? 'source'} limit (${budget.supplyLimitMa} mA).`,
    );
  }

  // (f) Zero routing/physical faults (an unprotected bare/tabbed 18650 intentionally keeps its 'power' warning line).
  const hasUnprotected18650 =
    spec.parts.some(p => p.type === 'cell18650' || p.type.startsWith('cell18650-')) &&
    !spec.parts.some(p => p.type === 'af-2465-powerboost-1000c' || p.type.includes('fuse'));
  const blockingFaults = built.faults.filter(
    f => !(hasUnprotected18650 && f.kind === 'power' && /wired bare/i.test(f.text)),
  );
  if (blockingFaults.length > 0) {
    failures.push(`(f) ${blockingFaults.length} fault(s): ${blockingFaults.slice(0, 3).map(f => f.text).join(' | ')}`);
  }

  return {
    ok: failures.length === 0,
    failures,
    selfPoweredNote,
    hasExternalPower,
    hasPowerSwitch,
    outputParts,
  };
}
