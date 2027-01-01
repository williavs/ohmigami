// node test/loose-wires.ts
// Verifies the project's rule ("every wire has a job"):
// 1. Negative proof: a floating support stub in empty air (exact bug caught on helicopter/carousel) OR an
//    unattached net wire MUST fail with kind='loose' and text='A loose wire that joins nothing.'.
// 2. Every ready circuit (still + moving), generated circuits, and seeded random drags have ZERO loose wires
//    and ZERO floating black support stubs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build, findLooseWireFaults } from '../src/engine/index.ts';
import { generate, type Wish } from '../src/generate/index.ts';
import { decodeMesh, placeParts } from '../src/guide/design.ts';
import { layoutBatch } from '../src/make/layout.ts';
import type { Built, PartMesh, Parts, Spec } from '../src/types.ts';
import { circuitPath } from './circuits.ts';

const own: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
const lib: Parts = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
const parts: Parts = { ...own, ...lib };
const meshes: Record<string, PartMesh> = {};
for (const [dir, tbl] of [['public/parts', own], ['public/lib', lib]] as const) {
  for (const [type, meta] of Object.entries(tbl)) {
    const f = `${dir}/${meta.mesh ?? type}.bin`;
    if (!fs.existsSync(f)) continue;
    const raw = fs.readFileSync(f);
    meshes[type] = decodeMesh(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer, meta);
  }
}

// 1. Negative proof A: exact floating black stub under helicopter's speed-board knob shaft MUST be caught!
{
  const heliSpec: Spec = placeParts(JSON.parse(fs.readFileSync('public/ready/helicopter-3d.json', 'utf8')), parts, meshes);
  const heliBuilt = build(heliSpec, parts, { meshes, mode: 'full', arrange: false });
  const workParts = heliBuilt.parts.map(p => ({ ...p, wbox3: p.box, meta: parts[p.type] }));
  const fakeStub: Built['supports'] = [
    {
      partId: 'spd1',
      dia: 1.6,
      paths: [[[-6.08, -96.6, -8.9], [-16.28, -96.6, -12]]],
      joints: [[-16.28, -96.6, -12]],
    },
  ];
  const caughtStub = findLooseWireFaults(heliSpec, heliBuilt.nets, fakeStub, workParts, heliBuilt.kinetic, meshes);
  assert.ok(
    caughtStub.some(f => f.kind === 'loose' && f.text === 'A loose wire that joins nothing.'),
    `Floating support stub under speed-board knob MUST be caught as loose wire (got ${JSON.stringify(caughtStub)})`,
  );

  // Negative proof B: unattached net wire piece floating on wood MUST be caught!
  const strayNet = [
    ...heliBuilt.nets,
    {
      name: 'gnd',
      kind: 'gnd' as const,
      dia: 1.0,
      paths: [[[95, -95, -10.5], [115, -95, -10.5]]] as [number, number, number][][],
      joints: [],
    },
  ];
  const caughtNet = findLooseWireFaults(heliSpec, strayNet, [], workParts, heliBuilt.kinetic, meshes);
  assert.ok(
    caughtNet.some(f => f.kind === 'loose' && f.text === 'A loose wire that joins nothing.'),
    `Floating ground wire piece MUST be caught as loose wire (got ${JSON.stringify(caughtNet)})`,
  );
}

// 2. Positive check: EVERY public/ready/*.json (still and moving) has ZERO loose wires and ZERO stray stubs!
const readyIndex: { name: string }[] = JSON.parse(fs.readFileSync('public/ready/index.json', 'utf8'));
let checkedReady = 0;
for (const { name } of readyIndex) {
  const spec = placeParts(JSON.parse(fs.readFileSync(`public/ready/${name}.json`, 'utf8')), parts, meshes);
  const built = build(spec, parts, { meshes, mode: 'full', arrange: false });
  const loose = built.faults.filter(f => f.kind === 'loose');
  assert.equal(loose.length, 0, `ready/${name}: found loose wire(s): ${loose.map(f => `${f.text} @ ${f.at}`).join(' | ')}`);
  checkedReady++;
}

