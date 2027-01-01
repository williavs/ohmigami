// What can burn or hurt someone, apart from ordinary faults. Rules and reasons: docs/POWER.md.
import { findClosePowerRuns } from '../engine/keep-apart.ts';
import type { Built, ClosePowerRun, Spec } from '../types.ts';
import { computePowerBudget } from './power-budget.ts';
import { UNPROVEN_PARTS } from './unproven.ts';

/** Shown whenever nothing is wrong, so a clean result is not read as a promise. */
export const NOT_CHECKED = 'Not checked yet: part polarity, LED resistor values on hand-edited files, metal cases of batteries and USB plugs.';

const COIN_CELL_TYPES = new Set([
  'kc-keystone-103-1x20mm',
  'kc-keystone-104-1x23mm',
  'kc-keystone-105-1x2430',
  'kc-keystone-106-1x20mm',
  'kc-keystone-107-1x23mm',
  'kc-keystone-500',
]);
const SUPPLY_PART_TYPES = new Set([
  'power',
  'af-4090-usbc-breakout',
  'af-2465-powerboost-1000c',
  'af-4410-microlipo-usbc',
  'af-1904-microlipo-usb',
  'charger',
  'cell18650',
  'cell18650-bare',
  'cell18650-tabs',
  'cell18650-tabs-blue',
  'cell18650-tabs-red',
  'cell18650-protected-tabs',
  'kc-batteryholder-18650',
  'holder-18650-open',
  'kc-keystone-2462-2xaa',
  'kc-keystone-2468-2xaaa',
  'kc-keystone-2479-3xaaa',
  'kc-eagle-12bh611-gr',
  ...COIN_CELL_TYPES,
]);
const BARE_CELL_TYPES = new Set(['cell18650', 'cell18650-bare']);
const HOLDER_OR_TABBED_18650_TYPES = new Set([
  'kc-batteryholder-18650',
  'holder-18650-open',
  'cell18650-tabs',
  'cell18650-tabs-blue',
  'cell18650-tabs-red',
  'cell18650-protected-tabs',
]);
const PROTECTED_TABBED_18650_TYPES = new Set(['cell18650-protected-tabs']);
const PROTECTED_CHARGER_TYPES = new Set([
  'af-2465-powerboost-1000c',
  'af-4410-microlipo-usbc',
  'af-1904-microlipo-usb',
  'charger',
]);
const SWITCH_PART_TYPES = new Set(['sf-sw-slide-spdt', 'kc-sw-slide-ck-os102011', 'kc-sw-push-6mm', 'button']);
const isFastFuseType = (type: string) => type.startsWith('kc-fuseholder-');
const isPtcOrFuseType = (type: string) => type.includes('fuse') || type.startsWith('kc-ptc-');
const isResistorType = (type: string) => type === 'resistor' || type.startsWith('kc-r-');

/** Close bare plus/ground stretch (mm surface to surface) a danger escalates from when it is long or on a battery/high-current supply. App and guide both take it from here. */
export const CLOSE_POWER_DANGER_GAP_MM = 3.5;

/** Calm Details lines for any unavoidable close plus/ground stretch (never hidden). */
export function closePowerRunNotes(built: Pick<Built, 'closeRuns'>): string[] {
  return (built.closeRuns ?? []).map(run => run.text);
}

