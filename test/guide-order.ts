// node test/guide-order.ts: the build order of every guide is right, from the real step data and geometry.
//
//  1. Every part in the scene (shopping-list part) is placed in exactly one step, motor included.
//  2. A wire end that lands on a part comes in the same step as that part or later.
//  3. Every piece added has a joint to something placed earlier or in the same step, or stands on the table,
//     or is soldered flat in a panel on the drawing.
//  4. A joint is named ("to #12") only when #12 is in that step or an earlier one.
//  5. Every piece number appears in exactly one step.
//  6. A ring, hub or collar comes in an earlier step than, the same step as, or the same flat panel as every
//     straight or bent piece that touches it.
//  7. A step note names ("from the roof ring") only pieces that are on the table by that step.
//  8. The new pieces of a step reach something placed earlier or the table as a group: a group that only touches
//     itself joins nothing. Parts count only once a step has placed them, mounted lights included.
//  9. The motor sits on a stated spacer or its mount (the wrap) is placed in or before its step, and nothing on
//     the motor shaft comes before the mount.
// 10. Every flexible lead is placed by exactly one step that names both its ends.
// 11. A unit's piece table is printed before the first step that uses one of its pieces.
// 13. A winding step comes no later than the step that fits the eye it winds.
// 12. Every step except a check or the power run names at least one piece or part (a piece number on a piece line,
//     a part on a part line, or the lead lines of a soft lead) and its picture shows it as new work: its "#N" label
//     or a part drawn new (part-sil-new).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { guideAuditData } from '../src/guide/contents.ts';
import { decodeMesh, designOf, placeParts } from '../src/guide/design.ts';
import { assemblyOf, kineticPiecePlainName, type NumberedKineticPiece, type Step } from '../src/guide/order.ts';
import { pinPoint, tableHeight, type Piece } from '../src/guide/pieces.ts';
import { plainPartName, plainPinName } from '../src/guide/words.ts';
import { segmentClosest3 } from '../src/engine/obb.ts';
import { gearedMotorWorldShaft } from '../src/kinetic/geometry.ts';
import type { PartMesh, Parts, Spec, V3 } from '../src/types.ts';

function loadAssets(): { parts: Parts; meshes: Record<string, PartMesh> } {
  const own: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
  const lib: Parts = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
  const parts: Parts = { ...own, ...lib };
  const meshes: Record<string, PartMesh> = {};
  for (const [dir, tbl] of [['public/parts', own], ['public/lib', lib]] as const) {
    for (const [type, meta] of Object.entries(tbl)) {
      const file = `${dir}/${meta.mesh ?? type}.bin`;
      if (!fs.existsSync(file)) continue;
      const raw = fs.readFileSync(file);
      meshes[type] = decodeMesh(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer, meta);
    }
  }
  return { parts, meshes };
}

const { parts, meshes } = loadAssets();
const ready: { name: string }[] = JSON.parse(fs.readFileSync('public/ready/index.json', 'utf8'));

type Counts = Record<string, number>;
const totals: Counts = { parts: 0, partWire: 0, touch: 0, jointOrder: 0, once: 0, ring: 0, noteName: 0, group: 0, motor: 0, lead: 0, table: 0, named: 0, windFirst: 0 };
const failures: string[] = [];
const fail = (rule: keyof Counts, message: string) => { totals[rule]++; failures.push(message); };

