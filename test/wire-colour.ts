// node test/wire-colour.ts: every geared motor of a ready sculpture has one red and one black lead, in 3D and in the guide,
// and the black one is not on ground (that would bypass the speed board).
// Every 3-wire servo cable is black, red, orange from the header's ground pin, plus pin and signal pin, read from the spec nets.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { build } from '../src/engine/index.ts';
import { rotPt } from '../src/engine/math.ts';
import { designOf, decodeMesh, placeParts } from '../src/guide/design.ts';
import { assemblyOf } from '../src/guide/order.ts';
import { makeFerrisWheelSpec } from '../src/kinetic/index.ts';
import { segMinDist } from '../src/engine/routing.ts';
import { physicalBuild } from '../src/guide/pieces.ts';
import type { PartMesh, Parts, Spec, V3 } from '../src/types.ts';
import { frameColours, wireColour } from '../src/wire-colour.ts';
const root = new URL('../public/', import.meta.url);
const json = (path: string) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
const parts: Parts = { ...json('parts/index.json'), ...json('lib/index.json') };
const own: Parts = json('parts/index.json');
const lib: Parts = json('lib/index.json');
const meshes: Record<string, PartMesh> = {};
for (const [dir, tbl] of [['public/parts', own], ['public/lib', lib]] as const) {
  for (const [type, meta] of Object.entries(tbl)) {
    const f = `${dir}/${meta.mesh ?? type}.bin`;
    if (!existsSync(f)) continue;
    const raw = readFileSync(f);
    meshes[type] = decodeMesh(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer, meta);
  }
}
let motors = 0;
for (const file of readdirSync(new URL('ready/', root)).filter(name => name.endsWith('-3d.json'))) {
  const spec: Spec = json(`ready/${file}`);
  if (!spec.nets.some(net => net.pins.some(([, pin]) => pin === 'Motor+'))) continue;
  motors++;
  // The colour of a net in 3D and in the guide. A harness file without placed parts is arranged as the studio arranges it.
  const placed = placeParts(spec, parts, meshes);
  const built = build(placed, parts, { mode: 'full', arrange: false });
  const guideColours = physicalBuild(placed, built, parts).pieces.map(piece => ({ net: piece.net, colour: piece.colour }));
  const colourOf = (name: string) => wireColour(built.nets.find(net => net.name === name)!);
  for (const [name, colour] of [['v_spd_out', 'red'], ['v_motor', 'red'], ['m_drain', 'black'], ['gnd', 'black'], ['vbat_raw', 'red']]) {
    assert.equal(colourOf(name), colour, `${file}: ${name} in 3D`);
    const own = guideColours.filter(piece => piece.net === name);
    assert.ok(own.length > 0, `${file}: no guide piece for ${name}`);
    for (const piece of own) assert.equal(piece.colour, colour, `${file}: ${name} in the guide`);
  }
  assert.notEqual(built.nets.find(net => net.name === 'm_drain')!.kind, 'gnd', `${file}: motor return is treated as ground`);
  const leads = built.kinetic?.softWires.find(run => run.id === 'ferris-motor-sleeved-leads');
  if (file.startsWith('ferris')) {
    assert.deepEqual(leads?.colours, ['red', 'black'], 'ferris wheel: leads up the tower');
    const at = (partId: string, pin: string) => {
      const part = spec.parts.find(p => p.id === partId)!;
      const local = parts[part.type].pins.find(([name]) => name === pin)![1];
      return rotPt(part.rot, local).map((v, axis) => v + part.pos[axis]) as V3;
    };
    const [red, black] = leads!.paths;
    for (const [lead, headerPin, tab] of [[red, '1', 'tab_a'], [black, '2', 'tab_b']] as const) {
      const start = at('j_mot', headerPin), end = at('m1', tab);
      assert.ok(Math.hypot(lead[0][0] - start[0], lead[0][1] - start[1]) < 0.1, `ferris wheel: lead misses header pin ${headerPin}`);
      assert.ok(Math.hypot(...lead.at(-1)!.map((v, axis) => v - end[axis])) < 0.1, `ferris wheel: lead misses motor ${tab}`);
    }
    for (let i = 1; i < red.length; i++) for (let k = 1; k < black.length; k++) {
      const apart = segMinDist(red[i - 1], red[i], black[k - 1], black[k]);
      assert.ok(apart >= leads!.diameterMm, `ferris wheel: motor leads run into each other (${apart.toFixed(2)} mm)`);
    }
  }
}
assert.equal(motors, 6, 'sculptures with a speed board');
console.log(`ok: ${motors} motors, each with a red and a black lead`);

