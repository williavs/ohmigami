// All guide drawings in printed millimetres (zero DOM dependency, works in both Node tests and browser):
// full-sculpture cover & three-side views, step pictures with motion arrows & square metal block,
// unit parts-on-a-mat drawings, 1:1 flat panel drawings, single-piece bend templates,
// real-size layout sheet (smart 90 deg rotation), enlarged labelled map, and chip/LED diagrams.
import { dot, sub } from '../checks/beams.ts';
import { rotPt } from '../engine/math.ts';
import { makePartObb, type PartObb } from '../engine/obb.ts';
import type { KineticGuideModel, MotionArrow } from '../kinetic/index.ts';
import type { Built, PartMesh, Parts, Spec, V3 } from '../types.ts';
import { tangentLength, type Section } from './bends.ts';
import { tightJointIronApproach, type LegConnection } from './build-rules.ts';
import { Drawing, type Area, type Point } from './canvas.ts';
import {
  drawDraftingRing,
  drawDraftingSolderJoint,
  drawDraftingTapeTab,
  drawDraftingWire,
  drawLinearDimension,
  drawOverallDimensions,
} from './drafting.ts';
import {
  measureTextBox,
  MIN_FONT_MM,
  placeNearbyLabels,
  placePerimeterLabels,
  solveLabelPlacement,
  type LabelRequest,
  type Rect,
} from './labels.ts';
import { restsOnSheet, supportedPartOf, type NumberedKineticPiece, type Step } from './order.ts';
import { ledTintForLabel, projectedPartIllustration, type PartTone } from './outlines.ts';
import type { FlatPanel } from './panels.ts';
import { pinPoint, tableHeight, type Piece } from './pieces.ts';
import { cross, distanceBetween, plus, times, unit } from './vector.ts';
import { plainPinName, shortPartName } from './words.ts';
import type { WireColour } from '../wire-colour.ts';

const FONT_MM = MIN_FONT_MM;           // 3.0 mm = 8.5 pt
const TITLE_FONT_MM = 3.4;             // 9.6 pt
export const LOOKS: Record<WireColour, string> = { red: 'pwr', black: 'gnd', brass: 'signal', orange: 'signal', 'red brass': 'pwr-brass', 'black brass': 'gnd-brass' };

const towards = (from: Point, to: Point): Point => {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
  return [(to[0] - from[0]) / length, (to[1] - from[1]) / length];
};
const step2 = (from: Point, direction: Point, distance: number): Point => [
  from[0] + direction[0] * distance,
  from[1] + direction[1] * distance,
];

/** 7, or 7a, 7b, 7c for a piece that takes several flat drawings. */
export const partName = (piece: Piece, section: number) =>
  `${piece.number}${piece.flat ? '' : String.fromCharCode(97 + section)}`;

/* -------------------------------------------------------------------------- */
/* 1. Real-size bending templates (1:1 mm) — circuit & single kinetic pieces  */
/* -------------------------------------------------------------------------- */

function flatten({ corners, normal }: Section, page: Area): { place: (point: V3) => Point } {
  const right = unit(sub(corners[1], corners[0]));
  const up = cross(normal, right);
  const straight = (point: V3): Point => {
    const from = sub(point, corners[0]);
    return [dot(from, right), -dot(from, up)];
  };
  const spots = corners.map(straight);
  const span = (axis: 0 | 1) => Math.max(...spots.map(s => s[axis])) - Math.min(...spots.map(s => s[axis]));
  const turned = span(0) > page.width - 40 && span(0) > span(1);
  return {
    place: turned
      ? point => { const [x, y] = straight(point); return [-y, x]; }
      : straight,
  };
}

function roundedPath(spots: Point[], angles: number[], radius: number): string {
  const bends = angles.map((angle, index) => {
    const [before, corner, after] = spots.slice(index, index + 3);
    const tangent = tangentLength(angle, radius);
    const into = towards(before, corner);
    const out = towards(corner, after);
    const clockwise = into[0] * out[1] - into[1] * out[0] > 0 ? 1 : 0;
    const p1 = step2(corner, into, -tangent);
    const p2 = step2(corner, out, tangent);
    return `L ${p1[0].toFixed(2)} ${p1[1].toFixed(2)} A ${radius.toFixed(2)} ${radius.toFixed(2)} 0 0 ${clockwise} ${p2[0].toFixed(2)} ${p2[1].toFixed(2)}`;
  });
  const end = spots[spots.length - 1];
  return `M ${spots[0][0].toFixed(2)} ${spots[0][1].toFixed(2)} ${bends.join(' ')} L ${end[0].toFixed(2)} ${end[1].toFixed(2)}`;
}

/** Real-size (1:1 mm) CAD drafting template for one flat section of a circuit piece. */
export function sectionDrawing(
  piece: Piece,
  index: number,
  page: Area,
  spec?: Spec,
  parts?: Parts,
  makeCount = 1,
): Drawing {
  const section = piece.sections[index];
  const drawing = new Drawing();
  const { place } = flatten(section, page);
  const spots = section.corners.map(place);
  const isFirst = index === 0;
  const isLast = index === piece.sections.length - 1;
  const bends = piece.bends.slice(section.firstBend, section.firstBend + spots.length - 2);
  const insideR = Math.max(0.25, piece.radius - piece.diameter * 0.5);

  const centre = drawDraftingWire(drawing, spots, bends.map(b => b.angle), piece.radius, piece.diameter, piece.closed);
  drawDraftingSolderJoint(drawing, spots[0]);
  if (!piece.closed) drawDraftingSolderJoint(drawing, spots[spots.length - 1]);

  // Light hatched tape tab on straight runs >= 18 mm
  for (let i = 1; i < spots.length; i++) {
    const a = spots[i - 1], b = spots[i];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len >= 18) drawDraftingTapeTab(drawing, [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5], [b[0] - a[0], b[1] - a[1]], piece.diameter);
  }

  // 1. Place CAD dimensions FIRST (so extension lines never cut through callout labels)
  const draftWireObs = [...drawing.wireRects, ...drawing.dotRects];
  const occupied: Rect[] = [];
  const geomBox: Rect = {
    x0: Math.min(...centre.map(p => p[0])) - piece.diameter * 0.5,
    y0: Math.min(...centre.map(p => p[1])) - piece.diameter * 0.5,
    x1: Math.max(...centre.map(p => p[0])) + piece.diameter * 0.5,
    y1: Math.max(...centre.map(p => p[1])) + piece.diameter * 0.5,
  };
  const cx = (geomBox.x0 + geomBox.x1) * 0.5;
  const cy = (geomBox.y0 + geomBox.y1) * 0.5;
  let maxHorizSeg = 0;
  let maxVertSeg = 0;
  for (let i = 1; i < spots.length; i++) {
    const a = spots[i - 1], b = spots[i];
    const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (segLen < 6) continue;
    const smx = (a[0] + b[0]) * 0.5, smy = (a[1] + b[1]) * 0.5;
    const u = towards(a, b);
    const leftN: Point = [-u[1], u[0]];
    const side = (smx - cx) * leftN[0] + (smy - cy) * leftN[1] >= 0 ? 1 : -1;
    if (drawLinearDimension(drawing, a, b, side * 6.0, 'segment', occupied, draftWireObs)) {
      if (Math.abs(u[0]) > 0.96 && segLen > maxHorizSeg) maxHorizSeg = segLen;
      if (Math.abs(u[1]) > 0.96 && segLen > maxVertSeg) maxVertSeg = segLen;
    }
  }
  const boxW = geomBox.x1 - geomBox.x0;
  const boxH = geomBox.y1 - geomBox.y0;
  drawOverallDimensions(drawing, geomBox, occupied, draftWireObs, {
    skipWidth: maxHorizSeg > 0 && Math.abs(boxW - maxHorizSeg) <= piece.diameter + 1.2,
    skipHeight: maxVertSeg > 0 && Math.abs(boxH - maxVertSeg) <= piece.diameter + 1.2,
  });

  // 2. Place callouts, bend angles, and bend radius cleanly clear of ALL wires, dots, and dimension lines
  const labelReqs: LabelRequest[] = [];
  const labelLooks = new Map<string, string>();
  const makeTag = makeCount > 1 ? `, make ${makeCount}` : '';

  const shortEnd = (end: 'A' | 'B'): string => {
    const j = piece.joints.find(jt => jt.end === end);
    if (!j) return end;
    if (j.foot) return `${end} foot`;
    if (j.pins.length && spec && parts) {
      const p = j.pins[0];
      const sp = spec.parts.find(x => x.id === p.part);
      const pName = shortPartName(spec, p.part, parts);
      const pinW = sp ? plainPinName(sp, p.pin, true) : p.pin;
      return sp?.type === 'resistor' || sp?.type.startsWith('kc-r-') ? `${end} ${pName}` : `${end} ${pName} ${pinW}`;
    }
    if (j.pieces.length) return `${end} to #${j.pieces[0]}`;
    return end;
  };

  // Piece number with thin leader (never on wire)
  const midPt: Point = spots.length >= 2
    ? [(spots[0][0] + spots[1][0]) * 0.5, (spots[0][1] + spots[1][1]) * 0.5]
    : spots[0];
  labelReqs.push({
    id: 'piece-id',
    text: `#${partName(piece, index)}${makeTag}`,
    anchor: midPt,
    preferred: [midPt[0], midPt[1] - 7.5],
    fontSizeMm: FONT_MM,
  });
  labelLooks.set('piece-id', 'draft-piece-num');

  if (piece.closed) {
    const out = towards([0, 0], [-(spots[1][1] - spots[0][1]), spots[1][0] - spots[0][0]]);
    labelReqs.push({ id: 'close', text: 'A & B meet', anchor: spots[0], preferred: step2(spots[0], out, 6.5) });
    labelLooks.set('close', 'draft-label');
  } else {
    const outA = towards(spots[1], spots[0]);
    const outB = towards(spots[spots.length - 2], spots[spots.length - 1]);
    const textA = isFirst ? shortEnd('A') : `from ${partName(piece, index - 1)}`;
    const textB = isLast ? shortEnd('B') : `to ${partName(piece, index + 1)}`;
    labelReqs.push({ id: 'endA', text: textA, anchor: spots[0], preferred: step2(spots[0], outA, 7) });
    labelLooks.set('endA', isFirst ? 'draft-label' : 'onward');
    labelReqs.push({ id: 'endB', text: textB, anchor: spots[spots.length - 1], preferred: step2(spots[spots.length - 1], outB, 7) });
    labelLooks.set('endB', isLast ? 'draft-label' : 'onward');
  }

  bends.forEach((bend, bIdx) => {
    const [before, corner, after] = spots.slice(bIdx, bIdx + 3);
    const into = towards(before, corner);
    const out = towards(corner, after);
    const outside = towards([0, 0], [into[0] - out[0], into[1] - out[1]]);
    const id = `b${bIdx}`;
    const degText = `${Math.round(bend.angle)}°`;
    labelReqs.push({
      id,
      text: `${section.firstBend + bIdx + 1}: ${degText}`,
      anchor: corner,
      preferred: step2(corner, outside, 7.0),
    });
    labelLooks.set(id, 'draft-angle');
    drawing.addDimension({ kind: 'angle', text: degText, geometryValue: Number(bend.angle.toFixed(2)), unit: 'deg' });
  });

  for (const joint of piece.joints.filter(j => !j.end)) {
    const seg = section.corners.slice(1).findIndex(
      (corner, at) =>
        distanceBetween(section.corners[at], joint.point) +
          distanceBetween(joint.point, corner) -
          distanceBetween(section.corners[at], corner) < 0.02,
    );
    if (seg < 0) continue;
    const spot = place(joint.point);
    drawDraftingSolderJoint(drawing, spot);
    const id = `j${joint.distance.toFixed(1)}`;
    const jText = joint.pieces.length ? `#${joint.pieces.join(',#')}` : 'joint';
    labelReqs.push({ id, text: jText, anchor: spot, preferred: [spot[0], spot[1] - 6.5] });
    labelLooks.set(id, 'joint-name');
  }

  const allDraftObs = [...drawing.wireRects, ...drawing.wireOutlineRects, ...drawing.dotRects, ...drawing.dimLineRects];
  const placed = placeNearbyLabels(labelReqs, undefined, [...drawing.labelBoxes], 2.15, allDraftObs, true);
  for (const lb of placed) drawing.placedLabel(lb, labelLooks.get(lb.id) ?? 'draft-label');

  if (bends.length > 0) {
    const rText = `R ${insideR.toFixed(1)}`;
    const rLabels = placeNearbyLabels(
      [{ id: 'bend-r', text: rText, anchor: [geomBox.x0, geomBox.y0 - 3], preferred: [geomBox.x0 + 6, geomBox.y0 - 6.5] }],
      undefined,
      [...drawing.labelBoxes],
      2.15,
      allDraftObs,
      false,
    );
    for (const lb of rLabels) drawing.placedLabel(lb, 'draft-note');
    drawing.addDimension({ kind: 'radius', text: `${insideR.toFixed(1)} mm`, geometryValue: Number(insideR.toFixed(3)), unit: 'mm' });
  }
  return drawing;
}

