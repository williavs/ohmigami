// node test/moving-lights-path.ts
// Walks the current path through physically touching metal (<= 0.1 mm surface-to-surface + bearing slip contacts)
// for every moving light on helicopter-3d and ferris-wheel-3d across full 360-degree rotation:
//   supply (+) -> fuse -> switch -> PTC -> wiper/tower -> slip contact -> COB stick (A -> K)
//   -> series mid wire -> blade/seat resistor (1 -> 2) -> return slip contact -> ground -> supply (-).
// Also proves that the pre-fix open helicopter rotor (dangling resistor legs + unjoined COB outer tab) FAILS both
// the strict 0.1 mm pin/leg audit and the current-path walker.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build, findLooseWireFaults } from '../src/engine/index.ts';
import { evaluateKineticPoseAt, walkMovingLightCurrentPaths } from '../src/kinetic/index.ts';
import { decodeMesh, placeParts } from '../src/guide/design.ts';
import type { PartMesh, Parts, Spec } from '../src/types.ts';

const own: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
const lib: Parts = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
const parts: Parts = { ...own, ...lib };
const meshes: Record<string, PartMesh> = {};
for (const [dir, tbl] of [['public/parts', own], ['public/lib', lib]] as const) {
  for (const [type, meta] of Object.entries(tbl)) {
    const f = `${dir}/${meta.mesh ?? type}.bin`;
    if (!fs.existsSync(f)) continue;
    const raw = fs.readFileSync(f);
    meshes[type] = decodeMesh(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer, meta);
  }
}

// 1. Negative proof: pre-fix helicopter rotor (no blade_mid wires, resistor legs dangling below blade) MUST FAIL
//    both findLooseWireFaults and walkMovingLightCurrentPaths.
{
  const heliSpec: Spec = placeParts(JSON.parse(fs.readFileSync('public/ready/helicopter-3d.json', 'utf8')), parts, meshes);
  const heliBuilt = build(heliSpec, parts, { meshes, mode: 'full', arrange: false });
  assert.ok(heliBuilt.kinetic);
  const brokenKinetic = structuredClone(heliBuilt.kinetic);
  brokenKinetic.restPose.movingBodies = brokenKinetic.restPose.movingBodies
    .filter(mb => !mb.id.startsWith('helicopter-blade-'))
    .map(mb => {
      if (mb.id === 'helicopter-rotor-plus') {
        return {
          ...mb,
          mountedLeds: mb.mountedLeds?.map(ml => ({ ...ml, pinNets: undefined })),
          mountedParts: mb.mountedParts?.map(mp => ({
            ...mp,
            position: [mp.position[0], mp.position[1], mp.position[2] + 3.0],
            pinNets: undefined,
          })),
        };
      }
      return mb;
    });

  const workParts = heliBuilt.parts.map(p => ({ ...p, wbox3: p.box, meta: parts[p.type] }));
  const brokenFaults = findLooseWireFaults(heliSpec, heliBuilt.nets, heliBuilt.supports, workParts, brokenKinetic, meshes, undefined, parts);
  assert.ok(
    brokenFaults.some(f => f.text.includes('blade_led_1') && f.text.includes('leg K')),
    `Pre-fix open blade LED outer tab MUST fail strict audit (got: ${brokenFaults.map(f => f.text).join(' | ')})`,
  );
  assert.ok(
    brokenFaults.some(f => f.text.includes('blade_r_1')),
    `Pre-fix dangling blade resistor legs MUST fail strict audit (got: ${brokenFaults.map(f => f.text).join(' | ')})`,
  );

  const brokenTraces = walkMovingLightCurrentPaths(heliSpec, { ...heliBuilt, kinetic: brokenKinetic }, parts);
  assert.ok(brokenTraces.length === 4 && brokenTraces.every(t => !t.ok), 'Pre-fix helicopter blade lights MUST fail current-path walk');
}

// 2. Positive proof: helicopter-3d (4 blade lights) and ferris-wheel-3d (8 seat lights) walk full touching-metal paths across 360 deg.
for (const [slug, expectedLights, swingRad] of [
  ['helicopter-3d', 4, 0],
  ['ferris-wheel-3d', 8, 0.25],
] as const) {
  const spec: Spec = placeParts(JSON.parse(fs.readFileSync(`public/ready/${slug}.json`, 'utf8')), parts, meshes);
  const built = build(spec, parts, { meshes, mode: 'full', arrange: false });
  assert.equal(built.faults.length, 0, `${slug}: expected 0 faults, got ${built.faults.map(f => f.text).join('; ')}`);
  assert.ok(spec.kinetic);

  for (const deg of [0, 45, 90, 135, 180, 225, 270, 315]) {
    const pose = evaluateKineticPoseAt(spec, spec.kinetic, (deg * Math.PI) / 180, swingRad, true);
    const traces = walkMovingLightCurrentPaths(spec, built, parts, pose);
    assert.equal(traces.length, expectedLights, `${slug}@${deg}deg: expected ${expectedLights} moving lights, got ${traces.length}`);
    for (const tr of traces) {
      assert.ok(tr.ok, `${slug}@${deg}deg ${tr.lightId}: ${tr.failure}`);
      assert.ok(tr.resistorId, `${slug}@${deg}deg ${tr.lightId}: must pass through a series resistor`);
      assert.ok(tr.forwardHops.length >= 6, `${slug}@${deg}deg ${tr.lightId}: forward path too short`);
      assert.ok(tr.midHops.length >= 3, `${slug}@${deg}deg ${tr.lightId}: mid path too short`);
      assert.ok(tr.returnHops.length >= 5, `${slug}@${deg}deg ${tr.lightId}: return path too short`);
    }
  }
}

console.log('moving-lights-path: PASSED (pre-fix helicopter negative proof caught; helicopter 4/4 & ferris-wheel 8/8 lights verified across 8 angles each)');
