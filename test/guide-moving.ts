// node test/guide-moving.ts: full verification of moving-sculpture printed guides across all 7 moving
// sculptures at default size and 3 other sizes (28 parametric runs + all 7 public/ready moving files + 18650-lantern-3d).
// Checks: 1:1 static & moving wire coverage, 0.1 mm shape rebuild, every wire in exactly one panel/upright/single,
// every joint made in exactly one step, bearings/wheels/bands steps, zero wire-inside-wire, >= 0.20 mm bearing
// clearance, >= 1.0 mm label gap, >= 8 pt fonts, clean shop words, honest warnings, missing-wing failure proof,
// and before/after sheet count + flat-joint summary table. Every check runs on every guide: the test fails
// once at the end with the full list of failures.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { guideAuditData } from '../src/guide/contents.ts';
import { decodeMesh, designOf, placeParts } from '../src/guide/design.ts';
import { findCloseLabelPairs, findLabelObstacleOverlaps } from '../src/guide/labels.ts';
import { assemblyOf } from '../src/guide/order.ts';
import { draftingDrawingArea } from '../src/guide/sheets.ts';
import { MOVING_DRAFT_NOTE, shoppingList } from '../src/guide/words.ts';
import {
  checkKineticGuideModel,
  kineticPieceRebuildErrorMm,
  makeCarouselSpec,
  makeFerrisWheelSpec,
  makeFlappingBirdSpec,
  makeHelicopterSpec,
  makeOilRigSpec,
  makeRadarSpec,
  makeServoGateSpec,
} from '../src/kinetic/index.ts';
import type { PartMesh, Parts, Spec } from '../src/types.ts';

const MIN_FONT_8PT_MM = 2.822;
const REBUILD_TOL_MM = 0.1;

/** Baseline Letter sheet counts measured before this rewrite. */
const BEFORE_SHEETS: Record<string, number> = {
  '18650-lantern-3d': 15, // as of 2026-12-31: may only go down
  'flapping-bird-3d': 37,
  'ferris-wheel-3d': 39,
  'oil-rig-3d': 36,
  'helicopter-3d': 36,
  'servo-gate-3d': 22,
  'carousel-3d': 38,
};

function loadAssets(): { parts: Parts; meshes: Record<string, PartMesh> } {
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
  return { parts, meshes };
}

const { parts, meshes } = loadAssets();

const BANNED_SHOP_WORDS: RegExp[] = [
  /through-hole component or breakout board/i,
  /\b(diode|resistor|capacitor|wire)\s+\1\b/i,
  /\bcap ceramic capacitor\b/i,
  /Vcc Supply Voltage/,
  /\bPin [01]\b/,
];

type SummaryRow = {
  label: string;
  beforeSheets: string;
  afterSheets: number;
  steps: number;
  flatJoints: number;
  totalJoints: number;
  pieces: number;
};

const rows: SummaryRow[] = [];

/** Every failure found, in order; the test reports the whole list once at the end. */
const failures: string[] = [];

/** Records a check; false when it failed. The run goes on. */
function check(what: string, ok: boolean): boolean {
  if (!ok) failures.push(what);
  return ok;
}

/** Records a deep comparison; a mismatch names both sides. */
function same(what: string, got: unknown, expected: unknown): boolean {
  const a = JSON.stringify(got), b = JSON.stringify(expected);
  return check(a === b ? what : `${what}\n      got:      ${a}\n      expected: ${b}`, a === b);
}

