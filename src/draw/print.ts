// Real-size 1:1 print templates in exact millimetres with a 100 mm check line.
import { INSIDE_BEND_RADIUS_MM, shapeOf } from '../guide/bends.ts';
import type { V3 } from '../types.ts';
import type { DrawDocument, DrawPiece } from './format.ts';

const PAD_MM = 12;

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
}

function pieceSvg(piece: DrawPiece, wireDiameterMm: number): string {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const path of piece.paths) {
    for (const [x, y] of path.points) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX)) {
    minX = 0; maxX = 80; minY = 0; maxY = 60;
  }
  const widthMm = Math.max(116, Math.ceil(maxX - minX + PAD_MM * 2));
  const heightMm = Math.max(40, Math.ceil(maxY - minY + PAD_MM * 2));
  const toSvgX = (x: number) => +(x - minX + PAD_MM).toFixed(2);
  const toSvgY = (y: number) => +(maxY - y + PAD_MM).toFixed(2);

  const lines: string[] = [];
  const cutNotes: string[] = [];

  if (piece.raise.mode === 'spin') {
    const ax = piece.raise.axisX ?? minX;
    const sx = toSvgX(ax);
    lines.push(`<line x1="${sx}" y1="4" x2="${sx}" y2="${heightMm - 4}" stroke="#1e4f87" stroke-width="0.35" stroke-dasharray="3 2" />`);
    lines.push(`<text x="${sx + 2}" y="9" font-size="3.2" fill="#1e4f87">Spin axis (${piece.raise.sides} sides)</text>`);
  }

  piece.paths.forEach((path, index) => {
    const pts = path.closed && path.points.length >= 3 ? [...path.points, path.points[0]] : path.points;
    const d = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${toSvgX(x)} ${toSvgY(y)}`).join(' ');
    if (path.kind === 'light') {
      lines.push(`<path d="${d}" fill="none" stroke="#d98200" stroke-width="1.4" stroke-dasharray="2.5 1.5" stroke-linecap="round" />`);
      cutNotes.push(`Light ${index + 1}: ${path.stickLengthMm ?? 38} mm stick + 1 inline resistor`);
    } else {
      lines.push(`<path d="${d}" fill="none" stroke="#1d1b18" stroke-width="${wireDiameterMm}" stroke-linejoin="round" stroke-linecap="round" />`);
      const corners3d: V3[] = pts.map(([x, y]) => [x, y, 0]);
      const shape = shapeOf(corners3d, wireDiameterMm, INSIDE_BEND_RADIUS_MM);
      cutNotes.push(`Wire ${index + 1}: cut ${shape.cutLength.toFixed(1)} mm (${shape.bends.length} ${shape.bends.length === 1 ? 'bend' : 'bends'})`);
      shape.bends.forEach((bend, bIdx) => {
        const corner = pts[bIdx + 1];
        if (corner) {
          lines.push(`<circle cx="${toSvgX(corner[0])}" cy="${toSvgY(corner[1])}" r="0.9" fill="#8a6016" />`);
          lines.push(`<text x="${toSvgX(corner[0]) + 1.8}" y="${toSvgY(corner[1]) - 1.5}" font-size="2.8" fill="#544e45">${Math.round(bend.angle)}°</text>`);
        }
      });
    }
  });

  const raiseLabel = piece.raise.mode === 'flat'
    ? 'Flat panel (make 1)'
    : piece.raise.mode === 'double'
      ? `Double panel (make 2, depth ${piece.raise.depthMm} mm + corner rungs)`
      : `Spin (${piece.raise.sides} ribs + corner rings)`;

  // Real 100 mm check line at bottom of every sheet
  const ticks = Array.from({ length: 11 }, (_, i) => {
    const x = 6 + i * 10;
    const h = i % 5 === 0 ? 4.5 : 2.5;
    return `<line x1="${x}" y1="${10 - h}" x2="${x}" y2="10" stroke="#1d1b18" stroke-width="0.3" />`;
  }).join('');

  return `
    <section class="print-sheet">
      <header class="print-sheet-head">
        <strong>${escapeHtml(piece.name)}</strong>
        <span>${escapeHtml(raiseLabel)} · ${wireDiameterMm} mm brass wire</span>
        <span class="print-sheet-draft">Draft: nobody has built this yet.</span>
      </header>
      <svg class="print-drawing" width="${widthMm}mm" height="${heightMm}mm" viewBox="0 0 ${widthMm} ${heightMm}" xmlns="http://www.w3.org/2000/svg">
        <rect x="0.2" y="0.2" width="${widthMm - 0.4}" height="${heightMm - 0.4}" fill="none" stroke="#c8c0b0" stroke-width="0.3" />
        ${lines.join('\n')}
      </svg>
      <ul class="print-notes">${cutNotes.map(n => `<li>${escapeHtml(n)}</li>`).join('')}</ul>
      <footer class="print-check-wrap">
        <svg width="116mm" height="15mm" viewBox="0 0 116 15" xmlns="http://www.w3.org/2000/svg">
          <line x1="6" y1="10" x2="106" y2="10" stroke="#1d1b18" stroke-width="0.4" />
          ${ticks}
          <text x="6" y="4.2" font-size="3.2" fill="#1d1b18">100 mm check line — measure with a ruler; print at 100%, not fit to page</text>
          <text x="106" y="14.2" font-size="2.8" text-anchor="end" fill="#544e45">100 mm</text>
        </svg>
      </footer>
    </section>
  `;
}

export function renderPrintSheets(container: HTMLElement, document: DrawDocument): void {
  container.innerHTML = document.pieces
    .map(piece => pieceSvg(piece, document.wireDiameterMm))
    .join('\n');
}
