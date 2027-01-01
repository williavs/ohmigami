// 1:1 CAD drafting-sheet primitives for printable build templates (plain white paper, black & grey only).
// Wires are drawn as two thin outline lines exactly `wireDia` apart with a fine centre line;
// solder joints are small open circles with a cross; dimensions sit strictly outside wires with CAD ticks.
import type { Point } from './canvas.ts';
import type { Drawing } from './canvas.ts';
import { boxGapMm, measureTextBox, MIN_FONT_MM, polylineToSegmentRects, type LabelBox, type Rect } from './labels.ts';

export type DraftDimension = {
  kind: 'overall-w' | 'overall-h' | 'segment' | 'angle' | 'radius' | 'diameter';
  text: string;
  geometryValue: number;
  unit: 'mm' | 'deg';
};

export type DraftWireMeasure = {
  diameterMm: number;
  drawnWidthMm: number;
};

const EPS = 1e-6;

function dir2(a: Point, b: Point): Point {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  return len > EPS ? [dx / len, dy / len] : [1, 0];
}

function perpLeft([ux, uy]: Point): Point {
  return [-uy, ux];
}

function add2(p: Point, v: Point, s = 1): Point {
  return [p[0] + v[0] * s, p[1] + v[1] * s];
}

function sampleRoundedCentreline(spots: Point[], bends: number[], radiusMm: number): Point[] {
  if (spots.length <= 2 || bends.length === 0) return spots;
  const out: Point[] = [spots[0]];
  for (let i = 1; i < spots.length - 1; i++) {
    const prev = spots[i - 1], curr = spots[i], next = spots[i + 1];
    const angDeg = bends[i - 1] ?? 0;
    const d1 = Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
    const d2 = Math.hypot(next[0] - curr[0], next[1] - curr[1]);
    const rad = (angDeg * Math.PI) / 180;
    const tRaw = rad > 0.02 && rad < Math.PI - 0.05 ? radiusMm * Math.tan(rad * 0.5) : 0;
    const t = Math.min(tRaw, d1 * 0.45, d2 * 0.45);
    if (t < 0.08) {
      out.push(curr);
      continue;
    }
    const uIn = dir2(prev, curr);
    const uOut = dir2(curr, next);
    const pStart = add2(curr, uIn, -t);
    const pEnd = add2(curr, uOut, t);
    const crossZ = uIn[0] * uOut[1] - uIn[1] * uOut[0];
    const sign = crossZ >= 0 ? 1 : -1;
    const nIn: Point = [-uIn[1] * sign, uIn[0] * sign];
    const actualR = t / Math.tan(rad * 0.5);
    const cx = pStart[0] + nIn[0] * actualR;
    const cy = pStart[1] + nIn[1] * actualR;
    const a0 = Math.atan2(pStart[1] - cy, pStart[0] - cx);
    const a1 = Math.atan2(pEnd[1] - cy, pEnd[0] - cx);
    let da = a1 - a0;
    if (sign > 0 && da < 0) da += Math.PI * 2;
    if (sign < 0 && da > 0) da -= Math.PI * 2;
    const steps = Math.max(4, Math.ceil(Math.abs(da) / 0.22));
    for (let s = 0; s <= steps; s++) {
      const a = a0 + (da * s) / steps;
      out.push([cx + Math.cos(a) * actualR, cy + Math.sin(a) * actualR]);
    }
  }
  out.push(spots[spots.length - 1]);
  return out;
}

