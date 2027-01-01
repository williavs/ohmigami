// 2D drafting paper for Paper-to-Brass:
// - Drag any existing corner to reshape the brass live (shared corners move together).
// - Unified Pen: drag = freehand stroke, tap-tap-tap = crisp corners (no Pen/Points choice).
// - Auto-mirror when a stroke starts on the centre line (overrideable via Mirror in More).
// - Light mode, Eraser, and Move spin line modes.
import {
  DEFAULT_WIRE_DIAMETER_MM,
  type DrawPath,
  type DrawPiece,
  type Point2,
} from './format.ts';
import {
  mirrorPath,
  snapPointToPaths,
  validateWirePath,
  wireifyStroke,
  type WireifyResult,
} from './wireify.ts';

export type PaperTool = 'pen' | 'light' | 'eraser' | 'axis';
export type MirrorMode = 'auto' | 'on' | 'off';

export type PaperCallbacks = {
  getPiece: () => DrawPiece;
  getWireDiameterMm: () => number;
  getSuggestedPathIds: () => ReadonlySet<string>;
  isFirstSight: () => boolean;
  onCommitPaths: (paths: DrawPath[]) => void;
  onErasePath: (pathId: string) => void;
  onSetSpinAxis: (axisX: number) => void;
  onCornerDragStart: () => void;
  onCornerDragStep: () => void;
  onCornerDragEnd: (moved: boolean) => void;
  onPendingChange: () => void;
  onLiveMessage: (message: string, isError: boolean) => void;
};

const SHEET_W_MM = 120;
const SHEET_H_MM = 120;
const CENTRE_LINE_X_MM = 60;
const AUTO_MIRROR_TOL_MM = 6.5;
const GRID_MINOR_MM = 5;
const GRID_MAJOR_MM = 10;
const ERASER_HIT_MM = 6.5;
const POINTS_CLOSE_MM = 6.5;
const DRAG_THRESHOLD_PX = 6;
const SHARED_CORNER_TOL_MM = 0.65;

const dist2 = (a: Point2, b: Point2): number => Math.hypot(b[0] - a[0], b[1] - a[1]);
const round1 = (v: number): number => Math.round(v * 10) / 10;

let idCounter = 1;
const nextPathId = (prefix: string) => `${prefix}-${idCounter++}`;

/** True when a stroke starting at `startPoint` is on the centre line and should auto-mirror. */
export function shouldAutoMirror(startPoint: Point2, axisX: number, toleranceMm = AUTO_MIRROR_TOL_MM): boolean {
  return Math.abs(startPoint[0] - axisX) <= toleranceMm;
}

function pointToSegDist(p: Point2, a: Point2, b: Point2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return dist2(p, a);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  return Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t));
}

type CornerRef = {
  pathIndex: number;
  pointIndex: number;
  original: Point2;
};

type CornerDragState = {
  refs: CornerRef[];
  lastValid: Point2;
  current: Point2;
  invalidReason?: string;
  moved: boolean;
  notifiedStart: boolean;
};

