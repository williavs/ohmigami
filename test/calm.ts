import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Built, Fault, PartMesh, Parts, RouterStyle, Spec, V3 } from '../src/types.ts';
import { build } from '../src/engine/index.ts';
import { segMinDist } from '../src/engine/routing.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const PARTS_DIR = path.join(ROOT, 'public', 'parts');
const SPECS_DIR = path.join(ROOT, 'test', 'specs');

const DRAG_STEPS = 80;
const LINEAR_STEP_MM = 0.5;
const ROTATE_STEP_DEG = 3.0;
const JUMP_LIMIT_MM = 5.0;
const MAX_JUMPS = 4;

const FAST_SPEC_NAMES = new Set(['555-blink', 'led-flasher', 'pico-triple-blink']);
const FAST_P95_LIMIT_MS = 16.0;
const FAST_MAX_LIMIT_MS = 50.0;
const OTHER_P95_LIMIT_MS = 50.0;

const TEST_STYLES: RouterStyle[] = ['minimal', 'arcs'];

type DragCase = { spec: string; partId: string };
const DRAG_CASES: DragCase[] = [
  { spec: '555-blink', partId: 'u1' },
  { spec: '555-blink', partId: 'c1' },
  { spec: '555-blink', partId: 'd1' },
  { spec: 'led-flasher', partId: 'q1' },
  { spec: 'led-array', partId: 'd1' },
  { spec: 'pico-triple-blink', partId: 'd1' },
];

type MotionKind = 'X' | 'Y' | 'Z' | 'rotX';
const MOTIONS: MotionKind[] = ['X', 'Y', 'Z', 'rotX'];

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

/** Exact symmetric Hausdorff distance from lab/drag.ts (1 mm arc-length sampling to segments). */
function samplePaths(paths: V3[][]): V3[] {
  const points: V3[] = [];
  for (const poly of paths) {
    for (let idx = 1; idx < poly.length; idx++) {
      const a = poly[idx - 1];
      const b = poly[idx];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      const steps = Math.max(1, Math.ceil(len));
      for (let step = 0; step <= steps; step++) {
        const frac = step / steps;
        points.push([
          a[0] + (b[0] - a[0]) * frac,
          a[1] + (b[1] - a[1]) * frac,
          a[2] + (b[2] - a[2]) * frac,
        ]);
      }
    }
  }
  return points;
}

function wirePathsFarMm(pathsA: V3[][], pathsB: V3[][]): number {
  let worst = 0;
  for (const [source, target] of [[pathsA, pathsB], [pathsB, pathsA]] as [V3[][], V3[][]][]) {
    for (const pt of samplePaths(source)) {
      let best = Infinity;
      for (const poly of target) {
        for (let idx = 1; idx < poly.length; idx++) {
          const dist = segMinDist(pt, pt, poly[idx - 1], poly[idx]);
          if (dist < best) best = dist;
        }
      }
      if (best > worst) worst = best;
    }
  }
  return worst;
}

function maxNetJumpMm(prev: Built, next: Built): number {
  let worst = 0;
  const prevByName = new Map(prev.nets.map(n => [n.name, n]));
  for (const nextNet of next.nets) {
    const prevNet = prevByName.get(nextNet.name);
    if (!prevNet) continue;
    const dist = wirePathsFarMm(nextNet.paths, prevNet.paths);
    if (dist > worst) worst = dist;
  }
  return worst;
}

function faultSignature(fault: Fault): string {
  const nets = [...fault.nets].sort().join(',');
  const parts = [...fault.parts].sort().join(',');
  return `${fault.kind}|${nets}|${parts}`;
}

function extraFaultsAfterRelease(released: Built, fresh: Built): Fault[] {
  const freshCounts = new Map<string, number>();
  for (const fault of fresh.faults) {
    const sig = faultSignature(fault);
    freshCounts.set(sig, (freshCounts.get(sig) ?? 0) + 1);
  }
  const leftover: Fault[] = [];
  for (const fault of released.faults) {
    const sig = faultSignature(fault);
    const avail = freshCounts.get(sig) ?? 0;
    if (avail > 0) {
      freshCounts.set(sig, avail - 1);
    } else {
      leftover.push(fault);
    }
  }
  return leftover;
}

function preparePlacedSpec(specName: string, parts: Parts, meshes: Record<string, PartMesh>, style: RouterStyle): Spec {
  const raw: Spec = JSON.parse(fs.readFileSync(path.join(SPECS_DIR, `${specName}-3d.json`), 'utf8'));
  const arranged = build(raw, parts, { meshes, mode: 'full', arrange: true, style });
  const placed: Spec = structuredClone(raw);
  placed.config = { ...(placed.config ?? {}), placed: true };
  for (const sp of placed.parts) {
    const bp = arranged.parts.find(q => q.id === sp.id);
    if (bp) {
      sp.pos = [...bp.pos];
      sp.rot = [...bp.rot];
    }
  }
  return placed;
}

