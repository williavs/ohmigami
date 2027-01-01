// node test/fix.ts [spec]: auto fix on every circuit. It must never leave more faults than it found, nor touch the netlist.
import { specFiles } from './circuits.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build } from '../src/engine/index.ts';
import { searchFix } from '../src/fix.ts';
import type { PartMesh, Parts, Spec } from '../src/types.ts';
const parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8')), only = process.argv[2];
const meshes = Object.fromEntries(Object.entries(parts as Parts).filter(([t]) => fs.existsSync(`public/parts/${t}.bin`)).map(([t, m]) => { const b = fs.readFileSync(`public/parts/${t}.bin`), a = b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer; return [t, { pos: new Float32Array(a, 0, m.verts * 3), idx: new Uint32Array(a, m.verts * 12, m.tris * 3), rgb: new Uint8Array(a, m.verts * 12 + m.tris * 12, m.verts * 3) } as PartMesh]; }));
for (const f of fs.readdirSync('test/specs').filter(f => !only || f.startsWith(only))) {
  const s: Spec = JSON.parse(fs.readFileSync(`test/specs/${f}`, 'utf8')), b = build(s, parts, { mode: 'fast', arrange: true });
  const placed: Spec = { ...s, config: { ...s.config, placed: true }, parts: s.parts.map(p => { const q = b.parts.find(k => k.id === p.id)!; return { ...p, pos: [...q.pos], rot: q.rot.some(v => v) ? [...q.rot] : [0, 0, 360] }; }) } as Spec;
  const t = performance.now(), it = searchFix(placed, parts, meshes, 5000); let r = it.next(); while (!r.done) r = it.next();
  const v = r.value; assert(v.faultsAfter <= v.faultsBefore, f); assert.deepEqual(v.spec.nets, s.nets);
  console.log(f.replace('-3d.json', '').padEnd(20), `${v.faultsBefore} -> ${v.faultsAfter} faults`.padEnd(18), `${v.moved.length} parts moved, ${v.moved.reduce((a, m) => a + m.mm, 0).toFixed(0)} mm in all, ${v.tries} tries, ${((performance.now() - t) / 1000).toFixed(1)} s`, v.faultsAfter ? JSON.stringify(build(v.spec, parts, { meshes, mode: 'full', arrange: false }).faults.reduce((a: Record<string, number>, q) => ({ ...a, [q.kind]: (a[q.kind] ?? 0) + 1 }), {})) : '');
}
