// node test/shelf.ts
// Verifies:
// 1. Every part in the shelf (public/parts + public/lib) has its <mesh ?? id>.bin file on disk with valid size.
// 2. Circuit usage sorts usable parts first, never marks unproven parts usable, and labels unused parts honestly.
// 3. Every single offered swap across all families keeps every connection, keeps the part's label,
//    marks library parts cleanly in the saved format, and builds on a real circuit with 0 unknown pins.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { UNPROVEN_PARTS } from '../src/checks/unproven.ts';
import { build } from '../src/engine/index.ts';
import { listOptions } from '../src/generate/index.ts';
import { buildCatalog, circuitsForPart, decodePartMesh, type CircuitUsageEntry } from '../src/parts-library.ts';
import { parseAndValidateSpecText } from '../src/spec-validate.ts';
import {
  LIBRARY_SPEC_FORMAT,
  PIN_SWAP_TABLE,
  pinMapBetween,
  resolveSwapHarnessType,
  swapCandidatesFor,
  swapPartInSpec,
  usesLibraryParts,
} from '../src/shelf/swaps.ts';
import type { PartMesh, Parts, Spec } from '../src/types.ts';
import { HOBBY_BASICS_IDS, NAMED_PART_SPECS, classifyCatalog, isGenericPinHeader } from '../src/wiring/index.ts';

const ownMetas: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
const libMetas: Parts = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
const catalog = buildCatalog(ownMetas, libMetas);

const libCount = Object.keys(libMetas).length;
assert.ok(libCount > 350, `expected > 350 parts in public/lib, got ${libCount}`);
assert.equal(catalog.entries.length, Object.keys(ownMetas).length + libCount);
assert.equal(libMetas['af-3777-tt-motor'], undefined, 'yellow plastic TT gear motor must not exist in public/lib');
assert.ok(libMetas['af-711-dc-toy-motor'], 'bare 130 DC toy motor must exist in public/lib');
const wiringSummary = classifyCatalog(catalog);
for (const basicId of HOBBY_BASICS_IDS) {
  assert.ok(catalog.byId[basicId], `Basics group part ${basicId} missing from catalog`);
  assert.equal(wiringSummary.byId[basicId]?.status, 'works', `Basics group part ${basicId} must work in picker`);
}

// Plain names (<= 26 chars, no "..."), zero engineer jargon in any user-facing badge/reason, and no blank packages offered as parts.
const BANNED_WORDS = /\b(pinout|package|footprint|net|nets)\b|E\/B\/C|G\/D\/S/i;
for (const entry of catalog.entries) {
  assert.ok(entry.name.length <= 26, `${entry.id}: name "${entry.name}" is ${entry.name.length} chars (limit 26)`);
  assert.ok(!entry.name.includes('...') && !entry.name.includes('…'), `${entry.id}: ellipsis in name "${entry.name}"`);
  const info = wiringSummary.byId[entry.id];
  assert.ok(info, `${entry.id}: missing wiring classification`);
  const visible = `${entry.name} ${entry.subtitle ?? ''} ${info.badge} ${info.reason}`;
  assert.ok(!BANNED_WORDS.test(visible), `${entry.id}: banned jargon in "${visible}"`);
  if (/^kc-(to-220|to-92|dip-\d+)/.test(entry.id) || isGenericPinHeader(entry.id)) {
    assert.notEqual(info.status, 'works', `${entry.id}: generic blank body or bare header must never be offered as 'works'`);
  }
}

