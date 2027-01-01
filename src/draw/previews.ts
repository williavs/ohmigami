// Three live 3D previews (Flat, Doubled, Spun) built directly from raisePiece() so what you see
// in each preview picture is guaranteed identical to what tapping it builds.
import type { V3 } from '../types.ts';
import {
  DEFAULT_WIRE_DIAMETER_MM,
  clampDepth,
  type DrawPiece,
  type RaiseRule,
} from './format.ts';
import { raisePiece, type RaisedPiece } from './raise.ts';

export type RaisePreviewId = 'flat' | 'double' | 'spin';

export type RaisePreview = {
  id: RaisePreviewId;
  label: string;
  raise: RaiseRule;
  raised: RaisedPiece;
};

function bounds2D(piece: DrawPiece): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const path of piece.paths) {
    for (const [x, y] of path.points) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX)) return { minX: 0, maxX: 40, minY: 0, maxY: 40 };
  return { minX, maxX, minY, maxY };
}

/** Picks a sensible starting depth for Doubled based on the drawing's size. */
export function defaultDoubleDepthMm(piece: DrawPiece): number {
  if (piece.raise.mode === 'double') return clampDepth(piece.raise.depthMm);
  const b = bounds2D(piece);
  const span = Math.max(b.maxX - b.minX, b.maxY - b.minY);
  return clampDepth(Math.max(16, Math.min(36, Math.round(span * 0.35))));
}

/** Picks the natural spin axis: centre line when mirrored/symmetric, else the left edge of the drawn side. */
export function defaultSpinAxisX(piece: DrawPiece, centreAxisX?: number): number {
  if (piece.raise.mode === 'spin' && piece.raise.axisX !== undefined) return piece.raise.axisX;
  const b = bounds2D(piece);
  const hasMirroredPair = piece.paths.some(p => p.id.endsWith('-m'));
  if (hasMirroredPair && centreAxisX !== undefined) {
    return Math.round(centreAxisX * 100) / 100;
  }
  if (hasMirroredPair) {
    return Math.round(((b.minX + b.maxX) * 0.5) * 100) / 100;
  }
  if (centreAxisX !== undefined && b.minX < centreAxisX - 2 && b.maxX > centreAxisX + 2) {
    return Math.round(centreAxisX * 100) / 100;
  }
  return Math.round(b.minX * 100) / 100;
}

/** Builds the three live raise previews directly through raisePiece(). */
export function makeRaisePreviews(
  piece: DrawPiece,
  wireDiameterMm = DEFAULT_WIRE_DIAMETER_MM,
  centreAxisX?: number,
): RaisePreview[] {
  const flatRaise: RaiseRule = { mode: 'flat' };
  const doubleRaise: RaiseRule = {
    mode: 'double',
    depthMm: defaultDoubleDepthMm(piece),
    ...(piece.raise.mode === 'double' && piece.raise.taper !== undefined ? { taper: piece.raise.taper } : {}),
  };
  const spinRaise: RaiseRule = {
    mode: 'spin',
    sides: piece.raise.mode === 'spin' ? piece.raise.sides : 8,
    axisX: defaultSpinAxisX(piece, centreAxisX),
  };

  const build = (id: RaisePreviewId, label: string, raise: RaiseRule): RaisePreview => ({
    id,
    label,
    raise,
    raised: raisePiece({ ...piece, raise }, wireDiameterMm, 1, 0),
  });

  return [
    build('flat', 'Flat', flatRaise),
    build('double', 'Doubled', doubleRaise),
    build('spin', 'Spun', spinRaise),
  ];
}

/** Applies a chosen preview's RaiseRule onto a piece so raising it reproduces the exact preview geometry. */
export function applyRaisePreview(piece: DrawPiece, preview: RaisePreview): void {
  piece.raise = preview.raise.mode === 'flat'
    ? { mode: 'flat' }
    : preview.raise.mode === 'double'
      ? { ...preview.raise }
      : { ...preview.raise };
}

/** Renders a live isometric 3D brass picture of a RaisePreview onto a small 2D canvas. */
export function renderPreviewToCanvas(
  canvas: HTMLCanvasElement,
  preview: RaisePreview,
  palette: { background: string; brass: string; light: string; wood: string },
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.clientWidth || 120;
  const h = canvas.clientHeight || 86;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = palette.background;
  ctx.fillRect(0, 0, w, h);

  const segments = preview.raised.segments;
  if (!segments.length) return;

  // Isometric three-quarter camera angle matching the 3D studio view.
  const az = (32 * Math.PI) / 180;
  const el = (24 * Math.PI) / 180;
  const cosA = Math.cos(az), sinA = Math.sin(az);
  const cosE = Math.cos(el), sinE = Math.sin(el);
  const project = (p: V3): [number, number, number] => {
    const rx = p[0] * cosA - p[1] * sinA;
    const ry = p[0] * sinA + p[1] * cosA;
    const sx = rx;
    const sy = -(p[2] * cosE - ry * sinE);
    const depth = ry * cosE + p[2] * sinE;
    return [sx, sy, depth];
  };

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const projected = segments.map(seg => {
    const a = project(seg.a);
    const b = project(seg.b);
    minX = Math.min(minX, a[0], b[0]);
    maxX = Math.max(maxX, a[0], b[0]);
    minY = Math.min(minY, a[1], b[1]);
    maxY = Math.max(maxY, a[1], b[1]);
    return { a, b, depth: (a[2] + b[2]) * 0.5, kind: seg.kind };
  });

  const pad = 10;
  const spanX = Math.max(8, maxX - minX);
  const spanY = Math.max(8, maxY - minY);
  const scale = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanY);
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const toPx = (pt: [number, number, number]): [number, number] => [
    w * 0.5 + (pt[0] - cx) * scale,
    h * 0.5 + (pt[1] - cy) * scale,
  ];

  // Subtle wood baseline beneath the piece.
  ctx.strokeStyle = palette.wood;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(pad, h - 6);
  ctx.lineTo(w - pad, h - 6);
  ctx.stroke();

  // Painter's order (back to front) with subtle depth shading so 3D depth reads immediately.
  projected.sort((u, v) => v.depth - u.depth);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const count = projected.length;
  for (let i = 0; i < count; i++) {
    const seg = projected[i];
    const [ax, ay] = toPx(seg.a);
    const [bx, by] = toPx(seg.b);
    const frontness = count > 1 ? i / (count - 1) : 1;
    ctx.globalAlpha = 0.52 + 0.48 * frontness;
    ctx.strokeStyle = seg.kind === 'light' ? palette.light : palette.brass;
    ctx.lineWidth = seg.kind === 'light' ? 2.6 : 1.7 + 0.7 * frontness;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}
