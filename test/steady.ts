// nice -n 10 node test/steady.ts
// Proves full builds and seeded layouts produce byte-identical results regardless of machine speed:
// every ready circuit in public/ready/ and 20 made circuits are built normally and with
// performance.now() running 20x faster, and every field except telemetry `ms` must match byte-for-byte.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { build } from '../src/engine/index.ts';
import { searchFix } from '../src/fix.ts';
import { hasBodyOverlap } from '../src/spread.ts';
import { generate, type Wish } from '../src/generate/index.ts';
import { layoutSingleSeed } from '../src/make/layout.ts';
import type { Built, PartMesh, Parts, RouterStyle, Spec } from '../src/types.ts';
import { allCircuitFiles, circuitPath } from './circuits.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const ownParts: Parts = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/parts/index.json'), 'utf8'));
const libParts: Parts = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/lib/index.json'), 'utf8'));
const parts: Parts = { ...ownParts, ...libParts };
const meshes: Record<string, PartMesh> = {};

function ensureMeshes(spec: Spec) {
  for (const p of spec.parts) {
    if (meshes[p.type]) continue;
    const isOwn = Boolean(ownParts[p.type]);
    const meta = isOwn ? ownParts[p.type] : libParts[p.type];
    if (!meta) continue;
    const dir = isOwn ? 'public/parts' : 'public/lib';
    const binPath = path.join(ROOT, dir, `${meta.mesh ?? p.type}.bin`);
    if (!fs.existsSync(binPath)) continue;
    const raw = fs.readFileSync(binPath);
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    meshes[p.type] = {
      pos: new Float32Array(ab, 0, meta.verts * 3),
      idx: new Uint32Array(ab, meta.verts * 12, meta.tris * 3),
      rgb: new Uint8Array(ab, meta.verts * 12 + meta.tris * 12, meta.verts * 3),
    };
  }
}

function stableBytes(built: Built): string {
  return JSON.stringify({ ...built, ms: 0 });
}

function withAcceleratedClock<T>(factor: number, fn: () => T): T {
  const realNow = performance.now.bind(performance);
  const origin = realNow();
  const descriptor = Object.getOwnPropertyDescriptor(performance, 'now');
  Object.defineProperty(performance, 'now', {
    configurable: true,
    writable: true,
    value: () => origin + (realNow() - origin) * factor,
  });
  try {
    return fn();
  } finally {
    if (descriptor) Object.defineProperty(performance, 'now', descriptor);
    else Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: realNow });
  }
}

let checked = 0;
let slowestReadyMs = 0;
let slowestReadyName = '';

// 1. Every ready circuit in public/ready and every old demo circuit kept in test/circuits
const readyFiles = allCircuitFiles();
assert.ok(readyFiles.length >= 35, `expected >= 35 circuits, got ${readyFiles.length}`);

for (const file of readyFiles) {
  const spec: Spec = JSON.parse(fs.readFileSync(circuitPath(file.replace('.json', '')), 'utf8'));
  ensureMeshes(spec);
  const normal = build(structuredClone(spec), parts, { meshes, mode: 'full', arrange: false });
  assert.ok(!normal.timedOut, `ready ${file}: hit 20 s safety timeout under normal clock`);
  if (normal.ms > slowestReadyMs) {
    slowestReadyMs = normal.ms;
    slowestReadyName = file;
  }

  const slowed = withAcceleratedClock(20, () =>
    build(structuredClone(spec), parts, { meshes, mode: 'full', arrange: false }),
  );
  assert.ok(!slowed.timedOut, `ready ${file}: hit 20 s safety timeout under 20x clock (${normal.ms.toFixed(0)} ms real)`);
  assert.equal(
    stableBytes(slowed),
    stableBytes(normal),
    `ready ${file}: 20x clock result differed from normal build (normal faults=${normal.faults.length}, slowed faults=${slowed.faults.length})`,
  );
  checked++;
}

