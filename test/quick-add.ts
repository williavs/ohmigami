// node test/quick-add.ts
// Verifies the Quick-Add Picker data model:
// 1. All 439 ready-to-wire parts live inside families across the 9 kinds (zero orphans, zero model-only leaks).
// 2. The 16 Usual hobby-basics tiles have short plain names (never "..."), order by last use, and wire on 1 tap.
// 3. Synonym search ("pot", "knob", "dial" -> Knob; "bc547", "9v", "ldr", "speaker", "eink", "555").
// 4. Every offered part is reachable within <= 3 taps + 3 letters with no vertical scroll over one screen.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildCatalog } from '../src/parts-library.ts';
import {
  PICKER_KINDS,
  RESISTOR_VALUE_CHIPS,
  buildPartFamilies,
  buildPartSearchIndex,
  findFamilyForPart,
  orderUsualFamilies,
  searchPickerTiles,
} from '../src/make/families.ts';
import type { Parts } from '../src/types.ts';
import { classifyCatalog, planCircuit } from '../src/wiring/index.ts';

const ownMetas: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
const libMetas: Parts = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
const catalog = buildCatalog(ownMetas, libMetas);
const summary = classifyCatalog(catalog);

const families = buildPartFamilies(catalog, summary);
const partIndex = buildPartSearchIndex(families, catalog, summary);

// 1. Exact 9 kinds in order, every kind has <= 12 families (fits on one screen, no vertical scroll).
assert.deepEqual(
  PICKER_KINDS.map(k => k.label),
  ['Lights', 'Switches', 'Sound', 'Sensors', 'Brains', 'Power', 'Motors', 'Chips', 'Passive'],
);
for (const kind of PICKER_KINDS) {
  const inKind = families.filter(f => f.kind === kind.id);
  assert.ok(inKind.length >= 3 && inKind.length <= 12, `kind ${kind.label} has ${inKind.length} families (expected 3..12)`);
}

// 2. Every single 'works' part is in exactly one family, and zero non-'works' parts leak in.
const worksEntries = catalog.entries.filter(e => summary.byId[e.id]?.status === 'works');
const seenParts = new Set<string>();
for (const family of families) {
  assert.ok(!family.name.includes('...') && !family.name.includes('…'), `ellipsis in family ${family.name}`);
  assert.ok(family.name.length <= 16, `family name too long: ${family.name}`);
  for (const variant of family.variants) {
    assert.equal(summary.byId[variant.id]?.status, 'works', `non-works part ${variant.id} leaked into ${family.id}`);
    assert.ok(!seenParts.has(variant.id), `duplicate part ${variant.id} across families`);
    seenParts.add(variant.id);
    assert.ok(!variant.label.includes('...') && !variant.label.includes('…'), `ellipsis in variant ${variant.label}`);
  }
}
assert.equal(seenParts.size, worksEntries.length, `all ${worksEntries.length} works parts must be mapped`);

// 3. Usual 16 basics: present, short names, recent-use ordering works, and every one wires standalone on 1 tap.
const usualDefault = orderUsualFamilies(families, []);
assert.equal(usualDefault.length, 16, `expected 16 usual families, got ${usualDefault.length}`);
assert.equal(usualDefault[0].id, 'led', 'LED must be first by default');
assert.ok(usualDefault.some(f => f.id === 'light-stick'), 'Light stick must be included in Usual');
assert.ok(usualDefault.every(f => f.name.length <= 14), 'every usual tile name must fit cleanly without clipping');

const reordered = orderUsualFamilies(families, ['motor', 'battery']);
assert.equal(reordered[0].id, 'motor', 'most recently used family must sort first');
assert.equal(reordered[1].id, 'battery', 'second most recently used family must sort second');

const resistorFamily = families.find(f => f.id === 'resistor')!;
assert.deepEqual(resistorFamily.resistorValues, RESISTOR_VALUE_CHIPS);
assert.equal(findFamilyForPart(families, 'kc-led-d5-0mm-green')?.id, 'led');
assert.equal(findFamilyForPart(families, 'kc-bc547')?.id, 'transistor');

for (const family of usualDefault) {
  const planned = planCircuit([{ type: family.defaultId, count: 1 }], catalog.metas, { autoAddBoard: true });
  assert.equal(planned.ok, true, `usual tile ${family.name} (${family.defaultId}) must wire on 1 tap: ${planned.ok ? '' : planned.error}`);
}

// 4. Synonym search: "pot", "knob", "dial" all find Knob #1; specific queries find the exact part.
for (const q of ['pot', 'knob', 'dial']) {
  const hits = searchPickerTiles(families, partIndex, q, 6);
  assert.ok(hits.length > 0, `search "${q}" returned 0 results`);
  assert.equal(hits[0].familyId, 'knob', `search "${q}" should return Knob first, got ${hits[0].label}`);
}
assert.equal(searchPickerTiles(families, partIndex, 'led', 4)[0]?.familyId, 'led');
assert.equal(searchPickerTiles(families, partIndex, '555', 4)[0]?.familyId, 'ne555');
assert.equal(searchPickerTiles(families, partIndex, 'ldr', 4)[0]?.familyId, 'light-sensor');
assert.equal(searchPickerTiles(families, partIndex, 'speaker', 4)[0]?.familyId, 'speaker-amp');
assert.equal(searchPickerTiles(families, partIndex, 'bc547', 4)[0]?.partId, 'kc-bc547');
assert.equal(searchPickerTiles(families, partIndex, '9v', 4)[0]?.partId, 'kc-eagle-12bh611-gr');
assert.equal(searchPickerTiles(families, partIndex, 'bme280', 4)[0]?.partId, 'af-2652-bme280');

// 5. Reachability across all 439 offered parts: every part is reachable in <= 3 taps (+ up to 3 letters)
//    either via its family tile (Usual or Kind -> tile -> variant chip) OR via a 3-letter search in the top 12 tiles.
let viaFamily = 0;
let via3Letter = 0;
for (const entry of worksEntries) {
  const family = findFamilyForPart(families, entry.id);
  assert.ok(family, `part ${entry.id} has no family`);
  const variantIdx = family.variants.findIndex(v => v.id === entry.id);
  const inDrawer = family.id === 'led'
    ? variantIdx >= 0 && Boolean(family.variants[variantIdx].colour && family.variants[variantIdx].size)
    : variantIdx >= 0 && variantIdx < 14;
  if (inDrawer) viaFamily++;

  // Also test 3-letter search reachability using a distinctive 3-char token from the part's name/id.
  const tokens = `${entry.name} ${entry.id}`.toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length >= 3);
  let hitInTop12 = false;
  for (const tok of tokens) {
    const q3 = tok.slice(0, 3);
    const hits = searchPickerTiles(families, partIndex, q3, 12);
    if (hits.some(h => h.partId === entry.id || (h.familyId === family.id && inDrawer))) {
      hitInTop12 = true;
      break;
    }
  }
  if (hitInTop12) via3Letter++;
  assert.ok(
    inDrawer || hitInTop12,
    `part ${entry.id} (${entry.name}) not reachable within 3 taps + 3 letters (variantIdx=${variantIdx} in ${family.id})`,
  );
}

console.log(
  `quick-add ok: ${families.length} families across 9 kinds, ${worksEntries.length} works parts mapped, ` +
  `16 usual parts wire on 1 tap, reachability ${viaFamily}/${worksEntries.length} in-drawer & ${via3Letter}/${worksEntries.length} via 3-letter top-12`,
);
