// node test/guide.ts: full verification of the bend and solder guide on all public/ready circuits and 20 made circuits
// in both wire styles (minimal and arcs). Checks build rules, 0.1 mm shape rebuild, once-per-pin joining, step-by-step
// build clearance, label box separation (>= 1 mm) and >= 8 pt font size, step pictures, and plain words.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makePartObb, segmentHitsObb, segmentMinDist3 } from '../src/engine/obb.ts';
import { generate, type Wish } from '../src/generate/index.ts';
import { pointOnWire, shapeOf, tangentLength } from '../src/guide/bends.ts';
import { MIN_BEND_SPACING_MM, MIN_JOG_MM, MIN_PIECE_MM } from '../src/guide/build-rules.ts';
import { guideAuditData } from '../src/guide/contents.ts';
import { decodeMesh, designOf, placeParts, type Design } from '../src/guide/design.ts';
import { findCloseLabelPairs, findLabelObstacleOverlaps } from '../src/guide/labels.ts';
import { assemblyOf, type Assembly } from '../src/guide/order.ts';
import { physicalBuild, pinPoint, type Piece } from '../src/guide/pieces.ts';
import { layoutBatch } from '../src/make/layout.ts';
import type { PartMesh, Parts, RouterStyle, Spec, V3 } from '../src/types.ts';

const WITHIN_MM = 0.1;
const MIN_FONT_8PT_MM = 2.822;
const RULE_TOL_MM = 0.05;
const STYLES: RouterStyle[] = ['minimal', 'arcs'];

/** Exact baseline numbers measured on public/ready before this rewrite (for the before/after table). */
const BEFORE_READY: Record<string, { pieces: number; shortestMm: number; steps: number }> = {
  '555-blink-3d [minimal]':         { pieces: 29, shortestMm: 0.3, steps: 33 },
  '555-blink-3d [arcs]':            { pieces: 25, shortestMm: 0.3, steps: 29 },
  '555-square-3d [minimal]':        { pieces: 18, shortestMm: 0.3, steps: 22 },
  '555-square-3d [arcs]':           { pieces: 13, shortestMm: 0.3, steps: 17 },
  '555lowduty-3d [minimal]':        { pieces: 19, shortestMm: 0.3, steps: 23 },
  '555lowduty-3d [arcs]':           { pieces: 15, shortestMm: 0.3, steps: 19 },
  'led-array-3d [minimal]':         { pieces: 15, shortestMm: 0.5, steps: 19 },
  'led-array-3d [arcs]':            { pieces: 13, shortestMm: 0.4, steps: 17 },
  'pico-screen-3d [minimal]':       { pieces: 16, shortestMm: 0.7, steps: 20 },
  'pico-screen-3d [arcs]':          { pieces: 13, shortestMm: 4.3, steps: 17 },
  'pico-triple-blink-3d [minimal]': { pieces: 18, shortestMm: 0.5, steps: 22 },
  'pico-triple-blink-3d [arcs]':    { pieces: 14, shortestMm: 0.5, steps: 18 },
  'pico-voice-gadget-3d [minimal]': { pieces: 26, shortestMm: 4.3, steps: 30 },
  'pico-voice-gadget-3d [arcs]':    { pieces: 23, shortestMm: 4.3, steps: 27 },
  'pico-voice-stacked-3d [minimal]':{ pieces: 28, shortestMm: 0.9, steps: 32 },
  'pico-voice-stacked-3d [arcs]':   { pieces: 26, shortestMm: 0.9, steps: 30 },
};

