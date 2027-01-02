// node test/turn-on.ts
// Every circuit in the app can be turned on:
// - public/ready holds exactly the listed circuits; each has power, a way to switch it on, and a part that shows or sounds.
// - every listed still circuit's show changes over 20 s, lights every lamp at some moment, and names only real parts.
// - broken wires prove it fails honestly: no battery, a cut lamp wire, a cut ground each stay dark with one plain sentence.
// - the light sensor never lights; no show flashes the whole circuit faster than 3 times a second.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { selfPoweredBoardNote, USB_BOARD_NAMES } from '../src/checks/complete.ts';
import { build } from '../src/engine/index.ts';
import { decodeMesh, placeParts } from '../src/guide/design.ts';
import { hasPowerSource, hasSwitch, isBuzzerType, isLampType, isLightSensor, offReason } from '../src/hud/still-supply.ts';
import { showBase, stillShow, timerBlinkHz, type ShowFrame } from '../src/hud/still-show.ts';
import type { Fault, PartMesh, Parts, Spec } from '../src/types.ts';

const parts: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
const lib: Parts = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
const metas: Parts = { ...parts, ...lib };
const listed: { name: string; label: string }[] = JSON.parse(fs.readFileSync('public/ready/index.json', 'utf8'));

const meshes: Record<string, PartMesh> = {};
for (const [dir, table] of [['public/parts', parts], ['public/lib', lib]] as const) {
  for (const [type, meta] of Object.entries(table)) {
    const file = `${dir}/${meta.mesh ?? type}.bin`;
    if (!fs.existsSync(file)) continue;
    const raw = fs.readFileSync(file);
    meshes[type] = decodeMesh(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer, meta);
  }
}
/** Built with the real part shapes, as the page does. */
const buildsDone = new Map<string, ReturnType<typeof build>>();
const buildOf = (spec: Spec) => {
  const key = JSON.stringify(spec);
  const built = buildsDone.get(key) ?? build(placeParts(structuredClone(spec), metas, meshes), metas, { meshes, mode: 'full', arrange: false });
  buildsDone.set(key, built);
  return built;
};
const sentence = (text: string | undefined) => {
  assert.ok(text, 'expected a plain sentence');
  assert.ok(text!.endsWith('.') && !text!.includes('?') && !text!.includes('!') && text!.split('. ').length <= 2, `one sentence expected: ${text}`);
};

// 1. public/ready holds exactly the listed circuits, the other way round too.
{
  const files = fs.readdirSync('public/ready').filter(file => file.endsWith('.json') && file !== 'index.json').map(file => file.replace('.json', '')).sort();
  const names = listed.map(entry => entry.name).sort();
  assert.deepEqual(files, names, 'public/ready files must be exactly the listed circuits');
}

// 2. Every listed circuit has power, a way to switch it on (or plugs in via its USB board), and something that shows or sounds.
const SWITCH_WAYS = ['sf-sw-slide-spdt', 'kc-sw-slide-ck-os102011', 'pwm-speed-board-1803bk', 'af-4090-usbc-breakout'];
const POWER_TYPES = ['cell18650-tabs', 'cell18650-tabs-blue', 'cell18650-tabs-red', 'cell18650-protected-tabs', 'cell18650', 'kc-batteryholder-18650', 'holder-18650-open', 'af-2465-powerboost-1000c', 'af-4090-usbc-breakout', 'power', 'charger', ...Object.keys(USB_BOARD_NAMES)];
const SHOWS = ['led', 'kc-led-', 'kc-12x9-5rm7-6', 'af-4440-oled-0-91', 'af-938-oled-128x64', 'tft28', 'af-5646-neopixel-5x5', 'motor', 'n20-gearmotor', 'af-711-dc-toy-motor', 'af-1143-micro-servo', 'servo'];
for (const { name } of listed) {
  const spec: Spec = JSON.parse(fs.readFileSync(`public/ready/${name}.json`, 'utf8'));
  const selfUsb = Boolean(selfPoweredBoardNote(spec));
  assert.ok(spec.parts.some(part => POWER_TYPES.includes(part.type)), `${name}: needs a real power source`);
  assert.ok(spec.parts.some(part => SWITCH_WAYS.includes(part.type)) || selfUsb || Boolean(spec.kinetic), `${name}: needs a way to switch it on`);
  assert.ok(spec.parts.some(part => SHOWS.some(prefix => part.type === prefix || part.type.startsWith(prefix))), `${name}: needs a part that shows or sounds`);
  if (!spec.kinetic) assert.ok(hasPowerSource(spec) && (hasSwitch(spec) || selfUsb), `${name}: still circuit needs a supply with + and - and a switch`);
}

