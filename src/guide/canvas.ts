// A drawing in real printed millimetres that tracks every label box and works in both Node tests and the browser.
import type { DraftDimension, DraftWireMeasure } from './drafting.ts';
import { drawn } from './dom.ts';
import { measureTextBox, MIN_FONT_MM, polylineToSegmentRects, type LabelBox, type Rect } from './labels.ts';

export type Point = [number, number];                 // printed millimetres, x right, y down
export type Area = { width: number; height: number };
export type TextAnchor = 'start' | 'middle' | 'end';

export type TileInfo = {
  index: number;
  row: number;
  column: number;
  rows: number;
  columns: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  matchMarks: Point[];
  joins: { edge: 'left' | 'right' | 'top' | 'bottom'; neighborTileIndex: number; seamName: string }[];
};

type ShapeSpec = {
  tag: string;
  attrs: Record<string, string | number>;
  text?: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
};

const MARGIN_MM = 2;
const TILE_OVERLAP_MM = 14;
const JOIN_TEXT_MM = 3.0;                             // 8.5 pt, always >= 8 pt

export class Drawing {
  private readonly specs: ShapeSpec[] = [];
  private readonly labels: LabelBox[] = [];
  private readonly dimensionLabels: LabelBox[] = [];
  private readonly obstacles: Rect[] = [];
  private readonly wires: Rect[] = [];
  private readonly wireOutlines: Rect[] = [];
  private readonly dimLines: Rect[] = [];
  private readonly dots: Rect[] = [];
  private readonly arrows: Rect[] = [];
  private readonly darkLines: Rect[] = [];
  private readonly dims: DraftDimension[] = [];
  private readonly wireMeasuresList: DraftWireMeasure[] = [];
  private explicitFrame: Rect | undefined;
  private stepFillRatio: number | undefined;
  private renderScale = 1.0;
  private box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };

  private cover([x, y]: Point, around: number) {
    this.box = {
      left: Math.min(this.box.left, x - around),
      top: Math.min(this.box.top, y - around),
      right: Math.max(this.box.right, x + around),
      bottom: Math.max(this.box.bottom, y + around),
    };
  }

  /** All text label bounding boxes in printed mm (for automated overlap and font-size checks). */
  get labelBoxes(): readonly LabelBox[] { return this.labels; }
  /** Dimension text bounding boxes (lengths, bend angles, radii) in printed mm. */
  get dimensionLabelBoxes(): readonly LabelBox[] { return this.dimensionLabels; }
  /** All drawn part bounding boxes in printed mm (for automated label-vs-part overlap checks). */
  get partRects(): readonly Rect[] { return this.obstacles; }
  /** All drawn 1:1 wire bounding rects in printed mm (for automated label-vs-wire overlap checks). */
  get wireRects(): readonly Rect[] { return this.wires; }
  /** Fine segment rects of actual drawn 1:1 wire outline edges (`draft-wire-edge`) in printed mm. */
  get wireOutlineRects(): readonly Rect[] { return this.wireOutlines; }
  /** Fine segment rects of drawn CAD dimension, extension, and tick lines in printed mm. */
  get dimLineRects(): readonly Rect[] { return this.dimLines; }
  /** All joint dot and pin dot bounding rects in printed mm (zero label overlap allowed). */
  get dotRects(): readonly Rect[] { return this.dots; }
  /** All motion arrow head, iron approach arrow, and arrow shaft rects in printed mm (zero label overlap allowed). */
  get arrowRects(): readonly Rect[] { return this.arrows; }
  /** All dark linework, new part outlines, metal block, and inset box rects in printed mm. */
  get darkLineRects(): readonly Rect[] { return this.darkLines; }
  /** Explicit outer frame rect when framed, or computed viewBox bounds when unframed. */
  get frameRect(): Rect {
    if (this.explicitFrame) return this.explicitFrame;
    if (!Number.isFinite(this.box.left)) return { x0: 0, y0: 0, x1: 10, y1: 10 };
    return {
      x0: this.box.left - MARGIN_MM,
      y0: this.box.top - MARGIN_MM,
      x1: this.box.right + MARGIN_MM,
      y1: this.box.bottom + MARGIN_MM,
    };
  }
  /** Measured subject fill ratio (0..1) inside the frame for cropped/zoomed step pictures. */
  get fillRatio(): number | undefined { return this.stepFillRatio; }
  /** Effective print scale (1.0 when unscaled; < 1.0 if fittedSvg shrinks the SVG). */
  get printScale(): number { return this.renderScale; }
  /** All technical CAD dimension annotations on this drawing (text + exact geometry value). */
  get dimensions(): readonly DraftDimension[] { return this.dims; }
  /** All drawn wire width measurements (edge-to-edge width vs wire diameter). */
  get wireMeasures(): readonly DraftWireMeasure[] { return this.wireMeasuresList; }
  addPartRect(rect: Rect) { this.obstacles.push(rect); }
  addWireRect(rect: Rect) { this.wires.push(rect); }
  addDotRect(rect: Rect) { this.dots.push(rect); }
  addArrowRect(rect: Rect) { this.arrows.push(rect); }
  addDarkLineRect(rect: Rect) { this.darkLines.push(rect); }
  addSegmentRects(points: readonly Point[], halfWidthMm: number, target: 'dark' | 'arrow' | 'wire' = 'dark') {
    const rects = polylineToSegmentRects(points, halfWidthMm);
    const dest = target === 'arrow' ? this.arrows : target === 'wire' ? this.wires : this.darkLines;
    for (const r of rects) dest.push(r);
  }
  setFrameRect(rect: Rect) { this.explicitFrame = rect; }
  setFillRatio(ratio: number) { this.stepFillRatio = ratio; }
  setPrintScale(scale: number) { this.renderScale = scale; }
  addDimension(dim: DraftDimension) { this.dims.push(dim); }
  addWireMeasure(m: DraftWireMeasure) { this.wireMeasuresList.push(m); }
  get shapeCount(): number { return this.specs.length; }
  /** Every drawn shape with its attributes and text, in drawing order (for tests). */
  get shapes(): readonly Readonly<{ tag: string; attrs: Record<string, string | number>; text?: string; x0: number; y0: number; x1: number; y1: number }>[] { return this.specs; }

  addShape(tag: string, attrs: Record<string, string | number>, covered: Point[], around = 0, text?: string) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const point of covered) {
      this.cover(point, around);
      if (point[0] - around < x0) x0 = point[0] - around;
      if (point[1] - around < y0) y0 = point[1] - around;
      if (point[0] + around > x1) x1 = point[0] + around;
      if (point[1] + around > y1) y1 = point[1] + around;
    }
    this.specs.push({ tag, attrs, text, x0, y0, x1, y1 });
  }

  line(points: Point[], look: string, attributes: Record<string, string | number> = {}) {
    this.addShape(
      'polyline',
      { points: points.map(point => `${point[0].toFixed(2)},${point[1].toFixed(2)}`).join(' '), class: look, ...attributes },
      points,
      0.5,
    );
    if (look === 'draft-wire-edge') {
      for (const r of polylineToSegmentRects(points, 0.16, 1.5)) this.wireOutlines.push(r);
    } else if (look === 'draft-dim' || look === 'draft-ext' || look === 'draft-tick') {
      for (const r of polylineToSegmentRects(points, 0.18, 1.5)) this.dimLines.push(r);
    }
  }

  path(d: string, look: string, covered: Point[], around = 0.5, attributes: Record<string, string | number> = {}) {
    this.addShape('path', { d, class: look, ...attributes }, covered, around);
  }

  circle([cx, cy]: Point, r: number, look: string, attributes: Record<string, string | number> = {}) {
    this.addShape('circle', { cx: cx.toFixed(2), cy: cy.toFixed(2), r: r.toFixed(2), class: look, ...attributes }, [[cx, cy]], r + 0.3);
    if (look === 'draft-wire-edge' && r > 0.1) {
      const segs = Math.max(12, Math.min(48, Math.ceil((2 * Math.PI * r) / 2.5)));
      const ringPts: Point[] = [];
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        ringPts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
      }
      for (const rect of polylineToSegmentRects(ringPts, 0.16, 2.5)) this.wireOutlines.push(rect);
    }
  }

  rect(x: number, y: number, width: number, height: number, look: string, attributes: Record<string, string | number> = {}) {
    this.addShape(
      'rect',
      { x: x.toFixed(2), y: y.toFixed(2), width: width.toFixed(2), height: height.toFixed(2), class: look, ...attributes },
      [[x, y], [x + width, y + height]],
      0.3,
    );
  }

  text([x, y]: Point, words: string, look: string, height = MIN_FONT_MM, anchor: TextAnchor = 'middle', id = '') {
    const fontSizeMm = Math.max(MIN_FONT_MM, height);
    const measured = measureTextBox(words, x, y, fontSizeMm, anchor);
    this.addShape(
      'text',
      { x: x.toFixed(2), y: (y + fontSizeMm * 0.35).toFixed(2), class: look, 'font-size': fontSizeMm.toFixed(2), 'text-anchor': anchor },
      [[measured.x0, measured.y0], [measured.x1, measured.y1]],
      0.2,
      words,
    );
    this.labels.push({
      id: id || `t${this.labels.length}`,
      text: words,
      fontSizeMm,
      ...measured,
      anchorX: x,
      anchorY: y,
      textX: x,
      textY: y,
      textAnchor: anchor,
    });
  }

  /** Renders a collision-free LabelBox (plus its thin leader line when present). */
  placedLabel(label: LabelBox, look: string) {
    if (label.leader) {
      this.line(label.leader, 'leader');
      this.circle(label.leader[0], 0.55, 'leader-dot');
    }
    this.addShape(
      'text',
      {
        x: label.textX.toFixed(2),
        y: (label.textY + label.fontSizeMm * 0.35).toFixed(2),
        class: look,
        'font-size': label.fontSizeMm.toFixed(2),
        'text-anchor': label.textAnchor,
      },
      [[label.x0, label.y0], [label.x1, label.y1]],
      0.2,
      label.text,
    );
    this.labels.push(label);
    if (look === 'draft-dim-text' || look === 'draft-angle' || look === 'draft-note') {
      this.dimensionLabels.push(label);
    }
  }

  /** Fixed outer frame (for drawings laid out directly into a printed Area). */
  includeBox(x0: number, y0: number, x1: number, y1: number) {
    this.cover([x0, y0], 0);
    this.cover([x1, y1], 0);
  }

  get size(): Area {
    if (!Number.isFinite(this.box.left)) return { width: 10, height: 10 };
    return {
      width: this.box.right - this.box.left + 2 * MARGIN_MM,
      height: this.box.bottom - this.box.top + 2 * MARGIN_MM,
    };
  }

  fits({ width, height }: Area) {
    return this.size.width <= width && this.size.height <= height;
  }

  /** Computes the exact 1:1 tiling layout (single tile if it fits; multi-sheet tiles with match marks otherwise). */
  computeTiles(page: Area): TileInfo[] {
    const { width, height } = this.size;
    const left = (Number.isFinite(this.box.left) ? this.box.left : 0) - MARGIN_MM;
    const top = (Number.isFinite(this.box.top) ? this.box.top : 0) - MARGIN_MM;
    if (this.fits(page)) {
      return [{
        index: 0,
        row: 0,
        column: 0,
        rows: 1,
        columns: 1,
        x0: left,
        y0: top,
        x1: left + width,
        y1: top + height,
        matchMarks: [],
        joins: [],
      }];
    }
    const across = tileStarts(width, page.width);
    const down = tileStarts(height, page.height);
    const grid: (TileInfo | null)[][] = Array.from({ length: down.length }, () => Array(across.length).fill(null));
    const tiles: TileInfo[] = [];
    for (let row = 0; row < down.length && tiles.length < 16; row++) {
      const y = down[row];
      for (let column = 0; column < across.length && tiles.length < 16; column++) {
        const x = across[column];
        const tileW = Math.min(page.width, width - x);
        const tileH = Math.min(page.height, height - y);
        const wx = left + x;
        const wy = top + y;
        const hasAny = this.specs.some(
          s => s.x1 >= wx && s.x0 <= wx + tileW && s.y1 >= wy && s.y0 <= wy + tileH,
        );
        if (!hasAny) continue;
        const info: TileInfo = {
          index: tiles.length,
          row,
          column,
          rows: down.length,
          columns: across.length,
          x0: wx,
          y0: wy,
          x1: wx + tileW,
          y1: wy + tileH,
          matchMarks: [],
          joins: [],
        };
        grid[row][column] = info;
        tiles.push(info);
      }
    }
    // A page that would show only a sliver of the drawing (the last column or row: a few millimetres of wire) is
    // shifted in so it shows at least a tenth of the wires: the page under the drawing stays, the window moves.
    if (tiles.length > 0 && this.wires.length > 0) {
      const inkX0 = Math.min(...this.wires.map(r => r.x0)), inkX1 = Math.max(...this.wires.map(r => r.x1));
      const inkY0 = Math.min(...this.wires.map(r => r.y0)), inkY1 = Math.max(...this.wires.map(r => r.y1));
      const tenth = (lo: number, hi: number) => (hi - lo) * 0.1;
      for (const t of tiles) {
        if (t.columns > 1 && t.column === t.columns - 1) {
          const shown = Math.min(t.x1, inkX1) - Math.max(t.x0, inkX0);
          if (shown < tenth(inkX0, inkX1)) {
            const shift = tenth(inkX0, inkX1) - shown;
            const dx = Math.min(shift, t.x0 - left);
            if (dx > 0) { t.x0 -= dx; t.x1 -= dx; }
          }
        }
        if (t.rows > 1 && t.row === t.rows - 1) {
          const shown = Math.min(t.y1, inkY1) - Math.max(t.y0, inkY0);
          if (shown < tenth(inkY0, inkY1)) {
            const shift = tenth(inkY0, inkY1) - shown;
            const dy = Math.min(shift, t.y0 - top);
            if (dy > 0) { t.y0 -= dy; t.y1 -= dy; }
          }
        }
      }
    }
    if (tiles.length === 0) {
      return [{
        index: 0,
        row: 0,
        column: 0,
        rows: 1,
        columns: 1,
        x0: left,
        y0: top,
        x1: left + Math.min(page.width, width),
        y1: top + Math.min(page.height, height),
        matchMarks: [],
        joins: [],
      }];
    }
    const half = TILE_OVERLAP_MM / 2;
    for (const t of tiles) {
      const w = t.x1 - t.x0, h = t.y1 - t.y0;
      const leftNbr = t.column > 0 ? grid[t.row][t.column - 1] : null;
      const rightNbr = t.column < t.columns - 1 ? grid[t.row][t.column + 1] : null;
      const topNbr = t.row > 0 ? grid[t.row - 1][t.column] : null;
      const botNbr = t.row < t.rows - 1 ? grid[t.row + 1][t.column] : null;
      if (leftNbr) {
        t.joins.push({ edge: 'left', neighborTileIndex: leftNbr.index, seamName: `${t.row + 1}.${t.column}` });
        t.matchMarks.push([t.x0 + half, t.y0 + Math.min(18, h * 0.25)], [t.x0 + half, t.y1 - Math.min(18, h * 0.25)]);
      }
      if (rightNbr) {
        t.joins.push({ edge: 'right', neighborTileIndex: rightNbr.index, seamName: `${t.row + 1}.${t.column + 1}` });
        t.matchMarks.push([t.x1 - half, t.y0 + Math.min(18, h * 0.25)], [t.x1 - half, t.y1 - Math.min(18, h * 0.25)]);
      }
      if (topNbr) {
        t.joins.push({ edge: 'top', neighborTileIndex: topNbr.index, seamName: `${String.fromCharCode(64 + t.row)}.${t.column + 1}` });
        t.matchMarks.push([t.x0 + Math.min(18, w * 0.25), t.y0 + half], [t.x1 - Math.min(18, w * 0.25), t.y0 + half]);
      }
      if (botNbr) {
        t.joins.push({ edge: 'bottom', neighborTileIndex: botNbr.index, seamName: `${String.fromCharCode(65 + t.row)}.${t.column + 1}` });
        t.matchMarks.push([t.x0 + Math.min(18, w * 0.25), t.y1 - half], [t.x1 - Math.min(18, w * 0.25), t.y1 - half]);
      }
    }
    return tiles;
  }

  /** One picture at real 1:1 printed millimetres, or tiled across sheets with match marks and "join to sheet n" when larger than a page. */
  pictures(page: Area): SVGElement[] {
    const tiles = this.computeTiles(page);
    if (tiles.length === 1) {
      const t = tiles[0];
      return [this.window(t.x0, t.y0, t.x1 - t.x0, t.y1 - t.y0)];
    }
    return tiles.map(t =>
      this.window(
        t.x0,
        t.y0,
        t.x1 - t.x0,
        t.y1 - t.y0,
        joinLines(t),
      ),
    );
  }

  /** Renders as a single 1:1 printed-mm SVG (for drawings already sized to their printed area). */
  toSvg(): SVGElement {
    return this.pictures({ width: Infinity, height: Infinity })[0];
  }

  private window(x: number, y: number, width: number, height: number, extra: SVGElement[] = []): SVGElement {
    const xMax = x + width;
    const yMax = y + height;
    const children: SVGElement[] = [];
    for (const spec of this.specs) {
      if (Number.isFinite(spec.x0) && (spec.x1 < x || spec.x0 > xMax || spec.y1 < y || spec.y0 > yMax)) continue;
      children.push(spec.text !== undefined ? drawn(spec.tag, spec.attrs, spec.text) : drawn(spec.tag, spec.attrs));
    }
    return drawn(
      'svg',
      {
        width: `${width.toFixed(2)}mm`,
        height: `${height.toFixed(2)}mm`,
        viewBox: `${x.toFixed(2)} ${y.toFixed(2)} ${width.toFixed(2)} ${height.toFixed(2)}`,
      },
      ...children,
      ...extra,
    );
  }
}

