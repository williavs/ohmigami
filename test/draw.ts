// node test/draw.ts: unit & seeded tests for Paper-to-Brass (wireify, raise, islands, strength+brace, spun clearance, save/open, presets).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { assembleSculpture } from '../src/draw/assemble.ts';
import { analyzeCircuit } from '../src/draw/circuit.ts';
import {
  DEFAULT_WIRE_DIAMETER_MM,
  FORMAT_VERSION,
  LIGHT_STICK_LENGTHS_MM,
  openDrawing,
  saveDrawing,
  type DrawDocument,
  type DrawPiece,
  type Point2,
} from '../src/draw/format.ts';
import { isPieceLaidFlat, toggleLayFlat, turnPiece90 } from '../src/draw/orient.ts';
import { shouldAutoMirror } from '../src/draw/paper.ts';
import { PRESETS, makeAirplanePreset, makeLightCubePreset, makeRocketPreset } from '../src/draw/presets.ts';
import { applyRaisePreview, makeRaisePreviews } from '../src/draw/previews.ts';
import {
  WOOD_TABLE_Z,
  findOverlappingSegmentPairs,
  raisePiece,
  type Segment3D,
} from '../src/draw/raise.ts';
import { evaluateStrength, findMinimalBraces } from '../src/draw/strength.ts';
import {
  IMBALANCE_LIMIT_G_MM,
  checkTurningPiece,
  mirrorPieceToBalance,
} from '../src/draw/turns.ts';
import { validateWirePath, wireifyStroke } from '../src/draw/wireify.ts';

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 1. 200 seeded scribbles (wobbly, tiny, huge, crossing itself, single dot, light sticks):
// each gives valid hand-bendable wire or a plain sentence reason, never throws, under 16 ms each.
{
  let validCount = 0;
  let rejectedCount = 0;
  let worstMs = 0;
  const families = ['wobbly-line', 'wobbly-poly', 'tiny', 'huge', 'crossing', 'dot', 'zigzag', 'light'] as const;

  for (let seed = 1; seed <= 200; seed++) {
    const rand = mulberry32(seed * 977 + 13);
    const family = families[(seed - 1) % families.length];
    const raw: Point2[] = [];

    if (family === 'dot') {
      const x = rand() * 100;
      const y = rand() * 100;
      raw.push([x, y]);
      if (seed % 2 === 0) raw.push([x + 0.05, y + 0.02]);
    } else if (family === 'tiny') {
      const x0 = rand() * 80;
      const y0 = rand() * 80;
      const count = 4 + Math.floor(rand() * 8);
      for (let i = 0; i < count; i++) {
        raw.push([x0 + i * 0.8 + (rand() - 0.5) * 0.4, y0 + (rand() - 0.5) * 1.2]);
      }
    } else if (family === 'huge') {
      const scale = 1500 + rand() * 2500;
      raw.push([0, 0], [scale, rand() * 400], [scale * 0.5, scale]);
    } else if (family === 'crossing') {
      // Explicit figure-eight / bowtie self-crossing
      const s = 30 + rand() * 40;
      raw.push([10, 10], [10 + s, 10 + s], [10, 10 + s], [10 + s, 10]);
    } else if (family === 'wobbly-line') {
      const angle = rand() * Math.PI * 2;
      const length = 25 + rand() * 90;
      const steps = 25 + Math.floor(rand() * 40);
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const wobble = (rand() - 0.5) * 3.0;
        raw.push([
          50 + Math.cos(angle) * length * t - Math.sin(angle) * wobble,
          50 + Math.sin(angle) * length * t + Math.cos(angle) * wobble,
        ]);
      }
    } else if (family === 'wobbly-poly') {
      const sides = 3 + Math.floor(rand() * 4);
      const radius = 20 + rand() * 35;
      for (let k = 0; k <= sides; k++) {
        const a0 = (2 * Math.PI * k) / sides;
        const a1 = (2 * Math.PI * ((k + 1) % sides)) / sides;
        for (let s = 0; s < 6; s++) {
          const f = s / 6;
          const x = 60 + (Math.cos(a0) * (1 - f) + Math.cos(a1) * f) * radius + (rand() - 0.5) * 1.8;
          const y = 60 + (Math.sin(a0) * (1 - f) + Math.sin(a1) * f) * radius + (rand() - 0.5) * 1.8;
          raw.push([x, y]);
        }
      }
    } else if (family === 'zigzag') {
      const count = 4 + Math.floor(rand() * 6);
      const step = 2 + rand() * 14;
      for (let i = 0; i < count; i++) {
        raw.push([10 + i * step, 20 + (i % 2 === 0 ? 0 : 12 + rand() * 18)]);
      }
    } else {
      // light stick
      const angle = rand() * Math.PI * 2;
      const length = 3 + rand() * 55;
      raw.push([40, 40], [40 + Math.cos(angle) * length, 40 + Math.sin(angle) * length]);
    }

    const t0 = performance.now();
    const res = wireifyStroke({
      rawPoints: raw,
      kind: family === 'light' ? 'light' : 'wire',
      mode: family === 'crossing' ? 'points' : 'freehand',
      wireDiameterMm: DEFAULT_WIRE_DIAMETER_MM,
      id: `s-${seed}`,
    });
    const elapsed = performance.now() - t0;
    if (elapsed > worstMs) worstMs = elapsed;

    if (res.ok) {
      validCount++;
      const recheck = validateWirePath(res.path, DEFAULT_WIRE_DIAMETER_MM);
      assert.equal(recheck.ok, true, `seed ${seed} (${family}) passed wireifyStroke but failed validateWirePath: ${recheck.reason}`);
      if (family === 'light') {
        assert(
          res.path.stickLengthMm !== undefined && LIGHT_STICK_LENGTHS_MM.includes(res.path.stickLengthMm),
          `light stick must snap to offered length (${LIGHT_STICK_LENGTHS_MM.join(', ')} mm), got ${res.path.stickLengthMm}`,
        );
      } else {
        assert(res.cutLengthMm >= 9.95, `seed ${seed} cutLengthMm ${res.cutLengthMm} < 10 mm`);
      }
      if (family === 'wobbly-line') {
        // A wobbly line must come out calm (at most 2 bends, not dozens of jitter vertices!)
        assert(res.path.points.length <= 4, `wobbly line seed ${seed} came out too jittery (${res.path.points.length} corners)`);
      }
    } else {
      rejectedCount++;
      assert(typeof res.reason === 'string' && res.reason.trim().length >= 8, `seed ${seed} (${family}) rejected without a plain reason`);
    }

    // Specific family guarantees:
    if (family === 'dot' || family === 'tiny' || family === 'huge' || family === 'crossing') {
      assert.equal(res.ok, false, `seed ${seed} (${family}) should be rejected with a plain reason`);
    }
  }

  assert(validCount > 40, `expected many valid scribbles, got ${validCount}`);
  assert(rejectedCount >= 100, `expected invalid families rejected, got ${rejectedCount}`);
  assert(worstMs < 16, `wireifyStroke took ${worstMs.toFixed(2)} ms > 16 ms budget`);
}

