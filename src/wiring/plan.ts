// Automatic part-to-circuit wiring planner for Wire Studio.
// Takes any pile of proven parts, checks electrical limits (voltage, current, I2C addresses, pin counts),
// adds required helper resistors/drivers/diodes/fuses/pull-ups using real public/lib STEP models,
// and returns a buildable Spec + plain-English wiring lines + MicroPython starter code.
import type { Parts, Spec, SpecNet, SpecPart, V3 } from '../types.ts';
import { inspectPartWiring, resolveRelaySpec } from './catalog.ts';
import {
  AUDIO_TABLE,
  BATTERY_TABLE,
  BOARD_PROFILES,
  DCDC_78XX_IDS,
  DISPLAY_TABLE,
  DRIVER_TABLE,
  HELPERS,
  MODULE_TABLE,
  POWER_MODULE_TABLE,
  SENSOR_TABLE,
  type BoardProfile,
} from './tables.ts';
import type {
  AddedPartNote,
  OpenPinNote,
  PartWiringInfo,
  PickItem,
  WirePlanOptions,
  WirePlanResult,
  WiringProgram,
} from './types.ts';

const PROGRAM_DISCLAIMER = 'Generated MicroPython starter matching these exact pins — not run on a real board.';

type UserInstance = {
  id: string;
  type: string;
  name: string;
  kind: string;
  info: PartWiringInfo;
  consumed?: boolean;
};

class NetBuilder {
  readonly parts: SpecPart[] = [];
  readonly nets = new Map<string, [string, string][]>();
  readonly added: AddedPartNote[] = [];
  readonly openPins: OpenPinNote[] = [];
  readonly lines: string[] = [];
  readonly warnings: string[] = [];
  readonly notes: string[] = [];
  private seq: Record<string, number> = {};
  private usedIds = new Set<string>();
  private insulatedNets = new Set<string>();
  private netSeq = 0;

  nextId(prefix: string): string {
    let n = (this.seq[prefix] ?? 0) + 1;
    let id = `${prefix}${n}`;
    while (this.usedIds.has(id)) {
      n++;
      id = `${prefix}${n}`;
    }
    this.seq[prefix] = n;
    this.usedIds.add(id);
    return id;
  }

  nextNet(prefix = 'n'): string {
    this.netSeq++;
    return `${prefix}${this.netSeq}`;
  }

  addPart(part: SpecPart) {
    this.usedIds.add(part.id);
    this.parts.push(part);
  }

  addHelper(type: string, label: string, forPartId: string, why: string, prefix: string): string {
    const id = this.nextId(prefix);
    this.parts.push({
      id,
      type,
      pos: [0, 0, 0],
      rot: [0, 0, 360],
      label,
      part_source: type === 'npn' ? undefined : 'library',
      wiring_helper: true,
    });
    this.added.push({ id, type, label, forPartId, reused: false, why });
    return id;
  }

  connect(netName: string, partId: string, pin: string) {
    let list = this.nets.get(netName);
    if (!list) {
      list = [];
      this.nets.set(netName, list);
    }
    if (!list.some(([id, p]) => id === partId && p === pin)) {
      list.push([partId, pin]);
    }
  }

  addOpen(partId: string, partLabel: string, pin: string, why: string, required = false) {
    this.openPins.push({ partId, partLabel, pin, why, required });
  }

  markInsulated(netName: string) {
    this.insulatedNets.add(netName);
  }

  toSpecNets(): SpecNet[] {
    const out: SpecNet[] = [];
    for (const [name, pins] of this.nets) {
      if (pins.length >= 2) {
        out.push(this.insulatedNets.has(name) ? { name, pins, insulated: true } : { name, pins });
      }
    }
    return out;
  }
}

function pinEndsOf(type: string, metas: Parts): [string, string] {
  const names = metas[type]?.pins.map(([n]) => n) ?? ['1', '2'];
  if (names.includes('Pin 0') && names.includes('Pin 1')) return ['Pin 0', 'Pin 1'];
  if (names.includes('0') && names.includes('1')) return ['0', '1'];
  if (names.includes('+') && names.includes('-')) return ['+', '-'];
  if (names.includes('A') && names.includes('K')) return ['A', 'K'];
  if (names.includes('anode') && names.includes('cathode')) return ['anode', 'cathode'];
  return [names[0] ?? '1', names[1] ?? '2'];
}

function diodePinsOf(type: string, metas: Parts): { anode: string; cathode: string } {
  const names = metas[type]?.pins.map(([n]) => n) ?? ['K', 'A'];
  if (names.includes('A') && names.includes('K')) return { anode: 'A', cathode: 'K' };
  if (names.includes('anode') && names.includes('cathode')) return { anode: 'anode', cathode: 'cathode' };
  return { cathode: names[0] ?? '1', anode: names[1] ?? '2' };
}

function ledPinsOf(type: string, metas: Parts): { anode: string; cathode: string } {
  const names = metas[type]?.pins.map(([n]) => n) ?? ['K', 'A'];
  if (names.includes('A') && names.includes('K')) return { anode: 'A', cathode: 'K' };
  return { anode: 'anode', cathode: 'cathode' };
}

function shortPartName(type: string, metas: Parts): string {
  return metas[type]?.name ?? type;
}

function isLibraryPart(type: string): boolean {
  return /^(kc-|af-|mb-|sf-)/.test(type);
}

function buildLibraryMeta(parts: SpecPart[]): Spec['library'] {
  const libTypes = [...new Set(parts.filter(p => p.part_source === 'library' || isLibraryPart(p.type)).map(p => p.type))].sort();
  if (libTypes.length === 0) return undefined;
  return {
    format: 'wire-studio-library-v1',
    note: 'Parts marked part_source: "library" come from the built-in parts library.',
    parts: libTypes,
  };
}

function takeReusable(
  instances: UserInstance[],
  families: readonly string[],
  forPartId: string,
  why: string,
  nb: NetBuilder,
  labelOverride?: string,
): UserInstance | undefined {
  const found = instances.find(item => !item.consumed && families.includes(item.info.family));
  if (!found) return undefined;
  found.consumed = true;
  if (labelOverride) {
    const part = nb.parts.find(p => p.id === found.id);
    if (part) part.label = labelOverride;
  }
  nb.added.push({
    id: found.id,
    type: found.type,
    label: labelOverride ?? found.name,
    forPartId,
    reused: true,
    why,
  });
  return found;
}

function buildMicroPythonProgram(
  board: BoardProfile,
  pinAssignments: { label: string; kind: string; pins: Record<string, string> }[],
): WiringProgram | null {
  if (pinAssignments.length === 0) return null;
  const lines: string[] = [
    `# ${PROGRAM_DISCLAIMER}`,
    `# Board: ${board.name}`,
    'from machine import Pin, ADC, I2C, SPI',
    'import time',
    '',
  ];
  const pinExpr = (pinName: string): string => {
    const gp = /^GP(\d+)$/.exec(pinName);
    if (gp) return gp[1];
    return JSON.stringify(pinName);
  };
  let idx = 0;
  for (const item of pinAssignments) {
    idx++;
    lines.push(`# ${item.label}`);
    if (item.kind === 'led' || item.kind === 'buzzer' || item.kind === 'relay' || item.kind === 'motor') {
      const p = item.pins.sig;
      lines.push(`out_${idx} = Pin(${pinExpr(p)}, Pin.OUT)`);
    } else if (item.kind === 'switch') {
      for (const [k, p] of Object.entries(item.pins)) {
        lines.push(`sw_${idx}_${k} = Pin(${pinExpr(p)}, Pin.IN, Pin.PULL_UP)`);
      }
    } else if (item.kind === 'potentiometer') {
      lines.push(`knob_${idx} = ADC(Pin(${pinExpr(item.pins.adc)}))`);
    } else if (item.kind === 'display-i2c') {
      lines.push(`i2c_${idx} = I2C(0, sda=Pin(${pinExpr(item.pins.sda)}), scl=Pin(${pinExpr(item.pins.scl)}))`);
      lines.push(`print("I2C devices:", [hex(a) for a in i2c_${idx}.scan()])`);
    } else if (item.kind === 'display-spi') {
      lines.push(
        `spi_${idx} = SPI(0, sck=Pin(${pinExpr(item.pins.sck)}), mosi=Pin(${pinExpr(item.pins.mosi)})${item.pins.miso ? `, miso=Pin(${pinExpr(item.pins.miso)})` : ''})`,
      );
      lines.push(`cs_${idx} = Pin(${pinExpr(item.pins.cs)}, Pin.OUT, value=1)`);
      if (item.pins.dc) lines.push(`dc_${idx} = Pin(${pinExpr(item.pins.dc)}, Pin.OUT)`);
      if (item.pins.rst) lines.push(`rst_${idx} = Pin(${pinExpr(item.pins.rst)}, Pin.OUT, value=1)`);
    } else if (item.kind === 'display-neopixel') {
      lines.push(`neopixel_pin_${idx} = Pin(${pinExpr(item.pins.din)}, Pin.OUT)`);
    } else if (item.kind === 'sensor-i2s' || item.kind === 'audio-i2s') {
      lines.push(
        `# I2S pins: BCLK=${item.pins.bclk}, WS=${item.pins.ws}, DATA=${item.pins.dout ?? item.pins.din}`,
      );
    } else if (item.kind === 'sensor-i2c' || item.kind === 'module-i2c' || item.kind === 'driver-i2c') {
      lines.push(`i2c_${idx} = I2C(0, sda=Pin(${pinExpr(item.pins.sda)}), scl=Pin(${pinExpr(item.pins.scl)}))`);
    } else if (item.kind === 'sensor-onewire' || item.kind === 'sensor-digital') {
      lines.push(`sen_${idx} = Pin(${pinExpr(item.pins.data)}, Pin.IN, Pin.PULL_UP)`);
    } else if (item.kind === 'sensor-joystick') {
      lines.push(`joy_x_${idx} = ADC(Pin(${pinExpr(item.pins.x)})); joy_y_${idx} = ADC(Pin(${pinExpr(item.pins.y)}))`);
      lines.push(`joy_sw_${idx} = Pin(${pinExpr(item.pins.sw)}, Pin.IN, Pin.PULL_UP)`);
    } else if (item.kind === 'driver-hbridge') {
      lines.push(`in1_${idx} = Pin(${pinExpr(item.pins.in1)}, Pin.OUT); in2_${idx} = Pin(${pinExpr(item.pins.in2)}, Pin.OUT)`);
    } else if (item.kind === 'driver-stepper') {
      lines.push(`step_${idx} = Pin(${pinExpr(item.pins.step)}, Pin.OUT); dir_${idx} = Pin(${pinExpr(item.pins.dir)}, Pin.OUT)`);
    } else if (item.kind === 'module-spi') {
      lines.push(`spi_${idx} = SPI(0, sck=Pin(${pinExpr(item.pins.sck)}), mosi=Pin(${pinExpr(item.pins.mosi)}), miso=Pin(${pinExpr(item.pins.miso)}))`);
      lines.push(`cs_${idx} = Pin(${pinExpr(item.pins.cs)}, Pin.OUT, value=1)`);
    }
  }
  lines.push('', 'while True:', '    time.sleep_ms(200)');
  return {
    filename: 'main.py',
    language: 'micropython',
    code: lines.join('\n') + '\n',
    disclaimer: PROGRAM_DISCLAIMER,
  };
}

/** Suggests a smaller subset of picks when too many pins/parts were requested. */
function trimClosestPicks(picks: readonly PickItem[], metas: Parts, board?: BoardProfile): PickItem[] | undefined {
  if (!board) return undefined;
  const maxPins = board.gpioPins.length;
  let used = 0;
  const kept: PickItem[] = [];
  for (const item of picks) {
    if (item.count <= 0) continue;
    const meta = metas[item.type];
    if (!meta) continue;
    const info = inspectPartWiring(item.type, meta.kind ?? 'other', meta);
    if (info.isBoard) {
      kept.push({ type: item.type, count: 1 });
      continue;
    }
    const perPart = Math.max(0, (info.minGpio ?? 0) + (info.minAdc ?? 0));
    let count = 0;
    for (let i = 0; i < item.count; i++) {
      if (used + perPart <= maxPins) {
        used += perPart;
        count++;
      }
    }
    if (count > 0) kept.push({ type: item.type, count });
  }
  return kept.length > 0 ? kept : undefined;
}

/** Plans a complete wired Spec from any list of picked catalog part types and counts. */
export function planCircuit(
  rawPicks: readonly PickItem[],
  metas: Parts,
  options: WirePlanOptions = {},
): WirePlanResult {
  const picks = rawPicks.filter(item => item.count > 0);
  if (picks.length === 0) {
    return { ok: false, error: 'Pick at least one part to wire.' };
  }

  // 1. Inspect every picked part and refuse invalid/unknown/mains/unproven parts honestly.
  const instances: UserInstance[] = [];
  const usedUserIds = new Set<string>();
  const prefixSeq: Record<string, number> = {};
  for (const item of picks) {
    const meta = metas[item.type];
    if (!meta) {
      return { ok: false, error: `Part "${item.type}" is not in the catalog.` };
    }
    const kind = meta.kind ?? (BOARD_PROFILES[item.type] ? 'board' : item.type === 'ne555' ? 'ic' : item.type === 'npn' ? 'transistor' : item.type === 'led' ? 'led' : item.type === 'resistor' ? 'resistor' : item.type === 'ecap' ? 'capacitor' : item.type === 'st7789' ? 'display' : item.type === 'inmp441' ? 'sensor' : item.type === 'charger' ? 'power' : 'other');
    const info = inspectPartWiring(item.type, kind, meta);
    const label = shortPartName(item.type, metas);
    if (info.status !== 'works') {
      return {
        ok: false,
        error: `${label}: ${info.reason}`,
        openPins: info.decidePins.map(pin => ({
          partId: item.type,
          partLabel: label,
          pin,
          why: info.reason,
          required: true,
        })),
      };
    }
    const prefix = kind === 'board' ? 'u' : kind === 'led' ? 'd' : kind === 'resistor' ? 'r' : kind === 'capacitor' ? 'c' : kind === 'switch' ? 'sw' : kind === 'relay' ? 'k' : kind === 'potentiometer' ? 'rv' : kind === 'connector' || kind === 'terminal' ? 'j' : kind === 'fuse' ? 'f' : kind === 'battery' ? 'bt' : kind === 'buzzer' ? 'bz' : kind === 'motor' ? 'm' : kind === 'display' ? 'disp' : kind === 'sensor' ? 'sen' : kind === 'diode' ? 'di' : kind === 'transistor' ? 'q' : kind === 'ic' ? 'ic' : kind === 'power' ? 'pwr' : 'p';
    for (let i = 0; i < item.count; i++) {
      let n = (prefixSeq[prefix] ?? 0) + 1;
      let id = `${prefix}${n}`;
      while (usedUserIds.has(id)) {
        n++;
        id = `${prefix}${n}`;
      }
      prefixSeq[prefix] = n;
      usedUserIds.add(id);
      instances.push({
        id,
        type: item.type,
        name: item.count > 1 ? `${label} #${i + 1}` : label,
        kind,
        info,
      });
    }
  }

  // 2. Check board count and whether a board is required.
  const boards = instances.filter(item => item.info.isBoard);
  if (boards.length > 1) {
    return {
      ok: false,
      error: `Pick one controller board at a time (you picked ${boards.map(b => b.name).join(' and ')}).`,
    };
  }

  const needsBoardItems = instances.filter(item => item.info.needsBoard);
  let suggestedBoard: string | undefined;
  if (boards.length === 0 && needsBoardItems.length > 0) {
    const pickBoard = options.defaultBoard && BOARD_PROFILES[options.defaultBoard] ? options.defaultBoard : HELPERS.defaultBoard;
    if (!options.autoAddBoard) {
      const uniqueNames = [...new Set(needsBoardItems.map(item => item.name))];
      const names = uniqueNames.slice(0, 2).join(' and ');
      const verb = uniqueNames.length === 1 ? 'needs' : 'need';
      return {
        ok: false,
        error: `${names} ${verb} a controller board to run. Add a Pico 2 W or QT Py.`,
        suggestedBoard: pickBoard,
      };
    }
    const boardMeta = metas[pickBoard];
    const boardInfo = inspectPartWiring(pickBoard, 'board', boardMeta);
    const addedBoard: UserInstance = {
      id: 'u1',
      type: pickBoard,
      name: shortPartName(pickBoard, metas),
      kind: 'board',
      info: boardInfo,
    };
    instances.unshift(addedBoard);
    boards.push(addedBoard);
    suggestedBoard = pickBoard;
  }

  // 3. Check power-source conflicts and coin-cell current limits upfront.
  const batteries = instances.filter(item => item.kind === 'battery' || item.info.family === 'battery-coin');
  if (batteries.length > 1) {
    return {
      ok: false,
      error: 'Pick one battery holder at a time. Combining batteries needs cell matching and balancing.',
    };
  }
  const usbInputs = instances.filter(item => item.info.family === 'power-usbc');
  if (usbInputs.length > 1) {
    return {
      ok: false,
      error: 'Pick one USB-C power input at a time — two supplies wired together can fight each other.',
    };
  }
  if (batteries.length === 1 && usbInputs.length === 1 && !instances.some(i => i.info.family === 'power-boost' || i.info.family === 'power-charger')) {
    return {
      ok: false,
      error: 'Two power sources (battery holder and USB-C) without a charger board can push current into each other. Pick one supply or add a PowerBoost 1000C.',
    };
  }

  // Check I2C address clashes across the whole pile.
  const i2cSeen = new Map<number, UserInstance>();
  for (const inst of instances) {
    if (inst.info.i2cAddress !== undefined) {
      const prev = i2cSeen.get(inst.info.i2cAddress);
      if (prev) {
        const hex = `0x${inst.info.i2cAddress.toString(16).toUpperCase()}`;
        return {
          ok: false,
          error: `Two parts (${prev.name.replace(/ #\d+$/, '')} and ${inst.name.replace(/ #\d+$/, '')}) use the same shared wire address (${hex}) and would talk over each other. Pick just one, or add a 4-port I2C switcher.`,
        };
      }
      i2cSeen.set(inst.info.i2cAddress, inst);
    }
  }

  // Check coin cell current limit before wiring.
  const singleBattery = batteries[0];
  const batterySpec = singleBattery
    ? BATTERY_TABLE[singleBattery.type] ??
      (POWER_MODULE_TABLE[singleBattery.type]?.role === 'coin'
        ? { chemistry: 'coin' as const, voltageV: 3.0, maxMa: 20, needsProtectedBoard: false, source: POWER_MODULE_TABLE[singleBattery.type].source }
        : undefined)
    : undefined;
  const totalDrawEstimate = instances.reduce((sum, item) => sum + (item.info.drawMa ?? 0), 0);
  if (batterySpec && batterySpec.chemistry === 'coin') {
    if (boards.length > 0 || totalDrawEstimate > batterySpec.maxMa) {
      const heaviest = [...instances].sort((a, b) => (b.info.drawMa ?? 0) - (a.info.drawMa ?? 0))[0];
      return {
        ok: false,
        error: `A 3 V coin cell gives at most ${batterySpec.maxMa} mA and cannot power ${heaviest.name} (~${totalDrawEstimate} mA total). Use USB-C power or a 2xAA/3xAAA holder.`,
      };
    }
  }

  if (boards.length === 0) {
    return planBoardlessCircuit(instances, metas, options);
  }

  return planBoardCircuit(boards[0], instances, metas, picks, options, suggestedBoard);
}