/** Offsets a smooth polyline left (+halfW) or right (-halfW) with exact miter join clamped cleanly at sharp corners. */
function offsetPolyline(pts: Point[], offset: number, closed: boolean): Point[] {
  const n = pts.length;
  if (n < 2) return pts;
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    const prev = i > 0 ? pts[i - 1] : closed ? pts[n - 2] : undefined;
    const next = i < n - 1 ? pts[i + 1] : closed ? pts[1] : undefined;
    if (!prev && next) {
      out.push(add2(pts[i], perpLeft(dir2(pts[i], next)), offset));
    } else if (prev && !next) {
      out.push(add2(pts[i], perpLeft(dir2(prev, pts[i])), offset));
    } else if (prev && next) {
      const n1 = perpLeft(dir2(prev, pts[i]));
      const n2 = perpLeft(dir2(pts[i], next));
      const bx = n1[0] + n2[0], by = n1[1] + n2[1];
      const bLen = Math.hypot(bx, by);
      if (bLen < 1e-4) {
        out.push(add2(pts[i], n1, offset));
      } else {
        const bu: Point = [bx / bLen, by / bLen];
        const cosHalf = bu[0] * n1[0] + bu[1] * n1[1];
        const miter = Math.min(Math.abs(offset) * 2.0, Math.abs(offset) / Math.max(0.35, Math.abs(cosHalf)));
        out.push(add2(pts[i], bu, Math.sign(offset) * miter));
      }
    }
  }
  return out;
}

/** Draws a real-width wire as TWO thin dark outline lines `wireDia` apart + fine grey centre line. */
export function drawDraftingWire(
  drawing: Drawing,
  spots: Point[],
  bends: number[],
  radiusMm: number,
  wireDia: number,
  closed = false,
): Point[] {
  const half = wireDia * 0.5;
  const centre = sampleRoundedCentreline(spots, bends, radiusMm);
  const left = offsetPolyline(centre, half, closed);
  const right = offsetPolyline(centre, -half, closed);

  drawing.line(left, 'draft-wire-edge', { 'data-wire-dia': wireDia.toFixed(3) });
  drawing.line(right, 'draft-wire-edge', { 'data-wire-dia': wireDia.toFixed(3) });
  if (!closed && left.length >= 2 && right.length >= 2) {
    drawing.line([left[0], right[0]], 'draft-wire-edge');
    drawing.line([left[left.length - 1], right[right.length - 1]], 'draft-wire-edge');
  }
  drawing.line(centre, 'draft-wire-center');
  drawing.addWireMeasure({ diameterMm: wireDia, drawnWidthMm: Number((half * 2).toFixed(4)) });

  for (let i = 1; i < centre.length; i++) {
    const a = centre[i - 1], b = centre[i];
    drawing.addWireRect({
      x0: Math.min(a[0], b[0]) - half,
      y0: Math.min(a[1], b[1]) - half,
      x1: Math.max(a[0], b[0]) + half,
      y1: Math.max(a[1], b[1]) + half,
    });
  }
  return centre;
}

/** Draws a ring or wound bearing eye as two concentric outline circles `wireDia` apart + centre circle + CAD crosshairs. */
export function drawDraftingRing(
  drawing: Drawing,
  center: Point,
  centreRadiusMm: number,
  wireDia: number,
  extraCrossMm = 2.6,
) {
  const half = wireDia * 0.5;
  const innerR = Math.max(0.25, centreRadiusMm - half);
  const outerR = centreRadiusMm + half;
  drawing.circle(center, outerR, 'draft-wire-edge', { 'data-wire-dia': wireDia.toFixed(3) });
  drawing.circle(center, innerR, 'draft-wire-edge', { 'data-wire-dia': wireDia.toFixed(3) });
  drawing.circle(center, centreRadiusMm, 'draft-wire-center');
  drawing.addWireMeasure({ diameterMm: wireDia, drawnWidthMm: Number((outerR - innerR).toFixed(4)) });

  // CAD centre mark (+) extending cleanly past outer edge
  const arm = outerR + extraCrossMm;
  const gap = Math.min(1.6, innerR * 0.45);
  drawing.line([[center[0] - arm, center[1]], [center[0] - gap, center[1]]], 'draft-center-mark');
  drawing.line([[center[0] + gap, center[1]], [center[0] + arm, center[1]]], 'draft-center-mark');
  drawing.line([[center[0], center[1] - arm], [center[0], center[1] - gap]], 'draft-center-mark');
  drawing.line([[center[0], center[1] + gap], [center[0], center[1] + arm]], 'draft-center-mark');
  drawing.line([[center[0] - 0.9, center[1]], [center[0] + 0.9, center[1]]], 'draft-center-mark');
  drawing.line([[center[0], center[1] - 0.9], [center[0], center[1] + 0.9]], 'draft-center-mark');

  drawing.addWireRect({
    x0: center[0] - outerR,
    y0: center[1] - outerR,
    x1: center[0] + outerR,
    y1: center[1] + outerR,
  });
}

