// nice -n 10 node test/kinetic.ts [part/total]
// Verifies 60 Ferris wheels, 40 Oil rigs, and 40 Helicopters (140 seeded sculptures across all sizes & control modes):
// 1-degree 360-deg swept clearance (+-25 deg gondola swing), balance, >= 3x torque reserve,
// slip-contact isolation, stall current vs supply & driver, 10 N / 2 N beam strength, circuit-closed lighting,
// pendulum damping, MicroPython generation, and DO NOT BUILD bearing guard in the printed guide.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dangers, powerWarnings } from '../src/checks/danger.ts';
import { weakParts } from '../src/checks/strength.ts';
import { build } from '../src/engine/index.ts';
import { microPythonFor } from '../src/generate/programs/index.ts';
import { designOf } from '../src/guide/design.ts';
import {
  DEFAULT_FERRIS_FILAMENT_MM,
  evaluateClosedCircuit,
  evaluateKineticPoseAt,
  ferrisFilamentOptionsFor,
  findFerrisRimShortAtPose,
  isKineticSpec,
  LED_FILAMENTS,
  makeFerrisWheelSpec,
  makeHelicopterSpec,
  makeOilRigSpec,
  SEAT_LED_STANDIN_TYPE,
  SEAT_RESISTOR_PART_TYPE,
  stepGondolaPendulum,
  type KineticControlMode,
  type KineticLedColor,
} from '../src/kinetic/index.ts';
import type { PartMesh, Parts, Spec } from '../src/types.ts';