/** Real-size (1:1 mm) CAD drafting template for ONE standalone non-panel kinetic wire piece. */
export function kineticPieceTemplateDrawing(
  piece: NumberedKineticPiece,
  page: Area,
  count = 1,
): Drawing {
  const drawing = new Drawing();
  const labelReqs: LabelRequest[] = [];
  const labelLooks = new Map<string, string>();
  const makeTag = count > 1 ? `, make ${count}` : '';

  if (piece.kind === 'ring' || piece.kind === 'wound-eye') {
    const r = Math.max(1.2, piece.ringRadiusMm ?? 4);
    const centreDia = r * 2;
    drawDraftingRing(drawing, [0, 0], r, piece.wireDiameterMm);
    drawDraftingSolderJoint(drawing, [r, 0]);
    const ringObs = [...drawing.wireRects, ...drawing.dotRects];
    const occupied: Rect[] = [];
    const outerR = r + piece.wireDiameterMm * 0.5;
    drawLinearDimension(drawing, [-r, -outerR], [r, -outerR], -6.5, 'overall-w', occupied, ringObs);
    const note = piece.kind === 'wound-eye'
      ? `#${piece.number}: 2 turns on ${(piece.mandrelDiaMm ?? centreDia).toFixed(1)} mm bit${makeTag}`
      : `#${piece.number}: Ø ${centreDia.toFixed(1)} mm ring${makeTag}`;
    labelReqs.push({ id: 'ring-lbl', text: note, anchor: [r, 0], preferred: [r + 16, r + 5] });
    labelLooks.set('ring-lbl', 'draft-piece-num');
    const allRingObs = [...ringObs, ...drawing.wireOutlineRects, ...drawing.dimLineRects];
    const placed = placeNearbyLabels(labelReqs, undefined, [...drawing.labelBoxes], 2.15, allRingObs, true);
    for (const lb of placed) drawing.placedLabel(lb, labelLooks.get(lb.id) ?? 'draft-piece-num');
    drawing.addDimension({ kind: 'diameter', text: `Ø ${centreDia.toFixed(1)} mm`, geometryValue: Number(centreDia.toFixed(3)), unit: 'mm' });
    return drawing;
  }

  const normal: V3 = piece.pose?.normal ?? [0, 0, 1];
  const { place } = flatten({ corners: piece.corners, normal, firstBend: 0 }, page);
  const spots = piece.corners.map(place);
  const r = piece.radiusMm ?? (1.0 + piece.wireDiameterMm * 0.5);
  const insideR = Math.max(0.25, r - piece.wireDiameterMm * 0.5);

  if (piece.kind === 'curved') {
    const centre = drawDraftingWire(drawing, spots, [], 0, piece.wireDiameterMm, piece.closed);
    drawDraftingSolderJoint(drawing, spots[0]);
    if (!piece.closed) drawDraftingSolderJoint(drawing, spots[spots.length - 1]);
    const curvObs = [...drawing.wireRects, ...drawing.dotRects];
    const occupied: Rect[] = [];
    const geomBox: Rect = {
      x0: Math.min(...centre.map(p => p[0])) - piece.wireDiameterMm * 0.5,
      y0: Math.min(...centre.map(p => p[1])) - piece.wireDiameterMm * 0.5,
      x1: Math.max(...centre.map(p => p[0])) + piece.wireDiameterMm * 0.5,
      y1: Math.max(...centre.map(p => p[1])) + piece.wireDiameterMm * 0.5,
    };
    drawOverallDimensions(drawing, geomBox, occupied, curvObs);
    const mid = spots[Math.floor(spots.length / 2)];
    const note = `#${piece.number}: roll 1:1 curve${makeTag}`;
    labelReqs.push({ id: 'curv-lbl', text: note, anchor: mid, preferred: [mid[0], geomBox.y0 - 8] });
    labelLooks.set('curv-lbl', 'draft-piece-num');
    const allCurvObs = [...curvObs, ...drawing.wireOutlineRects, ...drawing.dimLineRects];
    const placed = placeNearbyLabels(labelReqs, undefined, [...drawing.labelBoxes], 2.15, allCurvObs, true);
    for (const lb of placed) drawing.placedLabel(lb, labelLooks.get(lb.id) ?? 'draft-piece-num');
    return drawing;
  }

  const centre = drawDraftingWire(drawing, spots, piece.bends.map(b => b.angle), r, piece.wireDiameterMm, piece.closed);
  drawDraftingSolderJoint(drawing, spots[0]);
  if (!piece.closed) drawDraftingSolderJoint(drawing, spots[spots.length - 1]);
  for (let i = 1; i < spots.length; i++) {
    const a = spots[i - 1], b = spots[i];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) >= 18) {
      drawDraftingTapeTab(drawing, [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5], [b[0] - a[0], b[1] - a[1]], piece.wireDiameterMm);
    }
  }

  // 1. CAD dimensions FIRST so extension lines never cut across labels
  const kWireObs = [...drawing.wireRects, ...drawing.dotRects];
  const occupied: Rect[] = [];
  const geomBox: Rect = {
    x0: Math.min(...centre.map(p => p[0])) - piece.wireDiameterMm * 0.5,
    y0: Math.min(...centre.map(p => p[1])) - piece.wireDiameterMm * 0.5,
    x1: Math.max(...centre.map(p => p[0])) + piece.wireDiameterMm * 0.5,
    y1: Math.max(...centre.map(p => p[1])) + piece.wireDiameterMm * 0.5,
  };
  const cx = (geomBox.x0 + geomBox.x1) * 0.5;
  const cy = (geomBox.y0 + geomBox.y1) * 0.5;
  let maxHorizSeg = 0;
  let maxVertSeg = 0;
  for (let i = 1; i < spots.length; i++) {
    const a = spots[i - 1], b = spots[i];
    const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (segLen < 6) continue;
    const smx = (a[0] + b[0]) * 0.5, smy = (a[1] + b[1]) * 0.5;
    const u = towards(a, b);
    const leftN: Point = [-u[1], u[0]];
    const side = (smx - cx) * leftN[0] + (smy - cy) * leftN[1] >= 0 ? 1 : -1;
    if (drawLinearDimension(drawing, a, b, side * 6.0, 'segment', occupied, kWireObs)) {
      if (Math.abs(u[0]) > 0.96 && segLen > maxHorizSeg) maxHorizSeg = segLen;
      if (Math.abs(u[1]) > 0.96 && segLen > maxVertSeg) maxVertSeg = segLen;
    }
  }
  const boxW = geomBox.x1 - geomBox.x0;
  const boxH = geomBox.y1 - geomBox.y0;
  drawOverallDimensions(drawing, geomBox, occupied, kWireObs, {
    skipWidth: maxHorizSeg > 0 && Math.abs(boxW - maxHorizSeg) <= piece.wireDiameterMm + 1.2,
    skipHeight: maxVertSeg > 0 && Math.abs(boxH - maxVertSeg) <= piece.wireDiameterMm + 1.2,
  });

  // 2. Callouts & bend angles SECOND, strictly clear of wires, dots, and dimension lines
  const outA = towards(spots[1], spots[0]);
  const outB = towards(spots[spots.length - 2], spots[spots.length - 1]);
  labelReqs.push({ id: 'endA', text: `#${piece.number} A${makeTag}`, anchor: spots[0], preferred: step2(spots[0], outA, 7.0) });
  labelLooks.set('endA', 'draft-piece-num');
  if (!piece.closed) {
    labelReqs.push({ id: 'endB', text: 'B', anchor: spots[spots.length - 1], preferred: step2(spots[spots.length - 1], outB, 7.0) });
    labelLooks.set('endB', 'draft-label');
  }
  piece.bends.forEach((bend, bIdx) => {
    const [before, corner, after] = spots.slice(bIdx, bIdx + 3);
    const into = towards(before, corner);
    const out = towards(corner, after);
    const outside = towards([0, 0], [into[0] - out[0], into[1] - out[1]]);
    const id = `kb${bIdx}`;
    const degText = `${Math.round(bend.angle)}°`;
    labelReqs.push({ id, text: `${bIdx + 1}: ${degText}`, anchor: corner, preferred: step2(corner, outside, 7.0) });
    labelLooks.set(id, 'draft-angle');
    drawing.addDimension({ kind: 'angle', text: degText, geometryValue: Number(bend.angle.toFixed(2)), unit: 'deg' });
  });

  const allKObs = [...kWireObs, ...drawing.wireOutlineRects, ...drawing.dimLineRects];
  const placed = placeNearbyLabels(labelReqs, undefined, [...drawing.labelBoxes], 2.15, allKObs, true);
  for (const lb of placed) drawing.placedLabel(lb, labelLooks.get(lb.id) ?? 'draft-label');
  if (piece.bends.length > 0) {
    const rText = `R ${insideR.toFixed(1)}`;
    const rLabels = placeNearbyLabels(
      [{ id: 'bend-r', text: rText, anchor: [geomBox.x0, geomBox.y0 - 3], preferred: [geomBox.x0 + 6, geomBox.y0 - 6.5] }],
      undefined,
      [...drawing.labelBoxes],
      2.15,
      allKObs,
      false,
    );
    for (const lb of rLabels) drawing.placedLabel(lb, 'draft-note');
    drawing.addDimension({ kind: 'radius', text: `${insideR.toFixed(1)} mm`, geometryValue: Number(insideR.toFixed(3)), unit: 'mm' });
  }
  return drawing;
}

/* -------------------------------------------------------------------------- */
/* 2. Real-size 1:1 CAD Flat Panel Drafting Sheet (docs/BUILD-METHOD.md A)    */
/* -------------------------------------------------------------------------- */

export type AnyNumberedWire = {
  number: number;
  corners: V3[];
  diameter: number;
  kind: 'straight' | 'bent' | 'curved' | 'ring' | 'wound-eye';
  bends: { angle: number }[];
  radiusMm: number;
  cutLengthMm: number;
  ringCenter?: V3;
  ringRadiusMm?: number;
  colourClass: string;
};

/** Draws a coplanar flat panel as a black-and-grey 1:1 CAD drafting plan to tape wires onto and solder flat. */
export function panelDrawing(
  panel: FlatPanel,
  wireByNum: Map<number, AnyNumberedWire>,
  pageArea: Area,
  makeCount = 1,
): Drawing {
  const drawing = new Drawing();
  const n = panel.normal;
  const ref: V3 = Math.abs(n[2]) < 0.85 ? [0, 0, 1] : [1, 0, 0];
  const uAxis = unit(cross(ref, n));
  const vAxis = cross(n, uAxis);
  const rawProject = (pt: V3): Point => {
    const rel = sub(pt, panel.origin);
    return [dot(rel, uAxis), -dot(rel, vAxis)];
  };

  const panelWires = panel.pieceNumbers.map(num => wireByNum.get(num)).filter((w): w is AnyNumberedWire => Boolean(w));
  const allRaw = panelWires.flatMap(w => w.corners.map(rawProject));
  const spanX = allRaw.length ? Math.max(...allRaw.map(p => p[0])) - Math.min(...allRaw.map(p => p[0])) : 10;
  const spanY = allRaw.length ? Math.max(...allRaw.map(p => p[1])) - Math.min(...allRaw.map(p => p[1])) : 10;
  const rotate90 =
    (spanX > pageArea.width - 18 && spanX > spanY && spanY <= pageArea.width - 18) ||
    (spanY > spanX * 1.15 && spanY <= pageArea.width - 18);
  const place = (pt: V3): Point => {
    const [x, y] = rawProject(pt);
    return rotate90 ? [-y, x] : [x, y];
  };

  const labelReqs: LabelRequest[] = [];
  const labelLooks = new Map<string, string>();
  let anyBends = false;
  let sampleInsideR = 1.0;

  for (const w of panelWires) {
    if (w.kind === 'ring' && w.ringCenter && w.ringRadiusMm) {
      const c2 = place(w.ringCenter);
      drawDraftingRing(drawing, c2, w.ringRadiusMm, w.diameter);
      const dia = w.ringRadiusMm * 2;
      const lblId = `pw-${w.number}`;
      labelReqs.push({
        id: lblId,
        text: `#${w.number} (Ø ${dia.toFixed(1)} mm)`,
        anchor: [c2[0], c2[1] - w.ringRadiusMm],
        preferred: [c2[0], c2[1] - w.ringRadiusMm - 7.5],
        fontSizeMm: FONT_MM,
      });
      labelLooks.set(lblId, 'draft-piece-num');
      drawing.addDimension({ kind: 'diameter', text: `Ø ${dia.toFixed(1)} mm`, geometryValue: Number(dia.toFixed(3)), unit: 'mm' });
    } else {
      const pts = w.corners.map(place);
      if (w.bends.length > 0) {
        anyBends = true;
        sampleInsideR = Math.max(0.25, w.radiusMm - w.diameter * 0.5);
      }
      drawDraftingWire(drawing, pts, w.bends.map(b => b.angle), w.radiusMm, w.diameter, false);
      if (pts.length >= 2) {
        const midSeg = Math.floor((pts.length - 1) / 2);
        const a = pts[midSeg], b = pts[midSeg + 1];
        const mid: Point = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
        const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (segLen >= 18) drawDraftingTapeTab(drawing, mid, [b[0] - a[0], b[1] - a[1]], w.diameter);
        const perp = towards([0, 0], [-(b[1] - a[1]), b[0] - a[0]]);
        const lblId = `pw-${w.number}`;
        labelReqs.push({
          id: lblId,
          text: `#${w.number}`,
          anchor: mid,
          preferred: step2(mid, perp, 6.5),
          fontSizeMm: FONT_MM,
        });
        labelLooks.set(lblId, 'draft-piece-num');
      }
    }
  }

  // Flat solder joints as small open circles with a cross (+)
  for (const j of panel.flatJoints) {
    drawDraftingSolderJoint(drawing, place(j));
  }

  const wireBox: Rect = drawing.wireRects.length
    ? {
        x0: Math.min(...drawing.wireRects.map(r => r.x0)),
        y0: Math.min(...drawing.wireRects.map(r => r.y0)),
        x1: Math.max(...drawing.wireRects.map(r => r.x1)),
        y1: Math.max(...drawing.wireRects.map(r => r.y1)),
      }
    : { x0: 0, y0: 0, x1: 20, y1: 20 };

  if (makeCount > 1) {
    labelReqs.unshift({
      id: 'make-n',
      text: `make ${makeCount}`,
      anchor: [wireBox.x1, wireBox.y0],
      preferred: [wireBox.x1 + 8, wireBox.y0 - 6],
      fontSizeMm: FONT_MM,
    });
    labelLooks.set('make-n', 'draft-make-n');
  }

  // Overall panel width & height CAD dimensions FIRST, then callout labels strictly clear of wires, dots & dim lines
  const panelWireObs = [...drawing.wireRects, ...drawing.dotRects];
  const occupied: Rect[] = [];
  drawOverallDimensions(drawing, wireBox, occupied, panelWireObs);

  const allPanelObs = [...panelWireObs, ...drawing.wireOutlineRects, ...drawing.dimLineRects];
  const placed = placeNearbyLabels(labelReqs, undefined, [...drawing.labelBoxes], 2.15, allPanelObs, true);
  for (const lb of placed) drawing.placedLabel(lb, labelLooks.get(lb.id) ?? 'draft-piece-num');

  if (anyBends) {
    const rText = `R ${sampleInsideR.toFixed(1)}`;
    const rLabels = placeNearbyLabels(
      [{ id: 'panel-r', text: rText, anchor: [wireBox.x0, wireBox.y0 - 3], preferred: [wireBox.x0 + 6, wireBox.y0 - 6.5] }],
      undefined,
      [...drawing.labelBoxes],
      2.15,
      allPanelObs,
      false,
    );
    for (const lb of rLabels) drawing.placedLabel(lb, 'draft-note');
    drawing.addDimension({ kind: 'radius', text: `${sampleInsideR.toFixed(1)} mm`, geometryValue: Number(sampleInsideR.toFixed(3)), unit: 'mm' });
  }
  return drawing;
}

/* -------------------------------------------------------------------------- */
/* 3. Unit "Pieces on a mat" picture (docs/BUILD-METHOD.md D)                 */
/* -------------------------------------------------------------------------- */

export type MatItem = {
  numbers: number[];
  name: string;
  cutLengthMm: number;
  diameter: number;
  kind: 'straight' | 'bent' | 'curved' | 'ring' | 'wound-eye';
  insulated?: boolean;
  corners: V3[];
  ringRadiusMm?: number;
  mandrelDiaMm?: number;
  colourClass: string;
};

/** "#4-6, #9": true runs of piece numbers; a gap starts a new range. */
export function numberRanges(numbers: number[]): string {
  const sorted = [...numbers].sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    out.push(j > i ? `#${sorted[i]}-${sorted[j]}` : `#${sorted[i]}`);
    i = j;
  }
  return out.join(', ');
}
/** One clean picture at the start of a unit showing every distinct piece laid out like parts on a mat. */
export function unitMatDrawing(items: MatItem[], widthMm: number): Drawing {
  const drawing = new Drawing();
  if (!items.length) return drawing;

  const labels = items.map(it => {
    const numStr = numberRanges(it.numbers);
    const many = it.numbers.length > 1;
    const tail = many ? `, ${it.numbers.length}` : '';
    const lenStr = it.kind === 'wound-eye' && it.mandrelDiaMm
      ? `${it.cutLengthMm.toFixed(0)} mm${many ? ' each' : ''} on ${it.mandrelDiaMm.toFixed(1)} mm bit`
      : it.insulated
        ? `${it.cutLengthMm.toFixed(0)} mm sleeved${many ? ' each' : ''}`
        : `${it.cutLengthMm.toFixed(0)} mm${many ? ' each' : ''}`;
    return `${numStr}  ${lenStr}${tail}`;
  });
  const maxLabelW = Math.max(...labels.map(t => {
    const b = measureTextBox(t, 0, 0, FONT_MM, 'middle');
    return b.x1 - b.x0;
  }));
  const maxColsFit = Math.max(1, Math.floor(widthMm / (maxLabelW + 4.0)));
  const cols = Math.min(4, maxColsFit, Math.max(2, items.length));
  const cellW = widthMm / cols;
  const cellH = 14.4;
  const rows = Math.ceil(items.length / cols);
  const totalH = rows * cellH + 1.4;

  drawing.includeBox(0, 0, widthMm, totalH);
  drawing.setFrameRect({ x0: 0, y0: 0, x1: widthMm, y1: totalH });
  drawing.rect(0.3, 0.3, widthMm - 0.6, totalH - 0.6, 'mat-bg');

  for (let idx = 0; idx < items.length; idx++) {
    const it = items[idx];
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x0 = col * cellW;
    const y0 = row * cellH + 0.7;
    drawing.rect(x0 + 1.0, y0 + 0.5, cellW - 2.0, cellH - 1.0, 'mat-cell');

    const drawBox = { x0: x0 + 3.0, y0: y0 + 1.2, x1: x0 + cellW - 3.0, y1: y0 + 7.9 };
    const cx = (drawBox.x0 + drawBox.x1) * 0.5;
    const cy = (drawBox.y0 + drawBox.y1) * 0.5;
    const bw = drawBox.x1 - drawBox.x0;
    const bh = drawBox.y1 - drawBox.y0;

    const wireCls = it.colourClass || 'new-wire';
    if (it.kind === 'ring' || it.kind === 'wound-eye') {
      const r = Math.min(bh * 0.42, bw * 0.22);
      drawing.circle([cx, cy], r, wireCls, { 'stroke-width': 0.85 });
      if (it.kind === 'wound-eye') drawing.circle([cx + 0.7, cy], r, wireCls, { 'stroke-width': 0.65 });
      drawing.circle([cx + r, cy], 0.7, 'step-joint-dot');
      drawing.addDotRect({ x0: cx + r - 0.9, y0: cy - 0.9, x1: cx + r + 0.9, y1: cy + 0.9 });
    } else if (it.kind === 'straight') {
      const half = Math.min(bw * 0.42, Math.max(7, it.cutLengthMm * 0.25));
      drawing.line([[cx - half, cy], [cx + half, cy]], it.insulated ? `${wireCls} sleeved` : wireCls, { 'stroke-width': it.insulated ? 1.0 : 0.85 });
    } else {
      const pts2: Point[] = [];
      const c0 = it.corners[0];
      const d0 = unit(sub(it.corners[1], c0));
      let n: V3 = [0, 0, 1];
      for (let k = 2; k < it.corners.length; k++) {
        const cr = cross(d0, sub(it.corners[k], it.corners[k - 1]));
        if (Math.hypot(cr[0], cr[1], cr[2]) > 0.05) { n = unit(cr); break; }
      }
      const v = cross(n, d0);
      for (const c of it.corners) {
        const rel = sub(c, c0);
        pts2.push([dot(rel, d0), -dot(rel, v)]);
      }
      const px0 = Math.min(...pts2.map(p => p[0])), px1 = Math.max(...pts2.map(p => p[0]));
      const py0 = Math.min(...pts2.map(p => p[1])), py1 = Math.max(...pts2.map(p => p[1]));
      const sc = Math.min(bw / Math.max(4, px1 - px0), bh / Math.max(4, py1 - py0));
      const mx = cx - ((px0 + px1) * 0.5) * sc;
      const my = cy - ((py0 + py1) * 0.5) * sc;
      drawing.line(pts2.map(([x, y]): Point => [x * sc + mx, y * sc + my]), it.insulated ? `${wireCls} sleeved` : wireCls, { 'stroke-width': 0.85 });
    }

    drawing.text([cx, y0 + 11.1], labels[idx], 'mat-head', FONT_MM, 'middle', `mh-${idx}`);
  }

  return drawing;
}

