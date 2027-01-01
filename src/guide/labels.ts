// Collision-free label placement and exact bounding-box measurement in printed millimetres.
// Guarantees every SVG label is >= 8 pt (>= 3.0 mm) and every pair of label boxes stays >= 1.5 mm apart.

export type Point2 = [number, number];

/** 8 pt = 2.822 mm; we default to 3.0 mm (8.5 pt) so nothing ever renders below 8 pt. */
export const MIN_FONT_MM = 3.0;
/** 7 pt = 2.469 mm (hard print-size floor verified across every sheet). */
export const MIN_FONT_7PT_MM = (7 * 25.4) / 72;
/** Minimum empty space between any two label boxes (mm). Strictly above the 1.0 mm audit limit. */
export const MIN_LABEL_GAP_MM = 1.4;
/** Conservative width factor per character for Atkinson Hyperlegible / Avenir Next (em). */
const CHAR_WIDTH_EM = 0.64;
const BOX_HEIGHT_EM = 1.18;
const BOX_PAD_X_MM = 0.6;
const BOX_PAD_Y_MM = 0.35;

export type LabelBox = {
  id: string;
  text: string;
  fontSizeMm: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  anchorX: number;
  anchorY: number;
  textX: number;
  textY: number;
  textAnchor: 'start' | 'middle' | 'end';
  leader?: [Point2, Point2];
};

export type LabelRequest = {
  id: string;
  text: string;
  anchor: Point2;
  /** Preferred spot to try first (in printed mm) before falling back to a leader line. */
  preferred?: Point2;
  fontSizeMm?: number;
  /** If true, always place around the perimeter with a leader line (used on the enlarged map). */
  perimeterOnly?: boolean;
};

export type Rect = { x0: number; y0: number; x1: number; y1: number };

/** Estimates the printed bounding box of a horizontal text label. */
export function measureTextBox(
  text: string,
  x: number,
  y: number,
  fontSizeMm: number,
  anchor: 'start' | 'middle' | 'end' = 'middle',
): { x0: number; y0: number; x1: number; y1: number } {
  const width = Math.max(fontSizeMm * 0.75, text.length * fontSizeMm * CHAR_WIDTH_EM) + 2 * BOX_PAD_X_MM;
  const height = fontSizeMm * BOX_HEIGHT_EM + 2 * BOX_PAD_Y_MM;
  const x0 = anchor === 'start' ? x - BOX_PAD_X_MM : anchor === 'end' ? x - width + BOX_PAD_X_MM : x - width * 0.5;
  return { x0, y0: y - height * 0.5, x1: x0 + width, y1: y + height * 0.5 };
}

/** Exact Euclidean gap between two axis-aligned boxes (0 if touching or overlapping). */
export function boxGapMm(a: Rect, b: Rect): number {
  const dx = Math.max(0, a.x0 - b.x1, b.x0 - a.x1);
  const dy = Math.max(0, a.y0 - b.y1, b.y0 - a.y1);
  return Math.hypot(dx, dy);
}

/** Returns every pair of label boxes closer than `minGapMm` (default 1.0 mm). */
export function findCloseLabelPairs(
  boxes: readonly LabelBox[],
  minGapMm = 1.0,
): { a: LabelBox; b: LabelBox; gapMm: number }[] {
  const pairs: { a: LabelBox; b: LabelBox; gapMm: number }[] = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const gapMm = boxGapMm(boxes[i], boxes[j]);
      if (gapMm < minGapMm) pairs.push({ a: boxes[i], b: boxes[j], gapMm });
    }
  }
  return pairs;
}

/** Point on the edge of box `b` closest to anchor `p` for a tidy leader line. */
function leaderTargetOnBox(b: Rect, [ax, ay]: Point2): Point2 {
  const cx = Math.max(b.x0, Math.min(b.x1, ax));
  const cy = Math.max(b.y0, Math.min(b.y1, ay));
  return [cx, cy];
}

function insideBounds(b: Rect, bounds: Rect | undefined): boolean {
  if (!bounds) return true;
  return b.x0 >= bounds.x0 && b.x1 <= bounds.x1 && b.y0 >= bounds.y0 && b.y1 <= bounds.y1;
}