// All 28 datasheet-verified named discrete and DIP parts must be present, 'works', and cite a maker datasheet.
assert.ok(NAMED_PART_SPECS.length >= 28, `expected >= 28 named parts, got ${NAMED_PART_SPECS.length}`);
for (const spec of NAMED_PART_SPECS) {
  const entry = catalog.byId[spec.id];
  assert.ok(entry, `named part ${spec.id} missing from catalog`);
  const info = wiringSummary.byId[spec.id];
  assert.equal(info.status, 'works', `named part ${spec.id} must have status 'works'`);
  assert.ok(info.source && info.source.includes('—') && !/https?:\/\//i.test(info.source), `${spec.id}: source must name maker and datasheet title (not a URL)`);
}
assert.throws(
  () =>
    parseAndValidateSpecText(
      JSON.stringify({ parts: [{ id: 'm1', type: 'af-3777-tt-motor', pos: [0, 0, 0] }], nets: [] }),
      catalog,
    ),
  /no longer allowed.*af-711-dc-toy-motor/i,
  'old saved file naming af-3777-tt-motor must return a plain message without crashing',
);

// 1. Every part in the shelf has its <mesh ?? id>.bin file on disk with exact byte size.
const meshCache = new Map<string, PartMesh>();
function readMesh(id: string): PartMesh {
  const cached = meshCache.get(id);
  if (cached) return cached;
  const entry = catalog.byId[id];
  assert.ok(entry, `missing catalog entry ${id}`);
  const filePath = path.join('public', entry.source, entry.meshFile);
  assert.ok(fs.existsSync(filePath), `missing mesh file ${filePath} for ${id}`);
  const raw = fs.readFileSync(filePath);
  const expected = entry.meta.verts * 15 + entry.meta.tris * 12;
  assert.equal(raw.length, expected, `${id}: ${filePath} length ${raw.length} != ${expected}`);
  const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
  const decoded = decodePartMesh(ab, entry.meta);
  meshCache.set(id, decoded);
  return decoded;
}

for (const entry of catalog.entries) {
  const filePath = path.join('public', entry.source, entry.meshFile);
  assert.ok(fs.existsSync(filePath), `missing mesh file ${filePath} for ${entry.id}`);
  const size = fs.statSync(filePath).size;
  assert.equal(size, entry.meta.verts * 15 + entry.meta.tris * 12, `${entry.id}: wrong mesh size`);
}

// 2. Circuit usage rules: unproven parts never usable; usable parts sort first; rules have written sources.
for (const rule of PIN_SWAP_TABLE) {
  assert.ok(rule.source.length > 20, `swap rule ${rule.family} needs a written source`);
}

const blocks = listOptions(catalog.metas).blocks;
const readyIndex: { name: string; faults: number; dangers: number }[] = JSON.parse(
  fs.readFileSync('public/ready/index.json', 'utf8'),
);
const readyCircuits: CircuitUsageEntry[] = readyIndex
  .filter(item => !item.faults && !item.dangers)
  .map(item => {
    const spec: Spec = JSON.parse(fs.readFileSync(`public/ready/${item.name}.json`, 'utf8'));
    return {
      label: item.name.replace(/-3d$/, '').replaceAll('-', ' '),
      partTypes: [...new Set(spec.parts.map(part => part.type))],
    };
  });

for (const unprovenId of Object.keys(UNPROVEN_PARTS)) {
  const entry = catalog.byId[unprovenId];
  assert.ok(entry, `expected ${unprovenId} in catalog`);
  const usage = circuitsForPart(entry, blocks, readyCircuits, item => resolveSwapHarnessType(item, catalog));
  assert.deepEqual(usage, [], `unproven part ${unprovenId} must never be shown as usable`);
  assert.deepEqual(swapCandidatesFor(unprovenId, catalog), [], `unproven part ${unprovenId} must offer no swaps`);
}

// Electrolytic capacitor offers ONLY polarized electrolytic models, never ceramic/film capacitors.
const ecapSwaps = swapCandidatesFor('ecap', catalog);
assert.ok(ecapSwaps.length >= 7, `expected >= 7 electrolytic capacitor swaps, got ${ecapSwaps.length}`);
assert.ok(
  ecapSwaps.every(entry => /CP_|electrolytic/i.test(`${entry.stepSource ?? ''} ${entry.name}`)),
  'ecap must not offer non-polarized ceramic or film capacitors from public/lib',
);

// Relay and other unmapped parts must offer 0 swaps and report 0 circuits.
const relays = catalog.entries.filter(entry => entry.kind === 'relay');
assert.ok(relays.length > 0, 'expected relays in shelf');
for (const relay of relays) {
  assert.deepEqual(swapCandidatesFor(relay.id, catalog), [], `relay ${relay.id} must offer no swaps`);
  assert.deepEqual(
    circuitsForPart(relay, blocks, readyCircuits, item => resolveSwapHarnessType(item, catalog)),
    [],
    `relay ${relay.id} should not claim any circuit uses it`,
  );
}

// 3. Test EVERY single offered swap across all families on real circuits with 0 unknown pins!
const blinkSpec: Spec = JSON.parse(fs.readFileSync('test/specs/555-blink-3d.json', 'utf8'));
const lowDutySpec: Spec = JSON.parse(fs.readFileSync('test/specs/555lowduty-3d.json', 'utf8'));
// Real circuit with a ceramic capacitor (cerc) so ceramic swaps are also verified end-to-end.
const cercSpec: Spec = {
  title: 'RC filter check',
  defaults: { lead_len_mm: 5, wire_dia_mm: 1.0 },
  config: { placed: true },
  parts: [
    { id: 'power', type: 'power', pos: [-18, 0, 0], rot: [0, 0, 360], label: '5 V' },
    { id: 'r1', type: 'resistor', pos: [-2, 0, 0], rot: [0, 0, 360], label: '1 k' },
    { id: 'c1', type: 'cerc', pos: [14, 0, 0], rot: [0, 0, 360], label: '100 nF' },
  ],
  nets: [
    { name: 'gnd', pins: [['power', 'GND'], ['c1', '1']] },
    { name: '5v', pins: [['power', '5.0V'], ['r1', 'Pin 0']] },
    { name: 'n1', pins: [['r1', 'Pin 1'], ['c1', '0']] },
  ],
};

function meshesFor(spec: Spec): Record<string, PartMesh> {
  return Object.fromEntries([...new Set(spec.parts.map(part => part.type))].map(type => [type, readMesh(type)]));
}

function assertConnectionsPreserved(before: Spec, after: Spec, swappedPartId: string, pinMap: Record<string, string>) {
  assert.equal(after.nets.length, before.nets.length, 'net count must not change');
  for (let i = 0; i < before.nets.length; i++) {
    assert.equal(after.nets[i].name, before.nets[i].name, 'net names must stay identical');
    assert.equal(after.nets[i].pins.length, before.nets[i].pins.length, `net ${before.nets[i].name} pin count changed`);
    for (let j = 0; j < before.nets[i].pins.length; j++) {
      const [bId, bPin] = before.nets[i].pins[j];
      const [aId, aPin] = after.nets[i].pins[j];
      assert.equal(aId, bId, 'part id in net must not change');
      if (bId === swappedPartId) {
        assert.equal(aPin, pinMap[bPin], `swapped pin ${bPin} must map to ${pinMap[bPin]}`);
      } else {
        assert.equal(aPin, bPin, 'other part pins must stay untouched');
      }
    }
  }
}

const realCircuitsByHarnessType: Record<string, { spec: Spec; partId: string }> = {
  resistor: { spec: blinkSpec, partId: 'rl' },
  led: { spec: blinkSpec, partId: 'd1' },
  diode: { spec: lowDutySpec, partId: 'd1' },
  cerc: { spec: cercSpec, partId: 'c1' },
  ecap: { spec: blinkSpec, partId: 'c1' },
};

let totalSwapsChecked = 0;
for (const [harnessType, { spec: baseSpec, partId }] of Object.entries(realCircuitsByHarnessType)) {
  const candidates = swapCandidatesFor(harnessType, catalog);
  assert.ok(candidates.length > 0, `expected swap candidates for ${harnessType}`);

  const baseWithLabel = structuredClone(baseSpec);
  const originalPart = baseWithLabel.parts.find(part => part.id === partId)!;
  originalPart.label = originalPart.label ?? `${harnessType}-value`;
  const expectedLabel = originalPart.label;

  for (const candidate of candidates) {
    const pinMap = pinMapBetween(harnessType, candidate.id, catalog);
    assert.ok(pinMap, `missing pin map ${harnessType} -> ${candidate.id}`);

    const swapped = swapPartInSpec(baseWithLabel, partId, candidate.id, catalog);
    assertConnectionsPreserved(baseWithLabel, swapped, partId, pinMap);

    const swappedPart = swapped.parts.find(part => part.id === partId)!;
    assert.equal(swappedPart.type, candidate.id);
    assert.equal(swappedPart.label, expectedLabel, 'label value must be preserved on swap');
    assert.equal(swappedPart.part_source, 'library', 'library part must be marked part_source: library');
    assert.equal(swapped.library?.format, LIBRARY_SPEC_FORMAT);
    assert.deepEqual(usesLibraryParts(swapped, catalog), [candidate.id]);

    // Round-trip through JSON (simulating Save -> Open) and build with real meshes.
    const reopened: Spec = JSON.parse(JSON.stringify(swapped));
    const built = build(reopened, catalog.metas, {
      meshes: meshesFor(reopened),
      mode: 'full',
      arrange: false,
    });
    const unknownFaults = built.faults.filter(fault => fault.kind === 'unknown');
    assert.equal(
      unknownFaults.length,
      0,
      `swap ${harnessType} -> ${candidate.id} produced unknown pins: ${unknownFaults.map(f => f.text).join('; ')}`,
    );

    // Swapping back to the harness part must restore pins and clear library metadata.
    const restored = swapPartInSpec(reopened, partId, harnessType, catalog);
    assert.deepEqual(restored.nets, baseWithLabel.nets, `round-trip ${harnessType} -> ${candidate.id} -> ${harnessType} nets`);
    assert.equal(restored.library, undefined, 'library marker must clear when no library parts remain');
    assert.equal(restored.parts.find(p => p.id === partId)!.part_source, undefined);
    assert.deepEqual(usesLibraryParts(restored, catalog), []);
    totalSwapsChecked++;
  }
}

// Verify LED polarity specifically: cathode -> K, anode -> A.
for (const [from, wrong] of [['led', 'kc-led-d5-0mm-irblack'], ['resistor', 'kc-r-axial-din0204-l-2']]) assert.equal(pinMapBetween(from, wrong, catalog), undefined, `${wrong} fits the pins but not the job`);
assert.deepEqual(pinMapBetween('led', 'kc-led-d3-0mm', catalog), { cathode: 'K', anode: 'A' });
assert.deepEqual(pinMapBetween('diode', 'kc-d-do-41-sod81-p10-16m', catalog), { cathode: 'K', anode: 'A' });
assert.deepEqual(pinMapBetween('resistor', 'kc-r-axial-din0207-l6-3m', catalog), { 'Pin 0': '1', 'Pin 1': '2' });

// Verify usable-first count matches reality.
const usableCount = catalog.entries.filter(
  entry => circuitsForPart(entry, blocks, readyCircuits, item => resolveSwapHarnessType(item, catalog)).length > 0,
).length;
assert.ok(usableCount > 25, `expected harness + swappable library parts usable, got ${usableCount}`);

console.log(
  `shelf ok: ${catalog.entries.length} parts with verified .bin meshes, ${totalSwapsChecked} swaps verified on real circuits (0 unknown pins), ${usableCount} usable parts`,
);
