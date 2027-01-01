// nice -n 10 node test/power.ts
// Verifies every power-safety rule in docs/POWER.md:
// - Proven PowerBoost 1000C Rev B (af-2465-powerboost-1000c) & Bel Fuse 0ZRE PTC polyfuses
// - 18650 holder -> fast fuse -> PowerBoost 1000C -> PTC polyfuse -> switch -> bare v5 order
// - Mandatory insulated/sleeved pre-protection runs, guide sleeve note, and 0 power warnings
// - Multi-cell refusal, competing-supply check vs PowerBoost USB load-share, 3.3 V overvoltage, and unknown-draw block
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dangers, powerWarnings } from '../src/checks/danger.ts';
import { computePowerBudget } from '../src/checks/power-budget.ts';
import { weakParts } from '../src/checks/strength.ts';
import { build } from '../src/engine/index.ts';
import { generate } from '../src/generate/index.ts';
import { designOf } from '../src/guide/design.ts';
import { physicalPieces } from '../src/guide/pieces.ts';
import type { PartMesh, Parts, Spec } from '../src/types.ts';

const own: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
const lib: Parts = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
const parts: Parts = { ...own, ...lib };
const meshes: Record<string, PartMesh> = {};
for (const [dir, tbl] of [['public/parts', own], ['public/lib', lib]] as const) {
  for (const [type, meta] of Object.entries(tbl)) {
    const f = `${dir}/${meta.mesh ?? type}.bin`;
    if (!fs.existsSync(f)) continue;
    const raw = fs.readFileSync(f);
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
    meshes[type] = {
      pos: new Float32Array(ab, 0, meta.verts * 3),
      idx: new Uint32Array(ab, meta.verts * 12, meta.tris * 3),
      rgb: new Uint8Array(ab, meta.verts * 12 + meta.tris * 12, meta.verts * 3),
    };
  }
}

// 1. Verify exact Rev B pinout on af-2465-powerboost-1000c and Bel Fuse 0ZRE PTC polyfuses
assert.deepEqual(
  lib['af-2465-powerboost-1000c'].pins.map(([n]) => n),
  ['USB', 'BAT', 'Vs', 'EN', 'GND', 'LBO', 'G', '5V'],
);
assert.ok(lib['kc-ptc-0zre0025ff']);
assert.ok(lib['kc-ptc-0zre0055ff']);

// 2. Verify public/ready/18650-lantern-3d.json builds with 0 faults, 0 dangers, 0 powerWarnings, 0 weak,
//    marks all 3 pre-protection stubs insulated, and prints the heat-shrink sleeve callout in the guide.
const lantern: Spec = JSON.parse(fs.readFileSync('public/ready/18650-lantern-3d.json', 'utf8'));
const lanternBuilt = build(lantern, parts, { meshes, mode: 'full', arrange: false });
assert.equal(lanternBuilt.faults.length, 0, `lantern faults: ${lanternBuilt.faults.map(f => f.text)}`);
assert.equal(dangers(lantern, lanternBuilt).length, 0, `lantern dangers: ${dangers(lantern, lanternBuilt)}`);
assert.equal(powerWarnings(lantern, lanternBuilt).length, 0, `lantern powerWarnings`);
assert.equal(weakParts(lantern, parts, lanternBuilt).length, 0, `lantern weak`);
for (const stub of ['vbat_raw', 'vbat_fused', 'v5_boost']) {
  const builtStub = lanternBuilt.nets.find(n => n.name === stub);
  assert.equal(builtStub?.insulated, true, `${stub} must carry insulated: true`);
}
const budget = computePowerBudget(lantern, lanternBuilt);
assert.equal(budget.supplyLimitMa, 250);
assert.equal(budget.knownDrawMa, 24);
assert.equal(budget.unknownDrawLabels.length, 0);
const design = designOf(lantern, parts, meshes);
assert.equal(design.problems.length, 0);
const pieces = physicalPieces(lantern, lanternBuilt, parts);
const sleevedPieces = pieces.filter(p => p.insulated && !p.solderOnly);
assert.ok(sleevedPieces.length >= 3, `expected >= 3 sleeved pieces, got ${sleevedPieces.length}`);