/* -------------------------------------------------------------------------- */
/* Helper: part outline with chip notch                                       */
/* -------------------------------------------------------------------------- */

const fromAbove = (point: V3): Point => [point[0], -point[1]];

function drawPartOutlineTop(
  drawing: Drawing,
  placedPart: Built['parts'][number],
  specPart: Spec['parts'][number] | undefined,
  mapPt: (pt: Point) => Point,
  look = 'outline',
  meshes?: Record<string, PartMesh>,
  tone: PartTone = 'bw-draft',
) {
  const mesh = meshes?.[placedPart.type];
  let drewReal = false;
  if (mesh) {
    const art = projectedPartIllustration(
      mesh,
      placedPart.pos,
      placedPart.rot,
      [0, 0, 1],
      pt => mapPt(fromAbove(pt)),
      {
        tone,
        tintRgb: ledTintForLabel(placedPart.type, specPart?.label),
        includeCreases: true,
        minProjectedEdgeMm: 0.55,
      },
    );
    if (art.faces.length > 0 || art.silhouettes.length > 0 || art.creases.length > 0) {
      for (const face of art.faces) {
        drawing.path(face.pathD, 'part-face', face.bounds, 0.2, { fill: face.fill, stroke: face.fill });
      }
      const creaseLook = tone === 'bw-draft' ? look : 'part-crease-cover';
      for (const poly of art.creases) drawing.line(poly, creaseLook);
      for (const poly of art.silhouettes) drawing.line(poly, look);
      drewReal = true;
    }
  }
  if (!drewReal) {
    const [x0, x1, y0, y1] = placedPart.box;
    const corners = [
      mapPt([x0, -y0]),
      mapPt([x1, -y0]),
      mapPt([x1, -y1]),
      mapPt([x0, -y1]),
      mapPt([x0, -y0]),
    ];
    drawing.line(corners, look);
  }

  if (specPart?.type === 'ne555' || specPart?.type.startsWith('kc-dip-')) {
    const notchLocal: V3 = [0, 4.4, 0];
    const w = rotPt(placedPart.rot, notchLocal);
    const nWorld: Point = mapPt(fromAbove([placedPart.pos[0] + w[0], placedPart.pos[1] + w[1], 0]));
    drawing.circle(nWorld, 1.3, 'chip-notch');
  }
}

/* -------------------------------------------------------------------------- */
/* 4. Real-size layout sheet (1:1 mm) — smart 90° turn to save a sheet!       */
/* -------------------------------------------------------------------------- */

export function realSizeLayoutDrawing(
  spec: Spec,
  built: Built,
  pieces: Piece[],
  legConnections: LegConnection[],
  meshes?: Record<string, PartMesh>,
  pageArea?: Area,
  kineticPieces: NumberedKineticPiece[] = [],
): Drawing {
  const layout = (heightLeft: boolean, tight: boolean) =>
    realSizeLayoutWithHeightSide(spec, built, pieces, legConnections, meshes, pageArea, kineticPieces, heightLeft, tight);
  let best = layout(false, false);
  if (!pageArea) return best;
  // Side notes and the overall height value can push a 1:1 drawing onto another sheet. Try the height on the left, then
  // the tight drawing (numbers inside the outline, height value past the end of its line), and keep the fewest sheets.
  for (const [heightLeft, tight] of [[true, false], [false, true], [true, true]] as const) {
    if (best.fits(pageArea)) break;
    const other = layout(heightLeft, tight);
    if (other.computeTiles(pageArea).length < best.computeTiles(pageArea).length) best = other;
  }
  return best;
}

export function realSizeLayoutWithHeightSide(
  spec: Spec,
  built: Built,
  pieces: Piece[],
  legConnections: LegConnection[],
  meshes: Record<string, PartMesh> | undefined,
  pageArea: Area | undefined,
  kineticPieces: NumberedKineticPiece[],
  heightLeft: boolean,
  tight = false,
): Drawing {
  const drawing = new Drawing();

  // Check if rotating 90 deg makes the whole footprint fit onto ONE sheet instead of spilling onto two!
  const rawPts: Point[] = [];
  for (const bp of built.parts) rawPts.push([bp.box[0], -bp.box[2]], [bp.box[1], -bp.box[3]]);
  for (const p of pieces) for (const c of p.corners) rawPts.push(fromAbove(c));
  for (const l of legConnections) for (const c of l.corners) rawPts.push(fromAbove(c));
  for (const kp of kineticPieces) {
    if (kp.sourceScope === 'static') for (const c of kp.corners) rawPts.push(fromAbove(c));
  }
  const rx0 = Math.min(...rawPts.map(p => p[0])), rx1 = Math.max(...rawPts.map(p => p[0]));
  const ry0 = Math.min(...rawPts.map(p => p[1])), ry1 = Math.max(...rawPts.map(p => p[1]));
  const spanW = rx1 - rx0 + 10;
  const spanH = ry1 - ry0 + 10;
  const rotate90 = Boolean(
    pageArea &&
    (spanW > pageArea.width || spanH > pageArea.height) &&
    spanH <= pageArea.width &&
    spanW <= pageArea.height,
  );
  const idPt = (p: Point): Point => (rotate90 ? [-p[1], p[0]] : p);

  for (const bp of built.parts) {
    drawPartOutlineTop(drawing, bp, spec.parts.find(p => p.id === bp.id), idPt, 'outline', meshes);
  }

  const levelRuns = (corners: V3[]) =>
    corners.slice(1).flatMap((corner, index) => {
      const from = idPt(fromAbove(corners[index]));
      const to = idPt(fromAbove(corner));
      const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
      return length > 0.05 ? [{ from, to, length }] : [];
    });

  // Draw static kinetic frame footprint faintly in grey so the builder sees where the sculpture stands relative to the circuit!
  for (const kp of kineticPieces) {
    if (kp.sourceScope !== 'static') continue;
    for (const { from, to } of levelRuns(kp.corners)) drawing.line([from, to], 'draft-ghost');
  }

  for (const piece of pieces) {
    for (const { from, to } of levelRuns(piece.corners)) {
      drawDraftingWire(drawing, [from, to], [], 0, piece.diameter, false);
    }
  }
  for (const leg of legConnections) {
    for (const { from, to } of levelRuns(leg.corners)) {
      drawing.line([from, to], 'draft-leg');
    }
  }

  // Foot crosses on the table (circuit + static kinetic feet)
  const drawnFeet: Point[] = [];
  const addFoot = (v: V3) => {
    const pt = idPt(fromAbove(v));
    if (drawnFeet.some(f => Math.hypot(f[0] - pt[0], f[1] - pt[1]) < 0.4)) return;
    drawnFeet.push(pt);
    drawDraftingSolderJoint(drawing, pt);
  };
  for (const joint of pieces.flatMap(p => p.joints.filter(j => j.foot))) addFoot(joint.point);
  const tableZ = Math.min(...built.parts.map(p => p.box[4]), -12);
  for (const kp of kineticPieces) {
    if (kp.sourceScope !== 'static') continue;
    for (const c of kp.corners) if (c[2] <= tableZ + 0.5) addFoot(c);
  }

  // Piece numbers strictly beside wires with thin leaders (never on top of a wire!)
  const numberReqs: LabelRequest[] = [];
  for (const piece of pieces.filter(p => !p.solderOnly)) {
    const runs = levelRuns(piece.corners).sort((a, b) => b.length - a.length);
    const anchor: Point = runs[0]
      ? [(runs[0].from[0] + runs[0].to[0]) * 0.5, (runs[0].from[1] + runs[0].to[1]) * 0.5]
      : idPt(fromAbove(piece.corners[0]));
    numberReqs.push({
      id: `p${piece.number}`,
      text: `#${piece.number}`,
      anchor,
      preferred: [anchor[0] + 6.0, anchor[1] - 6.0],
      fontSizeMm: FONT_MM,
    });
  }

  const mappedRaw = rawPts.map(idPt);
  const bx0 = Math.min(...mappedRaw.map(p => p[0]));
  const bx1 = Math.max(...mappedRaw.map(p => p[0]));
  const by0 = Math.min(...mappedRaw.map(p => p[1]));
  const by1 = Math.max(...mappedRaw.map(p => p[1]));

  const layoutWireObs = [...drawing.wireRects, ...drawing.dotRects];
  const layoutOcc: Rect[] = [];
  drawOverallDimensions(drawing, { x0: bx0, y0: by0, x1: bx1, y1: by1 }, layoutOcc, layoutWireObs, { heightLeft, tightHeightText: tight });
  const allLayoutObs = [...layoutWireObs, ...drawing.wireOutlineRects, ...drawing.dimLineRects];
  // Tight: the piece numbers stay inside the outline box (they read as part of the drawing, add no width). A number
  // that cannot sit inside the box (a crowded drawing) is placed freely, as the standard layout does.
  const insideBox = tight ? { x0: bx0 + 0.5, y0: by0 + 0.5, x1: bx1 - 0.5, y1: by1 - 0.5 } : undefined;
  const placedInside = placeNearbyLabels(numberReqs, insideBox, [...drawing.labelBoxes], 1.5, allLayoutObs, true);
  for (const lb of placedInside) drawing.placedLabel(lb, 'draft-piece-num');
  const insideIds = new Set(placedInside.map(lb => lb.id));
  const placedFree = placeNearbyLabels(numberReqs.filter(q => !insideIds.has(q.id)), undefined, [...drawing.labelBoxes], 1.5, allLayoutObs, true);
  for (const lb of placedFree) drawing.placedLabel(lb, 'draft-piece-num');
  void restsOnSheet;
  return drawing;
}

/* -------------------------------------------------------------------------- */
/* 5. Enlarged labelled map: plain part names + polarity, non-overlapping     */
/* -------------------------------------------------------------------------- */

export function enlargedMapDrawing(
  spec: Spec,
  built: Built,
  parts: Parts,
  pieces: Piece[],
  legConnections: LegConnection[],
  pageArea: Area,
  meshes?: Record<string, PartMesh>,
): Drawing {
  const drawing = new Drawing();

  const rawPts: Point[] = [];
  for (const bp of built.parts) rawPts.push([bp.box[0], -bp.box[2]], [bp.box[1], -bp.box[3]]);
  for (const p of pieces) for (const c of p.corners) rawPts.push(fromAbove(c));
  for (const l of legConnections) for (const c of l.corners) rawPts.push(fromAbove(c));

  const rx0 = Math.min(...rawPts.map(p => p[0])), rx1 = Math.max(...rawPts.map(p => p[0]));
  const ry0 = Math.min(...rawPts.map(p => p[1])), ry1 = Math.max(...rawPts.map(p => p[1]));
  const rawW = Math.max(10, rx1 - rx0);
  const rawH = Math.max(10, ry1 - ry0);

  // Rotate wide layouts 90 deg on portrait sheets when doing so enlarges the map significantly to fill the sheet!
  const portraitMargins = { mx: Math.min(26, pageArea.width * 0.14), my: Math.min(28, pageArea.height * 0.12) };
  const availW0 = Math.max(50, pageArea.width - 2 * portraitMargins.mx);
  const availH0 = Math.max(50, pageArea.height - 2 * portraitMargins.my);
  const scaleStraight = Math.min(availW0 / rawW, availH0 / rawH, 4.5);
  const scaleRotated = Math.min(availW0 / rawH, availH0 / rawW, 4.5);
  const rotate90 = pageArea.height > pageArea.width && scaleRotated > scaleStraight * 1.12;
  const scale = rotate90 ? scaleRotated : scaleStraight;

  const effW = (rotate90 ? rawH : rawW) * scale;
  const effH = (rotate90 ? rawW : rawH) * scale;
  const ox = (pageArea.width - effW) * 0.5;
  const oy = (pageArea.height - effH) * 0.5;
  const mapPt = ([x, y]: Point): Point =>
    rotate90
      ? [(ry1 - y) * scale + ox, (x - rx0) * scale + oy]
      : [(x - rx0) * scale + ox, (y - ry0) * scale + oy];

  const contentBox: Rect = {
    x0: ox,
    y0: oy,
    x1: ox + effW,
    y1: oy + effH,
  };
  const pageBox: Rect = { x0: 2, y0: 2, x1: pageArea.width - 2, y1: pageArea.height - 2 };
  drawing.includeBox(0, 0, pageArea.width, pageArea.height);
  drawing.setFrameRect({ x0: 0, y0: 0, x1: pageArea.width, y1: pageArea.height });

  const partRects: Rect[] = [];
  for (const bp of built.parts) {
    drawPartOutlineTop(drawing, bp, spec.parts.find(p => p.id === bp.id), mapPt, 'part-sil-cover', meshes, 'cover');
    const pA = mapPt([bp.box[0], -bp.box[2]]);
    const pB = mapPt([bp.box[1], -bp.box[3]]);
    const rect: Rect = {
      x0: Math.min(pA[0], pB[0]),
      y0: Math.min(pA[1], pB[1]),
      x1: Math.max(pA[0], pB[0]),
      y1: Math.max(pA[1], pB[1]),
    };
    partRects.push(rect);
    drawing.addPartRect(rect);
  }
  for (const piece of pieces) {
    const pts = piece.corners.map(c => mapPt(fromAbove(c)));
    drawing.line(pts, `run ${LOOKS[piece.colour]}`, { 'stroke-width': Math.max(0.6, Math.min(1.4, piece.diameter * scale * 0.35)) });
  }
  for (const leg of legConnections) {
    const pts = leg.corners.map(c => mapPt(fromAbove(c)));
    drawing.line(pts, `run leg-run ${leg.kind}`, { 'stroke-width': 0.5 });
  }

  for (const bp of built.parts) {
    const usedPins = new Set(spec.nets.flatMap(n => n.pins.filter(([id]) => id === bp.id).map(([, pin]) => pin)));
    for (const pin of usedPins) {
      const pt = pinPoint(built, parts, { part: bp.id, pin }, spec);
      if (!pt) continue;
      const p2 = mapPt(fromAbove(pt));
      drawing.circle(p2, 0.9, 'pin');
      drawing.addDotRect({ x0: p2[0] - 1.1, y0: p2[1] - 1.1, x1: p2[0] + 1.1, y1: p2[1] + 1.1 });
    }
  }

  const reqs: LabelRequest[] = [];
  for (const bp of built.parts) {
    const sp = spec.parts.find(p => p.id === bp.id);
    const center = mapPt([(bp.box[0] + bp.box[1]) * 0.5, -(bp.box[2] + bp.box[3]) * 0.5]);
    let label = shortPartName(spec, bp.id, parts);
    if (sp?.type === 'ne555') label += ' (notch = pin 1)';
    else if (sp?.type === 'led' || sp?.type.startsWith('kc-led-')) label += ' (long +)';
    else if (sp?.type === 'ecap' || sp?.type.startsWith('kc-cp-')) label += ' (long +)';
    reqs.push({
      id: `part-${bp.id}`,
      text: label,
      anchor: center,
      fontSizeMm: FONT_MM,
      perimeterOnly: true,
    });
  }

  const placed = placePerimeterLabels(reqs, contentBox, pageBox, undefined, [...partRects, ...drawing.dotRects]);
  for (const lb of placed) drawing.placedLabel(lb, 'map-label');
  return drawing;
}