// 2. Raise never puts a wire inside another (Flat, Double, Spin — including tricky axis-straddling & duplicate drawings).
{
  const trickyPieces: DrawPiece[] = [
    // Symmetric drawing straddling the spin axis (naively spinning both sides would put wires inside each other!)
    {
      id: 'straddle-spin',
      name: 'Straddle',
      paths: [
        { id: 'p1', kind: 'wire', closed: true, points: [[0, 0], [40, 0], [35, 50], [5, 50]] },
        { id: 'p2', kind: 'wire', closed: false, points: [[20, 0], [20, 50]] }, // directly on spin axis!
      ],
      raise: { mode: 'spin', sides: 12, axisX: 20 },
      pose: { pos: [0, 0, 0], rot: [0, 0, 0] },
      turns: { enabled: false, rpm: 30, axis: 'vertical' },
    },
    // Double with overlapping paths drawn on top of each other
    {
      id: 'dup-double',
      name: 'Dup double',
      paths: [
        { id: 'd1', kind: 'wire', closed: true, points: [[0, 0], [40, 0], [40, 40], [0, 40]] },
        { id: 'd2', kind: 'wire', closed: false, points: [[0, 0], [40, 0]] }, // exact duplicate bottom edge
      ],
      raise: { mode: 'double', depthMm: 24, taper: 0.5 },
      pose: { pos: [0, 0, 0], rot: [0, 0, 0] },
      turns: { enabled: false, rpm: 30, axis: 'normal' },
    },
    // Flat with overlapping sub-segment
    {
      id: 'dup-flat',
      name: 'Dup flat',
      paths: [
        { id: 'f1', kind: 'wire', closed: false, points: [[0, 0], [60, 0]] },
        { id: 'f2', kind: 'wire', closed: false, points: [[15, 0], [45, 0]] },
      ],
      raise: { mode: 'flat' },
      pose: { pos: [0, 0, 0], rot: [0, 0, 0] },
      turns: { enabled: false, rpm: 30, axis: 'normal' },
    },
  ];

  for (const piece of trickyPieces) {
    const raised = raisePiece(piece, DEFAULT_WIRE_DIAMETER_MM, 1);
    const overlaps = findOverlappingSegmentPairs(raised.segments);
    assert.equal(overlaps.length, 0, `${piece.id} put wires inside each other: ${JSON.stringify(overlaps)}`);
    assert(raised.segments.length > 0, `${piece.id} produced no segments`);
  }
}