/** Start of each sheet window along one axis, in drawing millimetres. The last window ends at the drawing's far
 *  edge and is a full page wide (high) whenever the drawing is at least that big on the axis: the windows before it
 *  stay on the page steps, so the last window overlaps the one before by less than TILE_OVERLAP_MM, never leaving a
 *  strip between them (a strip would fall on no sheet at all). */
function tileStarts(whole: number, page: number): number[] {
  const step = page - TILE_OVERLAP_MM;
  const count = whole <= page ? 1 : Math.ceil((whole - page) / step) + 1;
  const lastStart = Math.max(0, whole - page);
  return Array.from({ length: count }, (_, index) => Math.min(index * step, lastStart));
}

function matchMark(cx: number, cy: number): SVGElement[] {
  const r = 2.1;
  return [
    drawn('circle', { cx: cx.toFixed(2), cy: cy.toFixed(2), r: r.toFixed(2), class: 'match-mark' }),
    drawn('line', { x1: (cx - 3.2).toFixed(2), y1: cy.toFixed(2), x2: (cx + 3.2).toFixed(2), y2: cy.toFixed(2), class: 'match-mark' }),
    drawn('line', { x1: cx.toFixed(2), y1: (cy - 3.2).toFixed(2), x2: cx.toFixed(2), y2: (cy + 3.2).toFixed(2), class: 'match-mark' }),
  ];
}

