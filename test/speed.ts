// nice -n 10 node test/speed.ts
// Measures fast-drag (p95) and full-release wall-clock times for every ready circuit in public/ready/index.json,
// reported against calm-machine targets (drag 16 ms, release 2500 ms) and failing only at 3x those limits.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as engine from '../src/engine/index.ts';
import type { PartMesh, Parts, Spec, V3 } from '../src/types.ts';

const { build, STYLE_OPTIONS } = engine;
const getWorkCounts = typeof engine.getBuildWorkCounts === 'function' ? engine.getBuildWorkCounts : undefined;

const ROOT = path.resolve(import.meta.dirname, '..');
const DRAG_TARGET_MS = 16.0;
const RELEASE_TARGET_MS = 2500.0;
const FAIL_MULTIPLIER = 3.0;
const DRAG_FAIL_MS = DRAG_TARGET_MS * FAIL_MULTIPLIER;       // 48 ms
const RELEASE_FAIL_MS = RELEASE_TARGET_MS * FAIL_MULTIPLIER; // 7500 ms
const DRAG_STEPS = 40;

const own: Parts = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/parts/index.json'), 'utf8'));
const lib: Parts = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/lib/index.json'), 'utf8'));
const parts: Parts = { ...own, ...lib };
const meshes: Record<string, PartMesh> = {};

function ensureMeshes(spec: Spec) {
  for (const part of spec.parts) {
    if (meshes[part.type]) continue;
    const isOwn = Boolean(own[part.type]);
    const meta = isOwn ? own[part.type] : lib[part.type];
    if (!meta) continue;
    const dir = isOwn ? 'public/parts' : 'public/lib';
    const binPath = path.join(ROOT, dir, `${meta.mesh ?? part.type}.bin`);
    if (!fs.existsSync(binPath)) continue;
    const raw = fs.readFileSync(binPath);
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    meshes[part.type] = {
      pos: new Float32Array(ab, 0, meta.verts * 3),
      idx: new Uint32Array(ab, meta.verts * 12, meta.tris * 3),
      rgb: new Uint8Array(ab, meta.verts * 12 + meta.tris * 12, meta.verts * 3),
    };
  }
}

const readyIndex: { name: string; faults: number; dangers: number }[] = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'public/ready/index.json'), 'utf8'),
);

console.log(
  `Speed check on ${readyIndex.length} ready circuits (load=${os.loadavg()[0].toFixed(1)}, targets: drag <= ${DRAG_TARGET_MS} ms, release <= ${RELEASE_TARGET_MS} ms, fail at ${FAIL_MULTIPLIER}x)`,
);
console.log(
  'Circuit'.padEnd(28) +
  'Drag p95'.padStart(12) +
  'Release'.padStart(12) +
  'A* pops'.padStart(11) +
  '  Note',
);
console.log('-'.repeat(74));

const failures: string[] = [];

for (const entry of readyIndex) {
  const spec: Spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/ready', `${entry.name}.json`), 'utf8'));
  ensureMeshes(spec);

  // Warm one build to populate BVH cache & JIT before timing steady-state drag + release.
  const warm = build(structuredClone(spec), parts, { meshes, mode: 'full', arrange: false });

  // Measure 20 fast drag steps (0.5 mm each, matching main-thread fast drag preview without meshes).
  const dragged = structuredClone(spec);
  const moveIdx = dragged.parts.findIndex(p => !spec.kinetic || p.id !== spec.kinetic.motorPartId);
  const mover = dragged.parts[moveIdx >= 0 ? moveIdx : 0];
  const origPos = [...mover.pos] as [number, number, number];
  let prev = warm;
  const dragTimes: number[] = [];
  for (let step = 1; step <= DRAG_STEPS; step++) {
    mover.pos = [origPos[0] + step * 0.5, origPos[1], origPos[2]];
    const t0 = performance.now();
    prev = build(dragged, parts, { mode: 'fast', arrange: false, prev });
    dragTimes.push(performance.now() - t0);
  }
  dragTimes.sort((a, b) => a - b);
  const dragP95 = dragTimes[Math.floor((dragTimes.length - 1) * 0.95)];

  // Measure full release build (with meshes, matching worker full build on mouse-up).
  mover.pos = origPos;
  const tRel = performance.now();
  const released = build(dragged, parts, { meshes, mode: 'full', arrange: false, prev });
  const releaseMs = performance.now() - tRel;
  assert.ok(!released.timedOut, `${entry.name}: release build hit 20 s safety timeout`);

  const notes: string[] = [];
  if (dragP95 > DRAG_TARGET_MS) notes.push(`drag>${DRAG_TARGET_MS}ms`);
  if (releaseMs > RELEASE_TARGET_MS) notes.push(`release>${RELEASE_TARGET_MS}ms`);
  if (dragP95 > DRAG_FAIL_MS) {
    failures.push(`${entry.name}: drag p95 ${dragP95.toFixed(1)} ms > ${DRAG_FAIL_MS} ms (3x limit)`);
  }
  if (releaseMs > RELEASE_FAIL_MS) {
    failures.push(`${entry.name}: release ${releaseMs.toFixed(0)} ms > ${RELEASE_FAIL_MS} ms (3x limit)`);
  }

  console.log(
    entry.name.padEnd(28) +
    `${dragP95.toFixed(1)} ms`.padStart(12) +
    `${releaseMs.toFixed(0)} ms`.padStart(12) +
    String(released.work?.astarPops ?? 0).padStart(11) +
    `  ${notes.length ? notes.join(', ') : 'ok'}`,
  );
}