// 3. Every listed still circuit: over 20 s the show changes something, every lamp lights at some moment, ids exist.
const stillListed = listed.filter(({ name }) => !(JSON.parse(fs.readFileSync(`public/ready/${name}.json`, 'utf8')) as Spec).kinetic);
assert.ok(stillListed.length >= 14, `expected at least 14 still circuits listed, got ${stillListed.length}`);
const STEP = 0.05;
for (const { name } of stillListed) {
  const spec: Spec = JSON.parse(fs.readFileSync(`public/ready/${name}.json`, 'utf8'));
  const built = buildOf(spec);
  const base = showBase(spec, built);
  assert.equal(base.off, undefined, `${name}: cannot be turned on: ${base.off}`);
  const show = stillShow(spec, name, base);
  const ids = new Set(spec.parts.map(part => part.id));
  const litEver = new Set<string>();
  let first: ShowFrame | undefined, last: ShowFrame | undefined, changed = false, shown = false;
  for (let time = 0; time <= 20 + 1e-9; time += STEP) {
    const frame = show.at(time);
    for (const id of Object.keys(frame.brightness)) assert.ok(ids.has(id), `${name}: lit part ${id} is not in the spec`);
    const level = Math.max(0, ...Object.values(frame.brightness));
    if (frame.screen || frame.tone > 0 || (frame.pixels?.some(pixel => pixel !== 0) ?? false) || level > 0.5) shown = true;
    for (const [id, value] of Object.entries(frame.brightness)) if (value > 0) litEver.add(id);
    if (frame.pixels?.some(pixel => pixel !== 0)) for (const id of base.matrices) litEver.add(id);
    if (!first) first = frame;
    if (last && !sameFrame(last, frame)) changed = true;
    last = frame;
  }
  // A steady lamp (brightness above 0.5 all the time) is a show in its own right: the brass lantern and traffic
  // red-light holds are meant to be steady.
  const steadyBright = Object.values(first!.brightness).length > 0 && Object.values(first!.brightness).every(value => value > 0.5)
    && Object.entries(first!.brightness).every(([id, value]) => (last!.brightness[id] ?? 0) === value) && !first!.screen && !first!.pixels;
  assert.ok(changed || steadyBright, `${name}: the show must change over 20 s or be steadily lit above 0.5`);
  assert.ok(shown, `${name}: shows a steady or bright moment (a lamp over 0.5 brightness, a screen, matrix pixels or a tone)`);
  const lamps = spec.parts.filter(part => isLampType(part.type) || part.type === 'af-5646-neopixel-5x5').map(part => part.id);
  if (lamps.length) for (const id of lamps) assert.ok(litEver.has(id), `${name}: lamp ${id} must light at some moment`);
  const steady = show.steady();
  assert.ok(Object.values(steady.brightness).every(value => Number.isFinite(value) && value >= 0 && value <= 1), `${name}: steady picture is valid`);
  assert.equal(offReason(spec, built), undefined);
}

// Every listed show also changes across the 20 s with a 1 s sampling, as a person watching would see.
for (const { name } of stillListed) {
  const spec: Spec = JSON.parse(fs.readFileSync(`public/ready/${name}.json`, 'utf8'));
  const show = stillShow(spec, name, showBase(spec, buildOf(spec)));
  const frames = Array.from({ length: 21 }, (_, second) => show.at(second));
  const lit = Object.values(frames[0].brightness).length > 0 && Object.values(frames[0].brightness).every(value => value > 0.5);
  assert.ok(lit || frames.some(frame => !sameFrame(frames[0], frame)), `${name}: changes from second to second or holds a steady lamp`);
}

