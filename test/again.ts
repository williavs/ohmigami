// node test/again.ts [n/m]: a second full build that starts from the first one (what the page does when a style is picked
// again or a part is put back) is as good as the first: no new fault, every net still joined.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build } from '../src/engine/index.ts';
import { decodeMesh, placeParts } from '../src/guide/design.ts';
import type { PartMesh, Parts, Spec } from '../src/types.ts';

const own: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
const lib: Parts = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
const parts: Parts = { ...own, ...lib };
const meshes: Record<string, PartMesh> = {};
const load = (type: string) => {
  if (meshes[type] || !parts[type]) return;
  const file = `public/${own[type] && !lib[type] ? 'parts' : 'lib'}/${parts[type].mesh ?? type}.bin`;
  const raw = fs.readFileSync(fs.existsSync(file) ? file : file.replace('/lib/', '/parts/'));
  meshes[type] = decodeMesh(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer, parts[type]);
};

const [shard, shards] = (process.argv[2] ?? '1/1').split('/').map(Number);
const failures: string[] = [];
let runs = 0;
const files = fs.readdirSync('public/ready').filter(file => file.endsWith('-3d.json')).filter((_, index) => index % shards === shard - 1);
for (const file of files) {
  const spec: Spec = JSON.parse(fs.readFileSync(`public/ready/${file}`, 'utf8'));
  for (const part of spec.parts) load(part.type);
  for (const style of ['minimal', 'arcs']) {
    const placed = placeParts({ ...spec, config: { ...spec.config, style } }, parts, meshes);
    const options = { meshes, mode: 'full', arrange: false } as const;
    let prev = build(placed, parts, options);
    const first = prev.faults.length;
    for (const round of [2, 3]) {
      const next = build(placed, parts, { ...options, prev });
      runs++;
      if (next.faults.length > first) failures.push(`${file} ${style}, build ${round}: ${next.faults.map(fault => fault.text).join(' | ')}`);
      prev = next;
    }
  }
}
for (const failure of failures) console.log(`  ${failure}`);
assert.equal(failures.length, 0, `again (${shard}/${shards}): ${failures.length} of ${runs} rebuilds are worse than the first build`);
console.log(`again (${shard}/${shards}): ${runs} rebuilds as clean as the first build`);