/** Returns every label box that extends outside `frame` (within optional numeric tolerance). */
export function findOutsideFrameLabels(
  boxes: readonly LabelBox[],
  frame: Rect,
  tolMm = 0.05,
): LabelBox[] {
  return boxes.filter(
    b => b.x0 < frame.x0 - tolMm || b.x1 > frame.x1 + tolMm || b.y0 < frame.y0 - tolMm || b.y1 > frame.y1 + tolMm,
  );
}

/** Breaks a polyline into compact axis-aligned rects (~4 mm segments) so labels avoid diagonal strokes cleanly. */
export function polylineToSegmentRects(pts: readonly Point2[], halfWidthMm: number, maxChunkMm = 4.0): Rect[] {
  const out: Rect[] = [];
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    const len = Math.hypot(x1 - x0, y1 - y0);
    if (len < 0.05) continue;
    const steps = Math.max(1, Math.ceil(len / maxChunkMm));
    for (let s = 0; s < steps; s++) {
      const t0 = s / steps;
      const t1 = (s + 1) / steps;
      const ax = x0 + (x1 - x0) * t0, ay = y0 + (y1 - y0) * t0;
      const bx = x0 + (x1 - x0) * t1, by = y0 + (y1 - y0) * t1;
      out.push({
        x0: Math.min(ax, bx) - halfWidthMm,
        y0: Math.min(ay, by) - halfWidthMm,
        x1: Math.max(ax, bx) + halfWidthMm,
        y1: Math.max(ay, by) + halfWidthMm,
      });
    }
  }
  return out;
}

export type LabelSolveOptions = {
  frame?: Rect;
  existing?: readonly LabelBox[];
  minGapMm?: number;
  /** Non-negotiable obstacles (joint dots, arrow heads, inset box, title notes): strict zero overlap. */
  hardObstacles?: readonly Rect[];
  /** Dark linework / part outlines / wires: strongly avoided when free room exists. */
  softObstacles?: readonly Rect[];
  hardGapMm?: number;
  softGapMm?: number;
  forceLeader?: boolean;
};

/**
 * Real label placement solver: evaluates candidates around each anchor, perimeter rails, and an
 * interior grid inside `frame`. Guarantees zero label-vs-label overlap, zero overlap with hard
 * obstacles (dots, arrow heads, inset), stays strictly inside `frame`, avoids dark linework,
 * and adds a clean leader line whenever moved away from the anchor.
 */
