// node test/guide-labels.ts: all-sheets quality and label-placement audit across EVERY ready guide
// (still and moving, Letter and A4). Fails on:
// - any pair of overlapping (or < 1.0 mm close) label boxes on any drawing
// - any label overlapping a joint dot or arrow head (or 1:1 wire / map part)
// - any label outside its frame
// - any text under 7 pt at print size
// - any step picture with subject fill ratio < 70%
// - any real wire piece shorter than 8.0 mm
// - any step silently dropping pieces from its instructions
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { MIN_GUIDE_PIECE_MM } from '../src/guide/build-rules.ts';
import { guideAuditData } from '../src/guide/contents.ts';
import { decodeMesh, designOf, placeParts } from '../src/guide/design.ts';
import {
  findCloseLabelPairs,
  findLabelObstacleOverlaps,
  findOutsideFrameLabels,
  MIN_FONT_7PT_MM,
} from '../src/guide/labels.ts';
import { assemblyOf } from '../src/guide/order.ts';
import type { PaperName } from '../src/guide/sheets.ts';
import type { PartMesh, Parts, Spec } from '../src/types.ts';

const MM_TO_PT = 72 / 25.4;
const PAPERS: PaperName[] = ['letter', 'a4'];
const MIN_FILL_RATIO = 0.70;
const LEN_TOL_MM = 0.05;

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
const ready: { name: string }[] = JSON.parse(fs.readFileSync('public/ready/index.json', 'utf8'));

type MetricRow = {
  name: string;
  drawings: number;
  labels: number;
  minFillPct: number;
  overlaps: number;
  minPt: number;
  maxPcsNonPanel: number;
  maxPcsAll: number;
  shortestMm: number;
};

const rows: MetricRow[] = [];
const failures: string[] = [];

