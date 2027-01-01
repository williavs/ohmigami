// nice -n 10 node test/radar-rocket.ts [part/total]
// Verifies 40 seeded Radar sculptures (band 360-deg + servo 120-deg sweep across all sizes and control modes)
// and 40 seeded Rocket Launch Pad sculptures across all rocket heights, tower heights, and swing angles:
// 1.0 mm wire only, no piece under 10.0 mm, 0 faults, 0 dangers, 0 power warnings, 0 weak parts,
// >= 3x torque reserve, MicroPython program marked NOT RUN ON A REAL BOARD, does-not-fly notice, and negative collision checks.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dangers, powerWarnings } from '../src/checks/danger.ts';
import { computePowerBudget } from '../src/checks/power-budget.ts';
import { weakParts } from '../src/checks/strength.ts';
import { build } from '../src/engine/index.ts';
import { microPythonFor } from '../src/generate/programs/index.ts';
import {
  evaluateClosedCircuit,
  evaluateKineticPoseAt,
  isKineticSpec,
  makeRadarSpec,
  makeRocketPadSpec,
  RADAR_SWEEP_SECTOR_DEG,
  type KineticControlMode,
  type RadarDriveMode,
} from '../src/kinetic/index.ts';
import { polylineLengthMm } from '../src/kinetic/geometry.ts';
import type { Built, PartMesh, Parts, Spec } from '../src/types.ts';

function parseShard(arg: string | undefined): { part: number; total: number } {
  if (!arg) return { part: 1, total: 1 };
  const m = arg.match(/^(\d+)\/(\d+)$/);
  assert.ok(m, `Invalid shard "${arg}".`);
  return { part: Number(m[1]), total: Number(m[2]) };
}