/** Small open circle with an inner cross (+) marking a flat solder joint in B&W drafting style. */
export function drawDraftingSolderJoint(drawing: Drawing, pt: Point) {
  const r = 1.15;
  drawing.circle(pt, r, 'draft-solder-ring');
  drawing.line([[pt[0] - 0.8, pt[1]], [pt[0] + 0.8, pt[1]]], 'draft-solder-cross');
  drawing.line([[pt[0], pt[1] - 0.8], [pt[0], pt[1] + 0.8]], 'draft-solder-cross');
  drawing.addDotRect({ x0: pt[0] - r, y0: pt[1] - r, x1: pt[0] + r, y1: pt[1] + r });
}

/** Light hatched rectangular tape tab crossing a straight wire midpoint where masking tape holds it flat. */
export function drawDraftingTapeTab(drawing: Drawing, mid: Point, tangent: Point, wireDia: number) {
  const u = dir2([0, 0], tangent);
  const n = perpLeft(u);
  const halfAlong = 2.0;
  const halfAcross = Math.max(2.8, wireDia * 0.5 + 2.4);
  const c0 = add2(add2(mid, u, -halfAlong), n, -halfAcross);
  const c1 = add2(add2(mid, u, halfAlong), n, -halfAcross);
  const c2 = add2(add2(mid, u, halfAlong), n, halfAcross);
  const c3 = add2(add2(mid, u, -halfAlong), n, halfAcross);
  drawing.line([c0, c1, c2, c3, c0], 'draft-tape-box');
  // Light diagonal hatch strokes inside the tape tab
  for (const frac of [-0.55, 0, 0.55]) {
    const p1 = add2(add2(mid, u, -halfAlong * 0.9), n, (frac - 0.35) * halfAcross);
    const p2 = add2(add2(mid, u, halfAlong * 0.9), n, (frac + 0.35) * halfAcross);
    drawing.line([p1, p2], 'draft-tape-hatch');
  }
}

function rectsClear(a: Rect, b: Rect, pad: number): boolean {
  return boxGapMm(a, b) >= pad;
}