for (const { name } of ready) {
  const raw: Spec = JSON.parse(fs.readFileSync(`public/ready/${name}.json`, 'utf8'));
  const placed = placeParts(raw, parts, meshes);
  const design = designOf(placed, parts, meshes);
  const assembly = assemblyOf(design, parts);

  // 1. No real cut wire piece under 8.0 mm
  const allLengths = [
    ...assembly.pieces.map(p => p.cutLength),
    ...assembly.kineticPieces.map(kp => kp.cutLengthMm),
  ];
  const shortestMm = allLengths.length ? Math.min(...allLengths) : 999;
  if (shortestMm < MIN_GUIDE_PIECE_MM - LEN_TOL_MM) {
    failures.push(`${name}: shortest real wire piece is ${shortestMm.toFixed(2)} mm (< ${MIN_GUIDE_PIECE_MM} mm)`);
  }

  // 2. Step splitting and complete piece listing (no silent truncation)
  // Stand steps are one job per picture: all legs under parts in one step (front and back when crowded), at most 8.
  const isStandStep = (s: { pieces: number[]; kineticPieces: number[] }) =>
    s.pieces.length + s.kineticPieces.length > 0 &&
    s.pieces.every(n => assembly.pieces.find(p => p.number === n)?.kind === 'support') &&
    s.kineticPieces.every(n => assembly.kineticPieces.find(k => k.number === n)?.unitId === 'circuit-stand');
  // Kinetic steps are one shape or job per step, however many pieces ("#46-51 83 mm each, 6 horses"), and a ground
  // tree that meets itself is one "Wire the grounds" step. Any other step with circuit wires holds at most 6
  // (a ground-rail stand step 8).
  const isGroundStep = (s: { pieces: number[] }) =>
    s.pieces.length > 0 && s.pieces.every(n => assembly.pieces.find(p => p.number === n)?.kind === 'gnd');
  const overLimit = assembly.steps
    .filter(s => s.kind !== 'panel')
    .filter(s => !(s.pieces.length === 0 && s.kineticPieces.length > 0))
    .filter(s => !isGroundStep(s))
    .map(s => ({ count: s.pieces.length + s.kineticPieces.length, limit: isStandStep(s) ? 8 : 6 }))
    .filter(s => s.count > s.limit);
  const maxPcsAll = Math.max(
    0,
    ...assembly.steps.map(s => s.pieces.length + s.kineticPieces.length),
  );
  if (overLimit.length > 0) {
    const worst = overLimit[0];
    failures.push(`${name}: non-panel step has ${worst.count} new pieces (limit <= ${worst.limit}${worst.limit === 8 ? ', stand steps' : ''})`);
  }
  assembly.steps.forEach((step, idx) => {
    const stepText = `${step.title} ${step.note} ${step.pieceLines.join(' ')} ${step.partLines.join(' ')}`;
    // Every circuit piece in the step must be explicitly referenced by number.
    for (const num of step.pieces) {
      if (!stepText.includes(`#${num}`) && !stepText.includes(`Piece ${num}`) && !stepText.includes(`piece ${num}`)) {
        failures.push(`${name} step ${idx + 1}: circuit piece #${num} missing from step text`);
      }
    }
    if (!step.title || !(step.note || step.pieceLines.length || step.partLines.length)) {
      failures.push(`${name} step ${idx + 1}: missing title or step text`);
    }
    const fullStepText = `${step.title} ${step.note} ${step.pieceLines.join(' ')} ${step.partLines.join(' ')}`;
    if (/its open end/i.test(fullStepText)) {
      failures.push(`${name} step ${idx + 1}: vague "its open end" text`);
    }
    if (/>=|<=/.test(fullStepText)) {
      failures.push(`${name} step ${idx + 1}: raw ">=" or "<=" inequality in text`);
    }
    if (/control-panel stand leg/i.test(fullStepText)) {
      failures.push(`${name} step ${idx + 1}: generic "Control-panel stand leg" not replaced with carried part`);
    }
  });
  if (name === 'flapping-bird-3d') {
    const birdJoins = assembly.steps.filter(s => s.unitId === 'bird-frame' && s.kind === 'raise');
    if (birdJoins.length < 3) {
      failures.push(`${name}: bird-frame needs one assembly picture per panel join (got ${birdJoins.length})`);
    }
  }

  // 3. Every drawing across BOTH Letter and A4 sheets
  let minFillRatio = 1.0;
  let minFontMm = Infinity;
  let totalLabels = 0;
  let totalDrawings = 0;
  let overlapCount = 0;

  for (const paper of PAPERS) {
    const audit = guideAuditData(design, assembly, parts, paper);
    totalDrawings += audit.drawings.length;

    for (const { stepNumber, drawing } of audit.stepDrawings) {
      const fr = drawing.fillRatio ?? 0;
      if (fr < minFillRatio) minFillRatio = fr;
      if (fr < MIN_FILL_RATIO) {
        failures.push(`${name} [${paper}] step-${stepNumber}: fill ratio ${(fr * 100).toFixed(1)}% < ${MIN_FILL_RATIO * 100}%`);
      }
    }

    for (const { name: drawName, drawing } of audit.drawings) {
      totalLabels += drawing.labelBoxes.length;
      const tag = `${name} [${paper}] ${drawName}`;

      // 3a. Label-vs-label overlap (strictly >= 1.0 mm separation -> 0 overlaps)
      const close = findCloseLabelPairs(drawing.labelBoxes, 1.0);
      if (close.length > 0) {
        overlapCount += close.length;
        failures.push(
          `${tag}: ${close.length} label collision(s): ${close.slice(0, 3).map(c => `"${c.a.text}" vs "${c.b.text}" (${c.gapMm.toFixed(2)} mm)`).join('; ')}`,
        );
      }

      // 3b. Label over ANY joint dot or pin dot (strictly > 0 mm clearance)
      if (drawing.dotRects.length > 0) {
        const dotHits = findLabelObstacleOverlaps(drawing.labelBoxes, drawing.dotRects, 0.05);
        if (dotHits.length > 0) {
          overlapCount += dotHits.length;
          failures.push(
            `${tag}: ${dotHits.length} label(s) over joint dot: ${dotHits.slice(0, 3).map(h => `"${h.label.text}" (gap ${h.gapMm.toFixed(2)} mm)`).join('; ')}`,
          );
        }
      }

      // 3c. Label over ANY arrow head or iron approach arrow (strictly > 0 mm clearance)
      if (drawing.arrowRects.length > 0) {
        const arrowHits = findLabelObstacleOverlaps(drawing.labelBoxes, drawing.arrowRects, 0.05);
        if (arrowHits.length > 0) {
          overlapCount += arrowHits.length;
          failures.push(
            `${tag}: ${arrowHits.length} label(s) over arrow: ${arrowHits.slice(0, 3).map(h => `"${h.label.text}" (gap ${h.gapMm.toFixed(2)} mm)`).join('; ')}`,
          );
        }
      }

      // 3d. Label over part (part map) or 1:1 wire (drafting sheets)
      if (drawing.partRects.length > 0) {
        const partHits = findLabelObstacleOverlaps(drawing.labelBoxes, drawing.partRects, 0.8);
        if (partHits.length > 0) {
          overlapCount += partHits.length;
          failures.push(`${tag}: ${partHits.length} label(s) over part`);
        }
      }
      if (drawing.wireRects.length > 0) {
        const wireHits = findLabelObstacleOverlaps(drawing.labelBoxes, drawing.wireRects, 0.7);
        if (wireHits.length > 0) {
          overlapCount += wireHits.length;
          failures.push(`${tag}: ${wireHits.length} label(s) over 1:1 wire`);
        }
      }

      // 3d-bis. Dimension text vs actual wire outlines, vs dimension/extension lines, and vs other dimension text
      if (drawing.dimensionLabelBoxes.length > 0) {
        if (drawing.wireOutlineRects.length > 0) {
          const dimWireHits = findLabelObstacleOverlaps(drawing.dimensionLabelBoxes, drawing.wireOutlineRects, 0.8);
          if (dimWireHits.length > 0) {
            overlapCount += dimWireHits.length;
            failures.push(
              `${tag}: ${dimWireHits.length} dimension(s) over wire outline: ${dimWireHits.slice(0, 3).map(h => `"${h.label.text}" (gap ${h.gapMm.toFixed(2)} mm)`).join('; ')}`,
            );
          }
        }
        const closeDims = findCloseLabelPairs(drawing.dimensionLabelBoxes, 2.0);
        if (closeDims.length > 0) {
          overlapCount += closeDims.length;
          failures.push(
            `${tag}: ${closeDims.length} close dimension pair(s): ${closeDims.slice(0, 3).map(c => `"${c.a.text}" vs "${c.b.text}" (${c.gapMm.toFixed(2)} mm)`).join('; ')}`,
          );
        }
      }
      if (drawing.dimLineRects.length > 0) {
        const dimLineHits = findLabelObstacleOverlaps(drawing.labelBoxes, drawing.dimLineRects, 0.3);
        if (dimLineHits.length > 0) {
          overlapCount += dimLineHits.length;
          failures.push(
            `${tag}: ${dimLineHits.length} label(s) crossing dimension/extension line: ${dimLineHits.slice(0, 3).map(h => `"${h.label.text}" (gap ${h.gapMm.toFixed(2)} mm)`).join('; ')}`,
          );
        }
      }

      // 3e. Label outside its frame
      const outside = findOutsideFrameLabels(drawing.labelBoxes, drawing.frameRect, 0.1);
      if (outside.length > 0) {
        overlapCount += outside.length;
        failures.push(
          `${tag}: ${outside.length} label(s) outside frame: ${outside.slice(0, 3).map(l => `"${l.text}" [${l.x0.toFixed(1)}..${l.x1.toFixed(1)}, ${l.y0.toFixed(1)}..${l.y1.toFixed(1)}] vs frame [${drawing.frameRect.x0.toFixed(1)}..${drawing.frameRect.x1.toFixed(1)}, ${drawing.frameRect.y0.toFixed(1)}..${drawing.frameRect.y1.toFixed(1)}]`).join('; ')}`,
        );
      }

      // 3f. Minimum text size >= 7 pt at print size
      for (const lb of drawing.labelBoxes) {
        const effMm = lb.fontSizeMm * drawing.printScale;
        if (effMm < minFontMm) minFontMm = effMm;
        if (effMm < MIN_FONT_7PT_MM) {
          failures.push(`${tag}: label "${lb.text}" is ${(effMm * MM_TO_PT).toFixed(1)} pt (< 7 pt)`);
        }
      }
    }
  }

  rows.push({
    name,
    drawings: totalDrawings,
    labels: totalLabels,
    minFillPct: minFillRatio * 100,
    overlaps: overlapCount,
    minPt: Number.isFinite(minFontMm) ? minFontMm * MM_TO_PT : 8.5,
    maxPcsNonPanel: Math.max(0, ...assembly.steps.filter(s => s.kind !== 'panel').map(s => s.pieces.length + s.kineticPieces.length)),
    maxPcsAll,
    shortestMm,
  });
}

