// node test/pressure-regressions.ts: small regression cases for every failure found under pressure testing.
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { build } from '../src/engine/index.ts';
import { between } from '../src/glide.ts';
import { buildCatalog, decodePartMesh } from '../src/parts-library.ts';
import type { PartMesh, Spec } from '../src/types.ts';

const own = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
const lib = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
const catalog = buildCatalog(own, lib);
const blink = JSON.parse(fs.readFileSync('test/circuits/555-blink-3d.json', 'utf8')) as Spec;

function loadMeshesFor(spec: Spec): Record<string, PartMesh> {
  const out: Record<string, PartMesh> = {};
  for (const part of spec.parts) {
    if (out[part.type]) continue;
    const entry = catalog.byId[part.type];
    if (!entry) continue;
    const bytes = fs.readFileSync(path.join('public', entry.meshUrl));
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    out[part.type] = decodePartMesh(buffer, entry.meta);
  }
  return out;
}

const blinkMeshes = loadMeshesFor(blink);

// 1. Far-apart part (1000 mm away) must not blow up GRID_POOL memory or time out.
{
  const far = structuredClone(blink);
  far.parts[0].pos = [1000, 1000, 200];
  // Count memory that stays in use, not garbage the collector has not reached yet.
  setFlagsFromString('--expose-gc');
  const collectGarbage: () => void = runInNewContext('gc');
  collectGarbage();
  const beforeAb = process.memoryUsage().arrayBuffers;
  const built = build(far, catalog.metas, { meshes: blinkMeshes, mode: 'full', arrange: false });
  collectGarbage();
  const abGrowthMb = (process.memoryUsage().arrayBuffers - beforeAb) / (1024 * 1024);
  assert(!built.timedOut, 'far-apart build hit 20 s safety timeout');
  assert((built.work?.astarPops ?? 0) <= 1_200_000, `far-apart build used too much work: ${built.work?.astarPops} pops`);
  assert(abGrowthMb < 80, `far-apart build grew arrayBuffers by ${abGrowthMb.toFixed(1)} MB`);
  console.log(`far-apart build keeps ${abGrowthMb.toFixed(1)} MB`);
  for (const net of built.nets) {
    for (const path of net.paths) {
      for (const pt of path) assert(pt.every(Number.isFinite), 'far-apart path contains NaN');
    }
  }
}

// 2. Single part with zero nets must not throw or produce NaN.
{
  const single: Spec = {
    title: 'single-part',
    defaults: { wire_dia_mm: 1 },
    config: { placed: true },
    parts: [structuredClone(blink.parts[0])],
    nets: [],
  };
  const built = build(single, catalog.metas, { meshes: blinkMeshes, mode: 'full', arrange: false });
  assert.equal(built.parts.length, 1);
  assert(built.parts[0].pos.every(Number.isFinite));
}

// 3. Exact overlapping parts (same position and tilted) must report an 'overlap' fault,
//    and never emit 1-point degenerate wire paths when two pins share the same grid node.
{
  const overlapSpec: Spec = {
    title: 'exact-overlap',
    defaults: { wire_dia_mm: 1 },
    config: { placed: true },
    parts: [
      { id: 'r1', type: 'resistor', pos: [0, 0, 0], rot: [0, 0, 360] },
      { id: 'r2', type: 'resistor', pos: [0, 0, 0], rot: [0, 0, 360] },
    ],
    nets: [
      { name: 'GND', pins: [['r1', '1'], ['r2', '1']] },
      { name: 'SIG', pins: [['r1', '2'], ['r2', '2']] },
    ],
  };
  for (const rot of [[0, 0, 360], [45, 30, 60]] as const) {
    const testSpec = structuredClone(overlapSpec);
    testSpec.parts[1].rot = [...rot];
    const built = build(testSpec, catalog.metas, { meshes: blinkMeshes, mode: 'full', arrange: false });
    assert(built.faults.some(f => f.kind === 'overlap'), 'overlapping resistors must report overlap fault');
    for (const net of built.nets) {
      for (const path of net.paths) {
        assert(path.length >= 2, `net ${net.name} emitted degenerate path of length ${path.length}`);
      }
    }
  }
}

// 4. Glide between() must never throw on 0-point or 1-point paths.
{
  const p0: [number, number, number] = [0, 0, 0];
  const p1: [number, number, number] = [10, 0, 0];
  assert.equal(between([p0], [p0, p1], 0.5).length, 2);
  assert.equal(between([], [p0, p1], 0.5).length, 2);
}

console.log('pressure-regressions: all passed');