/** Wires plain circuits that run without any microcontroller (NE555 blinker, LED+resistor, button+buzzer, motor+driver+diode, etc.). */
function planBoardlessCircuit(
  instances: UserInstance[],
  metas: Parts,
  options: WirePlanOptions,
): WirePlanResult {
  const nb = new NetBuilder();
  for (const inst of instances) {
    nb.addPart({
      id: inst.id,
      type: inst.type,
      pos: [0, 0, 0],
      rot: [0, 0, 360],
      label: inst.name,
      part_source: isLibraryPart(inst.type) ? 'library' : undefined,
    });
  }

  // Determine the power supply chain (always fused before bare brass per docs/POWER.md).
  const battery = instances.find(i => i.kind === 'battery' || i.info.family === 'battery-coin');
  const batSpec = battery
    ? BATTERY_TABLE[battery.type] ??
      (POWER_MODULE_TABLE[battery.type]?.role === 'coin'
        ? { chemistry: 'coin' as const, voltageV: 3.0, maxMa: 20, needsProtectedBoard: false, source: POWER_MODULE_TABLE[battery.type].source }
        : undefined)
    : undefined;
  const usbIn = instances.find(i => i.info.family === 'power-usbc');
  const boost = instances.find(i => i.info.family === 'power-boost');
  const charger = instances.find(i => i.info.family === 'power-charger');
  const dcdc = instances.find(i => i.info.family === 'power-dcdc-78xx');
  const linReg = instances.find(i => i.info.family === 'power-reg-5v' || i.info.family === 'power-reg-adj');
  const pwrStage = instances.find(i => i.info.family === 'power-boost-5v' || i.info.family === 'power-buck-5v' || i.info.family === 'power-powerswitch');
  const twoPinPort = !battery && !usbIn && !boost && !charger
    ? instances.find(i => (i.info.family === 'terminal' || i.info.family === 'connector-header') && metas[i.type].pins.length === 2)
    : undefined;

  let supplyV = 5;
  let supplyBudgetMa = 500;
  let railName = 'v5';
  let sourcePartId: string;
  let sourcePlusPin: string;
  let sourceGndPin: string;

  if (battery && batSpec) {
    battery.consumed = true;
    const coinMod = POWER_MODULE_TABLE[battery.type];
    if (batSpec.needsProtectedBoard) {
      // 18650 lithium holder MUST follow docs/POWER.md:
      // holder + --(sleeved)--> fast TR5 fuse --(sleeved)--> PowerBoost 1000C BAT, 5V --(sleeved)--> PTC polyfuse --> bare brass.
      const fastFuse = nb.addHelper(HELPERS.fuse, 'Fast TR5 cell fuse', battery.id, 'fast cell fuse directly on 18650 +', 'f');
      const prot = boost ?? charger;
      let protId: string;
      let protType: string;
      if (prot) {
        prot.consumed = true;
        protId = prot.id;
        protType = prot.type;
      } else {
        protType = HELPERS.protectedCharger;
        protId = nb.addHelper(protType, 'PowerBoost 1000C', battery.id, 'protects and boosts the 18650 holder', 'pwr');
      }
      const pm = POWER_MODULE_TABLE[protType];
      const batPin = pm?.pins.vbat ?? (protType === 'af-2465-powerboost-1000c' || protType === 'charger' ? 'BAT' : 'VBAT');
      const outPin = pm?.pins.vout ?? '5V';
      const gndPin = pm?.pins.gnd ?? 'GND';
      nb.connect('vbat_raw', battery.id, '+');
      nb.connect('vbat_raw', fastFuse, '1');
      nb.markInsulated('vbat_raw');
      nb.connect('vbat_fused', fastFuse, '2');
      nb.connect('vbat_fused', protId, batPin);
      nb.markInsulated('vbat_fused');
      nb.connect('gnd', battery.id, '-');
      nb.connect('gnd', protId, gndPin);
      nb.lines.push(`${battery.name}: + via sleeved fast fuse ${fastFuse} to ${protId} ${batPin}, 5 V via sleeved PTC fuse to rail, - to GND`);
      sourcePartId = protId;
      sourcePlusPin = outPin;
      sourceGndPin = gndPin;
      supplyV = 5;
      supplyBudgetMa = 500;
      railName = 'v5';
    } else {
      sourcePartId = battery.id;
      sourcePlusPin = coinMod?.pins.vout ?? '+';
      sourceGndPin = coinMod?.pins.gnd ?? '-';
      supplyV = batSpec.voltageV;
      supplyBudgetMa = batSpec.maxMa;
      railName = supplyV <= 3.6 ? 'v33' : 'v5';
      nb.lines.push(`${battery.name}: ${sourcePlusPin} through fuse to ${supplyV} V rail, ${sourceGndPin} to GND`);
    }
  } else if (boost) {
    boost.consumed = true;
    const pm = POWER_MODULE_TABLE[boost.type];
    sourcePartId = boost.id;
    sourcePlusPin = pm?.pins.vout ?? '5V';
    sourceGndPin = pm?.pins.gnd ?? 'GND';
    nb.lines.push(`${boost.name}: ${sourcePlusPin} output through fuse to 5 V rail, ${sourceGndPin} to GND`);
  } else if (charger) {
    charger.consumed = true;
    const pm = POWER_MODULE_TABLE[charger.type];
    sourcePartId = charger.id;
    sourcePlusPin = pm?.pins.vout ?? '5V';
    sourceGndPin = pm?.pins.gnd ?? 'GND';
    nb.lines.push(`${charger.name}: ${sourcePlusPin} through fuse to 5 V rail, ${sourceGndPin} to GND`);
  } else if (usbIn) {
    usbIn.consumed = true;
    const pm = POWER_MODULE_TABLE[usbIn.type];
    sourcePartId = usbIn.id;
    sourcePlusPin = pm?.pins.vout ?? 'VBUS';
    sourceGndPin = pm?.pins.gnd ?? 'GND';
    nb.lines.push(`${usbIn.name}: ${sourcePlusPin} through fuse to 5 V rail, ${sourceGndPin} to GND`);
  } else if (twoPinPort) {
    twoPinPort.consumed = true;
    sourcePartId = twoPinPort.id;
    sourcePlusPin = '2';
    sourceGndPin = '1';
    nb.lines.push(`${twoPinPort.name}: pin 2 (+5 V in) through fuse to 5 V rail, pin 1 to GND`);
  } else {
    sourcePartId = nb.addHelper(HELPERS.usbSupply, 'USB-C 5 V', instances[0].id, '5 V USB-C power input', 'usb');
    sourcePlusPin = 'VBUS';
    sourceGndPin = 'GND';
  }

  nb.connect('gnd', sourcePartId, sourceGndPin);

  // Put a fuse holder (or resettable PTC polyfuse for 18650 chain) immediately on supply plus before bare brass.
  const isProtectedLithium = Boolean(battery && batSpec?.needsProtectedBoard);
  const userFuse = takeReusable(instances, ['fuse'], sourcePartId, 'inline supply fuse', nb);
  const fuseId = userFuse
    ? userFuse.id
    : nb.addHelper(
        isProtectedLithium ? HELPERS.ptcFuse : HELPERS.fuse,
        isProtectedLithium ? '250mA PTC polyfuse' : 'Fuse 250 mA',
        sourcePartId,
        isProtectedLithium ? 'resettable output fuse after PowerBoost 1000C' : 'limits short-circuit current on bare brass',
        isProtectedLithium ? 'ptc' : 'f',
      );
  const preFuseNet = isProtectedLithium ? 'v5_boost' : 'vbus_in';
  nb.connect(preFuseNet, sourcePartId, sourcePlusPin);
  nb.connect(preFuseNet, fuseId, '1');
  if (isProtectedLithium) nb.markInsulated(preFuseNet);

  // Optional 78xx buck converter, linear voltage regulator (7805/78L05/LM317 with two capacitors), or power stage right after the fuse,
  // followed by an on/off slide switch in the plus line (Rule 1b).
  let postFusePart = fuseId;
  let postFusePin = '2';
  if (linReg) {
    linReg.consumed = true;
    const isAdj = linReg.info.family === 'power-reg-adj';
    nb.connect('vin_reg', fuseId, '2');
    nb.connect('vin_reg', linReg.id, 'IN');
    const cIn = takeReusable(instances, ['cap-ceramic', 'cap-electrolytic'], linReg.id, 'input smoothing capacitor', nb, '100 nF');
    const cInId = cIn ? cIn.id : nb.addHelper(HELPERS.capacitor, '100 nF', linReg.id, 'input smoothing capacitor', 'c');
    const [cia, cib] = pinEndsOf(cIn?.type ?? HELPERS.capacitor, metas);
    nb.connect('vin_reg', cInId, cia);
    nb.connect('gnd', cInId, cib);
    railName = 'v5';
    supplyV = 5;
    postFusePart = linReg.id;
    postFusePin = 'OUT';
    const cOut = takeReusable(instances, ['cap-ceramic', 'cap-electrolytic'], linReg.id, 'output smoothing capacitor', nb, '100 nF');
    const cOutId = cOut ? cOut.id : nb.addHelper(HELPERS.capacitor, '100 nF', linReg.id, 'output smoothing capacitor', 'c');
    const [coa, cob] = pinEndsOf(cOut?.type ?? HELPERS.capacitor, metas);
    nb.connect(railName, cOutId, coa);
    nb.connect('gnd', cOutId, cob);
    if (isAdj) {
      const r1Id = nb.addHelper(HELPERS.resistor, '240 ohm', linReg.id, 'sets 5 V output', 'r');
      const r2Id = nb.addHelper(HELPERS.resistor, '720 ohm', linReg.id, 'sets 5 V output', 'r');
      const nAdj = nb.nextNet('adj');
      nb.connect(railName, r1Id, '1');
      nb.connect(nAdj, r1Id, '2');
      nb.connect(nAdj, linReg.id, 'ADJ');
      nb.connect(nAdj, r2Id, '1');
      nb.connect('gnd', r2Id, '2');
      nb.lines.push(`${linReg.name}: set to steady 5 V with two resistors and two smoothing capacitors`);
    } else {
      nb.connect('gnd', linReg.id, 'GND');
      nb.lines.push(`${linReg.name}: steps input power to steady 5 V with an input capacitor and an output capacitor`);
    }
  } else if (dcdc) {
    dcdc.consumed = true;
    nb.connect('v5_in', fuseId, '2');
    nb.connect('v5_in', dcdc.id, '1');
    nb.connect('gnd', dcdc.id, '2');
    railName = supplyV > 5.5 ? 'v5' : 'v33';
    supplyV = supplyV > 5.5 ? 5 : 3.3;
    postFusePart = dcdc.id;
    postFusePin = '3';
    nb.lines.push(`${dcdc.name}: pin 1 (Vin) from fused input, pin 2 to GND, pin 3 to regulated ${supplyV} V rail`);
  } else if (supplyV > 5.5) {
    const regId = nb.addHelper(HELPERS.dcdc5v, '5 V buck regulator', sourcePartId, 'steps 9 V battery down to regulated 5 V', 'reg');
    nb.connect('v9_in', fuseId, '2');
    nb.connect('v9_in', regId, '1');
    nb.connect('gnd', regId, '2');
    railName = 'v5';
    supplyV = 5;
    postFusePart = regId;
    postFusePin = '3';
    nb.lines.push(`9 V battery stepped down via ${regId} (pin 1 Vin, pin 2 GND, pin 3 regulated 5 V)`);
  } else if (pwrStage) {
    pwrStage.consumed = true;
    const pm = POWER_MODULE_TABLE[pwrStage.type];
    nb.connect('v5_in', fuseId, '2');
    nb.connect('v5_in', pwrStage.id, pm.pins.vin!);
    nb.connect('gnd', pwrStage.id, pm.pins.gnd);
    postFusePart = pwrStage.id;
    postFusePin = pm.pins.vout!;
    nb.lines.push(`${pwrStage.name}: ${pm.pins.vin} from fuse, ${pm.pins.vout} to ${supplyV} V rail, ${pm.pins.gnd} to GND`);
  }
  const hasUserSwitch = instances.some(i => !i.consumed && (i.info.family === 'switch-tactile' || i.info.family === 'switch-spdt'));
  const hasNe555 = instances.some(i => i.info.family === 'ic-ne555');
  if (!hasUserSwitch || hasNe555) {
    const swId = nb.addHelper(HELPERS.powerSwitch, 'On/off switch', sourcePartId, 'on/off power switch in the plus line', 'sw');
    const preSwNet = `${railName}_pre_sw`;
    nb.connect(preSwNet, postFusePart, postFusePin);
    nb.connect(preSwNet, swId, '2');
    nb.connect(railName, swId, '1');
    nb.lines.push('On/off slide switch: inline in the plus line after the fuse');
  } else {
    nb.connect(railName, postFusePart, postFusePin);
  }
  if (userFuse) {
    nb.lines.push(`${userFuse.name}: inline between power input and ${railName}`);
  }

  // NE555 standalone astable blinker!
  const ne555 = instances.find(i => i.info.family === 'ic-ne555');
  if (ne555) {
    if (supplyV < 4.5) {
      return {
        ok: false,
        error: `NE555 needs at least 4.5 V (your supply is ${supplyV} V). Use USB-C 5 V or a 3xAAA holder.`,
      };
    }
    ne555.consumed = true;
    const r1 = takeReusable(instances, ['resistor-2pin'], ne555.id, '555 timing resistor R1 (10 kOhm)', nb, '10 kOhm');
    const r1Id = r1 ? r1.id : nb.addHelper(HELPERS.resistor, '10 kOhm', ne555.id, '555 timing R1', 'r');
    const r2 = takeReusable(instances, ['resistor-2pin'], ne555.id, '555 timing resistor R2 (47 kOhm)', nb, '47 kOhm');
    const r2Id = r2 ? r2.id : nb.addHelper(HELPERS.resistor, '47 kOhm', ne555.id, '555 timing R2', 'r');
    const ct = takeReusable(instances, ['cap-electrolytic', 'cap-ceramic'], ne555.id, '555 timing capacitor (10 uF)', nb, '10 uF');
    const ctId = ct ? ct.id : nb.addHelper(HELPERS.ecap, '10 uF', ne555.id, '555 timing capacitor', 'c');
    const rl = takeReusable(instances, ['resistor-2pin'], ne555.id, 'LED current limiter (330 ohm)', nb, '330 ohm');
    const rlId = rl ? rl.id : nb.addHelper(HELPERS.resistor, '330 ohm', ne555.id, 'LED current limiter', 'r');
    const led = takeReusable(instances, ['led-2pin'], ne555.id, 'blinker LED', nb);
    const ledId = led ? led.id : nb.addHelper(HELPERS.led, 'LED 5 mm', ne555.id, 'blinker output LED', 'd');

    const [r1a, r1b] = pinEndsOf(r1?.type ?? HELPERS.resistor, metas);
    const [r2a, r2b] = pinEndsOf(r2?.type ?? HELPERS.resistor, metas);
    const [cta, ctb] = pinEndsOf(ct?.type ?? HELPERS.ecap, metas);
    const [rla, rlb] = pinEndsOf(rl?.type ?? HELPERS.resistor, metas);
    const lp = ledPinsOf(led?.type ?? HELPERS.led, metas);

    nb.connect(railName, ne555.id, 'Vcc Supply Voltage');
    nb.connect(railName, ne555.id, 'Reset');
    nb.connect(railName, r1Id, r1a);
    nb.connect('gnd', ne555.id, 'Ground');
    nb.connect('gnd', ctId, ctb);
    nb.connect('gnd', ledId, lp.cathode);

    const nDis = nb.nextNet('dis');
    nb.connect(nDis, ne555.id, 'Discharge');
    nb.connect(nDis, r1Id, r1b);
    nb.connect(nDis, r2Id, r2a);

    const nTrig = nb.nextNet('trig');
    nb.connect(nTrig, ne555.id, 'Trigger');
    nb.connect(nTrig, ne555.id, 'Threshold');
    nb.connect(nTrig, r2Id, r2b);
    nb.connect(nTrig, ctId, cta);

    const nOut = nb.nextNet('out');
    nb.connect(nOut, ne555.id, 'Output');
    nb.connect(nOut, rlId, rla);

    const nLed = nb.nextNet('led');
    nb.connect(nLed, rlId, rlb);
    nb.connect(nLed, ledId, lp.anode);

    nb.addOpen(ne555.id, ne555.name, 'Control Voltage', 'optional filter pin (0.01 uF to GND optional)', false);
    nb.lines.push(`${ne555.name}: astable blinker on ${supplyV} V driving ${ledId} through 330 ohm resistor`);
  }

  // Optional series switch gating the active rail for loads (LEDs, buzzers, motors).
  let switchedRail = railName;
  const switches = instances.filter(i => !i.consumed && (i.info.family === 'switch-tactile' || i.info.family === 'switch-spdt'));
  for (const sw of switches) {
    sw.consumed = true;
    const nextRail = nb.nextNet('sw');
    if (sw.info.family === 'switch-tactile') {
      nb.connect(switchedRail, sw.id, '1');
      nb.connect(nextRail, sw.id, '2');
      nb.lines.push(`${sw.name}: switches ${switchedRail} to ${nextRail} (press to turn on)`);
    } else {
      nb.connect(switchedRail, sw.id, '2');
      nb.connect(nextRail, sw.id, '3');
      nb.addOpen(sw.id, sw.name, '1', 'off-position throw', false);
      nb.lines.push(`${sw.name}: pin 2 (common) from ${switchedRail}, pin 3 to switched load`);
    }
    switchedRail = nextRail;
  }

  // Remaining LEDs, buzzers, motors, NPN drivers.
  let anyLoad = Boolean(ne555);
  for (const inst of instances) {
    if (inst.consumed) continue;
    if (inst.info.family === 'led-2pin') {
      inst.consumed = true;
      anyLoad = true;
      const rVal = supplyV <= 3.3 ? '150 ohm' : '330 ohm';
      const reused = takeReusable(instances, ['resistor-2pin'], inst.id, `series current limiter (${rVal})`, nb, rVal);
      const rId = reused ? reused.id : nb.addHelper(HELPERS.resistor, rVal, inst.id, 'LED current limiter', 'r');
      const [ra, rb] = pinEndsOf(reused?.type ?? HELPERS.resistor, metas);
      const lp = ledPinsOf(inst.type, metas);
      const nMid = nb.nextNet('led');
      nb.connect(switchedRail, rId, ra);
      nb.connect(nMid, rId, rb);
      nb.connect(nMid, inst.id, lp.anode);
      nb.connect('gnd', inst.id, lp.cathode);
      nb.lines.push(`${inst.name}: anode (long leg) to ${switchedRail} through ${reused ? 'your' : 'a'} ${rVal} resistor, cathode to GND`);
    } else if (inst.info.family === 'led-rgb') {
      inst.consumed = true;
      anyLoad = true;
      nb.connect('gnd', inst.id, 'K');
      for (const ch of ['R', 'G', 'B'] as const) {
        const reused = takeReusable(instances, ['resistor-2pin'], inst.id, `RGB ${ch} current limiter (330 ohm)`, nb, '330 ohm');
        const rId = reused ? reused.id : nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, `RGB ${ch} limiter`, 'r');
        const [ra, rb] = pinEndsOf(reused?.type ?? HELPERS.resistor, metas);
        const nCh = nb.nextNet(`rgb_${ch.toLowerCase()}`);
        nb.connect(switchedRail, rId, ra);
        nb.connect(nCh, rId, rb);
        nb.connect(nCh, inst.id, ch);
      }
      nb.lines.push(`${inst.name}: R, G, B each via 330 ohm to ${switchedRail}, common cathode K to GND`);
    } else if (inst.info.family === 'buzzer') {
      inst.consumed = true;
      anyLoad = true;
      const reused = takeReusable(instances, ['resistor-2pin'], inst.id, 'series buzzer resistor (330 ohm)', nb, '330 ohm');
      const rId = reused ? reused.id : nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, 'buzzer current limiter', 'r');
      const [ra, rb] = pinEndsOf(reused?.type ?? HELPERS.resistor, metas);
      const nMid = nb.nextNet('bz');
      nb.connect(switchedRail, rId, ra);
      nb.connect(nMid, rId, rb);
      nb.connect(nMid, inst.id, '+');
      nb.connect('gnd', inst.id, '-');
      nb.lines.push(`${inst.name}: + to ${switchedRail} through ${reused ? 'your' : 'a'} 330 ohm resistor, - to GND`);
    } else if (inst.info.family === 'motor-dc') {
      inst.consumed = true;
      anyLoad = true;
      const [mA, mB] = pinEndsOf(inst.type, metas);
      const reusedDiode = takeReusable(instances, ['diode-2pin', 'diode-to220'], inst.id, 'motor flyback diode', nb);
      const dId = reusedDiode ? reusedDiode.id : nb.addHelper(HELPERS.diode, '1N4007 flyback', inst.id, 'protects against motor kickback', 'di');
      const dp = diodePinsOf(reusedDiode?.type ?? HELPERS.diode, metas);
      const reusedQ = takeReusable(instances, ['transistor-npn'], inst.id, 'low-side motor driver', nb);
      if (reusedQ) {
        const rb = takeReusable(instances, ['resistor-2pin'], reusedQ.id, 'transistor base resistor (1 kOhm)', nb, '1 kOhm');
        const rbId = rb ? rb.id : nb.addHelper(HELPERS.resistor, '1 kOhm', reusedQ.id, 'base current limiter', 'r');
        const [rba, rbb] = pinEndsOf(rb?.type ?? HELPERS.resistor, metas);
        const nCol = nb.nextNet('mot');
        const nBase = nb.nextNet('base');
        nb.connect(railName, inst.id, mA);
        nb.connect(railName, dId, dp.cathode);
        nb.connect(nCol, inst.id, mB);
        nb.connect(nCol, dId, dp.anode);
        nb.connect(nCol, reusedQ.id, 'C');
        nb.connect('gnd', reusedQ.id, 'E');
        nb.connect(switchedRail, rbId, rba);
        nb.connect(nBase, rbId, rbb);
        nb.connect(nBase, reusedQ.id, 'B');
        nb.lines.push(`${inst.name}: driven by ${reusedQ.name} with flyback diode ${dId}`);
      } else {
        nb.connect(switchedRail, inst.id, mA);
        nb.connect(switchedRail, dId, dp.cathode);
        nb.connect('gnd', inst.id, mB);
        nb.connect('gnd', dId, dp.anode);
        nb.lines.push(`${inst.name}: ${mA} to ${switchedRail}, ${mB} to GND, with flyback diode ${dId} across motor`);
      }
    } else if (inst.info.family === 'motor-speed-board') {
      inst.consumed = true;
      anyLoad = true;
      const reusedMot = takeReusable(instances, ['motor-dc'], inst.id, 'DC motor', nb);
      const motId = reusedMot ? reusedMot.id : nb.addHelper('n20-gearmotor', 'N20 gearmotor', inst.id, 'DC motor driven by 1803BK speed board', 'm');
      const [mA, mB] = pinEndsOf(reusedMot?.type ?? 'n20-gearmotor', metas);
      const rLimId = nb.addHelper('kc-r-axial-din0414-l11-9', '10 ohm 2W current limit', inst.id, 'caps stalled motor inside 500 mA USB budget', 'r');
      const [ra, rb] = pinEndsOf('kc-r-axial-din0414-l11-9', metas);
      const nPlus = nb.nextNet('mp');
      const nLim = nb.nextNet('mlim');
      const nMinus = nb.nextNet('mm');
      nb.connect(railName, inst.id, 'Power+');
      nb.connect('gnd', inst.id, 'Power-');
      nb.connect(nPlus, inst.id, 'Motor+');
      nb.connect(nPlus, rLimId, ra);
      nb.connect(nLim, rLimId, rb);
      nb.connect(nLim, motId, mA);
      nb.connect(nMinus, inst.id, 'Motor-');
      nb.connect(nMinus, motId, mB);
      nb.lines.push(`${inst.name}: Power+/Power- on 5 V, Motor+ through 10 ohm 2 W limiter to ${motId} ${mA}, Motor- to ${mB}. Check the labels printed under your board before you solder.`);
    }
  }

  // Remaining decoupling capacitors, diodes, resistors, NPN, 2-pin terminals.
  for (const inst of instances) {
    if (inst.consumed) continue;
    if (inst.info.family === 'cap-electrolytic' || inst.info.family === 'cap-ceramic') {
      inst.consumed = true;
      const [pa, pb] = pinEndsOf(inst.type, metas);
      nb.connect(railName, inst.id, pa);
      nb.connect('gnd', inst.id, pb);
      nb.lines.push(`${inst.name}: decoupling across ${railName} (${pa}) and GND (${pb})`);
    } else if (inst.info.family === 'diode-2pin' || inst.info.family === 'diode-to220') {
      inst.consumed = true;
      const dp = diodePinsOf(inst.type, metas);
      nb.connect(railName, inst.id, dp.cathode);
      nb.connect('gnd', inst.id, dp.anode);
      nb.lines.push(`${inst.name}: reverse-voltage protection clamp (K to ${railName}, A to GND)`);
    } else if (inst.info.family === 'resistor-2pin') {
      inst.consumed = true;
      anyLoad = true;
      const ledId = nb.addHelper(HELPERS.led, 'LED 5 mm', inst.id, 'indicator LED for your resistor', 'd');
      const [ra, rb] = pinEndsOf(inst.type, metas);
      const lp = ledPinsOf(HELPERS.led, metas);
      const nMid = nb.nextNet('led');
      nb.connect(switchedRail, inst.id, ra);
      nb.connect(nMid, inst.id, rb);
      nb.connect(nMid, ledId, lp.anode);
      nb.connect('gnd', ledId, lp.cathode);
      nb.lines.push(`${inst.name}: wired in series with an indicator LED on ${switchedRail}`);
    } else if (inst.info.family === 'transistor-npn') {
      inst.consumed = true;
      anyLoad = true;
      const rbId = nb.addHelper(HELPERS.resistor, '10 kOhm', inst.id, 'control resistor', 'r');
      const rlId = nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, 'light current limiter', 'r');
      const ledId = nb.addHelper(HELPERS.led, 'LED 5 mm', inst.id, 'switched light', 'd');
      const [rba, rbb] = pinEndsOf(HELPERS.resistor, metas);
      const [rla, rlb] = pinEndsOf(HELPERS.resistor, metas);
      const lp = ledPinsOf(HELPERS.led, metas);
      const nBase = nb.nextNet('base');
      const nCol = nb.nextNet('col');
      const nLed = nb.nextNet('led');
      nb.connect(switchedRail, rbId, rba);
      nb.connect(nBase, rbId, rbb);
      nb.connect(nBase, inst.id, 'B');
      nb.connect('gnd', inst.id, 'E');
      nb.connect(railName, rlId, rla);
      nb.connect(nLed, rlId, rlb);
      nb.connect(nLed, ledId, lp.anode);
      nb.connect(nCol, ledId, lp.cathode);
      nb.connect(nCol, inst.id, 'C');
      nb.lines.push(`${inst.name}: switches an indicator light on ${railName} through a 10 kOhm resistor`);
    } else if (inst.info.family === 'transistor-pnp') {
      inst.consumed = true;
      anyLoad = true;
      const rbId = nb.addHelper(HELPERS.resistor, '10 kOhm', inst.id, 'control resistor', 'r');
      const rlId = nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, 'light current limiter', 'r');
      const ledId = nb.addHelper(HELPERS.led, 'LED 5 mm', inst.id, 'switched light', 'd');
      const [rba, rbb] = pinEndsOf(HELPERS.resistor, metas);
      const [rla, rlb] = pinEndsOf(HELPERS.resistor, metas);
      const lp = ledPinsOf(HELPERS.led, metas);
      const nBase = nb.nextNet('base');
      const nCol = nb.nextNet('col');
      const nLed = nb.nextNet('led');
      nb.connect(switchedRail, inst.id, 'E');
      nb.connect(nBase, inst.id, 'B');
      nb.connect(nBase, rbId, rba);
      nb.connect('gnd', rbId, rbb);
      nb.connect(nCol, inst.id, 'C');
      nb.connect(nCol, rlId, rla);
      nb.connect(nLed, rlId, rlb);
      nb.connect(nLed, ledId, lp.anode);
      nb.connect('gnd', ledId, lp.cathode);
      nb.lines.push(`${inst.name}: switches an indicator light from the plus side through a 10 kOhm resistor`);
    } else if (inst.info.family === 'transistor-mosfet') {
      inst.consumed = true;
      anyLoad = true;
      const rgId = nb.addHelper(HELPERS.resistor, '220 ohm', inst.id, 'gate resistor', 'r');
      const rlId = nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, 'light current limiter', 'r');
      const ledId = nb.addHelper(HELPERS.led, 'LED 5 mm', inst.id, 'switched light', 'd');
      const [rga, rgb] = pinEndsOf(HELPERS.resistor, metas);
      const [rla, rlb] = pinEndsOf(HELPERS.resistor, metas);
      const lp = ledPinsOf(HELPERS.led, metas);
      const nGate = nb.nextNet('gate');
      const nDrn = nb.nextNet('drain');
      const nLed = nb.nextNet('led');
      nb.connect(switchedRail, rgId, rga);
      nb.connect(nGate, rgId, rgb);
      nb.connect(nGate, inst.id, 'G');
      nb.connect('gnd', inst.id, 'S');
      nb.connect(railName, rlId, rla);
      nb.connect(nLed, rlId, rlb);
      nb.connect(nLed, ledId, lp.anode);
      nb.connect(nDrn, ledId, lp.cathode);
      nb.connect(nDrn, inst.id, 'D');
      nb.lines.push(`${inst.name}: switches an indicator light on ${railName} through a 220 ohm resistor`);
    } else if (inst.info.family === 'ref-tl431') {
      inst.consumed = true;
      anyLoad = true;
      const rVal = supplyV <= 3.6 ? '330 ohm' : '1 kOhm';
      const rId = nb.addHelper(HELPERS.resistor, rVal, inst.id, 'sets reference current', 'r');
      const [ra, rb] = pinEndsOf(HELPERS.resistor, metas);
      const nRef = nb.nextNet('ref25');
      nb.connect(switchedRail, rId, ra);
      nb.connect(nRef, rId, rb);
      nb.connect(nRef, inst.id, 'K');
      nb.connect(nRef, inst.id, 'REF');
      nb.connect('gnd', inst.id, 'A');
      nb.lines.push(`${inst.name}: holds a steady 2.5 V reference through a ${rVal} resistor`);
    } else if (inst.info.family === 'terminal' || inst.info.family === 'connector-header') {
      inst.consumed = true;
      nb.connect('gnd', inst.id, '1');
      nb.connect(railName, inst.id, '2');
      nb.lines.push(`${inst.name}: pin 1 to GND, pin 2 to ${railName}`);
    }
  }

  // If the pile only contained power/fuse/cap/switch without any load yet, add a real indicator LED + 330 ohm resistor.
  if (!anyLoad) {
    const rVal = supplyV <= 3.3 ? '220 ohm' : '330 ohm';
    const rId = nb.addHelper(HELPERS.resistor, rVal, instances[0].id, 'power indicator resistor', 'r');
    const dId = nb.addHelper(HELPERS.led, 'Power LED', instances[0].id, 'power indicator LED', 'd');
    const nMid = nb.nextNet('ind');
    nb.connect(switchedRail, rId, '1');
    nb.connect(nMid, rId, '2');
    nb.connect(nMid, dId, 'A');
    nb.connect('gnd', dId, 'K');
    nb.lines.push(`Power indicator: LED through a ${rVal} resistor across ${switchedRail} and GND`);
  }

  const totalDrawMa = Math.max(8, instances.reduce((s, i) => s + (i.info.drawMa ?? 0), 0));
  if (totalDrawMa > supplyBudgetMa) {
    return {
      ok: false,
      error: `These parts draw about ${totalDrawMa} mA, above the ${supplyBudgetMa} mA supply limit.`,
    };
  }

  const spec: Spec = {
    title: options.title ?? instances.map(i => i.name).slice(0, 3).join(' + '),
    defaults: { lead_len_mm: 5, wire_dia_mm: 1.0 },
    config: { style: 'minimal' },
    parts: nb.parts,
    nets: nb.toSpecNets(),
  };
  const libMeta = buildLibraryMeta(spec.parts);
  if (libMeta) spec.library = libMeta;

  return {
    ok: true,
    spec,
    lines: nb.lines,
    added: nb.added,
    openPins: nb.openPins,
    warnings: nb.warnings,
    notes: nb.notes,
    program: null,
    electrical: {
      supplyV,
      logicV: supplyV,
      totalDrawMa,
      supplyBudgetMa,
      i2cAddresses: [],
      i2cPullupsAdded: false,
    },
  };
}