const MADE_WISHES: { name: string; wish: Wish }[] = [
  { name: 'made-led-1-red-3v3',     wish: { supply: '3v3',    blocks: [{ block: 'led', ledCount: 1, ledColour: 'red' }] } },
  { name: 'made-led-2-green-3v3',   wish: { supply: '3v3',    blocks: [{ block: 'led', ledCount: 2, ledColour: 'green' }] } },
  { name: 'made-led-3-mixed-3v3',   wish: { supply: '3v3',    blocks: [{ block: 'led', ledColours: ['red', 'orange', 'yellow'] }] } },
  { name: 'made-led-1-blue-5v',     wish: { supply: 'usb-5v', blocks: [{ block: 'led', ledCount: 1, ledColour: 'blue' }] } },
  { name: 'made-led-2-green-5v',    wish: { supply: 'usb-5v', blocks: [{ block: 'led', ledCount: 2, ledColour: 'green' }] } },
  { name: 'made-led-3-blue-5v',     wish: { supply: 'usb-5v', blocks: [{ block: 'led', ledCount: 3, ledColour: 'blue' }] } },
  { name: 'made-led-4-yellow-9v',   wish: { supply: '9v',     blocks: [{ block: 'led', ledCount: 4, ledColour: 'yellow' }] } },
  { name: 'made-btn-led-1-red',     wish: { supply: 'usb-5v', blocks: [{ block: 'button-led', ledCount: 1, ledColour: 'red' }] } },
  { name: 'made-btn-led-2-green',   wish: { supply: 'usb-5v', blocks: [{ block: 'button-led', ledCount: 2, ledColour: 'green' }] } },
  { name: 'made-btn-led-1-3v3',     wish: { supply: '3v3',    blocks: [{ block: 'button-led', ledCount: 1, ledColour: 'yellow' }] } },
  { name: 'made-led-sw-1-red',      wish: { supply: 'usb-5v', blocks: [{ block: 'power-switch' }, { block: 'led', ledCount: 1, ledColour: 'red' }] } },
  { name: 'made-led-sw-2-green',    wish: { supply: 'usb-5v', blocks: [{ block: 'power-switch' }, { block: 'led', ledCount: 2, ledColour: 'green' }] } },
  { name: 'made-pico-leds-2-red',   wish: { supply: 'usb-5v', blocks: [{ block: 'pico-leds', ledCount: 2, ledColour: 'red' }] } },
  { name: 'made-pico-leds-3-mixed', wish: { supply: 'usb-5v', blocks: [{ block: 'pico-leds', ledColours: ['red', 'yellow', 'green'] }] } },
  { name: 'made-pico-leds-2-3v3',   wish: { supply: '3v3',    blocks: [{ block: 'pico-leds', ledCount: 2, ledColour: 'yellow' }] } },
  { name: 'made-pico-buzzer-5v',    wish: { supply: 'usb-5v', blocks: [{ block: 'pico-buzzer' }] } },
  { name: 'made-pico-buzzer-3v3',   wish: { supply: '3v3',    blocks: [{ block: 'pico-buzzer' }] } },
  { name: 'made-pico-oled-5v',      wish: { supply: 'usb-5v', blocks: [{ block: 'pico-oled' }] } },
  { name: 'made-pico-oled-3v3',     wish: { supply: '3v3',    blocks: [{ block: 'pico-oled' }] } },
  { name: 'made-pico-screen-5v',    wish: { supply: 'usb-5v', blocks: [{ block: 'pico-screen' }] } },
];

function loadAllAssets(): { parts: Parts; meshes: Record<string, PartMesh> } {
  const own: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
  const lib: Parts = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
  const parts: Parts = { ...own, ...lib };
  const meshes: Record<string, PartMesh> = {};
  const cache = new Map<string, ArrayBuffer>();
  const loadDir = (dir: string, tbl: Parts) => {
    for (const [type, meta] of Object.entries(tbl)) {
      const file = `${dir}/${meta.mesh ?? type}.bin`;
      if (!fs.existsSync(file)) continue;
      let ab = cache.get(file);
      if (!ab) {
        const raw = fs.readFileSync(file);
        ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
        cache.set(file, ab);
      }
      meshes[type] = decodeMesh(ab, meta);
    }
  };
  loadDir('public/parts', own);
  loadDir('public/lib', lib);
  return { parts, meshes };
}

const { parts, meshes } = loadAllAssets();
const apart = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const near = (actual: number, expected: number, within: number, what: string) =>
  assert(Math.abs(actual - expected) <= within, `${what}: ${actual}, expected ${expected}`);