// 2. 20 made circuits (diverse blocks, supplies, and styles) — layout + searchFix + full build all steady under 20x clock
const madeCases: { label: string; wish: Wish; seed: number; style?: RouterStyle }[] = [
  { label: '555-red-usb', wish: { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', ledCount: 1, ledColours: ['red'], speed: 'medium' }] }, seed: 1 },
  { label: '555-green-fast', wish: { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', ledCount: 1, ledColours: ['green'], speed: 'fast' }] }, seed: 2, style: 'arcs' },
  { label: '555-yellow-slow-hoop', wish: { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', ledCount: 1, ledColours: ['yellow'], speed: 'slow' }] }, seed: 3, style: 'hoop' },
  { label: '555-2led-fused', wish: { supply: 'usb-5v-limited', blocks: [{ block: 'ne555-blinker', ledCount: 2, ledColours: ['red', 'green'], speed: 'medium' }] }, seed: 1 },
  { label: '555-9v', wish: { supply: '9v', blocks: [{ block: 'ne555-blinker', ledCount: 1, ledColours: ['orange'], speed: 'medium' }] }, seed: 2 },
  { label: 'led-1-compact', wish: { supply: 'usb-5v', blocks: [{ block: 'led', ledCount: 1, ledColours: ['red'] }] }, seed: 1, style: 'compact' },
  { label: 'led-3-lh', wish: { supply: 'usb-5v', blocks: [{ block: 'led', ledCount: 3, ledColours: ['red', 'yellow', 'green'] }] }, seed: 1, style: 'lighthouse' },
  { label: 'led-2-box', wish: { supply: 'usb-5v', blocks: [{ block: 'led', ledCount: 2, ledColours: ['blue', 'white'] }] }, seed: 2, style: 'box' },
  { label: 'led-switch-fused', wish: { supply: 'usb-5v-limited', blocks: [{ block: 'led', ledCount: 2, ledColours: ['green', 'red'] }, { block: 'power-switch' }] }, seed: 1 },
  { label: 'button-led', wish: { supply: 'usb-5v', blocks: [{ block: 'button-led', ledCount: 1, ledColours: ['red'] }] }, seed: 1 },
  { label: 'button-led-2-fused', wish: { supply: 'usb-5v-limited', blocks: [{ block: 'button-led', ledCount: 2, ledColours: ['yellow', 'green'] }] }, seed: 2 },
  { label: 'pico-leds-2', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-leds', ledCount: 2, ledColours: ['red', 'green'] }] }, seed: 1 },
  { label: 'pico-leds-3', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-leds', ledCount: 3, ledColours: ['red', 'yellow', 'green'] }] }, seed: 2 },
  { label: 'pico-button-leds', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-button-leds', ledCount: 1, ledColours: ['green'] }] }, seed: 1 },
  { label: 'pico-buzzer', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-buzzer' }] }, seed: 1 },
  { label: 'pico-oled', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-oled' }] }, seed: 1 },
  { label: 'pico-knob-dimmer', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-knob-dimmer', ledCount: 1, ledColours: ['yellow'] }] }, seed: 1 },
  { label: 'pico-screen', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-screen' }] }, seed: 1 },
  { label: 'board-knob', wish: { supply: 'usb-5v', blocks: [{ block: 'board-knob' }] }, seed: 1 },
  { label: '18650-led-lantern', wish: { supply: '18650-protected-5v', blocks: [{ block: 'led', ledCount: 2, ledColours: ['yellow', 'orange'] }] }, seed: 1 },
];
assert.equal(madeCases.length, 20);

let slowestMadeMs = 0;
let slowestMadeLabel = '';

for (const tc of madeCases) {
  const gen = generate(tc.wish, parts);
  assert.equal(gen.ok, true, `made ${tc.label}: generate failed: ${gen.ok ? '' : gen.error}`);
  ensureMeshes(gen.spec);
  const normal = layoutSingleSeed(structuredClone(gen.spec), parts, meshes, tc.seed, undefined, tc.style);
  assert.ok(!normal.built.timedOut, `made ${tc.label}: hit 20 s safety timeout under normal clock`);
  if (normal.built.ms > slowestMadeMs) {
    slowestMadeMs = normal.built.ms;
    slowestMadeLabel = tc.label;
  }

  const slowed = withAcceleratedClock(20, () =>
    layoutSingleSeed(structuredClone(gen.spec), parts, meshes, tc.seed, undefined, tc.style),
  );
  assert.ok(!slowed.built.timedOut, `made ${tc.label}: hit 20 s safety timeout under 20x clock (${normal.built.ms.toFixed(0)} ms real)`);
  assert.equal(
    JSON.stringify(slowed.spec),
    JSON.stringify(normal.spec),
    `made ${tc.label}: 20x clock layout spec differed from normal layout`,
  );
  assert.equal(
    stableBytes(slowed.built),
    stableBytes(normal.built),
    `made ${tc.label}: 20x clock Built differed from normal Built`,
  );
  checked++;
}

// 3. Interactive Fix it (searchFix with default args — no explicit maxTries) must be byte-identical at 1x and 20x clock
//    and never produce overlapping bodies even when started from an overlapping layout.
{
  const crowded: Spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/circuits/555-blink-3d.json'), 'utf8'));
  ensureMeshes(crowded);
  // Deliberately overlap two parts to prove searchFix separates bodies first without routing overlap.
  crowded.parts[2].pos = [...crowded.parts[3].pos];
  const runDefaultFix = () => {
    const gen = searchFix(structuredClone(crowded), parts, meshes);
    let step = gen.next();
    while (!step.done) step = gen.next();
    return step.value;
  };
  const fixNormal = runDefaultFix();
  const fixSlowed = withAcceleratedClock(20, runDefaultFix);
  assert.equal(hasBodyOverlap(fixNormal.spec, parts), false, 'searchFix must never return overlapping parts');
  assert.ok(fixNormal.faultsBefore > 0, 'searchFix must count the faults of the layout it was given');
  assert.equal(fixNormal.faultsAfter, 0, `expected searchFix to resolve crowded 555-blink, got ${fixNormal.faultsAfter} faults`);
  assert.equal(JSON.stringify(fixSlowed), JSON.stringify(fixNormal), 'default searchFix must be byte-identical at 1x and 20x clock');
  checked++;
}

console.log(
  `steady: ${checked}/${checked} byte-identical at 1x and 20x clock (slowest ready: ${slowestReadyName} ${slowestReadyMs.toFixed(0)} ms, slowest made: ${slowestMadeLabel} ${slowestMadeMs.toFixed(0)} ms)`,
);
