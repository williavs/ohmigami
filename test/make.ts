// nice -n 10 node test/make.ts [part/total]
// Runs wishes across all available blocks and supplies through layoutBatch (the exact code the worker runs).
// Loads both public/parts and public/lib, verifies netlist invariance, strength (controls >= 10 N, others >= 2 N),
// same-seed determinism, and supports sharded runs (e.g. `node test/make.ts 1/3`).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { strength } from '../src/checks/strength.ts';
import { generate, listOptions, type Wish } from '../src/generate/index.ts';
import { buildSeededLayout, layoutBatch } from '../src/make/layout.ts';
import { validateMakeState, initialMakeState } from '../src/make/state.ts';
import type { PartMesh, Parts, RouterStyle } from '../src/types.ts';

function parseShard(arg: string | undefined): { part: number; total: number } {
  if (!arg) return { part: 1, total: 1 };
  const match = arg.match(/^(\d+)\/(\d+)$/);
  assert.ok(match, `Invalid part argument "${arg}". Expected form like 1/3.`);
  const part = Number(match[1]);
  const total = Number(match[2]);
  assert.ok(total >= 1 && part >= 1 && part <= total, `Part ${part}/${total} out of range.`);
  return { part, total };
}

function loadPartsAndMeshes(): { parts: Parts; meshes: Record<string, PartMesh> } {
  const own: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
  const lib: Parts = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
  const parts: Parts = { ...own, ...lib };
  const meshes: Record<string, PartMesh> = {};
  const cache = new Map<string, ArrayBuffer>();

  const loadFrom = (dir: string, table: Parts) => {
    for (const [type, meta] of Object.entries(table)) {
      const file = `${dir}/${meta.mesh ?? type}.bin`;
      if (!fs.existsSync(file)) continue;
      let ab = cache.get(file);
      if (!ab) {
        const raw = fs.readFileSync(file);
        ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
        cache.set(file, ab);
      }
      meshes[type] = {
        pos: new Float32Array(ab, 0, meta.verts * 3),
        idx: new Uint32Array(ab, meta.verts * 12, meta.tris * 3),
        rgb: new Uint8Array(ab, meta.verts * 12 + meta.tris * 12, meta.verts * 3),
      };
    }
  };
  loadFrom('public/parts', own);
  loadFrom('public/lib', lib);
  return { parts, meshes };
}

const shard = parseShard(process.argv[2]);
const { parts, meshes } = loadPartsAndMeshes();

// Verify Make sheet state validation refuses bad combinations and locates the cause.
if (shard.part === 1) {
  const catalog = listOptions(parts);
  assert.ok(catalog.blocks.some(b => b.id === 'board-knob'), 'board-knob must be offered in listOptions now that it holds 10 N');
  const start = initialMakeState(catalog);
  assert.equal(validateMakeState(start, catalog, parts).ok, true, 'initial Make state must be valid');
  const lowSupply = validateMakeState({ ...start, supply: '3v3' }, catalog, parts);
  assert.equal(lowSupply.ok, false, 'NE555 on 3.3 V must be refused');
  if (!lowSupply.ok) {
    assert.equal(lowSupply.target.place, 'supply');
    assert.match(lowSupply.error, /4.5 V/);
  }
  const empty = validateMakeState({ ...start, blocks: [] }, catalog, parts);
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.equal(empty.target.place, 'blocks');
  const blueOn5v555 = validateMakeState(
    { ...start, supply: 'usb-5v', blocks: [{ ...start.blocks[0], ledColours: ['blue'] }] },
    catalog,
    parts,
  );
  assert.equal(blueOn5v555.ok, false, 'blue LED on 5 V NE555 must be refused');
  if (!blueOn5v555.ok) assert.match(blueOn5v555.error, /blue LED/i);
}

type MakeCase = { name: string; wish: Wish; style?: RouterStyle; requireClean?: boolean };