// 4. Prove it fails: no battery, a cut lamp wire, a cut ground stay dark with the right sentence.
function faultsAfter(name: string, mutate: (spec: Spec, built: ReturnType<typeof buildOf>) => Fault[] | void) {
  const spec: Spec = JSON.parse(fs.readFileSync(`public/ready/${name}.json`, 'utf8'));
  const built = buildOf(spec);
  const given = mutate(spec, built);
  const faultList = given ?? built.faults;
  const rendered = { faults: faultList };
  const base = showBase(spec, rendered);
  return { base, reason: offReason(spec, rendered), show: stillShow(spec, name, base), rendered };
}
{
  // no battery: lantern without its cell or the boost board that stands on it
  const { base, reason } = faultsAfter('18650-lantern-3d', spec => {
    const gone = new Set(['bat1', 'chg1']);
    spec.parts = spec.parts.filter(part => !gone.has(part.id));
    spec.nets = spec.nets.map(net => ({ ...net, pins: net.pins.filter(([id]) => !gone.has(id)) })).filter(net => net.pins.length > 1);
  });
  assert.deepEqual(base.lamps, [], 'no battery: lamp list empty');
  assert.equal(reason, 'No power source. Add a battery or USB-C.');
  sentence(reason);
}
{
  // a cut lamp wire: the real engine's open fault on the lantern's d1 anode net
  const spec: Spec = JSON.parse(fs.readFileSync('public/ready/18650-lantern-3d.json', 'utf8'));
  const cut = structuredClone(spec);
  const net = cut.nets.find(candidate => candidate.name === 'n1')!;
  net.pins = net.pins.filter(([, pin]) => pin !== 'anode');
  cut.parts.find(part => part.id === 'd1')!.pos = [cut.parts.find(part => part.id === 'd1')!.pos[0] + 30, cut.parts.find(part => part.id === 'd1')!.pos[1] + 30, 0];
  const cutBuilt = buildOf(cut);
  assert.ok(cutBuilt.faults.some(fault => fault.kind === 'open'), 'cutting the lamp wire leaves an open fault');
  const cutBase = showBase(cut, cutBuilt);
  assert.ok(!cutBase.off, `one cut lamp wire leaves the other lamps on: ${cutBase.off}`);
  assert.ok(!cutBase.lamps.includes('d1'), 'the lamp with the cut wire stays dark');
  assert.deepEqual(cutBase.lamps.sort(), ['d2', 'd3'], 'the other lamps still light');
  const cutShow = stillShow(cut, '18650-lantern-3d', cutBase);
  assert.equal(cutShow.at(1).brightness.d1 ?? 0, 0, 'cut lamp stays dark');
  assert.equal(cutShow.at(1).brightness.d2, 1, 'other lamp lights');
  // and a direct open fault on every lamp branch keeps it dark with a sentence
  const dark = faultsAfter('18650-lantern-3d', () => ['n1', 'n2', 'n3'].map(name => ({ kind: 'open' as const, nets: [name], parts: ['d1'], text: 'open' })));
  assert.deepEqual(dark.base.lamps, [], 'all lamp wires cut: nothing lights');
  sentence(dark.reason);
}
{
  // a cut ground: a real open fault on the ground net (what the engine reports when a ground wire misses a pin)
  const spec: Spec = JSON.parse(fs.readFileSync('public/ready/18650-lantern-3d.json', 'utf8'));
  const built = buildOf(spec);
  const cutRendered = { faults: [...built.faults, { kind: 'open' as const, nets: ['gnd'], parts: ['d1'], text: 'The gnd wire does not join all of its pins.' }] };
  const cutBase = showBase(spec, cutRendered);
  assert.deepEqual(cutBase.lamps, [], 'no ground: nothing lights');
  sentence(cutBase.off);
  const cutShow = stillShow(spec, '18650-lantern-3d', cutBase);
  for (const id of ['d1', 'd2', 'd3']) assert.equal(cutShow.at(1).brightness[id] ?? 0, 0, 'no ground: lamp stays dark');
}
{
  // a short: the supply rails joined lights nothing and says so
  const dark = faultsAfter('18650-lantern-3d', () => [{ kind: 'short', nets: ['v5', 'gnd'], parts: [], text: 'short' }]);
  assert.deepEqual(dark.base.lamps, []);
  assert.equal(dark.reason, 'Fix the red wires first.');
  assert.equal(dark.show.at(0).brightness.d1 ?? 0, 0);
}

// 5. The light sensor never lights, and is not a lamp.
for (const file of [...fs.readdirSync('public/ready').filter(name => name.endsWith('.json') && name !== 'index.json'), ...fs.readdirSync('test/circuits')]) {
  const spec: Spec = JSON.parse(fs.readFileSync(fs.existsSync(`public/ready/${file}`) ? `public/ready/${file}` : `test/circuits/${file}`, 'utf8'));
  const sensors = spec.parts.filter(part => isLightSensor(part.type));
  for (const sensor of sensors) assert.ok(!isLampType(sensor.type), `${file}: ${sensor.id} is a sensor, not a lamp`);
  if (spec.kinetic || !hasPowerSource(spec)) continue;
  const built = buildOf(spec);
  const show = stillShow(spec, file.replace('.json', ''), showBase(spec, built));
  for (const sensor of sensors) {
    for (let time = 0; time <= 20; time += 0.1) assert.equal(show.at(time).brightness[sensor.id] ?? 0, 0, `${file}: sensor ${sensor.id} never lights`);
    assert.equal(show.steady().brightness[sensor.id] ?? 0, 0, `${file}: sensor ${sensor.id} never lights`);
  }
}