let servos = 0;
for (const file of ['rocket-pad-3d.json', 'radar-3d.json', 'servo-gate-3d.json']) {
  const spec: Spec = json(`ready/${file}`);
  // The servo header is the 3-pin header on a power net and a signal net; scrolled (radar default) has no servo cable.
  const header = spec.parts.find(part => {
    const nets = spec.nets.filter(net => net.pins.some(([id, name]) => id === part.id && /^[123]$/.test(name)));
    return nets.length === 3;
  });
  const design = designOf(placeParts(spec, parts, meshes), parts, meshes);
  const run = design.built.kinetic?.softWires.find(sw => sw.id.endsWith('-servo-ribbon'));
  if (!header) {
    assert.equal(run, undefined, `${file}: servo cable without a servo header`);
    continue;
  }
  // Which header pin carries which role comes from the spec nets, not from the pin number.
  const netsAt = (pin: string) => spec.nets.filter(net => net.pins.some(([part, name]) => part === header.id && name === pin));
  const isPower = (net: Spec['nets'][number]) => net.kind === 'pwr' || net.insulated === true;
  const signalPins = ['1', '2', '3'].filter(pin => netsAt(pin).some(net => net.kind !== 'gnd' && net.name !== 'gnd' && !isPower(net)));
  assert.equal(signalPins.length, 1, `${file}: expected one signal pin on the servo header`);
  const powerPins = ['1', '2', '3'].filter(pin => pin !== signalPins[0] && netsAt(pin).some(isPower));
  assert.equal(powerPins.length, 1, `${file}: expected one plus pin on the servo header`);
  const pinRole = (pin: string) => pin === signalPins[0] ? 'orange' : pin === powerPins[0] ? 'red' : 'black';
  const pins = parts[header.type].pins.map(([name]) => name);
  const expected = ['1', '2', '3'].map(pin => {
    assert.ok(pins.includes(pin), `${file}: header has no pin ${pin}`);
    return pinRole(pin);
  });
  assert.deepEqual([...expected].sort(), ['black', 'orange', 'red'], `${file}: header pins are not one ground, one plus and one signal`);
  assert.ok(run, `${file}: no servo ribbon soft wire`);
  assert.equal(run.paths.length, 3, `${file}: servo cable paths`);
  assert.deepEqual(run.colours, expected, `${file}: servo cable colours`);
  const at = (local: V3) => rotPt(header.rot, local).map((v, axis) => v + header.pos[axis]) as V3;
  // Each path starts on the header pin of the role its colour says, whichever pin number that is.
  run.paths.forEach((path, i) => {
    const wrong = path[0][2] - header.pos[2] > 0.5 ? path[0][1] - header.pos[1] : header.pos[1] - path[0][1];
    const pinNumber = wrong > 1.27 ? '1' : wrong > -1.27 ? '2' : '3';
    assert.equal(pinRole(pinNumber), run.colours![i], `${file}: path ${i + 1} starts on header pin ${pinNumber}, which is on the ${pinRole(pinNumber)} net, but is coloured ${run.colours![i]}`);
  });
  servos++;
}
assert.equal(servos, 2, 'servo sculptures with a servo cable');
console.log(`ok: ${servos} servo cables, each path coloured from the header pin its net sits on`);

