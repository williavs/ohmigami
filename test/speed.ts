// nice -n 10 node test/speed.ts
// Measures fast-drag (p95) and full-release wall-clock times for every ready circuit in public/ready/index.json,
// reported against calm-machine targets (drag 16 ms, release 2500 ms) and failing only at 3x those limits.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from '../src/engine/index.ts';
import type { PartMesh, Parts, Spec } from '../src/types.ts';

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

if (failures.length > 0) {
  console.error(`\nspeed FAILURES (${failures.length}):`);
  for (const f of failures) console.error('  -', f);
  process.exit(1);
}
console.log(`\nspeed: all ${readyIndex.length} ready circuits within 3x limits`);