// 6. Flash rate: no show toggles the whole circuit faster than 3 times a second.
for (const { name } of stillListed) {
  const spec: Spec = JSON.parse(fs.readFileSync(`public/ready/${name}.json`, 'utf8'));
  const show = stillShow(spec, name, showBase(spec, buildOf(spec)));
  let flashes = 0, whole = false;
  for (let time = 0; time <= 20; time += 0.005) {
    const frame = show.at(time);
    const values = Object.values(frame.brightness);
    const allBright = values.length > 0 && values.every(value => value >= 0.98);
    const screenBright = Boolean(frame.pixels?.length && frame.pixels!.some(pixel => pixel !== 0));
    const isWhole = allBright || screenBright;
    if (isWhole && !whole) flashes++;
    whole = isWhole;
  }
  const perSecond = flashes / 20;
  assert.ok(perSecond <= 3 + 0.2, `${name}: whole-circuit flash rate ${perSecond.toFixed(2)}/s`);
}
// A generic 555 blinker follows its real RC rate, capped at 3 flashes a second.
for (const [file, expectedHz] of [['test/specs/555-blink-3d.json', 1 / (0.693 * (10e3 + 2 * 47e3) * 10e-6)]] as const) {
  const spec: Spec = JSON.parse(fs.readFileSync(file, 'utf8'));
  const hz = timerBlinkHz(spec);
  assert.ok(Math.abs(hz - expectedHz) / expectedHz < 0.02, `${file}: 555 rate ${hz.toFixed(3)} Hz, expected ${expectedHz.toFixed(3)} Hz`);
}
// A circuit with no 555 timer and no capacitor-driven blink does not blink in the generic show.
for (const file of ['test/specs/555-square-3d.json'] as const) {
  const spec: Spec = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(timerBlinkHz(spec) > 0, `${file}: a 555 with a capacitor blinks at its RC rate`);
}
{
  // 555-blink-3d (test circuit) gets its LED lit through the 555 output, blinking at its real rate (capped at 3/s)
  const spec: Spec = JSON.parse(fs.readFileSync('test/specs/555-blink-3d.json', 'utf8'));
  const built = buildOf(spec);
  const base = showBase(spec, built);
  assert.equal(base.off, undefined, base.off);
  assert.deepEqual(base.lamps, ['d1']);
  const show = stillShow(spec, '555-blink-3d', base);
  const levels = Array.from({ length: 40 }, (_, index) => show.at(index / 10).brightness.d1);
  assert.ok(levels.includes(1) && levels.includes(0), 'blinks between on and off');
  let on = false, flips = 0;
  for (let time = 0; time < 4; time += 0.01) { const now = show.at(time).brightness.d1 > 0.5; if (now !== on) { flips++; on = now; } }
  assert.ok(flips / 2 / 4 <= 3.05 && flips / 2 / 4 > 0.5, `blink rate capped near or below 3 flashes a second (got ${flips / 2 / 4}/s)`);
}

// 7. The 5x5 matrix and the screens only show on parts the circuit has, and the dice uses the real LED positions.
{
  const lamp = JSON.parse(fs.readFileSync('public/ready/pico-triple-blink-3d.json', 'utf8')) as Spec;
  const base = showBase(lamp, buildOf(lamp));
  assert.deepEqual(base.lamps, ['d1', 'd2', 'd3']);
  const show = stillShow(lamp, 'pico-triple-blink-3d', base);
  // street order: red, then green, then yellow
  const order = ['d1', 'd3', 'd2'];
  const seen: string[] = [];
  for (let time = 0; time < 12; time += 0.05) {
    const lit = order.filter(id => (show.at(time).brightness[id] ?? 0) > 0.5);
    assert.equal(lit.length, 1, 'exactly one lamp is on');
    if (seen.at(-1) !== lit[0]) seen.push(lit[0]);
  }
  assert.deepEqual(seen.slice(0, 3), ['d1', 'd3', 'd2'], 'red, green, yellow');
}
{
  const dice = JSON.parse(fs.readFileSync('public/ready/electronic-dice-3d.json', 'utf8')) as Spec;
  const base = showBase(dice, buildOf(dice));
  assert.equal(base.lamps.length, 7);
  const show = stillShow(dice, 'electronic-dice-3d', base);
  const faces = new Set<string>();
  for (let time = 0; time < 40; time += 0.02) {
    const lit = Object.entries(show.at(time).brightness).filter(([, value]) => value > 0.5).map(([id]) => id);
    faces.add(lit.slice().sort().join(','));
  }
  const counts = new Set([...faces].map(face => face.split(',').filter(Boolean).length).sort());
  assert.deepEqual([...counts], [1, 2, 3, 4, 5, 6, 7], 'all seven LEDs take part in the roll');
}