export function createPaperCanvas(canvas: HTMLCanvasElement, callbacks: PaperCallbacks) {
  const ctx = canvas.getContext('2d')!;
  let tool: PaperTool = 'pen';
  let mirrorMode: MirrorMode = 'auto';

  // View transform: paper mm -> canvas CSS px
  let viewMinX = -10;
  let viewMinY = -10;
  let pxPerMm = 3.2;

  // Pointer & stroke state
  let activePointerId: number | undefined;
  let downPx: [number, number] | undefined;
  let downMm: Point2 | undefined;
  let isFreehandDrag = false;
  let rawStroke: Point2[] = [];
  let liveResult: WireifyResult | undefined;
  let pendingPoints: Point2[] = [];
  let hoverMm: Point2 | undefined;
  let hoveredCorner: Point2 | undefined;
  let cornerDrag: CornerDragState | undefined;
  let errorFlash: { path: DrawPath; badSegments: number[]; reason: string; until: number } | undefined;

  function currentMirrorAxisX(): number {
    const piece = callbacks.getPiece();
    if (piece.raise.mode === 'spin' && piece.raise.axisX !== undefined) return piece.raise.axisX;
    if (!piece.paths.length) return CENTRE_LINE_X_MM;
    let minX = Infinity, maxX = -Infinity;
    for (const p of piece.paths) {
      for (const [x] of p.points) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
    if (Number.isFinite(minX) && maxX - minX > 8) {
      // Keep the sheet centre line if paths were mirrored around it.
      if (piece.paths.some(p => p.id.endsWith('-m'))) {
        return Math.round(((minX + maxX) * 0.5) * 2) / 2;
      }
      return Math.round(((minX + maxX) * 0.5) * 2) / 2;
    }
    return CENTRE_LINE_X_MM;
  }

  function isMirrorActiveForStart(startPt: Point2): boolean {
    if (mirrorMode === 'on') return true;
    if (mirrorMode === 'off') return false;
    const piece = callbacks.getPiece();
    if (piece.raise.mode === 'spin' && piece.paths.length > 0) return false;
    return shouldAutoMirror(startPt, currentMirrorAxisX());
  }

  function fitPieceToCanvas() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    const piece = callbacks.getPiece();
    let minX = 0, maxX = SHEET_W_MM, minY = 0, maxY = SHEET_H_MM;
    if (piece.paths.length) {
      minX = Infinity; maxX = -Infinity; minY = Infinity; maxY = -Infinity;
      for (const path of piece.paths) {
        for (const [x, y] of path.points) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
      if (piece.raise.mode === 'spin' && piece.raise.axisX !== undefined) {
        minX = Math.min(minX, piece.raise.axisX);
        maxX = Math.max(maxX, piece.raise.axisX);
      }
      const padX = Math.max(22, (maxX - minX) * 0.28);
      const padY = Math.max(20, (maxY - minY) * 0.24);
      minX = Math.floor((minX - padX) / 10) * 10;
      maxX = Math.ceil((maxX + padX) / 10) * 10;
      minY = Math.floor((minY - padY) / 10) * 10;
      maxY = Math.ceil((maxY + padY) / 10) * 10;
    } else {
      minX = 0; maxX = SHEET_W_MM; minY = -6; maxY = SHEET_H_MM;
    }
    const spanX = Math.max(60, maxX - minX);
    const spanY = Math.max(60, maxY - minY);
    const margin = w < 180 ? 8 : 24;
    pxPerMm = Math.max(0.5, Math.min((w - margin * 2) / spanX, (h - margin * 2) / spanY));
    const drawnW = spanX * pxPerMm;
    const drawnH = spanY * pxPerMm;
    viewMinX = minX - (w - drawnW) / (2 * pxPerMm);
    viewMinY = minY - (h - drawnH) / (2 * pxPerMm);
    render();
  }

  function mmToPx(pt: Point2): Point2 {
    const h = canvas.clientHeight || 400;
    return [(pt[0] - viewMinX) * pxPerMm, h - (pt[1] - viewMinY) * pxPerMm];
  }

  function pxToMm(clientX: number, clientY: number): Point2 {
    const rect = canvas.getBoundingClientRect();
    const xPx = clientX - rect.left;
    const yPx = clientY - rect.top;
    const h = rect.height || 400;
    return [
      Math.round((viewMinX + xPx / pxPerMm) * 100) / 100,
      Math.round((viewMinY + (h - yPx) / pxPerMm) * 100) / 100,
    ];
  }

  function hitCornerAt(pt: Point2): CornerRef[] | undefined {
    const piece = callbacks.getPiece();
    const hitRadiusMm = Math.max(5.0, 17 / Math.max(0.8, pxPerMm));
    let bestPt: Point2 | undefined;
    let bestDist = hitRadiusMm;
    for (const path of piece.paths) {
      if (path.kind !== 'wire') continue;
      for (const corner of path.points) {
        const d = dist2(pt, corner);
        if (d < bestDist) {
          bestDist = d;
          bestPt = corner;
        }
      }
    }
    if (!bestPt) return undefined;
    const refs: CornerRef[] = [];
    piece.paths.forEach((path, pathIndex) => {
      if (path.kind !== 'wire') return;
      path.points.forEach((corner, pointIndex) => {
        if (dist2(corner, bestPt!) <= SHARED_CORNER_TOL_MM) {
          refs.push({ pathIndex, pointIndex, original: [corner[0], corner[1]] });
        }
      });
    });
    return refs.length ? refs : undefined;
  }

  function hitPathAt(pt: Point2): DrawPath | undefined {
    const piece = callbacks.getPiece();
    let best: DrawPath | undefined;
    let bestDist = Math.max(ERASER_HIT_MM, 14 / Math.max(0.8, pxPerMm));
    for (const path of piece.paths) {
      const n = path.points.length;
      const count = path.closed && n >= 3 ? n : n - 1;
      for (let i = 0; i < count; i++) {
        const d = pointToSegDist(pt, path.points[i], path.points[(i + 1) % n]);
        if (d < bestDist) {
          bestDist = d;
          best = path;
        }
      }
    }
    return best;
  }

  function applyCornerPosition(refs: readonly CornerRef[], target: Point2): { ok: boolean; reason?: string } {
    const piece = callbacks.getPiece();
    const nextPt: Point2 = [round1(target[0]), round1(Math.max(0, target[1]))];
    const touchedPaths = new Set<number>();
    for (const ref of refs) {
      const path = piece.paths[ref.pathIndex];
      if (!path) continue;
      path.points[ref.pointIndex] = [nextPt[0], nextPt[1]];
      touchedPaths.add(ref.pathIndex);
    }
    const wireDia = callbacks.getWireDiameterMm();
    for (const idx of touchedPaths) {
      const check = validateWirePath(piece.paths[idx], wireDia);
      if (!check.ok) return { ok: false, reason: check.reason };
    }
    return { ok: true };
  }

  function commitResult(result: WireifyResult) {
    if (!result.ok) {
      const reason = result.reason ?? 'Cannot bend this line.';
      errorFlash = {
        path: result.path,
        badSegments: result.badSegments,
        reason,
        until: performance.now() + 3400,
      };
      callbacks.onLiveMessage(reason, true);
      render();
      return;
    }
    errorFlash = undefined;
    const committed: DrawPath[] = [result.path];
    const shouldMirror = result.path.points.length > 0 && isMirrorActiveForStart(result.path.points[0]);
    if (shouldMirror) {
      const axis = currentMirrorAxisX();
      const mirrored = mirrorPath(result.path, axis, '-m');
      const sameAsOriginal = mirrored.points.every((p, idx) => dist2(p, result.path.points[idx]) < 1.0);
      if (!sameAsOriginal) committed.push(mirrored);
    }
    callbacks.onCommitPaths(committed);
    render();
  }

  function finishPendingPoints(forceClose = false) {
    if (pendingPoints.length < 2) {
      pendingPoints = [];
      callbacks.onPendingChange();
      render();
      return;
    }
    const piece = callbacks.getPiece();
    const res = wireifyStroke({
      rawPoints: pendingPoints,
      kind: 'wire',
      mode: 'points',
      existingPaths: piece.paths,
      wireDiameterMm: callbacks.getWireDiameterMm(),
      id: nextPathId('wire'),
      closedHint: forceClose,
    });
    pendingPoints = [];
    callbacks.onPendingChange();
    commitResult(res);
  }

  function cancelPendingPoints() {
    pendingPoints = [];
    callbacks.onPendingChange();
    render();
  }

  function renderPath(
    path: DrawPath,
    style: {
      color: string;
      width: number;
      dashed?: number[];
      glow?: boolean;
      badSegments?: readonly number[];
      showHandles?: boolean;
      compact?: boolean;
    },
  ) {
    const pts = path.points;
    if (pts.length < 2) return;
    const n = pts.length;
    const segCount = path.closed && n >= 3 ? n : n - 1;
    const badSet = new Set(style.badSegments ?? []);

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (style.glow) {
      ctx.beginPath();
      const [sx, sy] = mmToPx(pts[0]);
      ctx.moveTo(sx, sy);
      for (let i = 1; i < n; i++) {
        const [px, py] = mmToPx(pts[i]);
        ctx.lineTo(px, py);
      }
      ctx.strokeStyle = 'rgba(255, 200, 75, 0.36)';
      ctx.lineWidth = style.width + (style.compact ? 4 : 8);
      ctx.stroke();
    }

    for (let i = 0; i < segCount; i++) {
      const [ax, ay] = mmToPx(pts[i]);
      const [bx, by] = mmToPx(pts[(i + 1) % n]);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      const isBad = badSet.has(i);
      ctx.strokeStyle = isBad ? '#e02818' : style.color;
      ctx.lineWidth = isBad ? style.width + 1.5 : style.width;
      ctx.setLineDash(style.dashed ?? []);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    if (!style.compact) {
      const handleR = style.showHandles ? 5.2 : Math.max(2.5, style.width * 0.72);
      for (const pt of pts) {
        const [px, py] = mmToPx(pt);
        const isGrabbed = Boolean(cornerDrag && dist2(pt, cornerDrag.current) < 1.0);
        const isHovered = Boolean(!cornerDrag && hoveredCorner && dist2(pt, hoveredCorner) < 1.0);
        if (style.showHandles && (isGrabbed || isHovered || callbacks.isFirstSight())) {
          ctx.beginPath();
          ctx.arc(px, py, isGrabbed ? 11 : isHovered ? 9.5 : 8, 0, Math.PI * 2);
          ctx.fillStyle = isGrabbed
            ? 'rgba(223, 169, 72, 0.38)'
            : isHovered
              ? 'rgba(223, 169, 72, 0.28)'
              : 'rgba(138, 96, 22, 0.14)';
          ctx.fill();
        }
        ctx.beginPath();
        ctx.arc(px, py, isGrabbed ? handleR + 1.2 : handleR, 0, Math.PI * 2);
        ctx.fillStyle = badSet.size ? '#e02818' : isGrabbed ? '#c47b08' : style.color;
        ctx.fill();
        if (style.showHandles) {
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = '#faf6ee';
          ctx.stroke();
        }
      }

      if (path.kind === 'light' && pts.length >= 2) {
        const [ax, ay] = mmToPx(pts[0]);
        const [bx, by] = mmToPx(pts[1]);
        const mx = (ax + bx) * 0.5;
        const my = (ay + by) * 0.5 - 9;
        ctx.font = '600 11px "Atkinson Hyperlegible Next", system-ui, sans-serif';
        ctx.fillStyle = '#7a4800';
        ctx.textAlign = 'center';
        ctx.fillText(`${path.stickLengthMm ?? Math.round(dist2(pts[0], pts[1]))} mm`, mx, my);
      }
    }
    ctx.restore();
  }

  function render() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    const compact = w < 180 || h < 140;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Warm drafting paper ground
    ctx.fillStyle = '#faf6ee';
    ctx.fillRect(0, 0, w, h);

    // Grid (skip minor lines when compact thumbnail)
    const maxX = viewMinX + w / pxPerMm;
    const maxY = viewMinY + h / pxPerMm;
    const step = compact ? GRID_MAJOR_MM * 2 : GRID_MINOR_MM;
    const startX = Math.floor(viewMinX / step) * step;
    const startY = Math.floor(viewMinY / step) * step;

    for (let x = startX; x <= maxX; x += step) {
      const isMajor = Math.abs(x % GRID_MAJOR_MM) < 1e-6;
      const [px] = mmToPx([x, 0]);
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.strokeStyle = isMajor ? '#e4dccb' : '#f0eadf';
      ctx.lineWidth = isMajor ? 1 : 0.7;
      ctx.stroke();
    }
    for (let y = startY; y <= maxY; y += step) {
      const isMajor = Math.abs(y % GRID_MAJOR_MM) < 1e-6;
      const [, py] = mmToPx([0, y]);
      ctx.beginPath();
      ctx.moveTo(0, py);
      ctx.lineTo(w, py);
      ctx.strokeStyle = isMajor ? '#e4dccb' : '#f0eadf';
      ctx.lineWidth = isMajor ? 1 : 0.7;
      ctx.stroke();
    }

    // Subtle ground baseline (y = 0 mm)
    const [, groundY] = mmToPx([0, 0]);
    if (groundY >= 0 && groundY <= h) {
      ctx.beginPath();
      ctx.moveTo(0, groundY);
      ctx.lineTo(w, groundY);
      ctx.strokeStyle = '#b4946c';
      ctx.lineWidth = compact ? 1 : 1.5;
      ctx.stroke();
    }

    const piece = callbacks.getPiece();

    // Gentle centre line on empty paper (or when Mirror is explicitly On) so auto-mirror is discoverable.
    const showCentreLine = !compact && ((piece.paths.length === 0 && mirrorMode !== 'off') || mirrorMode === 'on');
    if (showCentreLine) {
      const mxMm = currentMirrorAxisX();
      const [mx] = mmToPx([mxMm, 0]);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(mx, 0);
      ctx.lineTo(mx, h);
      ctx.strokeStyle = mirrorMode === 'on' ? 'rgba(139, 90, 20, 0.55)' : 'rgba(139, 90, 20, 0.28)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 5]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Spin axis line (subtle unless actively moving it)
    if (!compact && piece.raise.mode === 'spin' && (tool === 'axis' || piece.paths.length > 0)) {
      let axisX = piece.raise.axisX;
      if (axisX === undefined && piece.paths.length) {
        axisX = Math.min(...piece.paths.flatMap(p => p.points.map(pt => pt[0])));
      }
      if (axisX !== undefined) {
        const [ax] = mmToPx([axisX, 0]);
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(ax, 0);
        ctx.lineTo(ax, h);
        ctx.strokeStyle = tool === 'axis' ? '#2563a6' : 'rgba(37, 99, 166, 0.35)';
        ctx.lineWidth = tool === 'axis' ? 1.8 : 1.2;
        ctx.setLineDash([6, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }
    }

    // Committed paths on this piece
    const suggested = callbacks.getSuggestedPathIds();
    const dragHandles = !compact && tool === 'pen' && pendingPoints.length === 0;
    for (const path of piece.paths) {
      if (path.kind === 'light') {
        renderPath(path, { color: '#e69b10', width: compact ? 2.5 : 4, glow: true, compact });
      } else if (suggested.has(path.id)) {
        renderPath(path, {
          color: '#d46a00',
          width: compact ? 2.5 : 3.8,
          dashed: [6, 4],
          showHandles: dragHandles,
          compact,
        });
      } else {
        renderPath(path, {
          color: '#8a6016',
          width: compact ? 2.2 : 3,
          showHandles: dragHandles,
          compact,
        });
      }
    }

    // Pending corners from tap-tap-tap
    if (!compact && pendingPoints.length) {
      const previewPts = hoverMm ? [...pendingPoints, hoverMm] : pendingPoints;
      const previewPath: DrawPath = { id: 'pending', kind: 'wire', points: previewPts, closed: false };
      renderPath(previewPath, { color: '#3b6e8c', width: 2.5, dashed: [5, 4] });
      if (pendingPoints.length >= 3) {
        const [sx, sy] = mmToPx(pendingPoints[0]);
        ctx.beginPath();
        ctx.arc(sx, sy, 9, 0, Math.PI * 2);
        ctx.strokeStyle = '#2b6cb0';
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
      if (isMirrorActiveForStart(pendingPoints[0])) {
        const mirrored = mirrorPath(previewPath, currentMirrorAxisX(), '-prev');
        renderPath(mirrored, { color: '#8a6016', width: 2, dashed: [4, 4] });
      }
    }

    // Live freehand / light stroke preview
    if (rawStroke.length >= 2) {
      ctx.save();
      ctx.beginPath();
      const [rx0, ry0] = mmToPx(rawStroke[0]);
      ctx.moveTo(rx0, ry0);
      for (let i = 1; i < rawStroke.length; i++) {
        const [rx, ry] = mmToPx(rawStroke[i]);
        ctx.lineTo(rx, ry);
      }
      ctx.strokeStyle = 'rgba(110, 95, 75, 0.30)';
      ctx.lineWidth = 1.3;
      ctx.stroke();
      ctx.restore();

      if (liveResult) {
        if (liveResult.ok) {
          renderPath(liveResult.path, {
            color: liveResult.path.kind === 'light' ? '#e69b10' : '#8a6016',
            width: liveResult.path.kind === 'light' ? 4 : 3.2,
            glow: liveResult.path.kind === 'light',
            compact,
          });
          if (liveResult.path.points.length && isMirrorActiveForStart(liveResult.path.points[0])) {
            const mirrored = mirrorPath(liveResult.path, currentMirrorAxisX(), '-prev');
            renderPath(mirrored, {
              color: liveResult.path.kind === 'light' ? '#e69b10' : '#8a6016',
              width: 2.3,
              dashed: [4, 3],
              glow: liveResult.path.kind === 'light',
              compact,
            });
          }
        } else {
          renderPath(liveResult.path, {
            color: '#c92316',
            width: 3,
            dashed: [4, 3],
            badSegments: liveResult.badSegments.length
              ? liveResult.badSegments
              : liveResult.path.points.slice(1).map((_, i) => i),
            compact,
          });
        }
      }
    }

    // Brief red flash when an invalid stroke was lifted
    if (errorFlash) {
      if (performance.now() < errorFlash.until) {
        renderPath(errorFlash.path, {
          color: '#c92316',
          width: 3.2,
          badSegments: errorFlash.badSegments.length
            ? errorFlash.badSegments
            : errorFlash.path.points.slice(1).map((_, i) => i),
          compact,
        });
      } else {
        errorFlash = undefined;
      }
    }
  }

  function updateLiveStroke() {
    if (rawStroke.length < 2) return;
    const piece = callbacks.getPiece();
    liveResult = wireifyStroke({
      rawPoints: rawStroke,
      kind: tool === 'light' ? 'light' : 'wire',
      mode: 'freehand',
      existingPaths: piece.paths,
      wireDiameterMm: callbacks.getWireDiameterMm(),
      id: nextPathId(tool === 'light' ? 'light' : 'wire'),
    });
    render();
  }

  function handleTapPoint(pt: Point2) {
    const piece = callbacks.getPiece();
    let snapped = snapPointToPaths(pt, piece.paths).point;
    // Gently snap first tap to the centre line when auto-mirroring on empty paper.
    if (pendingPoints.length === 0 && piece.paths.length === 0 && mirrorMode !== 'off') {
      const axis = currentMirrorAxisX();
      if (Math.abs(snapped[0] - axis) <= 4.0) snapped = [axis, snapped[1]];
    }
    if (pendingPoints.length >= 3 && dist2(pt, pendingPoints[0]) <= POINTS_CLOSE_MM) {
      finishPendingPoints(true);
      return;
    }
    if (pendingPoints.length >= 2 && dist2(pt, pendingPoints[pendingPoints.length - 1]) <= 3.5) {
      finishPendingPoints(false);
      return;
    }
    pendingPoints.push(snapped);
    callbacks.onPendingChange();
    render();
  }

  canvas.addEventListener('pointerdown', event => {
    if (event.button > 0) return;
    if (activePointerId !== undefined) return;
    const pt = pxToMm(event.clientX, event.clientY);

    if (tool === 'axis') {
      callbacks.onSetSpinAxis(Math.round(pt[0]));
      tool = 'pen';
      render();
      return;
    }

    if (tool === 'eraser') {
      activePointerId = event.pointerId;
      canvas.setPointerCapture(event.pointerId);
      const hit = hitPathAt(pt);
      if (hit) callbacks.onErasePath(hit.id);
      render();
      return;
    }

    if (tool === 'light') {
      activePointerId = event.pointerId;
      canvas.setPointerCapture(event.pointerId);
      errorFlash = undefined;
      rawStroke = [pt];
      liveResult = undefined;
      render();
      return;
    }

    // Unified Pen: check if pressing an existing corner (when not mid-tap-chain).
    activePointerId = event.pointerId;
    canvas.setPointerCapture(event.pointerId);
    downPx = [event.clientX, event.clientY];
    downMm = pt;
    isFreehandDrag = false;
    errorFlash = undefined;

    if (pendingPoints.length === 0) {
      const refs = hitCornerAt(pt);
      if (refs) {
        const origin = refs[0].original;
        cornerDrag = {
          refs,
          lastValid: [origin[0], origin[1]],
          current: [origin[0], origin[1]],
          moved: false,
          notifiedStart: false,
        };
        canvas.style.cursor = 'grabbing';
        render();
        return;
      }
    }

    let startPt = pt;
    if (pendingPoints.length === 0 && callbacks.getPiece().paths.length === 0 && mirrorMode !== 'off') {
      const axis = currentMirrorAxisX();
      if (Math.abs(startPt[0] - axis) <= 4.0) startPt = [axis, startPt[1]];
    }
    rawStroke = [startPt];
    liveResult = undefined;
    render();
  });

  canvas.addEventListener('pointermove', event => {
    const pt = pxToMm(event.clientX, event.clientY);
    hoverMm = pt;

    if (activePointerId !== event.pointerId) {
      // Hover feedback on draggable corners
      if (tool === 'pen' && pendingPoints.length === 0) {
        const hit = hitCornerAt(pt);
        const nextHover = hit ? hit[0].original : undefined;
        const changed = Boolean(nextHover) !== Boolean(hoveredCorner) ||
          (nextHover && hoveredCorner && dist2(nextHover, hoveredCorner) > 0.2);
        hoveredCorner = nextHover;
        canvas.style.cursor = hoveredCorner ? 'grab' : 'crosshair';
        if (changed) render();
      } else if (pendingPoints.length) {
        render();
      }
      return;
    }

    if (tool === 'eraser') {
      const hit = hitPathAt(pt);
      if (hit) callbacks.onErasePath(hit.id);
      return;
    }

    if (tool === 'light') {
      rawStroke = [rawStroke[0], pt];
      updateLiveStroke();
      return;
    }

    // Active corner drag
    if (cornerDrag && downPx) {
      const movePx = Math.hypot(event.clientX - downPx[0], event.clientY - downPx[1]);
      if (!cornerDrag.moved && movePx < DRAG_THRESHOLD_PX) return;
      if (!cornerDrag.notifiedStart) {
        cornerDrag.notifiedStart = true;
        callbacks.onCornerDragStart();
      }
      cornerDrag.moved = true;
      cornerDrag.current = [round1(pt[0]), round1(Math.max(0, pt[1]))];
      const check = applyCornerPosition(cornerDrag.refs, cornerDrag.current);
      if (check.ok) {
        cornerDrag.lastValid = [cornerDrag.current[0], cornerDrag.current[1]];
        cornerDrag.invalidReason = undefined;
        callbacks.onCornerDragStep();
      } else {
        // Keep last valid position so the 3D brass never breaks mid-drag.
        applyCornerPosition(cornerDrag.refs, cornerDrag.lastValid);
        cornerDrag.invalidReason = check.reason;
      }
      render();
      return;
    }

    // Unified pen: distinguish tap from freehand drag by pointer movement
    if (!isFreehandDrag && downPx) {
      const movePx = Math.hypot(event.clientX - downPx[0], event.clientY - downPx[1]);
      if (movePx >= DRAG_THRESHOLD_PX) {
        if (pendingPoints.length >= 2) finishPendingPoints(false);
        else if (pendingPoints.length === 1) {
          pendingPoints = [];
          callbacks.onPendingChange();
        }
        isFreehandDrag = true;
      }
    }

    if (isFreehandDrag) {
      if (dist2(rawStroke[rawStroke.length - 1], pt) >= 0.4) rawStroke.push(pt);
      updateLiveStroke();
    }
  });

  const endPointer = (event: PointerEvent) => {
    if (activePointerId !== event.pointerId) return;
    activePointerId = undefined;
    try { canvas.releasePointerCapture(event.pointerId); } catch {}

    if (cornerDrag) {
      const state = cornerDrag;
      cornerDrag = undefined;
      canvas.style.cursor = 'crosshair';
      if (state.moved) {
        applyCornerPosition(state.refs, state.lastValid);
        if (state.invalidReason) callbacks.onLiveMessage(state.invalidReason, true);
        callbacks.onCornerDragEnd(true);
      } else if (downMm) {
        // Short tap on an existing corner starts a corner-tap chain from it.
        handleTapPoint(state.refs[0].original);
      }
      downPx = undefined;
      downMm = undefined;
      render();
      return;
    }

    if (tool === 'light') {
      if (rawStroke.length >= 2) {
        updateLiveStroke();
        const result = liveResult;
        rawStroke = [];
        liveResult = undefined;
        if (result) commitResult(result);
      } else {
        rawStroke = [];
        liveResult = undefined;
      }
      render();
      return;
    }

    if (tool === 'pen') {
      if (isFreehandDrag && rawStroke.length >= 2) {
        updateLiveStroke();
        const result = liveResult;
        rawStroke = [];
        liveResult = undefined;
        isFreehandDrag = false;
        if (result) commitResult(result);
      } else if (downMm) {
        rawStroke = [];
        liveResult = undefined;
        isFreehandDrag = false;
        handleTapPoint(downMm);
      }
      downPx = undefined;
      downMm = undefined;
      render();
    }
  };

  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('dblclick', () => {
    if (tool === 'pen' && pendingPoints.length >= 2) finishPendingPoints(false);
  });

  new ResizeObserver(() => fitPieceToCanvas()).observe(canvas);

  return {
    setTool(next: PaperTool) {
      if (pendingPoints.length >= 2 && next !== 'pen') finishPendingPoints(false);
      else if (pendingPoints.length) {
        pendingPoints = [];
        callbacks.onPendingChange();
      }
      tool = next;
      canvas.style.cursor = next === 'axis' ? 'col-resize' : 'crosshair';
      render();
    },
    getTool: () => tool,
    setMirrorMode(next: MirrorMode) {
      mirrorMode = next;
      render();
    },
    getMirrorMode: () => mirrorMode,
    getMirrorAxisX: currentMirrorAxisX,
    hasPendingPoints: () => pendingPoints.length > 0,
    pendingPointCount: () => pendingPoints.length,
    finishPendingPoints,
    cancelPendingPoints,
    fit: fitPieceToCanvas,
    render,
    /** Programmatic helper for clip recording & deterministic tests (freehand drag). */
    previewStrokeMm(points: Point2[], kind: 'wire' | 'light' = 'wire') {
      rawStroke = points.map(p => [p[0], p[1]]);
      tool = kind === 'light' ? 'light' : 'pen';
      updateLiveStroke();
    },
    commitPreviewStroke() {
      const res = liveResult;
      rawStroke = [];
      liveResult = undefined;
      if (res) commitResult(res);
    },
    /** Programmatic helper for tap-tap-tap corner tests. */
    tapCornerMm(point: Point2) {
      tool = 'pen';
      handleTapPoint(point);
    },
    /** Programmatic helper to drag a corner cleanly in tests & clips. */
    dragCornerMm(pathIndex: number, pointIndex: number, toPoint: Point2): boolean {
      const piece = callbacks.getPiece();
      const targetPath = piece.paths[pathIndex];
      if (!targetPath || !targetPath.points[pointIndex]) return false;
      const origin = targetPath.points[pointIndex];
      const refs: CornerRef[] = [];
      piece.paths.forEach((p, pIdx) => {
        if (p.kind !== 'wire') return;
        p.points.forEach((pt, i) => {
          if (dist2(pt, origin) <= SHARED_CORNER_TOL_MM) {
            refs.push({ pathIndex: pIdx, pointIndex: i, original: [pt[0], pt[1]] });
          }
        });
      });
      callbacks.onCornerDragStart();
      const check = applyCornerPosition(refs, toPoint);
      if (!check.ok) {
        for (const r of refs) piece.paths[r.pathIndex].points[r.pointIndex] = [r.original[0], r.original[1]];
        callbacks.onCornerDragEnd(false);
        return false;
      }
      callbacks.onCornerDragStep();
      callbacks.onCornerDragEnd(true);
      render();
      return true;
    },
    /** Returns screen client coordinates of an existing corner for real pointer drag verification. */
    cornerClientPx(pathIndex: number, pointIndex: number): [number, number] | undefined {
      const piece = callbacks.getPiece();
      const pt = piece.paths[pathIndex]?.points[pointIndex];
      if (!pt) return undefined;
      const [px, py] = mmToPx(pt);
      const rect = canvas.getBoundingClientRect();
      return [rect.left + px, rect.top + py];
    },
  };
}