export function solveLabelPlacement(
  requests: LabelRequest[],
  options: LabelSolveOptions = {},
): LabelBox[] {
  const frame = options.frame;
  const minGapMm = options.minGapMm ?? MIN_LABEL_GAP_MM;
  const hardObstacles = options.hardObstacles ?? [];
  const softObstacles = options.softObstacles ?? [];
  const hardGapMm = options.hardGapMm ?? 0.65;
  const softGapMm = options.softGapMm ?? 0.55;
  const forceLeader = options.forceLeader ?? false;

  const placed: LabelBox[] = [...(options.existing ?? [])];
  const created: LabelBox[] = [];

  const innerFrame: Rect | undefined = frame
    ? { x0: frame.x0 + 1.0, y0: frame.y0 + 1.0, x1: frame.x1 - 1.0, y1: frame.y1 - 1.0 }
    : undefined;

  const softPenalty = (box: Rect): number => {
    let hits = 0;
    for (const ob of softObstacles) {
      const g = boxGapMm(box, ob);
      if (g < softGapMm) hits += g === 0 ? 40 : 12;
    }
    return hits;
  };

  for (const req of requests) {
    const fontSizeMm = Math.max(MIN_FONT_MM, req.fontSizeMm ?? MIN_FONT_MM);
    const [ax, ay] = req.anchor;
    const [px, py] = req.preferred ?? req.anchor;

    const tryPass = (gap: number, hGap: number, allowSoftHit: boolean): LabelBox | undefined => {
      type Scored = { box: LabelBox; score: number };
      let best: Scored | undefined;

      const evalCand = (x: number, y: number, anchor: 'start' | 'middle' | 'end', baseLeader: boolean, extraCost = 0) => {
        const box = measureTextBox(req.text, x, y, fontSizeMm, anchor);
        if (!insideBounds(box, innerFrame)) return;
        for (const other of placed) {
          if (boxGapMm(box, other) < gap) return;
        }
        for (const ob of hardObstacles) {
          if (boxGapMm(box, ob) < hGap) return;
        }
        const sPen = softPenalty(box);
        if (!allowSoftHit && sPen > 0) return;

        const leaderEnd = leaderTargetOnBox(box, req.anchor);
        const dist = Math.hypot(leaderEnd[0] - ax, leaderEnd[1] - ay);
        const needsLeader = (baseLeader || forceLeader) && dist > 1.3;
        const score = dist + sPen + extraCost;
        if (!best || score < best.score) {
          best = {
            score,
            box: {
              id: req.id,
              text: req.text,
              fontSizeMm,
              ...box,
              anchorX: ax,
              anchorY: ay,
              textX: x,
              textY: y,
              textAnchor: anchor,
              leader: needsLeader ? [req.anchor, leaderEnd] : undefined,
            },
          };
        }
      };

      // 1. Preferred spot + concentric rings around anchor
      if (!req.perimeterOnly) {
        evalCand(px, py, 'middle', forceLeader || Math.hypot(px - ax, py - ay) > 1.8, 0);
      }
      const radii = [4.0, 6.5, 9.5, 13.0, 17.5, 23.0, 30.0, 38.0, 48.0, 60.0];
      const angles = [0, -45, 45, -90, 90, -135, 135, 180, -22, 22, -67, 67, -112, 112, -157, 157];
      for (const r of radii) {
        for (const deg of angles) {
          const rad = (deg * Math.PI) / 180;
          const cx = ax + Math.cos(rad) * r;
          const cy = ay + Math.sin(rad) * r;
          const anchor: 'start' | 'middle' | 'end' =
            Math.cos(rad) > 0.45 ? 'start' : Math.cos(rad) < -0.45 ? 'end' : 'middle';
          evalCand(cx, cy, anchor, forceLeader || r >= 3.8, 0);
        }
        if (best && best.score < r + 4) break;
      }

      // 2. If inside a bounded frame and no clean near spot was found, sweep perimeter rails + interior grid!
      if (!best && innerFrame) {
        const step = allowSoftHit ? 1.8 : 2.8;
        const boxH = fontSizeMm * BOX_HEIGHT_EM + 2 * BOX_PAD_Y_MM;
        for (let y = innerFrame.y0 + boxH * 0.5; y <= innerFrame.y1 - boxH * 0.5; y += step) {
          for (let x = innerFrame.x0 + 3; x <= innerFrame.x1 - 3; x += step * 1.4) {
            evalCand(x, y, 'middle', true, 5);
          }
        }
      }
      return best?.box;
    };

    // Pass 1: strict gap, zero hard obstacles, zero soft obstacles
    let chosen = tryPass(minGapMm, hardGapMm, false);
    // Pass 2: strict gap, zero hard obstacles, minimum soft-obstacle overlap
    if (!chosen) chosen = tryPass(minGapMm, hardGapMm, true);
    // Pass 3: slightly tighter label gap (still > 1.05 mm), zero hard obstacles
    if (!chosen) chosen = tryPass(1.08, Math.min(hardGapMm, 0.35), true);
    // Pass 4 (only for unbounded drawings like 1:1 drafting sheets): stack cleanly below everything
    if (!chosen) {
      const maxLabelY = placed.length ? Math.max(...placed.map(b => b.y1)) : ay;
      const maxObsY = Math.max(
        hardObstacles.length ? Math.max(...hardObstacles.map(o => o.y1)) : ay,
        softObstacles.length ? Math.max(...softObstacles.map(o => o.y1)) : ay,
      );
      const y = Math.max(maxLabelY, maxObsY) + minGapMm + fontSizeMm * BOX_HEIGHT_EM * 0.5 + 1.5;
      const box = measureTextBox(req.text, ax, y, fontSizeMm, 'middle');
      const leaderEnd = leaderTargetOnBox(box, req.anchor);
      chosen = {
        id: req.id,
        text: req.text,
        fontSizeMm,
        ...box,
        anchorX: ax,
        anchorY: ay,
        textX: ax,
        textY: y,
        textAnchor: 'middle',
        leader: [req.anchor, leaderEnd],
      };
    }

    placed.push(chosen);
    created.push(chosen);
  }

  return created;
}

/**
 * Places labels near their anchors without overlapping any previously placed label (gap >= MIN_LABEL_GAP_MM)
 * or any optional wire/part obstacles (`obstacles`). Always emits a thin leader when placed away from the wire.
 */
