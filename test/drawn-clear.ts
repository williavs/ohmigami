// nice -n 10 node test/drawn-clear.ts still|moving [part/total]
// WHERE=1 prints where inside the part each hit sits; ONLY=<regex> picks sculptures by name.
// A second opinion on "No faults" that asks the engine nothing: it takes what the page draws and measures every wire, post and
// frame against the real surface of every part (also the lights and resistors riding on moving pieces), and against every other net.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build, STYLE_OPTIONS, styleSuitability } from '../src/engine/index.ts';
import { rotPt } from '../src/engine/math.ts';
import { decodeMesh, placeParts } from '../src/guide/design.ts';
import { physicalPieces } from '../src/guide/pieces.ts';
import { evaluateKineticPoseAt } from '../src/kinetic/checks.ts';
import { isKineticSpec } from '../src/kinetic/index.ts';
import { transformMountedLocalPoint } from '../src/kinetic/loose-ends.ts';
import { makeFerrisWheelSpec, makeHelicopterSpec } from '../src/kinetic/spec-builders.ts';
import { basePartType } from '../src/shelf/headers.ts';
import type { KineticPose } from '../src/kinetic/types.ts';
import type { PartMesh, Parts, Spec, V3 } from '../src/types.ts';

const SAMPLE_MM = 0.25;
const MAX_INSIDE_MM = 0.5;                                         // a wire end soldered flat onto a surface
const RAYS: V3[] = [[0.541, 0.283, 0.792], [-0.613, 0.711, 0.345], [0.217, -0.861, 0.459]];
const BATTERY_TAB_MM = 3;                                          // solder tab beyond the battery's connection point
const OWN_LEAD_REACH_MM = 2;                                       // a wire may meet the lead it is soldered to
const MIN_PIECE_LENGTH_MM = 10.0;
const MIN_JOG_LENGTH_MM = 3.0;
const MIN_BEND_SPACING_MM = 3.0;
const BEND_CHECK_TOL_MM = 0.05;
const INSIDE_BEND_RADIUS_MM = 1.0;                                 // centreline radius = 1.0 + diameter/2 = 1.5 mm for 1.0 mm wire

const own: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
const lib: Parts = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
const parts: Parts = { ...own, ...lib };
const meshes: Record<string, PartMesh> = {};
for (const [folder, table] of [['parts', own], ['lib', lib]] as const) {
  for (const [type, meta] of Object.entries(table)) {
    const file = `public/${folder}/${meta.mesh ?? type}.bin`;
    if (!fs.existsSync(file)) continue;
    const raw = fs.readFileSync(file);
    meshes[type] = decodeMesh(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer, meta);
  }
}

const minus = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const along = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp01 = (t: number) => Math.max(0, Math.min(1, t));

/** Nearest points of two segments: [distance, point on the first]. */
function segmentGap(a: V3, b: V3, c: V3, d: V3): [number, V3] {
  const u = minus(b, a), v = minus(d, c), w = minus(a, c);
  const uu = dot(u, u), vv = dot(v, v), uv = dot(u, v), uw = dot(u, w), vw = dot(v, w);
  const det = uu * vv - uv * uv;
  let s = det > 1e-12 ? clamp01((uv * vw - vv * uw) / det) : 0;
  const t = vv > 1e-12 ? clamp01((uv * s + vw) / vv) : 0;
  s = uu > 1e-12 ? clamp01((uv * t - uw) / uu) : 0;
  const p = along(a, b, s), q = along(c, d, t);
  return [Math.hypot(...minus(p, q)), p];
}

type Wire = { label: string; net: string | null; radius: number; paths: V3[][]; moving: boolean; partId?: string };
type Solid = { label: string; id: string; type: string; toLocal: (p: V3) => V3; pinNets: Record<string, string>; moving: boolean };

/** Undo a rotation given as the image of each axis. */
function inverseOf(toWorld: (p: V3) => V3): (p: V3) => V3 {
  const origin = toWorld([0, 0, 0]);
  const axes = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as V3[]).map(axis => minus(toWorld(axis), origin));
  return p => { const d = minus(p, origin); return [dot(d, axes[0]), dot(d, axes[1]), dot(d, axes[2])]; };
}

