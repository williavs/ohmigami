// node test/page-parts.ts: every ready piece builds with 0 faults using ONLY the parts the page loads.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { kineticMountedPartTypes, pickCircuitAssets } from '../src/build-transfer.ts';
import { dangers } from '../src/checks/danger.ts';
import { build } from '../src/engine/index.ts';
import { buildCatalog, decodePartMesh } from '../src/parts-library.ts';
import { placeParts } from '../src/guide/design.ts';
import type { PartMesh, Parts, Spec } from '../src/types.ts';

const catalog = buildCatalog(
  JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8')),
  JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8')),
);
const allMeshes: Record<string, PartMesh> = {};
function decodeAll() {
  for (const entry of catalog.entries) {
    if (allMeshes[entry.id]) continue;
    const raw = fs.readFileSync(`public/${entry.source}/${entry.meshFile}`);
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
    allMeshes[entry.id] = decodePartMesh(ab, entry.meta);
  }
}
decodeAll();

const ready: { name: string }[] = JSON.parse(fs.readFileSync('public/ready/index.json', 'utf8'));
assert.ok(ready.length >= 21, `expected 21 ready pieces, got ${ready.length}`);
for (const { name } of ready) {
  const raw: Spec = JSON.parse(fs.readFileSync(`public/ready/${name}.json`, 'utf8'));
  const spec = placeParts(raw, catalog.metas, allMeshes);
  const loaded = pickCircuitAssets(spec, catalog.metas, allMeshes);
  const built = build(spec, loaded.parts, { meshes: loaded.meshes, mode: 'full', arrange: false });
  const unknown = built.faults.filter(f => f.kind === 'unknown');
  assert.deepEqual(unknown.map(f => f.text), [], `${name}: faults with only the parts the page loads`);
  if (raw.kinetic) {
    assert.deepEqual(
      built.faults.map(f => f.text),
      [],
      `${name}: faults with only the parts the page loads (mounts: ${kineticMountedPartTypes(spec).join(', ')})`,
    );
  }
  assert.deepEqual(dangers(spec, built), [], `${name}: dangers`);
}
console.log(`page-parts: all ${ready.length} ready pieces build clean with only the parts the page loads`);