/** Length of drawn metal counted once where lines overlap, computed independently from the guide's wire-graph. */
function metalLength(paths: V3[][]): number {
  const STEP_MM = 0.005, seen: [V3, V3][] = [];
  let length = 0;
  for (const path of paths) for (let index = 1; index < path.length; index++) {
    const a = path[index - 1], b = path[index], whole = apart(a, b);
    if (whole < 1e-9) continue;
    const at = (share: number): V3 => [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share, a[2] + (b[2] - a[2]) * share];
    const earlier = seen.filter(([c, d]) => {
      const cd = apart(c, d);
      return [0, 1, 2].every(axis => Math.abs(Math.abs((b[axis] - a[axis]) / whole) - Math.abs((d[axis] - c[axis]) / cd)) < 1e-6);
    });
    const covered = (point: V3) => earlier.some(([c, d]) => apart(point, c) + apart(point, d) - apart(c, d) < 1e-6);
    const steps = Math.ceil(whole / STEP_MM);
    if (!earlier.length) length += whole;
    else for (let step = 0; step < steps; step++) if (!covered(at((step + 0.5) / steps))) length += whole / steps;
    seen.push([a, b]);
  }
  return length;
}

function checkHandComputedL() {
  const wire = shapeOf([[0, 0, 0], [20, 0, 0], [20, 10, 0]], 1);
  near(wire.cutLength, 29.3562, 0.0001, 'cut length of the L');
  near(wire.bends[0].distance, 18.5 + 1.5 * Math.PI / 4, 0.0001, 'its bend');
  assert.deepEqual([wire.bends[0].turn, wire.sections.length], ['left', 1]);
  assert.equal(shapeOf([[0, 0, 0], [20, 0, 0], [20, 10, 0], [20, 10, 10]], 1).sections.length, 2, 'a corner in space is not flat');
}

function checkBuildRulesStrict(design: Design, assembly: Assembly, label: string) {
  assert.deepEqual(design.violations, [], `${label}: build rule violations: ${design.violations.map(v => v.message).join(' | ')}`);
  assert.equal(design.problems.length, 0, `${label}: unexpected DO NOT BUILD problems: ${design.problems.join(' | ')}`);

  for (const piece of assembly.pieces) {
    assert(!piece.solderOnly, `${label} piece ${piece.number}: solder bridge forbidden`);
    assert(piece.cutLength >= MIN_PIECE_MM - RULE_TOL_MM, `${label} piece ${piece.number}: cutLength ${piece.cutLength.toFixed(2)} < ${MIN_PIECE_MM} mm`);
    if (piece.corners.length > 2) {
      for (let i = 1; i < piece.corners.length; i++) {
        const seg = apart(piece.corners[i - 1], piece.corners[i]);
        assert(seg >= MIN_JOG_MM - RULE_TOL_MM, `${label} piece ${piece.number}: jog ${seg.toFixed(2)} < ${MIN_JOG_MM} mm`);
      }
    }
    for (let i = 0; i < piece.bends.length; i++) {
      const b = piece.bends[i];
      assert(b.distance >= MIN_BEND_SPACING_MM - RULE_TOL_MM, `${label} piece ${piece.number} bend ${i + 1}: ${b.distance.toFixed(2)} mm from end A`);
      assert(piece.cutLength - b.distance >= MIN_BEND_SPACING_MM - RULE_TOL_MM, `${label} piece ${piece.number} bend ${i + 1}: ${(piece.cutLength - b.distance).toFixed(2)} mm from end B`);
      if (i > 0) {
        assert(b.distance - piece.bends[i - 1].distance >= MIN_BEND_SPACING_MM - RULE_TOL_MM, `${label} piece ${piece.number} bends ${i}-${i + 1}: ${(b.distance - piece.bends[i - 1].distance).toFixed(2)} mm apart`);
      }
    }
  }
}