/* -------------------------------------------------------------------------- */
/* 6. 3D camera, motion arrows, square metal block, and step pictures         */
/* -------------------------------------------------------------------------- */

type Camera = {
  name: string;
  right: V3;
  up: V3;
  forward: V3;
  turned: boolean;
};

function makeCamera(name: string, yawDeg: number, pitchDeg: number, turned: boolean): Camera {
  const y = (yawDeg * Math.PI) / 180;
  const p = (pitchDeg * Math.PI) / 180;
  const forward: V3 = [Math.cos(p) * Math.sin(y), -Math.cos(p) * Math.cos(y), Math.sin(p)];
  const right = unit(cross([0, 0, 1], forward));
  const up = cross(forward, right);
  return { name, right, up, forward, turned };
}

const CAMERAS: Camera[] = [
  makeCamera('default', 34, 28, false),
  makeCamera('front-left', -36, 28, true),
  makeCamera('back-right', 144, 30, true),
  makeCamera('back-left', -144, 30, true),
  makeCamera('side-right', 78, 24, true),
  makeCamera('side-left', -78, 24, true),
  makeCamera('high-front', 34, 58, true),
  makeCamera('high-back', 144, 58, true),
];

const project3 = (pt: V3, cam: Camera): Point => [dot(pt, cam.right), -dot(pt, cam.up)];

function boxOccludesPoint(pt: V3, box: Built['parts'][number]['box'], cam: Camera): boolean {
  const d = cam.forward;
  let tmin = 0.8;
  let tmax = 200;
  for (let axis = 0; axis < 3; axis++) {
    const lo = box[axis * 2], hi = box[axis * 2 + 1];
    if (Math.abs(d[axis]) < 1e-6) {
      if (pt[axis] < lo || pt[axis] > hi) return false;
    } else {
      let t1 = (lo - pt[axis]) / d[axis];
      let t2 = (hi - pt[axis]) / d[axis];
      if (t1 > t2) [t1, t2] = [t2, t1];
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) return false;
    }
  }
  return tmax >= tmin;
}

function chooseStepCamera(
  built: Built,
  step: Step,
  pieces: Piece[],
  kineticPieces: NumberedKineticPiece[],
): Camera {
  const highlightKSet = new Set([...step.kineticPieces, ...(step.highlightKineticPieces ?? [])]);
  const focusPts: V3[] = [...step.joints];
  for (const p of pieces.filter(x => step.pieces.includes(x.number))) {
    if (p.corners.length >= 2) focusPts.push(p.corners[Math.floor(p.corners.length / 2)]);
  }
  for (const kp of kineticPieces.filter(x => highlightKSet.has(x.number))) {
    if (kp.corners.length >= 2) focusPts.push(kp.corners[Math.floor(kp.corners.length / 2)]);
  }
  if (!focusPts.length) return CAMERAS[0];

  const visibleParts = step.kind === 'panel'
    ? []
    : built.parts.filter(p => step.priorParts.includes(p.id) || step.newParts.includes(p.id));
  const scoreCamera = (cam: Camera): number => {
    const occ = focusPts.filter(pt => visibleParts.some(part => boxOccludesPoint(pt, part.box, cam))).length;
    // Penalize near edge-on views of a flat panel or panel being joined
    let panelPen = 0;
    if (step.panel) {
      const faceDot = Math.abs(dot(step.panel.normal, cam.forward));
      if (faceDot < 0.38) panelPen = (0.38 - faceDot) * 18;
    }
    // Penalize views where distinct 3D joints collapse onto each other in 2D
    let overlapJoints = 0;
    const j2 = step.joints.map(j => project3(j, cam));
    for (let i = 0; i < step.joints.length; i++) {
      for (let k = i + 1; k < step.joints.length; k++) {
        if (distanceBetween(step.joints[i], step.joints[k]) < 3.0) continue;
        if (Math.hypot(j2[i][0] - j2[k][0], j2[i][1] - j2[k][1]) < 2.4) overlapJoints++;
      }
    }
    // Mild preference for the default angle when it is already clear and readable
    const turnBias = cam.turned ? 0.6 : 0;
    return occ * 10 + panelPen + overlapJoints * 1.5 + turnBias;
  };

  let best = CAMERAS[0];
  let bestScore = scoreCamera(CAMERAS[0]);
  for (const cam of CAMERAS.slice(1)) {
    const sc = scoreCamera(cam);
    if (sc < bestScore - 0.15) {
      best = cam;
      bestScore = sc;
    }
  }
  return best;
}

/** Adaptive step frame size: sized so 4 compact steps fit cleanly on one Letter/A4 sheet without wasted paper. */
export function stepPictureSize(step: Step): Area {
  const count = step.pieces.length + step.kineticPieces.length + step.newParts.length;
  if (count >= 7) return { width: 114, height: 62 };
  if (count >= 4) return { width: 110, height: 58 };
  return { width: 106, height: 54 };
}

/** Liang–Barsky 2D segment clipper against `r`. */
function clipSegmentToRect(a: Point, b: Point, r: Rect): [Point, Point] | undefined {
  let t0 = 0, t1 = 1;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-9) return q >= 0;
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
    else { if (t < t0) return false; if (t < t1) t1 = t; }
    return true;
  };
  if (
    !clip(-dx, a[0] - r.x0) || !clip(dx, r.x1 - a[0]) ||
    !clip(-dy, a[1] - r.y0) || !clip(dy, r.y1 - a[1])
  ) return undefined;
  return [
    [a[0] + t0 * dx, a[1] + t0 * dy],
    [a[0] + t1 * dx, a[1] + t1 * dy],
  ];
}

function clipPolylineToRect(pts: Point[], r: Rect): Point[][] {
  const out: Point[][] = [];
  let cur: Point[] = [];
  for (let i = 1; i < pts.length; i++) {
    const seg = clipSegmentToRect(pts[i - 1], pts[i], r);
    if (!seg) {
      if (cur.length >= 2) out.push(cur);
      cur = [];
      continue;
    }
    const [p0, p1] = seg;
    if (cur.length && Math.hypot(cur[cur.length - 1][0] - p0[0], cur[cur.length - 1][1] - p0[1]) < 0.05) {
      cur.push(p1);
    } else {
      if (cur.length >= 2) out.push(cur);
      cur = [p0, p1];
    }
  }
  if (cur.length >= 2) out.push(cur);
  return out;
}

function ptInRect(p: Point, r: Rect): boolean {
  return p[0] >= r.x0 && p[0] <= r.x1 && p[1] >= r.y0 && p[1] <= r.y1;
}

function drawBox3(drawing: Drawing, box: Built['parts'][number]['box'], map3: (p: V3) => Point, look: string, clip?: Rect) {
  const [x0, x1, y0, y1, z0, z1] = box;
  const ring = (z: number): V3[] => [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z], [x0, y0, z]];
  const emit = (pts: Point[]) => {
    const list = clip ? clipPolylineToRect(pts, clip) : [pts];
    for (const poly of list) drawing.line(poly, look);
  };
  emit(ring(z0).map(map3));
  emit(ring(z1).map(map3));
  for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as [number, number][]) {
    emit([map3([x, y, z0]), map3([x, y, z1])]);
  }
}

function drawPart3(
  drawing: Drawing,
  placedPart: Built['parts'][number],
  viewDir: V3,
  map3: (p: V3) => Point,
  look: string,
  meshes?: Record<string, PartMesh>,
  tone: PartTone = 'cover',
  clip?: Rect,
  creaseLook?: string,
  recordDark = false,
  specPart?: Spec['parts'][number],
) {
  const mesh = meshes?.[placedPart.type];
  if (mesh) {
    const art = projectedPartIllustration(mesh, placedPart.pos, placedPart.rot, viewDir, map3, {
      tone,
      tintRgb: ledTintForLabel(placedPart.type, specPart?.label),
      includeCreases: Boolean(creaseLook) && tone !== 'prior' && tone !== 'ghost',
      clip,
    });
    if (art.faces.length > 0 || art.silhouettes.length > 0 || art.creases.length > 0) {
      for (const face of art.faces) {
        drawing.path(face.pathD, 'part-face', face.bounds, 0.2, { fill: face.fill, stroke: face.fill });
      }
      if (creaseLook) {
        for (const poly of art.creases) {
          const list = clip ? clipPolylineToRect(poly, clip) : [poly];
          for (const p of list) drawing.line(p, creaseLook);
        }
      }
      for (const poly of art.silhouettes) {
        const list = clip ? clipPolylineToRect(poly, clip) : [poly];
        for (const p of list) {
          drawing.line(p, look);
          if (recordDark) drawing.addSegmentRects(p, 0.35, 'dark');
        }
      }
      return;
    }
  }
  drawBox3(drawing, placedPart.box, map3, look, clip);
}

/** Sorts parts back-to-front along `viewDir` so nearer parts paint cleanly over farther parts. */
function sortPartsBackToFront(partsList: Built['parts'], viewDir: V3): Built['parts'] {
  return [...partsList].sort((a, b) => dot(a.pos, viewDir) - dot(b.pos, viewDir));
}

/** Crisp vector '+' and '-' CAD glyphs (not SVG text, so never collide with font metrics) + obstacle recording. */
function drawPlusGlyph(drawing: Drawing, p: Point, r = 1.15) {
  drawing.circle(p, r + 0.55, 'polarity-halo');
  drawing.line([[p[0] - r, p[1]], [p[0] + r, p[1]]], 'polarity-mark');
  drawing.line([[p[0], p[1] - r], [p[0], p[1] + r]], 'polarity-mark');
  drawing.addDotRect({ x0: p[0] - r - 0.6, y0: p[1] - r - 0.6, x1: p[0] + r + 0.6, y1: p[1] + r + 0.6 });
}

function drawMinusGlyph(drawing: Drawing, p: Point, r = 1.15) {
  drawing.circle(p, r + 0.55, 'polarity-halo');
  drawing.line([[p[0] - r, p[1]], [p[0] + r, p[1]]], 'polarity-mark');
  drawing.addDotRect({ x0: p[0] - r - 0.6, y0: p[1] - r - 0.6, x1: p[0] + r + 0.6, y1: p[1] + r + 0.6 });
}

/** Draws physical polarity marks on polarized parts: LED flat side & +, diode band, chip notch, ecap stripe, battery +. */
function drawPartPolarityMarks(
  drawing: Drawing,
  placedPart: Built['parts'][number],
  specPart: Spec['parts'][number] | undefined,
  built: Built,
  parts: Parts,
  spec: Spec,
  map3: (p: V3) => Point,
  clip: Rect,
) {
  if (!specPart) return;
  const t = specPart.type;
  const [x0, x1, y0, y1, z0, z1] = placedPart.box;
  const topCenter: V3 = [(x0 + x1) * 0.5, (y0 + y1) * 0.5, z1];

  // 1. Chip notch + pin 1 dot (NE555 / DIP)
  if (t === 'ne555' || t.startsWith('kc-dip-')) {
    const nWorld = plus(placedPart.pos, rotPt(placedPart.rot, [0, (y1 - y0) * 0.42, (z1 - z0) * 0.5]));
    const p1World = plus(placedPart.pos, rotPt(placedPart.rot, [-(x1 - x0) * 0.25, (y1 - y0) * 0.3, (z1 - z0) * 0.5]));
    const np = map3(nWorld);
    const p1 = map3(p1World);
    if (ptInRect(np, clip)) {
      drawing.circle(np, 1.35, 'chip-notch');
      drawing.addDotRect({ x0: np[0] - 1.5, y0: np[1] - 1.5, x1: np[0] + 1.5, y1: np[1] + 1.5 });
    }
    if (ptInRect(p1, clip)) {
      drawing.circle(p1, 0.75, 'pin');
      drawing.addDotRect({ x0: p1[0] - 1.0, y0: p1[1] - 1.0, x1: p1[0] + 1.0, y1: p1[1] + 1.0 });
    }
    return;
  }

  // 2. LED: + on anode (long leg), flat rim bar + - on cathode
  if (t === 'led' || t.startsWith('kc-led-')) {
    const anode = pinPoint(built, parts, { part: specPart.id, pin: 'anode' }, spec)
      ?? pinPoint(built, parts, { part: specPart.id, pin: 'A' }, spec)
      ?? pinPoint(built, parts, { part: specPart.id, pin: '+' }, spec);
    const cathode = pinPoint(built, parts, { part: specPart.id, pin: 'cathode' }, spec)
      ?? pinPoint(built, parts, { part: specPart.id, pin: 'K' }, spec)
      ?? pinPoint(built, parts, { part: specPart.id, pin: '-' }, spec);
    if (anode) {
      const p = map3([anode[0], anode[1], Math.max(anode[2], z0 + 1.5)]);
      if (ptInRect(p, clip)) drawPlusGlyph(drawing, [p[0] - 2.0, p[1] - 1.5], 1.0);
    }
    if (cathode) {
      const p = map3([cathode[0], cathode[1], Math.max(cathode[2], z0 + 1.5)]);
      if (ptInRect(p, clip)) {
        // Bold flat-side bar next to cathode rim
        drawing.line([[p[0] + 1.6, p[1] - 1.8], [p[0] + 1.6, p[1] + 1.8]], 'polarity-band');
        drawing.addDarkLineRect({ x0: p[0] + 1.0, y0: p[1] - 2.0, x1: p[0] + 2.2, y1: p[1] + 2.0 });
      }
    }
    return;
  }

  // 3. Diode: bold dark cathode band across cathode end
  if (t === 'diode' || t.startsWith('kc-d-')) {
    const cathode = pinPoint(built, parts, { part: specPart.id, pin: 'cathode' }, spec)
      ?? pinPoint(built, parts, { part: specPart.id, pin: 'K' }, spec)
      ?? pinPoint(built, parts, { part: specPart.id, pin: '1' }, spec);
    if (cathode) {
      const c2 = map3(topCenter);
      const k2 = map3(cathode);
      const dir = towards(c2, k2);
      const perp: Point = [-dir[1], dir[0]];
      const bandMid = step2(c2, dir, Math.min(2.4, Math.hypot(k2[0] - c2[0], k2[1] - c2[1]) * 0.45));
      if (ptInRect(bandMid, clip)) {
        const b0 = step2(bandMid, perp, -1.8), b1 = step2(bandMid, perp, 1.8);
        drawing.line([b0, b1], 'polarity-band');
        drawing.addSegmentRects([b0, b1], 0.6, 'dark');
      }
    }
    return;
  }

  // 4. Electrolytic capacitor: bold minus stripe on cathode side + '+' near anode
  if (t === 'ecap' || t.startsWith('kc-cp-radial-')) {
    const anode = pinPoint(built, parts, { part: specPart.id, pin: '+' }, spec)
      ?? pinPoint(built, parts, { part: specPart.id, pin: '1' }, spec);
    const cathode = pinPoint(built, parts, { part: specPart.id, pin: '-' }, spec)
      ?? pinPoint(built, parts, { part: specPart.id, pin: '2' }, spec);
    if (cathode) {
      const topK = map3([cathode[0], cathode[1], z1]);
      const botK = map3([cathode[0], cathode[1], z0 + (z1 - z0) * 0.35]);
      if (ptInRect(topK, clip) && ptInRect(botK, clip)) {
        drawing.line([topK, botK], 'polarity-band');
        drawing.addSegmentRects([topK, botK], 0.6, 'dark');
      }
    }
    if (anode) {
      const p = map3([anode[0], anode[1], z1]);
      if (ptInRect(p, clip)) drawPlusGlyph(drawing, [p[0], p[1] - 1.5], 1.0);
    }
    return;
  }

  // 5. Battery / 18650 cell or holder: clear '+' and '-' marks at terminals/tabs
  if (t === 'cell18650' || t.startsWith('cell18650-') || t === 'kc-batteryholder-18650' || t === 'holder-18650-open') {
    const plusPin = pinPoint(built, parts, { part: specPart.id, pin: '+' }, spec);
    const minusPin = pinPoint(built, parts, { part: specPart.id, pin: '-' }, spec);
    if (plusPin) {
      const p = map3([plusPin[0], plusPin[1], z1]);
      if (ptInRect(p, clip)) drawPlusGlyph(drawing, [p[0], p[1] - 1.6], 1.25);
    }
    if (minusPin) {
      const p = map3([minusPin[0], minusPin[1], z1]);
      if (ptInRect(p, clip)) drawMinusGlyph(drawing, [p[0], p[1] - 1.6], 1.25);
    }
  }
}