/** Distance from a point to a polyline. */
function pointToPolyline(p: V3, corners: readonly V3[]): number {
  let best = Infinity;
  for (let i = 0; i < corners.length - 1; i++) {
    const a = corners[i], b = corners[i + 1];
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / len2)) : 0;
    best = Math.min(best, Math.hypot(a[0] + ab[0] * t - p[0], a[1] + ab[1] * t - p[1], a[2] + ab[2] * t - p[2]));
  }
  return best;
}
/** A wire threaded through the hole of a ring or wound eye: the ring's centre lies on the wire. */
function threadedThrough(wire: NumberedKineticPiece, ring: NumberedKineticPiece): boolean {
  if (!ring.ringCenter || ring.ringRadiusMm === undefined) return false;
  return pointToPolyline(ring.ringCenter, wire.corners) <= ring.ringRadiusMm;
}
/** True when two polyline pieces touch: some segment pair comes within the same tolerance the panel finder uses. */
function polylinesTouch(a: readonly V3[], b: readonly V3[], tol: number): boolean {
  for (let i = 0; i < a.length - 1; i++) {
    for (let j = 0; j < b.length - 1; j++) {
      const c = segmentClosest3(a[i][0], a[i][1], a[i][2], a[i + 1][0], a[i + 1][1], a[i + 1][2], b[j][0], b[j][1], b[j][2], b[j + 1][0], b[j + 1][1], b[j + 1][2]);
      if (c.dist <= tol) return true;
    }
  }
  return false;
}

const touchTol = (da: number, db: number) => Math.max(0.9, (da + db) * 0.72);

let movingCount = 0;
let stillCount = 0;
let totalSteps = 0;