/** Verifies pieces + bent part legs rebuild 100% of the page's 3D shape within 0.1 mm. */
function checkRebuildAndLengths(design: Design, assembly: Assembly, label: string) {
  const { spec, built } = design;
  for (const net of built.nets) {
    const sub = physicalBuild(spec, { ...built, nets: [net], supports: [] }, parts);
    const totalSub =
      sub.pieces.reduce((s, p) => s + p.centrelineLength, 0) +
      sub.legConnections.reduce((s, l) => s + l.centrelineLength, 0) +
      sub.directJoins.reduce((s, d) => s + d.lengthMm, 0);
    near(totalSub, metalLength(net.rawPaths ?? net.paths), WITHIN_MM, `${label} ${net.name} metal length`);
  }

  for (const piece of assembly.pieces) {
    const what = `${label} piece ${piece.number}`;
    near(apart(pointOnWire(piece, 0), piece.corners[0]), 0, WITHIN_MM, `${what} end A`);
    near(apart(pointOnWire(piece, piece.cutLength), piece.corners.at(-1)!), 0, WITHIN_MM, `${what} end B`);
    piece.bends.forEach((bend, index) => {
      const corner = piece.corners[index + 1];
      const room = Math.min(apart(corner, piece.corners[index]), apart(corner, piece.corners[index + 2]));
      assert(tangentLength(bend.angle, piece.radius) <= room + 1e-9, `${what}: no room for bend ${index + 1}`);
    });
    for (const joint of piece.joints) {
      let cornerAllowance = WITHIN_MM;
      piece.corners.slice(1, -1).forEach((corner, i) => {
        if (apart(corner, joint.point) < tangentLength(piece.bends[i].angle, piece.radius)) {
          const halfRad = (piece.bends[i].angle * Math.PI) / 360;
          const apexOffset = piece.radius * (1 / Math.max(0.2, Math.cos(halfRad)) - 1);
          cornerAllowance = Math.max(cornerAllowance, piece.diameter, apexOffset + WITHIN_MM);
        }
      });
      near(apart(pointOnWire(piece, joint.distance), joint.point), 0, cornerAllowance, `${what} joint`);
    }
  }
  for (const leg of assembly.legConnections) {
    near(apart(pointOnWire(leg.shape, 0), leg.corners[0]), 0, WITHIN_MM, `${label} leg ${leg.part}.${leg.pin} start`);
    near(apart(pointOnWire(leg.shape, leg.shape.cutLength), leg.corners.at(-1)!), 0, WITHIN_MM, `${label} leg ${leg.part}.${leg.pin} end`);
  }
}