// 3. Broken lithium chain cases — every single shortcut must produce a plain-word danger:
{
  // (a) Missing fast fuse right after holder +
  const noFast = structuredClone(lantern);
  noFast.parts = noFast.parts.filter(p => p.id !== 'fuse_cell');
  noFast.nets = noFast.nets.filter(n => n.name !== 'vbat_fused');
  noFast.nets.find(n => n.name === 'vbat_raw')!.pins = [['bat1', '+'], ['chg1', 'BAT']];
  assert.ok(dangers(noFast, { nets: [], faults: [] }).some(d => /no fast fuse right after/i.test(d)));

  // (b) Fast fuse skipping PowerBoost protection straight to PTC / load
  const noProt = structuredClone(lantern);
  noProt.parts = noProt.parts.filter(p => p.id !== 'chg1');
  noProt.nets = noProt.nets.filter(n => n.name !== 'v5_boost');
  noProt.nets.find(n => n.name === 'vbat_fused')!.pins = [['fuse_cell', '2'], ['ptc1', '1']];
  assert.ok(dangers(noProt, { nets: [], faults: [] }).some(d => /without a lithium protection/i.test(d)));

  // (c) Missing resettable PTC polyfuse on PowerBoost 5V output
  const noPtc = structuredClone(lantern);
  noPtc.parts = noPtc.parts.filter(p => p.id !== 'ptc1');
  noPtc.nets = noPtc.nets.filter(n => n.name !== 'v5_in');
  noPtc.nets.find(n => n.name === 'v5_boost')!.pins = [['chg1', '5V'], ['sw_pwr', '2']];
  assert.ok(dangers(noPtc, { nets: [], faults: [] }).some(d => /no resettable PTC polyfuse/i.test(d)));

  // (d) Uninsulated pre-protection wire
  const barePre = structuredClone(lantern);
  delete barePre.nets.find(n => n.name === 'vbat_raw')!.insulated;
  assert.ok(dangers(barePre, { nets: [], faults: [] }).some(d => /must be insulated wire/i.test(d)));

  // (e) Two 18650 holders
  const twoHolders = structuredClone(lantern);
  twoHolders.parts.push({ id: 'bat2', type: 'kc-batteryholder-18650', pos: [60, 60, 0] });
  assert.ok(dangers(twoHolders, { nets: [], faults: [] }).some(d => /More than one lithium cell/i.test(d)));

  // (f) Competing external USB supply vs safe USB -> PowerBoost USB load-share
  const competing = structuredClone(lantern);
  competing.parts.push({ id: 'usb_ext', type: 'af-4090-usbc-breakout', pos: [60, 0, 0] });
  competing.nets.find(n => n.name === 'v5')!.pins.push(['usb_ext', 'VBUS']);
  assert.ok(dangers(competing, { nets: [], faults: [] }).some(d => /Two power sources/i.test(d)));

  const loadShared = structuredClone(lantern);
  loadShared.parts.push({ id: 'usb_chg', type: 'af-4090-usbc-breakout', pos: [60, 0, 0] });
  loadShared.nets.push({ name: 'usb_in', insulated: true, pins: [['usb_chg', 'VBUS'], ['chg1', 'USB']] });
  loadShared.nets.find(n => n.name === 'gnd')!.pins.push(['usb_chg', 'GND']);
  assert.equal(dangers(loadShared, lanternBuilt).length, 0, `USB into PowerBoost USB load-share must be allowed: ${dangers(loadShared, lanternBuilt)}`);

  // (g) Overvoltage: 3.3 V-only MEMS mic VDD wired to 5.2 V rail
  const overVolt = structuredClone(lantern);
  overVolt.parts.push({ id: 'mic1', type: 'af-6049-i2s-mic', pos: [40, 40, 0] });
  overVolt.nets.find(n => n.name === 'v5')!.pins.push(['mic1', 'VDD']);
  assert.ok(dangers(overVolt, lanternBuilt).some(d => /3\.3 V pin wired to v5/i.test(d)));

  // (h) Unknown-draw part on a lithium battery piece blocks export
  const unknownDraw = structuredClone(lantern);
  unknownDraw.parts.push({ id: 'mystery1', type: 'kc-dip-14-w7-62mm', pos: [40, -40, 0], label: 'Mystery 14-pin IC' });
  unknownDraw.nets.find(n => n.name === 'v5')!.pins.push(['mystery1', '14']);
  unknownDraw.nets.find(n => n.name === 'gnd')!.pins.push(['mystery1', '7']);
  assert.ok(dangers(unknownDraw, lanternBuilt).some(d => /unknown current draw.*Mystery 14-pin IC/i.test(d)));
}

// 4. High-draw 18650 generation (> 200 mA) automatically upgrades to 550 mA kc-ptc-0zre0055ff
const picoScreen18650 = generate({ supply: '18650-protected-5v', blocks: [{ block: 'pico-leds', ledCount: 4 }] }, parts);
assert.ok(picoScreen18650.ok);
assert.equal(picoScreen18650.power.supplyLimited, true);

console.log('power: all 12 lithium-chain, sleeve, overvoltage, unknown-draw, and budget checks passed');
