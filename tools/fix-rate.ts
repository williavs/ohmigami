// How often does Fix it clear a badly tangled circuit? node tools/fix-rate.ts [spec name] [tangles] [seconds each]
import fs from 'node:fs';
import { searchFix } from '../src/fix.ts';
import type { PartMesh, Parts, Spec } from '../src/types.ts';

const [name = '555-blink-3d', tangles = '4', seconds = '12'] = process.argv.slice(2);
const parts: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8')), circuit: Spec = JSON.parse(fs.readFileSync(fs.existsSync(`public/ready/${name}.json`) ? `public/ready/${name}.json` : `test/circuits/${name}.json`, 'utf8'));
const meshes = Object.fromEntries([...new Set(circuit.parts.map(part => part.type))].map((type): [string, PartMesh] => {
  const { verts, tris } = parts[type], file = fs.readFileSync(`public/parts/${type}.bin`), data = file.buffer.slice(file.byteOffset, file.byteOffset + file.length) as ArrayBuffer;
  return [type, { pos: new Float32Array(data, 0, verts * 3), idx: new Uint32Array(data, verts * 12, tris * 3), rgb: new Uint8Array(data, verts * 12 + tris * 12, verts * 3) }];
}));
let seed = 11, cleared = 0;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647, lines: string[] = [];
for (let i = 0; i < Number(tangles); i++) {
  const tangled = { ...circuit, parts: circuit.parts.map(part => ({ ...part, pos: [part.pos![0] * 0.5 + (random() - 0.5) * 24, part.pos![1] * 0.5 + (random() - 0.5) * 24, part.pos![2]] })) } as Spec;
  const search = searchFix(tangled, parts, meshes, Number(seconds) * 1000), began = performance.now();
  let step = search.next(); while (!step.done) step = search.next();
  if (!step.value.faultsAfter) cleared++;
  lines.push(`${step.value.faultsBefore}->${step.value.faultsAfter} (${step.value.tries} tries, ${((performance.now() - began) / 1000).toFixed(0)} s)`);
}
console.log(name, `${cleared} of ${tangles} cleared:`, lines.join(', '));