/** Draws an architectural CAD dimension line (extension lines, 45 deg ticks, value strictly outside wires, lines & labels). */
export function drawLinearDimension(
  drawing: Drawing,
  pA: Point,
  pB: Point,
  offsetMm: number,
  kind: 'overall-w' | 'overall-h' | 'segment',
  occupied: Rect[],
  wireRects: readonly Rect[],
  options: { textAtTopEnd?: boolean } = {},
): boolean {
  const len = Math.hypot(pB[0] - pA[0], pB[1] - pA[1]);
  if (len < 1.5) return false;
  const u = dir2(pA, pB);
  const n = perpLeft(u);
  const baseSign = offsetMm >= 0 ? 1 : -1;
  const baseDist = Math.abs(offsetMm);
  const label = `${len.toFixed(1)} mm`;
  const fontSize = MIN_FONT_MM;
  const isHorizontal = Math.abs(u[0]) >= Math.abs(u[1]);
  const wireObs = [...wireRects, ...drawing.wireOutlineRects];
  const existingDimLines = drawing.dimLineRects;

  const signOrder = kind === 'segment' ? [baseSign, -baseSign] : [baseSign];
  const distSteps = [0, 4.5, 9.0, 14.0, 20.0];

  for (const sign of signOrder) {
    for (const extra of distSteps) {
      const dist = baseDist + extra;
      const dA = add2(pA, n, sign * dist);
      const dB = add2(pB, n, sign * dist);
      const extStartA = add2(pA, n, sign * 1.6);
      const extEndA = add2(pA, n, sign * (dist + 1.5));
      const extStartB = add2(pB, n, sign * 1.6);
      const extEndB = add2(pB, n, sign * (dist + 1.5));
      const tickDir: Point = [(u[0] + n[0]) * 0.7071, (u[1] + n[1]) * 0.7071];
      const tA0 = add2(dA, tickDir, -1.2), tA1 = add2(dA, tickDir, 1.2);
      const tB0 = add2(dB, tickDir, -1.2), tB1 = add2(dB, tickDir, 1.2);

      const candLineRects: Rect[] = [
        ...polylineToSegmentRects([extStartA, extEndA], 0.18, 1.5),
        ...polylineToSegmentRects([extStartB, extEndB], 0.18, 1.5),
        ...polylineToSegmentRects([dA, dB], 0.18, 1.5),
        ...polylineToSegmentRects([tA0, tA1], 0.18, 1.5),
        ...polylineToSegmentRects([tB0, tB1], 0.18, 1.5),
      ];

      // Dimension & extension lines must never slice across any already-placed label
      if (occupied.some(o => candLineRects.some(lr => !rectsClear(o, lr, 0.45)))) continue;
      // For segment dims on the alternate side, avoid cutting across the wire itself
      const dimLineRectsOnly = polylineToSegmentRects([dA, dB], 0.25, 1.5);
      if (wireObs.some(w => dimLineRectsOnly.some(lr => !rectsClear(w, lr, 0.6)))) continue;

      const mid: Point = [(dA[0] + dB[0]) * 0.5, (dA[1] + dB[1]) * 0.5];
      const outDir: Point = [sign * n[0], sign * n[1]];
      const sideAnchor: 'start' | 'middle' | 'end' =
        outDir[0] > 0.35 ? 'start' : outDir[0] < -0.35 ? 'end' : 'middle';

      const textCandidates: { pos: Point; anchor: 'start' | 'middle' | 'end' }[] = isHorizontal
        ? [
            { pos: add2(mid, outDir, 2.9), anchor: 'middle' },
            { pos: add2(mid, outDir, 4.4), anchor: 'middle' },
            { pos: add2(mid, outDir, 6.4), anchor: 'middle' },
            { pos: add2(dB, u, 2.8), anchor: u[0] >= 0 ? 'start' : 'end' },
            { pos: add2(dA, u, -2.8), anchor: u[0] >= 0 ? 'end' : 'start' },
            { pos: add2(add2(dB, u, 2.8), outDir, 2.6), anchor: u[0] >= 0 ? 'start' : 'end' },
            { pos: add2(add2(dA, u, -2.8), outDir, 2.6), anchor: u[0] >= 0 ? 'end' : 'start' },
          ]
        : [
            // A tight sheet (the real-size layout: the page cannot take the text beside the line): the value
            // sits past the top end of the line, right-aligned to its side, so the sheet does not widen.
            ...(options.textAtTopEnd ? [{ pos: add2(add2(dA, u, -3.8), outDir, -2.2), anchor: (outDir[0] > 0 ? 'end' : 'start') as 'start' | 'end' }] : []),
            { pos: add2(mid, outDir, 2.8), anchor: sideAnchor },
            { pos: add2(mid, outDir, 4.6), anchor: sideAnchor },
            { pos: add2(mid, outDir, 6.8), anchor: sideAnchor },
            { pos: add2(dB, u, 3.6), anchor: 'middle' },
            { pos: add2(dA, u, -3.6), anchor: 'middle' },
            { pos: add2(add2(dB, u, 2.8), outDir, 2.6), anchor: sideAnchor },
            { pos: add2(add2(dA, u, -2.8), outDir, 2.6), anchor: sideAnchor },
          ];

      for (const cand of textCandidates) {
        const box = measureTextBox(label, cand.pos[0], cand.pos[1], fontSize, cand.anchor);
        if (occupied.some(o => !rectsClear(box, o, 2.25))) continue;
        if (wireObs.some(w => !rectsClear(box, w, 1.05))) continue;
        if (candLineRects.some(lr => !rectsClear(box, lr, 0.45))) continue;
        if (existingDimLines.some(lr => !rectsClear(box, lr, 0.45))) continue;

        const chosen: LabelBox = {
          id: `dim-${kind}-${drawing.dimensions.length}`,
          text: label,
          fontSizeMm: fontSize,
          ...box,
          anchorX: mid[0],
          anchorY: mid[1],
          textX: cand.pos[0],
          textY: cand.pos[1],
          textAnchor: cand.anchor,
        };
        drawing.line([extStartA, extEndA], 'draft-ext');
        drawing.line([extStartB, extEndB], 'draft-ext');
        drawing.line([dA, dB], 'draft-dim');
        drawing.line([tA0, tA1], 'draft-tick');
        drawing.line([tB0, tB1], 'draft-tick');
        drawing.placedLabel(chosen, 'draft-dim-text');
        occupied.push(chosen);
        drawing.addDimension({
          kind,
          text: label,
          geometryValue: Number(len.toFixed(3)),
          unit: 'mm',
        });
        return true;
      }
    }
  }
  return false;
}