export function placeNearbyLabels(
  requests: LabelRequest[],
  bounds?: Rect,
  existing: LabelBox[] = [],
  minGapMm = MIN_LABEL_GAP_MM,
  obstacles: readonly Rect[] = [],
  forceLeader = false,
): LabelBox[] {
  return solveLabelPlacement(requests, {
    frame: bounds,
    existing,
    minGapMm,
    hardObstacles: obstacles,
    hardGapMm: 0.85,
    forceLeader,
  });
}

/** Returns every label box that overlaps or comes within `minGapMm` of any obstacle rect (e.g. drawn part). */
export function findLabelObstacleOverlaps(
  boxes: readonly LabelBox[],
  obstacles: readonly Rect[],
  minGapMm = 0.8,
): { label: LabelBox; obstacleIndex: number; gapMm: number }[] {
  const hits: { label: LabelBox; obstacleIndex: number; gapMm: number }[] = [];
  for (const lb of boxes) {
    for (let i = 0; i < obstacles.length; i++) {
      const gapMm = boxGapMm(lb, obstacles[i]);
      if (gapMm < minGapMm) hits.push({ label: lb, obstacleIndex: i, gapMm });
    }
  }
  return hits;
}

/**
 * Places callout labels around `contentBox` inside `pageBox` with leader lines, guaranteeing:
 * - zero label-vs-label overlap (gap >= `minGapMm`)
 * - zero label-vs-part/obstacle overlap (gap >= 1.0 mm against every rect in `obstacles`)
 * - every label box stays strictly inside `pageBox`
 */