// 3. Island finder on known cases:
//    (a) Cube with four light uprights = 0 extra wires, 2 islands (plus red + ground dark), "No extra wire needed"
//    (b) Plain cube with one light upright = needs 1 extra wire, suggests the 3 other upright brass wires!
{
  const cubeDoc = makeLightCubePreset();
  const assembledCube = assembleSculpture(cubeDoc);
  const cubeCircuit = analyzeCircuit(assembledCube.segments);
  assert.equal(cubeCircuit.lightCount, 4, 'light cube should have 4 light uprights');
  assert.equal(cubeCircuit.resistorCount, 4, 'each light stick must count its resistor');
  assert.equal(assembledCube.resistors.length, 4, '4 inline resistors placed');
  assert.equal(cubeCircuit.islandCount, 2, 'removing 4 light uprights must leave 2 brass islands');
  assert.equal(cubeCircuit.extraWiresNeeded, 0, 'cube with 4 light uprights needs 0 extra wires');
  assert.match(cubeCircuit.summary, /No extra wire needed/i);
  const polarities = new Set([...cubeCircuit.polarityBySegmentId.values()]);
  assert(polarities.has('pwr') && polarities.has('gnd'), 'two islands must be tinted plus (pwr) and ground (gnd)');

  // Plain cube with 1 light upright (11 brass edges + 1 light edge)
  const s = 38;
  const b0 = [0, 0, WOOD_TABLE_Z] as const;
  const b1 = [s, 0, WOOD_TABLE_Z] as const;
  const b2 = [s, s, WOOD_TABLE_Z] as const;
  const b3 = [0, s, WOOD_TABLE_Z] as const;
  const t0 = [0, 0, WOOD_TABLE_Z + s] as const;
  const t1 = [s, 0, WOOD_TABLE_Z + s] as const;
  const t2 = [s, s, WOOD_TABLE_Z + s] as const;
  const t3 = [0, s, WOOD_TABLE_Z + s] as const;
  const mk = (id: string, a: readonly [number, number, number], b: readonly [number, number, number], kind: 'wire' | 'light'): Segment3D => ({
    id,
    pieceId: 'cube',
    kind,
    role: 'outline',
    a: [...a],
    b: [...b],
    dia: 1.0,
    ...(kind === 'light' ? { stickLengthMm: 38 } : {}),
  });
  const plainCubeSegments: Segment3D[] = [
    mk('bot-0', b0, b1, 'wire'),
    mk('bot-1', b1, b2, 'wire'),
    mk('bot-2', b2, b3, 'wire'),
    mk('bot-3', b3, b0, 'wire'),
    mk('top-0', t0, t1, 'wire'),
    mk('top-1', t1, t2, 'wire'),
    mk('top-2', t2, t3, 'wire'),
    mk('top-3', t3, t0, 'wire'),
    mk('up-0', b0, t0, 'light'), // the single light upright!
    mk('up-1', b1, t1, 'wire'),
    mk('up-2', b2, t2, 'wire'),
    mk('up-3', b3, t3, 'wire'),
  ];
  const oneLightCircuit = analyzeCircuit(plainCubeSegments);
  assert.equal(oneLightCircuit.islandCount, 1, 'plain cube with 1 light leaves 1 brass island');
  assert.equal(oneLightCircuit.extraWiresNeeded, 1, 'plain cube with 1 light needs 1 extra plus wire');
  assert.deepEqual(
    [...oneLightCircuit.suggestedSegmentIds].sort(),
    ['up-1', 'up-2', 'up-3'],
    'min-cut must suggest the 3 remaining upright wires to bring extra wires to 0',
  );
}