/** Draws an arrowhead at `tip` pointing along `dir` (2D printed mm) and records its bounding box in `arrowRects`. */
function drawArrowHead2(drawing: Drawing, tip: Point, dir: Point, sizeMm = 2.4, look = 'motion-arrow') {
  const u = towards([0, 0], dir);
  const perp: Point = [-u[1], u[0]];
  const back = step2(tip, u, -sizeMm);
  const left = step2(back, perp, sizeMm * 0.45);
  const right = step2(back, perp, -sizeMm * 0.45);
  const d = `M ${left[0].toFixed(2)} ${left[1].toFixed(2)} L ${tip[0].toFixed(2)} ${tip[1].toFixed(2)} L ${right[0].toFixed(2)} ${right[1].toFixed(2)} Z`;
  drawing.path(d, `${look}-head`, [left, tip, right], 0.35);
  drawing.addArrowRect({
    x0: Math.min(left[0], tip[0], right[0]) - 0.5,
    y0: Math.min(left[1], tip[1], right[1]) - 0.5,
    x1: Math.max(left[0], tip[0], right[0]) + 0.5,
    y1: Math.max(left[1], tip[1], right[1]) + 0.5,
  });
}

/** Draws clear turning (spin), rocking (flap/nod), and sliding arrows in 3D projection, clipped cleanly to `clip`. */
function drawMotionArrows(drawing: Drawing, arrows: MotionArrow[], map3: (p: V3) => Point, clip?: Rect) {
  for (const arrow of arrows) {
    if (arrow.kind === 'slide' && arrow.from && arrow.to) {
      const a = map3(arrow.from);
      const b = map3(arrow.to);
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 3) continue;
      const perp = towards([0, 0], [-(b[1] - a[1]), b[0] - a[0]]);
      const aOff = step2(a, perp, 3.2);
      const bOff = step2(b, perp, 3.2);
      const segs = clip ? clipPolylineToRect([aOff, bOff], clip) : [[aOff, bOff]];
      for (const s of segs) {
        if (Math.hypot(s[1][0] - s[0][0], s[1][1] - s[0][1]) < 3.0) continue;
        drawing.line(s, 'motion-arrow');
        drawing.addSegmentRects(s, 0.7, 'arrow');
        drawArrowHead2(drawing, s[1], [s[1][0] - s[0][0], s[1][1] - s[0][1]], 2.2);
        drawArrowHead2(drawing, s[0], [s[0][0] - s[1][0], s[0][1] - s[1][1]], 2.2);
      }
      continue;
    }

    const axis = unit(arrow.axis ?? [0, 1, 0]);
    const ref: V3 = Math.abs(axis[2]) < 0.85 ? [0, 0, 1] : [1, 0, 0];
    const u = unit(cross(ref, axis));
    const v = cross(axis, u);
    const r = arrow.radiusMm ?? 14;
    const startDeg = arrow.kind === 'rock' ? -28 : 15;
    const endDeg = arrow.kind === 'rock' ? 28 : 145;
    const segs = 12;
    const pts: Point[] = [];
    for (let i = 0; i <= segs; i++) {
      const rad = ((startDeg + ((endDeg - startDeg) * i) / segs) * Math.PI) / 180;
      const c = Math.cos(rad) * r;
      const s = Math.sin(rad) * r;
      pts.push(map3([
        arrow.origin[0] + u[0] * c + v[0] * s,
        arrow.origin[1] + u[1] * c + v[1] * s,
        arrow.origin[2] + u[2] * c + v[2] * s,
      ]));
    }
    const clippedList = clip ? clipPolylineToRect(pts, clip) : [pts];
    for (const cPts of clippedList) {
      if (cPts.length < 2) continue;
      let totalLen = 0;
      for (let i = 1; i < cPts.length; i++) totalLen += Math.hypot(cPts[i][0] - cPts[i - 1][0], cPts[i][1] - cPts[i - 1][1]);
      if (totalLen < 3.5) continue;
      drawing.line(cPts, 'motion-arrow');
      drawing.addSegmentRects(cPts, 0.7, 'arrow');
      const last = cPts[cPts.length - 1], prev = cPts[cPts.length - 2];
      drawArrowHead2(drawing, last, [last[0] - prev[0], last[1] - prev[1]], 2.2);
      if (arrow.kind === 'rock') {
        drawArrowHead2(drawing, cPts[0], [cPts[0][0] - cPts[1][0], cPts[0][1] - cPts[1][1]], 2.2);
      }
    }
  }
}

/** Draws a tapered soldering-iron tip pointing from clear approach `dir3` right at joint `pt3` (where tight clearance matters). */
function drawIronApproachIcon(
  drawing: Drawing,
  joint3: V3,
  dir3: V3,
  map3: (p: V3) => Point,
  clip: Rect,
): boolean {
  const tip2 = map3(joint3);
  const far2 = map3(plus(joint3, times(dir3, 12)));
  const dx = far2[0] - tip2[0], dy = far2[1] - tip2[1];
  const dLen = Math.hypot(dx, dy);
  if (dLen < 1.5) return false;
  const u: Point = [dx / dLen, dy / dLen]; // points away from joint toward iron handle
  const perp: Point = [-u[1], u[0]];
  const tipPt = step2(tip2, u, 2.2);
  const neckPt = step2(tip2, u, 6.2);
  const barrelPt = step2(tip2, u, 11.2);
  if (!ptInRect(tipPt, clip) || !ptInRect(barrelPt, clip)) return false;
  const nL = step2(neckPt, perp, 0.9), nR = step2(neckPt, perp, -0.9);
  const bL = step2(barrelPt, perp, 1.35), bR = step2(barrelPt, perp, -1.35);
  const tipPoly = `M ${tipPt[0].toFixed(2)} ${tipPt[1].toFixed(2)} L ${nL[0].toFixed(2)} ${nL[1].toFixed(2)} L ${bL[0].toFixed(2)} ${bL[1].toFixed(2)} L ${bR[0].toFixed(2)} ${bR[1].toFixed(2)} L ${nR[0].toFixed(2)} ${nR[1].toFixed(2)} Z`;
  drawing.path(tipPoly, 'iron-tip', [tipPt, bL, bR], 0.4);
  drawing.line([nL, nR], 'iron-collar');
  const xs = [tipPt[0], nL[0], nR[0], bL[0], bR[0]];
  const ys = [tipPt[1], nL[1], nR[1], bL[1], bR[1]];
  drawing.addArrowRect({
    x0: Math.min(...xs) - 0.5,
    y0: Math.min(...ys) - 0.5,
    x1: Math.max(...xs) + 0.5,
    y1: Math.max(...ys) + 0.5,
  });
  return true;
}

/** Draws a technical alligator-clip third-hand jaw holding a wire at `mid` (perpendicular to `tangent`). */
function drawThirdHandClip(drawing: Drawing, mid: Point, tangent: Point, clip: Rect): Point | undefined {
  const u = towards([0, 0], tangent);
  const n: Point = [-u[1], u[0]];
  const jawTip = step2(mid, n, 1.2);
  const jawBack = step2(mid, n, 5.2);
  const handleEnd = step2(mid, n, 9.0);
  if (!ptInRect(jawTip, clip) || !ptInRect(handleEnd, clip)) return undefined;
  const jL = step2(jawTip, u, 0.9), jR = step2(jawTip, u, -0.9);
  const bL = step2(jawBack, u, 1.6), bR = step2(jawBack, u, -1.6);
  const clipPoly = `M ${jL[0].toFixed(2)} ${jL[1].toFixed(2)} L ${bL[0].toFixed(2)} ${bL[1].toFixed(2)} L ${bR[0].toFixed(2)} ${bR[1].toFixed(2)} L ${jR[0].toFixed(2)} ${jR[1].toFixed(2)} Z`;
  drawing.path(clipPoly, 'aid-clip', [jL, bL, bR, jR], 0.35);
  drawing.line([jawBack, handleEnd], 'aid-clip-rod');
  const xs = [jL[0], jR[0], bL[0], bR[0], handleEnd[0]];
  const ys = [jL[1], jR[1], bL[1], bR[1], handleEnd[1]];
  drawing.addDarkLineRect({
    x0: Math.min(...xs) - 0.5,
    y0: Math.min(...ys) - 0.5,
    x1: Math.max(...xs) + 0.5,
    y1: Math.max(...ys) + 0.5,
  });
  return handleEnd;
}

/** Draws a small hatched cardboard spacer under a raised part. */
function drawSpacerBlock(drawing: Drawing, partBox: Built['parts'][number]['box'], tableZ: number, map3: (p: V3) => Point, clip: Rect) {
  const gap = partBox[4] - tableZ;
  if (gap < 1.5) return;
  const cx = (partBox[0] + partBox[1]) * 0.5;
  const cy = (partBox[2] + partBox[3]) * 0.5;
  const hw = Math.min(4.5, (partBox[1] - partBox[0]) * 0.35);
  const pTop = map3([cx, cy, partBox[4]]);
  const pBot = map3([cx, cy, tableZ]);
  if (!ptInRect(pTop, clip) || !ptInRect(pBot, clip)) return;
  const sx = Math.max(2.2, Math.min(4.5, hw));
  const bx0 = Math.min(pTop[0], pBot[0]) - sx;
  const bx1 = Math.max(pTop[0], pBot[0]) + sx;
  const by0 = Math.min(pTop[1], pBot[1]);
  const by1 = Math.max(pTop[1], pBot[1]);
  if (by1 - by0 < 1.5) return;
  drawing.rect(bx0, by0, bx1 - bx0, by1 - by0, 'draft-tape-box');
  drawing.line([[bx0, by1], [bx1, by0]], 'draft-tape-hatch');
  drawing.addDarkLineRect({ x0: bx0, y0: by0, x1: bx1, y1: by1 });
}

/** Where the 9 mm steel block would sit for this anchor and offset, and its 2D box on the page. */
function metalBlockRect(anchor: V3, dx: number, dy: number, tableZ: number, map3: (p: V3) => Point): { box: [number, number, number, number, number, number]; rect: Rect } {
  const s = 9.0;
  const x0 = anchor[0] + dx, y0 = anchor[1] + dy;
  const z0 = Math.max(tableZ, anchor[2] - s * 0.5);
  const box: [number, number, number, number, number, number] = [x0, x0 + s, y0, y0 + s, z0, z0 + s];
  const pts: Point[] = [];
  for (const x of [box[0], box[1]]) for (const y of [box[2], box[3]]) for (const z of [box[4], box[5]]) pts.push(map3([x, y, z]));
  const xs = pts.map(q => q[0]), ys = pts.map(q => q[1]);
  return { box, rect: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) } };
}

/** Draws a shaded 3D square metal block sitting on the table beside the upright being held square (docs/BUILD-METHOD.md B). */
function drawSquareMetalBlock(
  drawing: Drawing,
  box: [number, number, number, number, number, number],
  map3: (p: V3) => Point,
  clip: Rect,
): Point | undefined {
  const [x0, x1, y0, y1, z0, z1] = box;
  const p = (x: number, y: number, z: number): Point => map3([x, y, z]);
  const corners2 = [
    p(x0, y0, z0), p(x1, y0, z0), p(x1, y1, z0), p(x0, y1, z0),
    p(x0, y0, z1), p(x1, y0, z1), p(x1, y1, z1), p(x0, y1, z1),
  ];
  const bx0 = Math.min(...corners2.map(c => c[0])), bx1 = Math.max(...corners2.map(c => c[0]));
  const by0 = Math.min(...corners2.map(c => c[1])), by1 = Math.max(...corners2.map(c => c[1]));
  if (bx0 < clip.x0 || bx1 > clip.x1 || by0 < clip.y0 || by1 > clip.y1) return undefined;
  const topFace = [p(x0, y0, z1), p(x1, y0, z1), p(x1, y1, z1), p(x0, y1, z1)];
  const frontFace = [p(x0, y0, z0), p(x1, y0, z0), p(x1, y0, z1), p(x0, y0, z1)];
  const sideFace = [p(x1, y0, z0), p(x1, y1, z0), p(x1, y1, z1), p(x1, y0, z1)];
  const polyD = (pts: Point[]) => `M ${pts.map(q => `${q[0].toFixed(2)} ${q[1].toFixed(2)}`).join(' L ')} Z`;
  drawing.path(polyD(frontFace), 'metal-block-side', frontFace, 0.3);
  drawing.path(polyD(sideFace), 'metal-block-side', sideFace, 0.3);
  drawing.path(polyD(topFace), 'metal-block-top', topFace, 0.3);
  drawBox3(drawing, [x0, x1, y0, y1, z0, z1], map3, 'metal-block-edge');
  drawing.addDarkLineRect({ x0: bx0, y0: by0, x1: bx1, y1: by1 });
  return p((x0 + x1) * 0.5, (y0 + y1) * 0.5, z1);
}

/** Collects ALL 3D points of the whole sculpture (parts + circuit wires + kinetic static/moving wires + belts). */
function allSculpturePoints(
  built: Built,
  pieces: Piece[],
  legConnections: LegConnection[],
  kineticPieces: NumberedKineticPiece[],
  kineticGuide?: KineticGuideModel,
): V3[] {
  const pts: V3[] = [];
  for (const bp of built.parts) {
    const [x0, x1, y0, y1, z0, z1] = bp.box;
    for (const x of [x0, x1]) for (const y of [y0, y1]) for (const z of [z0, z1]) pts.push([x, y, z]);
  }
  for (const p of pieces) pts.push(...p.corners);
  for (const l of legConnections) pts.push(...l.corners);
  for (const kp of kineticPieces) pts.push(...kp.corners);
  for (const bp of kineticGuide?.beltPaths ?? []) pts.push(...bp);
  for (const sw of kineticGuide?.softWires ?? []) for (const p of sw.paths) pts.push(...p);
  return pts;
}

/** Draws a crisp corner whole-sculpture locator inset showing where the zoomed step sits on the full sculpture. */
function drawWholePieceInset(
  drawing: Drawing,
  insetRect: Rect,
  cam: Camera,
  rawAll: V3[],
  pieces: Piece[],
  kineticPieces: NumberedKineticPiece[],
  focusBox2: Rect,
) {
  const all2 = rawAll.map(pt => project3(pt, cam));
  const wx0 = Math.min(...all2.map(p => p[0])), wx1 = Math.max(...all2.map(p => p[0]));
  const wy0 = Math.min(...all2.map(p => p[1])), wy1 = Math.max(...all2.map(p => p[1]));
  const iw = insetRect.x1 - insetRect.x0;
  const ih = insetRect.y1 - insetRect.y0;
  const ipad = 2.0;
  const sc = Math.min((iw - 2 * ipad) / Math.max(10, wx1 - wx0), (ih - 2 * ipad) / Math.max(10, wy1 - wy0));
  const ox = insetRect.x0 + (iw - (wx1 - wx0) * sc) * 0.5 - wx0 * sc;
  const oy = insetRect.y0 + (ih - (wy1 - wy0) * sc) * 0.5 - wy0 * sc;
  const mapIn = (pt: V3): Point => { const [px, py] = project3(pt, cam); return [px * sc + ox, py * sc + oy]; };

  drawing.rect(insetRect.x0, insetRect.y0, iw, ih, 'inset-bg');
  for (const p of pieces) drawing.line(p.corners.map(mapIn), 'inset-wire');
  for (const kp of kineticPieces) drawing.line(kp.corners.map(mapIn), 'inset-wire');

  const hx0 = Math.max(insetRect.x0 + 0.8, focusBox2.x0 * sc + ox);
  const hy0 = Math.max(insetRect.y0 + 0.8, focusBox2.y0 * sc + oy);
  const hx1 = Math.min(insetRect.x1 - 0.8, focusBox2.x1 * sc + ox);
  const hy1 = Math.min(insetRect.y1 - 0.8, focusBox2.y1 * sc + oy);
  if (hx1 > hx0 + 0.8 && hy1 > hy0 + 0.8) {
    drawing.rect(hx0, hy0, hx1 - hx0, hy1 - hy0, 'inset-focus');
  }
  drawing.addDarkLineRect(insetRect);
}

/** Draws a light ground-plane table cross (+) at a wire foot on the layout sheet. */
function drawTableCross3(drawing: Drawing, foot3: V3, map3: (p: V3) => Point, clip: Rect, armMm = 3.2) {
  const c = map3(foot3);
  if (!ptInRect(c, clip)) return;
  const xA = map3([foot3[0] - armMm, foot3[1], foot3[2]]);
  const xB = map3([foot3[0] + armMm, foot3[1], foot3[2]]);
  const yA = map3([foot3[0], foot3[1] - armMm, foot3[2]]);
  const yB = map3([foot3[0], foot3[1] + armMm, foot3[2]]);
  for (const seg of clipPolylineToRect([xA, xB], clip)) drawing.line(seg, 'table-cross');
  for (const seg of clipPolylineToRect([yA, yB], clip)) drawing.line(seg, 'table-cross');
  drawing.circle(c, 1.15, 'table-cross-ring');
}

