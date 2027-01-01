// node test/strength.ts: the beam solver against textbook answers, then every circuit.
import { specFiles } from './circuits.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build } from '../src/engine/index.ts';
import { BRASS, frame } from '../src/checks/beams.ts';
import { strength } from '../src/checks/strength.ts';
import type { V3 } from '../src/types.ts';
const I = Math.PI / 64, near = (a: number, b: number, what: string) => assert(Math.abs(a / b - 1) < 0.01, `${what}: ${a} against ${b}`);
// a post held stiffly at its foot (three pinned points far below make it stiff), pushed sideways: F L^3 / 3EI and F L / W
const foot: V3[] = [[0, 0, 0], [5, 0, 0], [0, 5, 0], [-5, -5, 0]], post = (tip: V3, mid: V3, f: V3) => frame([...foot, mid, tip], [1, 2, 3].map(j => ({ i: 0, j, d: 40, real: false })).concat([{ i: 0, j: 4, d: 1, real: true }, { i: 4, j: 5, d: 1, real: true }]), [0, 1, 2, 3]).press(5, f);
for (const [tip, mid, f] of [[[0, 0, 20], [0, 0, 8], [1, 0, 0]], [[0, 0, 20], [0, 0, 8], [0, 1, 0]], [[20, 0, 0], [8, 0, 0], [0, 0, -1]], [[12, 16, 0], [6, 8, 0], [0, 0, -1]]] as [V3, V3, V3][]) { const r = post(tip, mid, f); near(r.move, 8000 / (3 * BRASS.E * I), 'bend'); near(r.stress, 20 * 32 / Math.PI, 'stress'); }
near(post([0, 0, 20], [0, 0, 8], [0, 0, -1]).move, 20 / (BRASS.E * Math.PI / 4), 'squash');
assert(frame([[0, 0, 0], [9, 0, 0]], [{ i: 0, j: 1, d: 1, real: true }], []).loose, 'nothing holds it');
console.log('beam solver: textbook cases pass (within 1%)');
const parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
for (const f of fs.readdirSync('test/specs')) {
  const s = JSON.parse(fs.readFileSync(`test/specs/${f}`, 'utf8')), b = build(s, parts, { mode: 'full', arrange: true }), t = performance.now(), r = strength(s, parts, b), ms = performance.now() - t;
  if (f.startsWith('esp32-pocket')) {
    const old = strength(s, parts, build(s, parts, { mode: 'full', arrange: true, routing: 'harness' })).find(p => p.part === 'enc1')!;
    assert(old.held && old.limit < old.force, 'the encoder breaks when pressed');
    assert(r[0].held, 'the KiCad 18650 holder stands and holds the circuit up');
    assert(!b.faults.some(q => q.kind === 'stand'), 'the standing 18650 holder reports no stand fault');
    assert(b.faults.some(q => q.kind === 'power'), 'unprotected 18650 power fault must stay');
  }
  if (f.startsWith('555-square')) assert(r[0].held && !strength(s, parts, build(s, parts, { mode: 'full', arrange: true, routing: 'harness' }))[0].held, 'the old wiring had no feet, the new one stands');
  if (!r.length) { console.log(f, 'nothing held'); continue; }
  console.log(f.replace('-3d.json', '').padEnd(20), `${ms.toFixed(0)} ms`.padStart(7), r[0].held ? '' : 'NOT HELD UP', r[0].held ? r.slice(0, 3).map(p => `${p.part} ${p.dir} bends for good at ${p.limit.toFixed(1)} N of ${p.force}, moves ${p.move.toFixed(1)} mm`).join(' | ') : '');
}