/** Wires a microcontroller board with any combination of proven peripherals. */
function planBoardCircuit(
  boardInst: UserInstance,
  instances: UserInstance[],
  metas: Parts,
  rawPicks: readonly PickItem[],
  options: WirePlanOptions,
  suggestedBoard?: string,
): WirePlanResult {
  const board = BOARD_PROFILES[boardInst.type];
  const nb = new NetBuilder();
  boardInst.consumed = true;

  for (const inst of instances) {
    nb.addPart({
      id: inst.id,
      type: inst.type,
      pos: [0, 0, 0],
      rot: [0, 0, 360],
      label: inst.name,
      part_source: isLibraryPart(inst.type) ? 'library' : undefined,
    });
  }

  // Track board pin usage so no two signals ever collide on one pin.
  const usedPins = new Set<string>();
  const reservedPins = new Set<string>();
  const needI2c = instances.some(
    i =>
      i.info.family === 'display-i2c' ||
      i.info.family === 'sensor-i2c' ||
      i.info.family === 'driver-i2c' ||
      i.info.family === 'module-i2c' ||
      (i.info.family === 'audio-i2s' && Boolean(AUDIO_TABLE[i.type]?.pins.sda)),
  );
  const needSpi = instances.some(i => i.info.family === 'display-spi' || i.info.family === 'module-spi');
  if (needI2c) {
    reservedPins.add(board.i2c.sda);
    reservedPins.add(board.i2c.scl);
  }
  if (needSpi) {
    reservedPins.add(board.spi.sck);
    reservedPins.add(board.spi.mosi);
    reservedPins.add(board.spi.miso);
  }

  let gndIdx = 0;
  const connectBoardGnd = () => {
    const gPin = board.gndPins[gndIdx % board.gndPins.length];
    gndIdx++;
    nb.connect('gnd', boardInst.id, gPin);
  };
  const logicRail = board.v33Pin === board.v5Pin && board.logicV === 5 ? 'v5' : 'v33';
  const connectBoard3v3 = () => {
    nb.connect(logicRail, boardInst.id, board.v33Pin);
  };
  const connectBoard5v = () => {
    if (!board.v5Pin) return false;
    nb.connect('v5', boardInst.id, board.v5Pin);
    return true;
  };

  const allocAdc = (): string | null => {
    for (const pin of board.adcPins) {
      if (!usedPins.has(pin) && !reservedPins.has(pin)) {
        usedPins.add(pin);
        return pin;
      }
    }
    return null;
  };

  const allocGpio = (preferred?: string): string | null => {
    if (preferred && !usedPins.has(preferred) && !reservedPins.has(preferred) && board.gpioPins.includes(preferred)) {
      usedPins.add(preferred);
      return preferred;
    }
    for (const pin of board.gpioPins) {
      if (!usedPins.has(pin) && !reservedPins.has(pin)) {
        usedPins.add(pin);
        return pin;
      }
    }
    return null;
  };

  const pinShortage = (kind: string, need: number, avail: number): WirePlanResult => ({
    ok: false,
    error: `This circuit needs more ${kind} pins than ${board.name} has (${avail} free). Remove a few parts or switch to a Pico 2 W.`,
    closestPicks: trimClosestPicks(rawPicks, metas, board),
  });

  // Always anchor board ground once.
  connectBoardGnd();

  const programPins: { label: string; kind: string; pins: Record<string, string> }[] = [];
  let draw33Ma = 0;
  let draw5Ma = 0;
  let gpioMa = 0;
  let i2cPullupsAdded = false;
  const i2cAddresses: number[] = [];

  // Wire external power inputs / battery holders / fuses / regulators first.
  const battery = instances.find(i => !i.consumed && i.kind === 'battery');
  const usbIn = instances.find(i => !i.consumed && i.info.family === 'power-usbc');
  const boost = instances.find(i => !i.consumed && i.info.family === 'power-boost');
  const charger = instances.find(i => !i.consumed && i.info.family === 'power-charger');
  const dcdc = instances.find(i => !i.consumed && i.info.family === 'power-dcdc-78xx');
  const linReg = instances.find(i => !i.consumed && (i.info.family === 'power-reg-5v' || i.info.family === 'power-reg-adj'));
  const pwrStage = instances.find(i => !i.consumed && (i.info.family === 'power-boost-5v' || i.info.family === 'power-buck-5v' || i.info.family === 'power-powerswitch'));
  const userFuse = instances.find(i => !i.consumed && i.info.family === 'fuse');

  // Bare microcontroller chips like ATtiny85 need a reset pull-up and power decoupling cap.
  if (board.id === 'kc-attiny85') {
    connectBoard5v();
    const rRst = nb.addHelper(HELPERS.resistor, '10 kOhm', boardInst.id, 'keeps ATtiny85 out of reset', 'r');
    const cDec = nb.addHelper(HELPERS.capacitor, '100 nF', boardInst.id, 'smooths power to ATtiny85', 'c');
    const nRst = nb.nextNet('rst');
    nb.connect('v5', rRst, '1');
    nb.connect(nRst, rRst, '2');
    nb.connect(nRst, boardInst.id, 'PB5');
    nb.connect('v5', cDec, '1');
    nb.connect('gnd', cDec, '2');
  }

  if (battery) {
    battery.consumed = true;
    const batSpec = BATTERY_TABLE[battery.type];
    if (batSpec.needsProtectedBoard) {
      const fastFuse = nb.addHelper(HELPERS.fuse, 'Fast TR5 cell fuse', battery.id, 'fast cell fuse directly on 18650 +', 'f');
      const ptcFuse = userFuse
        ? (userFuse.consumed = true, userFuse.id)
        : nb.addHelper(HELPERS.ptcFuse550, '550mA PTC polyfuse', battery.id, 'resettable output fuse after PowerBoost 1000C', 'ptc');
      const prot = boost ?? charger;
      let protId: string;
      let protType: string;
      if (prot) {
        prot.consumed = true;
        protId = prot.id;
        protType = prot.type;
      } else {
        protType = HELPERS.protectedCharger;
        protId = nb.addHelper(protType, 'PowerBoost 1000C', battery.id, 'protected 18650 charger and 5 V boost', 'pwr');
      }
      const pm = POWER_MODULE_TABLE[protType];
      const batPin = pm?.pins.vbat ?? (protType === 'af-2465-powerboost-1000c' || protType === 'charger' ? 'BAT' : 'VBAT');
      const outPin = pm?.pins.vout ?? '5V';
      const gndPin = pm?.pins.gnd ?? 'GND';
      nb.connect('vbat_raw', battery.id, '+');
      nb.connect('vbat_raw', fastFuse, '1');
      nb.markInsulated('vbat_raw');
      nb.connect('vbat_fused', fastFuse, '2');
      nb.connect('vbat_fused', protId, batPin);
      nb.markInsulated('vbat_fused');
      nb.connect('gnd', battery.id, '-');
      nb.connect('gnd', protId, gndPin);
      const swId = nb.addHelper(HELPERS.powerSwitch, 'On/off switch', battery.id, 'on/off power switch in the plus line', 'sw');
      nb.connect('v5_boost', protId, outPin);
      nb.connect('v5_boost', ptcFuse, '1');
      nb.markInsulated('v5_boost');
      nb.connect('v5_in', ptcFuse, '2');
      nb.connect('v5_in', swId, '2');
      nb.connect('v5', swId, '1');
      connectBoard5v();
      nb.lines.push(`${battery.name}: + via sleeved ${fastFuse} to ${protId} ${batPin}, 5 V via sleeved ${ptcFuse} and on/off switch to ${board.v5Pin}`);
    } else {
      const fuse = userFuse ? (userFuse.consumed = true, userFuse.id) : nb.addHelper(HELPERS.fuse, 'Fuse 500 mA', battery.id, 'inline battery fuse', 'f');
      const swId = nb.addHelper(HELPERS.powerSwitch, 'On/off switch', battery.id, 'on/off power switch in the plus line', 'sw');
      nb.connect('vbus_in', battery.id, '+');
      nb.connect('vbus_in', fuse, '1');
      nb.markInsulated('vbus_in');
      nb.connect('gnd', battery.id, '-');
      if (batSpec.voltageV > 5.5) {
        const regId = dcdc
          ? (dcdc.consumed = true, dcdc.id)
          : nb.addHelper(HELPERS.dcdc5v, '5 V buck regulator', battery.id, 'steps 9 V battery safely down to 5 V', 'reg');
        nb.connect('v9_in', fuse, '2');
        nb.connect('v9_in', regId, '1');
        nb.connect('gnd', regId, '2');
        nb.connect('vbat_sw_in', regId, '3');
        nb.connect('vbat_sw_in', swId, '2');
        nb.connect('v5', swId, '1');
        connectBoard5v();
        nb.lines.push(`${battery.name}: + through ${fuse}, 5 V buck ${regId}, and on/off switch to ${board.v5Pin}, - to GND`);
      } else if (batSpec.voltageV <= 3.3) {
        nb.connect('vbat_sw_in', fuse, '2');
        nb.connect('vbat_sw_in', swId, '2');
        nb.connect('v33', swId, '1');
        connectBoard3v3();
        nb.lines.push(`${battery.name}: + through ${fuse} and on/off switch to 3V3, - to GND`);
      } else {
        nb.connect('v5', swId, '1');
        connectBoard5v();
        nb.lines.push(`${battery.name}: + through ${fuse} and on/off switch to ${board.v5Pin}, - to GND`);
      }
    }
  } else if (boost || charger || usbIn || userFuse || dcdc || linReg || pwrStage || board.needsExternalSupply) {
    const src = boost ?? charger ?? usbIn;
    let srcId: string;
    let srcPin: string;
    let srcGnd = 'GND';
    if (src) {
      src.consumed = true;
      const pm = POWER_MODULE_TABLE[src.type];
      srcId = src.id;
      srcPin = pm?.pins.vout ?? (src.info.family === 'power-usbc' ? 'VBUS' : '5V');
      srcGnd = pm?.pins.gnd ?? 'GND';
      nb.connect('gnd', srcId, srcGnd);
    } else if (linReg) {
      srcId = nb.addHelper(HELPERS.powerTerminal, '7-12 V DC in', linReg.id, 'higher-voltage DC input for regulator', 'j');
      srcPin = '2';
      srcGnd = '1';
      nb.connect('gnd', srcId, '1');
    } else {
      srcId = nb.addHelper(HELPERS.usbSupply, 'USB-C 5 V', boardInst.id, 'USB-C 5 V power input', 'usb');
      srcPin = 'VBUS';
      nb.connect('gnd', srcId, 'GND');
    }
    const fuseId = userFuse
      ? (userFuse.consumed = true, userFuse.id)
      : nb.addHelper(HELPERS.fuse, 'Fuse 500 mA', srcId, 'inline supply fuse', 'f');
    const swId = nb.addHelper(HELPERS.powerSwitch, 'On/off switch', srcId, 'on/off power switch in the plus line', 'sw');
    nb.connect('vbus_in', srcId, srcPin);
    nb.connect('vbus_in', fuseId, '1');
    nb.markInsulated('vbus_in');
    if (linReg) {
      linReg.consumed = true;
      const isAdj = linReg.info.family === 'power-reg-adj';
      nb.connect('vin_reg', fuseId, '2');
      nb.connect('vin_reg', linReg.id, 'IN');
      const cIn = takeReusable(instances, ['cap-ceramic', 'cap-electrolytic'], linReg.id, 'input smoothing capacitor', nb, '100 nF');
      const cInId = cIn ? cIn.id : nb.addHelper(HELPERS.capacitor, '100 nF', linReg.id, 'input smoothing capacitor', 'c');
      const [cia, cib] = pinEndsOf(cIn?.type ?? HELPERS.capacitor, metas);
      nb.connect('vin_reg', cInId, cia);
      nb.connect('gnd', cInId, cib);
      nb.connect('v5_in', linReg.id, 'OUT');
      nb.connect('v5_in', swId, '2');
      nb.connect('v5', swId, '1');
      const cOut = takeReusable(instances, ['cap-ceramic', 'cap-electrolytic'], linReg.id, 'output smoothing capacitor', nb, '100 nF');
      const cOutId = cOut ? cOut.id : nb.addHelper(HELPERS.capacitor, '100 nF', linReg.id, 'output smoothing capacitor', 'c');
      const [coa, cob] = pinEndsOf(cOut?.type ?? HELPERS.capacitor, metas);
      nb.connect('v5', cOutId, coa);
      nb.connect('gnd', cOutId, cob);
      if (isAdj) {
        const r1Id = nb.addHelper(HELPERS.resistor, '240 ohm', linReg.id, 'sets 5 V output', 'r');
        const r2Id = nb.addHelper(HELPERS.resistor, '720 ohm', linReg.id, 'sets 5 V output', 'r');
        const nAdj = nb.nextNet('adj');
        nb.connect('v5', r1Id, '1');
        nb.connect(nAdj, r1Id, '2');
        nb.connect(nAdj, linReg.id, 'ADJ');
        nb.connect(nAdj, r2Id, '1');
        nb.connect('gnd', r2Id, '2');
        nb.lines.push(`${linReg.name}: set to 5 V with two resistors and two smoothing capacitors feeding ${board.v5Pin}`);
      } else {
        nb.connect('gnd', linReg.id, 'GND');
        nb.lines.push(`${linReg.name}: steps input power to steady 5 V with two smoothing capacitors feeding ${board.v5Pin}`);
      }
      connectBoard5v();
    } else if (dcdc) {
      dcdc.consumed = true;
      nb.connect('v5_in', fuseId, '2');
      nb.connect('v5_in', swId, '2');
      nb.connect('v5', swId, '1');
      nb.connect('v5', dcdc.id, '1');
      nb.connect('gnd', dcdc.id, '2');
      nb.connect('v33', dcdc.id, '3');
      connectBoard3v3();
      connectBoard5v();
      nb.lines.push(`${dcdc.name}: pin 1 (Vin) from fused switched 5 V, pin 2 to GND, pin 3 to 3V3`);
    } else if (pwrStage) {
      pwrStage.consumed = true;
      const pm = POWER_MODULE_TABLE[pwrStage.type];
      nb.connect('v5_pre', fuseId, '2');
      nb.connect('v5_pre', pwrStage.id, pm.pins.vin!);
      nb.connect('gnd', pwrStage.id, pm.pins.gnd);
      nb.connect('v5_in', pwrStage.id, pm.pins.vout!);
      nb.connect('v5_in', swId, '2');
      nb.connect('v5', swId, '1');
      connectBoard5v();
      nb.lines.push(`${pwrStage.name}: ${pm.pins.vin} from fuse, ${pm.pins.vout} via on/off switch to ${board.v5Pin}, ${pm.pins.gnd} to GND`);
    } else {
      nb.connect('v5_in', fuseId, '2');
      nb.connect('v5_in', swId, '2');
      nb.connect('v5', swId, '1');
      connectBoard5v();
    }
    if (src) nb.lines.push(`${src.name}: ${srcPin} through ${fuseId} to ${board.v5Pin}, ${srcGnd} to GND`);
    if (userFuse) nb.lines.push(`${userFuse.name}: inline on 5 V supply`);
  }

  const ensureI2cPullups = (forPartId: string) => {
    if (i2cPullupsAdded) return;
    i2cPullupsAdded = true;
    for (const bus of ['sda', 'scl'] as const) {
      const reused = takeReusable(instances, ['resistor-2pin'], forPartId, `I2C ${bus.toUpperCase()} 4.7 kOhm pull-up`, nb, '4.7 kOhm');
      const rId = reused ? reused.id : nb.addHelper(HELPERS.resistor, '4.7 kOhm', forPartId, `I2C ${bus.toUpperCase()} pull-up`, 'r');
      const [ra, rb] = pinEndsOf(reused?.type ?? HELPERS.resistor, metas);
      nb.connect('v33', rId, ra);
      nb.connect(bus, rId, rb);
    }
  };

  const noteOpenPins = (inst: UserInstance, wiredPins: Iterable<string>, why = 'optional or unassigned pin — left open') => {
    const meta = metas[inst.type];
    if (!meta) return;
    const used = new Set(wiredPins);
    for (const [a, b] of meta.joined ?? []) {
      if (used.has(a)) used.add(b);
      if (used.has(b)) used.add(a);
    }
    for (const [pinName] of meta.pins) {
      if (!used.has(pinName)) nb.addOpen(inst.id, inst.name, pinName, why, false);
    }
  };

  // Wire high-priority dedicated-bus parts first: displays, sensors, audio, drivers, I2C/SPI modules, pots.
  for (const inst of instances) {
    if (inst.consumed) continue;
    const fam = inst.info.family;

    if (fam === 'display-i2c') {
      inst.consumed = true;
      const disp = DISPLAY_TABLE[inst.type];
      if (disp.i2cAddress !== undefined) i2cAddresses.push(disp.i2cAddress);
      connectBoard3v3();
      connectBoardGnd();
      const wired: string[] = [disp.pins.power, disp.pins.gnd, disp.pins.sda!, disp.pins.scl!];
      nb.connect('v33', inst.id, disp.pins.power);
      if (disp.pins.power2) {
        nb.connect('v33', inst.id, disp.pins.power2);
        wired.push(disp.pins.power2);
      }
      nb.connect('gnd', inst.id, disp.pins.gnd);
      nb.connect('sda', boardInst.id, board.i2c.sda);
      nb.connect('sda', inst.id, disp.pins.sda!);
      nb.connect('scl', boardInst.id, board.i2c.scl);
      nb.connect('scl', inst.id, disp.pins.scl!);
      ensureI2cPullups(inst.id);

      let rstPin = '';
      if (disp.pins.rst) {
        const gp = allocGpio();
        if (!gp) return pinShortage('GPIO', 1, 0);
        rstPin = gp;
        const nRst = nb.nextNet('rst');
        nb.connect(nRst, boardInst.id, gp);
        nb.connect(nRst, inst.id, disp.pins.rst);
        wired.push(disp.pins.rst);
      }
      noteOpenPins(inst, wired, 'onboard regulator output / optional pin');
      draw33Ma += disp.drawMa;
      programPins.push({ label: inst.name, kind: 'display-i2c', pins: { sda: board.i2c.sda, scl: board.i2c.scl, ...(rstPin ? { rst: rstPin } : {}) } });
      nb.lines.push(`${inst.name}: ${disp.pins.power} to 3V3, GND to GND, SDA to ${board.i2c.sda} and SCL to ${board.i2c.scl} (with 4.7 kOhm pull-ups)${rstPin ? `, RST to ${rstPin}` : ''}`);
    } else if (fam === 'display-spi') {
      inst.consumed = true;
      const disp = DISPLAY_TABLE[inst.type];
      connectBoard3v3();
      connectBoardGnd();
      const wired: string[] = [disp.pins.power, disp.pins.gnd, disp.pins.sck!, disp.pins.mosi!, disp.pins.cs!];
      nb.connect('v33', inst.id, disp.pins.power);
      nb.connect('gnd', inst.id, disp.pins.gnd);
      nb.connect('sck', boardInst.id, board.spi.sck);
      nb.connect('sck', inst.id, disp.pins.sck!);
      nb.connect('mosi', boardInst.id, board.spi.mosi);
      nb.connect('mosi', inst.id, disp.pins.mosi!);
      if (disp.pins.miso) {
        nb.connect('miso', boardInst.id, board.spi.miso);
        nb.connect('miso', inst.id, disp.pins.miso);
        wired.push(disp.pins.miso);
      }
      const csPin = allocGpio(board.spi.cs);
      const dcPin = disp.pins.dc ? allocGpio() : null;
      const rstPin = disp.pins.rst ? allocGpio() : null;
      if (!csPin || (disp.pins.dc && !dcPin) || (disp.pins.rst && !rstPin)) {
        return pinShortage('GPIO', 3, board.gpioPins.length - usedPins.size);
      }
      const nCs = nb.nextNet('cs');
      nb.connect(nCs, boardInst.id, csPin);
      nb.connect(nCs, inst.id, disp.pins.cs!);
      if (disp.pins.dc && dcPin) {
        const nDc = nb.nextNet('dc');
        nb.connect(nDc, boardInst.id, dcPin);
        nb.connect(nDc, inst.id, disp.pins.dc);
        wired.push(disp.pins.dc);
      }
      if (disp.pins.rst && rstPin) {
        const nRst = nb.nextNet('rst');
        nb.connect(nRst, boardInst.id, rstPin);
        nb.connect(nRst, inst.id, disp.pins.rst);
        wired.push(disp.pins.rst);
      }
      if (disp.pins.lite) {
        nb.connect('v33', inst.id, disp.pins.lite);
        wired.push(disp.pins.lite);
      }
      noteOpenPins(inst, wired, 'optional SD/touch/mode pin');
      draw33Ma += disp.drawMa;
      programPins.push({
        label: inst.name,
        kind: 'display-spi',
        pins: {
          sck: board.spi.sck,
          mosi: board.spi.mosi,
          ...(disp.pins.miso ? { miso: board.spi.miso } : {}),
          cs: csPin,
          ...(dcPin ? { dc: dcPin } : {}),
          ...(rstPin ? { rst: rstPin } : {}),
        },
      });
      nb.lines.push(`${inst.name}: SPI SCK=${board.spi.sck}, MOSI=${board.spi.mosi}, CS=${csPin}${dcPin ? `, DC=${dcPin}` : ''}${rstPin ? `, RST=${rstPin}` : ''}, VIN to 3V3, GND to GND`);
    } else if (fam === 'display-neopixel') {
      inst.consumed = true;
      const disp = DISPLAY_TABLE[inst.type];
      if (!connectBoard5v()) return { ok: false, error: `${board.name} has no 5 V rail for ${inst.name}.` };
      connectBoardGnd();
      const gp = allocGpio();
      if (!gp) return pinShortage('GPIO', 1, 0);
      const reused = takeReusable(instances, ['resistor-2pin'], inst.id, 'NeoPixel data resistor (330 ohm)', nb, '330 ohm');
      const rId = reused ? reused.id : nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, 'NeoPixel data protection resistor', 'r');
      const [ra, rb] = pinEndsOf(reused?.type ?? HELPERS.resistor, metas);
      const nG = nb.nextNet('neo');
      const nD = nb.nextNet('din');
      nb.connect('v5', inst.id, disp.pins.power);
      nb.connect('gnd', inst.id, disp.pins.gnd);
      nb.connect(nG, boardInst.id, gp);
      nb.connect(nG, rId, ra);
      nb.connect(nD, rId, rb);
      nb.connect(nD, inst.id, disp.pins.din!);
      noteOpenPins(inst, [disp.pins.power, disp.pins.gnd, disp.pins.din!], 'pass-through / optional pin');
      draw5Ma += disp.drawMa;
      programPins.push({ label: inst.name, kind: 'display-neopixel', pins: { din: gp } });
      nb.lines.push(`${inst.name}: ${disp.pins.din} to ${gp} through ${reused ? 'your' : 'a'} 330 ohm resistor, ${disp.pins.power} to ${board.v5Pin}, GND to GND`);
    } else if (fam === 'display-hd44780') {
      inst.consumed = true;
      const disp = DISPLAY_TABLE[inst.type];
      if (!connectBoard5v()) return { ok: false, error: `${board.name} has no 5 V rail for ${inst.name}.` };
      connectBoardGnd();
      const pRs = allocGpio();
      const pE = allocGpio();
      const dataGpios: string[] = [];
      for (let k = 0; k < 4; k++) {
        const g = allocGpio();
        if (g) dataGpios.push(g);
      }
      if (!pRs || !pE || dataGpios.length < 4) {
        return pinShortage('GPIO', 6, board.gpioPins.length - usedPins.size);
      }
      nb.connect('v5', inst.id, disp.pins.power);
      nb.connect('gnd', inst.id, disp.pins.gnd);
      if (disp.pins.rw) nb.connect('gnd', inst.id, disp.pins.rw);
      const rVo = nb.addHelper(HELPERS.resistor, '2.2 kOhm', inst.id, 'LCD contrast resistor (VO to GND)', 'r');
      const [rva, rvb] = pinEndsOf(HELPERS.resistor, metas);
      const nVo = nb.nextNet('lcd_vo');
      nb.connect(nVo, inst.id, disp.pins.vo!);
      nb.connect(nVo, rVo, rva);
      nb.connect('gnd', rVo, rvb);
      const rBl = nb.addHelper(HELPERS.resistor, '220 ohm', inst.id, 'LCD backlight current limiter', 'r');
      const [rba, rbb] = pinEndsOf(HELPERS.resistor, metas);
      const nBl = nb.nextNet('lcd_bl');
      nb.connect('v5', rBl, rba);
      nb.connect(nBl, rBl, rbb);
      nb.connect(nBl, inst.id, disp.pins.blAnode!);
      nb.connect('gnd', inst.id, disp.pins.blCathode!);
      const nRs = nb.nextNet('lcd_rs');
      const nE = nb.nextNet('lcd_e');
      nb.connect(nRs, boardInst.id, pRs);
      nb.connect(nRs, inst.id, disp.pins.rs!);
      nb.connect(nE, boardInst.id, pE);
      nb.connect(nE, inst.id, disp.pins.e!);
      const dPins = disp.pins.data4!;
      for (let k = 0; k < 4; k++) {
        const nD = nb.nextNet(`lcd_d${k + 4}`);
        nb.connect(nD, boardInst.id, dataGpios[k]);
        nb.connect(nD, inst.id, dPins[k]);
      }
      noteOpenPins(
        inst,
        [disp.pins.power, disp.pins.gnd, disp.pins.vo!, disp.pins.rs!, disp.pins.rw!, disp.pins.e!, disp.pins.blAnode!, disp.pins.blCathode!, ...dPins],
        'unused in 4-bit HD44780 mode — left open',
      );
      draw5Ma += disp.drawMa;
      nb.lines.push(`${inst.name}: 4-bit HD44780 mode (RS=${pRs}, E=${pE}, D4..D7=${dataGpios.join(',')}, RW->GND, contrast & backlight resistors)`);
    } else if (fam === 'display-7seg-1digit') {
      inst.consumed = true;
      const disp = DISPLAY_TABLE[inst.type];
      const segs = disp.pins.segments!;
      const segGpios: string[] = [];
      for (let k = 0; k < segs.length; k++) {
        const g = allocGpio();
        if (g) segGpios.push(g);
      }
      if (segGpios.length < segs.length) {
        return pinShortage('GPIO', segs.length, board.gpioPins.length - usedPins.size);
      }
      connectBoardGnd();
      const rCom = nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, '7-segment common current limiter', 'r');
      const [rca, rcb] = pinEndsOf(HELPERS.resistor, metas);
      const nCom = nb.nextNet('seg_com');
      nb.connect(nCom, inst.id, disp.pins.gnd);
      nb.connect(nCom, rCom, rca);
      nb.connect('gnd', rCom, rcb);
      for (let k = 0; k < segs.length; k++) {
        const nS = nb.nextNet(`seg_${k}`);
        nb.connect(nS, boardInst.id, segGpios[k]);
        nb.connect(nS, inst.id, segs[k]);
      }
      noteOpenPins(inst, [disp.pins.gnd, ...segs], 'decimal point / duplicate common — left open');
      gpioMa += 10;
      draw33Ma += disp.drawMa;
      nb.lines.push(`${inst.name}: segments A..G to ${segGpios.join(', ')}, common pin ${disp.pins.gnd} through 330 ohm to GND`);
    } else if (fam === 'display-7seg-4digit') {
      inst.consumed = true;
      const disp = DISPLAY_TABLE[inst.type];
      const segs = disp.pins.segments!;
      const digs = disp.pins.digits!;
      const needTotal = segs.length + digs.length;
      const allGpios: string[] = [];
      for (let k = 0; k < needTotal; k++) {
        const g = allocGpio();
        if (g) allGpios.push(g);
      }
      if (allGpios.length < needTotal) {
        return pinShortage('GPIO', needTotal, board.gpioPins.length - usedPins.size);
      }
      for (let k = 0; k < digs.length; k++) {
        const rDig = nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, `${digs[k]} current limiter`, 'r');
        const [rda, rdb] = pinEndsOf(HELPERS.resistor, metas);
        const nG = nb.nextNet(`dig_g${k + 1}`);
        const nD = nb.nextNet(`dig_${k + 1}`);
        nb.connect(nG, boardInst.id, allGpios[k]);
        nb.connect(nG, rDig, rda);
        nb.connect(nD, rDig, rdb);
        nb.connect(nD, inst.id, digs[k]);
      }
      for (let k = 0; k < segs.length; k++) {
        const nS = nb.nextNet(`seg4_${k}`);
        nb.connect(nS, boardInst.id, allGpios[digs.length + k]);
        nb.connect(nS, inst.id, segs[k]);
      }
      gpioMa += 16;
      draw33Ma += disp.drawMa;
      nb.lines.push(`${inst.name}: multiplexed 4-digit 7-segment (DIG1..4 via 330 ohm, segments A..G+DP to ${needTotal} GPIOs)`);
    } else if (fam === 'potentiometer') {
      inst.consumed = true;
      const adc = allocAdc();
      if (!adc) return pinShortage('analog (ADC)', 1, board.adcPins.length);
      connectBoard3v3();
      connectBoardGnd();
      const nAdc = nb.nextNet('adc');
      nb.connect('gnd', inst.id, '1');
      nb.connect(nAdc, inst.id, '2');
      nb.connect(nAdc, boardInst.id, adc);
      nb.connect('v33', inst.id, '3');
      draw33Ma += 1;
      programPins.push({ label: inst.name, kind: 'potentiometer', pins: { adc } });
      nb.lines.push(`${inst.name}: wiper (pin 2) to ${adc}, pin 1 to GND, pin 3 to 3V3`);
    } else if (fam === 'sensor-i2s') {
      inst.consumed = true;
      const sen = SENSOR_TABLE[inst.type];
      const bclk = allocGpio();
      const ws = allocGpio();
      const dout = allocGpio();
      if (!bclk || !ws || !dout) return pinShortage('GPIO', 3, board.gpioPins.length - usedPins.size);
      connectBoard3v3();
      connectBoardGnd();
      nb.connect('v33', inst.id, sen.pins.power);
      nb.connect('gnd', inst.id, sen.pins.gnd);
      if (sen.pins.sel) nb.connect('gnd', inst.id, sen.pins.sel);
      const nB = nb.nextNet('bclk');
      const nW = nb.nextNet('ws');
      const nD = nb.nextNet('sd');
      nb.connect(nB, boardInst.id, bclk);
      nb.connect(nB, inst.id, sen.pins.bclk!);
      nb.connect(nW, boardInst.id, ws);
      nb.connect(nW, inst.id, sen.pins.ws!);
      nb.connect(nD, boardInst.id, dout);
      nb.connect(nD, inst.id, sen.pins.dout!);
      noteOpenPins(inst, [sen.pins.power, sen.pins.gnd, sen.pins.bclk!, sen.pins.ws!, sen.pins.dout!, ...(sen.pins.sel ? [sen.pins.sel] : [])]);
      draw33Ma += sen.drawMa;
      programPins.push({ label: inst.name, kind: 'sensor-i2s', pins: { bclk, ws, dout } });
      nb.lines.push(`${inst.name}: ${sen.pins.power} to 3V3, GND${sen.pins.sel ? ` & ${sen.pins.sel}` : ''} to GND, ${sen.pins.bclk} to ${bclk}, ${sen.pins.ws} to ${ws}, ${sen.pins.dout} to ${dout}`);
    } else if (fam === 'sensor-i2c') {
      inst.consumed = true;
      const sen = SENSOR_TABLE[inst.type];
      if (sen.i2cAddress !== undefined) i2cAddresses.push(sen.i2cAddress);
      connectBoard3v3();
      connectBoardGnd();
      nb.connect('v33', inst.id, sen.pins.power);
      nb.connect('gnd', inst.id, sen.pins.gnd);
      nb.connect('sda', boardInst.id, board.i2c.sda);
      nb.connect('sda', inst.id, sen.pins.sda!);
      nb.connect('scl', boardInst.id, board.i2c.scl);
      nb.connect('scl', inst.id, sen.pins.scl!);
      ensureI2cPullups(inst.id);
      noteOpenPins(inst, [sen.pins.power, sen.pins.gnd, sen.pins.sda!, sen.pins.scl!]);
      draw33Ma += sen.drawMa;
      programPins.push({ label: inst.name, kind: 'sensor-i2c', pins: { sda: board.i2c.sda, scl: board.i2c.scl } });
      nb.lines.push(`${inst.name}: ${sen.pins.power} to 3V3, GND to GND, ${sen.pins.sda} to ${board.i2c.sda}, ${sen.pins.scl} to ${board.i2c.scl} (with 4.7 kOhm pull-ups)`);
    } else if (fam === 'sensor-onewire') {
      inst.consumed = true;
      const sen = SENSOR_TABLE[inst.type];
      const gp = allocGpio();
      if (!gp) return pinShortage('GPIO', 1, 0);
      connectBoard3v3();
      connectBoardGnd();
      const reused = takeReusable(instances, ['resistor-2pin'], inst.id, '1-Wire 4.7 kOhm pull-up', nb, '4.7 kOhm');
      const rId = reused ? reused.id : nb.addHelper(HELPERS.resistor, '4.7 kOhm', inst.id, '1-Wire data pull-up', 'r');
      const [ra, rb] = pinEndsOf(reused?.type ?? HELPERS.resistor, metas);
      const nData = nb.nextNet('ow');
      nb.connect('v33', inst.id, sen.pins.power);
      nb.connect('gnd', inst.id, sen.pins.gnd);
      nb.connect(nData, boardInst.id, gp);
      nb.connect(nData, inst.id, sen.pins.data!);
      nb.connect('v33', rId, ra);
      nb.connect(nData, rId, rb);
      noteOpenPins(inst, [sen.pins.power, sen.pins.gnd, sen.pins.data!]);
      draw33Ma += sen.drawMa;
      programPins.push({ label: inst.name, kind: 'sensor-onewire', pins: { data: gp } });
      nb.lines.push(`${inst.name}: ${sen.pins.power} to 3V3, GND to GND, ${sen.pins.data} to ${gp} with 4.7 kOhm pull-up to 3V3`);
    } else if (fam === 'sensor-digital') {
      inst.consumed = true;
      const sen = SENSOR_TABLE[inst.type];
      const gp = allocGpio();
      if (!gp) return pinShortage('GPIO', 1, 0);
      connectBoard3v3();
      connectBoardGnd();
      const nSig = nb.nextNet('sig');
      nb.connect('v33', inst.id, sen.pins.power);
      nb.connect('gnd', inst.id, sen.pins.gnd);
      nb.connect(nSig, boardInst.id, gp);
      nb.connect(nSig, inst.id, sen.pins.data!);
      noteOpenPins(inst, [sen.pins.power, sen.pins.gnd, sen.pins.data!]);
      draw33Ma += sen.drawMa;
      programPins.push({ label: inst.name, kind: 'sensor-digital', pins: { data: gp } });
      nb.lines.push(`${inst.name}: ${sen.pins.power} to 3V3, GND to GND, ${sen.pins.data} to ${gp}`);
    } else if (fam === 'sensor-joystick') {
      inst.consumed = true;
      const sen = SENSOR_TABLE[inst.type];
      const ax = allocAdc();
      const ay = allocAdc();
      const sw = allocGpio();
      if (!ax || !ay) return pinShortage('analog (ADC)', 2, board.adcPins.length);
      if (!sw) return pinShortage('GPIO', 1, 0);
      connectBoard3v3();
      connectBoardGnd();
      const nX = nb.nextNet('joyx');
      const nY = nb.nextNet('joyy');
      const nS = nb.nextNet('joysw');
      nb.connect('v33', inst.id, sen.pins.power);
      nb.connect('gnd', inst.id, sen.pins.gnd);
      nb.connect(nX, inst.id, sen.pins.x!);
      nb.connect(nX, boardInst.id, ax);
      nb.connect(nY, inst.id, sen.pins.y!);
      nb.connect(nY, boardInst.id, ay);
      nb.connect(nS, inst.id, sen.pins.sw!);
      nb.connect(nS, boardInst.id, sw);
      noteOpenPins(inst, [sen.pins.power, sen.pins.gnd, sen.pins.x!, sen.pins.y!, sen.pins.sw!]);
      draw33Ma += sen.drawMa;
      programPins.push({ label: inst.name, kind: 'sensor-joystick', pins: { x: ax, y: ay, sw } });
      nb.lines.push(`${inst.name}: ${sen.pins.x} to ${ax}, ${sen.pins.y} to ${ay}, ${sen.pins.sw} to ${sw}, ${sen.pins.power} to 3V3, GND to GND`);
    } else if (fam === 'sensor-ultrasonic') {
      inst.consumed = true;
      const sen = SENSOR_TABLE[inst.type];
      const trig = allocGpio();
      const echo = allocGpio();
      if (!trig || !echo) return pinShortage('GPIO', 2, board.gpioPins.length - usedPins.size);
      if (sen.supplyV === 5) {
        if (!connectBoard5v()) return { ok: false, error: `${board.name} has no 5 V rail for ${inst.name}.` };
        nb.connect('v5', inst.id, sen.pins.power);
        draw5Ma += sen.drawMa;
      } else {
        connectBoard3v3();
        nb.connect('v33', inst.id, sen.pins.power);
        draw33Ma += sen.drawMa;
      }
      connectBoardGnd();
      nb.connect('gnd', inst.id, sen.pins.gnd);
      const nT = nb.nextNet('trig');
      nb.connect(nT, boardInst.id, trig);
      nb.connect(nT, inst.id, sen.pins.trig!);
      if (sen.supplyV === 5 && board.logicV === 3.3) {
        const rId = nb.addHelper(HELPERS.resistor, '1 kOhm', inst.id, '5 V echo protection resistor', 'r');
        const nE1 = nb.nextNet('echo_s');
        const nE2 = nb.nextNet('echo');
        nb.connect(nE1, inst.id, sen.pins.echo!);
        nb.connect(nE1, rId, '1');
        nb.connect(nE2, rId, '2');
        nb.connect(nE2, boardInst.id, echo);
      } else {
        const nE = nb.nextNet('echo');
        nb.connect(nE, inst.id, sen.pins.echo!);
        nb.connect(nE, boardInst.id, echo);
      }
      noteOpenPins(inst, [sen.pins.power, sen.pins.gnd, sen.pins.trig!, sen.pins.echo!]);
      nb.lines.push(`${inst.name}: ${sen.pins.trig} to ${trig}, ${sen.pins.echo} to ${echo}, power to ${sen.supplyV} V, GND to GND`);
    } else if (fam === 'sensor-divider') {
      inst.consumed = true;
      const sen = SENSOR_TABLE[inst.type];
      const adc = allocAdc();
      if (!adc) return pinShortage('analog (ADC)', 1, board.adcPins.length);
      connectBoard3v3();
      connectBoardGnd();
      const reused = takeReusable(instances, ['resistor-2pin'], inst.id, '10 kOhm divider resistor', nb, '10 kOhm');
      const rId = reused ? reused.id : nb.addHelper(HELPERS.resistor, '10 kOhm', inst.id, 'voltage divider resistor', 'r');
      const [ra, rb] = pinEndsOf(reused?.type ?? HELPERS.resistor, metas);
      const nMid = nb.nextNet('adc_div');
      nb.connect(logicRail, inst.id, sen.pins.power);
      nb.connect(nMid, inst.id, sen.pins.gnd);
      nb.connect(nMid, boardInst.id, adc);
      nb.connect(nMid, rId, ra);
      nb.connect('gnd', rId, rb);
      draw33Ma += sen.drawMa;
      programPins.push({ label: inst.name, kind: 'potentiometer', pins: { adc } });
      nb.lines.push(`${inst.name}: wired with a 10 kOhm resistor to analog input ${adc}`);
    } else if (fam === 'sensor-analog-temp') {
      inst.consumed = true;
      const adc = allocAdc();
      if (!adc) return pinShortage('analog (ADC)', 1, board.adcPins.length);
      const use5v = inst.info.supplyV === 5 && connectBoard5v();
      if (!use5v) connectBoard3v3();
      connectBoardGnd();
      const pwrRail = use5v ? 'v5' : logicRail;
      const nOut = nb.nextNet('temp');
      nb.connect(pwrRail, inst.id, 'VS');
      nb.connect('gnd', inst.id, 'GND');
      nb.connect(nOut, inst.id, 'VOUT');
      nb.connect(nOut, boardInst.id, adc);
      if (use5v) draw5Ma += inst.info.drawMa ?? 1;
      else draw33Ma += inst.info.drawMa ?? 1;
      programPins.push({ label: inst.name, kind: 'potentiometer', pins: { adc } });
      nb.lines.push(`${inst.name}: power to ${use5v ? '5 V' : '3.3 V'}, ground to GND, temperature voltage to analog input ${adc}`);
    } else if (fam === 'audio-i2s') {
      inst.consumed = true;
      const aud = AUDIO_TABLE[inst.type];
      const bclk = allocGpio();
      const ws = allocGpio();
      const din = allocGpio();
      if (!bclk || !ws || !din) return pinShortage('GPIO', 3, board.gpioPins.length - usedPins.size);
      if (aud.supplyV === 5) {
        if (!connectBoard5v()) return { ok: false, error: `${board.name} has no 5 V rail for ${inst.name}.` };
        nb.connect('v5', inst.id, aud.pins.power);
        draw5Ma += aud.drawMa;
      } else {
        connectBoard3v3();
        nb.connect('v33', inst.id, aud.pins.power);
        draw33Ma += aud.drawMa;
      }
      connectBoardGnd();
      nb.connect('gnd', inst.id, aud.pins.gnd);
      const wired: string[] = [aud.pins.power, aud.pins.gnd, aud.pins.bclk!, aud.pins.ws!, aud.pins.din!];
      const nB = nb.nextNet('bclk');
      const nW = nb.nextNet('lrclk');
      const nD = nb.nextNet('audin');
      nb.connect(nB, boardInst.id, bclk);
      nb.connect(nB, inst.id, aud.pins.bclk!);
      nb.connect(nW, boardInst.id, ws);
      nb.connect(nW, inst.id, aud.pins.ws!);
      nb.connect(nD, boardInst.id, din);
      nb.connect(nD, inst.id, aud.pins.din!);
      if (aud.pins.sda && aud.pins.scl) {
        if (aud.i2cAddress !== undefined) i2cAddresses.push(aud.i2cAddress);
        connectBoard3v3();
        nb.connect('sda', boardInst.id, board.i2c.sda);
        nb.connect('sda', inst.id, aud.pins.sda);
        nb.connect('scl', boardInst.id, board.i2c.scl);
        nb.connect('scl', inst.id, aud.pins.scl);
        ensureI2cPullups(inst.id);
        wired.push(aud.pins.sda, aud.pins.scl);
      }
      noteOpenPins(inst, wired);
      programPins.push({ label: inst.name, kind: 'audio-i2s', pins: { bclk, ws, din } });
      nb.lines.push(`${inst.name}: ${aud.pins.power} to ${aud.supplyV} V, ${aud.pins.gnd} to GND, I2S ${aud.pins.bclk}=${bclk}, ${aud.pins.ws}=${ws}, ${aud.pins.din}=${din}`);
    } else if (fam === 'audio-analog-amp') {
      inst.consumed = true;
      const aud = AUDIO_TABLE[inst.type];
      if (!connectBoard5v()) return { ok: false, error: `${board.name} has no 5 V rail for ${inst.name}.` };
      connectBoardGnd();
      const gp = allocGpio();
      if (!gp) return pinShortage('GPIO', 1, 0);
      const rId = nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, 'audio input series resistor', 'r');
      const nG = nb.nextNet('aud');
      const nIn = nb.nextNet('ampin');
      nb.connect('v5', inst.id, aud.pins.power);
      nb.connect('gnd', inst.id, aud.pins.gnd);
      if (aud.pins.enable) nb.connect('v5', inst.id, aud.pins.enable);
      if (aud.pins.inNeg) nb.connect('gnd', inst.id, aud.pins.inNeg);
      nb.connect(nG, boardInst.id, gp);
      nb.connect(nG, rId, '1');
      nb.connect(nIn, rId, '2');
      nb.connect(nIn, inst.id, aud.pins.inPos!);
      noteOpenPins(inst, [aud.pins.power, aud.pins.gnd, aud.pins.inPos!, ...(aud.pins.inNeg ? [aud.pins.inNeg] : []), ...(aud.pins.enable ? [aud.pins.enable] : [])]);
      draw5Ma += aud.drawMa;
      programPins.push({ label: inst.name, kind: 'buzzer', pins: { sig: gp } });
      nb.lines.push(`${inst.name}: ${aud.pins.power} to 5 V, ${aud.pins.inPos} from ${gp} via 330 ohm, ${aud.pins.inNeg ?? 'GND'} to GND`);
    } else if (fam === 'audio-trigger') {
      inst.consumed = true;
      const aud = AUDIO_TABLE[inst.type];
      if (!connectBoard5v()) return { ok: false, error: `${board.name} has no 5 V rail for ${inst.name}.` };
      connectBoardGnd();
      const gp = allocGpio();
      if (!gp) return pinShortage('GPIO', 1, 0);
      const nT = nb.nextNet('sfx');
      nb.connect('v5', inst.id, aud.pins.power);
      nb.connect('gnd', inst.id, aud.pins.gnd);
      nb.connect(nT, boardInst.id, gp);
      nb.connect(nT, inst.id, aud.pins.trig!);
      noteOpenPins(inst, [aud.pins.power, aud.pins.gnd, aud.pins.trig!]);
      draw5Ma += aud.drawMa;
      programPins.push({ label: inst.name, kind: 'led', pins: { sig: gp } });
      nb.lines.push(`${inst.name}: ${aud.pins.power} to 5 V, GND to GND, trigger ${aud.pins.trig} to ${gp}`);
    } else if (fam === 'driver-hbridge') {
      inst.consumed = true;
      const drv = DRIVER_TABLE[inst.type];
      if (!connectBoard5v()) return { ok: false, error: `${board.name} has no 5 V rail for ${inst.name}.` };
      connectBoardGnd();
      const p1 = allocGpio();
      const p2 = allocGpio();
      if (!p1 || !p2) return pinShortage('GPIO', 2, board.gpioPins.length - usedPins.size);
      const wired: string[] = [drv.pins.power, drv.pins.gnd, drv.pins.in1!, drv.pins.in2!];
      const n1 = nb.nextNet('in1');
      const n2 = nb.nextNet('in2');
      nb.connect('v5', inst.id, drv.pins.power);
      if (drv.pins.motorPower) {
        nb.connect('v5', inst.id, drv.pins.motorPower);
        wired.push(drv.pins.motorPower);
      }
      nb.connect('gnd', inst.id, drv.pins.gnd);
      for (const hPin of drv.pins.enableHigh ?? []) {
        connectBoard3v3();
        nb.connect('v33', inst.id, hPin);
        wired.push(hPin);
      }
      nb.connect(n1, boardInst.id, p1);
      nb.connect(n1, inst.id, drv.pins.in1!);
      nb.connect(n2, boardInst.id, p2);
      nb.connect(n2, inst.id, drv.pins.in2!);
      noteOpenPins(inst, wired, 'motor output / channel 2 — connect motor or leave open');
      draw5Ma += drv.drawMa;
      programPins.push({ label: inst.name, kind: 'driver-hbridge', pins: { in1: p1, in2: p2 } });
      nb.lines.push(`${inst.name}: ${drv.pins.power} to 5 V, GND to GND, ${drv.pins.in1} to ${p1}, ${drv.pins.in2} to ${p2}`);
    } else if (fam === 'driver-stepper') {
      inst.consumed = true;
      const drv = DRIVER_TABLE[inst.type];
      if (!connectBoard5v()) return { ok: false, error: `${board.name} has no 5 V rail for ${inst.name}.` };
      connectBoard3v3();
      connectBoardGnd();
      const pStep = allocGpio();
      const pDir = allocGpio();
      if (!pStep || !pDir) return pinShortage('GPIO', 2, board.gpioPins.length - usedPins.size);
      const wired: string[] = [drv.pins.power, drv.pins.gnd, drv.pins.step!, drv.pins.dir!];
      nb.connect('v33', inst.id, drv.pins.power);
      if (drv.pins.motorPower) {
        nb.connect('v5', inst.id, drv.pins.motorPower);
        wired.push(drv.pins.motorPower);
      }
      nb.connect('gnd', inst.id, drv.pins.gnd);
      for (const hPin of drv.pins.enableHigh ?? []) {
        nb.connect('v33', inst.id, hPin);
        wired.push(hPin);
      }
      for (const lPin of drv.pins.enableLow ?? []) {
        nb.connect('gnd', inst.id, lPin);
        wired.push(lPin);
      }
      const nS = nb.nextNet('step');
      const nD = nb.nextNet('dir');
      nb.connect(nS, boardInst.id, pStep);
      nb.connect(nS, inst.id, drv.pins.step!);
      nb.connect(nD, boardInst.id, pDir);
      nb.connect(nD, inst.id, drv.pins.dir!);
      noteOpenPins(inst, wired, 'motor coil / microstep / optional pin — left open');
      draw5Ma += drv.drawMa;
      programPins.push({ label: inst.name, kind: 'driver-stepper', pins: { step: pStep, dir: pDir } });
      nb.lines.push(`${inst.name}: ${drv.pins.power} to 3V3, ${drv.pins.motorPower ?? '5V'} to 5 V, ${drv.pins.step}=${pStep}, ${drv.pins.dir}=${pDir}, GND to GND`);
    } else if (fam === 'driver-mosfet') {
      inst.consumed = true;
      const drv = DRIVER_TABLE[inst.type];
      if (!connectBoard5v()) return { ok: false, error: `${board.name} has no 5 V rail for ${inst.name}.` };
      connectBoardGnd();
      const gp = allocGpio();
      if (!gp) return pinShortage('GPIO', 1, 0);
      const nSig = nb.nextNet('drv');
      nb.connect('v5', inst.id, drv.pins.power);
      nb.connect('gnd', inst.id, drv.pins.gnd);
      nb.connect(nSig, boardInst.id, gp);
      nb.connect(nSig, inst.id, drv.pins.sig!);
      noteOpenPins(inst, [drv.pins.power, drv.pins.gnd, drv.pins.sig!], 'switched load output — connect your load here');
      draw5Ma += drv.drawMa;
      programPins.push({ label: inst.name, kind: 'motor', pins: { sig: gp } });
      nb.lines.push(`${inst.name}: ${drv.pins.power} to 5 V, GND to GND, ${drv.pins.sig} to ${gp}`);
    } else if (fam === 'driver-i2c') {
      inst.consumed = true;
      const drv = DRIVER_TABLE[inst.type];
      if (drv.i2cAddress !== undefined) i2cAddresses.push(drv.i2cAddress);
      connectBoard3v3();
      connectBoardGnd();
      const wired: string[] = [drv.pins.power, drv.pins.gnd, drv.pins.sda!, drv.pins.scl!];
      nb.connect('v33', inst.id, drv.pins.power);
      if (drv.pins.motorPower) {
        if (!connectBoard5v()) return { ok: false, error: `${board.name} has no 5 V rail for ${inst.name}.` };
        nb.connect('v5', inst.id, drv.pins.motorPower);
        wired.push(drv.pins.motorPower);
        draw5Ma += drv.drawMa;
      } else {
        draw33Ma += drv.drawMa;
      }
      nb.connect('gnd', inst.id, drv.pins.gnd);
      nb.connect('sda', boardInst.id, board.i2c.sda);
      nb.connect('sda', inst.id, drv.pins.sda!);
      nb.connect('scl', boardInst.id, board.i2c.scl);
      nb.connect('scl', inst.id, drv.pins.scl!);
      ensureI2cPullups(inst.id);
      noteOpenPins(inst, wired);
      programPins.push({ label: inst.name, kind: 'driver-i2c', pins: { sda: board.i2c.sda, scl: board.i2c.scl } });
      nb.lines.push(`${inst.name}: ${drv.pins.power} to 3V3, GND to GND, SDA to ${board.i2c.sda}, SCL to ${board.i2c.scl} (with 4.7 kOhm pull-ups)`);
    } else if (fam === 'module-i2c') {
      inst.consumed = true;
      const mod = MODULE_TABLE[inst.type];
      if (mod.i2cAddress !== undefined) i2cAddresses.push(mod.i2cAddress);
      connectBoard3v3();
      connectBoardGnd();
      nb.connect('v33', inst.id, mod.pins.power);
      nb.connect('gnd', inst.id, mod.pins.gnd);
      nb.connect('sda', boardInst.id, board.i2c.sda);
      nb.connect('sda', inst.id, mod.pins.sda!);
      nb.connect('scl', boardInst.id, board.i2c.scl);
      nb.connect('scl', inst.id, mod.pins.scl!);
      ensureI2cPullups(inst.id);
      noteOpenPins(inst, [mod.pins.power, mod.pins.gnd, mod.pins.sda!, mod.pins.scl!]);
      draw33Ma += mod.drawMa;
      programPins.push({ label: inst.name, kind: 'module-i2c', pins: { sda: board.i2c.sda, scl: board.i2c.scl } });
      nb.lines.push(`${inst.name}: ${mod.pins.power} to 3V3, GND to GND, ${mod.pins.sda} to ${board.i2c.sda}, ${mod.pins.scl} to ${board.i2c.scl} (with 4.7 kOhm pull-ups)`);
    } else if (fam === 'module-spi') {
      inst.consumed = true;
      const mod = MODULE_TABLE[inst.type];
      const csPin = allocGpio(board.spi.cs);
      const rstPin = mod.pins.rst ? allocGpio() : null;
      if (!csPin || (mod.pins.rst && !rstPin)) return pinShortage('GPIO', 2, board.gpioPins.length - usedPins.size);
      connectBoard3v3();
      connectBoardGnd();
      const wired: string[] = [mod.pins.power, mod.pins.gnd, mod.pins.sck!, mod.pins.mosi!, mod.pins.miso!, mod.pins.cs!];
      nb.connect('v33', inst.id, mod.pins.power);
      nb.connect('gnd', inst.id, mod.pins.gnd);
      nb.connect('sck', boardInst.id, board.spi.sck);
      nb.connect('sck', inst.id, mod.pins.sck!);
      nb.connect('mosi', boardInst.id, board.spi.mosi);
      nb.connect('mosi', inst.id, mod.pins.mosi!);
      nb.connect('miso', boardInst.id, board.spi.miso);
      nb.connect('miso', inst.id, mod.pins.miso!);
      const nCs = nb.nextNet('cs');
      nb.connect(nCs, boardInst.id, csPin);
      nb.connect(nCs, inst.id, mod.pins.cs!);
      if (mod.pins.rst && rstPin) {
        const nR = nb.nextNet('rst');
        nb.connect(nR, boardInst.id, rstPin);
        nb.connect(nR, inst.id, mod.pins.rst);
        wired.push(mod.pins.rst);
      }
      noteOpenPins(inst, wired);
      draw33Ma += mod.drawMa;
      programPins.push({ label: inst.name, kind: 'module-spi', pins: { sck: board.spi.sck, mosi: board.spi.mosi, miso: board.spi.miso, cs: csPin } });
      nb.lines.push(`${inst.name}: SPI SCK=${board.spi.sck}, MOSI=${board.spi.mosi}, MISO=${board.spi.miso}, CS=${csPin}, ${mod.pins.power} to 3V3, GND to GND`);
    } else if (fam === 'module-nav-encoder') {
      inst.consumed = true;
      const mod = MODULE_TABLE[inst.type];
      const inputs = mod.pins.inputs ?? [];
      connectBoardGnd();
      nb.connect('gnd', inst.id, mod.pins.gnd);
      if (mod.pins.gnd2) nb.connect('gnd', inst.id, mod.pins.gnd2);
      const assigned: Record<string, string> = {};
      for (const pinName of inputs) {
        const gp = allocGpio();
        if (!gp) return pinShortage('GPIO', inputs.length, board.gpioPins.length - usedPins.size);
        assigned[pinName.toLowerCase()] = gp;
        const net = nb.nextNet('nav');
        nb.connect(net, boardInst.id, gp);
        nb.connect(net, inst.id, pinName);
      }
      programPins.push({ label: inst.name, kind: 'switch', pins: assigned });
      nb.lines.push(`${inst.name}: ${inputs.join('/')} to ${Object.values(assigned).join(', ')}, commons to GND`);
    } else if (fam === 'module-neokey') {
      inst.consumed = true;
      const mod = MODULE_TABLE[inst.type];
      if (!connectBoard5v()) return { ok: false, error: `${board.name} has no 5 V rail for ${inst.name}.` };
      connectBoardGnd();
      const gpNeo = allocGpio();
      const gpSw = allocGpio();
      if (!gpNeo || !gpSw) return pinShortage('GPIO', 2, board.gpioPins.length - usedPins.size);
      const rId = nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, 'NeoPixel data resistor', 'r');
      const nG = nb.nextNet('neo');
      const nD = nb.nextNet('din');
      const nSw = nb.nextNet('key');
      nb.connect('v5', inst.id, mod.pins.power);
      nb.connect('gnd', inst.id, mod.pins.gnd);
      nb.connect('gnd', inst.id, mod.pins.swGnd!);
      nb.connect(nG, boardInst.id, gpNeo);
      nb.connect(nG, rId, '1');
      nb.connect(nD, rId, '2');
      nb.connect(nD, inst.id, mod.pins.din!);
      nb.connect(nSw, boardInst.id, gpSw);
      nb.connect(nSw, inst.id, mod.pins.sw!);
      noteOpenPins(inst, [mod.pins.power, mod.pins.gnd, mod.pins.din!, mod.pins.sw!, mod.pins.swGnd!]);
      draw5Ma += mod.drawMa;
      programPins.push({ label: inst.name, kind: 'switch', pins: { key: gpSw } });
      nb.lines.push(`${inst.name}: ${mod.pins.din} to ${gpNeo} via 330 ohm, ${mod.pins.sw} to ${gpSw}, ${mod.pins.power} to 5 V, GND to GND`);
    } else if (fam === 'module-neopixel') {
      inst.consumed = true;
      const mod = MODULE_TABLE[inst.type];
      if (!connectBoard5v()) return { ok: false, error: `${board.name} has no 5 V rail for ${inst.name}.` };
      connectBoardGnd();
      const gp = allocGpio();
      if (!gp) return pinShortage('GPIO', 1, 0);
      const rId = nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, 'NeoPixel data resistor', 'r');
      const nG = nb.nextNet('neo');
      const nD = nb.nextNet('din');
      nb.connect('v5', inst.id, mod.pins.power);
      nb.connect('gnd', inst.id, mod.pins.gnd);
      nb.connect(nG, boardInst.id, gp);
      nb.connect(nG, rId, '1');
      nb.connect(nD, rId, '2');
      nb.connect(nD, inst.id, mod.pins.din!);
      noteOpenPins(inst, [mod.pins.power, mod.pins.gnd, mod.pins.din!]);
      draw5Ma += mod.drawMa;
      programPins.push({ label: inst.name, kind: 'display-neopixel', pins: { din: gp } });
      nb.lines.push(`${inst.name}: ${mod.pins.din} to ${gp} via 330 ohm, ${mod.pins.power} to 5 V, GND to GND`);
    }
  }

  // Wire LEDs, switches, buzzers, relays, motors.
  for (const inst of instances) {
    if (inst.consumed) continue;
    const fam = inst.info.family;

    if (fam === 'led-2pin') {
      inst.consumed = true;
      const gp = allocGpio();
      if (!gp) return pinShortage('GPIO', 1, 0);
      connectBoardGnd();
      const reused = takeReusable(instances, ['resistor-2pin'], inst.id, 'LED current limiter (330 ohm)', nb, '330 ohm');
      const rId = reused ? reused.id : nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, 'LED current limiter', 'r');
      const [ra, rb] = pinEndsOf(reused?.type ?? HELPERS.resistor, metas);
      const lp = ledPinsOf(inst.type, metas);
      const nG = nb.nextNet('gp');
      const nA = nb.nextNet('led');
      nb.connect(nG, boardInst.id, gp);
      nb.connect(nG, rId, ra);
      nb.connect(nA, rId, rb);
      nb.connect(nA, inst.id, lp.anode);
      nb.connect('gnd', inst.id, lp.cathode);
      gpioMa += 6;
      draw33Ma += 6;
      programPins.push({ label: inst.name, kind: 'led', pins: { sig: gp } });
      nb.lines.push(`${inst.name}: long leg (${lp.anode}) to ${gp} through ${reused ? 'your' : 'a'} 330 ohm resistor, short leg (${lp.cathode}) to GND`);
    } else if (fam === 'led-rgb') {
      inst.consumed = true;
      const gR = allocGpio();
      const gG = allocGpio();
      const gB = allocGpio();
      if (!gR || !gG || !gB) return pinShortage('GPIO', 3, board.gpioPins.length - usedPins.size);
      connectBoardGnd();
      nb.connect('gnd', inst.id, 'K');
      for (const [ch, gp] of [['R', gR], ['G', gG], ['B', gB]] as const) {
        const reused = takeReusable(instances, ['resistor-2pin'], inst.id, `RGB ${ch} limiter (330 ohm)`, nb, '330 ohm');
        const rId = reused ? reused.id : nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, `RGB ${ch} limiter`, 'r');
        const [ra, rb] = pinEndsOf(reused?.type ?? HELPERS.resistor, metas);
        const nG = nb.nextNet(`gp_${ch.toLowerCase()}`);
        const nCh = nb.nextNet(`rgb_${ch.toLowerCase()}`);
        nb.connect(nG, boardInst.id, gp);
        nb.connect(nG, rId, ra);
        nb.connect(nCh, rId, rb);
        nb.connect(nCh, inst.id, ch);
      }
      gpioMa += 15;
      draw33Ma += 15;
      programPins.push({ label: inst.name, kind: 'led', pins: { sig: gR } });
      nb.lines.push(`${inst.name}: R=${gR}, G=${gG}, B=${gB} each via 330 ohm resistor, common cathode K to GND`);
    } else if (fam === 'buzzer') {
      inst.consumed = true;
      const gp = allocGpio();
      if (!gp) return pinShortage('GPIO', 1, 0);
      connectBoardGnd();
      const reused = takeReusable(instances, ['resistor-2pin'], inst.id, 'buzzer series resistor (330 ohm)', nb, '330 ohm');
      const rId = reused ? reused.id : nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, 'buzzer current limiter', 'r');
      const [ra, rb] = pinEndsOf(reused?.type ?? HELPERS.resistor, metas);
      const nG = nb.nextNet('gp');
      const nB = nb.nextNet('bz');
      nb.connect(nG, boardInst.id, gp);
      nb.connect(nG, rId, ra);
      nb.connect(nB, rId, rb);
      nb.connect(nB, inst.id, '+');
      nb.connect('gnd', inst.id, '-');
      gpioMa += 8;
      draw33Ma += 8;
      programPins.push({ label: inst.name, kind: 'buzzer', pins: { sig: gp } });
      nb.lines.push(`${inst.name}: + to ${gp} through ${reused ? 'your' : 'a'} 330 ohm resistor, - to GND`);
    } else if (fam === 'switch-tactile') {
      inst.consumed = true;
      const gp = allocGpio();
      if (!gp) return pinShortage('GPIO', 1, 0);
      connectBoardGnd();
      const nSw = nb.nextNet('sw');
      nb.connect(nSw, boardInst.id, gp);
      nb.connect(nSw, inst.id, '1');
      nb.connect('gnd', inst.id, '2');
      programPins.push({ label: inst.name, kind: 'switch', pins: { btn: gp } });
      nb.lines.push(`${inst.name}: pin 1 to ${gp} (internal pull-up), pin 2 to GND`);
    } else if (fam === 'switch-spdt') {
      inst.consumed = true;
      const gp = allocGpio();
      if (!gp) return pinShortage('GPIO', 1, 0);
      connectBoard3v3();
      connectBoardGnd();
      const nSw = nb.nextNet('sw');
      nb.connect('gnd', inst.id, '1');
      nb.connect(nSw, inst.id, '2');
      nb.connect(nSw, boardInst.id, gp);
      nb.connect('v33', inst.id, '3');
      programPins.push({ label: inst.name, kind: 'switch', pins: { com: gp } });
      nb.lines.push(`${inst.name}: pin 2 (common) to ${gp}, pin 1 to GND, pin 3 to 3V3`);
    } else if (fam === 'switch-encoder') {
      inst.consumed = true;
      const pa = allocGpio();
      const pb = allocGpio();
      const ps = allocGpio();
      if (!pa || !pb || !ps) return pinShortage('GPIO', 3, board.gpioPins.length - usedPins.size);
      connectBoardGnd();
      const na = nb.nextNet('enca');
      const nbn = nb.nextNet('encb');
      const ns = nb.nextNet('encs');
      nb.connect(na, boardInst.id, pa);
      nb.connect(na, inst.id, 'A');
      nb.connect(nbn, boardInst.id, pb);
      nb.connect(nbn, inst.id, 'B');
      nb.connect(ns, boardInst.id, ps);
      nb.connect(ns, inst.id, 'S1');
      nb.connect('gnd', inst.id, 'C');
      nb.connect('gnd', inst.id, 'S2');
      programPins.push({ label: inst.name, kind: 'switch', pins: { a: pa, b: pb, sw: ps } });
      nb.lines.push(`${inst.name}: A to ${pa}, B to ${pb}, S1 to ${ps}, C and S2 to GND`);
    } else if (fam === 'switch-bcd') {
      inst.consumed = true;
      const bitNames = ['1', '2', '4', '8'];
      const assigned: Record<string, string> = {};
      for (const bit of bitNames) {
        const gp = allocGpio();
        if (!gp) return pinShortage('GPIO', 4, board.gpioPins.length - usedPins.size);
        assigned[`b${bit}`] = gp;
        const net = nb.nextNet('bcd');
        nb.connect(net, boardInst.id, gp);
        nb.connect(net, inst.id, bit);
      }
      connectBoardGnd();
      nb.connect('gnd', inst.id, 'C');
      programPins.push({ label: inst.name, kind: 'switch', pins: assigned });
      nb.lines.push(`${inst.name}: bits 1/2/4/8 to ${Object.values(assigned).join(', ')}, common C to GND`);
    } else if (fam === 'switch-dip') {
      inst.consumed = true;
      const ways = metas[inst.type].pins.length / 2;
      const assigned: Record<string, string> = {};
      for (let k = 1; k <= ways; k++) {
        const gp = allocGpio();
        if (!gp) return pinShortage('GPIO', ways, board.gpioPins.length - usedPins.size);
        assigned[`s${k}`] = gp;
        const net = nb.nextNet('dip');
        nb.connect(net, boardInst.id, gp);
        nb.connect(net, inst.id, String(k));
        nb.connect('gnd', inst.id, String(ways * 2 + 1 - k));
      }
      connectBoardGnd();
      programPins.push({ label: inst.name, kind: 'switch', pins: assigned });
      nb.lines.push(`${inst.name}: pins 1..${ways} to ${Object.values(assigned).slice(0, 4).join(', ')}${ways > 4 ? '...' : ''}, opposite pins to GND`);
    } else if (fam === 'relay-driven') {
      inst.consumed = true;
      const relay = resolveRelaySpec(inst.type, metas[inst.type])!;
      if (!connectBoard5v()) return { ok: false, error: `${board.name} has no 5 V rail for relay ${inst.name}.` };
      connectBoardGnd();
      const gp = allocGpio();
      if (!gp) return pinShortage('GPIO', 1, 0);

      const reusedQ = takeReusable(instances, ['transistor-npn'], inst.id, 'relay coil switch', nb);
      const qId = reusedQ ? reusedQ.id : nb.addHelper(HELPERS.npn, 'Transistor 2N3904', inst.id, 'drives relay coil from board pin', 'q');
      const [qE, qB, qC] = ['E', 'B', 'C'];
      const reusedRb = takeReusable(instances, ['resistor-2pin'], inst.id, 'relay base resistor (1 kOhm)', nb, '1 kOhm');
      const rbId = reusedRb ? reusedRb.id : nb.addHelper(HELPERS.resistor, '1 kOhm', inst.id, 'transistor base resistor', 'r');
      const reusedD = takeReusable(instances, ['diode-2pin', 'diode-to220'], inst.id, 'relay flyback diode', nb);
      const dId = reusedD ? reusedD.id : nb.addHelper(HELPERS.diode, '1N4007 flyback', inst.id, 'clamps coil kickback', 'di');

      const [rba, rbb] = pinEndsOf(reusedRb?.type ?? HELPERS.resistor, metas);
      const dp = diodePinsOf(reusedD?.type ?? HELPERS.diode, metas);
      const nG = nb.nextNet('gp');
      const nBase = nb.nextNet('base');
      const nCoil = nb.nextNet('coil');

      nb.connect(nG, boardInst.id, gp);
      nb.connect(nG, rbId, rba);
      nb.connect(nBase, rbId, rbb);
      nb.connect(nBase, qId, qB);
      nb.connect('gnd', qId, qE);
      nb.connect('v5', inst.id, relay.coilA);
      nb.connect('v5', dId, dp.cathode);
      nb.connect(nCoil, inst.id, relay.coilB);
      nb.connect(nCoil, dId, dp.anode);
      nb.connect(nCoil, qId, qC);
      if (relay.shield) nb.connect('gnd', inst.id, relay.shield);

      // Bring switched contact COM/NO out to a real 2-pin terminal (reusing one only if it is a 2-pin terminal).
      const outTerm = instances.find(
        item => !item.consumed && item.info.family === 'terminal' && metas[item.type].pins.length === 2,
      );
      let termId: string;
      if (outTerm) {
        outTerm.consumed = true;
        nb.added.push({
          id: outTerm.id,
          type: outTerm.type,
          label: outTerm.name,
          forPartId: inst.id,
          reused: true,
          why: 'relay switched output terminal',
        });
        termId = outTerm.id;
      } else {
        termId = nb.addHelper(HELPERS.powerTerminal, 'Relay output', inst.id, 'switched contact COM / NO output', 'j');
      }
      const nCom = nb.nextNet('rcom');
      const nNo = nb.nextNet('rno');
      nb.connect(nCom, inst.id, relay.com);
      nb.connect(nCom, termId, '1');
      nb.connect(nNo, inst.id, relay.no);
      nb.connect(nNo, termId, '2');
      if (relay.nc) nb.addOpen(inst.id, inst.name, relay.nc, 'normally closed contact (optional)', false);

      draw5Ma += relay.coilMa;
      gpioMa += 3;
      programPins.push({ label: inst.name, kind: 'relay', pins: { sig: gp } });
      nb.lines.push(`${inst.name}: coil ${relay.coilA}/${relay.coilB} driven from ${gp} via 1 kOhm resistor, NPN ${qId}, and flyback diode ${dId}; contact ${relay.com}/${relay.no} on ${termId}`);
    } else if (fam === 'motor-dc') {
      inst.consumed = true;
      if (!connectBoard5v()) return { ok: false, error: `${board.name} has no 5 V rail for ${inst.name}.` };
      connectBoardGnd();
      const gp = allocGpio();
      if (!gp) return pinShortage('GPIO', 1, 0);

      const reusedQ = takeReusable(instances, ['transistor-mosfet', 'transistor-npn'], inst.id, 'motor switch', nb);
      const qId = reusedQ ? reusedQ.id : nb.addHelper(HELPERS.mosfet, 'MOSFET IRLZ44N', inst.id, 'switches motor power', 'q');
      const [qG, qD, qS] = reusedQ?.info.family === 'transistor-npn' ? ['B', 'C', 'E'] : ['G', 'D', 'S'];
      const reusedRb = takeReusable(instances, ['resistor-2pin'], inst.id, 'driver gate resistor (1 kOhm)', nb, '1 kOhm');
      const rbId = reusedRb ? reusedRb.id : nb.addHelper(HELPERS.resistor, '1 kOhm', inst.id, 'gate current limiter', 'r');
      const reusedD = takeReusable(instances, ['diode-2pin', 'diode-to220'], inst.id, 'motor flyback diode', nb);
      const dId = reusedD ? reusedD.id : nb.addHelper(HELPERS.diode, '1N4007 flyback', inst.id, 'clamps motor kickback', 'di');

      const [rba, rbb] = pinEndsOf(reusedRb?.type ?? HELPERS.resistor, metas);
      const [mA, mB] = pinEndsOf(inst.type, metas);
      const dp = diodePinsOf(reusedD?.type ?? HELPERS.diode, metas);
      const nG = nb.nextNet('gp');
      const nBase = nb.nextNet('base');
      const nMot = nb.nextNet('mot');

      nb.connect(nG, boardInst.id, gp);
      nb.connect(nG, rbId, rba);
      nb.connect(nBase, rbId, rbb);
      nb.connect(nBase, qId, qG);
      nb.connect('gnd', qId, qS);
      nb.connect('v5', inst.id, mA);
      nb.connect('v5', dId, dp.cathode);
      nb.connect(nMot, inst.id, mB);
      nb.connect(nMot, dId, dp.anode);
      nb.connect(nMot, qId, qD);
      draw5Ma += inst.info.drawMa ?? 150;
      gpioMa += 3;
      programPins.push({ label: inst.name, kind: 'motor', pins: { sig: gp } });
      nb.lines.push(`${inst.name}: driven from ${gp} via 1 kOhm resistor, driver ${qId}, and flyback diode ${dId} on 5 V`);
    } else if (fam === 'motor-speed-board') {
      inst.consumed = true;
      if (!connectBoard5v()) return { ok: false, error: `${board.name} has no 5 V rail for ${inst.name}.` };
      connectBoardGnd();
      const reusedMot = takeReusable(instances, ['motor-dc'], inst.id, 'DC motor', nb);
      const motId = reusedMot ? reusedMot.id : nb.addHelper('n20-gearmotor', 'N20 gearmotor', inst.id, 'DC motor driven by 1803BK speed board', 'm');
      const [mA, mB] = pinEndsOf(reusedMot?.type ?? 'n20-gearmotor', metas);
      const rLimId = nb.addHelper('kc-r-axial-din0414-l11-9', '10 ohm 2W current limit', inst.id, 'caps stalled motor inside 500 mA USB budget', 'r');
      const [ra, rb] = pinEndsOf('kc-r-axial-din0414-l11-9', metas);
      const nPlus = nb.nextNet('mp');
      const nLim = nb.nextNet('mlim');
      const nMinus = nb.nextNet('mm');
      nb.connect('v5', inst.id, 'Power+');
      nb.connect('gnd', inst.id, 'Power-');
      nb.connect(nPlus, inst.id, 'Motor+');
      nb.connect(nPlus, rLimId, ra);
      nb.connect(nLim, rLimId, rb);
      nb.connect(nLim, motId, mA);
      nb.connect(nMinus, inst.id, 'Motor-');
      nb.connect(nMinus, motId, mB);
      draw5Ma += 90;
      nb.lines.push(`${inst.name}: Power+/Power- on 5 V, Motor+ through 10 ohm 2 W limiter to ${motId} ${mA}, Motor- to ${mB}. Check the labels printed under your board before you solder.`);
    } else if (fam === 'motor-servo') {
      inst.consumed = true;
      if (!connectBoard5v()) return { ok: false, error: `${board.name} has no 5 V rail for ${inst.name}.` };
      connectBoardGnd();
      const gp = allocGpio();
      if (!gp) return pinShortage('GPIO', 1, 0);
      const hdrId = nb.addHelper(HELPERS.header3, 'Servo 3-pin header', inst.id, 'plugs onto 3-wire servo pigtail (GND, 5V, PWM)', 'j');
      const rSig = nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, 'servo PWM signal protection', 'r');
      const [rsa, rsb] = pinEndsOf(HELPERS.resistor, metas);
      const nG = nb.nextNet('srv_g');
      const nSig = nb.nextNet('srv_pwm');
      nb.connect('gnd', hdrId, '1');
      nb.connect('v5', hdrId, '2');
      nb.connect(nG, boardInst.id, gp);
      nb.connect(nG, rSig, rsa);
      nb.connect(nSig, rSig, rsb);
      nb.connect(nSig, hdrId, '3');
      draw5Ma += inst.info.drawMa ?? 200;
      gpioMa += 2;
      programPins.push({ label: inst.name, kind: 'motor', pins: { sig: gp } });
      nb.lines.push(`${inst.name}: 3-pin header ${hdrId} (1=GND, 2=5V, 3=PWM from ${gp} via 330 ohm)`);
    } else if (fam === 'motor-stepper-28byj') {
      inst.consumed = true;
      if (!connectBoard5v()) return { ok: false, error: `${board.name} has no 5 V rail for ${inst.name}.` };
      connectBoardGnd();
      const gPins: string[] = [];
      for (let k = 0; k < 4; k++) {
        const g = allocGpio();
        if (g) gPins.push(g);
      }
      if (gPins.length < 4) return pinShortage('GPIO', 4, board.gpioPins.length - usedPins.size);
      const reusedUln = takeReusable(instances, ['ic-uln2003'], inst.id, 'ULN2003 stepper driver', nb);
      const ulnId = reusedUln ? reusedUln.id : nb.addHelper(HELPERS.uln2003, 'ULN2003A driver', inst.id, 'drives 28BYJ-48 coils', 'u');
      const hdrId = nb.addHelper(HELPERS.header5, '28BYJ-48 5-pin header', inst.id, 'plugs onto 5-wire stepper pigtail', 'j');
      nb.connect('gnd', ulnId, 'GND');
      nb.connect('v5', ulnId, 'COM');
      nb.connect('v5', hdrId, '1');
      for (let k = 0; k < 4; k++) {
        const nIn = nb.nextNet(`stp_in${k + 1}`);
        const nOut = nb.nextNet(`stp_out${k + 1}`);
        nb.connect(nIn, boardInst.id, gPins[k]);
        nb.connect(nIn, ulnId, `IN${k + 1}`);
        nb.connect(nOut, ulnId, `OUT${k + 1}`);
        nb.connect(nOut, hdrId, String(k + 2));
      }
      draw5Ma += inst.info.drawMa ?? 240;
      gpioMa += 8;
      nb.lines.push(`${inst.name}: driven via ULN2003 ${ulnId} (IN1..4=${gPins.join(',')}) and 5-pin stepper header ${hdrId}`);
    }
  }

  // Wire remaining connectors, terminals, capacitors, resistors, diodes, NPN, NE555.
  for (const inst of instances) {
    if (inst.consumed) continue;
    const fam = inst.info.family;

    if (fam === 'cap-electrolytic' || fam === 'cap-ceramic') {
      inst.consumed = true;
      connectBoard3v3();
      connectBoardGnd();
      const [pa, pb] = pinEndsOf(inst.type, metas);
      nb.connect('v33', inst.id, pa);
      nb.connect('gnd', inst.id, pb);
      nb.lines.push(`${inst.name}: decoupling across 3V3 (${pa}) and GND (${pb})`);
    } else if (fam === 'diode-2pin' || fam === 'diode-to220') {
      inst.consumed = true;
      connectBoard3v3();
      connectBoardGnd();
      const dp = diodePinsOf(inst.type, metas);
      nb.connect('v33', inst.id, dp.cathode);
      nb.connect('gnd', inst.id, dp.anode);
      nb.lines.push(`${inst.name}: reverse-polarity protection clamp across 3V3 (${dp.cathode}) and GND (${dp.anode})`);
    } else if (fam === 'resistor-2pin') {
      inst.consumed = true;
      const gp = allocGpio();
      if (!gp) return pinShortage('GPIO', 1, 0);
      connectBoardGnd();
      const ledId = nb.addHelper(HELPERS.led, 'Indicator LED', inst.id, 'LED driven through your resistor', 'd');
      const [ra, rb] = pinEndsOf(inst.type, metas);
      const nG = nb.nextNet('gp');
      const nLed = nb.nextNet('led');
      nb.connect(nG, boardInst.id, gp);
      nb.connect(nG, inst.id, ra);
      nb.connect(nLed, inst.id, rb);
      nb.connect(nLed, ledId, 'A');
      nb.connect('gnd', ledId, 'K');
      gpioMa += 6;
      draw33Ma += 6;
      programPins.push({ label: inst.name, kind: 'led', pins: { sig: gp } });
      nb.lines.push(`${inst.name}: wired in series from ${gp} to indicator LED ${ledId} and GND`);
    } else if (fam === 'resistor-sip') {
      inst.consumed = true;
      const pinNames = metas[inst.type].pins.map(([n]) => n);
      connectBoard3v3();
      nb.connect('v33', inst.id, pinNames[0]);
      const gList: string[] = [];
      for (let i = 1; i < pinNames.length; i++) {
        const gp = allocGpio();
        if (!gp) return pinShortage('GPIO', pinNames.length - 1, board.gpioPins.length - usedPins.size);
        gList.push(gp);
        const net = nb.nextNet('sip');
        nb.connect(net, inst.id, pinNames[i]);
        nb.connect(net, boardInst.id, gp);
      }
      nb.lines.push(`${inst.name}: common pin 1 to power, pins 2..${pinNames.length} pull-ups to ${gList.slice(0, 4).join(', ')}${gList.length > 4 ? ` (+${gList.length - 4} more)` : ''}`);
    } else if (fam === 'transistor-npn') {
      inst.consumed = true;
      const gp = allocGpio();
      if (!gp) return pinShortage('control', 1, 0);
      connectBoard3v3();
      connectBoardGnd();
      const rbId = nb.addHelper(HELPERS.resistor, '1 kOhm', inst.id, 'control resistor', 'r');
      const rlId = nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, 'light current limiter', 'r');
      const ledId = nb.addHelper(HELPERS.led, 'LED 5 mm', inst.id, 'switched light', 'd');
      const nG = nb.nextNet('gp');
      const nBase = nb.nextNet('base');
      const nCol = nb.nextNet('col');
      const nLed = nb.nextNet('led');
      nb.connect(nG, boardInst.id, gp);
      nb.connect(nG, rbId, '1');
      nb.connect(nBase, rbId, '2');
      nb.connect(nBase, inst.id, 'B');
      nb.connect('gnd', inst.id, 'E');
      nb.connect(logicRail, rlId, '1');
      nb.connect(nLed, rlId, '2');
      nb.connect(nLed, ledId, 'A');
      nb.connect(nCol, ledId, 'K');
      nb.connect(nCol, inst.id, 'C');
      gpioMa += 3;
      draw33Ma += 8;
      nb.lines.push(`${inst.name}: switched from ${gp} through a 1 kOhm resistor, driving a light`);
    } else if (fam === 'transistor-pnp') {
      inst.consumed = true;
      const gp = allocGpio();
      if (!gp) return pinShortage('control', 1, 0);
      const use5v = board.logicV === 5 && connectBoard5v();
      if (!use5v) connectBoard3v3();
      connectBoardGnd();
      const pwrRail = use5v ? 'v5' : logicRail;
      const rbId = nb.addHelper(HELPERS.resistor, '1 kOhm', inst.id, 'control resistor', 'r');
      const rlId = nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, 'light current limiter', 'r');
      const ledId = nb.addHelper(HELPERS.led, 'LED 5 mm', inst.id, 'switched light', 'd');
      const nG = nb.nextNet('gp');
      const nBase = nb.nextNet('base');
      const nCol = nb.nextNet('col');
      const nLed = nb.nextNet('led');
      nb.connect(pwrRail, inst.id, 'E');
      nb.connect(nG, boardInst.id, gp);
      nb.connect(nG, rbId, '1');
      nb.connect(nBase, rbId, '2');
      nb.connect(nBase, inst.id, 'B');
      nb.connect(nCol, inst.id, 'C');
      nb.connect(nCol, rlId, '1');
      nb.connect(nLed, rlId, '2');
      nb.connect(nLed, ledId, 'A');
      nb.connect('gnd', ledId, 'K');
      gpioMa += 3;
      if (use5v) draw5Ma += 8;
      else draw33Ma += 8;
      nb.lines.push(`${inst.name}: plus-side switch driven from ${gp} through a 1 kOhm resistor, lighting an LED`);
    } else if (fam === 'transistor-mosfet') {
      inst.consumed = true;
      const gp = allocGpio();
      if (!gp) return pinShortage('control', 1, 0);
      connectBoard3v3();
      connectBoardGnd();
      const rgId = nb.addHelper(HELPERS.resistor, '220 ohm', inst.id, 'gate protection resistor', 'r');
      const rlId = nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, 'light current limiter', 'r');
      const ledId = nb.addHelper(HELPERS.led, 'LED 5 mm', inst.id, 'switched light', 'd');
      const nG = nb.nextNet('gp');
      const nGate = nb.nextNet('gate');
      const nDrn = nb.nextNet('drain');
      const nLed = nb.nextNet('led');
      nb.connect(nG, boardInst.id, gp);
      nb.connect(nG, rgId, '1');
      nb.connect(nGate, rgId, '2');
      nb.connect(nGate, inst.id, 'G');
      nb.connect('gnd', inst.id, 'S');
      nb.connect(logicRail, rlId, '1');
      nb.connect(nLed, rlId, '2');
      nb.connect(nLed, ledId, 'A');
      nb.connect(nDrn, ledId, 'K');
      nb.connect(nDrn, inst.id, 'D');
      gpioMa += 1;
      draw33Ma += 8;
      nb.lines.push(`${inst.name}: switched from ${gp} through a 220 ohm resistor, driving a light`);
    } else if (fam === 'ref-tl431') {
      inst.consumed = true;
      const adc = allocAdc();
      connectBoard3v3();
      connectBoardGnd();
      const rId = nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, 'sets 2.5 V reference current', 'r');
      const nRef = nb.nextNet('ref25');
      nb.connect(logicRail, rId, '1');
      nb.connect(nRef, rId, '2');
      nb.connect(nRef, inst.id, 'K');
      nb.connect(nRef, inst.id, 'REF');
      nb.connect('gnd', inst.id, 'A');
      if (adc) {
        nb.connect(nRef, boardInst.id, adc);
        programPins.push({ label: inst.name, kind: 'potentiometer', pins: { adc } });
      }
      draw33Ma += 3;
      nb.lines.push(`${inst.name}: holds a steady 2.5 V reference through a 330 ohm resistor${adc ? `, measured on ${adc}` : ''}`);
    } else if (fam === 'connector-audio-jack') {
      inst.consumed = true;
      const gp = allocGpio();
      if (!gp) return pinShortage('GPIO', 1, 0);
      connectBoardGnd();
      const rId = nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, 'audio output series resistor', 'r');
      const nG = nb.nextNet('aud');
      const nTip = nb.nextNet('tip');
      nb.connect('gnd', inst.id, 'S');
      nb.connect(nG, boardInst.id, gp);
      nb.connect(nG, rId, '1');
      nb.connect(nTip, rId, '2');
      nb.connect(nTip, inst.id, 'T');
      nb.connect(nTip, inst.id, 'R');
      for (const opt of ['TN', 'RN']) {
        if (metas[inst.type].pins.some(([n]) => n === opt)) {
          nb.addOpen(inst.id, inst.name, opt, 'normalled plug-detect contact (optional)', false);
        }
      }
      gpioMa += 5;
      nb.lines.push(`${inst.name}: sleeve (S) to GND, tip (T) and ring (R) to ${gp} through 330 ohm resistor`);
    } else if (fam === 'connector-sma') {
      inst.consumed = true;
      const gp = allocGpio();
      if (!gp) return pinShortage('GPIO', 1, 0);
      connectBoardGnd();
      const nSig = nb.nextNet('rf');
      nb.connect(nSig, boardInst.id, gp);
      nb.connect(nSig, inst.id, '1');
      nb.connect('gnd', inst.id, '2');
      nb.lines.push(`${inst.name}: centre pin 1 to ${gp}, shield pin 2 to GND`);
    } else if (fam === 'connector-header' || fam === 'terminal') {
      inst.consumed = true;
      const pinNames = metas[inst.type].pins.map(([n]) => n);
      const nPins = pinNames.length;
      connectBoardGnd();
      connectBoard3v3();
      nb.connect('gnd', inst.id, pinNames[0]);
      nb.connect('v33', inst.id, pinNames[1]);
      let startIdx = 2;
      const freeNow = board.gpioPins.filter(p => !usedPins.has(p) && !reservedPins.has(p)).length;
      if (nPins - 2 > freeNow && board.v5Pin) {
        connectBoard5v();
        nb.connect('v5', inst.id, pinNames[2]);
        startIdx = 3;
      }
      const sigs: string[] = [];
      for (let i = startIdx; i < nPins; i++) {
        const gp = allocGpio();
        if (!gp) return pinShortage('GPIO', nPins - startIdx, freeNow);
        sigs.push(gp);
        const net = nb.nextNet('io');
        nb.connect(net, boardInst.id, gp);
        nb.connect(net, inst.id, pinNames[i]);
      }
      nb.lines.push(
        nPins === 2
          ? `${inst.name}: pin 1 to ground, pin 2 to power`
          : `${inst.name}: pin 1 to ground, pin 2 to power${startIdx === 3 ? `, pin 3 to ${board.v5Pin}` : ''}, pins ${startIdx + 1}..${nPins} to ${sigs.slice(0, 4).join(', ')}${sigs.length > 4 ? ` (+${sigs.length - 4} more)` : ''}`,
      );
    } else if (fam === 'ic-ne555') {
      inst.consumed = true;
      if (!connectBoard5v()) return { ok: false, error: `${board.name} has no 5 V rail for NE555.` };
      connectBoardGnd();
      const gp = allocGpio();
      if (!gp) return pinShortage('GPIO', 1, 0);
      const r1Id = nb.addHelper(HELPERS.resistor, '10 kOhm', inst.id, '555 timing R1', 'r');
      const r2Id = nb.addHelper(HELPERS.resistor, '47 kOhm', inst.id, '555 timing R2', 'r');
      const ctId = nb.addHelper(HELPERS.ecap, '10 uF', inst.id, '555 timing cap', 'c');
      const nDis = nb.nextNet('dis');
      const nTrig = nb.nextNet('trig');
      const nOut = nb.nextNet('clk555');
      nb.connect('v5', inst.id, 'Vcc Supply Voltage');
      nb.connect('v5', inst.id, 'Reset');
      nb.connect('v5', r1Id, '1');
      nb.connect('gnd', inst.id, 'Ground');
      nb.connect('gnd', ctId, '-');
      nb.connect(nDis, inst.id, 'Discharge');
      nb.connect(nDis, r1Id, '2');
      nb.connect(nDis, r2Id, '1');
      nb.connect(nTrig, inst.id, 'Trigger');
      nb.connect(nTrig, inst.id, 'Threshold');
      nb.connect(nTrig, r2Id, '2');
      nb.connect(nTrig, ctId, '+');
      nb.connect(nOut, inst.id, 'Output');
      nb.connect(nOut, boardInst.id, gp);
      nb.addOpen(inst.id, inst.name, 'Control Voltage', 'optional filter pin', false);
      draw5Ma += 15;
      nb.lines.push(`${inst.name}: 5 V astable clock output to ${gp}`);
    } else if (fam === 'ic-74hc595') {
      inst.consumed = true;
      const gSer = allocGpio();
      const gSrclk = allocGpio();
      const gRclk = allocGpio();
      if (!gSer || !gSrclk || !gRclk) return pinShortage('GPIO', 3, board.gpioPins.length - usedPins.size);
      connectBoard3v3();
      connectBoardGnd();
      nb.connect('v33', inst.id, 'VCC');
      nb.connect('v33', inst.id, 'SRCLR');
      nb.connect('gnd', inst.id, 'GND');
      nb.connect('gnd', inst.id, 'OE');
      const nSer = nb.nextNet('sr_ser');
      const nClk = nb.nextNet('sr_clk');
      const nLat = nb.nextNet('sr_lat');
      nb.connect(nSer, boardInst.id, gSer);
      nb.connect(nSer, inst.id, 'SER');
      nb.connect(nClk, boardInst.id, gSrclk);
      nb.connect(nClk, inst.id, 'SRCLK');
      nb.connect(nLat, boardInst.id, gRclk);
      nb.connect(nLat, inst.id, 'RCLK');
      noteOpenPins(inst, ['VCC', 'SRCLR', 'GND', 'OE', 'SER', 'SRCLK', 'RCLK'], 'shift register parallel output — connect LEDs or loads');
      draw33Ma += 5;
      nb.lines.push(`${inst.name}: SER=${gSer}, SRCLK=${gSrclk}, RCLK=${gRclk}, OE->GND, SRCLR & VCC->3V3`);
    } else if (fam === 'ic-lm358') {
      inst.consumed = true;
      const gp = allocGpio();
      const adc = allocAdc();
      if (!gp) return pinShortage('control', 1, 0);
      if (!adc) return pinShortage('analog (ADC)', 1, board.adcPins.length);
      connectBoard3v3();
      connectBoardGnd();
      nb.connect(logicRail, inst.id, 'VCC');
      nb.connect('gnd', inst.id, 'GND');
      const nIn = nb.nextNet('op_in');
      const nOut = nb.nextNet('op_out');
      nb.connect(nIn, boardInst.id, gp);
      nb.connect(nIn, inst.id, 'IN1+');
      nb.connect(nOut, inst.id, 'OUT1');
      nb.connect(nOut, inst.id, 'IN1-');
      nb.connect(nOut, boardInst.id, adc);
      noteOpenPins(inst, ['VCC', 'GND', 'IN1+', 'IN1-', 'OUT1'], 'second amplifier channel — left open');
      draw33Ma += 3;
      nb.lines.push(`${inst.name}: buffers signal from ${gp} and sends it to analog input ${adc}`);
    } else if (fam === 'ic-lm393') {
      inst.consumed = true;
      const gIn = allocGpio();
      const gOut = allocGpio();
      if (!gIn || !gOut) return pinShortage('control', 2, board.gpioPins.length - usedPins.size);
      connectBoard3v3();
      connectBoardGnd();
      nb.connect(logicRail, inst.id, 'VCC');
      nb.connect('gnd', inst.id, 'GND');
      const rTop = nb.addHelper(HELPERS.resistor, '10 kOhm', inst.id, 'half-voltage reference divider', 'r');
      const rBot = nb.addHelper(HELPERS.resistor, '10 kOhm', inst.id, 'half-voltage reference divider', 'r');
      const rPull = nb.addHelper(HELPERS.resistor, '4.7 kOhm', inst.id, 'output pull-up resistor', 'r');
      const nIn = nb.nextNet('cmp_in');
      const nRef = nb.nextNet('cmp_ref');
      const nOut = nb.nextNet('cmp_out');
      nb.connect(nIn, boardInst.id, gIn);
      nb.connect(nIn, inst.id, 'IN1+');
      nb.connect(logicRail, rTop, '1');
      nb.connect(nRef, rTop, '2');
      nb.connect(nRef, inst.id, 'IN1-');
      nb.connect(nRef, rBot, '1');
      nb.connect('gnd', rBot, '2');
      nb.connect(logicRail, rPull, '1');
      nb.connect(nOut, rPull, '2');
      nb.connect(nOut, inst.id, 'OUT1');
      nb.connect(nOut, boardInst.id, gOut);
      noteOpenPins(inst, ['VCC', 'GND', 'IN1+', 'IN1-', 'OUT1'], 'second comparator channel — left open');
      draw33Ma += 3;
      nb.lines.push(`${inst.name}: compares ${gIn} against half voltage and sends the result to ${gOut} through a 4.7 kOhm pull-up`);
    } else if (fam === 'ic-cd4017') {
      inst.consumed = true;
      const gClk = allocGpio();
      if (!gClk) return pinShortage('control', 1, 0);
      connectBoard3v3();
      connectBoardGnd();
      nb.connect(logicRail, inst.id, 'VDD');
      nb.connect('gnd', inst.id, 'VSS');
      nb.connect('gnd', inst.id, 'INH');
      nb.connect('gnd', inst.id, 'RST');
      const nClk = nb.nextNet('cnt_clk');
      nb.connect(nClk, boardInst.id, gClk);
      nb.connect(nClk, inst.id, 'CLK');
      const rLed = nb.addHelper(HELPERS.resistor, '330 ohm', inst.id, 'step light current limiter', 'r');
      const ledId = nb.addHelper(HELPERS.led, 'Step 0 LED', inst.id, 'step 0 indicator light', 'd');
      const nQ0 = nb.nextNet('cnt_q0');
      const nLed = nb.nextNet('cnt_led');
      nb.connect(nQ0, inst.id, 'Q0');
      nb.connect(nQ0, rLed, '1');
      nb.connect(nLed, rLed, '2');
      nb.connect(nLed, ledId, 'A');
      nb.connect('gnd', ledId, 'K');
      noteOpenPins(inst, ['VDD', 'VSS', 'INH', 'RST', 'CLK', 'Q0'], 'extra step outputs — add more lights if you want');
      draw33Ma += 10;
      nb.lines.push(`${inst.name}: steps on each pulse from ${gClk}, lighting step 0 through a 330 ohm resistor`);
    } else if (fam === 'ic-uln2003') {
      inst.consumed = true;
      if (!connectBoard5v()) return { ok: false, error: `${board.name} has no 5 V rail for ${inst.name}.` };
      connectBoardGnd();
      const gPins: string[] = [];
      for (let k = 0; k < 4; k++) {
        const g = allocGpio();
        if (g) gPins.push(g);
      }
      if (gPins.length < 4) return pinShortage('GPIO', 4, board.gpioPins.length - usedPins.size);
      nb.connect('gnd', inst.id, 'GND');
      nb.connect('v5', inst.id, 'COM');
      for (let k = 0; k < 4; k++) {
        const nIn = nb.nextNet(`uln_in${k + 1}`);
        nb.connect(nIn, boardInst.id, gPins[k]);
        nb.connect(nIn, inst.id, `IN${k + 1}`);
      }
      noteOpenPins(inst, ['GND', 'COM', 'IN1', 'IN2', 'IN3', 'IN4'], 'open-collector Darlington output / spare channel');
      draw5Ma += 20;
      nb.lines.push(`${inst.name}: IN1..4 to ${gPins.join(', ')}, COM to 5 V clamp rail, GND to GND`);
    } else if (fam === 'ic-max7219') {
      inst.consumed = true;
      if (!connectBoard5v()) return { ok: false, error: `${board.name} has no 5 V rail for ${inst.name}.` };
      connectBoardGnd();
      const gDin = allocGpio();
      const gClk = allocGpio();
      const gLoad = allocGpio();
      if (!gDin || !gClk || !gLoad) return pinShortage('GPIO', 3, board.gpioPins.length - usedPins.size);
      nb.connect('v5', inst.id, 'V+');
      nb.connect('gnd', inst.id, 'GND1');
      const rIset = nb.addHelper(HELPERS.resistor, '10 kOhm', inst.id, 'MAX7219 ISET current-set resistor', 'r');
      const [ria, rib] = pinEndsOf(HELPERS.resistor, metas);
      const nIset = nb.nextNet('max_iset');
      nb.connect('v5', rIset, ria);
      nb.connect(nIset, rIset, rib);
      nb.connect(nIset, inst.id, 'ISET');
      const nDin = nb.nextNet('max_din');
      const nClk = nb.nextNet('max_clk');
      const nLoad = nb.nextNet('max_load');
      nb.connect(nDin, boardInst.id, gDin);
      nb.connect(nDin, inst.id, 'DIN');
      nb.connect(nClk, boardInst.id, gClk);
      nb.connect(nClk, inst.id, 'CLK');
      nb.connect(nLoad, boardInst.id, gLoad);
      nb.connect(nLoad, inst.id, 'LOAD');
      noteOpenPins(inst, ['V+', 'GND1', 'GND2', 'ISET', 'DIN', 'CLK', 'LOAD'], 'LED digit/segment matrix output — connect display');
      draw5Ma += 40;
      nb.lines.push(`${inst.name}: DIN=${gDin}, CLK=${gClk}, LOAD=${gLoad}, ISET via 10 kOhm to 5 V, V+->5V, GND->GND`);
    }
  }

  // If the board circuit has no visible or audible output yet (e.g. only board + button/knob/mic), add a status LED (Rule 1c).
  const hasBoardOutput = nb.parts.some(
    p =>
      p.type === 'led' ||
      p.type.startsWith('kc-led-') ||
      p.type === 'af-5646-neopixel-5x5' ||
      p.type in DISPLAY_TABLE ||
      p.type === 'kc-12x9-5rm7-6' ||
      p.type === 'kc-15x7-5rm7-6' ||
      p.type === 'kc-tdk-ps1240p02bt-d12-2' ||
      p.type.startsWith('kc-magneticbuzzer-') ||
      p.type === 'af-711-dc-toy-motor' ||
      p.type === 'af-858-stepper-5v' ||
      /^kc-(spst|spdt|dpst|dpdt|3pst)-/.test(p.type),
  );
  if (!hasBoardOutput) {
    const gp = allocGpio();
    if (gp) {
      const rId = nb.addHelper(HELPERS.resistor, '330 ohm', boardInst.id, 'status LED current limiter', 'r');
      const dId = nb.addHelper(HELPERS.led, 'Status LED', boardInst.id, 'status indicator LED', 'd');
      const nG = nb.nextNet('gp');
      const nA = nb.nextNet('led');
      nb.connect(nG, boardInst.id, gp);
      nb.connect(nG, rId, '1');
      nb.connect(nA, rId, '2');
      nb.connect(nA, dId, 'A');
      nb.connect('gnd', dId, 'K');
      gpioMa += 6;
      draw33Ma += 6;
      programPins.push({ label: 'Status LED', kind: 'led', pins: { sig: gp } });
      nb.lines.push(`Status LED: anode to ${gp} through a 330 ohm resistor, cathode to GND`);
    }
  }

  // Ensure every board circuit has a real ground net (at least 2 pins) so the grounded brass frame stands on the table.
  if ((nb.nets.get('gnd')?.length ?? 0) < 2) {
    connectBoard3v3();
    const capId = nb.addHelper(HELPERS.capacitor, '100 nF', boardInst.id, 'supply decoupling and ground anchor', 'c');
    nb.connect(logicRail, capId, '1');
    nb.connect('gnd', capId, '2');
  }

  // Final electrical checks: current budgets!
  if (draw33Ma > board.rail33Ma) {
    return {
      ok: false,
      error: `These 3.3 V parts use too much power for ${board.name} (~${draw33Ma} mA, limit ${board.rail33Ma} mA). Remove a few parts.`,
      closestPicks: trimClosestPicks(rawPicks, metas, board),
    };
  }
  if (gpioMa > board.maxTotalGpioMa) {
    return {
      ok: false,
      error: `Too many lights or buzzers on ${board.name}'s output pins (~${gpioMa} mA, limit ${board.maxTotalGpioMa} mA). Remove a few lights or buzzers.`,
      closestPicks: trimClosestPicks(rawPicks, metas, board),
    };
  }
  if (draw5Ma > board.rail5Ma) {
    return {
      ok: false,
      error: `These 5 V parts use more power than USB supplies (~${draw5Ma} mA, limit ${board.rail5Ma} mA). Remove a motor, relay, or LED grid.`,
      closestPicks: trimClosestPicks(rawPicks, metas, board),
    };
  }

  const totalDrawMa = (boardInst.info.drawMa ?? 40) + draw33Ma + draw5Ma;
  const spec: Spec = {
    title: options.title ?? instances.map(i => i.name).slice(0, 3).join(' + '),
    defaults: { lead_len_mm: 5, wire_dia_mm: 1.0 },
    config: { style: 'minimal' },
    parts: nb.parts,
    nets: nb.toSpecNets(),
  };
  const libMeta = buildLibraryMeta(spec.parts);
  if (libMeta) spec.library = libMeta;

  return {
    ok: true,
    spec,
    lines: nb.lines,
    added: nb.added,
    openPins: nb.openPins,
    warnings: nb.warnings,
    notes: nb.notes,
    suggestedBoard,
    program: buildMicroPythonProgram(board, programPins),
    electrical: {
      supplyV: draw5Ma > 0 ? 5 : 3.3,
      logicV: board.logicV,
      totalDrawMa,
      supplyBudgetMa: board.rail5Ma,
      i2cAddresses,
      i2cPullupsAdded,
    },
  };
}