/** True when the point lies inside the part's closed surface: a slanted ray crosses it an odd number of times. */
function isInside(point: V3, mesh: PartMesh): boolean {
  const { pos, idx } = mesh;
  let votes = 0;
  for (const ray of RAYS) {
    let crossings = 0;
    for (let t = 0; t < idx.length; t += 3) {
      const [ia, ib, ic] = [idx[t] * 3, idx[t + 1] * 3, idx[t + 2] * 3];
      const p: V3 = [pos[ia], pos[ia + 1], pos[ia + 2]];
      const u = minus([pos[ib], pos[ib + 1], pos[ib + 2]], p), v = minus([pos[ic], pos[ic + 1], pos[ic + 2]], p);
      const h = cross(ray, v), det = dot(u, h);
      if (Math.abs(det) < 1e-12) continue;
      const w = minus(point, p), a = dot(w, h) / det;
      if (a < 0 || a > 1) continue;
      const q = cross(w, u), b = dot(ray, q) / det;
      if (b < 0 || a + b > 1) continue;
      if (dot(v, q) / det > 0) crossings++;
    }
    votes += crossings % 2;
  }
  return votes >= 2;
}

/** How many mm of a wire's middle line lie inside a part, away from the leads it is soldered to. */
function lengthInside(wire: Wire, solid: Solid, where: V3[] = []): number {
  const type = meshes[solid.type] ? solid.type : basePartType(solid.type);
  const meta = parts[type], mesh = meshes[type];
  if (!meta || !mesh) return 0;
  // Posts and insulated frames have no net: they may be soldered to any lead.
  const leads = meta.pins.filter(([pin]) => !wire.net || solid.pinNets[pin] === wire.net)
    .map(([pin, tip]) => meta.legs?.[pin]?.pts ?? [tip, [tip[0], tip[1], Math.max(tip[2], 0)] as V3])
    .map(lead => (type === 'cell18650-tabs' ? [[lead[0][0] + Math.sign(lead[0][0]) * BATTERY_TAB_MM, lead[0][1], lead[0][2]] as V3, ...lead] : lead));
  const box = meta.box;
  let inside = 0;
  for (const path of wire.paths) for (let i = 1; i < path.length; i++) {
    const a = solid.toLocal(path[i - 1]), b = solid.toLocal(path[i]);
    if ([0, 1, 2].some(k => Math.max(a[k], b[k]) < box[k * 2] || Math.min(a[k], b[k]) > box[k * 2 + 1])) continue;
    const length = Math.hypot(...minus(b, a)), steps = Math.max(1, Math.round(length / SAMPLE_MM));
    for (let step = 0; step < steps; step++) {
      const at = along(a, b, (step + 0.5) / steps);
      if ([0, 1, 2].some(k => at[k] < box[k * 2] || at[k] > box[k * 2 + 1])) continue;
      if (leads.some(lead => lead.some((end, k) => k > 0 && segmentGap(at, at, lead[k - 1], end)[0] < OWN_LEAD_REACH_MM))) continue;
      if (isInside(at, mesh)) { inside += length / steps; where.push(at); }
    }
  }
  return inside;
}

function movingThings(pose: KineticPose): { wires: Wire[]; solids: Solid[] } {
  return {
    wires: pose.movingBodies.map(body => ({ label: body.label, net: body.netName, radius: body.wireDiameterMm / 2, paths: body.paths, moving: true })),
    solids: pose.movingBodies.flatMap(body => [...(body.mountedLeds ?? []), ...(body.mountedParts ?? [])]).map(item => ({
      label: item.label ?? item.id, id: item.id, type: item.partType ?? 'led', moving: true, pinNets: item.pinNets ?? {},
      toLocal: inverseOf(p => transformMountedLocalPoint(item.position, item.rotationDeg, item.swingRad, p)),
    })),
  };
}

