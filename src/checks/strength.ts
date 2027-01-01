// Strength check: press on every part and see what gives. A part is a rigid block held by its soldered pins and posts; feet stand on the table.
import { rotPt } from '../engine/math.ts';
import { effectivePartMeta } from '../shelf/headers.ts';
import { BRASS, dot, frame, len, sub, type Beam } from './beams.ts';
import type { Built, Parts, Spec, V3 } from '../types.ts';

/** Newton. Guesses until something is measured: a firm push on a control, a nudge on anything else. */
export const PUSH = { control: 10, other: 2 };
const CONTROL_KINDS = new Set(['switch', 'potentiometer']), FLOOR = -11.4;
/** Made to be pressed or turned by hand. */
const isControl = (type: string, metas: Parts) => type === 'ky040' || CONTROL_KINDS.has(metas[type]?.kind ?? '');
export type Press = { part: string; force: number; control: boolean; dir: 'down' | 'sideways'; move: number; stress: number; at: V3; held: boolean; limit: number };

export function strength(spec: Spec, metas: Parts, built: Built): Press[] {
  const nodes: V3[] = [], beams: Beam[] = [], fixed = new Set<number>();
  const kineticFrames = (built.kinetic?.stationaryStructures ?? []).filter(st => st.material !== 'belt');
  const wires = [
    ...built.nets.map(n => ({ name: n.name, d: n.dia, paths: n.paths })),
    ...built.supports.map((s, i) => ({ name: `support ${i}`, d: s.dia, paths: s.paths })),
    ...kineticFrames.map(st => ({ name: `kinetic:${st.id}`, d: st.wireDiameterMm, paths: st.paths })),
  ];
  const byNet = new Map<string, number[]>();
  for (const w of wires) {
    const mine: number[] = [], ends = w.paths.flat(), node = (p: V3) => { let i = mine.find(m => len(sub(nodes[m], p)) < 0.05); if (i === undefined) { i = nodes.push([...p]) - 1; mine.push(i); if (p[2] <= FLOOR) fixed.add(i); } return i; };
    for (const p of w.paths) for (let s = 1; s < p.length; s++) {
      const a = p[s - 1], v = sub(p[s], a), L = len(v); if (L < 0.05) continue;
      const cuts = [0, 1, ...ends.flatMap(q => { const t = dot(sub(q, a), v) / (L * L); return t > 0.05 / L && t < 1 - 0.05 / L && len(sub(q, [a[0] + v[0] * t, a[1] + v[1] * t, a[2] + v[2] * t])) < 0.05 ? [t] : []; })].sort((x, y) => x - y);   // other wires soldered onto this one
      for (let c = 1; c < cuts.length; c++) { const at = (t: number): V3 => [a[0] + v[0] * t, a[1] + v[1] * t, a[2] + v[2] * t], i = node(at(cuts[c - 1])), j = node(at(cuts[c])); if (i !== j) beams.push({ i, j, d: w.d, real: true }); }
    }
    byNet.set(w.name, mine);
  }
  // a post carries the part whose body its top end is in or nearest to
  const posts = [
    ...built.supports.flatMap((_, i) => byNet.get(`support ${i}`)!),
    ...kineticFrames.flatMap(st => byNet.get(`kinetic:${st.id}`) ?? []),
  ].filter(k => nodes[k][2] > FLOOR);
  const metaOf = (p: Built['parts'][number]) => {
    const sp = spec.parts.find(item => item.id === p.id);
    return sp ? effectivePartMeta(sp, metas) : metas[p.type];
  };
  const carrier = (w: V3) => { let best = '', far = 3; for (const p of built.parts) { const m = metaOf(p); if (!m) continue; const v = sub(w, p.pos), ax = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as V3[]).map(a => dot(rotPt(p.rot, a), v)), d = Math.hypot(...ax.map((c, i) => Math.max(m.box[i * 2] - c, 0, c - m.box[i * 2 + 1]))); if (d < far) { far = d; best = p.id; } } return best; };
  const grips = new Map<string, number>();
  for (const p of built.parts) {
    const m = metaOf(p); if (!m) continue;
    const world = (q: V3): V3 => { const r = rotPt(p.rot, q); return [r[0] + p.pos[0], r[1] + p.pos[1], r[2] + p.pos[2]]; }, [x0, x1, y0, y1, , z1] = m.box;
    const held = new Set<number>();
    for (const n of spec.nets) for (const [id, pin] of n.pins) { if (id !== p.id) continue; const q = m.pins.find(k => k[0] === pin) ?? (p.type === 'power' ? m.pins[/gnd|-/i.test(pin) ? 1 : 0] : undefined); if (!q) continue; const w = world(q[1]), i = byNet.get(n.name)?.find(k => len(sub(nodes[k], w)) < 0.1); if (i !== undefined) held.add(i); }
    for (const k of posts) if (carrier(nodes[k]) === p.id) held.add(k);
    if (!held.size) continue;
    const top = nodes.push(world([(x0 + x1) / 2, (y0 + y1) / 2, z1])) - 1; grips.set(p.id, top);
    for (const h of held) if (len(sub(nodes[h], nodes[top])) > 0.05) beams.push({ i: h, j: top, d: 6, real: false });
  }
  const F = frame(nodes, beams, [...fixed]), out: Press[] = [];
  for (const p of built.parts) {
    const g = grips.get(p.id); if (g === undefined) continue;
    const control = isControl(p.type, metas), force = control ? PUSH.control : PUSH.other;
    const tries = ([['down', [0, 0, -force]], ['sideways', [force, 0, 0]], ['sideways', [0, force, 0]]] as ['down' | 'sideways', V3][]).map(([dir, v]) => ({ dir, ...F.press(g, v) }));
    const w = tries.reduce((a, b) => (b.stress > a.stress ? b : a));
    out.push({ part: p.id, force, control, dir: w.dir, move: w.move, stress: w.stress, at: nodes[w.node], held: !F.loose, limit: force * BRASS.yield / w.stress });
  }
  return out.sort((a, b) => a.limit / a.force - b.limit / b.force);
}

/** Plain sentences for the page, weakest first. Only what fails its push. */
export function weakParts(spec: Spec, metas: Parts, built: Built): string[] {
  const r = strength(spec, metas, built); if (!r.length) return [];
  if (!r[0].held) return ['Too weak: nothing holds this up. No wire reaches the table.'];
  const name = (id: string) => spec.parts.find(p => p.id === id)?.label ?? id;
  return r.filter(p => p.limit < p.force).map(p => `Too weak: estimated bend load for ${name(p.part)} is ~${Math.round(p.limit * 100)} g ${p.dir === 'down' ? 'of pressing down' : 'of sideways push'} (assumes firm solder joints; a firm push is about ${p.force * 100} g). It needs its own legs.`);
}