/** Runs one guide's checks; a throw inside (a missing layout) is kept as a failure so the next guide still runs. */
function runGuide(label: string, verify: () => void) {
  try {
    verify();
  } catch (e) {
    failures.push(`${label}: threw: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function verifyMovingGuide(spec: Spec, label: string, readySlug?: string) {
  const placed = placeParts(spec, parts, meshes);
  const design = designOf(placed, parts, meshes);
  if (!check(`${label}: expected BuiltKinetic`, Boolean(design.built.kinetic))) return;
  if (!check(`${label}: sculpture must be covered by kineticGuide`, Boolean(design.kineticGuide?.covered))) return;
  same(`${label}: kinetic guide faults`, design.kineticFaults.map(f => f.message), []);
  same(`${label}: unexpected DO NOT BUILD problems`, design.problems, []);

  const bk = design.built.kinetic!;
  const kg = design.kineticGuide!;
  const assembly = assemblyOf(design, parts);

  // 1. Every wire of every static & moving brass body is in EXACTLY ONE piece and rebuilds within 0.1 mm.
  const modelFaults = checkKineticGuideModel(bk, kg);
  same(`${label}: checkKineticGuideModel failed`, modelFaults.map(f => f.message), []);
  for (const kp of kg.pieces) {
    const err = kineticPieceRebuildErrorMm(kp);
    check(`${label} ${kp.id}: rebuild err ${err.toFixed(3)} mm > ${REBUILD_TOL_MM} mm`, err <= REBUILD_TOL_MM);
  }

  // 2. Every turning brass bearing has >= 0.20 mm radial clearance.
  for (const bg of kg.bearings) {
    if (bg.isPressFitSpline) continue;
    check(`${label} bearing ${bg.spec.id}: clearance ${bg.clearanceMm.toFixed(3)} < 0.20 mm`, bg.clearanceMm >= 0.2 - 1e-6);
    check(`${label} bearing ${bg.spec.id}: radialPlay ${bg.spec.radialPlayMm.toFixed(3)} < 0.20 mm`, bg.spec.radialPlayMm >= 0.2 - 1e-6);
  }

  // 3. Every wire (circuit AND kinetic) belongs to EXACTLY ONE panel, upright, or single piece!
  const seenWireNums = new Set<number>();
  for (const unit of assembly.units) {
    const inUnit = [
      ...unit.partition.panels.flatMap(p => p.pieceNumbers),
      ...unit.partition.uprights,
      ...unit.partition.singles,
    ];
    for (const num of inUnit) {
      check(`${label}: wire #${num} assigned to more than one panel/upright/single`, !seenWireNums.has(num));
      seenWireNums.add(num);
    }
  }
  const totalWireCount = assembly.pieces.length + assembly.kineticPieces.length;
  same(`${label}: expected all ${totalWireCount} wires in partition`, seenWireNums.size, totalWireCount);

  // 4. Every kinetic piece appears in EXACTLY ONE step!
  const stepKineticNums = assembly.steps.flatMap(s => s.kineticPieces);
  same(`${label}: kinetic pieces step count mismatch`, stepKineticNums.length, assembly.kineticPieces.length);
  same(`${label}: duplicate kinetic piece across steps`, new Set(stepKineticNums).size, assembly.kineticPieces.length);

  // 5. Every bearing, wheel, and band (or servo horn/soft lead) has a step in the required order:
  //    circuit tested first -> frame -> moving -> bearings -> wheels/motor -> bands -> first run & troubleshooting.
  const circuitCheckIdx = assembly.steps.findIndex(s => s.kind === 'check' && s.unitId === 'circuit-unit');
  const firstPowerIdx = assembly.steps.findIndex(s => s.kind === 'power');
  const bandsIdx = assembly.steps.findIndex(s => s.kind === 'bands');
  check(`${label}: circuit must be tested with power first`, circuitCheckIdx >= 0);
  check(`${label}: bands/soft-leads step must come after circuit test`, bandsIdx > circuitCheckIdx);
  same(`${label}: first run & troubleshooting must be the final step`, firstPowerIdx, assembly.steps.length - 1);

  const stepText = (s: typeof assembly.steps[number]) => `${s.title} ${s.note} ${s.pieceLines.join(' ')} ${s.partLines.join(' ')}`;
  if (bk.drive.driveMechanism === 'direct-gearbox') {
    check(`${label}: every turning bearing must have a bearing step`, assembly.steps.some(s => s.kind === 'bearing'));
    check(`${label}: geared motor must have a step`, assembly.steps.some(s => s.kind === 'motor' || /n20|gearmotor|motor/i.test(stepText(s))));
    check(`${label}: direct coupling and speed board step must appear`, assembly.steps.some(s => s.kind === 'bands' && /d-shaft|1803bk|speed board/i.test(stepText(s))));
    check(`${label}: speed board step must remind builder to check labels printed under the 1803BK board`, assembly.steps.some(s => s.kind === 'bands' && /labels printed under your/i.test(stepText(s))));
    check(`${label}: guide must state motor tab A / motor tab B have no polarity (swap to reverse)`, assembly.steps.some(s => /motor tab A.*motor tab B/i.test(stepText(s))));
  } else {
    check(`${label}: servo gate must cover soft leads and contact wipe`, assembly.steps.some(s => s.kind === 'bands' && /soft|horn|contact/i.test(stepText(s))));
  }

  // 6. Audit drawings, labels (>= 1.0 mm gap), font sizes (>= 8 pt), honest warnings, and clean shop words.
  const audit = guideAuditData(design, assembly, parts, 'letter');
  check(`${label}: clean moving guide must show calm draft line`, audit.texts.includes(MOVING_DRAFT_NOTE));
  check(`${label}: clean moving guide must NOT show DO NOT BUILD`, !audit.texts.includes('DO NOT BUILD'));
  const allGuideText = audit.texts.join('\n');
  check(`${label}: guide must not list screw/washer sizes (M1..M6)`, !/\bM[1-6]\b/.test(allGuideText));
  check(`${label}: geared guide must not mention rubber bands`, !/\brubber band/i.test(allGuideText));
  same(`${label}: every step must have a picture`, audit.stepDrawings.length, assembly.steps.length);

  for (const { name: drawName, drawing } of audit.realSizeDrawings) {
    for (const wm of drawing.wireMeasures) {
      check(
        `${label} ${drawName}: drawn wire width ${wm.drawnWidthMm} != diameter ${wm.diameterMm}`,
        Math.abs(wm.drawnWidthMm - wm.diameterMm) <= 0.005,
      );
    }
    for (const dim of drawing.dimensions) {
      const m = /(\d+(?:\.\d+)?)/.exec(dim.text);
      if (!check(`${label} ${drawName}: dimension "${dim.text}" missing numeric value`, Boolean(m))) continue;
      const shown = Number(m![1]);
      const tol = dim.unit === 'deg' ? 0.55 : 0.15;
      check(
        `${label} ${drawName}: dimension "${dim.text}" != geometry ${dim.geometryValue}`,
        Math.abs(shown - dim.geometryValue) <= tol,
      );
    }
    if (drawing.wireRects.length > 0) {
      const hitWires = findLabelObstacleOverlaps(drawing.labelBoxes, drawing.wireRects, 0.7);
      same(
        `${label} ${drawName}: label overlaps wire`,
        hitWires.map(h => `"${h.label.text}" (gap ${h.gapMm.toFixed(2)} mm)`),
        [],
      );
    }
  }

  for (const { name: drawName, drawing } of audit.drawings) {
    check(`${label} ${drawName}: empty drawing`, drawing.shapeCount > 0);
    const close = findCloseLabelPairs(drawing.labelBoxes, 1.0);
    same(
      `${label} ${drawName}: overlapping/close labels`,
      close.map(p => `"${p.a.text}" vs "${p.b.text}" (${p.gapMm.toFixed(2)} mm)`),
      [],
    );
    if (drawing.partRects.length > 0) {
      const hitParts = findLabelObstacleOverlaps(drawing.labelBoxes, drawing.partRects, 0.8);
      same(
        `${label} ${drawName}: label overlaps a part`,
        hitParts.map(h => `"${h.label.text}" (gap ${h.gapMm.toFixed(2)} mm)`),
        [],
      );
    }
    for (const lb of drawing.labelBoxes) {
      check(`${label} ${drawName}: "${lb.text}" font ${lb.fontSizeMm} mm < 8 pt`, lb.fontSizeMm >= MIN_FONT_8PT_MM);
    }
  }

  const shop = shoppingList(design.spec, design.built, assembly.pieces, parts, kg);
  for (const item of shop) {
    for (const re of BANNED_SHOP_WORDS) {
      check(`${label}: banned shop phrase ${re} in name "${item.name}"`, !re.test(item.name));
      check(`${label}: banned shop phrase ${re} in detail "${item.detail}"`, !re.test(item.detail));
    }
  }

  if (readySlug === 'flapping-bird-3d') {
    check(`flapping-bird-3d estimated sheets ${audit.estimatedSheets} exceeds goal of <= 18`, audit.estimatedSheets <= 18);
  }

  rows.push({
    label,
    beforeSheets: readySlug && BEFORE_SHEETS[readySlug] ? String(BEFORE_SHEETS[readySlug]) : '-',
    afterSheets: audit.estimatedSheets,
    steps: assembly.steps.length,
    flatJoints: assembly.flatJointCount,
    totalJoints: assembly.totalJointCount,
    pieces: totalWireCount,
  });
}