function main(): void {
  const rawArgs = process.argv.slice(2);
  let shardPart = 1;
  let shardTotal = 1;
  let skipTiming = false;
  const filters: string[] = [];
  for (const arg of rawArgs) {
    const m = arg.match(/^(\d+)\/(\d+)$/);
    if (m) {
      shardPart = Number(m[1]);
      shardTotal = Number(m[2]);
      if (shardTotal > 1) skipTiming = true; // measure wall-clock time only when a single process runs
    } else if (arg === '--check-time') {
      skipTiming = false;
    } else if (arg === '--skip-time') {
      skipTiming = true;
    } else {
      filters.push(arg);
    }
  }
  const { parts, meshes } = loadParts();
  const cases = DRAG_CASES.filter(
    c => filters.length === 0 || filters.some(q => c.spec.includes(q) || c.partId === q),
  );
  let taskIndex = 0;
  if (cases.length === 0) {
    console.error(`No calm cases matched filters: ${filters.join(', ')}`);
    process.exit(1);
  }

  const failures: string[] = [];

  const loadStr = () => `load=${os.loadavg()[0].toFixed(1)}`;
  for (const style of TEST_STYLES) {
    console.log(`\n=== CALM DRAG TEST: style=${style} (limits: jumps<=${MAX_JUMPS}, p95<${FAST_P95_LIMIT_MS}ms, max<=${FAST_MAX_LIMIT_MS}ms, ${loadStr()}) ===`);
    console.log(
      'spec'.padEnd(19) +
      'part'.padEnd(6) +
      'move'.padEnd(6) +
      'jumps'.padStart(7) +
      'medMs'.padStart(8) +
      'p95Ms'.padStart(8) +
      'maxMs'.padStart(8) +
      '  release',
    );

    for (const dragCase of cases) {
      let basePlaced: Spec | undefined;

      for (const motion of MOTIONS) {
        const myTask = taskIndex++;
        if (myTask % shardTotal !== shardPart - 1) continue;
        basePlaced ??= preparePlacedSpec(dragCase.spec, parts, meshes, style);
        const spec: Spec = structuredClone(basePlaced);
        const targetPart = spec.parts.find(p => p.id === dragCase.partId);
        if (!targetPart) {
          failures.push(`${style}/${dragCase.spec}/${dragCase.partId}: part not found`);
          continue;
        }
        const startPos: V3 = [...targetPart.pos];
        const startRot: V3 = targetPart.rot ? [...targetPart.rot] : [0, 0, 0];

        // Start from a full build at step 0 (mirrors user opening the sculpture before grabbing a part)
        let prev = build(spec, parts, { meshes, mode: 'full', arrange: false, style });
        const stepTimesMs: number[] = [];
        let jumps = 0;

        for (let step = 1; step <= DRAG_STEPS; step++) {
          if (motion === 'X') targetPart.pos = [startPos[0] + step * LINEAR_STEP_MM, startPos[1], startPos[2]];
          else if (motion === 'Y') targetPart.pos = [startPos[0], startPos[1] + step * LINEAR_STEP_MM, startPos[2]];
          else if (motion === 'Z') targetPart.pos = [startPos[0], startPos[1], startPos[2] + step * LINEAR_STEP_MM];
          else targetPart.rot = [startRot[0] + step * ROTATE_STEP_DEG, startRot[1], startRot[2]];

          const t0 = performance.now();
          const cur = build(spec, parts, { meshes, mode: 'fast', arrange: false, style, prev });
          stepTimesMs.push(performance.now() - t0);

          if (maxNetJumpMm(prev, cur) > JUMP_LIMIT_MM) jumps++;
          prev = cur;
        }

        // Release in full mode and verify no fault remains that a fresh build does not have
        const released = build(spec, parts, { meshes, mode: 'full', arrange: false, style, prev });
        const fresh = build(spec, parts, { meshes, mode: 'full', arrange: false, style });
        const extraFaults = extraFaultsAfterRelease(released, fresh);

        const sorted = [...stepTimesMs].sort((a, b) => a - b);
        const medianMs = sorted[sorted.length >> 1];
        const p95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
        const maxMs = sorted[sorted.length - 1];

        const relStatus = extraFaults.length === 0 ? 'clean' : `EXTRA(${extraFaults.length})`;
        console.log(
          dragCase.spec.padEnd(19) +
          dragCase.partId.padEnd(6) +
          motion.padEnd(6) +
          `${jumps}/${DRAG_STEPS}`.padStart(7) +
          medianMs.toFixed(1).padStart(8) +
          p95Ms.toFixed(1).padStart(8) +
          maxMs.toFixed(1).padStart(8) +
          '  ' + relStatus,
        );

        if (jumps > MAX_JUMPS) {
          failures.push(`${style}/${dragCase.spec}/${dragCase.partId}/${motion}: jumps=${jumps}/${DRAG_STEPS} > ${MAX_JUMPS}`);
        }
        if (!skipTiming && FAST_SPEC_NAMES.has(dragCase.spec)) {
          if (p95Ms >= FAST_P95_LIMIT_MS) {
            failures.push(`${style}/${dragCase.spec}/${dragCase.partId}/${motion}: p95=${p95Ms.toFixed(1)} ms >= ${FAST_P95_LIMIT_MS} ms (${loadStr()})`);
          }
          if (maxMs > FAST_MAX_LIMIT_MS) {
            failures.push(`${style}/${dragCase.spec}/${dragCase.partId}/${motion}: max=${maxMs.toFixed(1)} ms > ${FAST_MAX_LIMIT_MS} ms (${loadStr()})`);
          }
        } else if (!skipTiming && p95Ms >= OTHER_P95_LIMIT_MS) {
          failures.push(`${style}/${dragCase.spec}/${dragCase.partId}/${motion}: p95=${p95Ms.toFixed(1)} ms >= ${OTHER_P95_LIMIT_MS} ms (${loadStr()})`);
        }
        if (extraFaults.length > 0) {
          failures.push(
            `${style}/${dragCase.spec}/${dragCase.partId}/${motion}: release left extra fault(s): ` +
              extraFaults.map(f => `[${f.kind}] ${f.text}`).join('; '),
          );
        }
      }
    }
  }

  if (failures.length > 0) {
    console.log(`\nFAILURES (${failures.length}):`);
    for (const msg of failures) console.log(`  - ${msg}`);
    process.exit(1);
  }

  console.log('\nALL CALM TESTS PASSED');
}

main();