/** Plain sentences, worst first (battery supplies ranked above USB). Empty: nothing dangerous found. */
export function dangers(
  spec: Spec,
  built: Pick<Built, 'nets' | 'faults'> & Partial<Pick<Built, 'parts' | 'closeRuns'>>,
): string[] {
  const out: string[] = [];
  const partById = new Map(spec.parts.map(p => [p.id, p]));
  const partName = (id: string) => partById.get(id)?.label ?? id;

  const bareCells = spec.parts.filter(p => BARE_CELL_TYPES.has(p.type));
  const holders = spec.parts.filter(p => HOLDER_OR_TABBED_18650_TYPES.has(p.type));
  const allLithium = [...bareCells, ...holders];
  const wiredBareCells = bareCells.filter(c => spec.nets.some(n => n.pins.some(([id]) => id === c.id)));
  const wiredHolders = holders.filter(h => spec.nets.some(n => n.pins.some(([id]) => id === h.id)));

  const rail = new Map(built.nets.filter(n => n.kind === 'pwr' || n.kind === 'gnd').map(n => [n.name, n.kind]));
  for (const c of allLithium) {
    for (const n of spec.nets) {
      if (n.pins.some(([id]) => id === c.id)) rail.set(n.name, rail.get(n.name) ?? 'pwr');
    }
  }
  const short = built.faults.filter(f => (f.kind === 'short' || f.kind === 'touch') && f.nets.some(n => rail.has(n)));
  if (short.length) {
    out.push(
      `${allLithium.length ? 'A battery shorted like this can catch fire.' : 'A power wire is shorted. It can get hot enough to burn you, on USB too.'} ${short[0].text}${short.length > 1 ? ` And ${short.length - 1} more.` : ''}`,
    );
  }

  for (const c of wiredBareCells) {
    out.push(
      `No protection board. ${partName(c.id)} is wired bare: if anything bridges the wires it can catch fire. Use only a cell with factory spot-welded tabs or a holder + protection board and fuse — never solder on the bare can.`,
    );
  }

  if (allLithium.length > 1) {
    out.push('More than one lithium cell. That needs balancing, which this tool cannot check.');
  }

  const budget = computePowerBudget(spec, built);

  // Close bare plus/ground runs: escalate when long or on a battery/high-current supply (battery ranked above USB).
  const closeRuns: ClosePowerRun[] =
    built.closeRuns ??
    (built.parts && built.nets.length > 0 ? findClosePowerRuns(spec, { parts: built.parts, nets: built.nets }) : []);
  const bareCloseRuns = closeRuns.filter(run => !run.insulated);
  const hasBatterySupply = allLithium.length > 0;
  const isUnfusedBattery = hasBatterySupply && (budget.supplyLimitMa === null || budget.supplyLimitMa > 550);
  const isHighCurrent = hasBatterySupply || (budget.supplyLimitMa !== null && budget.supplyLimitMa >= 1000);
  const batteryCloseDangers: string[] = [];
  const usbCloseDangers: string[] = [];
  for (const run of bareCloseRuns) {
    if (hasBatterySupply) {
      const dangerousOnBattery =
        isUnfusedBattery
          ? run.lengthMm >= 2.5
          : (run.minGapMm < CLOSE_POWER_DANGER_GAP_MM && (run.lengthMm >= 8.0 || (run.overhang && run.lengthMm >= 6.0))) ||
            run.lengthMm >= 25.0;
      if (dangerousOnBattery) {
        batteryCloseDangers.push(
          `Battery power wires run too close: ${run.text} One bump can short the battery and start a fire. Widen the gap or sleeve this stretch in heat-shrink.`,
        );
      }
    } else if (isHighCurrent) {
      if ((run.minGapMm < CLOSE_POWER_DANGER_GAP_MM && run.lengthMm >= 18.0) || run.lengthMm >= 25.0) {
        usbCloseDangers.push(
          `Power wires run too close: ${run.text} One bump can bend them together and short the supply. Widen the gap or sleeve this stretch in heat-shrink.`,
        );
      }
    } else {
      if ((run.minGapMm < 3.0 && run.lengthMm >= 20.0) || run.lengthMm >= 30.0) {
        usbCloseDangers.push(
          `Power wires run too close: ${run.text} One bump can bend them together and short the supply. Widen the gap or sleeve this stretch in heat-shrink.`,
        );
      }
    }
  }
  out.push(...batteryCloseDangers, ...usbCloseDangers);

  // Enforce docs/POWER.md Rules 2, 3, 4 on every wired 18650 holder:
  // Order: holder (+) --(insulated)--> fast fuse --(insulated)--> protected charger --(insulated)--> PTC/fuse --> bare sculpture.
  for (const holder of wiredHolders) {
    const plusNet = spec.nets.find(n => n.pins.some(([id, pin]) => id === holder.id && pin === '+'));
    const otherOnPlus = plusNet?.pins.filter(([id]) => id !== holder.id) ?? [];
    const fastFusePin = otherOnPlus.length === 1 ? otherOnPlus[0] : undefined;
    const fastFusePart = fastFusePin ? partById.get(fastFusePin[0]) : undefined;
    if (!plusNet || !fastFusePart || !isFastFuseType(fastFusePart.type)) {
      const hasAnyProtection = spec.parts.some(p => PROTECTED_CHARGER_TYPES.has(p.type));
      if (!hasAnyProtection) {
        out.push(
          `No fuse or protection board. ${partName(holder.id)} is wired bare: if anything bridges the wires it can catch fire. Right order: cell +, fast fuse, protection/charger, resettable fuse, then bare brass.`,
        );
      } else {
        out.push(
          `The 18650 holder ${partName(holder.id)} has no fast fuse right after its + leg. Order must be: holder +, fast fuse, protection/charger, resettable fuse, then bare brass.`,
        );
      }
      continue;
    }
    if (!plusNet.insulated) {
      out.push(`The wire ${plusNet.name} from ${partName(holder.id)} + to ${partName(fastFusePart.id)} sits before the protection and must be insulated wire (sleeved), never bare brass.`);
    }

    const afterFastNet = spec.nets.find(
      n => n.name !== plusNet.name && n.pins.some(([id, pin]) => id === fastFusePart.id && pin !== fastFusePin![1]),
    );
    const afterFastOthers = afterFastNet?.pins.filter(([id]) => id !== fastFusePart.id) ?? [];
    const nextPin = afterFastOthers.length === 1 ? afterFastOthers[0] : undefined;
    const nextPart = nextPin ? partById.get(nextPin[0]) : undefined;

    // Direct 3.0-4.2 V 18650 cell path: tabbed cell / protected holder --(sleeved)--> fast TR5 fuse right at + tab --(sleeved)--> slide switch --(sleeved)--> load
    const isTabbedCell = holder.type.startsWith('cell18650-tabs') || PROTECTED_TABBED_18650_TYPES.has(holder.type);
    const isDirectProtectedCell =
      Boolean(afterFastNet?.insulated) &&
      Boolean(nextPart && SWITCH_PART_TYPES.has(nextPart.type)) &&
      (isTabbedCell || /protected/i.test(holder.label ?? ''));
    if (isDirectProtectedCell && nextPart && nextPin) {
      const swOutNet = spec.nets.find(
        n => n.name !== afterFastNet!.name && n.pins.some(([id, pin]) => id === nextPart.id && pin !== nextPin[1]),
      );
      if (swOutNet && !swOutNet.insulated) {
        out.push(`The wire ${swOutNet.name} from ${partName(nextPart.id)} carries battery power and must be insulated wire (sleeved).`);
      }
      continue;
    }

    const chgPin = nextPin;
    const chgPart = nextPart;
    if (!afterFastNet || !chgPart || !PROTECTED_CHARGER_TYPES.has(chgPart.type)) {
      out.push(
        `The 18650 holder ${partName(holder.id)} feeds the circuit without a lithium protection/charger board after ${partName(fastFusePart.id)}. Use PowerBoost 1000C (af-2465-powerboost-1000c).`,
      );
      continue;
    }
    if (!afterFastNet.insulated) {
      out.push(`The wire ${afterFastNet.name} between ${partName(fastFusePart.id)} and ${partName(chgPart.id)} sits before protection and must be insulated wire (sleeved).`);
    }

    const boostOutNet = spec.nets.find(n => n.pins.some(([id, pin]) => id === chgPart.id && pin === '5V'));
    const boostOthers = boostOutNet?.pins.filter(([id]) => id !== chgPart.id) ?? [];
    const ptcPin = boostOthers.length === 1 ? boostOthers[0] : undefined;
    const ptcPart = ptcPin ? partById.get(ptcPin[0]) : undefined;
    if (!boostOutNet || !ptcPart || !isPtcOrFuseType(ptcPart.type)) {
      out.push(
        `${partName(chgPart.id)} 5V output has no resettable PTC polyfuse before the bare brass. PowerBoost 1000C does not shut off on a short by itself.`,
      );
    } else if (!boostOutNet.insulated) {
      out.push(`The wire ${boostOutNet.name} between ${partName(chgPart.id)} 5V and ${partName(ptcPart.id)} sits before the output fuse and must be insulated wire (sleeved).`);
    }
  }

  // Two power sources without a load-sharing PowerBoost 1000C USB input.
  const hasExternalUsb = spec.parts.some(p => p.type === 'power' || p.type === 'af-4090-usbc-breakout');
  if (allLithium.length > 0 && hasExternalUsb) {
    const usbFeedsLoadShare = spec.nets.some(
      n =>
        n.pins.some(([id]) => { const t = partById.get(id)?.type; return t === 'af-4090-usbc-breakout' || t === 'power'; }) &&
        n.pins.some(([id, pin]) => partById.get(id)?.type === 'af-2465-powerboost-1000c' && pin === 'USB'),
    );
    if (!usbFeedsLoadShare) {
      out.push('Two power sources on one piece. One can push current into the other. Take the cell out before plugging in, or feed USB into PowerBoost 1000C USB.');
    }
  }

  // Overvoltage on 3.3 V-only parts + unknown draw on lithium battery pieces.
  for (const err of budget.overvoltageErrors) out.push(err);
  if ((wiredBareCells.length > 0 || wiredHolders.length > 0) && budget.unknownDrawLabels.length > 0) {
    out.push(
      `Battery piece has unknown current draw (${budget.unknownDrawLabels.join(', ')}), so its fuse cannot be safely sized.`,
    );
  }

  for (const type of new Set(spec.parts.map(p => p.type))) {
    if (UNPROVEN_PARTS[type]) {
      out.push(`Do not build with ${partName(spec.parts.find(p => p.type === type)!.id)}: ${UNPROVEN_PARTS[type]}. Wired like this it can be damaged.`);
    }
  }
  return out;
}