// A. Prove that a missing body MUST fail the test (explicitly leave out the bird's left wing!).
{
  const birdSpec: Spec = JSON.parse(fs.readFileSync('public/ready/flapping-bird-3d.json', 'utf8'));
  const birdDesign = designOf(placeParts(birdSpec, parts, meshes), parts, meshes);
  assert.ok(birdDesign.built.kinetic && birdDesign.kineticGuide);
  const withoutLeftWing = {
    ...birdDesign.kineticGuide,
    pieces: birdDesign.kineticGuide.pieces.filter(p => p.sourceId !== 'bird-wing-left'),
  };
  const missingFaults = checkKineticGuideModel(birdDesign.built.kinetic, withoutLeftWing);
  assert.ok(
    missingFaults.some(f => f.kind === 'missing-wire' && f.message.includes('bird-wing-left')),
    `Leaving out bird-wing-left MUST fail checkKineticGuideModel (got: ${missingFaults.map(f => f.message).join('; ')})`,
  );
  console.log(`Missing-wing proof PASSED: omitting bird-wing-left failed cleanly ("${missingFaults[0].message}")`);
}

// B. Verify static 18650-lantern-3d stays <= its before sheet count (15).
{
  const blinkSpec: Spec = JSON.parse(fs.readFileSync('public/ready/18650-lantern-3d.json', 'utf8'));
  const blinkDesign = designOf(placeParts(blinkSpec, parts, meshes), parts, meshes);
  const blinkAssembly = assemblyOf(blinkDesign, parts);
  const blinkAudit = guideAuditData(blinkDesign, blinkAssembly, parts, 'letter');
  assert.equal(blinkDesign.problems.length, 0);
  assert.ok(
    blinkAudit.estimatedSheets <= BEFORE_SHEETS['18650-lantern-3d'],
    `18650-lantern-3d sheets ${blinkAudit.estimatedSheets} > before ${BEFORE_SHEETS['18650-lantern-3d']}`,
  );
  rows.push({
    label: 'ready/18650-lantern-3d',
    beforeSheets: String(BEFORE_SHEETS['18650-lantern-3d']),
    afterSheets: blinkAudit.estimatedSheets,
    steps: blinkAssembly.steps.length,
    flatJoints: blinkAssembly.flatJointCount,
    totalJoints: blinkAssembly.totalJointCount,
    pieces: blinkAssembly.pieces.length,
  });
}