for (const { name } of ready) {
  const spec: Spec = JSON.parse(fs.readFileSync(`public/ready/${name}.json`, 'utf8'));
  const design = designOf(placeParts(spec, parts, meshes), parts, meshes);
  const assembly = assemblyOf(design, parts);
  const { steps, pieces, legConnections, directJoins } = assembly;
  // An uncovered moving sculpture (DO NOT BUILD) prints the circuit guide only: just its circuit stand wires are in
  // the guide, the rest of its kinetic pieces are not.
  const kineticPieces = design.kineticGuide?.covered
    ? assembly.kineticPieces
    : assembly.kineticPieces.filter(k => k.unitId === 'circuit-stand');
  if (spec.kinetic) movingCount++;
  else stillCount++;
  totalSteps += steps.length;
  const tableZ = tableHeight(design.built);

  const stepOfPiece = new Map<number, number>();
  const stepOfKinetic = new Map<number, number>();
  const stepOfPart = new Map<string, number>();
  steps.forEach((step, index) => {
    for (const n of step.pieces) {
      if (stepOfPiece.has(n)) fail('once', `${name}: piece #${n} appears in step ${stepOfPiece.get(n)! + 1} and ${index + 1}`);
      stepOfPiece.set(n, index);
    }
    for (const n of step.kineticPieces) {
      if (stepOfKinetic.has(n)) fail('once', `${name}: piece #${n} appears in step ${stepOfKinetic.get(n)! + 1} and ${index + 1}`);
      stepOfKinetic.set(n, index);
    }
    for (const id of step.newParts) {
      if (stepOfPart.has(id)) fail('parts', `${name}: part ${id} is placed in step ${stepOfPart.get(id)! + 1} and ${index + 1}`);
      stepOfPart.set(id, index);
    }
  });
  // 5. Every piece number appears in exactly one step.
  for (const p of pieces) if (!stepOfPiece.has(p.number)) fail('once', `${name}: piece #${p.number} is in no step`);
  for (const kp of kineticPieces) if (!stepOfKinetic.has(kp.number)) fail('once', `${name}: piece #${kp.number} is in no step`);

  // 1. Every part in the scene is placed in exactly one step (motor included, and the light sticks and resistors
  //    mounted on the moving bodies: they are on the shopping list too).
  const mountedOnBodies = (design.built.kinetic?.restPose.movingBodies ?? []).flatMap(body => [
    ...(body.mountedLeds ?? []).map(l => ({ id: l.id, type: l.partType ?? 'led' })),
    ...(body.mountedParts ?? []).map(p => ({ id: p.id, type: p.partType })),
  ]);
  const sceneParts = [
    ...design.built.parts.map(bp => ({ id: bp.id, type: bp.type })),
    ...mountedOnBodies,
  ];
  for (const bp of sceneParts) {
    if (!stepOfPart.has(bp.id)) fail('parts', `${name}: part ${bp.id} (${bp.type}) is in no step`);
  }
  for (const id of stepOfPart.keys()) {
    if (!sceneParts.some(bp => bp.id === id)) fail('parts', `${name}: step places part ${id} that is not in the scene`);
  }

  // 2. A wire end that lands on a part comes in the same step as that part or later. A leg bent onto the middle
  //    of a wire (the ground rail under everything) does not count: only the wire's own ends (A and B).
  for (const piece of pieces) {
    const stepIdx = stepOfPiece.get(piece.number)!;
    const landingParts = new Set<string>();
    const ends = piece.joints.filter(j => j.end);
    const near = (p: V3) => ends.some(e => Math.hypot(e.point[0] - p[0], e.point[1] - p[1], e.point[2] - p[2]) < 2.1);
    for (const j of ends) {
      for (const pin of j.pins) landingParts.add(pin.part);
      for (const leg of j.legs) landingParts.add(leg.part);
    }
    for (const leg of legConnections) {
      if (!leg.reachesPieces.includes(piece.number)) continue;
      const tip = leg.corners[leg.corners.length - 1];
      if (tip && near(tip)) landingParts.add(leg.part);
    }
    for (const dj of directJoins) {
      if (!dj.reachesPieces.includes(piece.number)) continue;
      if (!dj.corners.some(near)) continue;
      for (const pin of dj.pins) landingParts.add(pin.part);
    }
    for (const partId of landingParts) {
      const placedAt = stepOfPart.get(partId);
      if (placedAt === undefined) { fail('partWire', `${name}: piece #${piece.number} (step ${stepIdx + 1}) lands on part ${partId}, which no step places`); continue; }
      if (placedAt > stepIdx) fail('partWire', `${name}: piece #${piece.number} lands on ${partId} in step ${stepIdx + 1}, but ${partId} is placed in step ${placedAt + 1}`);
    }
  }

  // 3. Every piece added has a joint to something placed earlier or in the same step, or stands on the table,
  //    or is soldered flat in a panel on the drawing. A part counts only once a step has placed it (mounted
  //    lights and their contacts too), and a highlighted piece is not proof of being on the table.
  const placed = { pieces: new Set<number>(), kinetic: new Set<number>(), parts: new Set<string>() };
  const mountedContactsOf = (ids: ReadonlySet<string>): V3[] =>
    (design.built.kinetic?.restPose.movingBodies ?? []).flatMap(body => [
      ...(body.mountedLeds ?? []).filter(l => ids.has(l.id)).flatMap(l => [l.plusContactPoint, l.groundContactPoint, l.position].filter((p): p is V3 => Array.isArray(p))),
      ...(body.mountedParts ?? []).filter(p => ids.has(p.id)).map(p => p.position),
    ]);
  const touchesPart = (corners: readonly V3[], tol: number, partIds: ReadonlySet<string>) => {
    const contacts = mountedContactsOf(partIds);
    return contacts.some((q) => corners.some((c) => Math.hypot(c[0] - q[0], c[1] - q[1], c[2] - q[2]) <= Math.max(tol, 0.5))) ||
      design.built.parts.some((bp) => {
        if (!partIds.has(bp.id)) return false;
        const [x0, x1, y0, y1, z0, z1] = bp.box;
        return corners.some((c) => Math.hypot(Math.max(0, x0 - c[0], c[0] - x1), Math.max(0, y0 - c[1], c[1] - y1), Math.max(0, z0 - c[2], c[2] - z1)) <= tol);
      });
  };
  // Pieces that stand on a part placed before this step (the part holds them; an unplaced part cannot).
  const onPlacedPart = (kp: NumberedKineticPiece, partIds: ReadonlySet<string>) => {
    if (!kp.corners.length) return false;
    const top = kp.corners.reduce((a, c) => (c[2] > a[2] ? c : a));
    return design.built.parts.some(bp => {
      if (!partIds.has(bp.id)) return false;
      const [x0, x1, y0, y1, z0, z1] = bp.box;
      return Math.hypot(Math.max(0, x0 - top[0], top[0] - x1), Math.max(0, y0 - top[1], top[1] - y1), Math.max(0, z0 - top[2], top[2] - z1)) <= 14;
    });
  };
  const touchesEarlierKi = (kp: NumberedKineticPiece, others: readonly NumberedKineticPiece[]) =>
    others.some(o => polylinesTouch(kp.corners, o.corners, touchTol(kp.wireDiameterMm, o.wireDiameterMm)) || threadedThrough(kp, o) || threadedThrough(o, kp));
  for (let si = 0; si < steps.length; si++) {
    const step = steps[si];
    const inThis = { pieces: new Set(step.pieces), kinetic: new Set(step.kineticPieces), parts: new Set(step.newParts) };
    const isPanel = step.kind === 'panel';
    const panelNums = new Set(isPanel ? (step.panel?.pieceNumbers ?? step.kineticPieces) : []);
    const placedPartIds = new Set([...placed.parts, ...inThis.parts]);
    const earlierK: NumberedKineticPiece[] = [];
    for (const m of placed.kinetic) { const k = kineticPieces.find(q => q.number === m); if (k) earlierK.push(k); }
    // 8. The new kinetic pieces of a step, as a group, must reach something placed earlier or the table.
    //    (A flat panel is soldered on its drawing, so it needs no anchor.)
    if (!isPanel && step.kineticPieces.length > 0) {
      const group = step.kineticPieces.map(n => kineticPieces.find(k => k.number === n)!).filter(Boolean);
      const reaches = group.some(kp =>
        kp.corners.some(c => c[2] <= tableZ + 0.6) ||
        touchesPart(kp.corners, Math.max(0.9, kp.wireDiameterMm), placed.parts) ||
        onPlacedPart(kp, placed.parts) ||
        touchesEarlierKi(kp, earlierK));
      if (!reaches) fail('group', `${name}: step ${si + 1} "${step.title}" adds ${group.length} piece(s) that only touch each other`);
    }
    for (const num of step.pieces) {
      const piece = pieces.find(p => p.number === num)!;
      const onTable = piece.joints.some(j => j.foot) || piece.corners.some(c => c[2] <= tableZ + 0.6);
      const toPart = piece.joints.some(j => j.pins.length || j.legs.length);
      const toEarlierPart = piece.joints.some(j => [...j.pins, ...j.legs].some(pl => placed.parts.has(pl.part)));
      const toEarlierPiece = piece.joints.some(j => j.pieces.some(n => n !== num && (placed.pieces.has(n) || inThis.pieces.has(n))));
      const toLeg = legConnections.some(l => l.reachesPieces.includes(num) && placed.parts.has(l.part));
      const toDirect = directJoins.some(dj => dj.reachesPieces.includes(num) && dj.pins.every(pl => placed.parts.has(pl.part)));
      void toPart;
      if (!onTable && !toEarlierPart && !toEarlierPiece && !toLeg && !toDirect) {
        fail('touch', `${name}: piece #${num} in step ${si + 1} "${step.title}" joins nothing placed before or in that step`);
      }
    }
    for (const num of step.kineticPieces) {
      const kp = kineticPieces.find(k => k.number === num)!;
      if (isPanel && panelNums.has(num)) continue; // soldered flat on its 1:1 drawing
      const onTable = kp.corners.some(c => c[2] <= tableZ + 0.6);
      const toPart = touchesPart(kp.corners, Math.max(0.9, kp.wireDiameterMm), placedPartIds) || onPlacedPart(kp, placedPartIds);
      const others: NumberedKineticPiece[] = [...earlierK];
      for (const m of inThis.kinetic) { if (m === num) continue; const k = kineticPieces.find(q => q.number === m); if (k) others.push(k); }
      const toPiece = touchesEarlierKi(kp, others);
      if (!onTable && !toPart && !toPiece) {
        fail('touch', `${name}: piece #${num} (${kp.name}) in step ${si + 1} "${step.title}" joins nothing placed before or in that step`);
      }
    }
    for (const n of step.pieces) placed.pieces.add(n);
    for (const n of step.kineticPieces) placed.kinetic.add(n);
    for (const id of step.newParts) placed.parts.add(id);
  }

  // 4. A joint is named ("to #12") only when #12 is in that step or an earlier one.
  for (let si = 0; si < steps.length; si++) {
    const step = steps[si];
    const sofar = (n: number) => (stepOfPiece.get(n) ?? stepOfKinetic.get(n)) !== undefined && (stepOfPiece.get(n) ?? stepOfKinetic.get(n))! <= si;
    for (const line of step.pieceLines) {
      const own = /^#(\d+)\s/.exec(line);
      if (!own) continue;
      // Every piece number after the leading one is a partner: it must be there already.
      const rest = line.replace(/^#\d+\s+\d+(?:\.\d+)? mm\s*/, '');
      const nums = [...rest.matchAll(/#(\d+)/g)].map(m => Number(m[1])).filter(n => n !== Number(own[1]));
      for (const n of nums) {
        if (!sofar(n)) fail('jointOrder', `${name}: step ${si + 1} "${step.title}" line "#${own[1]} …" names #${n}, which comes later (step ${((stepOfPiece.get(n) ?? stepOfKinetic.get(n)) ?? -1) + 1})`);
      }
    }
  }

  // 6. A ring, hub or collar comes before (or in the same step or flat panel as) every straight or bent piece
  //    that touches it. Ring-shaped pieces: closed rings and wound eyes (collars, bearings).
  const isRing = (k: NumberedKineticPiece) => k.kind === 'ring' || k.kind === 'wound-eye';
  const isLander = (k: NumberedKineticPiece) => k.kind === 'straight' || k.kind === 'bent' || k.kind === 'curved';
  const panelKey = new Map<number, string>();
  steps.forEach((step, index) => {
    if (step.kind !== 'panel') return;
    for (const n of step.kineticPieces) panelKey.set(n, `${index}:${step.panel?.id ?? ''}`);
  });
  for (const p of kineticPieces) {
    if (!isLander(p)) continue;
    for (const r of kineticPieces) {
      if (r.number === p.number || !isRing(r)) continue;
      if (panelKey.has(p.number) && panelKey.get(p.number) === panelKey.get(r.number)) continue;
      if (!polylinesTouch(p.corners, r.corners, touchTol(p.wireDiameterMm, r.wireDiameterMm))) continue;
      const sp = stepOfKinetic.get(p.number), sr = stepOfKinetic.get(r.number);
      if (sp === undefined || sr === undefined || sr <= sp) continue;
      fail('ring', `${name}: ${p.kind} #${p.number} (step ${sp + 1}) touches ${r.kind} #${r.number} ${r.name.trim()} (step ${sr + 1})`);
    }
  }

  // 7. A step note that says where pieces go ("… go from the X to the Y") names only pieces already on the table.
  const byPlainName = new Map<string, number[]>();
  for (const kp of kineticPieces) {
    const plain = kineticPiecePlainName(kp);
    if (plain) byPlainName.set(plain, [...(byPlainName.get(plain) ?? []), kp.number]);
  }
  for (let si = 0; si < steps.length; si++) {
    const match = /go from the (.+?) to the (.+?)\./i.exec(steps[si].note ?? '');
    if (!match) continue;
    for (const named of [match[1], match[2]]) {
      const nums = byPlainName.get(named.trim().toLowerCase()) ?? [];
      if (nums.length === 0) { fail('noteName', `${name}: step ${si + 1} note names "${named}", which is no piece`); continue; }
      if (!nums.some(n => (stepOfKinetic.get(n) ?? Infinity) <= si)) {
        const at = Math.min(...nums.map(n => stepOfKinetic.get(n) ?? -1)) + 1;
        fail('noteName', `${name}: step ${si + 1} "${steps[si].title}" says "${named}", which is placed later (step ${at})`);
      }
    }
  }

  // 9. The motor: its step states a spacer height, or its mount (the wrap pieces of the unit named for the motor
  //    wrap) is placed in or before that step. Nothing on the motor shaft (a piece touching the shaft segment, or
  //    a ring whose centre sits on the shaft) comes before the mount.
  if (design.kineticGuide?.covered) {
    const motorPart = spec.parts.find(p => p.id === (spec.kinetic as { motorPartId?: string } | undefined)?.motorPartId && p.type === 'n20-gearmotor');
    const motorStepIdx = motorPart ? stepOfPart.get(motorPart.id) : undefined;
    if (motorPart && motorStepIdx !== undefined) {
      const motorStep = steps[motorStepIdx];
      const motorLine = motorStep.partLines.find(l => l.toLowerCase().includes('motor')) ?? '';
      const hasSpacer = /spacer\s+\d/.test(motorLine);
      const mountNums = new Set<number>();
      for (const unit of design.kineticGuide.unitOrder) {
        if (!/motor wrap/i.test(unit.name)) continue;
        for (const kp of kineticPieces) if (kp.unitId === unit.id) mountNums.add(kp.number);
      }
      const mountFirstStep = mountNums.size ? Math.min(...[...mountNums].map(n => stepOfKinetic.get(n) ?? Infinity)) : Infinity;
      const mountReady = mountFirstStep <= motorStepIdx;
      if (!hasSpacer && !mountReady) {
        fail('motor', `${name}: motor step ${motorStepIdx + 1} "${motorStep.title}" has no spacer height and its mount comes at step ${mountFirstStep === Infinity ? 'never' : mountFirstStep + 1}`);
      }
      const shaft = gearedMotorWorldShaft(motorPart);
      const a = shaft.shaftStart, b = shaft.shaftTip;
      const shaftDist = (kp: NumberedKineticPiece) => {
        let best = Infinity;
        for (let i = 0; i < kp.corners.length - 1; i++) {
          for (let u = 0; u <= 8; u++) {
            const p = [0, 1, 2].map(j => kp.corners[i][j] + (kp.corners[i + 1][j] - kp.corners[i][j]) * (u / 8));
            const c = segmentClosest3(p[0], p[1], p[2], p[0], p[1], p[2], a[0], a[1], a[2], b[0], b[1], b[2]);
            best = Math.min(best, c.dist);
          }
        }
        return best;
      };
      const shaftLen = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      const onShaft = (kp: NumberedKineticPiece) => {
        // A small ring threaded on the shaft: its centre lies on the shaft length. A wire: it crosses the shaft.
        if (kp.ringCenter !== undefined && (kp.ringRadiusMm ?? Infinity) <= 4) {
          const rel = [kp.ringCenter[0] - a[0], kp.ringCenter[1] - a[1], kp.ringCenter[2] - a[2]];
          const axis = shaft.axis;
          const along = rel[0] * axis[0] + rel[1] * axis[1] + rel[2] * axis[2];
          const off = Math.hypot(rel[0] - axis[0] * along, rel[1] - axis[1] * along, rel[2] - axis[2] * along);
          return off <= 0.5 && along >= -0.5 && along <= shaftLen + 0.5;
        }
        return shaftDist(kp) <= 1.5 + kp.wireDiameterMm / 2 + 0.3;
      };
      for (const kp of kineticPieces) {
        if (!onShaft(kp)) continue;
        const at = stepOfKinetic.get(kp.number);
        if (at === undefined) continue;
        if (at < mountFirstStep) {
          fail('motor', `${name}: piece #${kp.number} on the motor shaft (step ${at + 1}) comes before the mount (step ${mountFirstStep === Infinity ? 'never' : mountFirstStep + 1})`);
        }
      }
    }
  }
  // 10. Every flexible lead (a soft-wire path of the kinetic guide: the sleeved motor leads, the servo cable, the
  //     horsehead bridle) is placed by exactly one step, whose words name both of its ends: the part pin (or the
  //     part) the path's ends land on, or, on no part, the moving pieces it lands on.
  for (const sw of design.kineticGuide?.softWires ?? []) {
    const pins: { at: V3; token: string }[] = [];
    for (const bp of design.built.parts) {
      const sp = spec.parts.find(p => p.id === bp.id);
      const meta = parts[bp.type];
      if (!sp || !meta?.pins) continue;
      for (const [pin] of meta.pins) {
        const at = pinPoint(design.built, parts, { part: bp.id, pin }, spec);
        if (!at) continue;
        const pn = plainPinName(sp, pin, true);
        pins.push({ at, token: /^\d+$/.test(pn) ? `pin ${pn}` : pn.toLowerCase() });
      }
    }
    const pieceWords = (id: string) => id.split('-').slice(1).slice(-2).join(' ').replace(/ /g, '_');
    const endTokens = (p: V3): string[] => {
      const pin = pins.map(x => ({ token: x.token, d: Math.hypot(x.at[0] - p[0], x.at[1] - p[1], x.at[2] - p[2]) })).filter(x => x.d <= 10).sort((a, b) => a.d - b.d)[0];
      if (pin) return [pin.token.replace(/ /g, '_')];
      const piece = (design.kineticGuide?.pieces ?? []).map(k => ({ token: pieceWords(k.sourceId), d: pointToPolyline(p, k.corners as V3[]) })).filter(x => x.d <= 4).sort((a, b) => a.d - b.d)[0];
      if (piece) return [piece.token];
      const part = design.built.parts.map(bp => {
        const [x0, x1, y0, y1, z0, z1] = bp.box;
        return { bp, d: Math.hypot(Math.max(0, x0 - p[0], p[0] - x1), Math.max(0, y0 - p[1], p[1] - y1), Math.max(0, z0 - p[2], p[2] - z1)) };
      }).filter(x => x.d <= 30).sort((a, b) => a.d - b.d)[0];
      if (part) {
        const words = plainPartName(spec, part.bp.id, parts).toLowerCase().split(/[\s-]+/).filter(Boolean);
        return [words[words.length - 1]];
      }
      return [];
    };
    sw.paths.forEach((path, i) => {
      if (path.length < 2) return;
      const a = endTokens(path[0]);
      const b = endTokens(path[path.length - 1]);
      const tokens = a[0] && b[0] && a[0] === b[0] ? [a.find(t => t !== b[0]) ?? a[0], b[0]] : [a[0], b[0]].filter(Boolean);
      const stepped = steps.filter(step => {
        const text = [step.title, step.note, ...step.pieceLines].join(' ').toLowerCase().replace(/ /g, '_');
        return tokens.every(t => text.includes(t));
      });
      const label = `${name}: ${sw.id} lead ${i + 1} (${tokens.join(' to ').replace(/_/g, ' ')})`;
      if (stepped.length === 0) fail('lead', `${label} is placed by no step`);
      else if (stepped.length > 1) fail('lead', `${label} is placed by ${stepped.length} steps (${stepped.map(x => `"${x.title}"`).join(', ')})`);
    });
  }
  // 11. A piece's table (the list of the unit's pieces at the head of its chapter) comes before the first step
  //     that uses the piece: the unit's chapter is printed where the unit's first step is, the table before it.
  {
    const firstUse = new Map<number, number>();
    steps.forEach((st, si) => {
      for (const n of [...st.kineticPieces, ...(st.highlightKineticPieces ?? []), ...st.pieces]) if (!firstUse.has(n)) firstUse.set(n, si);
    });
    let chapterAt = 0;
    for (const unit of assembly.units) {
      for (const n of [...new Set([...unit.circuitPieces, ...unit.kineticPieces])]) {
        const used = firstUse.get(n);
        if (used !== undefined && used < chapterAt) {
          fail('table', `${name}: piece #${n} is listed in the ${unit.id} piece table, printed after step ${used + 1} "${steps[used].title}" uses it`);
        }
      }
      chapterAt += unit.steps.length;
    }
  }
  // 13. A winding step comes no later than the step that fits the eye it winds.
  steps.forEach((step, index) => {
    if (step.kind !== 'bearing') return;
    for (const n of step.highlightKineticPieces ?? []) {
      const fitted = steps.findIndex(st => st.kineticPieces.includes(n));
      if (fitted < index) fail('windFirst', `${name}: step ${index + 1} "${step.title}" winds #${n}, already fitted in step ${fitted + 1}`);
    }
  });

  // 12. Every step except a check or the power run names at least one piece or part and its picture shows it as new
  //     work. A piece named by the step carries its "#N" label in the picture; a part named by the step is drawn new
  //     (part-sil-new); a step of soft-lead lines draws the lead new (new-wire).
  {
    const audit = guideAuditData(design, assembly, parts, 'letter');
    steps.forEach((step, index) => {
      if (step.kind === 'check' || step.kind === 'power') return;
      const cls = (sh: { attrs?: Record<string, unknown> }) => String(sh.attrs?.class ?? '').split(/\s+/);
      const numbers = new Set<number>([
        ...step.pieces,
        ...step.kineticPieces,
        ...(step.highlightKineticPieces ?? []),
        ...[...step.pieceLines, ...step.partLines].flatMap(l => [...l.matchAll(/#(\d+)/g)].map(m => Number(m[1]))),
      ]);
      const namesPart = step.newParts.length > 0 || step.partLines.length > 0 || (step.highlightParts?.length ?? 0) > 0;
      const namesPiece = numbers.size > 0 || step.pieceLines.length > 0;
      if (!namesPiece && !namesPart) {
        fail('named', `${name}: step ${index + 1} "${step.title}" (${step.kind}) names no piece or part`);
        return;
      }
      const drawing = audit.stepDrawings.find(d => d.stepNumber === index + 1)!.drawing;
      const labelled = new Set(drawing.shapes.filter(sh => cls(sh).includes('step-piece-num')).map(sh => Number(String(sh.text ?? '').replace('#', ''))));
      const showsPiece = [...numbers].some(n => labelled.has(n));
      const showsNewWire = drawing.shapes.some(sh => cls(sh).includes('new-wire'));
      const showsPart = drawing.shapes.some(sh => cls(sh).includes('part-sil-new'));
      const shown = (numbers.size > 0 && showsPiece) || (step.pieceLines.length > 0 && numbers.size === 0 && showsNewWire)
        || ((step.newParts.length + (step.highlightParts?.length ?? 0)) > 0 && showsPart);
      if (!shown) {
        fail('named', `${name}: step ${index + 1} "${step.title}" (${step.kind}) picture does not show what it names (#${[...numbers].join(', #') || '-'})`);
      }
    });
  }
}

const keys = ['parts', 'partWire', 'touch', 'jointOrder', 'once', 'ring', 'noteName', 'group', 'motor', 'lead', 'table', 'named', 'windFirst'];
console.log(`guide-order: ${movingCount} moving pieces + ${stillCount} still circuits, ${totalSteps} steps`);
console.log(`failures: ${keys.map(k => `${k} ${totals[k]}`).join(', ')}; total ${failures.length}`);
if (process.env.LIST) for (const f of failures.filter(f => !process.env.ONLY || f.includes(process.env.ONLY)).slice(0, 5000)) console.log('  ' + f);
assert.equal(failures.length, 0, `guide-order: ${failures.length} failure(s)`);
