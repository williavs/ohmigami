// node test/keep-apart.ts: verifies the keep-apart power routing rule across all ready circuits & wire styles,
// motor feed separation on all moving pieces, neighbouring-pin short-stretch + Details line + Guide heat-shrink,
// battery vs USB danger ranking, ABOVE > side-by-side cost, and Fix it widening.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { closePowerRunNotes, dangers } from '../src/checks/danger.ts';
import {
  ALL_ROUTER_STYLES,
  build,
  classifyBuiltSupplySides,
  findClosePowerRuns,
  longestClosePowerRunMm,
  styleSuitability,
  WANTED_POWER_GAP_MM,
  wirePushDeflectionMm,
} from '../src/engine/index.ts';
import { edgeKeepApartRateInt } from '../src/engine/keep-apart.ts';
import { searchFix } from '../src/fix.ts';
import { guideAuditData } from '../src/guide/contents.ts';
import { designOf } from '../src/guide/design.ts';
import { assemblyOf } from '../src/guide/order.ts';
import type { Built, PartMesh, Parts, Spec } from '../src/types.ts';

function loadPartsAndMeshes(): { parts: Parts; meshes: Record<string, PartMesh> } {
  const own: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
  const lib: Parts = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
  const parts: Parts = { ...own, ...lib };
  const meshes: Record<string, PartMesh> = {};
  const cache = new Map<string, ArrayBuffer>();
  for (const [dir, tbl] of [['public/parts', own], ['public/lib', lib]] as const) {
    for (const [type, meta] of Object.entries(tbl)) {
      const f = `${dir}/${meta.mesh ?? type}.bin`;
      if (!fs.existsSync(f)) continue;
      let ab = cache.get(f);
      if (!ab) {
        const raw = fs.readFileSync(f);
        ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
        cache.set(f, ab);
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

const { parts, meshes } = loadPartsAndMeshes();

// 1. Physics justification of WANTED_POWER_GAP_MM using beams.ts BRASS.E and strength.ts PUSH.other (2 N).
const pinned100 = wirePushDeflectionMm(100, 1.0, 2, 'pinned');
const cant40 = wirePushDeflectionMm(40, 1.0, 2, 'cantilever');
console.log(
  `Wanted gap = ${WANTED_POWER_GAP_MM.toFixed(1)} mm (1 mm brass under 2 N nudge: 100 mm pinned bends ${pinned100.toFixed(2)} mm; 40 mm loose end bends ${cant40.toFixed(2)} mm)`,
);
assert.equal(WANTED_POWER_GAP_MM, 8.0);
assert.ok(pinned100 >= WANTED_POWER_GAP_MM && pinned100 <= WANTED_POWER_GAP_MM + 1.5);
assert.ok(cant40 >= WANTED_POWER_GAP_MM && cant40 <= WANTED_POWER_GAP_MM + 1.5);

// 1b. ABOVE counts most: same 3D surface gap (3 mm) must cost strictly more when one wire is directly ABOVE the other.
{
  const gndSeg = { start: [0, 0, -10] as [number, number, number], end: [40, 0, -10] as [number, number, number], radiusMm: 0.5 };
  const sideBySide = edgeKeepApartRateInt(0, 10, 4, -10, 20, 4, -10, gndSeg, 40, 1, 0, 0, 0.5, WANTED_POWER_GAP_MM);
  const directlyAbove = edgeKeepApartRateInt(0, 10, 0, -6, 20, 0, -6, gndSeg, 40, 1, 0, 0, 0.5, WANTED_POWER_GAP_MM);
  const rightAngleHigh = edgeKeepApartRateInt(1, 15, -5, -5, 15, 5, -5, gndSeg, 40, 1, 0, 0, 0.5, WANTED_POWER_GAP_MM);
  const oppositeDir = edgeKeepApartRateInt(0, -20, 0, -10, -2.5, 0, -10, gndSeg, 40, 1, 0, 0, 0.5, WANTED_POWER_GAP_MM);
  assert.ok(directlyAbove > sideBySide * 2.0, `directlyAbove (${directlyAbove}) must be > 2x sideBySide (${sideBySide})`);
  assert.ok(rightAngleHigh < sideBySide * 0.25, `rightAngleHigh (${rightAngleHigh}) must be tiny vs sideBySide (${sideBySide})`);
  assert.equal(oppositeDir, 0, 'retreating end-to-end in opposite direction must cost 0');
}

// 2. Every ready circuit × every suitable wire style: print BEFORE vs AFTER and verify 0 faults, 0 dangers, reasons.
const readyIndex: { name: string; faults: number; dangers: number }[] = JSON.parse(
  fs.readFileSync('public/ready/index.json', 'utf8'),
);

console.log(
  '\n' +
  'Circuit'.padEnd(24) +
  'Style'.padEnd(12) +
  'Before(mm)'.padStart(11) +
  'After(mm)'.padStart(11) +
  'Faults'.padStart(8) +
  '  Remaining stretches / reason',
);
console.log('-'.repeat(112));

const MOVING_SLUGS = new Set([
  'ferris-wheel-3d',
  'oil-rig-3d',
  'helicopter-3d',
  'servo-gate-3d',
  'carousel-3d',
  'flapping-bird-3d',
  'radar-3d',
]);

for (const item of readyIndex) {
  const spec: Spec = JSON.parse(fs.readFileSync(`public/ready/${item.name}.json`, 'utf8'));
  for (const style of ALL_ROUTER_STYLES) {
    if (!styleSuitability(spec, parts, style).ok) continue;

    const beforeBuilt = build(spec, parts, { meshes, mode: 'full', arrange: false, style, keepApartGapMm: 0 });
    const beforeRuns = findClosePowerRuns(spec, beforeBuilt, parts, WANTED_POWER_GAP_MM);
    const beforeMax = longestClosePowerRunMm(beforeRuns);

    const afterBuilt = build(spec, parts, { meshes, mode: 'full', arrange: false, style });
    const afterRuns = afterBuilt.closeRuns ?? [];
    const afterMax = longestClosePowerRunMm(afterRuns);
    const afterDangers = dangers(spec, afterBuilt);

    const detail = afterRuns.length === 0
      ? 'none (0 mm)'
      : afterRuns
          .map(r => `${r.plusNet}/${r.groundNet} ${r.minGapMm.toFixed(1)}mm×${r.lengthMm.toFixed(1)}mm${r.overhang ? '[OVER]' : ''} (${r.reason})`)
          .join('; ');

    console.log(
      item.name.padEnd(24) +
      style.padEnd(12) +
      beforeMax.toFixed(1).padStart(11) +
      afterMax.toFixed(1).padStart(11) +
      String(afterBuilt.faults.length).padStart(8) +
      '  ' + detail,
    );

    assert.equal(
      afterBuilt.faults.length,
      0,
      `${item.name}/${style} had faults: ${afterBuilt.faults.map(f => f.text).join('; ')}`,
    );
    assert.equal(
      afterDangers.length,
      0,
      `${item.name}/${style} had unexpected dangers: ${afterDangers.join('; ')}`,
    );

    // Every remaining close run must carry a reason and the calm Details line format.
    for (const run of afterRuns) {
      assert.ok(run.reason.length > 5, `${item.name}/${style}: missing reason`);
      assert.match(
        run.text,
        /^Plus and ground run \d+\.\d+ mm apart for \d+\.\d+ mm near .+/,
        `${item.name}/${style}: bad Details line "${run.text}"`,
      );
    }

    // Circuits with no plus-side supply nets must report 0 mm.
    const sides = classifyBuiltSupplySides(spec, afterBuilt, parts);
    const hasPlusRail = [...sides.values()].some(side => side === 1);
    if (!hasPlusRail) {
      assert.equal(afterMax, 0, `${item.name}/${style}: expected 0 mm`);
    }

    // Item 4: every moving piece must never have a bare parallel motor feed pair, and must cut long parallel runs drastically.
    if (MOVING_SLUGS.has(item.name)) {
      const bareMotorClose = afterRuns.filter(
        r => !r.insulated && (r.plusNet === 'v_motor' || r.groundNet === 'm_drain' || r.plusNet === 'v5_lim'),
      );
      assert.equal(
        bareMotorClose.length,
        0,
        `${item.name}: bare parallel motor/servo feed run found: ${bareMotorClose.map(r => r.text).join('; ')}`,
      );
      assert.ok(
        afterMax <= 15.0 && afterMax <= beforeMax + 0.5 && (beforeMax <= 15.0 || afterMax < beforeMax * 0.5),
        `${item.name}: expected moving piece close run <= 15 mm and reduced (before=${beforeMax.toFixed(1)}, after=${afterMax.toFixed(1)})`,
      );
      const motorPairRuns = afterRuns.filter(r => r.plusNet === 'v_motor' && r.groundNet === 'm_drain');
      const motorPairMax = longestClosePowerRunMm(motorPairRuns);
      assert.ok(
        motorPairMax <= 5.0,
        `${item.name}: motor feed pair v_motor/m_drain must stay well separated (got ${motorPairMax.toFixed(1)} mm)`,
      );
      if (item.name === 'flapping-bird-3d') {
        assert.ok(motorPairMax <= 3.0, `flapping-bird v_motor and m_drain must stay well separated (got ${motorPairMax.toFixed(1)} mm)`);
      }
    }
  }
}

// 3. Guide heat-shrink instruction check on 555-blink-3d (has unavoidable 2.54 mm pins on USB-C 5V).
{
  const blinkSpec: Spec = JSON.parse(fs.readFileSync('test/circuits/555-blink-3d.json', 'utf8'));
  const blinkBuilt = build(blinkSpec, parts, { meshes, mode: 'full', arrange: false, style: 'minimal' });
  const design = designOf(blinkSpec, parts, meshes, blinkBuilt);
  const assembly = assemblyOf(design, parts);
  const audit = guideAuditData(design, assembly, parts);
  assert.ok(
    audit.texts.some(t => /heat-shrink sleeve over the .* stretch near .* where plus and ground run/i.test(t)),
    'guide must instruct builder to sleeve unavoidable close plus/ground stretch in heat-shrink',
  );
}

// 4. Made case: two neighbouring pins on USB-C (2.54 mm apart) feeding a distant load (50 mm away).
// Proves the short-stretch rule (wires diverge instead of running 50 mm parallel) and the calm Details line.
{
  const madeNearPins: Spec = {
    title: 'Made neighbouring pins test',
    defaults: { wire_dia_mm: 1.0, lead_len_mm: 5.0 },
    config: { placed: true, style: 'minimal' },
    parts: [
      { id: 'usb1', type: 'af-4090-usbc-breakout', pos: [-30, 0, 0], rot: [0, 0, 360], label: 'USB-C socket', part_source: 'library' },
      { id: 'r1', type: 'resistor', pos: [20, -14, 0], rot: [0, 0, 360], label: '330Ω' },
      { id: 'd1', type: 'led', pos: [35, 14, 0], rot: [0, 0, 360], label: 'LED red' },
    ],
    nets: [
      { name: 'v5', pins: [['usb1', 'VBUS'], ['r1', 'Pin 0']] },
      { name: 'n1', pins: [['r1', 'Pin 1'], ['d1', 'anode']] },
      { name: 'gnd', pins: [['usb1', 'GND'], ['d1', 'cathode']] },
    ],
  };
  const built = build(madeNearPins, parts, { meshes, mode: 'full', arrange: false, style: 'minimal' });
  assert.equal(built.faults.length, 0, `madeNearPins faults: ${built.faults.map(f => f.text).join('; ')}`);
  const runs = built.closeRuns ?? [];
  const maxRun = longestClosePowerRunMm(runs);
  console.log(`\nMade neighbouring-pins case: max close run = ${maxRun.toFixed(1)} mm (total span 65 mm)`);
  for (const note of closePowerRunNotes(built)) console.log(`  Details: ${note}`);
  assert.ok(maxRun > 0 && maxRun <= 10.0, `neighbouring pins must keep close stretch short (got ${maxRun.toFixed(1)} mm)`);
  const notes = closePowerRunNotes(built);
  assert.ok(
    notes.some(line => /^Plus and ground run \d+\.\d+ mm apart for \d+\.\d+ mm near USB-C socket/.test(line)),
    `missing calm Details line for neighbouring pins; got: ${JSON.stringify(notes)}`,
  );
  assert.ok(runs.some(r => r.segments.length > 0), 'close stretch must carry 3D segments for the amber mark');
}

// 5. Made case: battery supply with a close bare power run triggers a danger, ranked ABOVE USB.
{
  const baseBatterySpec: Spec = {
    title: 'Made battery close-run test',
    defaults: { wire_dia_mm: 1.0, lead_len_mm: 5.0 },
    config: { placed: true, style: 'minimal' },
    parts: [
      { id: 'bat1', type: 'kc-batteryholder-18650', pos: [-35, 0, 0], rot: [0, 0, 360], label: '18650 holder', part_source: 'library' },
      { id: 'f1', type: 'kc-fuseholder-tr5-littel', pos: [-10, 0, 0], rot: [0, 0, 360], label: 'Fast fuse', part_source: 'library' },
      { id: 'chg1', type: 'af-2465-powerboost-1000c', pos: [15, 0, 0], rot: [0, 0, 360], label: 'PowerBoost 1000C', part_source: 'library' },
      { id: 'ptc1', type: 'kc-ptc-0zre0025ff', pos: [40, 0, 0], rot: [0, 0, 360], label: '250mA PTC', part_source: 'library' },
      { id: 'r1', type: 'resistor', pos: [55, 0, 0], rot: [0, 0, 360], label: '330Ω' },
      { id: 'd1', type: 'led', pos: [70, 0, 0], rot: [0, 0, 360], label: 'LED red' },
    ],
    nets: [
      { name: 'vbat_raw', insulated: true, pins: [['bat1', '+'], ['f1', '1']] },
      { name: 'vbat_fused', insulated: true, pins: [['f1', '2'], ['chg1', 'BAT']] },
      { name: 'v5_boost', insulated: true, pins: [['chg1', '5V'], ['ptc1', '1']] },
      { name: 'v5', pins: [['ptc1', '2'], ['r1', 'Pin 0']] },
      { name: 'n1', pins: [['r1', 'Pin 1'], ['d1', 'anode']] },
      { name: 'gnd', pins: [['bat1', '-'], ['chg1', 'GND'], ['d1', 'cathode']] },
    ],
  };
  const fakeLongBareClose: Pick<Built, 'parts' | 'nets' | 'faults' | 'closeRuns'> = {
    parts: baseBatterySpec.parts.map(p => ({
      id: p.id,
      type: p.type,
      pos: p.pos,
      rot: p.rot ?? [0, 0, 0],
      box: [p.pos[0] - 5, p.pos[0] + 5, p.pos[1] - 5, p.pos[1] + 5, -5, 5],
    })),
    nets: [
      { name: 'v5', kind: 'pwr', dia: 1, paths: [[[40, 0, -5], [55, 0, -5]]], joints: [] },
      { name: 'gnd', kind: 'gnd', dia: 1, paths: [[[40, 2.5, -5], [55, 2.5, -5]]], joints: [] },
    ],
    faults: [],
  };
  const batDangers = dangers(baseBatterySpec, fakeLongBareClose);
  console.log(`\nMade battery danger case (${batDangers.length} danger): ${batDangers[0]}`);
  assert.ok(
    batDangers.some(d => d.startsWith('Battery power wires run too close:') && /fire/i.test(d) && /heat-shrink/i.test(d)),
    `expected battery close-run danger, got: ${JSON.stringify(batDangers)}`,
  );

  // Same 15 mm bare close run on a USB supply is NOT yet a danger (below 25 mm USB limit), proving battery is stricter.
  const usbEquivalentSpec: Spec = {
    title: 'Made USB close-run test',
    parts: [
      { id: 'usb1', type: 'af-4090-usbc-breakout', pos: [0, 0, 0], rot: [0, 0, 360], label: 'USB-C 5V' },
      { id: 'r1', type: 'resistor', pos: [55, 0, 0], rot: [0, 0, 360], label: '330Ω' },
      { id: 'd1', type: 'led', pos: [70, 0, 0], rot: [0, 0, 360], label: 'LED red' },
    ],
    nets: [
      { name: 'v5', pins: [['usb1', 'VBUS'], ['r1', 'Pin 0']] },
      { name: 'n1', pins: [['r1', 'Pin 1'], ['d1', 'anode']] },
      { name: 'gnd', pins: [['usb1', 'GND'], ['d1', 'cathode']] },
    ],
  };
  const usbDangers15 = dangers(usbEquivalentSpec, fakeLongBareClose);
  assert.equal(usbDangers15.length, 0, `15 mm USB run should stay calm note, not danger: ${usbDangers15}`);

  // A very long (30 mm) bare close run on USB DOES become a danger.
  const fakeLong30: Pick<Built, 'parts' | 'nets' | 'faults'> = {
    ...fakeLongBareClose,
    nets: [
      { name: 'v5', kind: 'pwr', dia: 1, paths: [[[25, 0, -5], [55, 0, -5]]], joints: [] },
      { name: 'gnd', kind: 'gnd', dia: 1, paths: [[[25, 2.5, -5], [55, 2.5, -5]]], joints: [] },
    ],
  };
  const usbDangers30 = dangers(usbEquivalentSpec, fakeLong30);
  assert.ok(
    usbDangers30.some(d => d.startsWith('Power wires run too close:')),
    `30 mm bare USB run must trigger danger, got: ${JSON.stringify(usbDangers30)}`,
  );
}

// 6. Made case: Fix it widens a crowded close plus/ground stretch with small part moves and 0 faults.
{
  const blinkSpec: Spec = JSON.parse(fs.readFileSync('test/circuits/555-blink-3d.json', 'utf8'));
  const beforeFix = build(blinkSpec, parts, { meshes, mode: 'full', arrange: false, style: 'minimal' });
  const beforeLongest = longestClosePowerRunMm(beforeFix.closeRuns ?? []);
  const it = searchFix(blinkSpec, parts, meshes, 10_000, 60);
  let step = it.next();
  while (!step.done) step = it.next();
  const res = step.value;
  const afterFix = build(res.spec, parts, { meshes, mode: 'full', arrange: false, style: 'minimal' });
  const afterLongest = longestClosePowerRunMm(afterFix.closeRuns ?? []);
  console.log(
    `\nMade Fix-it widening case: faults ${res.faultsBefore} -> ${res.faultsAfter}, longest close ${beforeLongest.toFixed(1)} -> ${afterLongest.toFixed(1)} mm (${res.moved.length} parts moved)`,
  );
  assert.equal(afterFix.faults.length, 0, 'Fix it must never introduce faults while widening');
  assert.deepEqual(res.spec.nets, blinkSpec.nets, 'Fix it must never change netlist');
  assert.ok(afterLongest <= beforeLongest + 0.1, `Fix it must not worsen close run (${beforeLongest} -> ${afterLongest})`);
}

// 7. Red-vs-black 3D spacing guard on all 8 moving ready sculptures: smallest surface gap,
// and mm of red wire closer than 3 mm and 5 mm against ground wires and ground supports (0.5 mm sampling).
{
  const MOVING_RED_BLACK_LIMITS: Record<string, { minGapMm: number; close3Mm: number; close5Mm: number }> = {
    'carousel-3d':      { minGapMm: 2.26, close3Mm: 4.5,  close5Mm: 21.0 },
    'ferris-wheel-3d':  { minGapMm: 3.00, close3Mm: 0.0,  close5Mm: 29.5 },
    'flapping-bird-3d': { minGapMm: 2.25, close3Mm: 5.0,  close5Mm: 27.5 },
    'helicopter-3d':    { minGapMm: 3.30, close3Mm: 0.0,  close5Mm: 23.5 },
    'oil-rig-3d':       { minGapMm: 1.64, close3Mm: 6.0,  close5Mm: 20.0 },
    'radar-3d':         { minGapMm: 2.71, close3Mm: 3.0,  close5Mm: 26.0 },
    'rocket-pad-3d':    { minGapMm: 1.54, close3Mm: 3.5,  close5Mm: 16.5 },
    'servo-gate-3d':    { minGapMm: 1.54, close3Mm: 16.5, close5Mm: 40.0 },
  };
  const GAP_TOL_MM = 0.05;
  const LEN_TOL_MM = 0.5;
  const samplePolylines = (paths: readonly [number, number, number][][]) =>
    paths.flatMap(poly =>
      poly.slice(1).flatMap((end, idx) => {
        const start = poly[idx];
        const length = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2]);
        const steps = Math.ceil(length / 0.5);
        return Array.from({ length: steps + 1 }, (_, step): [number, number, number] => [
          start[0] + ((end[0] - start[0]) * step) / steps,
          start[1] + ((end[1] - start[1]) * step) / steps,
          start[2] + ((end[2] - start[2]) * step) / steps,
        ]);
      }),
    );

  console.log('\nMoving red-black 3D spacing (limits = live):');
  for (const [slug, limit] of Object.entries(MOVING_RED_BLACK_LIMITS)) {
    const spec: Spec = JSON.parse(fs.readFileSync(`public/ready/${slug}.json`, 'utf8'));
    const built = build(spec, parts, { meshes, mode: 'full', arrange: false });
    const redPoints = samplePolylines(built.nets.filter(net => net.kind === 'pwr').flatMap(net => net.paths));
    const groundPoints = samplePolylines([
      ...built.nets.filter(net => net.kind === 'gnd').flatMap(net => net.paths),
      ...built.supports.filter(sup => sup.material === 'gnd').flatMap(sup => sup.paths),
    ]);
    let minCenterDist = Infinity;
    let close3Count = 0;
    let close5Count = 0;
    for (const red of redPoints) {
      let nearest = Infinity;
      for (const black of groundPoints) {
        const dist = Math.hypot(red[0] - black[0], red[1] - black[1], red[2] - black[2]);
        if (dist < nearest) nearest = dist;
      }
      if (nearest < minCenterDist) minCenterDist = nearest;
      if (nearest - 1 < 3) close3Count++;
      if (nearest - 1 < 5) close5Count++;
    }
    const minGapMm = minCenterDist - 1;
    const close3Mm = close3Count / 2;
    const close5Mm = close5Count / 2;
    console.log(
      `  ${slug.padEnd(18)} minGap=${minGapMm.toFixed(2)} (>=${limit.minGapMm.toFixed(2)})  <3mm=${close3Mm.toFixed(1)} (<=${limit.close3Mm.toFixed(1)})  <5mm=${close5Mm.toFixed(1)} (<=${limit.close5Mm.toFixed(1)})`,
    );
    assert.ok(
      minGapMm >= limit.minGapMm - GAP_TOL_MM,
      `${slug}: red-black min gap ${minGapMm.toFixed(2)} mm < live ${limit.minGapMm.toFixed(2)} mm (-${GAP_TOL_MM})`,
    );
    assert.ok(
      close3Mm <= limit.close3Mm + LEN_TOL_MM,
      `${slug}: red closer than 3 mm is ${close3Mm.toFixed(1)} mm > live ${limit.close3Mm.toFixed(1)} mm (+${LEN_TOL_MM})`,
    );
    assert.ok(
      close5Mm <= limit.close5Mm + LEN_TOL_MM,
      `${slug}: red closer than 5 mm is ${close5Mm.toFixed(1)} mm > live ${limit.close5Mm.toFixed(1)} mm (+${LEN_TOL_MM})`,
    );
  }
}

console.log('\nkeep-apart: ALL PASSED');