/** Independent bend/jog/length audit computed directly from one piece's corner points. */
function auditPieceBends(corners: V3[], diameter: number, label: string): string[] {
  if (corners.length < 2) return [];
  const segLengths: number[] = [];
  for (let i = 1; i < corners.length; i++) {
    segLengths.push(Math.hypot(...minus(corners[i], corners[i - 1])));
  }
  const radius = INSIDE_BEND_RADIUS_MM + diameter / 2;
  const angles: number[] = [];
  for (let i = 1; i < corners.length - 1; i++) {
    const inward = minus(corners[i], corners[i - 1]);
    const outward = minus(corners[i + 1], corners[i]);
    const lenIn = Math.hypot(...inward), lenOut = Math.hypot(...outward);
    if (lenIn < 1e-9 || lenOut < 1e-9) { angles.push(0); continue; }
    angles.push(Math.atan2(Math.hypot(...cross(inward, outward)), dot(inward, outward)));
  }
  const issues: string[] = [];
  const bendCenters: number[] = [];
  let endOfLastBend = 0;
  let lastTangent = 0;
  for (let i = 0; i < angles.length; i++) {
    const tangent = radius * Math.tan(angles[i] / 2);
    const arc = radius * angles[i];
    const straight = segLengths[i] - lastTangent - tangent;
    if (straight < -BEND_CHECK_TOL_MM) {
      issues.push(`${label}: bend ${i + 1} tangents overlap by ${(-straight).toFixed(2)} mm`);
    }
    const startOfBend = endOfLastBend + straight;
    endOfLastBend = startOfBend + arc;
    lastTangent = tangent;
    bendCenters.push(startOfBend + arc / 2);
  }
  const cutLength = endOfLastBend + segLengths[segLengths.length - 1] - lastTangent;
  if (cutLength < MIN_PIECE_LENGTH_MM - BEND_CHECK_TOL_MM) {
    issues.push(`${label}: cut length ${cutLength.toFixed(1)} mm (< ${MIN_PIECE_LENGTH_MM} mm)`);
  }
  if (corners.length > 2) {
    for (let i = 0; i < segLengths.length; i++) {
      if (segLengths[i] < MIN_JOG_LENGTH_MM - BEND_CHECK_TOL_MM) {
        issues.push(`${label}: jog ${i + 1} is ${segLengths[i].toFixed(1)} mm (< ${MIN_JOG_LENGTH_MM} mm)`);
      }
    }
  }
  for (let i = 0; i < bendCenters.length; i++) {
    if (bendCenters[i] < MIN_BEND_SPACING_MM - BEND_CHECK_TOL_MM) {
      issues.push(`${label}: bend ${i + 1} is ${bendCenters[i].toFixed(1)} mm from end A (< ${MIN_BEND_SPACING_MM} mm)`);
    }
    if (cutLength - bendCenters[i] < MIN_BEND_SPACING_MM - BEND_CHECK_TOL_MM) {
      issues.push(`${label}: bend ${i + 1} is ${(cutLength - bendCenters[i]).toFixed(1)} mm from end B (< ${MIN_BEND_SPACING_MM} mm)`);
    }
    if (i > 0 && bendCenters[i] - bendCenters[i - 1] < MIN_BEND_SPACING_MM - BEND_CHECK_TOL_MM) {
      issues.push(`${label}: bends ${i} and ${i + 1} are ${(bendCenters[i] - bendCenters[i - 1]).toFixed(1)} mm apart (< ${MIN_BEND_SPACING_MM} mm)`);
    }
  }
  return issues;
}

