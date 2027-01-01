// node test/moving.ts
// Verifies the Pico Servo Gate moving switch across arm lengths (32..56 mm), LED counts (1..3), and colours:
// 1. Sweep free of parts, wires, and servo body at EVERY single degree from closed to open.
// 2. Contact closed by real 3D geometry EXACTLY in the stated closedAngleRangeDeg [lo..hi] and open (>3 mm at openAngleDeg) outside it.
// 3. LEDs light ONLY while the contact is geometrically closed (and turn off immediately when lifted open).
// 4. Supply is sized for the servo's peak stall current from its datasheet (>= 700 mA peak -> 1.0 A USB-C supply), with soft wires listed.
// 5. Make-your-own 'servo-gate' block, MicroPython 50 Hz servo script, and negative collision fault check.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dangers, powerWarnings } from '../src/checks/danger.ts';
import { weakParts } from '../src/checks/strength.ts';
import { build } from '../src/engine/index.ts';
import { generate, listOptions, microPythonFor } from '../src/generate/index.ts';
import {
  CONTACT_TOUCH_GAP_TOL_MM,
  evaluateClosedCircuit,
  evaluateKineticPoseAt,
  makeServoGateSpec,
  measureServoGateContactGapMm,
  SERVO_1143_DATASHEET,
  type KineticLedColor,
} from '../src/kinetic/index.ts';
import type { PartMesh, Parts, Spec } from '../src/types.ts';