function parseShard(arg: string | undefined): { part: number; total: number } {
  if (!arg) return { part: 1, total: 1 };
  const match = arg.match(/^(\d+)\/(\d+)$/);
  assert.ok(match, `Invalid shard "${arg}". Expected e.g. 1/3.`);
  const part = Number(match[1]);
  const total = Number(match[2]);
  assert.ok(total >= 1 && part >= 1 && part <= total);
  return { part, total };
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
  const cache = new Map<string, ArrayBuffer>();

  for (const [dir, table] of [['public/parts', own], ['public/lib', lib]] as const) {
    for (const [type, meta] of Object.entries(table)) {
      const file = `${dir}/${meta.mesh ?? type}.bin`;
      if (!fs.existsSync(file)) continue;
      let ab = cache.get(file);
      if (!ab) {
        const raw = fs.readFileSync(file);
        ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
        cache.set(file, ab);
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

const COLORS: KineticLedColor[] = ['warm-white', 'red', 'orange', 'yellow', 'green', 'blue', 'white'];
const shard = parseShard(process.argv[2]);
const { parts, meshes } = loadCatalogAndMeshes();

type SeedCase = {
  index: number;
  label: string;
  spec: Spec;
  minRpm: number;
  maxRpm: number;
};

const cases: SeedCase[] = [];

// 1. 60 Ferris wheels across diameters 60..160 mm, spokes 6..16, gondolas 0..12, 555-knob / pico-knob / switch
const MODES: KineticControlMode[] = ['speed-board', 'pico-knob', 'switch'];
for (let i = 0; i < 60; i++) {
  const rand = seededRandom(1000 + i);
  const wheelDiameterMm = Math.round(60 + (100 * i) / 59);
  const spokeChoices = [6, 8, 10, 12, 14, 16];
  const spokeCount = spokeChoices[Math.floor(rand() * spokeChoices.length)];
  const gondolaCount = i === 0 ? 0 : i === 59 ? 12 : Math.floor(rand() * 13);
  const controlMode: KineticControlMode = MODES[i % 3];
  const seatLedColor = COLORS[i % COLORS.length];
  const ledCount = 2 + Math.floor(rand() * 4);
  const ledColors = Array.from({ length: ledCount }, () => COLORS[Math.floor(rand() * COLORS.length)]);
  cases.push({
    index: cases.length,
    label: `wheel#${i + 1} D=${wheelDiameterMm} sp=${spokeCount} gon=${gondolaCount} ${seatLedColor} ${controlMode}`,
    spec: makeFerrisWheelSpec({ wheelDiameterMm, spokeCount, gondolaCount, controlMode, seatLedColor, ledColors }),
    minRpm: 4.0,
    maxRpm: 22.0,
  });
}

// 2. 40 Oil rigs across tower heights 65..130 mm, strokes 14..32 mm, speeds 18..30 spm, 555-knob / pico-knob / switch
for (let i = 0; i < 40; i++) {
  const rand = seededRandom(2000 + i);
  const towerHeightMm = Math.round(65 + (65 * i) / 39);
  const strokeLengthMm = Math.round(14 + rand() * 18);
  const strokesPerMinuteTarget = Math.round(20 + rand() * 9);
  const controlMode: KineticControlMode = MODES[i % 3];
  cases.push({
    index: cases.length,
    label: `oilrig#${i + 1} H=${towerHeightMm} str=${strokeLengthMm} spm=${strokesPerMinuteTarget} ${controlMode}`,
    spec: makeOilRigSpec({ towerHeightMm, strokeLengthMm, strokesPerMinuteTarget, controlMode }),
    minRpm: 16.0,
    maxRpm: 32.0,
  });
}

// 3. 40 Helicopters across rotor radii 48..80 mm, blades 2..4, scales 0.85..1.25, 555-knob / pico-knob / switch
for (let i = 0; i < 40; i++) {
  const rand = seededRandom(3000 + i);
  const rotorRadiusMm = Math.round(48 + (32 * i) / 39);
  const bladeChoices: (2 | 3 | 4)[] = [2, 3, 4];
  const bladeCount = bladeChoices[i % 3];
  const bodyScale = Number((0.85 + rand() * 0.40).toFixed(2));
  const controlMode: KineticControlMode = MODES[i % 3];
  cases.push({
    index: cases.length,
    label: `heli#${i + 1} R=${rotorRadiusMm} bl=${bladeCount} sc=${bodyScale} ${controlMode}`,
    spec: makeHelicopterSpec({ rotorRadiusMm, bladeCount, bodyScale, controlMode }),
    minRpm: 45.0,
    maxRpm: 122.0,
  });
}

assert.equal(cases.length, 140, 'must build 60 wheels + 40 oil rigs + 40 helicopters = 140 cases');

// Unit checks on shard 1: pendulum physics, guide DO NOT BUILD guard, negative fault detection, ready files
if (shard.part === 1) {
  // Pendulum sways under angular acceleration and damps back to upright at steady speed
  let swing = 0;
  let vel = 0;
  for (let step = 0; step < 30; step++) {
    ({ swingRad: swing, swingVelRadPerSec: vel } = stepGondolaPendulum(swing, vel, 2.5, 58, 14, 1 / 60));
  }
  assert.ok(Math.abs(swing) > 0.02, 'gondola must sway during wheel start acceleration');
  for (let step = 0; step < 240; step++) {
    ({ swingRad: swing, swingVelRadPerSec: vel } = stepGondolaPendulum(swing, vel, 0, 58, 14, 1 / 60));
  }
  assert.ok(Math.abs(swing) < 0.005, `gondola must damp back to upright at steady speed (got ${swing})`);

  // Guide now covers moving pieces (bearings, slip contacts, wheels, bands) cleanly with 0 problems on a valid wheel,
  // and still flags DO NOT BUILD whenever a real fault exists.
  const wheelSpec = makeFerrisWheelSpec({ controlMode: 'switch' });
  const guideDesign = designOf(wheelSpec, parts, meshes);
  assert.ok(guideDesign.kineticGuide?.covered, 'guide must cover Ferris wheel moving pieces');
  assert.equal(guideDesign.problems.length, 0, `valid Ferris wheel guide must have 0 problems: ${guideDesign.problems.join(' | ')}`);
  assert.ok(guideDesign.kineticGuide.bearings.length >= 2, 'guide must include slip bearings');

  // Negative check: dragging a part right into the spinning Ferris wheel sweep MUST report a fault!
  const brokenWheel: Spec = structuredClone(wheelSpec);
  const victim = brokenWheel.parts.find(p => p.id === 'led_t2')!;
  victim.pos = [58, 0, 78]; // right on the spinning wheel rim!
  const brokenBuilt = build(brokenWheel, parts, { meshes, mode: 'full', arrange: false });
  assert.ok(
    brokenBuilt.faults.some(f => f.kind === 'through' || f.kind === 'touch' || f.kind === 'short'),
    'part placed inside spinning wheel sweep must be caught as a fault',
  );
  const brokenGuide = designOf(brokenWheel, parts, meshes, brokenBuilt);
  assert.ok(brokenGuide.problems.length > 0, 'broken Ferris wheel guide must report real problems (DO NOT BUILD)');

  // Real 3 V COB light stick models exist in public/lib with per-length current ceilings; 54 mm (null) is never offered
  assert.ok(parts[SEAT_LED_STANDIN_TYPE], 'default 18.5 mm COB light stick must exist in public/lib');
  assert.equal(SEAT_LED_STANDIN_TYPE, 'led-filament-18-5mm');
  assert.ok(parts[SEAT_RESISTOR_PART_TYPE], 'seat floor resistor part must exist in public/lib');
  const f54 = LED_FILAMENTS.find(f => f.lengthMm === 54)!;
  assert.equal(f54.offered, false, '54 mm filament with null maxCurrentMa must not be offered');
  assert.equal(f54.maxCurrentMa, null);
  const fit120 = ferrisFilamentOptionsFor(120);
  assert.ok(fit120.fitting.some(f => f.lengthMm === 18.5) && fit120.fitting.some(f => f.lengthMm === 26));
  assert.equal(fit120.fitting.some(f => f.lengthMm === 54), false);
  assert.ok(fit120.excludedReasons.some(r => /54 mm/i.test(r)), 'must explain why 54 mm is not offered');
  const wheel26 = makeFerrisWheelSpec({ wheelDiameterMm: 120, seatFilamentLengthMm: 26 });
  assert.equal(wheel26.kinetic?.kind === 'ferris-wheel' ? wheel26.kinetic.seatResistorOhms : 0, 47, '26 mm stick uses per-length 47 ohm resistor on 18650');
  const wheel38 = makeFerrisWheelSpec({ wheelDiameterMm: 140, seatFilamentLengthMm: 38 });
  assert.equal(wheel38.kinetic?.kind === 'ferris-wheel' ? wheel38.kinetic.seatResistorOhms : 0, 33, '38 mm stick uses per-length 33 ohm resistor on 18650');
  const wheel26Usb = makeFerrisWheelSpec({ wheelDiameterMm: 120, seatFilamentLengthMm: 26, powerSource: 'usb-5v' });
  assert.equal(wheel26Usb.kinetic?.kind === 'ferris-wheel' ? wheel26Usb.kinetic.seatResistorOhms : 0, 220, '26 mm stick uses per-length 220 ohm resistor on USB-5V');
  const wheel38Usb = makeFerrisWheelSpec({ wheelDiameterMm: 140, seatFilamentLengthMm: 38, powerSource: 'usb-5v' });
  assert.equal(wheel38Usb.kinetic?.kind === 'ferris-wheel' ? wheel38Usb.kinetic.seatResistorOhms : 0, 150, '38 mm stick uses per-length 150 ohm resistor on USB-5V');
  void DEFAULT_FERRIS_FILAMENT_MM;

  // Negative check: shorting left (+) and right (GND) halves through seat 1 MUST be caught at any degree!
  {
    const defaultWheel = makeFerrisWheelSpec();
    assert.ok(defaultWheel.kinetic && defaultWheel.kinetic.kind === 'ferris-wheel');
    const cleanPose = evaluateKineticPoseAt(defaultWheel, defaultWheel.kinetic, (137 * Math.PI) / 180, 0.3, true);
    assert.equal(
      findFerrisRimShortAtPose(cleanPose, defaultWheel.kinetic.plusNetName, defaultWheel.kinetic.groundNetName, 137),
      null,
      'clean default Ferris wheel pose must have no rim-to-rim short through any seat',
    );
    const shortedPose = structuredClone(cleanPose);
    const seat1Plus = shortedPose.movingBodies.find(b => b.id === 'seat-1-plus')!;
    const seat1Gnd = shortedPose.movingBodies.find(b => b.id === 'seat-1-ground')!;
    // Inject a conductive brass bridge linking seat-1-plus directly to seat-1-ground
    seat1Plus.paths.push([seat1Plus.paths[0][0], seat1Gnd.paths[0][0]]);
    const shortFault = findFerrisRimShortAtPose(
      shortedPose,
      defaultWheel.kinetic.plusNetName,
      defaultWheel.kinetic.groundNetName,
      137,
    );
    assert.ok(shortFault && shortFault.kind === 'short', 'shorting left and right rims through a seat must report a short fault');
  }

  // Verify the 3 ready menu files exist and build cleanly
  for (const readyName of ['ferris-wheel-3d', 'oil-rig-3d', 'helicopter-3d']) {
    const readySpec: Spec = JSON.parse(fs.readFileSync(`public/ready/${readyName}.json`, 'utf8'));
    const readyBuilt = build(readySpec, parts, { meshes, mode: 'full', arrange: false });
    assert.equal(readyBuilt.faults.length, 0, `ready/${readyName} faults`);
    assert.equal(dangers(readySpec, readyBuilt).length, 0, `ready/${readyName} dangers`);
    assert.equal(weakParts(readySpec, parts, readyBuilt).length, 0, `ready/${readyName} weak parts`);
  }
}

const myCases = cases.filter(c => c.index % shard.total === shard.part - 1);
const t0 = performance.now();
let checked = 0;

for (const item of myCases) {
  const { spec, label } = item;
  assert.ok(isKineticSpec(spec.kinetic), `${label}: missing kinetic spec`);

  // Every part must have a real STEP mesh (no procedural gap stand-ins!)
  for (const part of spec.parts) {
    const meta = parts[part.type];
    assert.ok(meta, `${label}: unknown part ${part.type}`);
    assert.equal(meta.gap, undefined, `${label}: part ${part.type} is a procedural stand-in (${meta.gap})`);
  }

  const built = build(spec, parts, { meshes, mode: 'full', arrange: false });
  const dangerList = dangers(spec, built);
  const powerWarnList = powerWarnings(spec, built);
  const weakList = weakParts(spec, parts, built);

  assert.equal(
    built.faults.length,
    0,
    `${label} had faults:\n  ${built.faults.map(f => `[${f.kind}] ${f.text}`).join('\n  ')}`,
  );
  assert.equal(dangerList.length, 0, `${label} dangers: ${dangerList.join('; ')}`);
  assert.equal(powerWarnList.length, 0, `${label} powerWarnings: ${powerWarnList.join('; ')}`);
  assert.equal(weakList.length, 0, `${label} weakParts: ${weakList.join('; ')}`);

  assert.ok(built.kinetic, `${label}: missing built.kinetic`);
  const drive = built.kinetic.drive;
  assert.equal(drive.motorPartType, 'n20-gearmotor', `${label}: must use N20 micro metal gearmotor`);
  assert.equal(drive.driveMechanism, 'direct-gearbox', `${label}: must use direct gearbox drive`);
  assert.ok(drive.stalledOutputTorqueMNm! <= drive.gearboxTorqueLimitMNm!, `${label}: gears must survive finger stall`);
  assert.equal(spec.parts.some(p => p.type === 'af-3777-tt-motor'), false, `${label}: TT motor forbidden`);
  assert.ok(drive.torqueReserveRatio >= 3.0, `${label}: torque reserve ${drive.torqueReserveRatio}x < 3x`);
  assert.ok(drive.stallCurrentAmps <= drive.supplyMaxCurrentAmps, `${label}: stall current > supply max`);
  assert.ok(drive.stallCurrentAmps <= drive.driverMaxCurrentAmps, `${label}: stall current > driver max`);
  assert.ok(drive.ballastStallWatts <= drive.ballastRatedWatts, `${label}: ballast resistor watts exceeded`);
  assert.ok(
    drive.outputRpm >= item.minRpm && drive.outputRpm <= item.maxRpm,
    `${label}: outputRpm ${drive.outputRpm} outside [${item.minRpm}, ${item.maxRpm}]`,
  );

  if (spec.kinetic.kind === 'helicopter') {
    assert.match(built.kinetic.summary, /does not fly/i, 'helicopter summary must state it does not fly');
    assert.match(built.kinetic.summary, /stands still/i, 'helicopter summary must state tail rotor stands still');
  }

  // Verify real circuit-closed check across angles (closed when switch on / PWM=1, open when switch off / PWM=0)
  const poseMid = evaluateKineticPoseAt(spec, spec.kinetic, Math.PI * 0.75, 0, true);
  const onState = evaluateClosedCircuit(spec, built, spec.kinetic, poseMid, { switchClosed: true, pwmDuty: 1.0 });
  assert.equal(onState.motorPowered, true, `${label}: motor must be powered when switch/PWM is on`);
  const ledParts = spec.parts.filter(p => p.type === 'led');
  assert.equal(onState.litPartIds.size, ledParts.length, `${label}: all stationary LEDs must light when closed`);
  if (spec.kinetic.kind === 'ferris-wheel') {
    assert.equal(spec.kinetic.rimLeds.length, 0, `${label}: spoke star LEDs must not be stacked with seat LEDs`);
    assert.equal(
      spec.parts.some(p => p.id === 'r_wheel'),
      false,
      `${label}: old shared r_wheel resistor must be removed (replaced by 250 mA PTC)`,
    );
    assert.equal(
      onState.litRimLedIds.size,
      spec.kinetic.gondolaCount,
      `${label}: all ${spec.kinetic.gondolaCount} seat LEDs must light when closed`,
    );
    // Every wire body must be named (guide job reads body ids and labels)
    for (const mb of built.kinetic.restPose.movingBodies) {
      assert.ok(mb.id.length > 0 && mb.label.length > 0, `${label}: every moving body must have id and label`);
    }
    for (const st of built.kinetic.stationaryStructures) {
      assert.ok(st.id.length > 0 && st.label.length > 0, `${label}: every stationary structure must have id and label`);
    }
  }

  if (spec.kinetic.kind === 'helicopter' && spec.kinetic.rotorPlusNetName) {
    assert.equal(
      onState.litRimLedIds.size,
      spec.kinetic.bladeCount,
      `${label}: all ${spec.kinetic.bladeCount} COB blade light sticks must light through the slip ring`,
    );
  }

  const offState = evaluateClosedCircuit(spec, built, spec.kinetic, poseMid, { switchClosed: false, pwmDuty: 0 });
  assert.equal(offState.motorPowered, false, `${label}: motor must stop when switch/PWM is off`);
  assert.equal(offState.litRimLedIds.size, 0, `${label}: moving COB lights must turn off when switch is off`);

  if (spec.kinetic.controlMode === 'pico-knob') {
    const prog = microPythonFor(spec);
    assert.ok(prog && /1803BK|PWM/.test(prog.code), `${label}: missing Pico program`);
    assert.match(prog.code, /NOT RUN ON A REAL BOARD/, `${label}: program must carry disclaimer`);
  }

  checked++;
}

const secs = ((performance.now() - t0) / 1000).toFixed(1);
console.log(`kinetic (${shard.part}/${shard.total}): ${checked}/${myCases.length} passed with 0 faults, 0 dangers, 0 weak in ${secs} s`);