/**
 * Step-by-step 3D CAD illustration:
 * - Cropped & zoomed to this step's pieces/parts/neighbours (fills >= 70% of the frame)
 * - Small corner inset of the whole sculpture showing where on it we are
 * - Colour wire hierarchy: plus red, ground black, other wires brass; new work strong, earlier work pale
 * - Real STEP mesh shaded line drawings (HLR) with polarity marks, table crosses, and carried-part ghosts
 * - Holding aids drawn (tape, metal block, third hand, spacers) + iron approach where tight
 * - Full collision-free label solver (zero overlap with labels, dots, arrows, inset, strictly inside frame)
 */
export function stepPictureDrawing(
  spec: Spec,
  built: Built,
  pieces: Piece[],
  legConnections: LegConnection[],
  step: Step,
  area: Area,
  meshes?: Record<string, PartMesh>,
  kineticPieces: NumberedKineticPiece[] = [],
  kineticGuide?: KineticGuideModel,
  parts: Parts = {},
): Drawing {
  if (step.mountedSample) return mountedCloseUpDrawing(spec, step, area, meshes ?? {}, kineticPieces);
  const drawing = new Drawing();
  const cam = chooseStepCamera(built, step, pieces, kineticPieces);
  const frame: Rect = { x0: 0, y0: 0, x1: area.width, y1: area.height };
  const clip: Rect = { x0: 1.0, y0: 1.0, x1: area.width - 1.0, y1: area.height - 1.0 };
  const tableZ = tableHeight(built);

  const priorPieceSet = new Set(step.priorPieces);
  const newPieceSet = new Set(step.pieces);
  const priorKSet = new Set(step.assembledKineticPieces ?? step.priorKineticPieces);
  const highlightKSet = new Set([...step.kineticPieces, ...(step.highlightKineticPieces ?? [])]);
  const priorPartSet = new Set(step.priorParts);
  const newPartSet = new Set([...step.newParts, ...(step.highlightParts ?? [])]);

  const showGhostAll = step.kind === 'prepare';
  const showFinishedBase = step.kind === 'power' || step.kind === 'bands';
  const isFlatPanelOnly = step.kind === 'panel';
  const isPanelJoinStep = Boolean(step.highlightKineticPieces?.length && step.assembledKineticPieces);

  // For repeated identical panels ("make 2", "make 8"), zoom cleanly onto ONE representative panel!
  const repPanelNums = step.kind === 'panel' && step.panel && (step.panelCount ?? 1) > 1
    ? new Set(step.panel.pieceNumbers)
    : undefined;
  const focusKSet = repPanelNums ?? highlightKSet;

  // Detect carried parts for short support posts (#5-#12) and stand legs (#24-#36), plus table feet
  const ghostPartSet = new Set<string>();
  const carriedPartSet = new Set<string>();
  const tableFeet3: V3[] = [];
  const addFootPt = (pt: V3) => {
    const f: V3 = [pt[0], pt[1], tableZ];
    if (!tableFeet3.some(q => Math.hypot(q[0] - f[0], q[1] - f[1]) < 0.8)) tableFeet3.push(f);
  };
  for (const p of pieces) {
    if (!newPieceSet.has(p.number)) continue;
    for (const j of p.joints) if (j.foot) addFootPt(j.point);
    for (const c of p.corners) if (c[2] <= tableZ + 0.6) addFootPt(c);
    if (p.kind === 'support') {
      const carried = supportedPartOf(p.corners, built, 18);
      if (carried) {
        carriedPartSet.add(carried.id);
        if (!priorPartSet.has(carried.id) && !newPartSet.has(carried.id)) ghostPartSet.add(carried.id);
      }
    }
  }
  for (const kp of kineticPieces) {
    if (!focusKSet.has(kp.number)) continue;
    if (!isFlatPanelOnly) {
      for (const c of kp.corners) if (c[2] <= tableZ + 0.6) addFootPt(c);
    }
    if (kp.unitId === 'circuit-stand') {
      const carried = supportedPartOf(kp.corners, built, 14);
      if (carried) {
        carriedPartSet.add(carried.id);
        if (!priorPartSet.has(carried.id) && !newPartSet.has(carried.id)) ghostPartSet.add(carried.id);
      }
    }
  }

  // 1. Collect focus 3D points (this step's pieces, parts, carried parts, table crosses, base panel on joins).
  const focusPts3: V3[] = [];
  const addBoxPts = (box: Built['parts'][number]['box']) => {
    const [bx0, bx1, by0, by1, bz0, bz1] = box;
    for (const x of [bx0, bx1]) for (const y of [by0, by1]) for (const z of [bz0, bz1]) focusPts3.push([x, y, z]);
  };
  for (const p of pieces) {
    if (newPieceSet.has(p.number)) focusPts3.push(...p.corners);
  }
  for (const kp of kineticPieces) {
    if (focusKSet.has(kp.number)) focusPts3.push(...kp.corners);
  }
  // On panel-join steps, frame BOTH the newly joined panel AND the earlier panels of this unit so the join is obvious!
  if (isPanelJoinStep) {
    for (const kp of kineticPieces) {
      if (kp.unitId === step.unitId && priorKSet.has(kp.number)) focusPts3.push(...kp.corners);
    }
  }
  for (const bp of built.parts) {
    if (newPartSet.has(bp.id) || carriedPartSet.has(bp.id)) addBoxPts(bp.box);
  }
  for (const f of tableFeet3) {
    focusPts3.push([f[0] - 2.5, f[1], f[2]], [f[0] + 2.5, f[1], f[2]], [f[0], f[1] - 2.5, f[2]], [f[0], f[1] + 2.5, f[2]]);
  }
  for (const l of step.newLegs) focusPts3.push(...l.corners);
  for (const dj of step.newDirectJoins ?? []) focusPts3.push(...dj.corners);
  if (repPanelNums && step.panel) focusPts3.push(...step.panel.flatJoints);
  else focusPts3.push(...step.joints);
  const rawAll = allSculpturePoints(built, pieces, legConnections, kineticPieces, kineticGuide);
  const circuitFocus3: V3[] = [
    ...pieces.filter(p => priorPieceSet.has(p.number) || newPieceSet.has(p.number)).flatMap(p => p.corners),
    ...kineticPieces.filter(kp => priorKSet.has(kp.number)).flatMap(kp => kp.corners),
    ...built.parts
      .filter(bp => priorPartSet.has(bp.id) || newPartSet.has(bp.id))
      .flatMap(({ box: [bx0, bx1, by0, by1, bz0, bz1] }): V3[] => [
        [bx0, by0, bz0], [bx1, by1, bz1], [bx0, by1, bz0], [bx1, by0, bz1],
      ]),
  ];
  const isCircuitTest = step.kind === 'check' && circuitFocus3.length > 0;
  const isWholeOverview = showGhostAll || step.kind === 'power' || step.kind === 'bands' || (!isCircuitTest && focusPts3.length === 0);
  const activeFocus3 = isCircuitTest ? circuitFocus3 : isWholeOverview ? rawAll : focusPts3;

  // Project focus & whole sculpture
  const whole2 = rawAll.map(pt => project3(pt, cam));
  const wx0 = Math.min(...whole2.map(p => p[0])), wx1 = Math.max(...whole2.map(p => p[0]));
  const wy0 = Math.min(...whole2.map(p => p[1])), wy1 = Math.max(...whole2.map(p => p[1]));

  const focus2 = activeFocus3.map(pt => project3(pt, cam));
  const rawFx0 = Math.min(...focus2.map(p => p[0])), rawFx1 = Math.max(...focus2.map(p => p[0]));
  const rawFy0 = Math.min(...focus2.map(p => p[1])), rawFy1 = Math.max(...focus2.map(p => p[1]));
  const rawSpanW = Math.max(2.0, rawFx1 - rawFx0);
  const rawSpanH = Math.max(2.0, rawFy1 - rawFy0);

  // Tight margin around the real subject so the actual drawn pieces/parts fill >= 75% of the frame!
  const padX = 3.2;
  const topReserve = cam.turned ? 5.6 : 2.8;
  const padBot = 2.8;
  const usableW = area.width - 2 * padX;
  const usableH = area.height - topReserve - padBot;

  const marginX = rawSpanW * 0.045;
  const marginY = rawSpanH * 0.045;
  const fx0 = rawFx0 - marginX, fx1 = rawFx1 + marginX;
  const fy0 = rawFy0 - marginY, fy1 = rawFy1 + marginY;

  const focusSpanW = Math.max(2.2, fx1 - fx0);
  const focusSpanH = Math.max(2.2, fy1 - fy0);
  const wholeSpanW = Math.max(10, wx1 - wx0);
  const wholeSpanH = Math.max(10, wy1 - wy0);
  const isZoomedIn = !isWholeOverview && !isFlatPanelOnly && (wholeSpanW > focusSpanW * 1.25 || wholeSpanH > focusSpanH * 1.25);

  const scale = Math.min(usableW / focusSpanW, usableH / focusSpanH);
  const offX = padX + (usableW - focusSpanW * scale) * 0.5 - fx0 * scale;
  const offY = topReserve + (usableH - focusSpanH * scale) * 0.5 - fy0 * scale;
  const map3 = (pt: V3): Point => { const [px, py] = project3(pt, cam); return [px * scale + offX, py * scale + offY]; };

  // Honest fill ratio measured from the UNPADDED real subject span inside the frame!
  const realDrawnW = rawSpanW * scale;
  const realDrawnH = rawSpanH * scale;
  const fillRatio = Math.max(realDrawnW / area.width, realDrawnH / area.height);

  drawing.includeBox(0, 0, area.width, area.height);
  drawing.setFrameRect(frame);
  drawing.setFillRatio(fillRatio);
  // The projection this picture was drawn with (world point -> printed mm): tests read a drawn dot back to the real
  // joint it sits on. Hidden shape, never printed.
  drawing.addShape('path', {
    d: 'M 0 0', class: 'step-view',
    'data-right': cam.right.join(' '), 'data-up': cam.up.join(' '),
    'data-scale': scale, 'data-off-x': offX, 'data-off-y': offY,
  }, [[0, 0]], 0);
  drawing.rect(0.3, 0.3, area.width - 0.6, area.height - 0.6, 'step-frame');

  // 1b. Table crosses on the ground plane under every foot placed in this step
  for (const f of tableFeet3) drawTableCross3(drawing, f, map3, clip);

  const labelReqs: LabelRequest[] = [];
  const labelLooks = new Map<string, string>();

  // 2. Ghost carried parts (for support posts & stand legs placed before their part) + prior parts & wires (pale)
  const drawClippedWire = (pts3: V3[], look: string, strokeW: number, recordDark: boolean) => {
    const segs = clipPolylineToRect(pts3.map(map3), clip);
    for (const s of segs) {
      drawing.line(s, look, { 'stroke-width': strokeW });
      if (recordDark) drawing.addSegmentRects(s, strokeW * 0.5 + 0.35, 'dark');
    }
  };
  if (!isFlatPanelOnly) {
    for (const bp of sortPartsBackToFront(built.parts, cam.forward)) {
      const sp = spec.parts.find(p => p.id === bp.id);
      if (ghostPartSet.has(bp.id)) {
        drawPart3(drawing, bp, cam.forward, map3, 'ghost-outline', meshes, 'ghost', clip, undefined, false, sp);
        const topMid = map3([(bp.box[0] + bp.box[1]) * 0.5, (bp.box[2] + bp.box[3]) * 0.5, bp.box[5]]);
        if (ptInRect(topMid, clip) && ghostPartSet.size <= 3) {
          const id = `ghost-${bp.id}`;
          labelReqs.push({ id, text: shortPartName(spec, bp.id, parts), anchor: topMid, preferred: [topMid[0], topMid[1] - 5.0], fontSizeMm: FONT_MM });
          labelLooks.set(id, 'ghost-part-label');
        }
      } else if (priorPartSet.has(bp.id) || showGhostAll || showFinishedBase) {
        drawPart3(drawing, bp, cam.forward, map3, 'prior-outline', meshes, 'prior', clip, undefined, false, sp);
        if (carriedPartSet.has(bp.id) && carriedPartSet.size <= 3) {
          const topMid = map3([(bp.box[0] + bp.box[1]) * 0.5, (bp.box[2] + bp.box[3]) * 0.5, bp.box[5]]);
          if (ptInRect(topMid, clip)) {
            const id = `carried-${bp.id}`;
            labelReqs.push({ id, text: shortPartName(spec, bp.id, parts), anchor: topMid, preferred: [topMid[0], topMid[1] - 5.0], fontSizeMm: FONT_MM });
            labelLooks.set(id, 'ghost-part-label');
          }
        }
      }
    }
    for (const piece of pieces) {
      if (priorPieceSet.has(piece.number) || showGhostAll || (showFinishedBase && piece.kind === 'signal')) {
        if (isCircuitTest && (piece.kind === 'pwr' || piece.kind === 'gnd')) continue;
        drawClippedWire(piece.corners, `prior-wire ${LOOKS[piece.colour]}`, Math.max(0.45, Math.min(0.85, piece.diameter * scale * 0.35)), false);
      }
    }
    for (const leg of step.priorLegs) {
      drawClippedWire(leg.corners, `prior-wire ${leg.kind}`, 0.45, false);
    }
    for (const kp of kineticPieces) {
      if (highlightKSet.has(kp.number)) continue;
      const asPrior = priorKSet.has(kp.number) || showGhostAll || showFinishedBase;
      if (asPrior) {
        drawClippedWire(kp.corners, `prior-wire ${LOOKS[kp.colour]}`, Math.max(0.45, Math.min(0.9, kp.wireDiameterMm * scale * 0.35)), false);
      }
    }
  }

  // Already-built joints in the zoomed view as small OPEN circles
  const priorJointPts: Point[] = [];
  if (!isFlatPanelOnly) {
    for (const piece of pieces) {
      if (!priorPieceSet.has(piece.number)) continue;
      for (const j of piece.joints) {
        if (j.foot) continue;
        const p2 = map3(j.point);
        if (!ptInRect(p2, clip)) continue;
        if (priorJointPts.some(q => Math.hypot(q[0] - p2[0], q[1] - p2[1]) < 1.5)) continue;
        priorJointPts.push(p2);
        drawing.circle(p2, 0.85, 'prior-joint');
      }
    }
  }

  // 3. New parts as clean shaded HLR line drawings of their REAL mesh + polarity marks + first-appearance short names
  for (const bp of sortPartsBackToFront(built.parts, cam.forward)) {
    if (!newPartSet.has(bp.id)) continue;
    const sp = spec.parts.find(p => p.id === bp.id);
    drawPart3(drawing, bp, cam.forward, map3, 'part-sil-new', meshes, 'new', clip, 'part-crease-new', true, sp);
    drawPartPolarityMarks(drawing, bp, sp, built, parts, spec, map3, clip);
    const topMid = map3([(bp.box[0] + bp.box[1]) * 0.5, (bp.box[2] + bp.box[3]) * 0.5, bp.box[5]]);
    if (ptInRect(topMid, clip)) {
      const id = `part-${bp.id}`;
      labelReqs.push({
        id,
        text: shortPartName(spec, bp.id, parts),
        anchor: topMid,
        preferred: [topMid[0], topMid[1] - 6.0],
        fontSizeMm: FONT_MM,
      });
      labelLooks.set(id, 'part-name-label');
    }
  }
  // Polarity marks on visible prior polarized parts when wiring them
  if (!isFlatPanelOnly) {
    for (const bp of built.parts) {
      if (!priorPartSet.has(bp.id)) continue;
      const sp = spec.parts.find(p => p.id === bp.id);
      if (
        sp &&
        (sp.type === 'ne555' ||
          sp.type === 'led' ||
          sp.type.startsWith('kc-led-') ||
          sp.type === 'ecap' ||
          sp.type === 'kc-batteryholder-18650' ||
          sp.type === 'holder-18650-open' ||
          sp.type.startsWith('cell18650-'))
      ) {
        drawPartPolarityMarks(drawing, bp, sp, built, parts, spec, map3, clip);
      }
    }
  }

  // 3b. Square metal block: drawn behind the wires, and only where it covers none of this step's highlighted pieces.
  if (step.showSquareBlock || step.holdingAid === 'block') {
    const rectOf = (pts3: V3[], pad: number): Rect => {
      const pts = pts3.map(map3);
      return { x0: Math.min(...pts.map(q => q[0])) - pad, y0: Math.min(...pts.map(q => q[1])) - pad, x1: Math.max(...pts.map(q => q[0])) + pad, y1: Math.max(...pts.map(q => q[1])) + pad };
    };
    const clear: Rect[] = [];
    for (const p of pieces) if (newPieceSet.has(p.number)) clear.push(rectOf(p.corners, 1.2));
    for (const kp of kineticPieces) if (focusKSet.has(kp.number)) clear.push(rectOf(kp.corners, 1.2));
    for (const leg of step.newLegs) clear.push(rectOf(leg.corners, 1.2));
    for (const dj of step.newDirectJoins ?? []) clear.push(rectOf(dj.corners, 1.2));
    for (const bp of built.parts) {
      const [bx0, bx1, by0, by1, bz0, bz1] = bp.box;
      if (newPartSet.has(bp.id)) clear.push(rectOf([[bx0, by0, bz0], [bx1, by1, bz1]], 1.2));
    }
    const anchors: V3[] = [];
    for (const q of step.joints) anchors.push(q);
    for (const kp of kineticPieces) if (focusKSet.has(kp.number)) for (const c of kp.corners) anchors.push(c);
    for (const p of pieces) if (newPieceSet.has(p.number)) for (const c of p.corners) anchors.push(c);
    for (const kp of kineticPieces) if (focusKSet.has(kp.number)) for (const c of kp.corners) anchors.push(c);
    const offsets: [number, number][] = [[1.8, -4.5], [-10.8, -4.5], [1.8, 4.5], [-10.8, 4.5], [1.8, -9], [-10.8, -9], [1.8, 9], [-10.8, 9], [12, -4.5], [-21, -4.5], [12, 4.5], [-21, 4.5]];
    const overlaps = (a: Rect, b: Rect) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
    let placedBox: [number, number, number, number, number, number] | undefined;
    for (const anchor of anchors) {
      for (const [dx, dy] of offsets) {
        const { box, rect } = metalBlockRect(anchor, dx, dy, tableZ, map3);
        if (rect.x0 < clip.x0 || rect.x1 > clip.x1 || rect.y0 < clip.y0 || rect.y1 > clip.y1) continue;
        if (clear.some(other => overlaps(rect, other))) continue;
        placedBox = box;
        break;
      }
      if (placedBox) break;
    }
    if (placedBox) {
      const topPt = drawSquareMetalBlock(drawing, placedBox, map3, clip);
      if (topPt) {
        labelReqs.push({ id: 'sq-block', text: 'metal block', anchor: topPt, preferred: [topPt[0] + 10, topPt[1] - 5], fontSizeMm: FONT_MM });
        labelLooks.set('sq-block', 'aid-label');
      }
    }
  }

  // 4. New circuit wires in strong net colour (plus = red, ground = black, other = brass; dashed for sleeved 24 AWG)
  const flatNewSegments: { mid: Point; tangent: Point; dia: number }[] = [];
  for (const piece of pieces) {
    const highlight =
      newPieceSet.has(piece.number) ||
      ((showFinishedBase || isCircuitTest) && (piece.kind === 'pwr' || piece.kind === 'gnd') && (priorPieceSet.has(piece.number) || showFinishedBase));
    if (!highlight) continue;
    const wCls = piece.insulated ? `new-wire ${LOOKS[piece.colour]} sleeved` : `new-wire ${LOOKS[piece.colour]}`;
    const sw = Math.max(0.95, Math.min(1.65, piece.diameter * scale * 0.55));
    drawClippedWire(piece.corners, wCls, sw, true);
    const pts = piece.corners.map(map3);
    if (pts.length >= 2) {
      const midIdx = Math.floor((pts.length - 1) / 2);
      const a = pts[midIdx], b = pts[midIdx + 1];
      const mid: Point = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) >= 10 && ptInRect(mid, clip)) {
        flatNewSegments.push({ mid, tangent: [b[0] - a[0], b[1] - a[1]], dia: piece.diameter });
      }
      if (newPieceSet.has(piece.number)) {
        const anchor = ptInRect(mid, clip) ? mid : pts.find(q => ptInRect(q, clip)) ?? mid;
        if (ptInRect(anchor, clip)) {
          const id = `sp-${piece.number}`;
          labelReqs.push({ id, text: `#${piece.number}`, anchor, preferred: [anchor[0], anchor[1] - 5.0], fontSizeMm: FONT_MM });
          labelLooks.set(id, 'step-piece-num');
        }
      }
    }
  }
  for (const leg of step.newLegs) {
    drawClippedWire(leg.corners, `new-leg-draft ${leg.kind}`, 0.9, true);
  }
  for (const dj of step.newDirectJoins ?? []) {
    if (dj.corners.length >= 2) drawClippedWire(dj.corners, 'new-leg-draft', 0.9, true);
  }

  // 5. New kinetic wires in strong brass
  const kToLabel: NumberedKineticPiece[] = [];
  for (const kp of kineticPieces) {
    if (!focusKSet.has(kp.number)) continue;
    const sw = Math.max(0.95, Math.min(1.65, kp.wireDiameterMm * scale * 0.55));
    drawClippedWire(kp.corners, `new-wire ${LOOKS[kp.colour]}`, sw, true);
    kToLabel.push(kp);
    const pts = kp.corners.map(map3);
    if (pts.length >= 2) {
      const midIdx = Math.floor((pts.length - 1) / 2);
      const a = pts[midIdx], b = pts[midIdx + 1];
      const mid: Point = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) >= 10 && ptInRect(mid, clip)) {
        flatNewSegments.push({ mid, tangent: [b[0] - a[0], b[1] - a[1]], dia: kp.wireDiameterMm });
      }
    }
  }
  for (const kp of kToLabel.slice(0, 6)) {
    const pts = kp.corners.map(map3);
    const mid = pts[Math.floor(pts.length / 2)];
    const anchor = ptInRect(mid, clip) ? mid : pts.find(q => ptInRect(q, clip));
    if (!anchor) continue;
    const id = `sk-${kp.number}`;
    labelReqs.push({ id, text: `#${kp.number}`, anchor, preferred: [anchor[0], anchor[1] - 5.0], fontSizeMm: FONT_MM });
    labelLooks.set(id, 'step-piece-num');
  }
  if (repPanelNums && (step.panelCount ?? 1) > 1 && kToLabel.length > 0) {
    const anchor = map3(kToLabel[0].corners[0]);
    if (ptInRect(anchor, clip)) {
      labelReqs.push({ id: 'make-n', text: `make ${step.panelCount}`, anchor, preferred: [anchor[0] + 10, anchor[1] - 7], fontSizeMm: FONT_MM });
      labelLooks.set('make-n', 'draft-make-n');
    }
  }

  // 6. Soft leads & belts on bands / power / prepare steps
  if (kineticGuide && (step.kind === 'bands' || step.kind === 'power' || showGhostAll)) {
    const beltCls = step.kind === 'bands' ? 'new-wire sleeved' : 'prior-wire';
    for (const bp of kineticGuide.beltPaths) drawClippedWire(bp, beltCls, step.kind === 'bands' ? 1.2 : 0.7, step.kind === 'bands');
    for (const sw of kineticGuide.softWires) {
      sw.paths.forEach((p, i) => {
        const colour = sw.colours?.[i];
        // A coloured lead (the red and black motor leads) shows in its own colour on every step that draws it, the
        // finished run step included: red for plus, black for ground, never the brass of a belt.
        const cls = colour ? `${step.kind === 'bands' ? 'new-wire' : 'prior-wire'} ${LOOKS[colour]}${step.kind === 'bands' ? ' sleeved' : ''}` : beltCls;
        drawClippedWire(p, cls, 0.95, step.kind === 'bands');
      });
    }
  }

  // 7. Holding aids DRAWN (not only named!): tape tabs, square metal block, third hand clip, cardboard spacers
  if (step.holdingAid === 'tape' || step.kind === 'panel') {
    for (const seg of flatNewSegments.slice(0, 2)) {
      drawDraftingTapeTab(drawing, seg.mid, seg.tangent, seg.dia);
      drawing.addDarkLineRect({ x0: seg.mid[0] - 3.5, y0: seg.mid[1] - 3.5, x1: seg.mid[0] + 3.5, y1: seg.mid[1] + 3.5 });
    }
  }
  if (step.holdingAid === 'third-hand' && flatNewSegments.length > 0) {
    const clipEnd = drawThirdHandClip(drawing, flatNewSegments[0].mid, flatNewSegments[0].tangent, clip);
    if (clipEnd) {
      labelReqs.push({ id: 'third-hand', text: 'third hand', anchor: clipEnd, preferred: [clipEnd[0] + 8, clipEnd[1] - 4], fontSizeMm: FONT_MM });
      labelLooks.set('third-hand', 'aid-label');
    }
  }
  if (step.holdingAid === 'spacers') {
    const raisedPart = built.parts.find(bp => newPartSet.has(bp.id) && bp.box[4] - tableZ >= 1.5);
    if (raisedPart) drawSpacerBlock(drawing, raisedPart.box, tableZ, map3, clip);
  }

  // 8. Motion arrows (recorded in arrowRects so NO label ever touches an arrow!)
  if (step.arrows?.length) {
    drawMotionArrows(drawing, step.arrows, map3, clip);
  }

  // 9. Joints soldered IN THIS STEP: small filled black circle on crisp white halo (recorded in dotRects!)
  const activeJoints = repPanelNums && step.panel ? step.panel.flatJoints : step.joints;
  const drawnStepJoints: V3[] = [];
  // Every joint the step makes (a wheel step has 60+ joints: the spinner wires, the eyes, the spokes): all are drawn.
  for (const j of activeJoints) {
    const pt = map3(j);
    if (!ptInRect(pt, clip)) continue;
    drawnStepJoints.push(j);
    drawing.circle(pt, 1.6, 'joint-halo');
    drawing.circle(pt, 1.0, 'step-joint-dot');
    drawing.addDotRect({ x0: pt[0] - 1.75, y0: pt[1] - 1.75, x1: pt[0] + 1.75, y1: pt[1] + 1.75 });
  }

  // 10. Soldering iron direction of approach where clearance is tight (body within 14 mm of a joint)
  if (drawnStepJoints.length > 0 && (step.kind === 'solder' || step.kind === 'parts' || step.kind === 'motor' || step.kind === 'raise')) {
    const visibleObbs: PartObb[] = built.parts
      .filter(p => (priorPartSet.has(p.id) || newPartSet.has(p.id)) && parts[p.type])
      .map(p => makePartObb(p.id, p.pos, p.rot, parts[p.type], meshes?.[p.type]));
    if (visibleObbs.length > 0) {
      let ironDrawn = 0;
      for (const j of drawnStepJoints) {
        if (ironDrawn >= 1) break;
        const dir = tightJointIronApproach(j, visibleObbs, tableZ);
        if (dir && drawIronApproachIcon(drawing, j, dir, map3, clip)) ironDrawn++;
      }
    }
  }

  // 11. Small whole-piece locator inset in the emptiest corner when zoomed in!
  let insetRect: Rect | undefined;
  if (isZoomedIn) {
    const insetW = 21.0, insetH = 15.0, margin = 1.6;
    const cornerCands: Rect[] = [
      { x0: area.width - insetW - margin, y0: area.height - insetH - margin, x1: area.width - margin, y1: area.height - margin },
      { x0: margin, y0: area.height - insetH - margin, x1: margin + insetW, y1: area.height - margin },
      { x0: margin, y0: topReserve + 0.5, x1: margin + insetW, y1: topReserve + 0.5 + insetH },
      { x0: area.width - insetW - margin, y0: topReserve + 0.5, x1: area.width - margin, y1: topReserve + 0.5 + insetH },
    ];
    const focusPtsDrawn = activeFocus3.map(map3);
    let bestCorner = cornerCands[0];
    let bestHits = Infinity;
    for (const cr of cornerCands) {
      const hits = focusPtsDrawn.filter(p => ptInRect(p, cr)).length;
      if (hits < bestHits) { bestHits = hits; bestCorner = cr; }
    }
    insetRect = bestCorner;
    drawWholePieceInset(drawing, insetRect, cam, rawAll, pieces, kineticPieces, { x0: fx0, y0: fy0, x1: fx1, y1: fy1 });
  }

  // 12. Real label placement solver: zero collisions with labels, dots, arrows, inset; strictly inside frame; white halo!
  if (cam.turned) {
    labelReqs.unshift({
      id: 'turned',
      text: 'Turned view',
      anchor: [area.width - 14.0, 3.3],
      preferred: [area.width - 14.0, 3.3],
      fontSizeMm: FONT_MM,
    });
    labelLooks.set('turned', 'turn-note');
  }
  if (labelReqs.length) {
    const hardObstacles: Rect[] = [
      ...drawing.dotRects,
      ...drawing.arrowRects,
      ...(insetRect ? [insetRect] : []),
    ];
    const placed = solveLabelPlacement(labelReqs, {
      frame: { x0: 1.0, y0: 1.0, x1: area.width - 1.0, y1: area.height - 1.0 },
      existing: [],
      minGapMm: 1.35,
      hardObstacles,
      softObstacles: drawing.darkLineRects,
      hardGapMm: 0.7,
      softGapMm: 0.5,
      forceLeader: false,
    });
    for (const lb of placed) {
      if (lb.id === 'turned') lb.leader = undefined;
      drawing.placedLabel(lb, labelLooks.get(lb.id) ?? 'step-piece-num');
    }
  }

  return drawing;
}