function loadAll(): { parts: Parts; meshes: Record<string, PartMesh> } {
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

const { parts, meshes } = loadAll();

// 1. Verify 'af-1143-micro-servo' is imported with real STEP geometry and 'servo-gate' is in listOptions
assert.ok(parts['af-1143-micro-servo'], 'af-1143-micro-servo must exist in public/lib');
assert.equal(parts['af-1143-micro-servo'].gap, undefined, 'servo must be a complete real STEP model');
const catalog = listOptions(parts);
assert.ok(catalog.blocks.some(b => b.id === 'servo-gate'), 'servo-gate must be offered in Make your own');

// 2. Verify generate() refuses wrong voltages (3.3 V, 9 V) and produces a valid spec + 50 Hz MicroPython program on USB 5 V
assert.equal(generate({ supply: '3v3', blocks: [{ block: 'servo-gate' }] }, parts).ok, false, '3.3 V must be refused for 4.8-6.0 V servo');
assert.equal(generate({ supply: '9v', blocks: [{ block: 'servo-gate' }] }, parts).ok, false, '9 V must be refused for 4.8-6.0 V servo');

const genOk = generate({ supply: 'usb-5v', blocks: [{ block: 'servo-gate', ledCount: 2, ledColour: 'green' }] }, parts);
assert.equal(genOk.ok, true, 'servo-gate must generate cleanly on usb-5v');
if (genOk.ok) {
  assert.ok(genOk.program && genOk.program.code.includes('servo.freq(50)'), 'must generate 50 Hz servo PWM MicroPython script');
  assert.match(genOk.program!.code, /NOT RUN ON A REAL BOARD/);
  assert.match(genOk.power.supplyLimitNote, /1.0 A.*700 mA/);
}

// 3. Exhaustive sweep, exact angle-range contact closure, soft-wire, and supply sizing checks across 18 configurations!
const ARM_LENGTHS = [32, 36, 40, 44, 50, 56];
const LED_COUNTS = [1, 2, 3];
const COLORS: KineticLedColor[] = ['red', 'yellow', 'green', 'blue', 'orange', 'white'];
let totalChecked = 0;

for (let i = 0; i < ARM_LENGTHS.length; i++) {
  const armLengthMm = ARM_LENGTHS[i];
  for (const ledCount of LED_COUNTS) {
    const ledColor = COLORS[(i + ledCount) % COLORS.length];
    const spec = makeServoGateSpec({ armLengthMm, ledCount, ledColor });
    assert.ok(spec.kinetic && spec.kinetic.kind === 'servo-gate');
    const k = spec.kinetic;

    const built = build(spec, parts, { meshes, mode: 'full', arrange: false });
    assert.equal(built.faults.length, 0, `L=${armLengthMm} leds=${ledCount} faults: ${built.faults.map(f => f.text).join('; ')}`);
    assert.equal(dangers(spec, built).length, 0, `L=${armLengthMm} leds=${ledCount} dangers`);
    assert.equal(powerWarnings(spec, built).length, 0, `L=${armLengthMm} leds=${ledCount} powerWarnings`);
    assert.equal(weakParts(spec, parts, built).length, 0, `L=${armLengthMm} leds=${ledCount} weak: ${weakParts(spec, parts, built).join('; ')}`);

    assert.ok(built.kinetic, 'built.kinetic must be populated');
    const bk = built.kinetic;

    // Supply must cover peak stall current from datasheet and state what it needs
    assert.ok(bk.drive.supplyMaxCurrentAmps >= bk.drive.stallCurrentAmps, 'supply must cover servo peak stall current');
    assert.ok(bk.drive.supplyMaxCurrentAmps >= SERVO_1143_DATASHEET.stallCurrentAmps, 'supply must be >= 700 mA servo peak');
    assert.ok(bk.drive.motorTerminalVoltageV >= SERVO_1143_DATASHEET.minSupplyVoltageV, 'servo terminal voltage >= 4.8 V');
    assert.ok(bk.drive.torqueReserveRatio >= 3.0, 'servo torque reserve >= 3x');
    assert.match(bk.summary, /1.0 A USB-C supply/i, 'summary must state required supply');
    assert.ok(bk.softWires.length >= 2, 'wires to servo and moving gate arm must be listed as soft wire');

    // Open position must have >= 3.0 mm gap
    const openGap = measureServoGateContactGapMm(spec, k, k.openAngleDeg);
    assert.ok(openGap >= 3.0, `L=${armLengthMm}: open gap ${openGap.toFixed(2)} mm < 3.0 mm`);

    // Check EVERY integer degree from 0..openAngleDeg:
    // Contact closed (gap <= CONTACT_TOUCH_GAP_TOL_MM and LEDs lit) IFF deg in [loClosed .. hiClosed]!
    const [loClosed, hiClosed] = k.closedAngleRangeDeg;
    for (let deg = 0; deg <= k.openAngleDeg; deg++) {
      const gapMm = measureServoGateContactGapMm(spec, k, deg);
      const pose = evaluateKineticPoseAt(spec, k, (deg * Math.PI) / 180, 0, true);
      const closedState = evaluateClosedCircuit(spec, built, k, pose, { switchClosed: true, pwmDuty: 1.0 });
      const inClosedRange = deg >= loClosed && deg <= hiClosed;

      if (inClosedRange) {
        assert.ok(
          gapMm <= CONTACT_TOUCH_GAP_TOL_MM,
          `L=${armLengthMm} deg=${deg}: expected closed touch in [${loClosed}..${hiClosed}], got gap ${gapMm.toFixed(3)} mm`,
        );
        assert.equal(
          closedState.litPartIds.size,
          ledCount,
          `L=${armLengthMm} deg=${deg}: all ${ledCount} LEDs must light while contact is closed`,
        );
      } else {
        assert.ok(
          gapMm > CONTACT_TOUCH_GAP_TOL_MM,
          `L=${armLengthMm} deg=${deg}: expected open gap outside [${loClosed}..${hiClosed}], got ${gapMm.toFixed(3)} mm`,
        );
        assert.equal(
          closedState.litPartIds.size,
          0,
          `L=${armLengthMm} deg=${deg}: LEDs must be OFF when contact is open (${gapMm.toFixed(2)} mm gap)`,
        );
      }
    }

    const prog = microPythonFor(spec);
    assert.ok(prog && prog.code.includes('OPEN_DEG') && prog.code.includes('CLOSED_DEG'));
    totalChecked++;
  }
}

// 4. Negative check: placing an obstacle part right in the middle of the gate arm's sweep (+18 deg) MUST report a fault!
{
  const blocked: Spec = makeServoGateSpec({ armLengthMm: 42, ledCount: 2 });
  const target = blocked.parts.find(p => p.id === 'led_g1')!;
  target.pos = [16, -21.4, 30]; // right in the swept fan of the 42 mm brass gate arm!
  const badBuilt = build(blocked, parts, { meshes, mode: 'full', arrange: false });
  assert.ok(
    badBuilt.faults.some(f => (f.kind === 'through' || f.kind === 'touch') && f.text.includes('degrees')),
    'obstacle inside servo gate sweep must be reported as a fault with angle sentence',
  );
}

console.log(`moving: ${totalChecked}/18 servo-gate specs verified (every degree 0..36 swept, exact contact angle window, >= 3 mm open gap, 1.0 A supply check, soft wires, negative sweep fault)`);