const BOARD_USB_TYPES = new Set([
  'pico',
  'kc-pico-2-w',
  'af-5405-qtpy-esp32c3',
  'af-4600-qtpy-samd21',
  'af-4062-feather-nrf52',
  'af-4481-itsybitsy-nrf52',
  'af-5302-kb2040',
  'esp32c3supermini',
]);

function plainPowerWireLabel(netNames: string[]): string {
  const describe = (name: string): string => {
    const low = name.toLowerCase();
    if (/^v?5v?$|^v5_|^5\.0v$|^vbus/.test(low)) return '5 V plus';
    if (/^v?3v?3|^3\.3v/.test(low)) return '3.3 V plus';
    if (/^v?9v?$/.test(low)) return '9 V plus';
    if (/^vbat/.test(low)) return 'battery plus';
    return 'plus';
  };
  const labels = [...new Set(netNames.map(describe))];
  if (labels.length === 1) return `the ${labels[0]} wire`;
  return `the ${labels.join(' and ')} wires`;
}

/**
 * Plain-word power warnings (separate from hard dangers): warns whenever a bare plus wire
 * carries power without a real fuse or source-end current limiter in series before it.
 * Tailors plug-in guidance to the actual supply on the sculpture without weakening warnings.
 */
export function powerWarnings(spec: Spec, built: Pick<Built, 'nets'>): string[] {
  const pwrNets = built.nets.filter(net => net.kind === 'pwr');
  if (pwrNets.length === 0) return [];

  const partById = new Map(spec.parts.map(part => [part.id, part]));
  const specNetByName = new Map(spec.nets.map(net => [net.name, net]));

  const limitedNets = new Set<string>();
  const preLimiterStubNets = new Set<string>();

  for (const net of spec.nets) {
    if (net.pins.length !== 2) continue;
    const [a, b] = net.pins;
    const pa = partById.get(a[0]);
    const pb = partById.get(b[0]);
    if (!pa || !pb) continue;
    const supplyFirst = SUPPLY_PART_TYPES.has(pa.type) && (isPtcOrFuseType(pb.type) || isResistorType(pb.type));
    const supplySecond = SUPPLY_PART_TYPES.has(pb.type) && (isPtcOrFuseType(pa.type) || isResistorType(pa.type));
    if (!supplyFirst && !supplySecond) continue;

    const limiterPart = supplyFirst ? pb : pa;
    const limiterInPin = supplyFirst ? b[1] : a[1];
    preLimiterStubNets.add(net.name);

    for (const outNet of spec.nets) {
      if (outNet.name === net.name) continue;
      if (!outNet.pins.some(([id, pin]) => id === limiterPart.id && pin !== limiterInPin)) continue;
      limitedNets.add(outNet.name);
      if (outNet.pins.length === 2) {
        const other = outNet.pins.find(([id]) => id !== limiterPart.id);
        const otherPart = other ? partById.get(other[0]) : undefined;
        if (other && otherPart && SWITCH_PART_TYPES.has(otherPart.type)) {
          for (const swNet of spec.nets) {
            if (swNet.name === outNet.name) continue;
            if (swNet.pins.some(([id, pin]) => id === otherPart.id && pin !== other[1])) {
              limitedNets.add(swNet.name);
            }
          }
        }
      }
    }
  }

  // Coin cells (CR2032, ~15-30 ohm internal resistance) are self-limited to low current when no lithium/USB supply is present.
  const onlyCoinCellSupply =
    spec.parts.some(p => COIN_CELL_TYPES.has(p.type)) &&
    !spec.parts.some(p => p.type === 'cell18650' || p.type === 'kc-batteryholder-18650' || p.type === 'af-4090-usbc-breakout' || p.type === 'power');
  if (onlyCoinCellSupply) return [];

  const unprotected: string[] = [];
  for (const net of pwrNets) {
    const specNet = specNetByName.get(net.name);
    if (specNet?.insulated) continue;
    if (limitedNets.has(net.name) || preLimiterStubNets.has(net.name)) continue;
    if (specNet) {
      const nonSupplyParts = specNet.pins
        .map(([id]) => partById.get(id))
        .filter((part): part is NonNullable<typeof part> => Boolean(part && !SUPPLY_PART_TYPES.has(part.type)));
      if (nonSupplyParts.length > 0 && nonSupplyParts.every(part => isResistorType(part.type))) {
        continue;
      }
    }
    unprotected.push(net.name);
  }

  if (unprotected.length === 0) return [];
  const label = plainPowerWireLabel(unprotected);
  const hasUsbc = spec.parts.some(part => part.type === 'af-4090-usbc-breakout');
  const hasLithium = spec.parts.some(part => part.type === 'kc-batteryholder-18650' || part.type === 'cell18650');
  const hasBoardUsb = spec.parts.some(part => BOARD_USB_TYPES.has(part.type));
  const hasTerminal = spec.parts.some(
    part => part.type === 'power' || (part.id === 'power' && part.type.startsWith('kc-phoenix-')),
  );

  if (hasLithium) {
    return [
      `Bare plus without a limit: ${label} has no fuse before the bare brass. First fit a fast fuse, protection board, and resettable fuse, sleeve the wires before protection, check for shorts with a meter, and fit the battery last.`,
    ];
  }
  if (hasUsbc) {
    return [
      `Bare plus without a limit: ${label} has no fuse between the USB-C socket and the bare brass. First check resistance between plus and ground with a meter; then plug the USB-C socket into a computer USB port (500 mA limit) or a 5 V bench supply set to 100–200 mA — never a high-current phone charger or power bank without fitting a 500 mA fuse first.`,
    ];
  }
  if (hasBoardUsb && !hasTerminal) {
    return [
      `Bare plus without a limit: ${label} has no fuse after the board USB power pin. First check for shorts between plus and ground with a meter; then plug the board into a computer USB port (500 mA limit) — never a high-current phone charger without fitting a fuse first.`,
    ];
  }
  return [
    `Bare plus without a limit: ${label} carries power with no fuse before the bare brass. First check resistance between plus and ground with a meter; then clip a bench supply set to 100–200 mA to the power terminals — never a phone charger or bare battery.`,
  ];
}