// 4. Spun clearance on a known HIT and a known MISS, plus imbalance + Mirror it.
{
  const plane = makeAirplanePreset();
  const assembledPlane = assembleSculpture(plane);
  const propRaised = assembledPlane.pieces.find(p => p.pieceId === 'plane-propeller')!;
  const missCheck = checkTurningPiece(propRaised, assembledPlane.segments);
  assert.equal(missCheck.hits.length, 0, `airplane propeller should clear everything, got: ${missCheck.hits.map(h => h.reason).join('; ')}`);
  assert(missCheck.imbalanceGMm < 0.1, `symmetric propeller imbalance should be ~0, got ${missCheck.imbalanceGMm}`);
  assert.equal(missCheck.needsMirror, false);

  // Known HIT: move the propeller backward into the fuselage nose!
  const hittingPlane = openDrawing(saveDrawing(plane));
  const propPiece = hittingPlane.pieces.find(p => p.id === 'plane-propeller')!;
  propPiece.pose.pos = [-36, 0, 9]; // right inside the nose/body!
  const assembledHit = assembleSculpture(hittingPlane);
  const hitPropRaised = assembledHit.pieces.find(p => p.pieceId === 'plane-propeller')!;
  const hitCheck = checkTurningPiece(hitPropRaised, assembledHit.segments);
  assert(hitCheck.hits.length > 0, 'propeller moved into fuselage must register a spun clearance hit');
  assert(hitCheck.hitSegmentIds.size > 0, 'hit segments must be flagged red');

  // Imbalance over limit + Mirror it: a single one-sided arm spinning around its left end.
  const lopsidedPiece: DrawPiece = {
    id: 'arm',
    name: 'One-sided arm',
    paths: [
      { id: 'arm-top', kind: 'wire', closed: false, points: [[0, 20], [50, 20]] },
      { id: 'arm-bot', kind: 'wire', closed: false, points: [[0, 10], [50, 10]] },
      { id: 'arm-end', kind: 'wire', closed: false, points: [[50, 10], [50, 20]] },
      { id: 'arm-light', kind: 'light', closed: false, stickLengthMm: 38, points: [[12, 15], [50, 15]] },
    ],
    raise: { mode: 'flat' },
    pose: { pos: [0, 0, 40], rot: [0, 0, 0] },
    turns: { enabled: true, rpm: 30, axis: 'normal' },
  };
  // Put axis near x=0 by adding a counterweight marker at x=0 and keeping mass on +x
  lopsidedPiece.raise = { mode: 'spin', sides: 3, axisX: 0 };
  // For a flat lopsided arm where midpoint is at x=25, put a tall hub at x=0 and heavy weight at x=60
  const lopsidedFlat: DrawPiece = {
    id: 'lopsided',
    name: 'Lopsided spinner',
    paths: [
      { id: 'hub', kind: 'wire', closed: false, points: [[0, 0], [0, 40]] },
      { id: 'boom-1', kind: 'wire', closed: false, points: [[0, 20], [60, 20]] },
      { id: 'boom-2', kind: 'wire', closed: false, points: [[40, 10], [60, 10]] },
      { id: 'boom-3', kind: 'wire', closed: false, points: [[60, 10], [60, 30]] },
      { id: 'boom-4', kind: 'light', closed: false, stickLengthMm: 38, points: [[22, 30], [60, 30]] },
      { id: 'boom-5', kind: 'light', closed: false, stickLengthMm: 38, points: [[22, 24], [60, 24]] },
    ],
    raise: { mode: 'flat' },
    pose: { pos: [0, 0, 45], rot: [0, 0, 0] },
    turns: { enabled: true, rpm: 30, axis: 'normal' },
  };
  const lopsidedRaised = raisePiece(lopsidedFlat, 1.0, 1);
  const unbalancedCheck = checkTurningPiece(lopsidedRaised, lopsidedRaised.segments);
  assert(
    unbalancedCheck.imbalanceGMm > IMBALANCE_LIMIT_G_MM && unbalancedCheck.needsMirror,
    `lopsided spinner should exceed ${IMBALANCE_LIMIT_G_MM} g·mm limit, got ${unbalancedCheck.imbalanceGMm}`,
  );
  const mirrored = mirrorPieceToBalance(lopsidedFlat);
  const mirroredRaised = raisePiece(mirrored, 1.0, 1);
  const balancedCheck = checkTurningPiece(mirroredRaised, mirroredRaised.segments);
  assert(
    !balancedCheck.needsMirror && balancedCheck.imbalanceGMm < IMBALANCE_LIMIT_G_MM,
    `mirrored spinner should be within limit (< ${IMBALANCE_LIMIT_G_MM} g·mm), got ${balancedCheck.imbalanceGMm}`,
  );
  // A clean one-sided blade mirrors to exact 0 g·mm imbalance.
  const oneBlade: DrawPiece = {
    id: 'one-blade',
    name: 'One blade',
    paths: [
      { id: 'hub', kind: 'wire', closed: false, points: [[0, 0], [0, 20]] },
      { id: 'b1', kind: 'light', closed: false, stickLengthMm: 38, points: [[0, 10], [38, 10]] },
      { id: 'b2', kind: 'light', closed: false, stickLengthMm: 38, points: [[0, 14], [38, 14]] },
    ],
    raise: { mode: 'flat' },
    pose: { pos: [0, 0, 50], rot: [0, 0, 0] },
    turns: { enabled: true, rpm: 30, axis: 'normal' },
  };
  const oneBladeBalanced = checkTurningPiece(raisePiece(mirrorPieceToBalance(oneBlade), 1.0, 1), []);
  assert(oneBladeBalanced.imbalanceGMm < 0.05, `clean mirrored blade should be ~0 g·mm, got ${oneBladeBalanced.imbalanceGMm}`);
}