function audit(name: string, spec: Spec): string[] {
  const built = build(spec, parts, { meshes, mode: 'full', arrange: false });
  if (built.faults.length > 0) return [`${name}: the engine itself reports ${built.faults[0].text}`];
  const wires: Wire[] = [
    ...built.nets.filter(net => !net.insulated).map(net => ({ label: `${net.name} wire`, net: net.name, radius: net.dia / 2, paths: net.paths, moving: false })),
    ...built.supports.map(post => ({ label: `post ${post.partId ?? ''}`, net: null, radius: post.dia / 2, paths: post.paths, moving: false, partId: post.partId })),
    ...(built.kinetic?.stationaryStructures ?? []).filter(frame => frame.material !== 'soft').map(frame => ({ label: frame.label, net: frame.netName, radius: frame.wireDiameterMm / 2, paths: frame.paths, moving: false })),
  ];
  const solids: Solid[] = built.parts.map(part => ({
    label: part.id, id: part.id, type: part.type, moving: false,
    pinNets: Object.fromEntries(spec.nets.flatMap(net => net.pins.filter(([id]) => id === part.id).map(([, pin]) => [pin, net.name]))),
    toLocal: inverseOf(p => { const q = rotPt(part.rot, p); return [q[0] + part.pos[0], q[1] + part.pos[1], q[2] + part.pos[2]]; }),
  }));
  const found = new Map<string, number>();
  const note = (text: string, depth: number) => { if (depth > (found.get(text) ?? 0)) found.set(text, depth); };
  const compare = (someWires: Wire[], someSolids: Solid[]) => {
    for (const wire of someWires) for (const solid of someSolids) {
      if (wire.partId === solid.id) continue;                      // a post carries its own part
      const where: V3[] = [];
      const inside = lengthInside(wire, solid, where);
      if (inside > MAX_INSIDE_MM) { note(`${wire.label} runs through ${solid.label} (${solid.type})`, inside); if (process.env.WHERE && inside > 0.9) console.log('   @', wire.label.slice(0, 30), '->', solid.label, solid.type, inside.toFixed(1), 'local', [0, 1, 2].map(k => `${Math.min(...where.map(p => p[k])).toFixed(1)}..${Math.max(...where.map(p => p[k])).toFixed(1)}`).join(' ')); }
    }
  };
  compare(wires, solids);
  for (let i = 0; i < wires.length; i++) for (let j = i + 1; j < wires.length; j++) {
    const first = wires[i], second = wires[j];
    if (!first.net || !second.net || first.net === second.net) continue;
    for (const p of first.paths) for (const q of second.paths) for (let m = 1; m < p.length; m++) for (let n = 1; n < q.length; n++) {
      const overlap = first.radius + second.radius - segmentGap(p[m - 1], p[m], q[n - 1], q[n])[0];
      if (overlap > 0) note(`${first.label} touches ${second.label}`, overlap);
    }
  }
  if (built.kinetic && isKineticSpec(spec.kinetic)) {
    const [from, to] = spec.kinetic.kind === 'servo-gate' ? [0, 36] : [0, 345];
    for (let angle = from; angle <= to; angle += 15) {
      const moving = movingThings(evaluateKineticPoseAt(spec, spec.kinetic, (angle * Math.PI) / 180));
      compare(moving.wires, [...solids, ...moving.solids]);
      compare(wires, moving.solids);
    }
  }
  const pieceIssues = physicalPieces(spec, built, parts).flatMap(piece =>
    auditPieceBends(piece.corners, piece.diameter, `${name}: piece ${piece.number} (${piece.net})`),
  );
  return [
    ...[...found].map(([text, depth]) => `${name}: ${text}, ${depth.toFixed(2)} mm`),
    ...pieceIssues,
  ];
}

const jobs: [name: string, make: () => Spec, moving: boolean][] = [];
for (const file of fs.readdirSync('public/ready').filter(entry => entry.endsWith('-3d.json'))) {
  const spec: Spec = JSON.parse(fs.readFileSync(`public/ready/${file}`, 'utf8'));
  const styles = spec.kinetic ? [undefined] : STYLE_OPTIONS.map(option => option.id).filter(style => styleSuitability(spec, parts, style).ok);
  for (const style of styles) jobs.push([`${file}${style ? ` [${style}]` : ''}`, () => placeParts(style ? { ...spec, config: { ...spec.config, style } } : spec, parts, meshes), Boolean(spec.kinetic)]);
}
for (const rotorRadiusMm of [48, 52, 58, 64, 72, 80]) for (const bladeCount of [2, 3, 4] as const) jobs.push([`helicopter ${rotorRadiusMm} mm, ${bladeCount} blades`, () => makeHelicopterSpec({ rotorRadiusMm, bladeCount }), true]);
for (const wheelDiameterMm of [90, 110, 140, 160]) jobs.push([`ferris wheel ${wheelDiameterMm} mm`, () => makeFerrisWheelSpec({ wheelDiameterMm }), true]);

const group = process.argv[2];
assert(group === 'still' || group === 'moving', 'say which sculptures: still or moving');
const [shard, shards] = (process.argv[3] ?? '1/1').split('/').map(Number);
const wanted = jobs.filter(([, , moving]) => moving === (group === 'moving'));
const mine = wanted.filter(([name], index) => (process.env.ONLY ? new RegExp(process.env.ONLY).test(name) : index % shards === shard - 1));
const problems = mine.flatMap(([name, make]) => audit(name, make()));
for (const problem of problems) console.log(`  ${problem}`);
assert.equal(problems.length, 0, `drawn-clear ${group} (${shard}/${shards}): ${problems.length} clearance or bend/length problems`);
console.log(`drawn-clear ${group} (${shard}/${shards}): ${mine.length} sculptures, clear of parts/nets and all pieces pass bend/length limits`);
