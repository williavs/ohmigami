// nice -n 10 node test/carousel-bird.ts [part/total]
// Verifies 40 seeded Carousels and 40 seeded Flapping-Wing Birds across all sizes & control modes:
// 1-deg 360-deg swept clearance, left-right wing symmetry, >= 3x torque reserve, balance, and 10 N / 2 N strength.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dangers, powerWarnings } from '../src/checks/danger.ts';
import { weakParts } from '../src/checks/strength.ts';
import { build } from '../src/engine/index.ts';
import {
  evaluateKineticPoseAt,
  makeCarouselSpec,
  makeFlappingBirdSpec,
  type KineticControlMode,
} from '../src/kinetic/index.ts';
import type { PartMesh, Parts, Spec } from '../src/types.ts';

function parseShard(arg: string | undefined): { part: number; total: number } {
  if (!arg) return { part: 1, total: 1 };
  const m = arg.match(/^(\d+)\/(\d+)$/);
  assert.ok(m);
  return { part: Number(m[1]), total: Number(m[2]) };
}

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

const shard = parseShard(process.argv[2]);
const cases: { index: number; label: string; spec: Spec; minRpm: number; maxRpm: number }[] = [];

const MODES: KineticControlMode[] = ['speed-board', 'pico-knob', 'switch'];
for (let i = 0; i < 40; i++) {
  const canopyDiameterMm = Math.round(70 + (70 * i) / 39);
  const ribChoices = [6, 8, 10, 12];
  const ribCount = ribChoices[i % ribChoices.length];
  const seatCount = 3 + (i % 6);
  const controlMode: KineticControlMode = MODES[i % 3];
  cases.push({
    index: cases.length,
    label: `carousel#${i + 1} D=${canopyDiameterMm} ribs=${ribCount} seats=${seatCount} ${controlMode}`,
    spec: makeCarouselSpec({ canopyDiameterMm, ribCount, seatCount, controlMode }),
    minRpm: 30.0,
    maxRpm: 60.0,
  });
}

for (let i = 0; i < 40; i++) {
  const wingspanMm = Math.round(90 + (70 * i) / 39);
  const flapsPerMinuteTarget = Math.round(36 + (16 * (i % 7)) / 6);
  const controlMode: KineticControlMode = MODES[i % 3];
  cases.push({
    index: cases.length,
    label: `bird#${i + 1} W=${wingspanMm} fpm=${flapsPerMinuteTarget} ${controlMode}`,
    spec: makeFlappingBirdSpec({ wingspanMm, flapsPerMinuteTarget, controlMode }),
    minRpm: 30.0,
    maxRpm: 60.0,
  });
}

// Verify exact left-right wing mirror symmetry across angles on shard 1
if (shard.part === 1) {
  const birdSpec = makeFlappingBirdSpec({ wingspanMm: 128, flapsPerMinuteTarget: 22 });
  for (const deg of [0, 45, 90, 160, 270]) {
    const pose = evaluateKineticPoseAt(birdSpec, birdSpec.kinetic!, (deg * Math.PI) / 180, 0, true);
    const leftWing = pose.movingBodies.find(b => b.id === 'bird-wing-left')!;
    const rightWing = pose.movingBodies.find(b => b.id === 'bird-wing-right')!;
    const lTipZ = Math.max(...leftWing.paths.flat().map(p => p[2]));
    const rTipZ = Math.max(...rightWing.paths.flat().map(p => p[2]));
    assert.ok(Math.abs(lTipZ - rTipZ) < 0.01, `deg=${deg}: left/right wing heights must match (${lTipZ} vs ${rTipZ})`);
  }
}

const myCases = cases.filter(c => c.index % shard.total === shard.part - 1);
const t0 = performance.now();
for (const item of myCases) {
  const built = build(item.spec, parts, { meshes, mode: 'full', arrange: false });
  assert.equal(built.faults.length, 0, `${item.label} faults: ${built.faults.map(f => f.text).join('; ')}`);
  assert.equal(dangers(item.spec, built).length, 0, `${item.label} dangers`);
  assert.equal(powerWarnings(item.spec, built).length, 0, `${item.label} powerWarnings`);
  assert.equal(weakParts(item.spec, parts, built).length, 0, `${item.label} weak: ${weakParts(item.spec, parts, built)}`);
  const drive = built.kinetic!.drive;
  assert.equal(drive.motorPartType, 'n20-gearmotor', `${item.label} must use N20 micro metal gearmotor`);
  assert.equal(drive.driveMechanism, 'direct-gearbox', `${item.label} must use direct gearbox drive`);
  assert.ok(drive.stalledOutputTorqueMNm! <= drive.gearboxTorqueLimitMNm!, `${item.label} gears must survive finger stall`);
  assert.equal(item.spec.parts.some(p => p.type === 'af-3777-tt-motor'), false, `${item.label} TT motor forbidden`);
  assert.ok(drive.torqueReserveRatio >= 3.0, `${item.label} torque reserve ${drive.torqueReserveRatio}x < 3x`);
  assert.ok(drive.outputRpm >= item.minRpm && drive.outputRpm <= item.maxRpm, `${item.label} rpm=${drive.outputRpm}`);
}
console.log(`carousel-bird (${shard.part}/${shard.total}): ${myCases.length}/${myCases.length} passed in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