console.log('\nGuide                  | Draw | Labels | MinFill | Overlaps | MinPt | MaxPcs(step/all) | ShortestMm');
console.log('-----------------------+------+--------+---------+----------+-------+------------------+-----------');
for (const r of rows) {
  console.log(
    `${r.name.padEnd(22)} | ${String(r.drawings).padStart(4)} | ${String(r.labels).padStart(6)} | ${`${r.minFillPct.toFixed(0)}%`.padStart(7)} | ${String(r.overlaps).padStart(8)} | ${r.minPt.toFixed(1).padStart(5)} | ${`${r.maxPcsNonPanel}/${r.maxPcsAll}`.padStart(16)} | ${r.shortestMm.toFixed(1).padStart(10)}`,
  );
}

if (failures.length > 0) {
  console.error(`\nguide-labels: ${failures.length} failure(s):`);
  for (const f of failures.slice(0, 40)) console.error(`  - ${f}`);
  if (failures.length > 40) console.error(`  ... and ${failures.length - 40} more`);
}
assert.equal(failures.length, 0, `guide-labels failed with ${failures.length} issue(s)`);
console.log(`\nguide-labels: ALL ${rows.length} ready guides (Letter + A4) PASSED (0 overlaps, fill >= 70%, >= 7 pt, >= 8 mm)`);