// 5. Strength check + "Brace it" on a deliberately weak tall 2-story unbraced open tower.
{
  const weakDoc: DrawDocument = {
    version: FORMAT_VERSION,
    name: 'Tall open tower',
    wireDiameterMm: 1.0,
    pieces: [
      {
        id: 'tall',
        name: 'Tall tower',
        paths: [
          { id: 'p', kind: 'wire', closed: true, points: [[0, 0], [32, 0], [32, 130], [0, 130]] },
          { id: 'mid', kind: 'wire', closed: false, points: [[0, 65], [32, 65]] },
        ],
        raise: { mode: 'double', depthMm: 32 },
        pose: { pos: [0, 0, 0], rot: [0, 0, 0] },
        turns: { enabled: false, rpm: 30, axis: 'normal' },
      },
    ],
    braces: [],
  };
  const assembled = assembleSculpture(weakDoc);
  const before = evaluateStrength(assembled.segments);
  assert.equal(before.passed, false, 'tall unbraced open tower should be weak under 2 N sideways push');
  assert(before.weakSegmentIds.size > 0, 'weak segments must be identified');

  const braced = findMinimalBraces(assembled.segments, 1.0);
  assert(braced.added.length > 0 && braced.added.length <= 8, `expected a few braces, got ${braced.added.length}`);
  assert.equal(braced.passed, true, `Brace it should make tall tower pass: ${braced.message}`);

  // Single-bay 32x130 open rectangle (134 mm diagonal) must also auto-brace cleanly.
  const singleBayDoc: DrawDocument = {
    version: FORMAT_VERSION,
    name: 'Single bay tower',
    wireDiameterMm: 1.0,
    pieces: [
      {
        id: 'bay',
        name: 'Bay',
        paths: [{ id: 'p', kind: 'wire', closed: true, points: [[10, 0], [42, 0], [42, 130], [10, 130]] }],
        raise: { mode: 'double', depthMm: 36 },
        pose: { pos: [0, 0, 0], rot: [0, 0, 0] },
        turns: { enabled: false, rpm: 30, axis: 'normal' },
      },
    ],
    braces: [],
  };
  const bayAssembled = assembleSculpture(singleBayDoc);
  assert.equal(evaluateStrength(bayAssembled.segments).passed, false);
  const bayBraced = findMinimalBraces(bayAssembled.segments, 1.0);
  assert(bayBraced.added.length > 0 && bayBraced.passed, `single-bay tall rectangle should auto-brace: ${bayBraced.message}`);
}

