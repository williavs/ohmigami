// node test/tackjoint.ts
// Opens the three Tackjoint example projects from test/fixtures/tackjoint/ plus a fully-mapped project,
// proving every connection among mapped parts is kept, every unmapped part is named, nothing is silently replaced,
// and layoutBatch produces a valid 3D sculpture.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { layoutBatch } from '../src/make/layout.ts';
import { buildCatalog, decodePartMesh } from '../src/parts-library.ts';
import { importTackjointProject, isTackjointProject, type TackjointRawProject } from '../src/tackjoint/import.ts';
import type { PartMesh, Parts, SpecNet } from '../src/types.ts';

const ownMetas: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
const libMetas: Parts = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
const catalog = buildCatalog(ownMetas, libMetas);

const meshes: Record<string, PartMesh> = {};
for (const entry of catalog.entries) {
  const file = `public/${entry.source}/${entry.meshFile}`;
  if (!fs.existsSync(file)) continue;
  const raw = fs.readFileSync(file);
  const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
  meshes[entry.id] = decodePartMesh(ab, entry.meta);
}

const FIXTURES = [
  'weather-clock.perfboard.json',
  'message-marquee.perfboard.json',
  'pocket-arcade.perfboard.json',
];

for (const file of FIXTURES) {
  const raw = JSON.parse(fs.readFileSync(`test/fixtures/tackjoint/${file}`, 'utf8')) as TackjointRawProject;
  assert.equal(isTackjointProject(raw), true, `${file}: must be recognized as a Tackjoint project`);

  const result = importTackjointProject(raw, catalog);
  assert.ok(result.ok, `${file}: expected mapped parts`);

  const expectedMappedIds: string[] = [];
  const expectedUnmappedIds: string[] = [];
  for (const [id, part] of Object.entries(raw.parts)) {
    if (part.source && catalog.byId[part.source]) expectedMappedIds.push(id);
    else expectedUnmappedIds.push(id);
  }

  // 1. Exact mapped set: no unmapped part replaced silently!
  assert.deepEqual(
    result.mappedPartIds.sort(),
    expectedMappedIds.sort(),
    `${file}: mapped parts must match shelf ids with zero silent replacements`,
  );
  for (const sp of result.spec.parts) {
    assert.equal(sp.type, raw.parts[sp.id].source, `${file}: ${sp.id} type must equal exact shelf source`);
  }

  // 2. Every unmapped part is named in unmappedParts AND in the plain-English unmappedSentence!
  assert.equal(result.unmappedParts.length, expectedUnmappedIds.length, `${file}: unmapped count`);
  for (const unmappedId of expectedUnmappedIds) {
    const label = raw.parts[unmappedId].label ?? unmappedId;
    assert.ok(
      result.unmappedSentence.includes(label) && result.unmappedSentence.includes(unmappedId),
      `${file}: unmappedSentence must name "${label}" (${unmappedId}), got: ${result.unmappedSentence}`,
    );
  }

  // 3. Every connection among mapped parts (>= 2 mapped pins on a net) is kept verbatim!
  const mappedSet = new Set(expectedMappedIds);
  for (const [netName, refs] of Object.entries(raw.nets)) {
    const mappedRefs = refs
      .map(ref => {
        const dot = ref.indexOf('.');
        return [ref.slice(0, dot), ref.slice(dot + 1)] as [string, string];
      })
      .filter(([pid, pin]) => mappedSet.has(pid) && catalog.byId[raw.parts[pid].source!]?.meta.pins.some(([n]) => n === pin));

    const outNet: SpecNet | undefined = result.spec.nets.find(candidate => candidate.name === netName);
    if (mappedRefs.length >= 2) {
      assert.ok(outNet, `${file}: net "${netName}" with ${mappedRefs.length} mapped pins must be kept`);
      assert.deepEqual(outNet.pins, mappedRefs, `${file}: net "${netName}" pins must match`);
    } else {
      assert.equal(outNet, undefined, `${file}: single-pin net "${netName}" should not produce an open-net stub`);
    }
  }

  // 4. Verify layoutBatch lays out the imported sculpture cleanly like "Make your own" does!
  const batch = layoutBatch(result.spec, catalog.metas, meshes, { baseSeed: 1, count: 1, budgetMs: 1200 });
  assert.equal(batch.best.faults, 0, `${file}: laid-out Tackjoint import had ${batch.best.faults} faults`);
  assert.equal(batch.best.dangers, 0, `${file}: laid-out Tackjoint import had dangers`);
  console.log(
    `${file.padEnd(32)} mapped=${result.mappedPartIds.length} unmapped=${result.unmappedParts.length} nets=${result.spec.nets.length} -> 0 faults`,
  );
}

// 5. Refuse a project whose parts have 0 matching 3D models, naming them clearly
const noneMapped = importTackjointProject(
  { format: 'perfboard-project', name: 'Unknown box', parts: { x1: { label: 'Mystery chip', source: 'pw-mystery' } }, nets: {} },
  catalog,
);
assert.equal(noneMapped.ok, false);
if (!noneMapped.ok) {
  assert.match(noneMapped.error, /Mystery chip/);
}

console.log('tackjoint: all passed');