function joinLines(tile: TileInfo): SVGElement[] {
  const half = TILE_OVERLAP_MM / 2;
  const lines: SVGElement[] = [];
  const x = tile.x0, y = tile.y0;
  const w = tile.x1 - tile.x0, h = tile.y1 - tile.y0;
  const add = (from: Point, to: Point, neighborTileIndex: number, seamName: string, upright: boolean) => {
    const place: Point = upright ? [from[0], y + h * 0.5] : [x + w * 0.5, from[1]];
    lines.push(
      drawn('line', { x1: from[0].toFixed(2), y1: from[1].toFixed(2), x2: to[0].toFixed(2), y2: to[1].toFixed(2), class: 'join' }),
      drawn(
        'text',
        {
          x: place[0].toFixed(2),
          y: (place[1] - 1.2).toFixed(2),
          class: 'join-name',
          'data-join-tile': String(neighborTileIndex),
          'data-join-seam': seamName,
          'font-size': JOIN_TEXT_MM,
          'text-anchor': 'middle',
          ...(upright ? { transform: `rotate(-90 ${place[0].toFixed(2)} ${place[1].toFixed(2)})` } : {}),
        },
        `join to sheet ${neighborTileIndex + 1} (${seamName})`,
      ),
    );
  };
  for (const j of tile.joins) {
    if (j.edge === 'left') add([x + half, y], [x + half, y + h], j.neighborTileIndex, j.seamName, true);
    if (j.edge === 'right') add([x + w - half, y], [x + w - half, y + h], j.neighborTileIndex, j.seamName, true);
    if (j.edge === 'top') add([x, y + half], [x + w, y + half], j.neighborTileIndex, j.seamName, false);
    if (j.edge === 'bottom') add([x, y + h - half], [x + w, y + h - half], j.neighborTileIndex, j.seamName, false);
  }
  for (const [mx, my] of tile.matchMarks) lines.push(...matchMark(mx, my));
  return lines;
}