// 6. All three ready drawings: valid wire paths, zero overlaps, and save/open roundtrip gives identical sculpture.
{
  for (const preset of PRESETS) {
    const doc = preset.make();
    for (const piece of doc.pieces) {
      for (const path of piece.paths) {
        const check = validateWirePath(path, doc.wireDiameterMm);
        assert.equal(check.ok, true, `preset ${preset.key}/${piece.id}/${path.id} invalid: ${check.reason}`);
      }
    }
    const before = assembleSculpture(doc);
    const overlaps = findOverlappingSegmentPairs(before.segments);
    assert.equal(overlaps.length, 0, `preset ${preset.key} has overlapping wires: ${JSON.stringify(overlaps)}`);
    const turningIds = new Set(doc.pieces.filter(p => p.turns.enabled).map(p => p.id));
    const str = evaluateStrength(before.segments, turningIds);
    assert.equal(str.passed, true, `preset ${preset.key} should pass strength check: ${str.summary}`);

    const saved = saveDrawing(doc);
    const reopened = openDrawing(saved);
    assert.equal(saveDrawing(reopened), saved, `preset ${preset.key} JSON changed across save/open`);

    const after = assembleSculpture(reopened);
    assert.deepEqual(after.segments, before.segments, `preset ${preset.key} 3D segments changed across save/open`);
    assert.deepEqual(after.resistors, before.resistors, `preset ${preset.key} resistors changed across save/open`);
  }

  // Bad JSON / wrong version must throw plain errors, never silently corrupt.
  assert.throws(() => openDrawing('not json'), /valid JSON/i);
  assert.throws(() => openDrawing(JSON.stringify({ version: 99, pieces: [] })), /Unsupported drawing version/i);

  // Verify rocket stands cleanly on the wood with 8 ribs.
  const rocket = assembleSculpture(makeRocketPreset());
  assert(rocket.footCount >= 8, `rocket should stand on 8 fin feet, got ${rocket.footCount}`);
}

// 7. Real LED filament STEP meshes exported in public/draw/: exact 5 offered lengths, 54 mm NOT offered.
{
  assert.deepEqual([...LIGHT_STICK_LENGTHS_MM], [18.5, 26, 38, 40, 68]);
  const manifest = JSON.parse(fs.readFileSync('public/draw/led_filament.json', 'utf8')) as {
    lengths: { name: string; lengthMm: number; meshFile: string; verts: number; tris: number }[];
  };
  assert.deepEqual(
    manifest.lengths.map(item => item.lengthMm),
    [18.5, 26, 38, 40, 68],
    'public/draw/led_filament.json must offer exactly 18.5, 26, 38, 40, 68 mm (never 54)',
  );
  for (const item of manifest.lengths) {
    const binPath = `public/draw/${item.meshFile}`;
    assert(fs.existsSync(binPath), `missing exported real filament mesh ${binPath}`);
    const stat = fs.statSync(binPath);
    const expectedBytes = item.verts * 12 + item.tris * 12 + item.verts * 3;
    assert.equal(stat.size, expectedBytes, `${binPath} byte length mismatch`);
  }
  assert(!fs.existsSync('public/draw/led_filament_54mm.bin'), '54 mm filament must not be offered');

  // Snapping a 54 mm drag must land on an offered length (40 or 68), never 54.
  const drag54 = wireifyStroke({
    rawPoints: [[10, 10], [64, 10]],
    kind: 'light',
    mode: 'freehand',
    wireDiameterMm: 1.0,
  });
  assert.equal(drag54.ok, true);
  assert(
    drag54.path.stickLengthMm !== undefined &&
      LIGHT_STICK_LENGTHS_MM.includes(drag54.path.stickLengthMm) &&
      (drag54.path.stickLengthMm as number) !== 54,
    `54 mm drag must snap to an offered length, got ${drag54.path.stickLengthMm}`,
  );
}