// C. All 7 public/ready moving sculptures.
for (const slug of ['flapping-bird-3d', 'ferris-wheel-3d', 'oil-rig-3d', 'helicopter-3d', 'radar-3d', 'servo-gate-3d', 'carousel-3d']) {
  const spec: Spec = JSON.parse(fs.readFileSync(`public/ready/${slug}.json`, 'utf8'));
  runGuide(`ready/${slug}`, () => verifyMovingGuide(spec, `ready/${slug}`, slug));
}

// D. All 7 moving sculptures at default size + 3 other sizes (28 parametric runs).
const parametricCases: [string, Spec][] = [
  ['bird-default-128', makeFlappingBirdSpec({ wingspanMm: 128 })],
  ['bird-small-96',    makeFlappingBirdSpec({ wingspanMm: 96 })],
  ['bird-mid-112',     makeFlappingBirdSpec({ wingspanMm: 112 })],
  ['bird-large-154',   makeFlappingBirdSpec({ wingspanMm: 154 })],
  ['ferris-default-120', makeFerrisWheelSpec({ wheelDiameterMm: 120, spokeCount: 8, gondolaCount: 8 })],
  ['ferris-small-80',    makeFerrisWheelSpec({ wheelDiameterMm: 80, spokeCount: 6, gondolaCount: 6 })],
  ['ferris-mid-100',     makeFerrisWheelSpec({ wheelDiameterMm: 100, spokeCount: 8, gondolaCount: 6 })],
  ['ferris-large-148',   makeFerrisWheelSpec({ wheelDiameterMm: 148, spokeCount: 10, gondolaCount: 10 })],
  ['rig-default-88',   makeOilRigSpec({ towerHeightMm: 88, strokeLengthMm: 22 })],
  ['rig-small-70',     makeOilRigSpec({ towerHeightMm: 70, strokeLengthMm: 16 })],
  ['rig-mid-105',      makeOilRigSpec({ towerHeightMm: 105, strokeLengthMm: 26 })],
  ['rig-large-125',    makeOilRigSpec({ towerHeightMm: 125, strokeLengthMm: 30 })],
  ['heli-default-64',  makeHelicopterSpec({ rotorRadiusMm: 64, bladeCount: 4, bodyScale: 1.0 })],
  ['heli-small-50',    makeHelicopterSpec({ rotorRadiusMm: 50, bladeCount: 2, bodyScale: 0.9 })],
  ['heli-mid-72',      makeHelicopterSpec({ rotorRadiusMm: 72, bladeCount: 3, bodyScale: 1.1 })],
  ['heli-large-78',    makeHelicopterSpec({ rotorRadiusMm: 78, bladeCount: 4, bodyScale: 1.2 })],
  ['radar-default-48', makeRadarSpec({ dishDiameterMm: 48, towerHeightMm: 44 })],
  ['radar-small-38',   makeRadarSpec({ dishDiameterMm: 38, towerHeightMm: 38 })],
  ['radar-mid-56',     makeRadarSpec({ dishDiameterMm: 56, towerHeightMm: 50 })],
  ['radar-large-64',   makeRadarSpec({ dishDiameterMm: 64, towerHeightMm: 56 })],
  ['gate-default-44',  makeServoGateSpec({ armLengthMm: 44 })],
  ['gate-small-34',    makeServoGateSpec({ armLengthMm: 34 })],
  ['gate-mid-40',      makeServoGateSpec({ armLengthMm: 40 })],
  ['gate-large-54',    makeServoGateSpec({ armLengthMm: 54 })],
  ['carousel-def-112', makeCarouselSpec({ canopyDiameterMm: 112, ribCount: 6, seatCount: 6 })],
  ['carousel-96',      makeCarouselSpec({ canopyDiameterMm: 96, ribCount: 6, seatCount: 6 })],
  ['carousel-124',     makeCarouselSpec({ canopyDiameterMm: 124, ribCount: 8, seatCount: 6 })],
  ['carousel-136',     makeCarouselSpec({ canopyDiameterMm: 136, ribCount: 8, seatCount: 8 })],
];

