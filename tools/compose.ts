// CLI layout composer: arranges default circuits with src/compose.ts and writes public/layouts/<name>.<style>.json.
// Usage: node tools/compose.ts [seconds-per-circuit] [filter...]
import fs from 'node:fs';
import { composeLayout } from '../src/compose.ts';
import { physicalPieces } from '../src/guide/pieces.ts';
import type { PartMesh, Parts, RouterStyle, Spec } from '../src/types.ts';

const args = process.argv.slice(2);
const firstNum = args.length > 0 && /^\d+(\.\d+)?$/.test(args[0]) ? Number(args[0]) : undefined;
const secondsEach = firstNum ?? 12;
const filters = firstNum !== undefined ? args.slice(1) : args;
const style: RouterStyle = 'minimal';

const parts: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
const meshes = Object.fromEntries(
  Object.entries(parts).map(([type, { verts, tris }]): [string, PartMesh] => {
    const file = fs.readFileSync(`public/parts/${type}.bin`);
    const data = file.buffer.slice(file.byteOffset, file.byteOffset + file.length) as ArrayBuffer;
    return [
      type,
      {
        pos: new Float32Array(data, 0, verts * 3),
        idx: new Uint32Array(data, verts * 12, tris * 3),
        rgb: new Uint8Array(data, verts * 12 + tris * 12, verts * 3),
      },
    ];
  }),
);

fs.mkdirSync('public/layouts', { recursive: true });
const specFiles = fs
  .readdirSync('test/specs')
  .filter(f => f.endsWith('.json') && (filters.length === 0 || filters.some(q => f.includes(q))))
  .sort();

console.log(
  'circuit'.padEnd(20) +
  'wireMm'.padStart(12) +
  'bends'.padStart(10) +
  'pieces'.padStart(10) +
  'weak'.padStart(8) +
  '  status',
);

for (const file of specFiles) {
  const name = file.replace('-3d.json', '');
  const spec: Spec = JSON.parse(fs.readFileSync(`test/specs/${file}`, 'utf8'));
  const res = composeLayout(spec, parts, { meshes, style, milliseconds: secondsEach * 1000 });
  const piecesAfter = physicalPieces(res.spec, res.built, parts).length;

  const outPath = `public/layouts/${name}.${style}.json`;
  if (res.accepted) {
    const poses = res.spec.parts.map(({ id, pos, rot }) => ({ id, pos, rot }));
    fs.writeFileSync(outPath, JSON.stringify(poses));
  } else if (fs.existsSync(outPath)) {
    fs.unlinkSync(outPath);
  }

  const status = res.accepted
    ? 'accepted'
    : `kept (${res.before.faults}f ${res.before.dangers}d)`;
  console.log(
    name.padEnd(20) +
    `${res.before.wireMm.toFixed(0)}->${res.after.wireMm.toFixed(0)}`.padStart(12) +
    `${res.before.bends}->${res.after.bends}`.padStart(10) +
    `${piecesAfter}`.padStart(10) +
    `${res.before.weak}->${res.after.weak}`.padStart(8) +
    '  ' + status,
  );
}