// 8. Quaternion "Lay flat" after 0, 1, 2, 3 quarter-turns always lays a flat piece genuinely horizontal, then stands back up.
{
  const panel: DrawPiece = {
    id: 'panel',
    name: 'Panel',
    paths: [{ id: 'p', kind: 'wire', closed: true, points: [[0, 0], [40, 0], [40, 50], [0, 50]] }],
    raise: { mode: 'flat' },
    pose: { pos: [0, 0, 0], rot: [0, 0, 0] },
    turns: { enabled: false, rpm: 30, axis: 'normal' },
  };
  for (let turns = 0; turns < 4; turns++) {
    let rot: [number, number, number] = [0, 0, 0];
    for (let t = 0; t < turns; t++) rot = turnPiece90(rot, 1);
    assert.equal(isPieceLaidFlat(rot), false, `after ${turns} turns piece should still stand upright`);

    const flatRot = toggleLayFlat(rot);
    assert.equal(isPieceLaidFlat(flatRot), true, `Lay flat after ${turns} turns must be laid flat`);
    const flatRaised = raisePiece({ ...panel, pose: { pos: [0, 0, 0], rot: flatRot } }, 1.0, 1);
    const zSpan = flatRaised.box[5] - flatRaised.box[4];
    assert(zSpan < 0.05, `Lay flat after ${turns} turns left Z span ${zSpan.toFixed(2)} mm (not flat!)`);

    const stoodRot = toggleLayFlat(flatRot);
    assert.equal(isPieceLaidFlat(stoodRot), false, `Stand up after ${turns} turns must stand upright`);
    const stoodRaised = raisePiece({ ...panel, pose: { pos: [0, 0, 0], rot: stoodRot } }, 1.0, 1);
    const stoodSpan = stoodRaised.box[5] - stoodRaised.box[4];
    assert(stoodSpan > 49, `Stand up after ${turns} turns gave Z span ${stoodSpan.toFixed(2)} mm (expected 50)`);
  }
}

// 9. Three live previews equal bit-for-bit what tapping them builds, with plain labels (no raise/depth/sides).
{
  const samplePieces: DrawPiece[] = [
    {
      id: 'one-side',
      name: 'One side',
      paths: [{ id: 's1', kind: 'wire', closed: false, points: [[15, 0], [32, 40], [18, 80]] }],
      raise: { mode: 'flat' },
      pose: { pos: [0, 0, 0], rot: [0, 0, 0] },
      turns: { enabled: false, rpm: 30, axis: 'normal' },
    },
    {
      id: 'mirrored-side',
      name: 'Mirrored side',
      paths: [
        { id: 's2', kind: 'wire', closed: false, points: [[60, 90], [78, 45], [82, 0]] },
        { id: 's2-m', kind: 'wire', closed: false, points: [[60, 90], [42, 45], [38, 0]] },
      ],
      raise: { mode: 'flat' },
      pose: { pos: [0, 0, 0], rot: [0, 0, 0] },
      turns: { enabled: false, rpm: 30, axis: 'normal' },
    },
  ];
  for (const sample of samplePieces) {
    const previews = makeRaisePreviews(sample, 1.0, 60);
    assert.deepEqual(previews.map(p => p.id), ['flat', 'double', 'spin']);
    for (const preview of previews) {
      assert(!/\b(raise|depth|sides)\b/i.test(preview.label), `preview label "${preview.label}" uses jargon`);
      const copy: DrawPiece = JSON.parse(JSON.stringify(sample));
      applyRaisePreview(copy, preview);
      const built = raisePiece(copy, 1.0, 1, 0);
      assert.deepEqual(built.segments, preview.raised.segments, `${sample.id}/${preview.id}: preview != built`);
      assert.equal(findOverlappingSegmentPairs(built.segments).length, 0, `${sample.id}/${preview.id} overlaps`);
    }
  }
}