const WISHES: MakeCase[] = [
  // NE555 blinker across supplies, counts, colours, speeds
  { name: '555 1 red usb med', wish: { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', ledCount: 1, ledColour: 'red', speed: 'medium' }] } },
  { name: '555 2 green usb med', wish: { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', ledCount: 2, ledColour: 'green', speed: 'medium' }] } },
  { name: '555 3 mixed usb slow', wish: { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', ledColours: ['red', 'yellow', 'green'], speed: 'slow' }] } },
  { name: '555 4 orange usb fast', wish: { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', ledCount: 4, ledColour: 'orange', speed: 'fast' }] } },
  { name: '555 1 yellow usb v-slow', wish: { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', ledCount: 1, ledColour: 'yellow', speed: 'very-slow' }] } },
  { name: '555 2 red usb v-fast', wish: { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', ledCount: 2, ledColour: 'red', speed: 'very-fast' }] } },
  { name: '555 1 red 9v med', wish: { supply: '9v', blocks: [{ block: 'ne555-blinker', ledCount: 1, ledColour: 'red', speed: 'medium' }] } },
  { name: '555 2 blue 9v slow', wish: { supply: '9v', blocks: [{ block: 'ne555-blinker', ledCount: 2, ledColour: 'blue', speed: 'slow' }] } },
  { name: '555 3 green 9v fast', wish: { supply: '9v', blocks: [{ block: 'ne555-blinker', ledCount: 3, ledColour: 'green', speed: 'fast' }] } },
  { name: '555 4 mixed 9v v-slow', wish: { supply: '9v', blocks: [{ block: 'ne555-blinker', ledColours: ['red', 'green', 'blue', 'white'], speed: 'very-slow' }] } },

  // LED with resistor across all three supplies and counts
  { name: 'led 1 red 3v3', wish: { supply: '3v3', blocks: [{ block: 'led', ledCount: 1, ledColour: 'red' }] } },
  { name: 'led 2 green 3v3', wish: { supply: '3v3', blocks: [{ block: 'led', ledCount: 2, ledColour: 'green' }] } },
  { name: 'led 3 mixed 3v3', wish: { supply: '3v3', blocks: [{ block: 'led', ledColours: ['red', 'orange', 'yellow'] }] } },
  { name: 'led 4 yellow 3v3', wish: { supply: '3v3', blocks: [{ block: 'led', ledCount: 4, ledColour: 'yellow' }] } },
  { name: 'led 1 blue usb', wish: { supply: 'usb-5v', blocks: [{ block: 'led', ledCount: 1, ledColour: 'blue' }] } },
  { name: 'led 3 green usb', wish: { supply: 'usb-5v', blocks: [{ block: 'led', ledCount: 3, ledColour: 'green' }] } },
  { name: 'led 5 mixed usb', wish: { supply: 'usb-5v', blocks: [{ block: 'led', ledColours: ['red', 'orange', 'yellow', 'green', 'blue'] }] } },
  { name: 'led 6 white usb', wish: { supply: 'usb-5v', blocks: [{ block: 'led', ledCount: 6, ledColour: 'white' }] } },
  { name: 'led 2 red 9v', wish: { supply: '9v', blocks: [{ block: 'led', ledCount: 2, ledColour: 'red' }] } },
  { name: 'led 4 blue 9v', wish: { supply: '9v', blocks: [{ block: 'led', ledCount: 4, ledColour: 'blue' }] } },
  { name: 'led 8 mixed 9v', wish: { supply: '9v', blocks: [{ block: 'led', ledColours: ['red', 'orange', 'yellow', 'green', 'blue', 'white', 'red', 'green'] }] } },

  // Pico with LEDs across usb-5v and 3v3
  { name: 'pico-leds 1 red usb', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-leds', ledCount: 1, ledColour: 'red' }] } },
  { name: 'pico-leds 2 green usb', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-leds', ledCount: 2, ledColour: 'green' }] } },
  { name: 'pico-leds 3 mixed usb', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-leds', ledColours: ['red', 'yellow', 'green'] }] } },
  { name: 'pico-leds 5 mixed usb', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-leds', ledColours: ['red', 'orange', 'yellow', 'green', 'red'] }] } },
  { name: 'pico-leds 2 yellow 3v3', wish: { supply: '3v3', blocks: [{ block: 'pico-leds', ledCount: 2, ledColour: 'yellow' }] } },
  { name: 'pico-leds 3 green 3v3', wish: { supply: '3v3', blocks: [{ block: 'pico-leds', ledCount: 3, ledColour: 'green' }] } },

  // Pico with screen across usb-5v and 3v3
  { name: 'pico-screen usb', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-screen' }] } },
  { name: 'pico-screen 3v3', wish: { supply: '3v3', blocks: [{ block: 'pico-screen' }] } },

  // Board with knob (control strength >= 10 N in both wire styles)
  { name: 'board-knob usb minimal', wish: { supply: 'usb-5v', blocks: [{ block: 'board-knob' }] }, style: 'minimal', requireClean: true },
  { name: 'board-knob usb arcs', wish: { supply: 'usb-5v', blocks: [{ block: 'board-knob' }] }, style: 'arcs', requireClean: true },

  // New blocks & power limiter / slide switch (including regression cases from tools/score.ts)
  { name: 'button-led 2 green usb', wish: { supply: 'usb-5v', blocks: [{ block: 'button-led', ledCount: 2, ledColour: 'green' }] }, style: 'minimal', requireClean: true },
  { name: 'led + power-switch usb', wish: { supply: 'usb-5v', blocks: [{ block: 'power-switch' }, { block: 'led', ledCount: 2, ledColour: 'red' }] }, style: 'arcs', requireClean: true },
  { name: '555 + usb-5v-limiter', wish: { supply: 'usb-5v-limited', blocks: [{ block: 'ne555-blinker', ledCount: 1, ledColour: 'red', speed: 'medium' }] }, style: 'minimal', requireClean: true },
  { name: 'pico-btn 4 green 3v3 arcs', wish: { supply: '3v3', blocks: [{ block: 'pico-button-leds', ledCount: 4, ledColour: 'green' }] }, style: 'arcs', requireClean: true },
  { name: 'pico-buzzer usb', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-buzzer' }] }, style: 'minimal', requireClean: true },
  { name: 'pico-oled usb', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-oled' }] }, style: 'arcs', requireClean: true },
  { name: 'pico-knob-dimmer 3 usb', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-knob-dimmer', ledCount: 3, ledColour: 'red' }] }, style: 'minimal', requireClean: true },
  { name: 'led 6 white 9v minimal', wish: { supply: '9v', blocks: [{ block: 'led', ledCount: 6, ledColour: 'white' }] }, style: 'minimal', requireClean: true },

  // Multi-block combinations
  { name: '555 + led usb', wish: { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', ledCount: 1, ledColour: 'green', speed: 'medium' }, { block: 'led', ledCount: 2, ledColour: 'red' }] } },
  { name: '555 + led 9v', wish: { supply: '9v', blocks: [{ block: 'ne555-blinker', ledCount: 1, ledColour: 'blue', speed: 'slow' }, { block: 'led', ledCount: 1, ledColour: 'white' }] } },
  { name: 'pico-screen + led usb', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-screen' }, { block: 'led', ledCount: 2, ledColour: 'green' }] } },
];

assert.ok(WISHES.length >= 30, 'expected at least 30 wishes');

const selected = WISHES.filter((_, index) => (index % shard.total) + 1 === shard.part);
const startedAll = performance.now();
let cleanWishes = 0;

for (const { name, wish, style, requireClean } of selected) {
  const generated = generate(wish, parts);
  assert.equal(generated.ok, true, `generate failed for ${name}: ${generated.ok ? '' : generated.error}`);
  if (!generated.ok) continue;

  // Deterministic seeded starting layout check on every wish.
  assert.deepEqual(
    buildSeededLayout(generated.spec, parts, 1),
    buildSeededLayout(generated.spec, parts, 1),
    `buildSeededLayout must be deterministic for ${name}`,
  );

  const t0 = performance.now();
  const batch = layoutBatch(generated.spec, parts, meshes, { baseSeed: 1, style });
  const elapsedMs = performance.now() - t0;

  assert.equal(batch.tried.length, 3, `${name}: expected 3 tried layouts`);
  for (const candidate of batch.tried) {
    assert.deepEqual(candidate.spec.nets, generated.spec.nets, `${name}: netlist changed`);
    assert.deepEqual(
      candidate.spec.parts.map(part => [part.id, part.type]),
      generated.spec.parts.map(part => [part.id, part.type]),
      `${name}: parts changed`,
    );
  }
  for (const candidate of batch.clean) {
    assert.equal(candidate.weak, 0, `${name}: clean candidate must have 0 weak parts`);
    assert.equal(candidate.weakControls, 0, `${name}: clean candidate must have 0 weak controls`);
    const press = strength(candidate.spec, parts, candidate.built);
    for (const p of press) {
      assert.ok(p.held && p.limit >= p.force, `${name}: ${p.part} weak (${p.limit.toFixed(2)} < ${p.force})`);
    }
  }
  for (let i = 1; i < batch.clean.length; i++) {
    assert.ok(batch.clean[i - 1].calmness <= batch.clean[i].calmness, `${name}: clean results not sorted calmest first`);
  }

  const isClean = batch.clean.length > 0;
  if (requireClean) {
    assert.ok(isClean, `${name}: expected at least one clean layout (best: ${batch.best.faults}f ${batch.best.dangers}d ${batch.best.weak}w)`);
  }
  if (isClean) cleanWishes++;
  const top = batch.clean[0] ?? batch.best;
  console.log(
    `${name.padEnd(26)} ${isClean ? 'CLEAN' : 'FAULTS'} (${batch.clean.length}/3)  best: ${top.faults}f ${top.dangers}d ${top.weak}w  wire ${top.wireLengthMm.toFixed(0)}mm  ${top.bends}b  ${elapsedMs.toFixed(0)}ms`,
  );
}

// Same seed -> same full layoutBatch result check (run on shard 1).
if (shard.part === 1) {
  for (const idx of [0, 10, 21, 27]) {
    const { name, wish, style } = WISHES[idx];
    const generated = generate(wish, parts);
    assert.equal(generated.ok, true);
    if (!generated.ok) continue;
    const runA = layoutBatch(generated.spec, parts, meshes, { baseSeed: 1, style });
    const runB = layoutBatch(generated.spec, parts, meshes, { baseSeed: 1, style });
    assert.deepEqual(
      runA.tried.map(c => ({ seed: c.seed, faults: c.faults, dangers: c.dangers, weak: c.weak, calmness: c.calmness, parts: c.spec.parts })),
      runB.tried.map(c => ({ seed: c.seed, faults: c.faults, dangers: c.dangers, weak: c.weak, calmness: c.calmness, parts: c.spec.parts })),
      `same seed must give same layoutBatch result for ${name}`,
    );
  }
}

const totalSec = (performance.now() - startedAll) / 1000;
console.log(`make (${shard.part}/${shard.total}): ${cleanWishes}/${selected.length} wishes clean (0 faults, 0 dangers, 0 weak) in ${totalSec.toFixed(1)} s`);
assert.ok(totalSec < 120, `test/make.ts took ${totalSec.toFixed(1)} s, over the 120 s limit`);
assert.ok(cleanWishes > 0, 'at least some wishes must end clean');