/** Verifies every pin of every net is joined EXACTLY ONCE across pieces and bent part legs. */
function checkPinsJoinedOnce(design: Design, assembly: Assembly, label: string) {
  const counts = new Map<string, number>();
  const bump = (net: string, part: string, pin: string) => {
    const k = `${net}\0${part}\0${pin}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  };
  for (const piece of assembly.pieces) {
    for (const j of piece.joints) {
      for (const { part, pin } of j.pins) {
        const pt = pinPoint(design.built, parts, { part, pin });
        assert(pt && apart(pt, j.point) <= WITHIN_MM, `${label}: piece ${piece.number} joint misses ${part}.${pin}`);
        bump(piece.net, part, pin);
      }
    }
  }
  for (const leg of assembly.legConnections) {
    bump(leg.net, leg.part, leg.pin);
    for (const rp of leg.reachesPins) bump(leg.net, rp.part, rp.pin);
  }
  for (const dj of assembly.directJoins) {
    for (const rp of dj.pins) bump(dj.net, rp.part, rp.pin);
  }
  for (const net of design.spec.nets) {
    for (const [part, pin] of net.pins) {
      const k = `${net.name}\0${part}\0${pin}`;
      assert.equal(counts.get(k) ?? 0, 1, `${label}: pin ${part}.${pin} on net ${net.name} joined ${counts.get(k) ?? 0} times (expected 1)`);
    }
  }
}

/** Verifies no wire passes through a placed part or another net's wire at any step while building. */
function checkNoCollisionWhileBuilding(design: Design, assembly: Assembly, label: string) {
  const obbByPart = new Map(
    design.built.parts
      .filter(p => parts[p.type])
      .map(p => [p.id, makePartObb(p.id, p.pos, p.rot, parts[p.type], meshes[p.type])]),
  );
  const pieceByNum = new Map<number, Piece>(assembly.pieces.map(p => [p.number, p]));
  const pinTipsByNetPart = new Map<string, V3[]>();
  for (const net of design.spec.nets) {
    for (const [pid, pn] of net.pins) {
      const pt = pinPoint(design.built, parts, { part: pid, pin: pn });
      if (!pt) continue;
      const k = `${net.name}\0${pid}`;
      const arr = pinTipsByNetPart.get(k) ?? [];
      arr.push(pt);
      pinTipsByNetPart.set(k, arr);
    }
  }

  for (let sIdx = 0; sIdx < assembly.steps.length; sIdx++) {
    const step = assembly.steps[sIdx];
    const activeParts = [...step.priorParts, ...step.newParts];
    const priorPieces = step.priorPieces.map(n => pieceByNum.get(n)!);
    const addedPieces = step.pieces.map(n => pieceByNum.get(n)!);

    for (const piece of addedPieces) {
      for (let i = 1; i < piece.corners.length; i++) {
        const a = piece.corners[i - 1], b = piece.corners[i];
        // Check against every part placed up to this step (exempting segments ending at this net's own pin on that part).
        for (const pid of activeParts) {
          const obb = obbByPart.get(pid);
          if (!obb) continue;
          const ownTips = pinTipsByNetPart.get(`${piece.net}\0${pid}`) ?? [];
          if (ownTips.some(t => segmentMinDist3(a[0], a[1], a[2], b[0], b[1], b[2], t[0], t[1], t[2], t[0], t[1], t[2]) < 0.1)) continue;
          if (piece.kind === 'support') {
            // Support posts seat their top end on the supported part's underside; check from 1 mm along the post onward.
            const segLen = apart(a, b);
            const tStart = a[2] > b[2] ? Math.min(0.2, 1.0 / Math.max(segLen, 1)) : 0;
            const tEnd = b[2] > a[2] ? Math.max(0.8, 1 - 1.0 / Math.max(segLen, 1)) : 1;
            const sa: V3 = [a[0] + (b[0] - a[0]) * tStart, a[1] + (b[1] - a[1]) * tStart, a[2] + (b[2] - a[2]) * tStart];
            const sb: V3 = [a[0] + (b[0] - a[0]) * tEnd, a[1] + (b[1] - a[1]) * tEnd, a[2] + (b[2] - a[2]) * tEnd];
            assert(!segmentHitsObb(sa[0], sa[1], sa[2], sb[0], sb[1], sb[2], obb, 0.0), `${label} step ${sIdx + 1}: support piece ${piece.number} passes through ${pid}`);
            continue;
          }
          assert(
            !segmentHitsObb(a[0], a[1], a[2], b[0], b[1], b[2], obb, piece.diameter * 0.5),
            `${label} step ${sIdx + 1}: piece ${piece.number} passes through ${pid}`,
          );
        }
        // Check against every wire of a DIFFERENT net already placed in this or earlier steps.
        for (const other of [...priorPieces, ...addedPieces]) {
          if (other.net === piece.net) continue;
          for (let j = 1; j < other.corners.length; j++) {
            const c = other.corners[j - 1], d = other.corners[j];
            const dist = segmentMinDist3(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]);
            const minTouch = (piece.diameter + other.diameter) * 0.5;
            assert(dist > minTouch - 0.05, `${label} step ${sIdx + 1}: piece ${piece.number} (${piece.net}) touches piece ${other.number} (${other.net}) (${dist.toFixed(2)} mm)`);
          }
        }
      }
    }
  }
}

const BANNED_INSIDE_WORDS: RegExp[] = [
  /\bn[1-9]\d*\b/,
  /\bv5\b/i,
  /\bv10\b/i,
  /\bvbus_in\b/i,
  /\b(u1|r1|r2|r3|r4|rl|c1|c2|d1|d2|d3|d4|q1|q2|lcd1|pico1|mic1|chg1)\b/,
  /Vcc Supply Voltage/,
  /\bPin [01]\b/,
  /EXAMPLE [A-Z]/,
  /Procedural power terminal/i,
  /solder bridge/i,
];

function checkOrderPicturesLabelsAndWords(design: Design, assembly: Assembly, label: string) {
  const { pieces, steps } = assembly;
  assert.deepEqual(steps.flatMap(s => s.pieces), pieces.map((_, i) => i + 1), `${label}: piece numbers must equal exact order of use`);
  assert.equal(steps.findIndex(s => s.kind === 'power'), steps.length - 1, `${label}: power must be last`);
  assert.equal(steps.at(-2)!.kind, 'check', `${label}: meter check must be second-to-last`);
  assert(steps.every(s => s.title && (s.note || s.pieceLines.length || s.partLines.length)), `${label}: every step needs a title and something to do`);
  if (label.startsWith('555-blink')) {
    assert(steps.length <= 12, `${label}: 555-blink must have at most 12 steps (got ${steps.length})`);
  }

  const audit = guideAuditData(design, assembly, parts, 'letter');
  assert.equal(audit.stepDrawings.length, steps.length, `${label}: every step must have a picture`);
  for (const { stepNumber, drawing } of audit.stepDrawings) {
    assert(drawing.shapeCount > 0, `${label}: step ${stepNumber} picture is empty`);
  }
  // Verify every circuit wire belongs to exactly one panel, upright, or single piece in its unit.
  const partitionedCircuit = new Set<number>();
  for (const unit of assembly.units) {
    const unitBuckets = [
      ...unit.partition.panels.flatMap(p => p.pieceNumbers),
      ...unit.partition.uprights,
      ...unit.partition.singles,
    ];
    for (const num of unitBuckets) {
      assert(!partitionedCircuit.has(num), `${label}: piece #${num} appears in more than one panel/upright/single bucket`);
      partitionedCircuit.add(num);
    }
  }
  assert.equal(partitionedCircuit.size, pieces.length, `${label}: every circuit wire must belong to exactly one panel, upright, or single piece`);

  // Verify real mesh outlines (not plain 1-rect boxes) are drawn whenever meshes exist.
  const layoutReal = audit.drawings.find(d => d.name === 'layout-real-size')!.drawing;
  const coverDraw = audit.drawings.find(d => d.name === 'cover')!.drawing;
  assert(
    layoutReal.shapeCount > design.built.parts.length + assembly.pieces.length,
    `${label}: layout-real-size must render real mesh outlines, not plain boxes (shapes=${layoutReal.shapeCount})`,
  );
  assert(
    coverDraw.shapeCount > design.built.parts.length * 6,
    `${label}: cover picture must render real mesh outlines, not plain cuboids (shapes=${coverDraw.shapeCount})`,
  );

  for (const { name: drawName, drawing } of audit.realSizeDrawings) {
    for (const wm of drawing.wireMeasures) {
      assert(
        Math.abs(wm.drawnWidthMm - wm.diameterMm) <= 0.005,
        `${label} ${drawName}: drawn wire width ${wm.drawnWidthMm} != diameter ${wm.diameterMm}`,
      );
    }
    for (const dim of drawing.dimensions) {
      const m = /(\d+(?:\.\d+)?)/.exec(dim.text);
      assert(m, `${label} ${drawName}: dimension "${dim.text}" has no number`);
      const shown = Number(m[1]);
      const tol = dim.unit === 'deg' ? 0.55 : 0.15;
      assert(
        Math.abs(shown - dim.geometryValue) <= tol,
        `${label} ${drawName}: dimension "${dim.text}" disagrees with geometry ${dim.geometryValue}`,
      );
    }
    if (drawing.wireRects.length > 0) {
      const hitWires = findLabelObstacleOverlaps(drawing.labelBoxes, drawing.wireRects, 0.7);
      assert.equal(
        hitWires.length,
        0,
        `${label} ${drawName}: label overlaps wire: ${hitWires.map(h => `"${h.label.text}" (gap ${h.gapMm.toFixed(2)} mm)`).join('; ')}`,
      );
    }
  }

  for (const { name: drawName, drawing } of audit.drawings) {
    const close = findCloseLabelPairs(drawing.labelBoxes, 1.0);
    assert.equal(
      close.length,
      0,
      `${label} ${drawName}: close/overlapping labels: ${close.map(p => `"${p.a.text}" vs "${p.b.text}" (${p.gapMm.toFixed(2)} mm)`).join('; ')}`,
    );
    for (const lb of drawing.labelBoxes) {
      assert(lb.fontSizeMm >= MIN_FONT_8PT_MM, `${label} ${drawName}: label "${lb.text}" font ${lb.fontSizeMm} mm < 8 pt`);
    }
  }

  for (const txt of audit.texts) {
    for (const re of BANNED_INSIDE_WORDS) {
      assert(!re.test(txt), `${label}: banned internal word matched ${re} in "${txt}"`);
    }
  }
}