// 3. Generated Make-your-own circuits (20 representative wishes across supplies, blocks & styles): ZERO loose wires!
const wishes: Wish[] = [
  { supply: 'usb-5v', blocks: [{ block: 'led', ledCount: 2, ledColour: 'red' }] },
  { supply: 'usb-5v', blocks: [{ block: 'led', ledCount: 3, ledColours: ['red', 'yellow', 'green'] }] },
  { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', ledCount: 1, ledColour: 'red', speed: 'medium' }] },
  { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', ledCount: 2, ledColour: 'green', speed: 'fast' }] },
  { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', ledCount: 1, ledColour: 'yellow', speed: 'slow' }] },
  { supply: 'usb-5v', blocks: [{ block: 'button-led', ledCount: 1, ledColour: 'yellow' }] },
  { supply: 'usb-5v-limited', blocks: [{ block: 'button-led', ledCount: 2, ledColours: ['yellow', 'green'] }] },
  { supply: 'usb-5v', blocks: [{ block: 'power-switch' }, { block: 'led', ledCount: 2, ledColour: 'blue' }] },
  { supply: 'usb-5v-limited', blocks: [{ block: 'led', ledCount: 2, ledColours: ['green', 'red'] }, { block: 'power-switch' }] },
  { supply: 'usb-5v', blocks: [{ block: 'pico-leds', ledCount: 2, ledColours: ['red', 'green'] }] },
  { supply: 'usb-5v', blocks: [{ block: 'pico-leds', ledCount: 3, ledColours: ['red', 'yellow', 'green'] }] },
  { supply: 'usb-5v', blocks: [{ block: 'pico-button-leds', ledCount: 1, ledColours: ['green'] }] },
  { supply: 'usb-5v', blocks: [{ block: 'pico-buzzer' }] },
  { supply: 'usb-5v', blocks: [{ block: 'pico-oled' }] },
  { supply: 'usb-5v', blocks: [{ block: 'pico-knob-dimmer', ledCount: 1, ledColours: ['yellow'] }] },
  { supply: 'usb-5v', blocks: [{ block: 'pico-screen' }] },
  { supply: 'usb-5v', blocks: [{ block: 'board-knob' }] },
  { supply: '3v3', blocks: [{ block: 'led', ledCount: 1, ledColour: 'red' }] },
  { supply: '9v', blocks: [{ block: 'led', ledCount: 3, ledColour: 'yellow' }] },
  { supply: '18650-protected-5v', blocks: [{ block: 'led', ledCount: 2, ledColours: ['yellow', 'orange'] }] },
];
let checkedGen = 0;
for (const wish of wishes) {
  const g = generate(wish, parts);
  assert.ok(g.ok);
  if (!g.ok) continue;
  const laid = layoutBatch(g.spec, parts, meshes, { baseSeed: 1, count: 1, budgetMs: 1200, earlyStop: true });
  const loose = laid.best.built.faults.filter(f => f.kind === 'loose');
  assert.equal(loose.length, 0, `generated ${g.spec.title}: loose wires: ${loose.map(f => f.text).join(' | ')}`);
  checkedGen++;
}

// 4. Seeded fuzz drags on 555-blink & helicopter: ZERO loose wires even after moving parts!
let checkedFuzz = 0;
for (const slug of ['555-blink-3d', 'helicopter-3d']) {
  const base: Spec = placeParts(JSON.parse(fs.readFileSync(circuitPath(slug), 'utf8')), parts, meshes);
  for (let seed = 1; seed <= 5; seed++) {
    const moved: Spec = structuredClone(base);
    const idx = seed % moved.parts.length;
    moved.parts[idx].pos = [moved.parts[idx].pos[0] + (seed * 7 - 15), moved.parts[idx].pos[1] + (seed * 5 - 10), moved.parts[idx].pos[2]];
    const built = build(moved, parts, { meshes, mode: 'full', arrange: false });
    const loose = built.faults.filter(f => f.kind === 'loose');
    assert.equal(loose.length, 0, `fuzz ${slug} seed ${seed}: loose wires: ${loose.map(f => f.text).join(' | ')}`);
    checkedFuzz++;
  }
}

console.log(`loose-wires: PASSED (2 negative proofs caught, ${checkedReady} ready + ${checkedGen} generated + ${checkedFuzz} fuzz drags = 0 loose wires)`);