for (const [label, spec] of parametricCases) {
  runGuide(label, () => verifyMovingGuide(spec, label));
}

// F. Rocket launch pad guide: units in build order, every tower and gantry arm wire in a step, bearings and horn, hand test, trouble rows.
{
  const spec: Spec = JSON.parse(fs.readFileSync('public/ready/rocket-pad-3d.json', 'utf8'));
  const design = designOf(placeParts(spec, parts, meshes), parts, meshes);
  assert.ok(design.kineticGuide?.covered, 'rocket-pad-3d: sculpture must be covered by kineticGuide');
  const kg = design.kineticGuide!;
  const assembly = assemblyOf(design, parts);
  const unitIds = new Set(kg.unitOrder.map(u => u.id));
  assert.deepEqual(kg.unitOrder.map(u => u.stage), ['frame', 'frame', 'moving', 'frame', 'bearing'], 'rocket-pad-3d: unit order');
  for (const piece of kg.pieces) assert.ok(unitIds.has(piece.unitId), `rocket-pad-3d: piece ${piece.id} has no step`);
  for (const id of ["rocket-service-tower", "rocket-gantry-arms"]) {
    const count = kg.pieces.filter(p => p.sourceId === id).length;
    assert.ok(count >= 4, `rocket-pad-3d: ${id} has only ${count} numbered pieces`);
  }
  assert.equal(assembly.kineticPieces.length, kg.pieces.length, 'rocket-pad-3d: every piece gets a number');
  const numbered = new Set(assembly.steps.flatMap(s => s.kineticPieces));
  for (const piece of assembly.kineticPieces) assert.ok(numbered.has(piece.number), `rocket-pad-3d: piece ${piece.number} is in no step`);
  assert.ok(kg.bearings.some(b => b.spec.id === 'rocket-guide-lo') && kg.bearings.some(b => b.spec.id === 'rocket-guide-hi'), 'rocket-pad-3d: tower guide bearings missing');
  assert.ok(kg.unitOrder.some(u => /test by hand/.test(u.name)), 'rocket-pad-3d: no hand test step');
  assert.ok(kg.troubleshooting.some(t => /Gantry arms/.test(t.symptom)), 'rocket-pad-3d: trouble table has no gantry arm row');
  assert.ok(kg.firstRunSteps.some(t => /gantry arms/i.test(t)), 'rocket-pad-3d: no first-run gantry arm check');
}

