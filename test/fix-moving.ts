// nice -n 10 node test/fix-moving.ts
// Verifies Fix it on every moving sculpture:
// 1. Push the USB-C socket and one LED +6 mm in X on each of the 6 moving sculptures.
//    Fix it must never end with more faults than it started with, stay within the work limit,
//    and end with 0 faults (verified by full build) or a true plain reason.
// 2. Push USB-C into an explicit body overlap on Carousel and Ferris wheel: Fix it must cure it to 0 faults
//    without moving the motor (m1).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build } from '../src/engine/index.ts';
import { DEFAULT_FIX_MAX_TRIES, searchFix, type FixProgress } from '../src/fix.ts';
import type { PartMesh, Parts, Spec } from '../src/types.ts';

function loadCatalogAndMeshes(): { parts: Parts; meshes: Record<string, PartMesh> } {
  const own: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
  const lib: Parts = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
  const parts: Parts = { ...own, ...lib };
  const meshes: Record<string, PartMesh> = {};
  for (const [dir, tbl] of [['public/parts', own], ['public/lib', lib]] as const) {
    for (const [type, meta] of Object.entries(tbl)) {
      const f = `${dir}/${meta.mesh ?? type}.bin`;
      if (!fs.existsSync(f)) continue;
      const raw = fs.readFileSync(f);
      const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
      meshes[type] = {
        pos: new Float32Array(ab, 0, meta.verts * 3),
        idx: new Uint32Array(ab, meta.verts * 12, meta.tris * 3),
        rgb: new Uint8Array(ab, meta.verts * 12 + meta.tris * 12, meta.verts * 3),
      };
    }
  }
  return { parts, meshes };
}

function runFixToCompletion(
  spec: Spec,
  parts: Parts,
  meshes: Record<string, PartMesh>,
): FixProgress {
  const gen = searchFix(spec, parts, meshes);
  let step = gen.next();
  let last: FixProgress | undefined;
  while (!step.done) {
    last = step.value;
    step = gen.next();
  }
  return step.value ?? last!;
}

const { parts, meshes } = loadCatalogAndMeshes();
const MOVERS = [
  'carousel-3d',
  'ferris-wheel-3d',
  'flapping-bird-3d',
  'oil-rig-3d',
  'helicopter-3d',
  'servo-gate-3d',
  'radar-3d',
  'rocket-pad-3d',
];

let totalFixed = 0;

for (const slug of MOVERS) {
  const base: Spec = JSON.parse(fs.readFileSync(`public/ready/${slug}.json`, 'utf8'));
  const pushed: Spec = structuredClone(base);
  const pwr = pushed.parts.find(p => p.id === 'bat1' || p.id === 'usb1');
  assert.ok(pwr?.pos, `${slug}: missing bat1/usb1`);
  pwr.pos[0] += 6;
  const led = pushed.parts.find(p => p.type === 'led');
  assert.ok(led?.pos, `${slug}: missing LED`);
  led.pos[0] += 6;

  const t0 = performance.now();
  const out = runFixToCompletion(pushed, parts, meshes);
  const secs = ((performance.now() - t0) / 1000).toFixed(1);

  assert.ok(
    out.faultsAfter <= out.faultsBefore,
    `${slug}: Fix it made faults worse (${out.faultsBefore} -> ${out.faultsAfter})`,
  );
  assert.ok(
    out.tries <= DEFAULT_FIX_MAX_TRIES + 6,
    `${slug}: exceeded work cap (${out.tries} > ${DEFAULT_FIX_MAX_TRIES + 6})`,
  );

  const finalBuilt = build(out.spec, parts, { meshes, mode: 'full', arrange: false });
  assert.ok(
    finalBuilt.faults.length <= out.faultsBefore,
    `${slug}: final full build has ${finalBuilt.faults.length} faults > ${out.faultsBefore} before`,
  );

  if (out.faultsAfter === 0) {
    assert.equal(
      finalBuilt.faults.length,
      0,
      `${slug}: Fix it reported 0 faults, but final full build has: ${finalBuilt.faults.map(f => f.text).join('; ')}`,
    );
    totalFixed++;
  } else {
    assert.ok(out.reason && out.reason.length > 10, `${slug}: remaining faults must carry a plain reason`);
  }

  // Helicopter +6 mm push on led_cockpit produces a real open fault that Fix it must cure completely!
  if (slug === 'helicopter-3d') {
    assert.ok(out.faultsBefore >= 1, 'helicopter +6 mm LED push must produce a real fault to fix');
    assert.equal(out.faultsAfter, 0, `helicopter +6 mm push must be cured to 0 faults (got ${out.faultsAfter}: ${out.reason ?? ''})`);
  }

  // Motor / servo mechanical anchor must never be moved when electronics can fix it
  const motorId = (base.kinetic as { motorPartId: string }).motorPartId;
  const motorMove = out.moved.find(m => m.id === motorId);
  assert.equal(motorMove, undefined, `${slug}: Fix it must not move kinetic anchor ${motorId}`);

  console.log(
    `  ${slug.padEnd(18)} +6mm USB&LED: ${out.faultsBefore} -> ${out.faultsAfter} faults in ${out.tries} tries (${secs}s) moved=[${out.moved.map(m => `${m.id}:${m.mm.toFixed(1)}mm`).join(', ')}]`,
  );
}

// 2. Explicit overlap collision repair on Carousel and Ferris wheel (push usb1 +20 mm right onto sw1)
for (const slug of ['carousel-3d', 'ferris-wheel-3d']) {
  const base: Spec = JSON.parse(fs.readFileSync(`public/ready/${slug}.json`, 'utf8'));
  const collided: Spec = structuredClone(base);
  const mover = collided.parts.find(p => p.id === 'sw_pwr' || p.id === 'usb1')!;
  const sw = collided.parts.find(p => p.id === 'spd1' || p.id === 'sw1')!;
  mover.pos[0] = sw.pos[0] - (sw.id === 'spd1' ? 14 : 4); // overlaps speed board / switch body!

  const t0 = performance.now();
  const out = runFixToCompletion(collided, parts, meshes);
  const secs = ((performance.now() - t0) / 1000).toFixed(1);
  assert.ok(out.faultsBefore >= 1, `${slug} overlap must start with >= 1 fault`);
  assert.equal(out.faultsAfter, 0, `${slug} overlap must be cured to 0 faults (got ${out.faultsAfter}: ${out.reason ?? ''})`);

  const finalBuilt = build(out.spec, parts, { meshes, mode: 'full', arrange: false });
  assert.equal(finalBuilt.faults.length, 0, `${slug} repaired layout must build cleanly with 0 faults`);
  assert.equal(out.moved.find(m => m.id === 'm1'), undefined, `${slug}: must not move motor m1`);

  console.log(
    `  ${slug.padEnd(18)} overlap fix:  ${out.faultsBefore} -> ${out.faultsAfter} faults in ${out.tries} tries (${secs}s) moved=[${out.moved.map(m => `${m.id}:${m.mm.toFixed(1)}mm`).join(', ')}]`,
  );
}

console.log(`fix-moving: all ${MOVERS.length} movers (+6mm USB & LED: ${totalFixed}/${MOVERS.length} at 0 faults) + 2 overlap repairs passed.`);