type Row = { label: string; beforePcs: string; afterPcs: number; beforeMin: string; afterMin: number; beforeSteps: string; afterSteps: number };
const table: Row[] = [];

function verifyCircuit(spec: Spec, label: string, prebuilt?: ReturnType<typeof layoutBatch>['best']['built']) {
  const placed = placeParts(spec, parts, meshes);
  const design = designOf(placed, parts, meshes, prebuilt);
  const assembly = assemblyOf(design, parts);

  checkBuildRulesStrict(design, assembly, label);
  checkRebuildAndLengths(design, assembly, label);
  checkPinsJoinedOnce(design, assembly, label);
  checkNoCollisionWhileBuilding(design, assembly, label);
  checkOrderPicturesLabelsAndWords(design, assembly, label);

  const shortest = assembly.pieces.length ? Math.min(...assembly.pieces.map(p => p.cutLength)) : 0;
  const before = BEFORE_READY[label];
  table.push({
    label,
    beforePcs: before ? String(before.pieces) : '-',
    afterPcs: assembly.pieces.length,
    beforeMin: before ? before.shortestMm.toFixed(1) : '-',
    afterMin: shortest,
    beforeSteps: before ? String(before.steps) : '-',
    afterSteps: assembly.steps.length,
  });
}

checkHandComputedL();

