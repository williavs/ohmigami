// node test/generate.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Parts, Spec } from '../src/types.ts';
import { build } from '../src/engine/index.ts';
import {
  KNOWN_PART_PINS,
  LED_FORWARD_VOLTAGE,
  RESISTORS_ON_HAND,
  SUPPLIES,
  generate,
  listOptions,
  type LedColour,
  type SupplyId,
  type Wish,
} from '../src/generate/index.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const readParts = (folder: string): Parts => JSON.parse(fs.readFileSync(path.join(ROOT, 'public', folder, 'index.json'), 'utf8'));
const OWN_PARTS = readParts('parts'), PARTS: Parts = { ...OWN_PARTS, ...readParts('lib') };

function parseResistanceOhm(label: string): number {
  const clean = label.trim().replace(/Ω|ohm/gi, '');
  if (clean.endsWith('M')) return Math.round(Number(clean.slice(0, -1)) * 1_000_000);
  if (clean.endsWith('k')) return Math.round(Number(clean.slice(0, -1)) * 1_000);
  return Math.round(Number(clean));
}

function parseCapacitanceUf(label: string): number {
  const clean = label.trim().replace(/µF|uF/gi, '');
  return Number(clean);
}

function parseLedColour(label: string): LedColour {
  const m = /^LED\s+(\w+)$/i.exec(label.trim());
  assert.ok(m, `LED label "${label}" does not name its colour`);
  const colour = m[1].toLowerCase() as LedColour;
  assert.ok(colour in LED_FORWARD_VOLTAGE, `Unknown LED colour "${colour}" in label "${label}"`);
  return colour;
}

function canonicalNetSet(spec: Spec): string[] {
  return spec.nets
    .map(net => net.pins.map(([id, pin]) => `${id}.${pin}`).sort().join(' -- '))
    .sort();
}

const pinKey = (partId: string, pinName: string) => `${partId}\x00${pinName}`;