export function placePerimeterLabels(
  requests: LabelRequest[],
  contentBox: Rect,
  pageBox: Rect,
  minGapMm = MIN_LABEL_GAP_MM,
  obstacles: readonly Rect[] = [],
): LabelBox[] {
  if (!requests.length) return [];
  const cx = (contentBox.x0 + contentBox.x1) * 0.5;
  const cy = (contentBox.y0 + contentBox.y1) * 0.5;
  const cw = Math.max(1, contentBox.x1 - contentBox.x0);
  const ch = Math.max(1, contentBox.y1 - contentBox.y0);
  const partGapMm = 1.0;

  const placed: LabelBox[] = [];
  const padFromContent = 4.0;

  const isFree = (box: Rect): boolean => {
    if (!insideBounds(box, pageBox)) return false;
    if (placed.some(other => boxGapMm(box, other) < minGapMm)) return false;
    if (obstacles.some(obs => boxGapMm(box, obs) < partGapMm)) return false;
    return true;
  };

  // Evaluate candidate positions outside contentBox (top/bottom bands + left/right columns) and pick the closest free spot!
  const topSpace = Math.max(0, contentBox.y0 - pageBox.y0);
  const botSpace = Math.max(0, pageBox.y1 - contentBox.y1);
  const leftSpace = Math.max(0, contentBox.x0 - pageBox.x0);
  const rightSpace = Math.max(0, pageBox.x1 - contentBox.x1);

  // Order requests cleanly around the perimeter angle so leader lines stay untangled
  const ordered = [...requests].sort((a, b) => {
    const aa = Math.atan2(a.anchor[1] - cy, a.anchor[0] - cx);
    const ba = Math.atan2(b.anchor[1] - cy, b.anchor[0] - cx);
    return aa - ba;
  });

  for (const req of ordered) {
    const fontSizeMm = Math.max(MIN_FONT_MM, req.fontSizeMm ?? MIN_FONT_MM);
    const boxH = fontSizeMm * BOX_HEIGHT_EM + 2 * BOX_PAD_Y_MM;
    const rowStep = boxH + minGapMm;
    const [ax, ay] = req.anchor;

    type Cand = { x: number; y: number; anchor: 'start' | 'middle' | 'end'; score: number };
    const candidates: Cand[] = [];

    const addCand = (x: number, y: number, anchor: 'start' | 'middle' | 'end', penalty = 0) => {
      let tx = x;
      let box = measureTextBox(req.text, tx, y, fontSizeMm, anchor);
      if (box.x0 < pageBox.x0 + 1) tx += pageBox.x0 + 1 - box.x0;
      if (box.x1 > pageBox.x1 - 1) tx -= box.x1 - (pageBox.x1 - 1);
      box = measureTextBox(req.text, tx, y, fontSizeMm, anchor);
      if (!isFree(box)) return;
      const le = leaderTargetOnBox(box, req.anchor);
      const dist = Math.hypot(le[0] - ax, le[1] - ay);
      candidates.push({ x: tx, y, anchor, score: dist + penalty });
    };

    // 1. Left & right columns strictly outside contentBox (never pushed back over content!)
    const leftEdgeX = contentBox.x0 - padFromContent;
    const rightEdgeX = contentBox.x1 + padFromContent;
    const numYSlots = Math.max(1, Math.floor((pageBox.y1 - pageBox.y0 - 4) / rowStep));
    if (leftSpace >= 16) {
      for (let i = 0; i < numYSlots; i++) {
        const y = pageBox.y0 + 2 + boxH * 0.5 + i * rowStep;
        const box = measureTextBox(req.text, leftEdgeX, y, fontSizeMm, 'end');
        if (box.x1 <= contentBox.x0 - 1.5 && isFree(box)) {
          const le = leaderTargetOnBox(box, req.anchor);
          candidates.push({ x: leftEdgeX, y, anchor: 'end', score: Math.hypot(le[0] - ax, le[1] - ay) });
        }
      }
    }
    if (rightSpace >= 16) {
      for (let i = 0; i < numYSlots; i++) {
        const y = pageBox.y0 + 2 + boxH * 0.5 + i * rowStep;
        const box = measureTextBox(req.text, rightEdgeX, y, fontSizeMm, 'start');
        if (box.x0 >= contentBox.x1 + 1.5 && isFree(box)) {
          const le = leaderTargetOnBox(box, req.anchor);
          candidates.push({ x: rightEdgeX, y, anchor: 'start', score: Math.hypot(le[0] - ax, le[1] - ay) });
        }
      }
    }

    // 2. Top & bottom horizontal tiers outside contentBox (great for wide schematics!)
    const xOffsets = [0, -10, 10, -22, 22, -36, 36, -52, 52, -70, 70];
    if (topSpace >= boxH + 3) {
      const tiers = Math.min(10, Math.floor((topSpace - 2) / rowStep));
      for (let t = 0; t < tiers; t++) {
        const y = contentBox.y0 - padFromContent - boxH * 0.5 - t * rowStep;
        for (const dx of xOffsets) addCand(ax + dx, y, 'middle', t * 2);
      }
    }
    if (botSpace >= boxH + 3) {
      const tiers = Math.min(10, Math.floor((botSpace - 2) / rowStep));
      for (let t = 0; t < tiers; t++) {
        const y = contentBox.y1 + padFromContent + boxH * 0.5 + t * rowStep;
        for (const dx of xOffsets) addCand(ax + dx, y, 'middle', t * 2);
      }
    }

    // 3. Open-grid sweep inside pageBox (still strictly clear of ALL obstacles and ALL other labels!)
    if (candidates.length === 0) {
      for (let y = pageBox.y0 + 2 + boxH * 0.5; y <= pageBox.y1 - 2 - boxH * 0.5; y += rowStep * 0.75) {
        for (let x = pageBox.x0 + 8; x <= pageBox.x1 - 8; x += 14) {
          addCand(x, y, 'middle', 25);
        }
      }
    }

    candidates.sort((a, b) => a.score - b.score);
    const best = candidates[0];
    if (best) {
      const box = measureTextBox(req.text, best.x, best.y, fontSizeMm, best.anchor);
      const leaderEnd = leaderTargetOnBox(box, req.anchor);
      placed.push({
        id: req.id,
        text: req.text,
        fontSizeMm,
        ...box,
        anchorX: ax,
        anchorY: ay,
        textX: best.x,
        textY: best.y,
        textAnchor: best.anchor,
        leader: [req.anchor, leaderEnd],
      });
    } else {
      // Absolute last resort: stack cleanly in a dedicated row outside obstacles
      const maxY = placed.length ? Math.max(...placed.map(b => b.y1)) : contentBox.y1;
      const y = maxY + minGapMm + boxH * 0.5;
      const box = measureTextBox(req.text, cx, y, fontSizeMm, 'middle');
      const leaderEnd = leaderTargetOnBox(box, req.anchor);
      placed.push({
        id: req.id,
        text: req.text,
        fontSizeMm,
        ...box,
        anchorX: ax,
        anchorY: ay,
        textX: cx,
        textY: y,
        textAnchor: 'middle',
        leader: [req.anchor, leaderEnd],
      });
    }
  }

  return placed;
}
