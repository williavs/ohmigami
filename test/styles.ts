// nice -n 10 node test/styles.ts [part/total]
// Checks all 6 sculptural wire styles (minimal, arcs, hoop, lighthouse, compact, box)
// across all public/ready circuits and 20 generated circuits:
// 0 faults, 0 dangers, stands, rounded bends, distinct silhouettes, drag p95 < 16 ms, or honestly not offered with a reason.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dangers } from '../src/checks/danger.ts';
import { strength } from '../src/checks/strength.ts';
import { ALL_ROUTER_STYLES, build, STYLE_OPTIONS, styleSuitability } from '../src/engine/index.ts';
import { rotPt } from '../src/engine/math.ts';
import { generate, type Wish } from '../src/generate/index.ts';
import { layoutBatch } from '../src/make/layout.ts';
import type { Built, PartMesh, Parts, RouterStyle, Spec, V3 } from '../src/types.ts';

function parseShard(arg: string | undefined): { part: number; total: number; skipTime: boolean } {
  if (!arg) return { part: 1, total: 1, skipTime: false };
  if (arg === '--skip-time') return { part: 1, total: 1, skipTime: true };
  const m = arg.match(/^(\d+)\/(\d+)$/);
  assert.ok(m, `Invalid shard "${arg}". Expected e.g. 1/2.`);
  const part = Number(m[1]);
  const total = Number(m[2]);
  assert.ok(total >= 1 && part >= 1 && part <= total);
  return { part, total, skipTime: total > 1 };
}

function loadPartsAndMeshes(): { parts: Parts; meshes: Record<string, PartMesh> } {
  const own: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
  const lib: Parts = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
  const parts: Parts = { ...own, ...lib };
  const meshes: Record<string, PartMesh> = {};
  const cache = new Map<string, ArrayBuffer>();
  for (const [dir, tbl] of [['public/parts', own], ['public/lib', lib]] as const) {
    for (const [type, meta] of Object.entries(tbl)) {
      const f = `${dir}/${meta.mesh ?? type}.bin`;
      if (!fs.existsSync(f)) continue;
      let ab = cache.get(f);
      if (!ab) {
        const raw = fs.readFileSync(f);
        ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
        cache.set(f, ab);
      }
      meshes[type] = {
        pos: new Float32Array(ab, 0, meta.verts * 3),
        idx: new Uint32Array(ab, meta.verts * 12, meta.tris * 3),
        rgb: new Uint8Array(ab, meta.verts * 12 + meta.tris * 12, meta.verts * 3),
      };
    }
  }
  return { parts, meshes };
}

/** Exact rounded-bends check matching test/together.ts: every interior bend > 55 deg must sit on a real solder joint. */
function checkAllBendsRounded(spec: Spec, built: Built, partsMeta: Parts, label: string): void {
  const SHARP_BEND_DEG = 55;
  const JOINT_TOL_MM = 0.15;
  const partById = new Map(built.parts.map(p => [p.id, p]));
  for (const net of built.nets) {
    const solderSpots: V3[] = [...net.joints];
    const specNet = spec.nets.find(n => n.name === net.name);
    if (specNet) {
      for (const [pid, pinName] of specNet.pins) {
        const placed = partById.get(pid);
        const meta = placed && partsMeta[placed.type];
        if (!placed || !meta) continue;
        const pin = meta.pins.find(([n]) => n === pinName) ?? (placed.type === 'power' ? meta.pins[/gnd|vss|0v/i.test(pinName) ? 1 : 0] : undefined);
        if (pin) {
          const w = rotPt(placed.rot, pin[1]);
          solderSpots.push([placed.pos[0] + w[0], placed.pos[1] + w[1], placed.pos[2] + w[2]]);
        }
      }
    }
    for (const poly of net.paths) {
      if (poly.length >= 2) solderSpots.push(poly[0], poly[poly.length - 1]);
    }
    const atSolderJoint = (pt: V3): boolean =>
      solderSpots.some(spot => Math.hypot(pt[0] - spot[0], pt[1] - spot[1], pt[2] - spot[2]) <= JOINT_TOL_MM);

    for (const poly of net.paths) {
      for (let i = 1; i < poly.length - 1; i++) {
        const prev = poly[i - 1], cur = poly[i], next = poly[i + 1];
        const ux = cur[0] - prev[0], uy = cur[1] - prev[1], uz = cur[2] - prev[2];
        const vx = next[0] - cur[0], vy = next[1] - cur[1], vz = next[2] - cur[2];
        const uLen = Math.hypot(ux, uy, uz);
        const vLen = Math.hypot(vx, vy, vz);
        if (uLen < 1e-4 || vLen < 1e-4) continue;
        const cosAngle = Math.max(-1, Math.min(1, (ux * vx + uy * vy + uz * vz) / (uLen * vLen)));
        const turnDeg = Math.acos(cosAngle) * (180 / Math.PI);
        assert.ok(
          turnDeg <= SHARP_BEND_DEG || atSolderJoint(cur),
          `${label}/${net.name}: unrounded ${turnDeg.toFixed(1)} deg bend at [${cur.map(v => v.toFixed(2)).join(',')}]`,
        );
      }
    }
  }
}

