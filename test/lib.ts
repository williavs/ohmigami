// node test/lib.ts   The imported parts library (public/lib, made by tools/import_shelf.py) is whole and in the right frame.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dangers } from '../src/checks/danger.ts';
import { UNPROVEN_PARTS } from '../src/checks/unproven.ts';
import { build } from '../src/engine/index.ts';
import { rotPt } from '../src/engine/math.ts';
import { segMinDist } from '../src/engine/routing.ts';
import { generate, listOptions } from '../src/generate/index.ts';
import { designOf } from '../src/guide/design.ts';
import { assemblyOf } from '../src/guide/order.ts';
import { buildCatalog } from '../src/parts-library.ts';
import { canTakeHeaderPins, effectivePartMeta, headerMeshIdsForSpec, headerRowsForBoard, mergeBoardWithHeaderMeshes, withHeaderPinsMeta } from '../src/shelf/headers.ts';
import { parseAndValidateSpecText } from '../src/spec-validate.ts';
import type { PartMesh, PartMeta, Parts, Spec, V3 } from '../src/types.ts';

type LibMeta = PartMeta & { name: string; kind: string; credit: string; source: string; mesh?: string; joined?: [string, string][] };
const dir = new URL('../public/lib/', import.meta.url);
const text = readFileSync(new URL('index.json', dir), 'utf8');
const lib = JSON.parse(text) as Record<string, LibMeta>;
const own = JSON.parse(readFileSync(new URL('../parts/index.json', dir), 'utf8')) as Record<string, PartMeta>;
const ids = Object.keys(lib);
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function pointToTriangleDist(p: V3, pos: Float32Array, i0: number, i1: number, i2: number): number {
  const ax = pos[i0], ay = pos[i0 + 1], az = pos[i0 + 2];
  const bx = pos[i1], by = pos[i1 + 1], bz = pos[i1 + 2];
  const cx = pos[i2], cy = pos[i2 + 1], cz = pos[i2 + 2];
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = p[0] - ax, apy = p[1] - ay, apz = p[2] - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return Math.hypot(apx, apy, apz);
  const bpx = p[0] - bx, bpy = p[1] - by, bpz = p[2] - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return Math.hypot(bpx, bpy, bpz);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return Math.hypot(p[0] - (ax + v * abx), p[1] - (ay + v * aby), p[2] - (az + v * abz));
  }
  const cpx = p[0] - cx, cpy = p[1] - cy, cpz = p[2] - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return Math.hypot(cpx, cpy, cpz);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return Math.hypot(p[0] - (ax + w * acx), p[1] - (ay + w * acy), p[2] - (az + w * acz));
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return Math.hypot(p[0] - (bx + w * (cx - bx)), p[1] - (by + w * (cy - by)), p[2] - (bz + w * (cz - bz)));
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom, w = vc * denom;
  return Math.hypot(p[0] - (ax + abx * v + acx * w), p[1] - (ay + aby * v + acy * w), p[2] - (az + abz * v + acz * w));
}