/* -------------------------------------------------------------------------- */
/* 7. Reference diagrams: 555 chip notch & pin numbers + LED polarity         */
/* -------------------------------------------------------------------------- */

/**
 * The bench close-up of ONE seat / blade that carries a light stick: that body's own wires in strong brass (each
 * numbered), the light stick and its resistor solid like a new part, every piece of the body labelled, + and - at
 * the stick's ends, and "8 the same". Nothing else of the wheel is drawn: this is the one seat in your hand.
 */
function mountedCloseUpDrawing(
  spec: Spec,
  step: Step,
  area: Area,
  meshes: Record<string, PartMesh>,
  kineticPieces: NumberedKineticPiece[],
): Drawing {
  const drawing = new Drawing();
  const sample = step.mountedSample!;
  const clip: Rect = { x0: 1.0, y0: 1.0, x1: area.width - 1.0, y1: area.height - 1.0 };
  const frame: Rect = { x0: 0, y0: 0, x1: area.width, y1: area.height };
  const kps = sample.pieces.map(n => kineticPieces.find(k => k.number === n)).filter((k): k is NumberedKineticPiece => Boolean(k));
  const span3: V3[] = [...kps.flatMap(k => k.corners), ...sample.items.map(it => it.pos)];
  // The surface the seat lies on, from the wires bent out of a straight line (their corner triangles): seen square on
  // to it, the seat in your hand lies flat with every wire apart.
  const normals: V3[] = [];
  for (const k of kps) {
    const a: V3 = sub(k.corners[k.corners.length - 1], k.corners[0]);
    const c: V3 = sub(k.corners[Math.floor((k.corners.length - 1) / 2)], k.corners[0]);
    const n = cross(a, c);
    const nl = Math.hypot(n[0], n[1], n[2]);
    if (nl > 0.5) normals.push([n[0] / nl, n[1] / nl, n[2] / nl]);
  }
  let cam = CAMERAS[0];
  if (normals.length > 0) {
    const sum = normals.reduce<V3>((s, n) => plus(s, n), [0, 0, 0]);
    const sl = Math.hypot(sum[0], sum[1], sum[2]);
    if (sl > 0.3) {
      const planeNormal: V3 = [sum[0] / sl, sum[1] / sl, sum[2] / sl];
      let bestDot = -1;
      for (const c of CAMERAS) {
        const d = Math.abs(c.forward[0] * planeNormal[0] + c.forward[1] * planeNormal[1] + c.forward[2] * planeNormal[2]);
        if (d > bestDot) { bestDot = d; cam = c; }
      }
    }
  }
  // Frame the one seat: its wires and the stick's and resistor's real bodies (the mesh corners' box is enough).
  const pts3: V3[] = [...span3];
  for (const it of sample.items) {
    const mesh = meshes[it.type];
    if (!mesh) throw new Error(`No model loaded for ${it.name} (${it.type}), so its step picture would be empty.`);
    for (const i of [0, 1, 2]) {
      const vals: number[] = [];
      for (let v = i; v < mesh.pos.length; v += 3) vals.push(mesh.pos[v]);
      if (vals.length === 0) continue;
      for (const v of [Math.min(...vals), Math.max(...vals)]) {
        const w = rotPt(it.rot, [i === 0 ? v : 0, i === 1 ? v : 0, i === 2 ? v : 0]);
        pts3.push([it.pos[0] + w[0], it.pos[1] + w[1], it.pos[2] + w[2]]);
      }
    }
  }
  const pts2 = pts3.map(p => project3(p, cam));
  const fx0 = Math.min(...pts2.map(p => p[0])), fx1 = Math.max(...pts2.map(p => p[0]));
  const fy0 = Math.min(...pts2.map(p => p[1])), fy1 = Math.max(...pts2.map(p => p[1]));
  const padX = 9.0, padY = 8.0;
  const scale = Math.min((area.width - 2 * padX) / Math.max(2, fx1 - fx0), (area.height - 2 * padY) / Math.max(2, fy1 - fy0));
  const offX = (area.width - (fx1 - fx0) * scale) * 0.5 - fx0 * scale;
  const offY = (area.height - (fy1 - fy0) * scale) * 0.5 - fy0 * scale;
  const map3 = (pt: V3): Point => { const [px, py] = project3(pt, cam); return [px * scale + offX, py * scale + offY]; };

  drawing.includeBox(0, 0, area.width, area.height);
  drawing.setFrameRect(frame);
  drawing.setFillRatio(Math.max((fx1 - fx0) * scale / area.width, (fy1 - fy0) * scale / area.height));
  drawing.rect(0.3, 0.3, area.width - 0.6, area.height - 0.6, 'step-frame');
  const labelReqs: LabelRequest[] = [];
  const labelLooks = new Map<string, string>();
  const addLabel = (id: string, text: string, anchor: Point, preferred: Point, look: string) => {
    labelReqs.push({ id, text, anchor, preferred, fontSizeMm: FONT_MM });
    labelLooks.set(id, look);
  };

  // The seat's own wires in strong brass.
  for (const kp of kps) {
    const sw = Math.max(0.95, Math.min(1.8, kp.wireDiameterMm * scale * 0.6));
    for (const s of clipPolylineToRect(kp.corners.map(map3), clip)) {
      drawing.line(s, `new-wire ${LOOKS[kp.colour]}`, { 'stroke-width': sw });
      drawing.addSegmentRects(s, sw * 0.5 + 0.35, 'dark');
    }
  }
  // The light stick and its resistor solid, like new parts in the other steps.
  for (const it of [...sample.items].reverse()) {
    const sp = spec.parts.find(p => p.id === it.id) ?? ({ id: it.id, type: it.type, label: it.label } as Spec['parts'][number]);
    const placed = { id: it.id, type: it.type, pos: it.pos, rot: it.rot, box: [0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number] };
    drawPart3(drawing, placed, cam.forward, map3, 'part-sil-new', meshes, 'new', clip, 'part-crease-new', true, sp);
  }
  // Wire numbers: one label per wire, on its longest drawn run.
  for (const kp of kps) {
    let best: { mid: Point; len: number } | undefined;
    const pts = kp.corners.map(map3);
    for (let i = 1; i < pts.length; i++) {
      const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      const mid: Point = [(pts[i][0] + pts[i - 1][0]) * 0.5, (pts[i][1] + pts[i - 1][1]) * 0.5];
      if (ptInRect(mid, clip) && (!best || l > best.len)) best = { mid, len: l };
    }
    if (!best) continue;
    addLabel(`sk-${kp.number}`, `#${kp.number}`, best.mid, [best.mid[0] + 4, best.mid[1] - 5], 'step-piece-num');
  }
  // Part names and + / - marks at the stick's and resistor's ends.
  for (const it of sample.items) {
    const anchor = map3(it.pos);
    addLabel(`mounted-${it.id}`, it.name, anchor, [anchor[0], anchor[1] - 6.5], 'part-name-label');
    for (const end of it.ends) {
      const p = map3(end.at);
      if (!ptInRect(p, clip)) continue;
      if (end.plus) drawPlusGlyph(drawing, p, 1.25);
      else drawMinusGlyph(drawing, p, 1.25);
    }
  }
  if (sample.same > 1) {
    const anchor = map3(sample.items[0].pos);
    addLabel('mounted-same', `${sample.same} the same`, anchor, [anchor[0] + 12, anchor[1] + 7], 'part-name-label');
  }
  if (labelReqs.length) {
    const placed = solveLabelPlacement(labelReqs, {
      frame: { x0: 1.0, y0: 1.0, x1: area.width - 1.0, y1: area.height - 1.0 },
      existing: [],
      minGapMm: 1.35,
      hardObstacles: drawing.dotRects,
      softObstacles: drawing.darkLineRects,
      hardGapMm: 0.7,
      softGapMm: 0.5,
      forceLeader: false,
    });
    for (const lb of placed) drawing.placedLabel(lb, labelLooks.get(lb.id) ?? 'step-piece-num');
  }
  return drawing;
}