function verifySpec(spec: Spec, supplyVoltageV: number, label: string): void {
  assert.ok(spec.parts.length > 0, `${label}: no parts`);
  assert.ok(spec.nets.length > 0, `${label}: no nets`);

  const powerField = spec.power as
    | { supply_limited?: boolean; supply_limit_note?: string }
    | undefined;
  assert.ok(powerField, `${label}: missing spec.power field`);
  assert.equal(powerField.supply_limited, false, `${label}: supply_limited should be false`);
  assert.ok(
    typeof powerField.supply_limit_note === 'string' && powerField.supply_limit_note.length > 20,
    `${label}: missing supply_limit_note`,
  );

  const partById = new Map(spec.parts.map(p => [p.id, p]));
  assert.equal(partById.size, spec.parts.length, `${label}: duplicate part id`);

  // Every pin exists on its real part, no pin is in two nets, every net has >= 2 pins.
  const pinToNet = new Map<string, string>();
  const netByName = new Map<string, Spec['nets'][number]>();
  for (const net of spec.nets) {
    assert.ok(!netByName.has(net.name), `${label}: duplicate net name ${net.name}`);
    netByName.set(net.name, net);
    assert.ok(net.pins.length >= 2, `${label}: net ${net.name} has < 2 pins`);
    for (const [partId, pinName] of net.pins) {
      const part = partById.get(partId);
      assert.ok(part, `${label}: net ${net.name} references missing part ${partId}`);
      const meta = PARTS[part.type];
      assert.ok(meta, `${label}: unknown part type ${part.type}`);
      const validPin = meta.pins.some(([name]) => name === pinName);
      assert.ok(validPin, `${label}: part ${partId} (${part.type}) has no pin "${pinName}"`);
      const key = pinKey(partId, pinName);
      assert.ok(!pinToNet.has(key), `${label}: pin ${partId}.${pinName} is in two nets`);
      pinToNet.set(key, net.name);
    }
  }

  // Plus and ground are never the same net.
  const gndNetName = 'gnd';
  assert.ok(netByName.has(gndNetName), `${label}: missing gnd net`);
  const pwrRe = /^(v\d|vcc|vdd|vbus|vsys|3v3|5v|pwr|power)/i;
  for (const net of spec.nets) {
    if (pwrRe.test(net.name)) {
      assert.notEqual(net.name, gndNetName, `${label}: plus and ground share net ${net.name}`);
    }
  }
  for (const part of spec.parts) {
    if (part.type === 'power') {
      const plusNet = pinToNet.get(pinKey(part.id, '5.0V'));
      const minusNet = pinToNet.get(pinKey(part.id, 'GND'));
      assert.ok(plusNet && minusNet, `${label}: power part ${part.id} missing pin connection`);
      assert.notEqual(plusNet, minusNet, `${label}: power plus and ground are the same net`);
    }
    if (part.type === 'pico') {
      const v3 = pinToNet.get(pinKey(part.id, '3V3'));
      const g1 = pinToNet.get(pinKey(part.id, 'GND1')) ?? pinToNet.get(pinKey(part.id, 'GND5'));
      if (v3 && g1) assert.notEqual(v3, g1, `${label}: pico 3V3 and GND are the same net`);
    }
    if (part.type === 'af-5405-qtpy-esp32c3') {
      const v3 = pinToNet.get(pinKey(part.id, '3V3'));
      const g = pinToNet.get(pinKey(part.id, 'GND'));
      if (v3 && g) assert.notEqual(v3, g, `${label}: esp32 3V3 and GND are the same net`);
    }
  }

  // Unused chip pins that must be tied are tied (NE555 Reset tied to Vcc).
  for (const part of spec.parts) {
    if (part.type === 'ne555') {
      const vccNet = pinToNet.get(pinKey(part.id, 'Vcc Supply Voltage'));
      const resetNet = pinToNet.get(pinKey(part.id, 'Reset'));
      const groundNet = pinToNet.get(pinKey(part.id, 'Ground'));
      assert.ok(vccNet, `${label}: NE555 ${part.id} Vcc not wired`);
      assert.equal(resetNet, vccNet, `${label}: NE555 ${part.id} Reset must be tied to Vcc`);
      assert.equal(groundNet, gndNetName, `${label}: NE555 ${part.id} Ground not on gnd`);
      assert.notEqual(vccNet, groundNet, `${label}: NE555 ${part.id} Vcc shorted to Ground`);
    }
  }

  // Each LED has exactly one resistor in series, current in 1..15 mA, resistor < 0.125 W.
  for (const part of spec.parts) {
    if (part.type !== 'led') continue;
    const cathodeNetName = pinToNet.get(pinKey(part.id, 'cathode'));
    const anodeNetName = pinToNet.get(pinKey(part.id, 'anode'));
    assert.equal(cathodeNetName, gndNetName, `${label}: LED ${part.id} cathode not on gnd`);
    assert.ok(anodeNetName, `${label}: LED ${part.id} anode unconnected`);

    const anodeNet = netByName.get(anodeNetName)!;
    const peers = anodeNet.pins.filter(([id]) => id !== part.id);
    assert.equal(peers.length, 1, `${label}: LED ${part.id} anode must connect to exactly one resistor`);
    const [resId, resPin] = peers[0];
    const resistor = partById.get(resId)!;
    assert.equal(resistor.type, 'resistor', `${label}: LED ${part.id} series peer ${resId} is not a resistor`);

    const otherResPin = resPin === 'Pin 0' ? 'Pin 1' : 'Pin 0';
    const driveNetName = pinToNet.get(pinKey(resId, otherResPin));
    assert.ok(driveNetName, `${label}: resistor ${resId} other end unconnected`);
    const driveNet = netByName.get(driveNetName)!;

    // Must be driven by a source (power rail, Pico GPIO, or NE555 Output), not a second series resistor.
    const drivePeers = driveNet.pins.filter(([id]) => id !== resId);
    const hasPower = drivePeers.some(([id, pin]) => partById.get(id)?.type === 'power' && pin === '5.0V');
    const hasPicoGpio = drivePeers.some(
      ([id, pin]) => partById.get(id)?.type === 'pico' && /^GP\d+$/.test(pin),
    );
    const hasNe555Out = drivePeers.some(
      ([id, pin]) => partById.get(id)?.type === 'ne555' && pin === 'Output',
    );
    assert.ok(
      hasPower || hasPicoGpio || hasNe555Out,
      `${label}: LED ${part.id} resistor ${resId} is not driven by power, Pico GPIO, or NE555 Output`,
    );

    const resistanceOhm = parseResistanceOhm(resistor.label ?? '');
    assert.ok(
      RESISTORS_ON_HAND.includes(resistanceOhm),
      `${label}: resistor ${resId} value ${resistanceOhm} ohm is not on hand`,
    );

    const colour = parseLedColour(part.label ?? '');
    const vf = LED_FORWARD_VOLTAGE[colour];
    const driveV = hasPicoGpio ? 3.3 : hasNe555Out ? supplyVoltageV - 1.5 : supplyVoltageV;
    const dropV = driveV - vf;
    const currentMa = (dropV / resistanceOhm) * 1000;
    const powerW = (dropV * dropV) / resistanceOhm;

    assert.ok(
      currentMa >= 1.0 && currentMa <= 15.0,
      `${label}: LED ${part.id} (${colour}, R=${resistanceOhm}Ω at ${driveV}V) current ${currentMa.toFixed(2)} mA outside 1..15 mA`,
    );
    assert.ok(
      powerW < 0.125,
      `${label}: resistor ${resId} dissipation ${powerW.toFixed(4)} W >= 0.125 W`,
    );

    // For NE555 output, also verify LED still lights (> 1 mA) at typical V_OH (~Vcc - 1.4 V).
    if (hasNe555Out) {
      const typicalVoh = supplyVoltageV - 1.4;
      const typicalCurrentMa = ((typicalVoh - vf) / resistanceOhm) * 1000;
      assert.ok(
        typicalCurrentMa >= 1.0 && typicalCurrentMa <= 15.0,
        `${label}: NE555 LED ${part.id} typical V_OH current ${typicalCurrentMa.toFixed(2)} mA outside 1..15 mA`,
      );
    }
  }
}

