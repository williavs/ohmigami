// node test/guide-build.ts: what the guide drawing and the step order say a builder can really do.
// Checks every moving guide (8 moving pieces):
//  1. placed: every piece a line of a step names ("to #120", "leads to #96 and #88", "plus end to #92") is placed in
//     that step or before. A piece fitted in a later step is not there to solder to.
//  2. drawn: the light-stick bench step (one seat, one blade) is a close-up of ONE seat: its own wires only (at most
//     12 differently numbered piece shapes, one kind of piece), the stick and its resistor each drawn at least 6 mm
//     long on paper as solid highlighted shapes, each labelled at the shape its label points to, the + and - ends,
//     and "N the same". Every step that places a light stick or a resistor on a moving piece has such a close-up.
//  3. bearing: a stationary bearing or eyelet ring comes before every piece that turns in it (sits inside its
//     hole), or in the same step.
//  4. joint: every fitted piece (placed loose, not in a flat panel or a bend) has at least one drawn dot at the projected
//     place of a real joint of THAT piece (its 3D joint point), and every drawn dot is the projected place of a real
//     joint of a piece of the step (a dot of another piece that happens to be near on paper does not count).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { guideAuditData } from '../src/guide/contents.ts';
import { realSizeLayoutDrawing } from '../src/guide/drawings.ts';
import { draftingDrawingArea } from '../src/guide/sheets.ts';
import { decodeMesh, designOf, placeParts } from '../src/guide/design.ts';
import { assemblyOf, type NumberedKineticPiece, type Step } from '../src/guide/order.ts';
import { segmentClosest3 } from '../src/engine/obb.ts';
import { tableHeight } from '../src/guide/pieces.ts';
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

type Counts = { placed: number; drawn: number; closeUp: number; bearing: number; joint: number; sheet: number };
const totals: Counts = { placed: 0, drawn: 0, closeUp: 0, bearing: 0, joint: 0, sheet: 0 };
const heldFaults: string[] = [];
const failures: string[] = [];
const fail = (rule: keyof Counts, message: string) => { totals[rule]++; failures.push(message); };

const cls = (shape: { attrs?: Record<string, unknown> }) => String(shape.attrs?.class ?? '').split(/\s+/);
const segDist = (a0: V3, a1: V3, b0: V3, b1: V3) =>
  segmentClosest3(a0[0], a0[1], a0[2], a1[0], a1[1], a1[2], b0[0], b0[1], b0[2], b1[0], b1[1], b1[2]).dist;
const pointLineDist = (p: V3, corners: readonly V3[]) => {
  let best = Infinity;
  for (let i = 0; i < corners.length - 1; i++) best = Math.min(best, segDist(p, p, corners[i], corners[i + 1]));
  return best;
};
/** Where a 3D point lands on a step picture: the projection the drawing records on its step-view shape (the
 *  camera's right and up axes, scale and offset), so a joint's printed place is found the same way the drawing
 *  put it there. */
function placeOnPicture(drawing: { shapes: readonly { attrs?: Record<string, unknown> }[] }, p: V3): [number, number] | undefined {
  const view = drawing.shapes.find(sh => cls(sh).includes('step-view'));
  if (!view) return undefined;
  const right = String(view.attrs?.['data-right'] ?? '').split(/\s+/).map(Number);
  const up = String(view.attrs?.['data-up'] ?? '').split(/\s+/).map(Number);
  const scale = Number(view.attrs?.['data-scale']), offX = Number(view.attrs?.['data-off-x']), offY = Number(view.attrs?.['data-off-y']);
  if (right.length !== 3 || up.length !== 3 || !right.every(Number.isFinite) || !up.every(Number.isFinite)) return undefined;
  const px = p[0] * right[0] + p[1] * right[1] + p[2] * right[2];
  const py = -(p[0] * up[0] + p[1] * up[1] + p[2] * up[2]);
  return [px * scale + offX, py * scale + offY];
}