// Cell sculptures: no moving-sculpture text may say 5 V unless a boost board is in the spec. Seat sticks follow the real supply.
const FIVE_VOLTS = /\+5(?:\.0)? ?V\b|(?<![\d.])5(?:\.0)? ?V\b|\+5\b/;
const boostTypes = new Set(['af-2465-powerboost-1000c', 'charger']);
const guideTexts = (spec: Spec): string[] => {
  const design = designOf(placeParts(spec, parts, meshes), parts, meshes);
  const assembly = assemblyOf(design, parts);
  const texts: string[] = [];
  const walk = (value: unknown, key: string): void => {
    if (typeof value === 'string') {
      // Datasheet ratings of the motor at 5 V are the motor's own table, not a claim about this sculpture's supply.
      if (key !== 'motorDatasheetSource' && FIVE_VOLTS.test(value)) texts.push(value);
    } else if (Array.isArray(value)) value.forEach((item, index) => walk(item, `${key}[]`.replace('[]', `[${index}]`)));
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, k);
  };
  walk(design.built.kinetic, 'kinetic');
  walk(design.kineticGuide, 'guide');
  for (const step of assembly.steps) texts.push(step.title, step.note, ...step.partLines, ...step.pieceLines);
  return texts.filter(text => FIVE_VOLTS.test(text));
};
let cellPieces = 0;
for (const file of readdirSync(new URL('ready/', root)).filter(name => name.endsWith('-3d.json'))) {
  const spec: Spec = json(`ready/${file}`);
  if (!spec.kinetic || !spec.parts.some(part => part.type.startsWith('cell18650') || part.type === 'kc-batteryholder-18650' || part.type === 'holder-18650-open')) continue;
  if (spec.parts.some(part => boostTypes.has(part.type))) continue;
  cellPieces++;
  const said = guideTexts(spec);
  assert.deepEqual(said, [], `${file}: one 18650 cell and no boost board, but the guide says 5 V: ${said.join(' | ')}`);
}
assert.ok(cellPieces >= 5, `cell sculptures checked: ${cellPieces}`);
// Ferris wheel seat light stick current follows the resistor and the real supply: 47 ohm at 3.0 to 4.2 V.
{
  const cellWheel = designOf(placeParts(makeFerrisWheelSpec({ powerSource: 'cell-18650' }), parts, meshes), parts, meshes).built.kinetic!;
  const ohms = (cellWheel.safetyNotes.join(' ') + cellWheel.summary).match(/(\d+) ohm floor resistor/)?.[1];
  assert.equal(ohms, '47', 'cell ferris wheel seat resistor');
  const ma = (volts: number) => ((volts - 3.0) / 47) * 1000;
  const summary = cellWheel.summary;
  assert.ok(summary.includes(`0.0 to ${ma(4.2).toFixed(1)} mA each`), `cell ferris summary must state the 3.0 to 4.2 V current range (0.0 to ${ma(4.2).toFixed(1)} mA): ${summary}`);
  const rangeNote = cellWheel.safetyNotes.find(note => note.includes('mA at 3.0 V'));
  assert.ok(rangeNote, 'cell ferris note with the real current range');
  for (const volts of [3.0, 3.7, 4.2]) assert.ok(rangeNote!.includes(`${ma(volts).toFixed(1)} mA at ${volts.toFixed(1)} V`), `cell ferris note must state ${ma(volts).toFixed(1)} mA at ${volts} V: ${rangeNote}`);
  // The guide start tip names the real supply too: the cell, not a 5 V USB-C supply.
  const tip = designOf(placeParts(makeFerrisWheelSpec({ powerSource: 'cell-18650' }), parts, meshes), parts, meshes).kineticGuide!.troubleshooting.find(row => /hums/.test(row.symptom))!;
  assert.ok(tip.fix.includes('one 18650 cell'), `cell ferris start tip names the cell: ${tip.fix}`);
  const usbWheel = designOf(placeParts(makeFerrisWheelSpec({ powerSource: 'usb-5v' }), parts, meshes), parts, meshes).built.kinetic!;
  assert.ok(usbWheel.summary.includes('330 ohm floor resistor') && usbWheel.summary.includes('6.1 mA'), 'USB ferris wheel keeps its 330 ohm resistor and 5 V current');
}
console.log(`ok: ${cellPieces} cell sculptures say no 5 V; ferris seat stick current ${((3.7 - 3.0) / 47 * 1000).toFixed(1)} mA at 3.7 V, ${((4.2 - 3.0) / 47 * 1000).toFixed(1)} mA at 4.2 V`);

// A frame that feeds lights: brass with a tinge of red where it carries plus, of black where it is ground, the same in 3D
// and in the guide, and red wire all the way from the fuse to the frame. A frame that feeds nothing stays plain brass.
for (const file of readdirSync(new URL('ready/', root)).filter(name => name.endsWith('-3d.json'))) {
  const spec: Spec = json(`ready/${file}`);
  if (!spec.kinetic) continue;
  const design = designOf(placeParts(spec, parts, meshes), parts, meshes);
  const colourOf = frameColours(design.built);
  const frames = [...design.built.kinetic!.stationaryStructures, ...design.built.kinetic!.restPose.movingBodies].filter(frame => frame.material !== 'belt');
  const colours = new Map(frames.map(frame => [frame.id, colourOf(frame)]));
  const plusNet = { 'ferris-wheel-3d.json': 'wheel_plus', 'helicopter-3d.json': 'rotor_plus' }[file];
  if (plusNet) {
    assert.equal(wireColour(design.built.nets.find(net => net.name === plusNet)!), 'red', `${file}: wire from the fuse to the frame`);
    for (const frame of frames) {
      const expected: string = frame.netName === plusNet ? 'red brass' : frame.netName === 'gnd' ? 'black brass' : 'brass';
      assert.equal(String(colours.get(frame.id)), expected, `${file}: ${frame.id}`);
    }
    for (const colour of ['red brass', 'black brass']) assert.ok([...colours.values()].includes(colour as 'red brass'), `${file}: no ${colour}`);
  } else if (!file.startsWith('servo-gate')) {
    for (const [id, colour] of colours) assert.equal(colour, 'brass', `${file}: ${id}`);
  }
  for (const piece of assemblyOf(design, parts).kineticPieces) {
    const expected: string | undefined = colours.get(piece.sourceId);
    if (expected) assert.equal(piece.colour, expected, `${file}: guide piece #${piece.number}`);
    else if (plusNet) assert.ok(design.built.kinetic!.bearings.some(bearing => bearing.id === piece.sourceId), `${file}: guide piece #${piece.number} has no frame (${piece.sourceId})`);
  }
}
console.log('frames that feed lights are tinted, all others plain brass');