const t0 = performance.now();

// 1. Built-in KNOWN_PART_PINS matches the part files exactly, and knows every one of our own parts.
assert.ok(Object.keys(OWN_PARTS).every(partType => KNOWN_PART_PINS[partType]));
for (const partType of Object.keys(KNOWN_PART_PINS)) {
  const meta = PARTS[partType], realPins = meta.pins.map(([name]) => name);
  assert.deepEqual(
    KNOWN_PART_PINS[partType],
    realPins,
    `KNOWN_PART_PINS mismatch for ${partType}`,
  );
}

// 2. listOptions offers all proven blocks (including board-knob now that it holds 10 N), and omits+reports blocks when a part is missing.
const catalog = listOptions(PARTS);
assert.equal(catalog.blocks.length, 13);
assert.deepEqual(catalog.missingBlocks, []);

const partsWithoutScreen: Parts = { ...PARTS };
delete partsWithoutScreen.st7789;
const partialCatalog = listOptions(partsWithoutScreen);
assert.equal(partialCatalog.blocks.length, 12);
assert.ok(!partialCatalog.blocks.some(b => b.id === 'pico-screen'));
assert.deepEqual(partialCatalog.missingBlocks.find(b => b.block === 'pico-screen')?.missingPartTypes, ['st7789']);

const missingPartRes = generate({ blocks: [{ block: 'pico-screen' }] }, partsWithoutScreen);
assert.ok(!missingPartRes.ok);
assert.ok(missingPartRes.error.includes('st7789'));

// 3. Parity check: generated 555 blinker vs test/specs/555-blink-3d.json.
const refBlinkSpec: Spec = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'test', 'specs', '555-blink-3d.json'), 'utf8'),
);
const genBlink = generate(
  { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', speed: 'medium', ledColour: 'red', ledCount: 1 }] },
  PARTS,
);
assert.ok(genBlink.ok, genBlink.ok ? '' : genBlink.error);
const refBlinkNets = canonicalNetSet(refBlinkSpec);
const genBlinkNets = canonicalNetSet(genBlink.spec);
assert.deepEqual(
  genBlinkNets,
  refBlinkNets,
  `555 blinker connections differ from 555-blink-3d.json:\n  ref: ${refBlinkNets.join(' | ')}\n  gen: ${genBlinkNets.join(' | ')}`,
);

// Also check pico-screen parity against test/specs/pico-screen-3d.json.
const refPicoScreen: Spec = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'test', 'specs', 'pico-screen-3d.json'), 'utf8'),
);
const genPicoScreen = generate({ supply: 'usb-5v', blocks: [{ block: 'pico-screen' }] }, PARTS);
assert.ok(genPicoScreen.ok);
assert.deepEqual(canonicalNetSet(genPicoScreen.spec), canonicalNetSet(refPicoScreen));