// 50-part drag guard across every offered style: deterministic work ceilings plus generous wall-clock caps
// so large-circuit drag pauses cannot silently return.
const LARGE_DRAG_STEPS = 40;
const LARGE_MEDIAN_FAIL_MS = 35.0;
const LARGE_P95_FAIL_MS = 75.0;
const LARGE_MAX_KA_MED = 25_000;
const LARGE_MAX_KA_WORST = 50_000;
const LARGE_MAX_ROUNDED_MED = 14;
const LARGE_MAX_ROUTED_MED = 12;
const LARGE_MAX_BM_PAIRS_MED = 220;

function makeLargeBankSpec(channelCount: number): Spec {
  const spec: Spec = {
    title: `${channelCount}-channel 555 LED bank`,
    units: 'mm',
    defaults: { lead_len_mm: 5, wire_dia_mm: 1.0, bend_radius_mm: 2.0 },
    config: { placed: true },
    parts: [
      { id: 'pwr', type: 'power', pos: [-70, 0, 0], rot: [0, 0, 360], label: '5V' },
      { id: 'sw1', type: 'button', pos: [-45, 0, 0], rot: [0, 0, 360], label: 'Switch' },
      { id: 'u1', type: 'ne555', pos: [-15, 0, 0], rot: [0, 0, 360], label: 'NE555' },
      { id: 'rt1', type: 'resistor', pos: [-25, 22, 0], rot: [0, 0, 360], label: '10k' },
      { id: 'rt2', type: 'resistor', pos: [-5, 22, 0], rot: [0, 0, 360], label: '100k' },
      { id: 'ct1', type: 'ecap', pos: [-25, -22, 0], rot: [0, 0, 360], label: '10uF' },
      { id: 'cb1', type: 'cerc', pos: [-5, -22, 0], rot: [0, 0, 360], label: '100nF' },
    ],
    nets: [
      { name: 'v5', pins: [['pwr', '5.0V'], ['sw1', 'leg0']] },
      { name: 'vcc', pins: [['sw1', 'leg1'], ['u1', 'Vcc Supply Voltage'], ['u1', 'Reset'], ['rt1', 'Pin 0']] },
      { name: 'gnd', pins: [['pwr', 'GND'], ['u1', 'Ground'], ['ct1', '-'], ['cb1', '1']] },
      { name: 'dis', pins: [['u1', 'Discharge'], ['rt1', 'Pin 1'], ['rt2', 'Pin 0']] },
      { name: 'thr', pins: [['u1', 'Threshold'], ['u1', 'Trigger'], ['rt2', 'Pin 1'], ['ct1', '+']] },
      { name: 'ctrl', pins: [['u1', 'Control Voltage'], ['cb1', '0']] },
      { name: 'out', pins: [['u1', 'Output']] },
    ],
  };
  const cols = Math.ceil(channelCount / 2);
  for (let i = 0; i < channelCount; i++) {
    const row = Math.floor(i / cols);
    const col = i % cols;
    const x = 18 + col * 18;
    const y = row === 0 ? 22 : -22;
    const rid = `r${i + 1}`;
    const did = `d${i + 1}`;
    spec.parts.push({ id: rid, type: 'resistor', pos: [x, y + (row === 0 ? -9 : 9), 0], rot: [0, 0, 90], label: '330R' });
    spec.parts.push({ id: did, type: 'led', pos: [x, y + (row === 0 ? 9 : -9), 0], rot: [0, 0, 360], label: 'LED' });
    (i % 2 === 0 ? spec.nets.find(n => n.name === 'out')! : spec.nets.find(n => n.name === 'vcc')!).pins.push([rid, 'Pin 0']);
    spec.nets.push({ name: `led_${i + 1}`, pins: [[rid, 'Pin 1'], [did, 'anode']] });
    spec.nets.find(n => n.name === 'gnd')!.pins.push([did, 'cathode']);
  }
  return spec;
}

const largeBase = makeLargeBankSpec(22); // 51 parts, 29 nets
ensureMeshes(largeBase);
console.log(
  `\n50-part drag guard (${largeBase.parts.length} parts, ${largeBase.nets.length} nets, ${LARGE_DRAG_STEPS} steps, ` +
  `limits: med<=${LARGE_MEDIAN_FAIL_MS}ms, p95<=${LARGE_P95_FAIL_MS}ms, kaMed<=${LARGE_MAX_KA_MED}, roundedMed<=${LARGE_MAX_ROUNDED_MED})`,
);
console.log(
  'Style'.padEnd(14) +
  'Med ms'.padStart(10) +
  'p95 ms'.padStart(10) +
  'Max ms'.padStart(10) +
  'KA med'.padStart(10) +
  'Rnd med'.padStart(9) +
  'BmPair'.padStart(9),
);
console.log('-'.repeat(74));