function xyFootprintArea(built: Built): number {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const net of built.nets) {
    for (const poly of net.paths) {
      for (const p of poly) {
        if (p[0] < x0) x0 = p[0];
        if (p[0] > x1) x1 = p[0];
        if (p[1] < y0) y0 = p[1];
        if (p[1] > y1) y1 = p[1];
      }
    }
  }
  return Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
}

function maxWireZ(built: Built): number {
  let mz = -Infinity;
  for (const net of built.nets) {
    for (const poly of net.paths) {
      for (const p of poly) if (p[2] > mz) mz = p[2];
    }
  }
  return mz;
}

const shard = parseShard(process.argv[2]);
const { parts, meshes } = loadPartsAndMeshes();

assert.equal(ALL_ROUTER_STYLES.length, 6, 'must register all 6 styles');
assert.equal(STYLE_OPTIONS.length, 6, 'STYLE_OPTIONS must describe all 6 styles');

// 20 generated circuits across all Make-your-own block families
const GENERATED_WISHES: [string, Wish][] = [
  ['gen-555-1-red', { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', ledCount: 1, ledColour: 'red', speed: 'medium' }] }],
  ['gen-555-2-green', { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', ledCount: 2, ledColour: 'green', speed: 'slow' }] }],
  ['gen-555-3-mix', { supply: 'usb-5v', blocks: [{ block: 'ne555-blinker', ledColours: ['red', 'yellow', 'orange'], speed: 'fast' }] }],
  ['gen-555-9v-blue', { supply: '9v', blocks: [{ block: 'ne555-blinker', ledCount: 2, ledColour: 'blue', speed: 'medium' }] }],
  ['gen-led-1-red', { supply: '3v3', blocks: [{ block: 'led', ledCount: 1, ledColour: 'red' }] }],
  ['gen-led-2-green', { supply: 'usb-5v', blocks: [{ block: 'led', ledCount: 2, ledColour: 'green' }] }],
  ['gen-led-3-mix', { supply: 'usb-5v', blocks: [{ block: 'led', ledColours: ['red', 'yellow', 'blue'] }] }],
  ['gen-led-4-white', { supply: 'usb-5v', blocks: [{ block: 'led', ledCount: 4, ledColour: 'white' }] }],
  ['gen-led-5-9v', { supply: '9v', blocks: [{ block: 'led', ledCount: 5, ledColour: 'orange' }] }],
  ['gen-btn-1-red', { supply: 'usb-5v', blocks: [{ block: 'button-led', ledCount: 1, ledColour: 'red' }] }],
  ['gen-btn-2-green', { supply: 'usb-5v', blocks: [{ block: 'button-led', ledCount: 2, ledColour: 'green' }] }],
  ['gen-led-switch', { supply: 'usb-5v', blocks: [{ block: 'led', ledCount: 2, ledColour: 'yellow' }, { block: 'power-switch' }] }],
  ['gen-555-limiter', { supply: 'usb-5v-limited', blocks: [{ block: 'ne555-blinker', ledCount: 1, ledColour: 'red', speed: 'medium' }] }],
  ['gen-pico-leds-2', { supply: 'usb-5v', blocks: [{ block: 'pico-leds', ledCount: 2, ledColour: 'green' }] }],
  ['gen-pico-leds-4', { supply: 'usb-5v', blocks: [{ block: 'pico-leds', ledCount: 4, ledColour: 'yellow' }] }],
  ['gen-pico-btn-2', { supply: 'usb-5v', blocks: [{ block: 'pico-button-leds', ledCount: 2, ledColour: 'red' }] }],
  ['gen-pico-buzzer', { supply: 'usb-5v', blocks: [{ block: 'pico-buzzer' }] }],
  ['gen-pico-oled', { supply: 'usb-5v', blocks: [{ block: 'pico-oled' }] }],
  ['gen-pico-screen', { supply: 'usb-5v', blocks: [{ block: 'pico-screen' }] }],
  ['gen-board-knob', { supply: 'usb-5v', blocks: [{ block: 'board-knob' }] }],
];

assert.equal(GENERATED_WISHES.length, 20, 'must check 20 generated circuits');

const readyIndex: { name: string; faults: number; dangers: number }[] = JSON.parse(
  fs.readFileSync('public/ready/index.json', 'utf8'),
);

type CircuitEntry = { name: string; spec: Spec };
const allCircuits: CircuitEntry[] = [];

for (const item of readyIndex) {
  const spec: Spec = JSON.parse(fs.readFileSync(`public/ready/${item.name}.json`, 'utf8'));
  allCircuits.push({ name: `ready/${item.name}`, spec });
}

// Unit checks on shard 1: suitability refusals, distinct silhouettes, and p95 < 16 ms drag across all 6 styles!
if (shard.part === 1) {
  const picoScreen: Spec = JSON.parse(fs.readFileSync('test/circuits/pico-screen-3d.json', 'utf8'));
  const hoopPico = styleSuitability(picoScreen, parts, 'hoop');
  assert.equal(hoopPico.ok, false, 'Pico circuit must not be offered in hoop style');
  if (!hoopPico.ok) assert.ok(hoopPico.reason.length >= 12);

  const square555: Spec = JSON.parse(fs.readFileSync('test/circuits/555-square-3d.json', 'utf8'));
  const lightSquare = styleSuitability(square555, parts, 'lighthouse');
  assert.equal(lightSquare.ok, false, 'Circuit with 0 grounded LEDs must not be offered in lighthouse style');

  const ledArray: Spec = JSON.parse(fs.readFileSync('test/circuits/led-array-3d.json', 'utf8'));
  const crowdedLeds: Spec = structuredClone(ledArray);
  crowdedLeds.parts.find(p => p.id === 'd2')!.pos = [...crowdedLeds.parts.find(p => p.id === 'd1')!.pos];
  crowdedLeds.parts.find(p => p.id === 'd2')!.pos[0] += 2.5;
  const lightCrowded = styleSuitability(crowdedLeds, parts, 'lighthouse');
  assert.equal(lightCrowded.ok, false, 'Crowded LEDs (< 4.2 mm) must be refused in lighthouse style');

  // Every moving piece must refuse every non-Spine style with a plain reason.
  for (const movingSlug of ['ferris-wheel-3d', 'oil-rig-3d', 'helicopter-3d', 'servo-gate-3d', 'carousel-3d', 'flapping-bird-3d', 'radar-3d', 'rocket-pad-3d']) {
    const movingSpec: Spec = JSON.parse(fs.readFileSync(`public/ready/${movingSlug}.json`, 'utf8'));
    assert.equal(styleSuitability(movingSpec, parts, 'minimal').ok, true, `${movingSlug} must allow minimal (Spine)`);
    for (const style of ALL_ROUTER_STYLES.filter(s => s !== 'minimal')) {
      const check = styleSuitability(movingSpec, parts, style);
      assert.equal(check.ok, false, `${movingSlug} must refuse style ${style}`);
      if (!check.ok) {
        assert.ok(check.reason.length >= 20 && /moving/i.test(check.reason), `${movingSlug}/${style} reason must be plain: ${check.reason}`);
      }
    }
  }

  // Verify all 6 styles build 555-blink and led-array with clearly distinct silhouettes & drag p95 < 16 ms!
  for (const showcaseName of ['555-blink-3d', 'led-array-3d']) {
    const baseSpec: Spec = JSON.parse(fs.readFileSync(`test/circuits/${showcaseName}.json`, 'utf8'));
    const byStyle = new Map<RouterStyle, Built>();
    for (const style of ALL_ROUTER_STYLES) {
      assert.equal(styleSuitability(baseSpec, parts, style).ok, true, `${showcaseName} must support ${style}`);
      const built = build(baseSpec, parts, { meshes, mode: 'full', arrange: false, style });
      assert.equal(built.faults.length, 0, `${showcaseName}/${style} faults`);
      byStyle.set(style, built);

      // Dragging speed check across all 6 styles: 60 steps of 0.5 mm fast drag
      const dragSpec: Spec = structuredClone(baseSpec);
      const dragPart = dragSpec.parts.find(p => p.id === 'd1')!;
      const startPos: V3 = [...dragPart.pos];
      let prev = built;
      const stepCpuMs: number[] = [];
      for (let s = 1; s <= 60; s++) {
        dragPart.pos = [startPos[0] + s * 0.5, startPos[1], startPos[2]];
        const c0 = process.cpuUsage();
        prev = build(dragSpec, parts, { meshes, mode: 'fast', arrange: false, style, prev });
        const cpu = process.cpuUsage(c0);
        stepCpuMs.push(cpu.user / 1000);
      }
      stepCpuMs.sort((a, b) => a - b);
      const p95 = stepCpuMs[Math.floor(stepCpuMs.length * 0.95)];
      console.log(`  drag ${showcaseName.padEnd(14)} ${style.padEnd(11)} med=${stepCpuMs[30].toFixed(2)}ms p95=${p95.toFixed(2)}ms`);
      if (!shard.skipTime) {
        assert.ok(p95 < 16.0, `${showcaseName}/${style} drag p95 ${p95.toFixed(1)} ms >= 16 ms`);
      }
    }

    // Distinctness checks
    const compactArea = xyFootprintArea(byStyle.get('compact')!);
    const arcsArea = xyFootprintArea(byStyle.get('arcs')!);
    assert.ok(compactArea < arcsArea * 0.85, `${showcaseName}: compact area (${compactArea.toFixed(0)}) must be smaller than arcs (${arcsArea.toFixed(0)})`);
    assert.ok(maxWireZ(byStyle.get('hoop')!) > maxWireZ(byStyle.get('minimal')!) + 15, `${showcaseName}: hoop must arch high above minimal`);
    assert.ok(maxWireZ(byStyle.get('lighthouse')!) > maxWireZ(byStyle.get('minimal')!) + 15, `${showcaseName}: lighthouse masts must rise high above minimal`);
    assert.ok(maxWireZ(byStyle.get('box')!) > maxWireZ(byStyle.get('minimal')!) + 8, `${showcaseName}: box cube crown must enclose circuit from above`);
  }
}

for (const [index, [name, wish]] of GENERATED_WISHES.entries()) {
  if ((readyIndex.length + index) % shard.total !== shard.part - 1) {
    allCircuits.push({ name, spec: { parts: [], nets: [] } });
    continue;
  }
  const gen = generate(wish, parts);
  assert.equal(gen.ok, true, `${name}: generate failed`);
  if (!gen.ok) continue;
  const batch = layoutBatch(gen.spec, parts, meshes, { baseSeed: 1, count: 1, budgetMs: 1200 });
  allCircuits.push({ name, spec: batch.best.spec });
}

let offeredCount = 0;
let refusedCount = 0;

for (let idx = 0; idx < allCircuits.length; idx++) {
  if (idx % shard.total !== shard.part - 1) continue;
  const { name, spec } = allCircuits[idx];

  for (const style of ALL_ROUTER_STYLES) {
    const suit = styleSuitability(spec, parts, style);
    if (!suit.ok) {
      assert.ok(suit.reason.length >= 12, `${name}/${style}: refusal needs a plain-word reason`);
      refusedCount++;
      continue;
    }

    const built = build(spec, parts, { meshes, mode: 'full', arrange: false, style });
    const dList = dangers(spec, built);
    const press = strength(spec, parts, built);
    const stands = press.length > 0 && press[0].held && !built.faults.some(f => f.kind === 'stand');

    assert.equal(
      built.faults.length,
      0,
      `${name} in style "${style}" had faults:\n  ${built.faults.map(f => `[${f.kind}] ${f.text}`).join('\n  ')}`,
    );
    assert.equal(dList.length, 0, `${name} in style "${style}" had dangers: ${dList.join('; ')}`);
    assert.equal(stands, true, `${name} in style "${style}" did not stand`);
    checkAllBendsRounded(spec, built, parts, `${name}/${style}`);
    offeredCount++;
  }
}

console.log(
  `styles (${shard.part}/${shard.total}): ${offeredCount} offered (circuit, style) builds clean (0 faults, 0 dangers, stands, rounded), ${refusedCount} honestly refused`,
);