function seededRandom(seed: number): () => number {
  let state = ((Math.abs(Math.floor(seed)) * 16807) % 2147483646) + 1;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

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

function assertWireRules(label: string, built: Built) {
  assert.ok(built.kinetic, `${label}: missing built.kinetic`);
  for (const st of built.kinetic.stationaryStructures) {
    if (st.material === 'brass') {
      assert.equal(st.wireDiameterMm, 1.0, `${label} ${st.id}: wire must be 1.0 mm (got ${st.wireDiameterMm})`);
      for (let i = 0; i < st.paths.length; i++) {
        const lenMm = polylineLengthMm(st.paths[i]);
        assert.ok(lenMm >= 10.0 - 1e-3, `${label} ${st.id}[${i}]: piece length ${lenMm.toFixed(2)} mm < 10.0 mm`);
      }
    }
  }
  for (const mb of built.kinetic.restPose.movingBodies) {
    if (mb.material === 'brass') {
      assert.equal(mb.wireDiameterMm, 1.0, `${label} ${mb.id}: wire must be 1.0 mm (got ${mb.wireDiameterMm})`);
      for (let i = 0; i < mb.paths.length; i++) {
        const lenMm = polylineLengthMm(mb.paths[i]);
        assert.ok(lenMm >= 10.0 - 1e-3, `${label} ${mb.id}[${i}]: piece length ${lenMm.toFixed(2)} mm < 10.0 mm`);
      }
    }
  }
}

const { parts, meshes } = loadCatalogAndMeshes();
const shard = parseShard(process.argv[2]);

type SeedCase = {
  index: number;
  label: string;
  spec: Spec;
  expectedMotor: 'n20-gearmotor' | 'af-1143-micro-servo';
};

const cases: SeedCase[] = [];
const MODES: KineticControlMode[] = ['pico-knob', 'speed-board', 'switch'];

// 40 seeded Radar dishes: 26 geared-drive (full 360 deg, all 3 control modes) + 14 servo-drive (120 deg sweep)
for (let i = 0; i < 40; i++) {
  const rand = seededRandom(5000 + i);
  const dishDiameterMm = Math.round(64 + (48 * i) / 39);
  const towerHeightMm = Math.round(48 + rand() * 36);
  const driveMode: RadarDriveMode = i % 3 === 2 ? 'servo' : 'geared';
  const controlMode: KineticControlMode = driveMode === 'servo' ? 'pico-knob' : MODES[i % 3];
  const sweepHalfAngleDeg = Math.round(45 + rand() * 25);
  cases.push({
    index: cases.length,
    label: `radar#${i + 1} D=${dishDiameterMm} H=${towerHeightMm} ${driveMode}/${controlMode}`,
    spec: makeRadarSpec({ dishDiameterMm, towerHeightMm, driveMode, controlMode, sweepHalfAngleDeg }),
    expectedMotor: driveMode === 'servo' ? 'af-1143-micro-servo' : 'n20-gearmotor',
  });
}

// 40 seeded Rocket Launch Pads across rocket heights 90..150 mm, tower heights 104..164 mm, swing angles 42..68 deg
for (let i = 0; i < 40; i++) {
  const rand = seededRandom(6000 + i);
  const rocketHeightMm = Math.round(90 + (60 * i) / 39);
  const towerHeightMm = Math.round(104 + rand() * 60);
  const swingAngleDeg = Math.round(42 + rand() * 26);
  cases.push({
    index: cases.length,
    label: `rocket#${i + 1} H=${rocketHeightMm} T=${towerHeightMm} sw=${swingAngleDeg}`,
    spec: makeRocketPadSpec({ rocketHeightMm, towerHeightMm, swingAngleDeg }),
    expectedMotor: 'af-1143-micro-servo',
  });
}

assert.equal(cases.length, 80, 'must build 40 radar + 40 rocket-pad = 80 cases');

if (shard.part === 1) {
  // Verify ready/radar-3d.json builds cleanly with MicroPython program and sweep LED behavior
  const readyRadar: Spec = JSON.parse(fs.readFileSync('public/ready/radar-3d.json', 'utf8'));
  const readyBuilt = build(readyRadar, parts, { meshes, mode: 'full', arrange: false });
  assert.equal(readyBuilt.faults.length, 0, `ready/radar-3d faults: ${readyBuilt.faults.map(f => f.text).join('; ')}`);
  assert.equal(dangers(readyRadar, readyBuilt).length, 0, `ready/radar-3d dangers`);
  assert.equal(powerWarnings(readyRadar, readyBuilt).length, 0, `ready/radar-3d powerWarnings`);
  assert.equal(weakParts(readyRadar, parts, readyBuilt).length, 0, `ready/radar-3d weak: ${weakParts(readyRadar, parts, readyBuilt).join('; ')}`);
  assertWireRules('ready/radar-3d', readyBuilt);

  const radarProg = microPythonFor(readyRadar);
  assert.ok(radarProg && /NOT RUN ON A REAL BOARD/.test(radarProg.code), 'radar-3d must include NOT RUN ON A REAL BOARD program');

  // Sweep LED lights inside forward sector (0 deg) and turns off outside (120 deg)
  const k = readyRadar.kinetic!;
  assert.equal(k.kind, 'radar');
  const poseIn = evaluateKineticPoseAt(readyRadar, k, 0, 0, true);
  const closedIn = evaluateClosedCircuit(readyRadar, readyBuilt, k, poseIn, { switchClosed: true, pwmDuty: 0.9 });
  assert.equal(closedIn.motorPowered, true, 'radar motor must be powered');
  assert.equal(closedIn.litPartIds.has(k.sweepLedPartId), true, `sweep LED must light inside +- ${RADAR_SWEEP_SECTOR_DEG} deg`);
  assert.equal(closedIn.litPartIds.has('led_pwr'), true, 'power status LED must light');
  assert.equal(closedIn.litPartIds.has('led_tx'), true, 'transmit status LED must light');

  const poseOut = evaluateKineticPoseAt(readyRadar, k, (120 * Math.PI) / 180, 0, true);
  const closedOut = evaluateClosedCircuit(readyRadar, readyBuilt, k, poseOut, { switchClosed: true, pwmDuty: 0.9 });
  assert.equal(closedOut.litPartIds.has(k.sweepLedPartId), false, 'sweep LED must turn off outside forward sector');

  // Negative collision test: placing a part right inside the spinning radar dish sweep must produce a fault
  const brokenRadar: Spec = structuredClone(readyRadar);
  const victim = brokenRadar.parts.find(p => p.id === 'led_tx')!;
  victim.pos = [26, 0, 74];
  const brokenBuilt = build(brokenRadar, parts, { meshes, mode: 'full', arrange: false });
  assert.ok(
    brokenBuilt.faults.some(f => f.kind === 'through' || f.kind === 'touch'),
    'obstacle placed inside radar dish sweep must be caught as a fault',
  );

  // Verify ready/rocket-pad-3d.json builds cleanly, says it does not fly, lights countdown & engine LEDs in order
  const readyRocket: Spec = JSON.parse(fs.readFileSync('public/ready/rocket-pad-3d.json', 'utf8'));
  const rocketBuilt = build(readyRocket, parts, { meshes, mode: 'full', arrange: false });
  assert.equal(rocketBuilt.faults.length, 0, `ready/rocket-pad-3d faults: ${rocketBuilt.faults.map(f => f.text).join('; ')}`);
  assert.equal(dangers(readyRocket, rocketBuilt).length, 0, 'ready/rocket-pad-3d dangers');
  assert.equal(powerWarnings(readyRocket, rocketBuilt).length, 0, 'ready/rocket-pad-3d powerWarnings');
  assert.equal(weakParts(readyRocket, parts, rocketBuilt).length, 0, `ready/rocket-pad-3d weak: ${weakParts(readyRocket, parts, rocketBuilt).join('; ')}`);
  assertWireRules('ready/rocket-pad-3d', rocketBuilt);

  assert.match(readyRocket.title ?? '', /does not fly/i, 'rocket title must say it does not fly');
  assert.match(rocketBuilt.kinetic!.summary, /does not fly/i, 'rocket summary must say it does not fly');
  assert.ok(
    rocketBuilt.kinetic!.safetyNotes.some(n => /does not fly/i.test(n)),
    'rocket safetyNotes must say it does not fly',
  );
  const rocketProg = microPythonFor(readyRocket);
  assert.ok(rocketProg && /NOT RUN ON A REAL BOARD/.test(rocketProg.code), 'rocket-pad-3d must include NOT RUN ON A REAL BOARD program');
  assert.match(rocketProg.code, /DOES NOT FLY/i, 'rocket MicroPython program must say it does not fly');
  assert.match(rocketProg.code, /start_btn/, 'rocket MicroPython program must use start button');

  const rk = readyRocket.kinetic!;
  assert.equal(rk.kind, 'rocket-pad');
  // Docked (0 deg): countdown LEDs lit, warm engine LEDs OFF
  const poseDocked = evaluateKineticPoseAt(readyRocket, rk, 0, 0, true);
  const closedDocked = evaluateClosedCircuit(readyRocket, rocketBuilt, rk, poseDocked, { switchClosed: true, pwmDuty: 1.0 });
  assert.equal(closedDocked.motorPowered, true, 'rocket servo must be powered');
  assert.equal(closedDocked.litPartIds.has('led_cd1'), true, 'countdown LED 1 must light while docked');
  assert.equal(closedDocked.litPartIds.has('led_eng1'), false, 'engine LEDs must stay OFF while gantry arms are docked');
  // Retracted (-55 deg): countdown + all 3 warm engine LEDs under nozzle ON
  const poseClear = evaluateKineticPoseAt(readyRocket, rk, (-rk.swingAngleDeg * Math.PI) / 180, 0, true);
  const closedClear = evaluateClosedCircuit(readyRocket, rocketBuilt, rk, poseClear, { switchClosed: true, pwmDuty: 1.0 });
  for (const eid of rk.engineLedPartIds) {
    assert.equal(closedClear.litPartIds.has(eid), true, `warm engine LED ${eid} must light when arms swing clear`);
  }

  // Negative collision test: placing an obstacle right in the swinging gantry arm path must produce a fault
  const brokenRocket: Spec = structuredClone(readyRocket);
  const rVictim = brokenRocket.parts.find(p => p.id === 'led_cd3')!;
  rVictim.pos = [10, -14, 76]; // inside lower gantry arm sweep!
  const brokenRocketBuilt = build(brokenRocket, parts, { meshes, mode: 'full', arrange: false });
  assert.ok(
    brokenRocketBuilt.faults.some(f => f.kind === 'through' || f.kind === 'touch'),
    'obstacle inside rocket gantry arm sweep must be caught as a fault',
  );
}

const myCases = cases.filter(c => c.index % shard.total === shard.part - 1);
const t0 = performance.now();
for (const item of myCases) {
  const { spec, label } = item;
  assert.ok(isKineticSpec(spec.kinetic), `${label}: missing kinetic spec`);
  for (const part of spec.parts) {
    const meta = parts[part.type];
    assert.ok(meta, `${label}: unknown part ${part.type}`);
    assert.equal(meta.gap, undefined, `${label}: procedural stand-in ${part.type}`);
    assert.notEqual(part.type, 'af-3777-tt-motor', `${label}: TT motor forbidden`);
    assert.notEqual(part.type, 'af-858-stepper-5v', `${label}: stepper forbidden`);
  }

  const built = build(spec, parts, { meshes, mode: 'full', arrange: false });
  assert.equal(built.faults.length, 0, `${label} faults: ${built.faults.map(f => f.text).join('; ')}`);
  assert.equal(dangers(spec, built).length, 0, `${label} dangers: ${dangers(spec, built).join('; ')}`);
  assert.equal(powerWarnings(spec, built).length, 0, `${label} powerWarnings: ${powerWarnings(spec, built).join('; ')}`);
  assert.equal(weakParts(spec, parts, built).length, 0, `${label} weak: ${weakParts(spec, parts, built).join('; ')}`);
  const budget = computePowerBudget(spec, built);
  assert.equal(budget.overvoltageErrors.length, 0, `${label} overvoltage`);
  assert.equal(budget.unknownDrawLabels.length, 0, `${label} unknown draw: ${budget.unknownDrawLabels.join(', ')}`);

  assertWireRules(label, built);

  const drive = built.kinetic!.drive;
  assert.equal(drive.motorPartType, item.expectedMotor, `${label}: wrong motor ${drive.motorPartType}`);
  assert.ok(drive.torqueReserveRatio >= 3.0, `${label}: torque reserve ${drive.torqueReserveRatio}x < 3x`);
  assert.ok(drive.stallCurrentAmps <= drive.supplyMaxCurrentAmps + 1e-4, `${label}: stall exceeds supply`);
  assert.ok(drive.ballastStallWatts <= drive.ballastRatedWatts + 1e-4, `${label}: ballast stall watts exceeded`);

  if (spec.parts.some(p => p.type === 'pico')) {
    const prog = microPythonFor(spec);
    assert.ok(prog && /NOT RUN ON A REAL BOARD/.test(prog.code), `${label}: missing NOT RUN ON A REAL BOARD program`);
  }
}

console.log(
  `radar-rocket (${shard.part}/${shard.total}): ${myCases.length}/${myCases.length} passed in ${((performance.now() - t0) / 1000).toFixed(1)} s`,
);