export function chipPinoutDrawing(): Drawing {
  const d = new Drawing();
  const w = 94, h = 34;
  d.includeBox(0, 0, w, h);
  d.setFrameRect({ x0: 0, y0: 0, x1: w, y1: h });
  d.text([w * 0.5, 2.8], '555 timer chip: top view (notch at top)', 'diagram-title', FONT_MM, 'middle', 't-555');

  const bx = 37, by = 6.8, bw = 20, bh = 25;
  d.rect(bx, by, bw, bh, 'chip-body');
  d.path(`M ${(bx + bw * 0.5 - 3).toFixed(2)} ${by} A 3 3 0 0 0 ${(bx + bw * 0.5 + 3).toFixed(2)} ${by}`, 'chip-notch-arc', [[bx + bw * 0.5, by + 3]], 1);
  d.circle([bx + 3.2, by + 3.6], 0.9, 'pin');
  d.addDotRect({ x0: bx + 2.1, y0: by + 2.5, x1: bx + 4.3, y1: by + 4.7 });

  const leftPins = ['1 Ground', '2 Trigger', '3 Output', '4 Reset'];
  const rightPins = ['8 Plus (+)', '7 Discharge', '6 Threshold', '5 Control'];
  for (let i = 0; i < 4; i++) {
    const py = by + 3.6 + i * 5.9;
    d.rect(bx - 3, py - 0.85, 3, 1.7, 'chip-pin');
    d.text([bx - 4.5, py], leftPins[i], 'diagram-label', FONT_MM, 'end', `l${i}`);
    d.rect(bx + bw, py - 0.85, 3, 1.7, 'chip-pin');
    d.text([bx + bw + 4.5, py], rightPins[i], 'diagram-label', FONT_MM, 'start', `r${i}`);
  }
  return d;
}

export function ledPolarityDrawing(): Drawing {
  const d = new Drawing();
  const w = 108, h = 34;
  d.includeBox(0, 0, w, h);
  d.setFrameRect({ x0: 0, y0: 0, x1: w, y1: h });
  d.text([w * 0.5, 2.8], 'LED polarity: long leg is plus (+)', 'diagram-title', FONT_MM, 'middle', 't-led');

  const cx = 44;
  // Dome and rim; the long (red, plus) leg leaves the left of the body, the short (black, minus) leg the right.
  d.path(`M ${cx - 4.5} 14.5 V 10.5 A 4.5 4.5 0 0 1 ${cx + 4.5} 10.5 V 14.5 Z`, 'led-body', [[cx - 4.5, 6], [cx + 4.5, 14.5]], 1);
  d.rect(cx - 5.6, 14.5, 11.2, 1.8, 'led-body');
  d.line([[cx - 2.0, 16.3], [cx - 2.0, 31.5]], 'wire pwr', { 'stroke-width': 0.9 });
  d.line([[cx + 2.0, 16.3], [cx + 2.0, 25.5]], 'wire gnd', { 'stroke-width': 0.9 });

  // The plus label sits on the same side as the long leg, the two minus labels on the short leg's side.
  d.text([cx - 4.0, 31.2], 'Long leg = plus (+)', 'diagram-label', FONT_MM, 'end', 'led-plus');
  d.text([cx + 7.5, 25.2], 'Short leg = minus (-)', 'diagram-label', FONT_MM, 'start', 'led-minus');
  d.text([cx + 7.5, 18.2], 'Flat side on rim = minus (-)', 'diagram-label', FONT_MM, 'start', 'led-flat');
  return d;
}

/* -------------------------------------------------------------------------- */
/* 8. Full-sculpture Cover Picture + Three-Side Finished Views                */
/* -------------------------------------------------------------------------- */

function drawFullKineticOverlay(
  drawing: Drawing,
  kineticPieces: NumberedKineticPiece[],
  kineticGuide: KineticGuideModel | undefined,
  map3: (pt: V3) => Point,
  scale: number,
  includeArrows: boolean,
  clip?: Rect,
) {
  for (const kp of kineticPieces) {
    drawing.line(kp.corners.map(map3), `wire ${LOOKS[kp.colour]}`, { 'stroke-width': Math.max(0.7, Math.min(1.8, kp.wireDiameterMm * scale * 0.6)) });
  }
  if (kineticGuide) {
    for (const bp of kineticGuide.beltPaths) {
      drawing.line(bp.map(map3), 'belt-wire', { 'stroke-width': Math.max(0.9, 1.3 * scale * 0.5) });
    }
    for (const sw of kineticGuide.softWires) {
      sw.paths.forEach((p, i) => drawing.line(p.map(map3), sw.colours?.[i] ? `wire ${LOOKS[sw.colours[i]]}` : 'belt-wire', { 'stroke-width': 0.85 }));
    }
    for (const led of kineticGuide.mountedLeds) {
      const p2 = map3(led.position);
      drawing.circle(p2, 1.4, 'step-joint-dot');
      drawing.addDotRect({ x0: p2[0] - 1.5, y0: p2[1] - 1.5, x1: p2[0] + 1.5, y1: p2[1] + 1.5 });
    }
    if (includeArrows && kineticGuide.arrows.length) {
      drawMotionArrows(drawing, kineticGuide.arrows, map3, clip);
    }
  }
}

export function pictureOf(
  built: Built,
  pieces: Piece[],
  legConnections: LegConnection[] = [],
  area: Area = { width: 136, height: 74 },
  meshes?: Record<string, PartMesh>,
  kineticPieces: NumberedKineticPiece[] = [],
  kineticGuide?: KineticGuideModel,
  spec?: Spec,
): Drawing {
  const drawing = new Drawing();
  const cam = CAMERAS[0];
  const rawAll = allSculpturePoints(built, pieces, legConnections, kineticPieces, kineticGuide);
  const allPts = rawAll.map(pt => project3(pt, cam));

  const x0 = Math.min(...allPts.map(p => p[0])), x1 = Math.max(...allPts.map(p => p[0]));
  const y0 = Math.min(...allPts.map(p => p[1])), y1 = Math.max(...allPts.map(p => p[1]));
  const pad = 4;
  const scale = Math.min((area.width - 2 * pad) / Math.max(10, x1 - x0), (area.height - 2 * pad) / Math.max(10, y1 - y0));
  const offX = (area.width - (x1 - x0) * scale) * 0.5 - x0 * scale;
  const offY = (area.height - (y1 - y0) * scale) * 0.5 - y0 * scale;
  const map3 = (pt: V3): Point => { const [px, py] = project3(pt, cam); return [px * scale + offX, py * scale + offY]; };

  const frame: Rect = { x0: 0, y0: 0, x1: area.width, y1: area.height };
  drawing.includeBox(0, 0, area.width, area.height);
  drawing.setFrameRect(frame);
  for (const bp of sortPartsBackToFront(built.parts, cam.forward)) {
    const sp = spec?.parts.find(p => p.id === bp.id);
    drawPart3(drawing, bp, cam.forward, map3, 'part-sil-cover', meshes, 'cover', frame, 'part-crease-cover', false, sp);
  }
  for (const piece of pieces) {
    drawing.line(piece.corners.map(map3), `wire ${LOOKS[piece.colour]}`, { 'stroke-width': Math.max(0.65, Math.min(1.5, piece.diameter * scale * 0.52)) });
  }
  for (const leg of legConnections) {
    drawing.line(leg.corners.map(map3), `new-leg ${leg.kind}`, { 'stroke-width': 0.6 });
  }
  drawFullKineticOverlay(drawing, kineticPieces, kineticGuide, map3, scale, true, frame);
  return drawing;
}

/** Final page: the complete finished sculpture from three sides (Front, Right side, Top) at one shared scale. */
export function threeSideViewsDrawing(
  built: Built,
  pieces: Piece[],
  legConnections: LegConnection[],
  pageArea: Area,
  meshes?: Record<string, PartMesh>,
  kineticPieces: NumberedKineticPiece[] = [],
  kineticGuide?: KineticGuideModel,
  spec?: Spec,
): Drawing {
  const d = new Drawing();
  const views: { title: string; viewDir: V3; proj: (pt: V3) => Point }[] = [
    { title: 'Front view', viewDir: [0, -1, 0], proj: ([x, , z]) => [x, -z] },
    { title: 'Right side view', viewDir: [1, 0, 0], proj: ([, y, z]) => [y, -z] },
    { title: 'Top view (seen from above)', viewDir: [0, 0, 1], proj: ([x, y]) => [x, -y] },
  ];

  const gap = 8;
  const topRowH = (pageArea.height - gap) * 0.48;
  const halfW = (pageArea.width - gap) * 0.5;
  const panels: { title: string; viewDir: V3; proj: (pt: V3) => Point; rect: Rect }[] = [
    { ...views[0], rect: { x0: 0, y0: 0, x1: halfW, y1: topRowH } },
    { ...views[1], rect: { x0: halfW + gap, y0: 0, x1: pageArea.width, y1: topRowH } },
    { ...views[2], rect: { x0: 0, y0: topRowH + gap, x1: pageArea.width, y1: pageArea.height } },
  ];

  const allCorners3 = allSculpturePoints(built, pieces, legConnections, kineticPieces, kineticGuide);

  let sharedScale = Infinity;
  for (const panel of panels) {
    const pts = allCorners3.map(panel.proj);
    const w = Math.max(10, Math.max(...pts.map(p => p[0])) - Math.min(...pts.map(p => p[0])));
    const h = Math.max(10, Math.max(...pts.map(p => p[1])) - Math.min(...pts.map(p => p[1])));
    const pw = panel.rect.x1 - panel.rect.x0 - 10;
    const ph = panel.rect.y1 - panel.rect.y0 - 16;
    sharedScale = Math.min(sharedScale, pw / w, ph / h);
  }
  sharedScale = Math.min(sharedScale, 3.0);

  d.includeBox(0, 0, pageArea.width, pageArea.height);
  d.setFrameRect({ x0: 0, y0: 0, x1: pageArea.width, y1: pageArea.height });
  for (const panel of panels) {
    const { rect, viewDir, proj, title } = panel;
    d.rect(rect.x0 + 0.3, rect.y0 + 0.3, rect.x1 - rect.x0 - 0.6, rect.y1 - rect.y0 - 0.6, 'step-frame');
    d.text([rect.x0 + 4, rect.y0 + 4.5], title, 'diagram-title', TITLE_FONT_MM, 'start', `v-${title}`);

    const pts = allCorners3.map(proj);
    const bx0 = Math.min(...pts.map(p => p[0])), bx1 = Math.max(...pts.map(p => p[0]));
    const by0 = Math.min(...pts.map(p => p[1])), by1 = Math.max(...pts.map(p => p[1]));
    const innerTop = rect.y0 + 10;
    const innerH = rect.y1 - innerTop - 4;
    const innerW = rect.x1 - rect.x0 - 8;
    const offX = rect.x0 + 4 + (innerW - (bx1 - bx0) * sharedScale) * 0.5 - bx0 * sharedScale;
    const offY = innerTop + (innerH - (by1 - by0) * sharedScale) * 0.5 - by0 * sharedScale;
    const map3 = (pt: V3): Point => { const [px, py] = proj(pt); return [px * sharedScale + offX, py * sharedScale + offY]; };
    const panelClip: Rect = { x0: rect.x0 + 1, y0: innerTop, x1: rect.x1 - 1, y1: rect.y1 - 1 };

    for (const bp of sortPartsBackToFront(built.parts, viewDir)) {
      const sp = spec?.parts.find(p => p.id === bp.id);
      drawPart3(d, bp, viewDir, map3, 'part-sil-cover', meshes, 'cover', panelClip, 'part-crease-cover', false, sp);
    }
    for (const piece of pieces) {
      d.line(piece.corners.map(map3), `wire ${LOOKS[piece.colour]}`, { 'stroke-width': Math.max(0.7, Math.min(1.8, piece.diameter * sharedScale * 0.58)) });
    }
    for (const leg of legConnections) {
      d.line(leg.corners.map(map3), `new-leg ${leg.kind}`, { 'stroke-width': 0.65 });
    }
    drawFullKineticOverlay(d, kineticPieces, kineticGuide, map3, sharedScale, panel === panels[0], panelClip);
  }
  return d;
}