assert.ok(ids.length > 0, 'the library is empty');
// JSON.parse keeps the last of two equal keys without a word, so count the keys in the text itself
assert.equal([...text.matchAll(/"([^"]+)":\{"name":/g)].length, ids.length, 'an id is used twice');
for (const id of ids) assert.ok(!(id in own), `${id} is also a part of public/parts`);

const used = new Set<string>();
let pins = 0, bent = 0;
for (const [id, m] of Object.entries(lib)) {
  const file = m.mesh ?? id;
  used.add(`${file}.bin`);
  const bin = readFileSync(new URL(`${file}.bin`, dir));
  assert.equal(bin.length, m.verts * 15 + m.tris * 12, `${id}: size of ${file}.bin`);
  assert.ok(m.tris <= 20500, `${id}: ${m.tris} triangles exceeds 20,500 budget`);
  assert.ok(bin.length <= 500_000, `${id}: ${bin.length} bytes exceeds 500 KB per-part budget`);
  const pos = new Float32Array(bin.buffer.slice(bin.byteOffset, bin.byteOffset + m.verts * 12));
  const idx = new Uint32Array(bin.buffer.slice(bin.byteOffset + m.verts * 12, bin.byteOffset + m.verts * 12 + m.tris * 12));
  assert.ok(idx.every(i => i < m.verts), `${id}: a triangle points outside the vertex list`);
  assert.ok(pos.every(Number.isFinite), `${id}: a vertex is not a number`);

  const [x0, x1, y0, y1, z0, z1] = m.box, e = 0.01;
  assert.ok(m.name && m.kind && m.credit && m.source, `${id}: name, kind, credit or source is missing`);
  assert.equal(new Set(m.pins.map(p => p[0])).size, m.pins.length, `${id}: a pin name is used twice`);
  for (const [name, p] of m.pins) {
    pins++;
    assert.ok(p[0] >= x0 - e && p[0] <= x1 + e && p[1] >= y0 - e && p[1] <= y1 + e && p[2] >= z0 - e && p[2] <= z1 + e, `${id} pin ${name}: outside the part's box`);
    const leg = m.legs?.[name];
    assert.ok(leg && leg.pts.length >= 2 && leg.r > 0, `${id} pin ${name}: no leg`);
    assert.ok(dist(leg.pts[0], p) <= 0.5, `${id} pin ${name}: the leg starts ${dist(leg.pts[0], p).toFixed(2)} mm from the pin`);
    if (leg.pts.length > 2) bent++;
    // the picture that ships must have material at the pin's end too, whatever the importer measured
    let near = Infinity;
    for (let i = 0; i < pos.length; i += 3) near = Math.min(near, Math.hypot(pos[i] - p[0], pos[i + 1] - p[1], pos[i + 2] - p[2]));
    if (near > 1.0) {
      for (let i = 0; i < idx.length; i += 3) {
        near = Math.min(near, pointToTriangleDist(p, pos, idx[i] * 3, idx[i + 1] * 3, idx[i + 2] * 3));
      }
    }
    assert.ok(near <= 1.0, `${id} pin ${name}: nearest mesh surface is ${near.toFixed(2)} mm away`);
  }
  for (const [a, b] of m.joined ?? []) for (const n of [a, b]) assert.ok(m.pins.some(p => p[0] === n), `${id}: joined pin ${n} does not exist`);
}
for (const f of readdirSync(dir)) if (f.endsWith('.bin')) assert.ok(used.has(f), `${f} belongs to no part`);

// known answer: the same 5 mm LED went through the harness's own exporter
const a = lib['kc-led-d5-0mm'], b = own['led'];
assert.ok(a, 'the 5 mm LED is missing');
a.box.forEach((v, i) => assert.ok(Math.abs(v - b.box[i]) < 0.005, `LED box ${i}: ${v} against ${b.box[i]}`));
for (const [mine, theirs] of [['K', 'cathode'], ['A', 'anode']]) {
  const p = a.legs![mine], q = b.legs![theirs];
  assert.equal(p.pts.length, q.pts.length, `LED ${mine}: leg shape`);
  p.pts.forEach((v, i) => assert.ok(dist(v, q.pts[i]) < 0.005, `LED ${mine}: leg point ${i} is ${v}, the harness has ${q.pts[i]}`));
  assert.ok(Math.abs(p.r - q.r) < 0.005, `LED ${mine}: leg radius ${p.r} against ${q.r}`);
}

const mb = readdirSync(dir).reduce((s, f) => s + statSync(new URL(f, dir)).size, 0) / 1e6;
const maxMb = Math.max(20, ids.length * 0.14);
assert.ok(mb < maxMb, `the library is ${mb.toFixed(1)} MB (limit ${maxMb.toFixed(1)} MB for ${ids.length} parts)`);

// Proven replacements for the four blocked parts stay separate from the blocked ids, and board-knob is offered again.
for (const oldId of ['esp32c3supermini', 'tft28', 'ky040', 'cell18650']) {
  assert.ok(UNPROVEN_PARTS[oldId], `${oldId} must stay blocked in UNPROVEN_PARTS`);
}
for (const newId of ['af-5405-qtpy-esp32c3', 'mb-rotary-ec11e', 'af-2090-tft-2-8', 'kc-batteryholder-18650']) {
  assert.ok(lib[newId], `missing proven replacement ${newId}`);
  assert.equal(UNPROVEN_PARTS[newId], undefined, `proven replacement ${newId} must not be blocked`);
}
const allParts: Parts = { ...own, ...lib };
const optionCatalog = listOptions(allParts);
assert.ok(optionCatalog.missingBlocks.every(b => b.missingPartTypes.length === 0), 'no block lacks a proven part');
const knobRes = generate({ supply: 'usb-5v', blocks: [{ block: 'board-knob' }] }, allParts);
assert.ok(knobRes.ok, knobRes.ok ? '' : knobRes.error);
const knobMeshes: Record<string, PartMesh> = {};
for (const part of knobRes.spec.parts) {
  const m = lib[part.type];
  assert.ok(m, `board-knob part ${part.type} must come from public/lib`);
  const bin = readFileSync(new URL(`${m.mesh ?? part.type}.bin`, dir));
  knobMeshes[part.type] = {
    pos: new Float32Array(bin.buffer.slice(bin.byteOffset, bin.byteOffset + m.verts * 12)),
    idx: new Uint32Array(bin.buffer.slice(bin.byteOffset + m.verts * 12, bin.byteOffset + m.verts * 12 + m.tris * 12)),
    rgb: new Uint8Array(bin.buffer.slice(bin.byteOffset + m.verts * 12 + m.tris * 12, bin.byteOffset + m.verts * 15 + m.tris * 12)),
  };
}
const knobBuilt = build(knobRes.spec, allParts, { meshes: knobMeshes, mode: 'full', arrange: true });
assert.equal(knobBuilt.faults.filter(f => f.kind === 'unknown').length, 0, 'board-knob must have 0 unknown pin faults');
assert.equal(knobBuilt.nets.length, knobRes.spec.nets.length, 'board-knob must build every net');
assert.deepEqual(dangers(knobRes.spec, knobBuilt), [], 'proven board-knob must have no danger notes');

// Every part in public/parts/index.json must carry credit and source, and Credits sheet lists every licence family.
for (const [id, m] of Object.entries(own)) {
  assert.ok(m.credit && m.credit.trim().length > 0, `public/parts/${id}: missing credit`);
  assert.ok(m.source && m.source.trim().length > 0, `public/parts/${id}: missing source`);
}
const creditsHtml = readFileSync(new URL('../../index.html', dir), 'utf8');
for (const expectedCredit of ['KiCad Official 3D Models', 'Adafruit_CAD_Parts', 'marbastlib', 'SparkFun KiCad Libraries', 'procedural stand-ins']) {
  assert.ok(creditsHtml.includes(expectedCredit), `index.html Credits sheet missing ${expectedCredit}`);
}

// No bare breakout board has header pins by default (both public/lib and public/parts).
// Exclude non-board Adafruit parts (motors, panel pot) and DIP/socketed devkits that ship with pins/sockets.
const NON_BARE_BOARD_IDS = new Set(['kc-attiny85', 'arduino-uno-r4-wifi', 'fc-esp32-devkit-v1']);
const defaultBareBoards = [
  ...Object.entries(lib)
    .filter(
      ([id, m]) =>
        !NON_BARE_BOARD_IDS.has(id) &&
        (m.kind === 'board' || (id.startsWith('af-') && m.kind !== 'motor' && m.kind !== 'potentiometer') || id === 'kc-adafruit-ssd1306'),
    )
    .map(([id, m]) => [id, m] as const),
  ...(['pico', 'st7789', 'inmp441', 'charger', 'tft28', 'esp32c3supermini'] as const).map(id => [id, own[id]] as const),
];
assert.ok(defaultBareBoards.length >= 20, `expected >= 20 bare boards, got ${defaultBareBoards.length}`);
for (const [id, m] of defaultBareBoards) {
  assert.equal(m.exit_style, 'vertical', `${id}: board must ship bare (exit_style=vertical), not with header pins`);
  assert.ok(m.box[4] >= -0.05, `${id}: bare board has geometry below z=0 (box[4]=${m.box[4]})`);
  for (const [pinName, pt] of m.pins) {
    assert.ok(pt[2] >= -0.05, `${id} pin ${pinName}: protrudes below bare board (z=${pt[2]})`);
  }
  assert.equal(canTakeHeaderPins(m), true, `${id}: bare board should accept optional Header pins switch`);
}
for (const nonBoard of ['resistor', 'led', 'ne555', 'kc-ea-edip128b-xxx', 'kc-batteryholder-18650', 'mb-rotary-ec11e']) {
  assert.equal(canTakeHeaderPins(allParts[nonBoard]), false, `${nonBoard} must not offer Header pins switch`);
}

// Helper to load any mesh from public/parts or public/lib.
function readAnyMesh(typeId: string): PartMesh {
  const isOwn = Boolean(own[typeId]);
  const m = isOwn ? own[typeId] : lib[typeId];
  assert.ok(m, `unknown mesh ${typeId}`);
  const baseDir = isOwn ? new URL('../parts/', dir) : dir;
  const raw = readFileSync(new URL(`${m.mesh ?? typeId}.bin`, baseDir));
  const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
  return {
    pos: new Float32Array(ab, 0, m.verts * 3),
    idx: new Uint32Array(ab, m.verts * 12, m.tris * 3),
    rgb: new Uint8Array(ab, m.verts * 12 + m.tris * 12, m.verts * 3),
  };
}

function assertEveryNetPinJoined(spec: Spec, built: ReturnType<typeof build>) {
  assert.equal(built.faults.filter(f => f.kind === 'unknown' || f.kind === 'open').length, 0,
    `expected 0 unknown/open faults, got ${JSON.stringify(built.faults.filter(f => f.kind === 'unknown' || f.kind === 'open'))}`);
  for (const specNet of spec.nets) {
    const bn = built.nets.find(n => n.name === specNet.name);
    assert.ok(bn, `missing built net ${specNet.name}`);
    for (const [partId, pinName] of specNet.pins) {
      const sp = spec.parts.find(p => p.id === partId)!;
      const bp = built.parts.find(p => p.id === partId)!;
      const meta = effectivePartMeta(sp, allParts)!;
      const found = meta.pins.find(([n]) => n === pinName);
      assert.ok(found, `pin ${partId}.${pinName} missing in effective meta`);
      const r = rotPt(bp.rot, found[1]);
      const tip: V3 = [bp.pos[0] + r[0], bp.pos[1] + r[1], bp.pos[2] + r[2]];
      let best = Infinity;
      for (const poly of bn.paths) {
        for (let k = 0; k < poly.length - 1; k++) {
          best = Math.min(best, segMinDist(tip, tip, poly[k], poly[k + 1]));
        }
      }
      assert.ok(best < 0.12, `net ${specNet.name} missed pin ${partId}.${pinName} by ${best.toFixed(3)} mm`);
    }
  }
}

// Header pins switch: real KiCad header meshes attach cleanly to Pico 2 W and 3 other boards, and keep every net joined.
for (const boardId of ['kc-pico-2-w', 'af-4062-feather-nrf52', 'af-5405-qtpy-esp32c3', 'af-4313-tft-1-3']) {
  const bare = allParts[boardId];
  const rows = headerRowsForBoard(bare);
  assert.ok(rows.length >= 1, `${boardId}: expected header rows`);
  const withHdr = withHeaderPinsMeta(bare);
  assert.equal(withHdr.exit_style, 'radial', `${boardId}: header_pins must switch exit_style to radial`);
  assert.ok(withHdr.box[4] < bare.box[4] - 5.0, `${boardId}: header_pins must extend below PCB`);
  const boardMesh = readAnyMesh(boardId);
  const hdrMeshes: Record<string, PartMesh> = {};
  let addedTris = 0;
  for (const row of rows) {
    assert.ok(lib[row.headerId], `${boardId}: missing KiCad header model ${row.headerId}`);
    hdrMeshes[row.headerId] = readAnyMesh(row.headerId);
    addedTris += lib[row.headerId].tris;
  }
  const merged = mergeBoardWithHeaderMeshes(boardMesh, bare, hdrMeshes);
  assert.equal(merged.idx.length / 3, bare.tris + addedTris, `${boardId}: merged mesh must include exact KiCad header triangles`);
}

// End-to-end circuit check: bare Pico (holes) vs Header pins ON (real KiCad headers), plus solder guide wording.
const picoTriple: Spec = JSON.parse(readFileSync(new URL('../ready/pico-triple-blink-3d.json', dir), 'utf8'));
const pico2wSpec: Spec = structuredClone(picoTriple);
pico2wSpec.parts = pico2wSpec.parts.map(p => (p.type === 'pico' ? { ...p, type: 'kc-pico-2-w' } : p));
const pico2wWithHeaders: Spec = structuredClone(pico2wSpec);
pico2wWithHeaders.parts = pico2wWithHeaders.parts.map(p => (p.type === 'kc-pico-2-w' ? { ...p, header_pins: true } : p));
const catalog = buildCatalog(own, lib);
const roundTripped = parseAndValidateSpecText(JSON.stringify(pico2wWithHeaders), catalog);
assert.equal(roundTripped.parts.find(p => p.type === 'kc-pico-2-w')?.header_pins, true, 'header_pins must survive save/reopen');

const picoMeshes: Record<string, PartMesh> = {};
for (const t of new Set([
  ...pico2wWithHeaders.parts.map(p => p.type),
  ...headerMeshIdsForSpec(pico2wWithHeaders, allParts),
])) {
  picoMeshes[t] = readAnyMesh(t);
}
const builtBare = build(pico2wSpec, allParts, { meshes: picoMeshes, mode: 'full', arrange: false });
assertEveryNetPinJoined(pico2wSpec, builtBare);
const bareDesign = designOf(pico2wSpec, allParts, picoMeshes, builtBare);
const bareGuideText = assemblyOf(bareDesign, allParts).steps.flatMap(s => [...s.pieceLines, ...s.partLines]).join('\n');
assert.ok(/\bhole GP\d+ on /i.test(bareGuideText), `bare board solder guide must say "hole GP... on ..."; got:\n${bareGuideText}`);

const builtHdr = build(roundTripped, allParts, { meshes: picoMeshes, mode: 'full', arrange: false });
assertEveryNetPinJoined(roundTripped, builtHdr);
const hdrDesign = designOf(roundTripped, allParts, picoMeshes, builtHdr);
const hdrGuideText = assemblyOf(hdrDesign, allParts).steps.flatMap(s => [...s.pieceLines, ...s.partLines]).join('\n');
assert.ok(!/\bhole GP\d+ on /i.test(hdrGuideText), 'with header_pins on, guide must not say hole GP... on');

// Also verify board-knob (af-5405-qtpy-esp32c3) keeps every net joined with Header pins ON.
const knobHdrSpec: Spec = structuredClone(knobRes.spec);
knobHdrSpec.parts = knobHdrSpec.parts.map(p => (p.type === 'af-5405-qtpy-esp32c3' ? { ...p, header_pins: true } : p));
for (const hid of headerMeshIdsForSpec(knobHdrSpec, allParts)) knobMeshes[hid] = readAnyMesh(hid);
const knobHdrBuilt = build(knobHdrSpec, allParts, { meshes: knobMeshes, mode: 'full', arrange: true });
assertEveryNetPinJoined(knobHdrSpec, knobHdrBuilt);

console.log(`lib ok: ${ids.length} parts, ${pins} pins, ${bent} bent legs, ${mb.toFixed(2)} MB; all ${Object.keys(own).length + ids.length} parts credited; ${defaultBareBoards.length} bare boards verified; Header pins switch + guide wording verified`);
