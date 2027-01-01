import fs from 'node:fs';
import path from 'node:path';
import type { Built, PartMesh, Parts, Spec, V3 } from '../src/types.ts';
import { build } from '../src/engine/index.ts';
import { dist3 } from '../src/engine/math.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const PARTS_DIR = path.join(ROOT, 'public', 'parts');
const SPECS_DIR = path.join(ROOT, 'test', 'specs');

function loadParts(): { parts: Parts; meshes: Record<string, PartMesh> } {
  const parts: Parts = JSON.parse(fs.readFileSync(path.join(PARTS_DIR, 'index.json'), 'utf8'));
  const meshes: Record<string, PartMesh> = {};
  for (const [typeName, meta] of Object.entries(parts)) {
    const raw = fs.readFileSync(path.join(PARTS_DIR, `${typeName}.bin`));
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const posBytes = meta.verts * 3 * 4;
    const idxBytes = meta.tris * 3 * 4;
    meshes[typeName] = {
      pos: new Float32Array(ab, 0, meta.verts * 3),
      idx: new Uint32Array(ab, posBytes, meta.tris * 3),
      rgb: new Uint8Array(ab, posBytes + idxBytes, meta.verts * 3),
    };
  }
  return { parts, meshes };
}

function samplePoly(poly: V3[], step = 0.5): V3[] {
  const out: V3[] = [];
  for (let i = 0; i < poly.length - 1; i++) {
    const a = poly[i], b = poly[i + 1];
    const len = dist3(a, b);
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    }
  }
  return out;
}

/** Arc-length sampled symmetric Hausdorff distance between two builds' nets. */
function maxWireJump(prev: Built, next: Built): { maxDist: number; net: string } {
  let maxDist = 0;
  let worstNet = '';
  const prevByName = new Map(prev.nets.map(n => [n.name, n]));
  for (const nn of next.nets) {
    const pn = prevByName.get(nn.name);
    if (!pn) continue;
    const prevPts: V3[] = pn.paths.flatMap(p => samplePoly(p, 1.0));
    const nextPts: V3[] = nn.paths.flatMap(p => samplePoly(p, 1.0));
    for (const p of nextPts) {
      let best = Infinity;
      for (const q of prevPts) {
        const d = dist3(p, q);
        if (d < best) best = d;
      }
      if (best > maxDist) { maxDist = best; worstNet = nn.name; }
    }
    for (const p of prevPts) {
      let best = Infinity;
      for (const q of nextPts) {
        const d = dist3(p, q);
        if (d < best) best = d;
      }
      if (best > maxDist) { maxDist = best; worstNet = nn.name; }
    }
  }
  return { maxDist, net: worstNet };
}

function main(): void {
  const { parts, meshes } = loadParts();

  console.log('=== EXTRA FAULTS ON 14 STARTING LAYOUTS ===');
  let specsWithShort = 0;
  let specsWithConnThrough = 0;
  let totalShort = 0;
  let totalConnThrough = 0;

  for (const sf of fs.readdirSync(SPECS_DIR).filter(f => f.endsWith('.json')).sort()) {
    const spec: Spec = JSON.parse(fs.readFileSync(path.join(SPECS_DIR, sf), 'utf8'));
    const built = build(spec, parts, { meshes, mode: 'full', arrange: true });
    const shorts = built.faults.filter(f => f.extra && f.kind === 'short');
    const connThru = built.faults.filter(f => f.extra && f.kind === 'through');
    if (shorts.length > 0) specsWithShort++;
    if (connThru.length > 0) specsWithConnThrough++;
    totalShort += shorts.length;
    totalConnThrough += connThru.length;
    console.log(
      `  ${sf.replace('.json', '').padEnd(24)} short=${String(shorts.length).padStart(2)}  conn_through=${String(connThru.length).padStart(2)}` +
        (shorts.length + connThru.length > 0
          ? '  | ' + [...shorts, ...connThru].slice(0, 3).map(f => `[${f.kind}] ${f.text}`).join('; ')
          : ''),
    );
  }
  console.log(`SUMMARY: short in ${specsWithShort}/14 specs (${totalShort} faults); conn_through in ${specsWithConnThrough}/14 specs (${totalConnThrough} faults)\n`);

  console.log('=== CALM DRAG TEST: 555-blink-3d, drag u1 by +40mm in 0.5mm steps ===');
  const blinkSpec: Spec = JSON.parse(fs.readFileSync(path.join(SPECS_DIR, '555-blink-3d.json'), 'utf8'));
  const u1Idx = blinkSpec.parts.findIndex(p => p.id === 'u1');
  if (u1Idx === -1) throw new Error('u1 not found');

  const runDrag = (usePrev: boolean, axis: 0 | 1) => {
    let prev: Built | undefined;
    let jumps = 0;
    const jumpSteps: string[] = [];
    const times: number[] = [];
    for (let step = 0; step <= 80; step++) {
      const s: Spec = structuredClone(blinkSpec);
      s.parts[u1Idx].pos[axis] += step * 0.5;
      const cur = build(s, parts, {
        meshes,
        mode: 'fast',
        arrange: false,
        prev: usePrev ? prev : undefined,
      });
      times.push(cur.ms);
      if (prev) {
        const j = maxWireJump(prev, cur);
        if (j.maxDist > 5.0) {
          jumps++;
          jumpSteps.push(`step ${step} (${(step * 0.5).toFixed(1)}mm): ${j.net} ${j.maxDist.toFixed(1)}mm`);
        }
      }
      prev = cur;
    }
    const sorted = [...times].sort((a, b) => a - b);
    const med = sorted[sorted.length >> 1];
    const max = Math.max(...times);
    console.log(
      `  axis=${axis === 0 ? 'X' : 'Y'} usePrev=${String(usePrev).padEnd(5)} jumps(>5mm)=${String(jumps).padStart(2)}/80  ` +
        `time: median=${med.toFixed(2)}ms max=${max.toFixed(2)}ms` +
        (jumpSteps.length > 0 ? `\n    ${jumpSteps.slice(0, 6).join(', ')}` : ''),
    );
  };

  runDrag(false, 0);
  runDrag(true, 0);
  runDrag(false, 1);
  runDrag(true, 1);
}

main();