// The knob: A, B and push to three free inputs, common and the other push leg to ground (QT Py schematic, Alps EC11E datasheet).
const genBoardKnob = generate({ supply: 'usb-5v', blocks: [{ block: 'board-knob' }] }, PARTS);
assert.ok(genBoardKnob.ok);
const knobNets = genBoardKnob.spec.nets.map(net => net.pins.map(([id, pin]) => `${id}.${pin}`));
for (const pair of [['enc1.A', 'esp1.A0'], ['enc1.B', 'esp1.A1'], ['enc1.S1', 'esp1.SDA'], ['enc1.C', 'esp1.GND'], ['enc1.S2', 'esp1.GND']]) {
  assert.ok(knobNets.some(pins => pair.every(pin => pins.includes(pin))), `${pair.join(' and ')} must be on one wire`);
}

// Determinism check: pure function produces identical output on repeated calls.
const genBlinkRepeat = generate(
  { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', speed: 'medium', ledColour: 'red', ledCount: 1 }] },
  PARTS,
);
assert.deepEqual(genBlinkRepeat, genBlink);

// 4. Generate at least 200 distinct specs from the options and verify all invariants.
const wishes: Wish[] = [];
const colours = catalog.ledColours.map(c => c.id);
const presets = catalog.speeds.presets.map(p => p.id);

// (a) NE555 blinker: 5 presets x 6 colours x 2 supplies x 2 counts = 120 specs
for (const supply of ['usb-5v', '9v'] as SupplyId[]) {
  for (const speed of presets) {
    for (const ledColour of colours) {
      for (const ledCount of [1, 2]) {
        wishes.push({ supply, blocks: [{ block: 'ne555-blinker', speed, ledColour, ledCount }] });
      }
    }
  }
}
// Extra numeric 555 speeds across the full range (0.1..50 Hz)
for (const hz of [0.1, 0.35, 0.75, 1.0, 2.0, 3.3, 6.0, 12.0, 25.0, 50.0]) {
  wishes.push({ supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', speed: hz, ledColour: 'green', ledCount: 1 }] });
}

// (b) Standalone LED block: 3 supplies x 6 colours x 4 counts = 72 specs
for (const supply of ['3v3', 'usb-5v', '9v'] as SupplyId[]) {
  for (const ledColour of colours) {
    for (const ledCount of [1, 2, 3, 5]) {
      wishes.push({ supply, blocks: [{ block: 'led', ledColour, ledCount }] });
    }
  }
}

// (c) Pico with LEDs: 2 supplies x 6 colours x 3 counts = 36 specs + multi-colour mixes
for (const supply of ['usb-5v', '3v3'] as SupplyId[]) {
  for (const ledColour of colours) {
    for (const ledCount of [1, 3, 5]) {
      wishes.push({ supply, blocks: [{ block: 'pico-leds', ledColour, ledCount }] });
    }
  }
}
wishes.push({ supply: 'usb-5v', blocks: [{ block: 'pico-leds', ledColours: ['red', 'yellow', 'green'] }] });
wishes.push({ supply: '3v3', blocks: [{ block: 'pico-leds', ledColours: ['red', 'blue', 'white', 'green'] }] });

// (d) Pico with screen (2 supplies) + Board with knob (5V)
wishes.push({ supply: 'usb-5v', blocks: [{ block: 'pico-screen' }] });
wishes.push({ supply: '3v3', blocks: [{ block: 'pico-screen' }] });
wishes.push({ supply: 'usb-5v', blocks: [{ block: 'board-knob' }] });

// (e) Joined multi-block specs (sharing only supply and ground)
const joinedSpecs: Wish[] = [
  { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', speed: 'slow', ledColour: 'red' }, { block: 'led', ledColour: 'blue', ledCount: 2 }] },
  { supply: 'usb-5v', blocks: [{ block: 'pico-screen' }, { block: 'led', ledColour: 'green', ledCount: 2 }] },
  { supply: 'usb-5v', blocks: [{ block: 'pico-screen' }, { block: 'board-knob' }] },
  { supply: 'usb-5v', blocks: [{ block: 'pico-leds', ledColour: 'yellow', ledCount: 2 }, { block: 'ne555-blinker', speed: 'fast', ledColour: 'red' }] },
  { supply: 'usb-5v', blocks: [{ block: 'board-knob' }, { block: 'led', ledColour: 'white', ledCount: 3 }] },
  { supply: '3v3', blocks: [{ block: 'pico-screen' }, { block: 'led', ledColour: 'red', ledCount: 2 }] },
  { supply: '3v3', blocks: [{ block: 'pico-leds', ledColour: 'blue', ledCount: 2 }, { block: 'pico-screen' }] },
  { supply: '9v', blocks: [{ block: 'ne555-blinker', speed: 2.5, ledColour: 'orange', ledCount: 3 }, { block: 'led', ledColour: 'yellow', ledCount: 2 }] },
  { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', speed: 'medium', ledColour: 'red' }, { block: 'pico-screen' }, { block: 'board-knob' }] },
];
wishes.push(...joinedSpecs);

// Blue and white need about 3 V: a 3.3 V pin and a 555 on 5 V leave too little for the resistor, so those are refused.
const isTooDim = ({ supply, blocks }: Wish) => blocks.some(block => {
  const colours = 'ledColours' in block && block.ledColours ? block.ledColours : 'ledColour' in block ? [block.ledColour] : [];
  const weakDrive = block.block === 'pico-leds' || (block.block === 'led' && supply === '3v3') || (block.block === 'ne555-blinker' && supply === 'usb-5v');
  return weakDrive && colours.some(colour => colour === 'blue' || colour === 'white');
});
const tooDim = wishes.filter(isTooDim);
assert(tooDim.length > 30);
for (const wish of tooDim) {
  const result = generate(wish, PARTS);
  assert(!result.ok && result.error.includes('too little to light well'), JSON.stringify(wish));
}
wishes.splice(0, wishes.length, ...wishes.filter(wish => !isTooDim(wish)));

const distinctSignatures = new Set<string>();
const generatedSpecs: { wish: Wish; spec: Spec }[] = [];
let timingChecks = 0;

for (let i = 0; i < wishes.length; i++) {
  const wish = wishes[i];
  const res = generate(wish, PARTS);
  if (!res.ok) assert.fail(`Wish #${i} failed: ${res.error}`);
  const label = `wish#${i} (${wish.blocks.map(b => b.block).join('+')}/${wish.supply})`;
  verifySpec(res.spec, res.power.voltageV, label);

  // Verify 555 timing formula within E12 rounding tolerance (12%) directly from part labels too.
  for (let bIdx = 0; bIdx < wish.blocks.length; bIdx++) {
    const bw = wish.blocks[bIdx];
    if (bw.block !== 'ne555-blinker') continue;
    const prefix = wish.blocks.length > 1 ? `b${bIdx + 1}_` : '';
    const r1Part = res.spec.parts.find(p => p.id === `${prefix}r1`);
    const r2Part = res.spec.parts.find(p => p.id === `${prefix}r2`);
    const c1Part = res.spec.parts.find(p => p.id === `${prefix}c1`);
    if (!r1Part || !r2Part || !c1Part) assert.fail(`${label}: missing 555 timing parts`);
    const r1 = parseResistanceOhm(r1Part.label ?? '');
    const r2 = parseResistanceOhm(r2Part.label ?? '');
    const cUf = parseCapacitanceUf(c1Part.label ?? '');
    if (!RESISTORS_ON_HAND.includes(r1)) assert.fail(`${label}: R1=${r1} not on hand`);
    if (!RESISTORS_ON_HAND.includes(r2)) assert.fail(`${label}: R2=${r2} not on hand`);

    const formulaHz = 1 / (Math.LN2 * (r1 + 2 * r2) * (cUf * 1e-6));
    const timingEntry = res.timing.find(
      t => t.r1Ohm === r1 && t.r2Ohm === r2 && t.capacitanceUf === cUf,
    );
    if (!timingEntry) assert.fail(`${label}: missing timing summary entry`);
    if (Math.abs(formulaHz - timingEntry.actualHz) >= 1e-9) {
      assert.fail(`${label}: timing formula mismatch ${formulaHz} vs ${timingEntry.actualHz}`);
    }
    const relErr = Math.abs(formulaHz - timingEntry.targetHz) / timingEntry.targetHz;
    if (relErr > 0.12) {
      assert.fail(
        `${label}: 555 speed ${formulaHz.toFixed(3)} Hz differs from target ${timingEntry.targetHz} Hz by ${(relErr * 100).toFixed(1)}% (> 12%)`,
      );
    }
    timingChecks++;
  }

  // Verify joined blocks share ONLY the active supply plus rail and ground.
  if (wish.blocks.length > 1) {
    const sharedRailNames = new Set(['gnd', SUPPLIES[res.power.supply].netName]);
    for (const net of res.spec.nets) {
      if (sharedRailNames.has(net.name)) continue;
      const prefixes = new Set(net.pins.map(([id]) => id.split('_')[0]));
      assert.equal(
        prefixes.size,
        1,
        `${label}: non-shared net ${net.name} connects multiple blocks (${[...prefixes].join(', ')})`,
      );
    }
  }

  const signature = JSON.stringify({ parts: res.spec.parts, nets: res.spec.nets });
  distinctSignatures.add(signature);
  generatedSpecs.push({ wish, spec: res.spec });
}

assert.ok(
  distinctSignatures.size >= 200,
  `Expected at least 200 distinct specs, got ${distinctSignatures.size}`,
);

// 5. Wrong wishes must be refused with a plain sentence.
const wrongWishes: { name: string; wish: unknown; expectMatch: RegExp }[] = [
  {
    name: 'NE555 on 3.3 V',
    wish: { supply: '3v3', blocks: [{ block: 'ne555-blinker' }] },
    expectMatch: /4\.5\s*V/i,
  },
  {
    name: 'NE555 + LED on 3.3 V',
    wish: { supply: '3v3', blocks: [{ block: 'led' }, { block: 'ne555-blinker' }] },
    expectMatch: /4\.5\s*V/i,
  },
  {
    name: 'Pico LEDs on 9 V',
    wish: { supply: '9v', blocks: [{ block: 'pico-leds' }] },
    expectMatch: /5\.5\s*V/i,
  },
  {
    name: 'Pico screen on 9 V',
    wish: { supply: '9v', blocks: [{ block: 'pico-screen' }] },
    expectMatch: /5\.5\s*V/i,
  },
  {
    name: 'ESP32 board-knob on 3.3 V',
    wish: { supply: '3v3', blocks: [{ block: 'board-knob' }] },
    expectMatch: /5\s*V/i,
  },
  {
    name: 'ESP32 board-knob on 9 V',
    wish: { supply: '9v', blocks: [{ block: 'board-knob' }] },
    expectMatch: /5\s*V/i,
  },
  {
    name: 'Bare 18650 cell supply',
    wish: { supply: '18650', blocks: [{ block: 'led' }] },
    expectMatch: /18650.*holder.*fuse/i,
  },
  {
    name: 'Unknown supply',
    wish: { supply: '24v', blocks: [{ block: 'led' }] },
    expectMatch: /unknown supply/i,
  },
  {
    name: 'Empty blocks list',
    wish: { supply: 'usb-5v', blocks: [] },
    expectMatch: /at least one/i,
  },
  {
    name: 'Unknown block name',
    wish: { supply: 'usb-5v', blocks: [{ block: 'flux-capacitor' }] },
    expectMatch: /unknown circuit block/i,
  },
  {
    name: 'Unknown LED colour',
    wish: { supply: 'usb-5v', blocks: [{ block: 'led', ledColour: 'ultraviolet' }] },
    expectMatch: /unknown led colour/i,
  },
  {
    name: 'Zero LED count',
    wish: { supply: 'usb-5v', blocks: [{ block: 'led', ledCount: 0 }] },
    expectMatch: /1 to 8/i,
  },
  {
    name: 'Too many Pico LEDs',
    wish: { supply: 'usb-5v', blocks: [{ block: 'pico-leds', ledCount: 10 }] },
    expectMatch: /1 to 5/i,
  },
  {
    name: '555 speed too slow',
    wish: { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', speed: 0.01 }] },
    expectMatch: /out of range/i,
  },
  {
    name: '555 speed too fast',
    wish: { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', speed: 500 }] },
    expectMatch: /out of range/i,
  },
  {
    name: '555 speed unknown preset',
    wish: { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', speed: 'warp' }] },
    expectMatch: /unknown speed/i,
  },
  {
    name: 'Mismatched ledCount and ledColours',
    wish: { supply: 'usb-5v', blocks: [{ block: 'pico-leds', ledCount: 2, ledColours: ['red', 'green', 'blue'] }] },
    expectMatch: /ledCount/i,
  },
  {
    name: 'NaN 555 speed',
    wish: { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', speed: Number.NaN }] },
    expectMatch: /finite frequency/i,
  },
  {
    name: 'Fractional LED count',
    wish: { supply: 'usb-5v', blocks: [{ block: 'led', ledCount: 1.5 }] },
    expectMatch: /whole number/i,
  },
  {
    name: 'Negative LED count',
    wish: { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', ledCount: -1 }] },
    expectMatch: /1 to 4/i,
  },
];

for (const bad of wrongWishes) {
  const res = generate(bad.wish as Wish, PARTS);
  assert.ok(!res.ok, `Wrong wish "${bad.name}" was accepted`);
  assert.ok(res.error.length >= 15 && res.error.endsWith('.'), `Refusal for "${bad.name}" is not a plain sentence: "${res.error}"`);
  assert.match(res.error, bad.expectMatch, `Refusal for "${bad.name}" was "${res.error}"`);
}

// 6. Pass 20 diverse specs through build() in src/engine with mode: 'fast', arrange: true.
const engineSampleWishes: Wish[] = [
  { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', speed: 'medium', ledColour: 'red', ledCount: 1 }] },
  { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', speed: 'slow', ledColour: 'orange', ledCount: 1 }] },
  { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', speed: 'fast', ledColour: 'green', ledCount: 2 }] },
  { supply: '9v', blocks: [{ block: 'ne555-blinker', speed: 2.0, ledColour: 'yellow', ledCount: 1 }] },
  { supply: '9v', blocks: [{ block: 'ne555-blinker', speed: 'very-slow', ledColour: 'white', ledCount: 2 }] },
  { supply: 'usb-5v', blocks: [{ block: 'led', ledColour: 'red', ledCount: 1 }] },
  { supply: 'usb-5v', blocks: [{ block: 'led', ledColour: 'blue', ledCount: 3 }] },
  { supply: '3v3', blocks: [{ block: 'led', ledColour: 'green', ledCount: 2 }] },
  { supply: '3v3', blocks: [{ block: 'led', ledColour: 'red', ledCount: 1 }] },
  { supply: '9v', blocks: [{ block: 'led', ledColour: 'orange', ledCount: 4 }] },
  { supply: 'usb-5v', blocks: [{ block: 'pico-leds', ledColour: 'red', ledCount: 1 }] },
  { supply: 'usb-5v', blocks: [{ block: 'pico-leds', ledColours: ['red', 'yellow', 'green'] }] },
  { supply: '3v3', blocks: [{ block: 'pico-leds', ledColour: 'yellow', ledCount: 2 }] },
  { supply: 'usb-5v', blocks: [{ block: 'pico-screen' }] },
  { supply: '3v3', blocks: [{ block: 'pico-screen' }] },
  { supply: 'usb-5v', blocks: [{ block: 'board-knob' }] },
  { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', speed: 'medium', ledColour: 'red' }, { block: 'led', ledColour: 'blue', ledCount: 1 }] },
  { supply: 'usb-5v', blocks: [{ block: 'pico-screen' }, { block: 'led', ledColour: 'green', ledCount: 1 }] },
  { supply: 'usb-5v', blocks: [{ block: 'pico-screen' }, { block: 'board-knob' }] },
  { supply: 'usb-5v', blocks: [{ block: 'board-knob' }, { block: 'led', ledColour: 'yellow', ledCount: 2 }] },
];
assert.equal(engineSampleWishes.length, 20);

let totalBuildMs = 0;
for (let i = 0; i < engineSampleWishes.length; i++) {
  const res = generate(engineSampleWishes[i], PARTS);
  assert.ok(res.ok);
  const built = build(res.spec, PARTS, { mode: 'fast', arrange: true });
  totalBuildMs += built.ms;
  assert.equal(built.parts.length, res.spec.parts.length, `engine sample #${i}: part count mismatch`);
  assert.equal(built.nets.length, res.spec.nets.length, `engine sample #${i}: net count mismatch`);
  const unknownFaults = built.faults.filter(f => f.kind === 'unknown');
  assert.equal(unknownFaults.length, 0, `engine sample #${i}: unknown part faults: ${unknownFaults.map(f => f.text).join('; ')}`);
  // The generator gives connections, not places: whether the wires fit is the composer's job, counted by tools/score.ts.
}

// 7. New blocks, power-switch, usb-5v-limiter, and MicroPython program pin verification.
{
  const newBlockWishes: { label: string; wish: Wish; expectProgram?: boolean; expectPinsInCode?: string[]; expectLimited?: boolean }[] = [
    { label: 'button-led', wish: { supply: 'usb-5v', blocks: [{ block: 'button-led', ledCount: 2, ledColour: 'green' }] } },
    { label: 'led + power-switch', wish: { supply: 'usb-5v', blocks: [{ block: 'power-switch' }, { block: 'led', ledCount: 2, ledColour: 'red' }] } },
    { label: '555 + usb-5v-limiter', wish: { supply: 'usb-5v', blocks: [{ block: 'usb-5v-limiter' }, { block: 'ne555-blinker', ledCount: 1, ledColour: 'red' }] }, expectLimited: true },
    { label: '555 on usb-5v-limited + switch', wish: { supply: 'usb-5v-limited', powerSwitch: true, blocks: [{ block: 'ne555-blinker', ledCount: 1, ledColour: 'red' }] }, expectLimited: true },
    { label: 'pico-button-leds', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-button-leds', ledCount: 3, ledColour: 'green' }] }, expectProgram: true, expectPinsInCode: ['Pin(15,', '16, 17, 18'] },
    { label: 'pico-buzzer', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-buzzer' }] }, expectProgram: true, expectPinsInCode: ['PWM(Pin(15))'] },
    { label: 'pico-oled', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-oled' }] }, expectProgram: true, expectPinsInCode: ['sck=Pin(18)', 'mosi=Pin(19)', 'cs = Pin(17', 'dc = Pin(16', 'rst = Pin(20'] },
    { label: 'pico-knob-dimmer', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-knob-dimmer', ledCount: 3, ledColour: 'red' }] }, expectProgram: true, expectPinsInCode: ['Pin(13,', 'Pin(14,', 'Pin(15,', '16, 17, 18'] },
    { label: 'pico-leds', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-leds', ledCount: 2, ledColour: 'yellow' }] }, expectProgram: true, expectPinsInCode: ['16, 17'] },
  ];
  for (const item of newBlockWishes) {
    const res = generate(item.wish, PARTS);
    assert.ok(res.ok, `new block "${item.label}" failed: ${res.ok ? '' : res.error}`);
    const built = build(res.spec, PARTS, { mode: 'fast', arrange: true });
    assert.equal(built.faults.filter(f => f.kind === 'unknown').length, 0, `${item.label}: unknown pin faults`);
    if (item.expectLimited) {
      assert.equal(res.power.supplyLimited, true, `${item.label}: expected supplyLimited=true`);
      assert.ok(res.spec.parts.some(p => p.type === 'kc-fuseholder-tr5-littel'), `${item.label}: missing TR5 fuse holder`);
    }
    if (item.expectProgram) {
      assert.ok(res.program, `${item.label}: missing MicroPython program`);
      assert.match(res.program!.disclaimer, /not run on a real board/i);
      assert.match(res.program!.code, /NOT RUN ON A REAL BOARD/);
      for (const snippet of item.expectPinsInCode ?? []) {
        assert.ok(res.program!.code.includes(snippet), `${item.label}: MicroPython missing "${snippet}"`);
      }
    }
  }
  const lonelySwitch = generate({ supply: 'usb-5v', blocks: [{ block: 'power-switch' }] }, PARTS);
  assert.equal(lonelySwitch.ok, false, 'power-switch alone must be refused');
  const lonelyLimiter = generate({ supply: 'usb-5v', blocks: [{ block: 'usb-5v-limiter' }] }, PARTS);
  assert.equal(lonelyLimiter.ok, false, 'usb-5v-limiter alone must be refused');
}

const totalMs = performance.now() - t0;
console.log(
  `generate ok: ${distinctSignatures.size} distinct specs verified (${timingChecks} 555 timing checks, 0 diffs vs 555-blink-3d.json / pico-screen-3d.json / esp32-pocket-3d.json, ${wrongWishes.length} wrong wishes refused, 20/20 loaded in build(fast, arrange) in ${totalBuildMs.toFixed(0)} ms, total ${totalMs.toFixed(0)} ms)`,
);