// E. Largest Ferris wheel (160 mm): an oversized real-size drawing splits across 1:1 sheets with match marks and
//    join seams, and no part of the drawing falls off the sheets. The check proves full coverage of the whole drawing:
//    the tiles together span its exact width and height (no strip left off at a shifted edge), they reach across it
//    without a gap along either axis, and every sheet is a full page at 1:1 (or the whole drawing when it is smaller
//    than a page) and carries its match marks and join seams.
{
  const bigWheel = makeFerrisWheelSpec({ wheelDiameterMm: 160, spokeCount: 10, gondolaCount: 10 });
  const bigDesign = designOf(placeParts(bigWheel, parts, meshes), parts, meshes);
  const bigAssembly = assemblyOf(bigDesign, parts);
  const before = failures.length;
  const tolerance = 0.01;
  for (const paper of ['letter', 'a4'] as const) {
    const bigAudit = guideAuditData(bigDesign, bigAssembly, parts, paper);
    const tilePage = draftingDrawingArea(paper);
    const area = { width: tilePage.width - 2, height: Math.max(40, tilePage.height - 2) };
    const oversized = bigAudit.realSizeDrawings.filter(d => !d.drawing.fits(area));
    check(`160 mm Ferris wheel (${paper}) must have >= 1 oversized piece requiring multi-sheet tiling`, oversized.length >= 1);
    for (const { name, drawing } of oversized) {
      const tiles = drawing.computeTiles(area);
      check(`160 mm Ferris ${name} (${paper}) must split into >= 2 tiles`, tiles.length >= 2);
      check(`160 mm Ferris ${name} (${paper}): every tile must carry match marks and join seam`, tiles.every(t => t.matchMarks.length >= 2 && t.joins.length >= 1));
      for (const t of tiles) {
        const w = t.x1 - t.x0, h = t.y1 - t.y0;
        check(
          `160 mm Ferris ${name} (${paper}) sheet ${t.index + 1}: ${w.toFixed(2)} x ${h.toFixed(2)} mm is not a full ${area.width.toFixed(2)} x ${area.height.toFixed(2)} mm page (or the whole ${drawing.size.width.toFixed(2)} x ${drawing.size.height.toFixed(2)} mm drawing) at 1:1`,
          w >= Math.min(area.width, drawing.size.width) - tolerance && h >= Math.min(area.height, drawing.size.height) - tolerance,
        );
      }
      const unionW = Math.max(...tiles.map(t => t.x1)) - Math.min(...tiles.map(t => t.x0));
      const unionH = Math.max(...tiles.map(t => t.y1)) - Math.min(...tiles.map(t => t.y0));
      check(`160 mm Ferris ${name} (${paper}): tile width union ${unionW.toFixed(2)} != ${drawing.size.width.toFixed(2)} (part of the drawing is off the sheets)`, Math.abs(unionW - drawing.size.width) <= 0.1);
      check(`160 mm Ferris ${name} (${paper}): tile height union ${unionH.toFixed(2)} != ${drawing.size.height.toFixed(2)} (part of the drawing is off the sheets)`, Math.abs(unionH - drawing.size.height) <= 0.1);
      // No gap between sheets: along each axis the sheets cover the whole drawing from edge to edge.
      const covered = (lo: (t: typeof tiles[number]) => number, hi: (t: typeof tiles[number]) => number) => {
        const spans = tiles.map(t => [lo(t), hi(t)] as [number, number]).sort((a, b) => a[0] - b[0]);
        let reach = spans[0][0];
        for (const [a, b] of spans) { if (a > reach + tolerance) return false; reach = Math.max(reach, b); }
        return true;
      };
      check(`160 mm Ferris ${name} (${paper}): a strip of the drawing falls between two sheets across the width`, covered(t => t.x0, t => t.x1));
      check(`160 mm Ferris ${name} (${paper}): a strip of the drawing falls between two sheets down the height`, covered(t => t.y0, t => t.y1));
    }
  }
  if (failures.length === before) console.log('160 mm Ferris wheel multi-sheet tiling proof PASSED on Letter and A4 (match marks, full-page tiles, whole-drawing union)');
}

console.log('\nSculpture              | Sheets (bef->aft) | Steps | Flat joints / total | Wires');
console.log('-----------------------+-------------------+-------+---------------------+------');
for (const r of rows) {
  const sh = `${r.beforeSheets} -> ${r.afterSheets}`;
  const fj = `${r.flatJoints} / ${r.totalJoints}`;
  console.log(
    `${r.label.padEnd(22)} | ${sh.padStart(17)} | ${String(r.steps).padStart(5)} | ${fj.padStart(19)} | ${String(r.pieces).padStart(5)}`,
  );
}
if (failures.length > 0) {
  console.log(`\nguide-moving: ${failures.length} failure(s):`);
  for (const f of failures) console.log(`  ${f}`);
  assert.fail(`guide-moving: ${failures.length} failure(s)`);
}
console.log(`\nguide-moving: all ${rows.length} guides verified (7 ready movers + 28 parametric sizes + 18650-lantern-3d + missing-wing proof)`);