/** Longest extent (mm) of a polyline, from the filled part-face shapes of one drawn item. */
const facesExtent = (faces: readonly { x0: number; x1: number; y0: number; y1: number }[]) =>
  Math.max(0, ...faces.flatMap(f => [f.x1 - f.x0, f.y1 - f.y0]));
/** The part-face shapes within reach of a point: the solid shapes of the item whose label anchors there. */
const itemFaces = (faces: readonly { x0: number; x1: number; y0: number; y1: number }[], at: [number, number], reach: number) =>
  faces.filter(f => at[0] >= f.x0 - reach && at[0] <= f.x1 + reach && at[1] >= f.y0 - reach && at[1] <= f.y1 + reach);

let movingCount = 0;
for (const { name } of ready) {
  const spec: Spec = JSON.parse(fs.readFileSync(`public/ready/${name}.json`, 'utf8'));
  if (!spec.kinetic) continue;
  const design = designOf(placeParts(spec, parts, meshes), parts, meshes);
  if (!design.kineticGuide?.covered) continue;
  movingCount++;
  const assembly = assemblyOf(design, parts);
  const { steps } = assembly;
  const kinetic = assembly.kineticPieces;
  const kpByNum = new Map(kinetic.map(k => [k.number, k]));
  const stepOf = new Map<number, number>();
  steps.forEach((step, index) => {
    for (const n of step.kineticPieces) stepOf.set(n, index);
    for (const n of step.highlightKineticPieces ?? []) if (!stepOf.has(n)) stepOf.set(n, index);
  });

  // 1. Every piece a line of a step names is placed in that step or before.
  steps.forEach((step, index) => {
    const lines = [...step.pieceLines, ...step.partLines];
    for (const line of lines) {
      const named = /^#(\d+)(?:-(\d+))?/.exec(line);
      const rest = named ? line.replace(/^#\d+(?:-\d+)?\s+\d+ mm\s*/, '').replace(/^\d+ mm\s+on [\d.]+ mm bit\s*/, '') : line;
      const numbers = new Set<number>();
      if (named) {
        if (named[2]) for (let n = Number(named[1]); n <= Number(named[2]); n++) numbers.add(n);
      }
      for (const m of rest.matchAll(/#(\d+)(?:-(\d+))?/g)) {
        if (m[2]) for (let n = Number(m[1]); n <= Number(m[2]); n++) numbers.add(n);
        else numbers.add(Number(m[1]));
      }
      for (const n of numbers) {
        if (named && n >= Number(named[1]) && n <= Number(named[2] ?? named[1])) continue;
        if (!kpByNum.has(n)) continue;
        const at = stepOf.get(n);
        if (at === undefined || at > index) {
          fail('placed', `${name}: step ${index + 1} "${step.title}" line "${line}" names #${n}, placed in ${at === undefined ? 'no step' : `step ${at + 1}`}`);
        }
      }
    }
  });

  // 2. The mounted light-stick close-up draws ONE seat / blade: its stick and resistor as solid highlighted shapes,
  //    each at least 6 mm long on paper, with a visible shape at the point each label points to, the + and - ends.
  const audit = guideAuditData(design, assembly, parts, 'letter');
  // Moving parts that carry a mounted light stick or resistor: at most one kind of sub-assembly may hold them all.
  const bodyIds = (design.built.kinetic?.restPose.movingBodies ?? [])
    .filter(b => (b.mountedLeds?.length ?? 0) + (b.mountedParts?.length ?? 0) > 0)
    .map(b => b.id);
  const bodyKind = (id: string) => id.replace(/-[^-]+$/, '').replace(/[-_]?\d+$/, '');
  const kindsOfSub = new Set(bodyIds.map(bodyKind));
  if (kindsOfSub.size > 1) fail('closeUp', `${name}: moving parts carry mounted lights of ${kindsOfSub.size} kinds (${[...kindsOfSub].join(', ')})`);
  const shapesOf = (index: number) => audit.stepDrawings.find(d => d.stepNumber === index + 1)?.drawing;
  steps.forEach((step: Step, index) => {
    const sample = step.mountedSample;
    // Every step that places a light stick or resistor on a moving piece must be (or carry) a close-up.
    const placesMounted = step.newParts.some(id => !design.built.parts.some(bp => bp.id === id));
    if (!sample && !placesMounted) return;
    if (!sample) {
      fail('closeUp', `${name}: step ${index + 1} "${step.title}" places mounted light sticks or resistors and has no one-seat close-up`);
      return;
    }
    const drawing = shapesOf(index);
    if (!drawing) { fail('drawn', `${name}: step ${index + 1} "${step.title}" has no picture`); return; }
    const shapes = drawing.shapes;
    // a. one seat only: the pieces of the close-up, and what kind of piece they are.
    if (sample.pieces.length > 12) {
      fail('closeUp', `${name}: step ${index + 1} "${step.title}" close-up draws ${sample.pieces.length} numbered pieces of one seat or blade (max 12)`);
    }
    const shapesInSample = new Set(sample.pieces.map(n => kpByNum.get(n)).filter((k): k is NumberedKineticPiece => Boolean(k)).map(k => k.shapeKey));
    if (shapesInSample.size > 12) {
      fail('closeUp', `${name}: step ${index + 1} "${step.title}" close-up draws ${shapesInSample.size} differently numbered piece shapes (max 12)`);
    }
    //    One seat / blade is the stick's own frame wire (the one its plus end is soldered to, #120 on the seat, #92 on the
    //    blade) together with the wires named after that body (seat-1-…, blade-1-…). No ring, and no wire of another
    //    body (the wheel, the mast, the blade's outline and spar) unless it is the stick's own frame wire.
    const stick = sample.items.find(it => it.type.startsWith('led-filament-'));
    const seatName = stick ? stick.id.replace(/^blade_led_?/, 'blade-').replace(/^seat_led_?/, 'seat-') : '';
    for (const n of sample.pieces) {
      const kp = kpByNum.get(n);
      if (!kp || kp.kind === 'ring' || kp.kind === 'wound-eye') {
        fail('closeUp', `${name}: step ${index + 1} "${step.title}" close-up holds a ring (#${n} ${kp?.name.trim()}), not one seat`);
        continue;
      }
      // The stick's plus end is soldered to its own frame wire; the other end leads to the blade's wires (both are
      // named after that body). The resistor's leads reach the blade's outline and spar: those stay out.
      const frameWire = stick?.ends.find(e => e.plus)?.piece;
      const own = kp.sourceId.startsWith(`${seatName}-`) || kp.sourceId.includes(`-${seatName}-`) || n === frameWire;
      if (!own) fail('closeUp', `${name}: step ${index + 1} "${step.title}" close-up holds #${n} ${kp.name.trim()} of another part (${kp.sourceId}), not the one seat`);
    }
    // b. the stick and its resistor, each drawn solid at least 6 mm long on paper, with its label at the shape.
    const faces = shapes.filter(sh => cls(sh).includes('part-face'));
    if (faces.length === 0) fail('drawn', `${name}: step ${index + 1} "${step.title}" draws no solid part shapes for the light stick and resistor`);
    for (const item of sample.items) {
      const label = drawing.labelBoxes.find(lb => lb.text.trim() === item.name.trim());
      if (!label) { fail('drawn', `${name}: step ${index + 1} "${step.title}" has no label for ${item.name}`); continue; }
      const anchor: [number, number] = [label.anchorX, label.anchorY];
      const mine = itemFaces(faces, anchor, 0.3);
      const nearWire = shapes.some(sh => cls(sh).includes('new-wire') && sh.attrs?.points && pointPolylineNear(anchor, String(sh.attrs.points), 0.5));
      if (mine.length === 0 && !nearWire) {
        fail('drawn', `${name}: step ${index + 1} "${step.title}" label "${label.text}" at (${label.anchorX.toFixed(1)}, ${label.anchorY.toFixed(1)}) points at no drawn shape`);
      }
      const length = facesExtent(mine);
      if (length < 6) {
        fail('closeUp', `${name}: step ${index + 1} "${step.title}" draws ${item.name} ${length.toFixed(1)} mm long on paper (must be at least 6 mm, a close-up of one seat)`);
      }
    }
    // Whole-picture scale of the stick and resistor: the longest filled face of the close-up (the picture is framed
    // on the one seat, so its solid parts span the frame).
    const allFaces = faces.filter(sh => !sh.attrs?.fill || String(sh.attrs.fill) !== '#fff');
    if (allFaces.length > 0 && facesExtent(allFaces) < 6) {
      fail('closeUp', `${name}: step ${index + 1} "${step.title}" close-up is whole-wheel small: its longest solid part is ${facesExtent(allFaces).toFixed(1)} mm on paper`);
    }
    // c. + and - ends marked at the stick's ends
    if (stick) {
      const marks = shapes.filter(sh => cls(sh).includes('polarity-mark'));
      const plusLabels = drawing.labelBoxes.filter(lb => /^\+$|\(\+\)/.test(lb.text.trim())).length;
      if (marks.length < 2 && plusLabels < 2) {
        fail('drawn', `${name}: step ${index + 1} "${step.title}" draws no + and - marks for the light stick`);
      }
    }
    // d. every piece number of the seat labelled, and "N the same" for the other seats.
    const labels = drawing.labelBoxes.map(lb => lb.text.trim());
    for (const n of sample.pieces) {
      if (!labels.includes(`#${n}`)) fail('drawn', `${name}: step ${index + 1} "${step.title}" close-up does not label its piece #${n}`);
    }
    if (sample.same > 1 && !labels.includes(`${sample.same} the same`)) {
      fail('drawn', `${name}: step ${index + 1} "${step.title}" close-up does not say "${sample.same} the same"`);
    }
  });

  // 3. A stationary bearing ring comes before what turns in it: any piece that reaches the ring or its bore
  //    (its centre line comes within the ring's radius of the ring centre, and it is not flat in the ring's own
  //    plane): the deck ring, the hub collar, the race ring, the guide ring, the spire posts. Pliers go in first.
  const panelKey = new Map<number, string>();
  steps.forEach((step, index) => {
    if (step.kind !== 'panel') return;
    for (const n of step.kineticPieces) panelKey.set(n, `${index}:${step.panel?.id ?? ''}`);
  });
  const rings = kinetic.filter(k => k.kind === 'ring' && /stationary/i.test(k.name));
  for (const ring of rings) {
    if (!ring.ringCenter || ring.ringRadiusMm === undefined) continue;
    const ringStep = stepOf.get(ring.number);
    if (ringStep === undefined) continue;
    for (const kp of kinetic) {
      if (kp.number === ring.number) continue;
      const at = stepOf.get(kp.number);
      if (at === undefined || at >= ringStep) continue;
      // What turns in or rides on the bearing comes in after it. A ring wound in the same flat panel as the
      // bearing, or lying in the bearing's own plane, is soldered with it, not fitted before it.
      if (flatWithRing(ring, kp) || panelKey.get(kp.number) !== undefined && panelKey.get(kp.number) === panelKey.get(ring.number)) continue;
      if (pointLineDist(ring.ringCenter, kp.corners) <= ring.ringRadiusMm + kp.wireDiameterMm) {
        fail('bearing', `${name}: ${kp.name.trim()} #${kp.number} (step ${at + 1}) comes before stationary ${ring.name.trim()} #${ring.number} (step ${ringStep + 1})`);
      }
    }
  }

  // 4. A fitted piece (a loose kinetic piece placed by its own step, not in a flat panel) shows at least one
  //    drawn dot at the projected place of a real joint of that piece; every drawn dot is a real joint of a piece
  //    of the step. Checked in 3D: the dot's place on paper is compared with where the piece's joint projects.
  steps.forEach((step, index) => {
    if (step.kind === "panel" || step.kind === "bearing" || step.kind === "motor" || step.mountedSample) return;
    const fitted = step.kineticPieces.filter(n => !(step.highlightKineticPieces ?? []).includes(n));
    if (fitted.length === 0) return;
    const drawing = audit.stepDrawings.find(d => d.stepNumber === index + 1)?.drawing;
    if (!drawing) return;
    // A repeat step ("make 2" panels alike) draws the joints of ONE panel: its own pieces' joints only.
    const rep = step.panel && (step.panelCount ?? 1) > 1 ? new Set(step.panel.pieceNumbers) : undefined;
    // The step's joint dots: the drawn black joint circles (the step-joint-dot circles and the centre of a drawn
    // LED); the joint marks drawn inside flat-material cells have no circle at all.
    const dots = drawing.shapes.filter(sh => cls(sh).includes('step-joint-dot'))
      .map(sh => { const cx = Number(sh.attrs?.cx ?? 0), cy = Number(sh.attrs?.cy ?? 0), r = Number(sh.attrs?.r ?? 0); return { x0: cx - r, x1: cx + r, y0: cy - r, y1: cy + r }; })
      .filter(d => d.x1 > d.x0 && (drawing.dotRects as readonly { x0: number; x1: number; y0: number; y1: number }[]).some(r => Math.abs((r.x0 + r.x1) / 2 - (d.x0 + d.x1) / 2) < 0.05 && Math.abs((r.y0 + r.y1) / 2 - (d.y0 + d.y1) / 2) < 0.05));
    const stepPieces = [...new Set([...step.kineticPieces, ...(step.highlightKineticPieces ?? [])])].filter(n => !rep || rep.has(n))
      .map(n => kpByNum.get(n)).filter((kp): kp is NumberedKineticPiece => Boolean(kp));
    // The step's real joints in 3D: its joint points that lie on a piece of the step (on its wire, or at a real joint
    // of the piece: a slip eye's joint lies at the pin corner of the arm, on the arm's end).
    // The static wires the step places (the loose frames and the support legs under parts): their joints are
    // real joints of the step too.
    const staticPieces = (step.pieces ?? []).map(n => assembly.pieces.find(p => p.number === n)).filter((p): p is NonNullable<typeof p> => Boolean(p));
    const onStepPiece = (j: V3) => stepPieces.some(kp => pointLineDist(j, kp.corners) <= Math.max(1.0, kp.wireDiameterMm / 2 + 0.6) || kp.joints.some(wj => Math.hypot(wj[0] - j[0], wj[1] - j[1], wj[2] - j[2]) <= 1.0))
      || staticPieces.some(p => pointLineDist(j, p.corners) <= (p.radius ?? 1) + 0.6);
    // The step's joints drawn: the dots are the step's joints that lie on a piece of the step (in the order the
    // drawing puts them down, at most 28). Every drawn dot must sit where one of those real joints projects.
    const drawnJoints = (rep ? step.panel!.flatJoints : step.joints).filter(onStepPiece);
    const dotCentres = dots.map(d => [(d.x0 + d.x1) / 2, (d.y0 + d.y1) / 2] as [number, number]);
    const dotJoint = new Map<number, V3>();
    dotCentres.forEach((c, k) => {
      const on = drawnJoints.find(j => {
        const p = placeOnPicture(drawing, j);
        return p !== undefined && Math.hypot(p[0] - c[0], p[1] - c[1]) <= 0.35;
      });
      if (!on) fail('joint', `${name}: step ${index + 1} "${step.title}" draws a dot at (${c[0].toFixed(1)}, ${c[1].toFixed(1)}) that is no real joint of the step`);
      else dotJoint.set(k, on);
    });
    // Every dot drawn is a real joint of the step: the step's own joints in 3D (never a joint made elsewhere).
    for (const n of fitted) {
      const kp = kpByNum.get(n);
      if (!kp) continue;
      // A real joint of this piece: one of its own 3D joint points (or a point on its wire that the design solders:
      // the step's joint lying on this piece).
      // A real joint of this piece: a dot at one of its own 3D joint points, or a dot on its wire (within the wire's
      // thickness): the dot is a declared joint of the design (its own or its partner's, e.g. the pin corner of the arm).
      const own = [...dotJoint.values()].some(j => kp.joints.some(wj => Math.hypot(wj[0] - j[0], wj[1] - j[1], wj[2] - j[2]) <= 1.0)
        || pointLineDist(j, kp.corners) <= Math.max(0.6, kp.wireDiameterMm / 2 + 0.6));
      if (!own) {
        fail('joint', `${name}: step ${index + 1} "${step.title}" fits #${n} (${kp.name.trim()}) and shows no dot at one of its own ${kp.joints.length} real joints`);
      }
    }
  });
}

function pointSeg2(p: readonly number[], a: readonly number[], b: readonly number[]): number {
  const ab = [b[0] - a[0], b[1] - a[1]];
  const len2 = ab[0] * ab[0] + ab[1] * ab[1];
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / len2)) : 0;
  return Math.hypot(a[0] + ab[0] * t - p[0], a[1] + ab[1] * t - p[1]);
}
function pointPolylineNear(p: [number, number], points: string, tol: number): boolean {
  const pts = points.trim().split(/\s+/).map(q => q.split(',').map(Number));
  for (let i = 1; i < pts.length; i++) if (pointSeg2(p, pts[i - 1], pts[i]) <= tol) return true;
  return pts.length === 1 ? Math.hypot(pts[0][0] - p[0], pts[0][1] - p[1]) <= tol : false;
}
/** True when all corners of the piece lie in the ring's plane (within a wire diameter of it). */
function flatWithRing(ring: NumberedKineticPiece, kp: NumberedKineticPiece): boolean {
  const c = ring.ringCenter!;
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < ring.corners.length - 1; i++) {
    const a = [ring.corners[i][0] - c[0], ring.corners[i][1] - c[1], ring.corners[i][2] - c[2]];
    const b = [ring.corners[i + 1][0] - c[0], ring.corners[i + 1][1] - c[1], ring.corners[i + 1][2] - c[2]];
    nx += a[1] * b[2] - a[2] * b[1]; ny += a[2] * b[0] - a[0] * b[2]; nz += a[0] * b[1] - a[1] * b[0];
  }
  const len = Math.hypot(nx, ny, nz) || 1;
  const off = (p: V3) => Math.abs((p[0] - c[0]) * nx + (p[1] - c[1]) * ny + (p[2] - c[2]) * nz) / len;
  return kp.corners.every(p => off(p) <= kp.wireDiameterMm);
}
// A. What holds each ring that turns or hangs: a ring, hub or collar (and a closed loop bent from wire) must be
//    soldered to a piece in its own step or an earlier one, or stand on the table. A ring that hangs on nothing in
//    the step that fits it (not in the joint dot, not named on a piece line) is reported as a design fault.
{
  for (const { name } of ready) {
    const spec: Spec = JSON.parse(fs.readFileSync(`public/ready/${name}.json`, 'utf8'));
    if (!spec.kinetic) continue;
    const design = designOf(placeParts(spec, parts, meshes), parts, meshes);
    if (!design.kineticGuide?.covered) continue;
    const assembly = assemblyOf(design, parts);
    const { steps } = assembly;
    const tableZ = tableHeight(design.built);
    const byNum = new Map(assembly.kineticPieces.map(k => [k.number, k]));
    const stepOf = new Map<number, number>();
    steps.forEach((st, i) => { for (const n of st.kineticPieces) stepOf.set(n, i); });
    for (const loop of assembly.kineticPieces) {
      const closedLoop = loop.kind === 'ring' || loop.kind === 'wound-eye' ||
        (loop.kind === 'bent' && loop.corners.length > 3 && Math.hypot(loop.corners[0][0] - loop.corners[loop.corners.length - 1][0], loop.corners[0][1] - loop.corners[loop.corners.length - 1][1], loop.corners[0][2] - loop.corners[loop.corners.length - 1][2]) < 1.5);
      if (!closedLoop) continue;
      const at = stepOf.get(loop.number);
      if (at === undefined) continue;
      const step = steps[at];
      if (step.kind === 'panel') continue; // soldered flat on its paper drawing with its own panel
      if (loop.corners.some(c => c[2] <= tableZ + 0.6) && step.kind !== 'bearing') continue;
      // What it is soldered to: a piece placed before or in this step that it touches (or that threads through it).
      const others = assembly.kineticPieces.filter(o => o.number !== loop.number && (stepOf.get(o.number) ?? Infinity) <= at);
      const heldBy = others.find(o => {
        const tol = Math.max(0.9, (loop.wireDiameterMm + o.wireDiameterMm) * 0.72);
        for (let i = 0; i < loop.corners.length - 1; i++) for (let j = 0; j < o.corners.length - 1; j++) {
          const c = segmentClosest3(loop.corners[i][0], loop.corners[i][1], loop.corners[i][2], loop.corners[i + 1][0], loop.corners[i + 1][1], loop.corners[i + 1][2], o.corners[j][0], o.corners[j][1], o.corners[j][2], o.corners[j + 1][0], o.corners[j + 1][1], o.corners[j + 1][2]);
          if (c.dist <= tol) return true;
        }
        // A wire threaded through the loop's hole (the ring's centre lies on the wire).
        if (loop.ringCenter && loop.ringRadiusMm !== undefined) {
          for (let j = 0; j < o.corners.length - 1; j++) if (pointLineDist(loop.ringCenter, [o.corners[j], o.corners[j + 1]]) <= loop.ringRadiusMm - o.wireDiameterMm * 0.5) return true;
        }
        return false;
      });
      if (!heldBy) {
        heldFaults.push(`${name}: step ${at + 1} "${step.title}" fits #${loop.number} (${loop.name.trim()}) with nothing holding it (design fault)`);
      }
    }
  }
}
// B. A tiled real-size layout gives every sheet at least a tenth of the drawing (its wires): no sheet holds a sliver.
{
  for (const { name } of ready) {
    const spec: Spec = JSON.parse(fs.readFileSync(`public/ready/${name}.json`, 'utf8'));
    if (!spec.kinetic) continue;
    const design = designOf(placeParts(spec, parts, meshes), parts, meshes);
    if (!design.kineticGuide?.covered) continue;
    const assembly = assemblyOf(design, parts);
    const draft = draftingDrawingArea('letter');
    const realArea = { width: draft.width - 2, height: Math.max(40, draft.height - 2) };
    const layout = realSizeLayoutDrawing(spec, design.built, assembly.pieces, assembly.legConnections, meshes, realArea, assembly.kineticPieces);
    const tiles = layout.computeTiles(realArea);
    const wires = layout.wireRects;
    if (tiles.length <= 1 || wires.length === 0) continue;
    const x0 = Math.min(...wires.map(r => r.x0)), x1 = Math.max(...wires.map(r => r.x1));
    const y0 = Math.min(...wires.map(r => r.y0)), y1 = Math.max(...wires.map(r => r.y1));
    for (const t of tiles) {
      const sx = Math.max(0, Math.min(t.x1, x1) - Math.max(t.x0, x0));
      const sy = Math.max(0, Math.min(t.y1, y1) - Math.max(t.y0, y0));
      const share = (sx * sy) / ((x1 - x0) * (y1 - y0));
      if (share < 0.1) fail('sheet', `${name}: real-size layout sheet ${t.index + 1} of ${tiles.length} holds ${(share * 100).toFixed(1)}% of the drawing (under a tenth)`);
    }
  }
}
const keys: (keyof Counts)[] = ['placed', 'drawn', 'closeUp', 'bearing', 'joint', 'sheet'];
console.log(`guide-build: ${movingCount} moving guides`);
console.log(`failures: ${keys.map(k => `${k} ${totals[k]}`).join(', ')}; total ${failures.length}`);
for (const f of failures) console.log('  ' + f);
console.log(`guide-build: rings and loops held: ${heldFaults.length} fault(s)`);
for (const h of heldFaults) console.log('  ' + h);
assert.equal(failures.length, 0, `guide-build: ${failures.length} failure(s)`);
assert.equal(heldFaults.length, 0, `guide-build: ${heldFaults.length} ring(s) and loop(s) held by nothing`);