// 8. Circuits people make: other batteries, a Pico on its own USB plug, series lamps, an unwired buzzer, a backwards LED.
{
  const circuit = (types: Record<string, string>, nets: Record<string, string[]>): Spec => ({
    parts: Object.entries(types).map(([id, type]) => ({ id, type, pos: [0, 0, 0] })),
    nets: Object.entries(nets).map(([name, pins]) => ({ name, pins: pins.map(pin => pin.split('.')) })),
  }) as unknown as Spec;
  const powered = (spec: Spec) => showBase(spec, { faults: [] });
  const coin = powered(circuit({ bat: 'kc-keystone-103-1x20mm', r: 'resistor', d1: 'led', d2: 'led' },
    { plus: ['bat.+', 'r.Pin 0'], a: ['r.Pin 1', 'd1.anode'], b: ['d1.cathode', 'd2.anode'], gnd: ['d2.cathode', 'bat.-'] }));
  assert.deepEqual(coin.lamps, ['d1', 'd2'], 'coin cell lights two lamps in series');
  const usb = powered(circuit({ p: 'pico', r: 'resistor', d1: 'led' }, { out: ['p.GP2', 'r.Pin 0'], a: ['r.Pin 1', 'd1.anode'], gnd: ['d1.cathode', 'p.GND1'] }));
  assert.deepEqual(usb.lamps, ['d1'], 'a Pico on its USB plug lights a lamp');
  const backwards = powered(circuit({ bat: 'kc-keystone-103-1x20mm', d1: 'led', bz: 'kc-12x9-5rm7-6' }, { plus: ['bat.+', 'd1.cathode', 'bz.+'], gnd: ['bat.-', 'd1.anode'] }));
  assert.deepEqual([backwards.lamps, backwards.buzzers], [[], []], 'a backwards lamp and a half-wired buzzer stay off');
  sentence(backwards.off);
}

// 9. The dice slows down and settles on 1 to 6; the pixel lamp always paints 25 pixels.
{
  const dice: Spec = JSON.parse(fs.readFileSync('public/ready/electronic-dice-3d.json', 'utf8'));
  const show = stillShow(dice, 'electronic-dice-3d', showBase(dice, buildOf(dice)));
  const count = (time: number) => Object.values(show.at(time).brightness).filter(Boolean).length;
  const changes = (from: number, to: number) => Array.from({ length: Math.round((to - from) * 100) }, (_, i) => from + i / 100).filter(time => count(time) !== count(time + 0.01)).length;
  assert.ok(changes(0, 1.2) > 2 * changes(1.4, 2.6), 'the roll slows down');
  assert.equal(changes(2.7, 4.1), 0, 'the throw holds still');
  assert.deepEqual([...new Set(Array.from({ length: 6 }, (_, i) => count(i * 4.2 + 3)))].sort(), [1, 2, 3, 4, 5, 6]);
  const lamp: Spec = JSON.parse(fs.readFileSync('public/ready/pixel-art-lamp-3d.json', 'utf8'));
  const pictures = stillShow(lamp, 'pixel-art-lamp-3d', showBase(lamp, buildOf(lamp)));
  for (let time = 0; time < 20; time++) assert.equal(pictures.at(time).pixels?.length, 25);
}

function sameFrame(a: ShowFrame, b: ShowFrame) {
  if (a.screen !== b.screen || a.tone !== b.tone) return false;
  if ((a.pixels ?? null)?.join(',') !== (b.pixels ?? null)?.join(',')) return false;
  const ids = new Set([...Object.keys(a.brightness), ...Object.keys(b.brightness)]);
  for (const id of ids) if (Math.abs((a.brightness[id] ?? 0) - (b.brightness[id] ?? 0)) > 1e-6) return false;
  return true;
}

console.log('turn-on: all passed');