/** Draws overall width (bottom) and height (right) CAD dimensions strictly outside all geometry & inner dimensions. */
export function drawOverallDimensions(
  drawing: Drawing,
  bounds: Rect,
  occupied: Rect[],
  wireRects: readonly Rect[],
  options: { skipWidth?: boolean; skipHeight?: boolean; heightLeft?: boolean; tightHeightText?: boolean } = {},
) {
  const w = bounds.x1 - bounds.x0;
  const h = bounds.y1 - bounds.y0;
  const allPlaced = [...occupied, ...drawing.dimLineRects, ...drawing.wireOutlineRects];

  if (!options.skipWidth && w >= 4.0) {
    // Tier outside any existing bottom segment dimension lines or text
    const belowBottom = allPlaced.filter(r => r.x1 >= bounds.x0 - 2 && r.x0 <= bounds.x1 + 2 && r.y1 > bounds.y1 + 1);
    const clearBelow = belowBottom.length ? Math.max(...belowBottom.map(r => r.y1)) - bounds.y1 + 3.2 : 7.0;
    const offsetW = Math.max(7.0, clearBelow);
    drawLinearDimension(drawing, [bounds.x0, bounds.y1], [bounds.x1, bounds.y1], offsetW, 'overall-w', occupied, wireRects);
  }
  if (!options.skipHeight && h >= 4.0) {
    if (options.heightLeft) {
      // The height on the left side of the drawing (the real-size layout: the 1:1 sheet is wider than tall).
      const pastLeft = allPlaced.filter(r => r.y1 >= bounds.y0 - 2 && r.y0 <= bounds.y1 + 2 && r.x0 < bounds.x0 - 1);
      const clearLeft = pastLeft.length ? bounds.x0 - Math.min(...pastLeft.map(r => r.x0)) + 3.2 : 7.0;
      const offsetH = Math.max(7.0, clearLeft);
      drawLinearDimension(drawing, [bounds.x0, bounds.y0], [bounds.x0, bounds.y1], offsetH, 'overall-h', occupied, wireRects, { textAtTopEnd: options.tightHeightText });
    } else {
      const pastRight = allPlaced.filter(r => r.y1 >= bounds.y0 - 2 && r.y0 <= bounds.y1 + 2 && r.x1 > bounds.x1 + 1);
      const clearRight = pastRight.length ? Math.max(...pastRight.map(r => r.x1)) - bounds.x1 + 3.2 : 7.0;
      const offsetH = Math.max(7.0, clearRight);
      drawLinearDimension(drawing, [bounds.x1, bounds.y0], [bounds.x1, bounds.y1], -offsetH, 'overall-h', occupied, wireRects, { textAtTopEnd: options.tightHeightText });
    }
  }
}