// 10. Auto-mirror triggers on the centre line and stays off away from it.
{
  assert.equal(shouldAutoMirror([60, 80], 60), true, 'stroke starting on centre line must auto-mirror');
  assert.equal(shouldAutoMirror([64, 50], 60), true, 'stroke starting near centre line must auto-mirror');
  assert.equal(shouldAutoMirror([20, 50], 60), false, 'stroke starting off centre line must not auto-mirror');
}

// 11. Airplane example is pure brass (no dark ground frame) and has recognisable airplane pieces.
{
  const plane = makeAirplanePreset();
  const pieceIds = new Set(plane.pieces.map(p => p.id));
  for (const required of ['plane-body', 'plane-wings', 'plane-tailplane', 'plane-tail', 'plane-propeller']) {
    assert(pieceIds.has(required), `airplane missing recognisable piece ${required}`);
  }
  const assembled = assembleSculpture(plane);
  const circuit = analyzeCircuit(assembled.segments);
  for (const [segId, polarity] of circuit.polarityBySegmentId) {
    assert.equal(polarity, 'brass', `airplane wire ${segId} should be brass, got ${polarity}`);
  }
}

// 12. First-sight HTML & CSS checks: <= 5 visible controls, < 15 visible words, all old abilities reachable, clean CSS.
{
  const html = fs.readFileSync('draw.html', 'utf8');
  const css = fs.readFileSync('src/draw/draw.css', 'utf8');
  assert(!/backdrop-filter|blur\(/i.test(css), 'no blur in draw.css');
  assert(!/linear-gradient|radial-gradient/i.test(css), 'no gradients in draw.css');
  assert(!/text-transform\s*:\s*uppercase/i.test(css), 'no all-caps in draw.css');

  // Verify the initial footer (#calm-bar) visible controls & word count match the rule.
  const footerMatch = html.match(/<footer id="calm-bar">([\s\S]*?)<\/footer>/);
  assert(footerMatch, 'draw.html missing #calm-bar');
  const footerHtml = footerMatch[1];
  const visibleButtons = [...footerHtml.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].filter(
    m => !/\bhidden\b/.test(m[1]),
  );
  assert(visibleButtons.length <= 5, `first screen has ${visibleButtons.length} visible buttons (> 5)`);
  const promptText = footerHtml.match(/<p id="prompt-text">([\s\S]*?)<\/p>/)?.[1]?.trim() ?? '';
  const firstScreenText = [promptText, ...visibleButtons.map(m => m[2].replace(/<[^>]+>/g, '').trim())].join(' ');
  const wordCount = firstScreenText.split(/\s+/).filter(Boolean).length;
  assert(wordCount < 15, `first screen has ${wordCount} words (>= 15): "${firstScreenText}"`);

  // Every old ability exists behind More, piece handles, or standing actions.
  for (const id of [
    'start-own', 'other-examples', 'add-light', 'make-turn', 'add-piece', 'undo', 'more-btn',
    'preview-flat', 'preview-double', 'preview-spin',
    'handle-size', 'handle-turn', 'handle-flat', 'handle-lift',
    'more-mirror', 'more-eraser', 'more-axis', 'more-redo', 'more-play',
    'more-change-shape', 'more-remove-piece', 'save-file', 'open-file', 'print-sheets-btn',
  ]) {
    assert(html.includes(`id="${id}"`), `draw.html missing control #${id}`);
  }
  assert(!html.includes('brace-it'), 'draw.html must not have a manual Brace it button');
  assert(!html.includes('real model pending'), 'draw.html must not have light placeholder pending note');
}

console.log('draw: all passed');