/**
 * Re-wires an existing circuit on screen after adding or removing one part, keeping every surviving
 * part's exact position and rotation so the user's sculpture stays calm.
 */
export function rewireExistingSpec(
  currentSpec: Spec,
  change: { action: 'add'; type: string } | { action: 'remove'; partId: string },
  metas: Parts,
): WirePlanResult {
  // Keep only non-helper parts as the user's chosen pile; helpers are cleanly re-derived.
  const keptParts = currentSpec.parts.filter(part => {
    if (part.wiring_helper) return false;
    if (change.action === 'remove' && part.id === change.partId) return false;
    return true;
  });

  const counts = new Map<string, number>();
  for (const part of keptParts) {
    counts.set(part.type, (counts.get(part.type) ?? 0) + 1);
  }
  if (change.action === 'add') {
    counts.set(change.type, (counts.get(change.type) ?? 0) + 1);
  }

  const picks: PickItem[] = [...counts.entries()].map(([type, count]) => ({ type, count }));
  const planned = planCircuit(picks, metas, {
    autoAddBoard: true,
    title: currentSpec.title,
  });
  if (!planned.ok) return planned;

  // Match surviving parts back to their previous positions/rotations by type queue.
  const prevByType = new Map<string, SpecPart[]>();
  for (const part of currentSpec.parts) {
    if (change.action === 'remove' && part.id === change.partId) continue;
    const list = prevByType.get(part.type) ?? [];
    list.push(part);
    prevByType.set(part.type, list);
  }

  // Compute right edge of existing circuit so only brand-new parts are placed beside it.
  let maxX = 0;
  for (const part of keptParts) {
    const m = metas[part.type];
    const x1 = m ? part.pos[0] + m.box[1] : part.pos[0] + 6;
    if (x1 > maxX) maxX = x1;
  }

  let nextX = maxX + 12;
  let newIdx = 0;
  const preserved: SpecPart[] = planned.spec.parts.map(part => {
    const prevList = prevByType.get(part.type);
    const matched = prevList?.shift();
    if (matched) {
      return {
        ...part,
        pos: [...matched.pos] as V3,
        rot: matched.rot ? ([...matched.rot] as V3) : [0, 0, 360],
      };
    }
    const meta = metas[part.type];
    const halfW = meta ? Math.max(4, (meta.box[1] - meta.box[0]) / 2) : 5;
    const minZ = meta ? Math.max(0, -11.5 - meta.box[4]) : 0;
    const row = newIdx % 3;
    if (row === 0 && newIdx > 0) nextX += 24;
    const xPos = nextX + halfW;
    if (row === 0) nextX = Math.max(nextX, xPos + halfW + 8);
    newIdx++;
    return {
      ...part,
      pos: [Math.round(xPos * 2) / 2, (row - 1) * 20, minZ] as V3,
      rot: [0, 0, 360] as V3,
    };
  });

  const nextSpec: Spec = {
    ...planned.spec,
    defaults: { ...currentSpec.defaults, ...planned.spec.defaults },
    config: { ...currentSpec.config, placed: true },
    parts: preserved,
  };

  return { ...planned, spec: nextSpec };
}
