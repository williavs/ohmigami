import type { Parts, Spec, SpecNet, SpecPart } from '../types.ts';
import type {
  BuiltBlock,
  GenerateResult,
  LedCalculation,
  PowerSummary,
  SupplyId,
  TimingCalculation,
} from './types.ts';
import { hasPin, missingPartTypes } from './parts.ts';
import { microPythonFor } from './programs/index.ts';
import { SUPPLIES } from './values.ts';

export type JoinOptions = {
  supply?: SupplyId;
  title?: string;
  parts?: Parts;
  powerSwitch?: boolean;
};

/**
 * Joins one or more built circuit blocks into a single Spec.
 * Blocks share only the supply plus rail and ground; optional USB 5 V fuse limiter sits first
 * on VBUS, and an optional SPDT slide power switch sits after any fuse and before the shared plus rail.
 */
export function joinBlocks(blocks: readonly BuiltBlock[], options: JoinOptions = {}): GenerateResult {
  if (!Array.isArray(blocks) || blocks.length === 0) {
    return { ok: false, error: 'Choose at least one circuit block.' };
  }

  const supplyId = options.supply ?? 'usb-5v';
  const supply = SUPPLIES[supplyId];
  if (!supply) {
    return { ok: false, error: `Unknown supply "${String(supplyId)}".` };
  }

  const limiterBlocks = blocks.filter(block => block.role === 'usb-limiter');
  const switchBlocks = blocks.filter(block => block.role === 'power-switch');
  const loadBlocks = blocks.filter(block => !block.role || block.role === 'load');

  if (limiterBlocks.length > 1) {
    return { ok: false, error: 'Use only one USB 5 V limiter per circuit.' };
  }
  if (switchBlocks.length > 1) {
    return { ok: false, error: 'Use only one on/off slide switch per circuit.' };
  }
  if (loadBlocks.length === 0) {
    if (switchBlocks.length > 0) {
      return { ok: false, error: 'Add a circuit block for the on/off slide switch to control.' };
    }
    return { ok: false, error: 'Add a circuit block for the USB 5 V limiter to power.' };
  }

  const useProtected18650 = supply.id === '18650-protected-5v';
  const useBare18650 = supply.id === '18650-bare';
  const useCoin3v = supply.id === 'coin-3v';
  const useAa2x3v = supply.id === 'aa-2x-3v';
  const useUsbLimiter =
    !useProtected18650 && !useBare18650 && !useCoin3v && !useAa2x3v &&
    (supply.id === 'usb-5v-limited' || limiterBlocks.length > 0);
  if (useUsbLimiter && supply.voltageV !== 5.0) {
    return { ok: false, error: `USB 5 V limiter only works with a 5 V supply, not ${supply.voltageV} V.` };
  }

  // Every user-facing external supply always gets an on/off slide switch in the plus line (Rule 1b).
  const isRealExternalSupply = useProtected18650 || useBare18650 || useCoin3v || useAa2x3v || useUsbLimiter;
  const usePowerSwitch =
    options.powerSwitch === false
      ? false
      : isRealExternalSupply || switchBlocks.length > 0 || Boolean(options.powerSwitch);

  const selfPoweredSingleBoard =
    loadBlocks.length === 1 &&
    loadBlocks[0].selfPoweredOnUsb &&
    supply.id === 'usb-5v' &&
    !useUsbLimiter &&
    !usePowerSwitch;
  const needsExternalPower = !selfPoweredSingleBoard;

  // Enforce supply current limit (especially CR2032 coin cell <= 20 mA and TR5 500 mA).
  const totalEstimatedDrawMa = loadBlocks.reduce((sum, b) => sum + b.knownDrawMa, 0);
  if (supply.maxMa !== undefined && totalEstimatedDrawMa > supply.maxMa) {
    if (useCoin3v) {
      return {
        ok: false,
        error: `A CR2032 coin cell gives at most ${supply.maxMa} mA; this circuit draws about ${Math.round(totalEstimatedDrawMa)} mA. Choose USB-C, 2 x AA, or an 18650 cell.`,
      };
    }
    return {
      ok: false,
      error: `This circuit draws about ${Math.round(totalEstimatedDrawMa)} mA, above the ${supply.label} limit of ${supply.maxMa} mA.`,
    };
  }

  // Verify every needed part type exists in the active catalog (public/parts + public/lib).
  const requiredTypes = new Set<string>();
  const ptcFuseType = totalEstimatedDrawMa > 200 ? 'kc-ptc-0zre0055ff' : 'kc-ptc-0zre0025ff';
  if (useProtected18650) {
    requiredTypes.add('cell18650-tabs');
    requiredTypes.add('kc-fuseholder-tr5-littel');
    requiredTypes.add('af-2465-powerboost-1000c');
    requiredTypes.add(ptcFuseType);
  } else if (useBare18650) {
    requiredTypes.add('cell18650-tabs');
  } else if (useCoin3v) {
    requiredTypes.add('kc-keystone-103-1x20mm');
  } else if (useAa2x3v) {
    requiredTypes.add('kc-keystone-2462-2xaa');
    requiredTypes.add('kc-fuseholder-tr5-littel');
  } else if (useUsbLimiter) {
    requiredTypes.add('af-4090-usbc-breakout');
    requiredTypes.add('kc-fuseholder-tr5-littel');
  } else if (needsExternalPower) {
    requiredTypes.add('power');
  }
  if (usePowerSwitch) requiredTypes.add('sf-sw-slide-spdt');
  for (const block of loadBlocks) {
    for (const part of block.parts) requiredTypes.add(part.type);
  }
  const missing = missingPartTypes([...requiredTypes], options.parts);
  if (missing.length > 0) {
    return {
      ok: false,
      error: `Missing required part type${missing.length === 1 ? '' : 's'} in the parts catalog: ${missing.join(', ')}.`,
    };
  }

  const multiLoad = loadBlocks.length > 1;
  const specParts: SpecPart[] = [];
  const specNets: SpecNet[] = [];
  const sharedPlusPins: [string, string][] = [];
  const sharedGroundPins: [string, string][] = [];
  const usedNetNames = new Set<string>(['gnd']);
  const netVoltages: Record<string, number> = { gnd: 0 };
  const allTiming: TimingCalculation[] = [];
  const allLeds: LedCalculation[] = [];
  const unknownDrawParts: string[] = [];
  let knownDrawMa = 0;

  let supplyOutputPin: [string, string] | null = null;
  if (useProtected18650) {
    specParts.push(
      { id: 'bat1', type: 'cell18650-tabs', pos: [0, 0, 0], rot: [0, 0, 0], label: '18650 tabbed cell', part_source: 'library' },
      { id: 'fuse_cell', type: 'kc-fuseholder-tr5-littel', pos: [0, 0, 0], rot: [0, 0, 0], label: 'Fast TR5 cell fuse', part_source: 'library' },
      { id: 'chg1', type: 'af-2465-powerboost-1000c', pos: [0, 0, 0], rot: [0, 0, 0], label: 'PowerBoost 1000C', part_source: 'library' },
      { id: 'ptc1', type: ptcFuseType, pos: [0, 0, 0], rot: [0, 0, 0], label: ptcFuseType === 'kc-ptc-0zre0055ff' ? '550mA PTC polyfuse' : '250mA PTC polyfuse', part_source: 'library' },
    );
    sharedGroundPins.push(['bat1', '-'], ['chg1', 'GND']);
    specNets.push(
      { name: 'vbat_raw', color: 'red', insulated: true, pins: [['bat1', '+'], ['fuse_cell', '1']] },
      { name: 'vbat_fused', color: 'red', insulated: true, pins: [['fuse_cell', '2'], ['chg1', 'BAT']] },
      { name: 'v5_boost', color: 'red', insulated: true, pins: [['chg1', '5V'], ['ptc1', '1']] },
    );
    usedNetNames.add('vbat_raw'); usedNetNames.add('vbat_fused'); usedNetNames.add('v5_boost');
    netVoltages.vbat_raw = 3.7; netVoltages.vbat_fused = 3.7; netVoltages.v5_boost = 5.2;
    supplyOutputPin = ['ptc1', '2'];
  } else if (useBare18650) {
    specParts.push({
      id: 'bat1',
      type: 'cell18650-tabs',
      pos: [0, 0, 0],
      rot: [0, 0, 0],
      label: '18650 cell (hot glue + tabs)',
      part_source: 'library',
    });
    sharedGroundPins.push(['bat1', '-']);
    supplyOutputPin = ['bat1', '+'];
  } else if (useCoin3v) {
    specParts.push({
      id: 'bat1',
      type: 'kc-keystone-103-1x20mm',
      pos: [0, 0, 0],
      rot: [0, 0, 0],
      label: 'CR2032 coin cell holder',
      part_source: 'library',
    });
    sharedGroundPins.push(['bat1', '-']);
    supplyOutputPin = ['bat1', '+'];
  } else if (useAa2x3v) {
    specParts.push(
      { id: 'bat1', type: 'kc-keystone-2462-2xaa', pos: [0, 0, 0], rot: [0, 0, 0], label: '2 x AA battery holder', part_source: 'library' },
      { id: 'fuse1', type: 'kc-fuseholder-tr5-littel', pos: [0, 0, 0], rot: [0, 0, 0], label: '500mA TR5 fuse', part_source: 'library' },
    );
    sharedGroundPins.push(['bat1', '-']);
    specNets.push({
      name: 'vbat_in',
      color: 'red',
      insulated: true,
      pins: [
        ['bat1', '+'],
        ['fuse1', '1'],
      ],
    });
    usedNetNames.add('vbat_in');
    netVoltages.vbat_in = 3.0;
    supplyOutputPin = ['fuse1', '2'];
  } else if (useUsbLimiter) {
    specParts.push(
      { id: 'usb1', type: 'af-4090-usbc-breakout', pos: [0, 0, 0], rot: [0, 0, 0], label: 'USB-C 5V in', part_source: 'library' },
      { id: 'fuse1', type: 'kc-fuseholder-tr5-littel', pos: [0, 0, 0], rot: [0, 0, 0], label: '500mA TR5 fuse', part_source: 'library' },
    );
    sharedGroundPins.push(['usb1', 'GND']);
    specNets.push({
      name: 'vbus_in',
      color: 'red',
      insulated: true,
      pins: [
        ['usb1', 'VBUS'],
        ['fuse1', '1'],
      ],
    });
    usedNetNames.add('vbus_in');
    netVoltages.vbus_in = 5.0;
    supplyOutputPin = ['fuse1', '2'];
  } else if (needsExternalPower) {
    specParts.push({
      id: 'power',
      type: 'power',
      pos: [0, 0, 0],
      rot: [0, 0, 0],
      label: supply.label,
    });
    sharedGroundPins.push(['power', 'GND']);
    supplyOutputPin = ['power', '5.0V'];
  }

  if (usePowerSwitch && supplyOutputPin) {
    specParts.push({
      id: 'sw_pwr',
      type: 'sf-sw-slide-spdt',
      pos: [0, 0, 0],
      rot: [0, 0, 0],
      label: 'On/off switch',
      part_source: 'library',
    });
    const preSwitchNet = `${supply.netName}_in`;
    specNets.push({
      name: preSwitchNet,
      color: 'red',
      ...(useBare18650 ? { insulated: true } : {}),
      pins: [supplyOutputPin, ['sw_pwr', '2']],
    });
    usedNetNames.add(preSwitchNet);
    netVoltages[preSwitchNet] = supply.voltageV;
    sharedPlusPins.push(['sw_pwr', '1']);
    usedNetNames.add(supply.netName);
    netVoltages[supply.netName] = supply.voltageV;
  } else if (supplyOutputPin) {
    sharedPlusPins.push(supplyOutputPin);
    usedNetNames.add(supply.netName);
    netVoltages[supply.netName] = supply.voltageV;
  }

  for (let index = 0; index < loadBlocks.length; index++) {
    const block = loadBlocks[index];
    const prefix = multiLoad ? `b${index + 1}_` : '';
    const mapPartId = (localId: string) => `${prefix}${localId}`;

    for (const part of block.parts) {
      const specPart: SpecPart = {
        id: mapPartId(part.id),
        type: part.type,
        pos: [0, 0, 0],
        rot: [0, 0, 0],
      };
      if (part.label !== undefined) specPart.label = part.label;
      specParts.push(specPart);
    }

    if (needsExternalPower) {
      for (const [localId, pin] of block.sharedPlusPins) {
        sharedPlusPins.push([mapPartId(localId), pin]);
      }
    }
    for (const [localId, pin] of block.sharedGroundPins) {
      sharedGroundPins.push([mapPartId(localId), pin]);
    }

    for (const net of block.nets) {
      let netName: string;
      if (net.role === 'local-power') {
        // Keep power-rail prefix ("3v3") so src/engine classifies local regulator outputs as 'pwr'.
        netName = usedNetNames.has(net.name) ? `${net.name}_b${index + 1}` : net.name;
      } else {
        netName = `${prefix}${net.name}`;
      }
      if (usedNetNames.has(netName)) {
        return { ok: false, error: `Duplicate net name "${netName}" while joining blocks.` };
      }
      usedNetNames.add(netName);
      if (net.voltageV !== undefined) netVoltages[netName] = net.voltageV;

      specNets.push({
        name: netName,
        color: net.color,
        ...(net.insulated ? { insulated: true } : {}),
        pins: net.pins.map(([localId, pin]: [string, string]): [string, string] => [mapPartId(localId), pin]),
      });
    }

    if (block.timing) allTiming.push(block.timing);
    for (const led of block.leds) {
      allLeds.push({
        ...led,
        ledId: mapPartId(led.ledId),
        resistorId: mapPartId(led.resistorId),
      });
    }
    knownDrawMa += block.knownDrawMa;
    for (const entry of block.unknownDrawParts) {
      unknownDrawParts.push(multiLoad ? `block ${index + 1}: ${entry}` : entry);
    }
  }

  specNets.unshift({ name: 'gnd', color: 'black', pins: sharedGroundPins });
  if (sharedPlusPins.length > 0) {
    specNets.push({ name: supply.netName, color: 'red', pins: sharedPlusPins });
  }

  // Verify every emitted pin exists on its real part and no pin belongs to two nets.
  const partTypes = new Map(specParts.map(part => [part.id, part.type]));
  const seenPins = new Set<string>();
  for (const net of specNets) {
    if (net.pins.length < 2) {
      return { ok: false, error: `Net "${net.name}" has fewer than two pins.` };
    }
    for (const [partId, pinName] of net.pins) {
      const partType = partTypes.get(partId);
      if (!partType) {
        return { ok: false, error: `Net "${net.name}" refers to unknown part "${partId}".` };
      }
      if (!hasPin(partType, pinName, options.parts)) {
        return {
          ok: false,
          error: `Part "${partId}" (${partType}) has no pin named "${pinName}".`,
        };
      }
      const pinKey = `${partId}\x00${pinName}`;
      if (seenPins.has(pinKey)) {
        return { ok: false, error: `Pin "${pinName}" on "${partId}" is connected to two nets.` };
      }
      seenPins.add(pinKey);
    }
  }

  const supplyLimited = useProtected18650 || useUsbLimiter || useCoin3v || useAa2x3v;
  const supplyLimitNote = useProtected18650
    ? 'Protected 18650 battery supply (holder, fast fuse, PowerBoost 1000C, and resettable fuse): sleeve the three wires before the output fuse, check for shorts first, and fit the cell last.'
    : useBare18650
      ? 'Now on a bare 18650 cell, 3.7 V. Solder to its tabs, never to the can, and sleeve the plus lead.'
      : useCoin3v
        ? 'CR2032 3 V coin cell holder (self-limited to ~20 mA). Keep coin cells out of reach of children.'
        : useAa2x3v
          ? '2 x AA alkaline battery holder (3 V) limited by a 500 mA fast TR5 fuse before the slide switch. Sleeve the short holder-to-fuse wire and check for shorts first.'
          : useUsbLimiter
            ? 'Fused USB-C 5 V supply (500 mA fast TR5 fuse): sleeve the short wire from the socket to the fuse, check for shorts first, then plug into any 5 V USB port or adapter.'
            : selfPoweredSingleBoard
              ? 'Board USB 5 V supply (no fuse on the bare brass): check for shorts first, then plug the board into a computer USB port (500 mA limit) rather than a fast phone charger.'
              : `Unfused ${supply.voltageV} V power terminals: check for shorts first, then clip a bench supply set to 100–200 mA — never a phone charger or bare battery.`;

  const power: PowerSummary = {
    supply: useProtected18650
      ? '18650-protected-5v'
      : useBare18650
        ? '18650-bare'
        : useCoin3v
          ? 'coin-3v'
          : useAa2x3v
            ? 'aa-2x-3v'
            : useUsbLimiter
              ? 'usb-5v-limited'
              : supply.id,
    voltageV: supply.voltageV,
    supplyLimited,
    supplyLimitNote,
    netVoltages,
    knownDrawMa: Math.round(knownDrawMa * 100) / 100,
    unknownDrawParts,
  };

  const titleParts = loadBlocks.map(block => block.title);
  if (usePowerSwitch) titleParts.push('on/off switch');
  if (useProtected18650) titleParts.push('18650 protected 5V');
  if (useBare18650) titleParts.push('18650 bare 3.7V');
  if (useCoin3v) titleParts.push('CR2032 coin cell');
  if (useAa2x3v) titleParts.push('2xAA 3V');
  if (useUsbLimiter) titleParts.push('USB-C');
  const title = options.title ?? titleParts.join(' + ');

  const spec: Spec = {
    title,
    units: 'mm',
    defaults: {
      lead_len_mm: 5,
      wire_dia_mm: 1.0,
      bend_radius_mm: 2.0,
    },
    base: {
      plane: 'XY',
      z_offset: 0,
    },
    parts: specParts,
    nets: specNets,
    power: {
      supply: power.supply,
      voltage_v: power.voltageV,
      supply_limited: power.supplyLimited,
      supply_limit_note: power.supplyLimitNote,
      net_voltages: power.netVoltages,
      known_draw_ma: power.knownDrawMa,
      unknown_draw_parts: power.unknownDrawParts,
    },
  };

  const warnings: string[] = [supplyLimitNote];
  if (unknownDrawParts.length > 0) {
    warnings.push(`Current draw is not known for: ${unknownDrawParts.join(', ')}.`);
  }

  const program = microPythonFor(spec) ?? undefined;
  return {
    ok: true,
    spec,
    power,
    timing: allTiming,
    leds: allLeds,
    warnings,
    ...(program ? { program } : {}),
  };
}