// Safety-timeout build must ALWAYS produce DO NOT BUILD in the guide.
{
  const raw555: Spec = JSON.parse(fs.readFileSync('test/circuits/555-blink-3d.json', 'utf8'));
  const placed555 = placeParts(raw555, parts, meshes);
  const normal = designOf(placed555, parts, meshes);
  const unfinished = designOf(placed555, parts, meshes, { ...normal.built, timedOut: true });
  assert(
    unfinished.problems.some(p => p.includes('DO NOT BUILD') && /not finish/i.test(p)),
    `timedOut build must say DO NOT BUILD: ${unfinished.problems.join(' | ')}`,
  );
}

// 1. All circuits of public/ready in both wire styles (kinetic ones covered cleanly with 0 faults; details verified in test/guide-moving.ts).
const readyIndex: { name: string }[] = JSON.parse(fs.readFileSync('public/ready/index.json', 'utf8'));
for (const { name } of readyIndex) {
  const raw: Spec = JSON.parse(fs.readFileSync(`public/ready/${name}.json`, 'utf8'));
  if (raw.kinetic) {
    const d = designOf(placeParts(raw, parts, meshes), parts, meshes);
    if (d.kineticGuide?.covered) {
      assert.equal(d.problems.length, 0, `${name}: covered kinetic sculpture must have 0 problems: ${d.problems.join(' | ')}`);
    } else {
      assert(d.problems.some(p => p.includes('DO NOT BUILD')), `${name}: uncovered kinetic sculpture must say DO NOT BUILD`);
    }
    continue;
  }
  for (const style of STYLES) {
    verifyCircuit({ ...raw, config: { ...raw.config, style } }, `${name} [${style}]`);
  }
}

// 2. 20 made circuits in both wire styles (40 runs).
for (const { name, wish } of MADE_WISHES) {
  const gen = generate(wish, parts);
  assert(gen.ok, `generate failed for ${name}`);
  if (!gen.ok) continue;
  for (const style of STYLES) {
    const batch = layoutBatch(gen.spec, parts, meshes, { baseSeed: 1, style, count: 1 });
    const cand = batch.clean[0] ?? batch.best;
    verifyCircuit(cand.spec, `${name} [${style}]`, cand.built);
  }
}

// Print required before-and-after summary table.
console.log('\nCircuit                              | Pieces (bef->aft) | Shortest mm (bef->aft) | Steps (bef->aft)');
console.log('-------------------------------------+-------------------+------------------------+-----------------');
for (const r of table) {
  console.log(
    `${r.label.padEnd(36)} | ${`${r.beforePcs} -> ${r.afterPcs}`.padStart(17)} | ${`${r.beforeMin} -> ${r.afterMin.toFixed(1)}`.padStart(22)} | ${`${r.beforeSteps} -> ${r.afterSteps}`.padStart(15)}`,
  );
}
console.log(`\nguide: all ${table.length} runs passed (8 ready x 2 + 20 made x 2, plus 6 covered kinetic guides)`);