const medianOf = (values: number[]): number => {
  const s = [...values].sort((a, b) => a - b);
  return s[s.length >> 1];
};

for (const { id: style } of STYLE_OPTIONS) {
  const spec = structuredClone(largeBase);
  spec.config = { ...(spec.config ?? {}), placed: true, style };
  const mover = spec.parts.find(p => p.id === 'u1')!;
  const origPos: V3 = [...mover.pos];

  let prev = build(spec, parts, { meshes, mode: 'full', arrange: false, style });
  assert.ok(!prev.timedOut, `51p/${style}: initial full build timed out`);
  assert.equal(prev.faults.length, 0, `51p/${style}: initial full build had ${prev.faults.length} faults`);

  const times: number[] = [];
  const kaChecks: number[] = [];
  const roundedCounts: number[] = [];
  const routedCounts: number[] = [];
  const bmPairs: number[] = [];

  for (let step = 1; step <= LARGE_DRAG_STEPS; step++) {
    mover.pos = [origPos[0] + step * 1.2, origPos[1] + Math.sin(step * 0.28) * 12, origPos[2]];
    const t0 = performance.now();
    prev = build(spec, parts, { meshes, mode: 'fast', arrange: false, style, prev, moved: [mover.id] });
    times.push(performance.now() - t0);
    const counts = getWorkCounts?.(prev);
    if (counts) {
      kaChecks.push(counts.keepApartEdgeChecks);
      roundedCounts.push(counts.netsRounded);
      routedCounts.push(counts.netsRouted);
      bmPairs.push(counts.bareMetalNetPairs);
    }
  }

  const sortedTimes = [...times].sort((a, b) => a - b);
  const medMs = sortedTimes[sortedTimes.length >> 1];
  const p95Ms = sortedTimes[Math.floor((sortedTimes.length - 1) * 0.95)];
  const maxMs = sortedTimes[sortedTimes.length - 1];
  const kaMed = kaChecks.length > 0 ? medianOf(kaChecks) : -1;
  const kaMax = kaChecks.length > 0 ? Math.max(...kaChecks) : -1;
  const rndMed = roundedCounts.length > 0 ? medianOf(roundedCounts) : -1;
  const rteMed = routedCounts.length > 0 ? medianOf(routedCounts) : -1;
  const bmMed = bmPairs.length > 0 ? medianOf(bmPairs) : -1;

  console.log(
    style.padEnd(14) +
    medMs.toFixed(1).padStart(10) +
    p95Ms.toFixed(1).padStart(10) +
    maxMs.toFixed(1).padStart(10) +
    (kaMed >= 0 ? String(kaMed) : 'n/a').padStart(10) +
    (rndMed >= 0 ? String(rndMed) : 'n/a').padStart(9) +
    (bmMed >= 0 ? String(bmMed) : 'n/a').padStart(9),
  );

  if (medMs > LARGE_MEDIAN_FAIL_MS) {
    failures.push(`51p/${style}: drag median ${medMs.toFixed(1)} ms > ${LARGE_MEDIAN_FAIL_MS} ms`);
  }
  if (p95Ms > LARGE_P95_FAIL_MS) {
    failures.push(`51p/${style}: drag p95 ${p95Ms.toFixed(1)} ms > ${LARGE_P95_FAIL_MS} ms`);
  }
  if (kaChecks.length > 0) {
    if (kaMed > LARGE_MAX_KA_MED) {
      failures.push(`51p/${style}: median keepApartEdgeChecks ${kaMed} > ${LARGE_MAX_KA_MED}`);
    }
    if (kaMax > LARGE_MAX_KA_WORST) {
      failures.push(`51p/${style}: max keepApartEdgeChecks ${kaMax} > ${LARGE_MAX_KA_WORST}`);
    }
    if (style !== 'box' && rndMed > LARGE_MAX_ROUNDED_MED) {
      failures.push(`51p/${style}: median netsRounded ${rndMed} > ${LARGE_MAX_ROUNDED_MED}`);
    }
    if (rteMed > LARGE_MAX_ROUTED_MED) {
      failures.push(`51p/${style}: median netsRouted ${rteMed} > ${LARGE_MAX_ROUTED_MED}`);
    }
    if (bmMed > LARGE_MAX_BM_PAIRS_MED) {
      failures.push(`51p/${style}: median bareMetalNetPairs ${bmMed} > ${LARGE_MAX_BM_PAIRS_MED}`);
    }
  }
}

if (failures.length > 0) {
  console.error(`\nspeed FAILURES (${failures.length}):`);
  for (const f of failures) console.error('  -', f);
  process.exit(1);
}
console.log(`\nspeed: all ${readyIndex.length} ready circuits + 51-part guard across ${STYLE_OPTIONS.length} styles passed`);
