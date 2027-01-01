// Optional 2.54 mm male pin headers for bare boards: groups board holes into contiguous 2.54 mm rows,
// attaches real KiCad PinHeader_1xNN_P2.54mm_Vertical models from public/lib/, and derives updated pins, legs, box, and mesh.
import type { Built, PartMesh, PartMeta, Parts, PinLeg, Spec, SpecPart, V3 } from '../types.ts';

export const HEADER_TYPE_SUFFIX = '__headers';

const PITCH_MM = 2.54;
const PITCH_TOL_MM = 0.18;
const ROW_ALIGN_TOL_MM = 0.18;
const MAX_STRIP_PINS = 20;
// KiCad PinHeader_1xNN_P2.54mm_Vertical geometry: z = -3..0 solder tail, 0..2.54 black insulator, 2.54..8.54 mating pin.
const HEADER_TAIL_UP_MM = 3.0;
const HEADER_PLASTIC_MM = 2.54;
const HEADER_PIN_DOWN_MM = 8.54;
const HEADER_HALF_WIDTH_MM = 1.27;
const HEADER_PIN_HALF_MM = 0.32;
const DEFAULT_PCB_THICKNESS_MM = 1.57;

export type HeaderRow = {
  axis: 'x' | 'y';
  count: number;
  headerId: string;
  center: [number, number];
  pcbZ0: number;
  pcbZ1: number;
  pinNames: string[];
};

const round3 = (v: number) => Math.round(v * 1000) / 1000 + 0;

export function headerTypeKey(type: string): string {
  return type.endsWith(HEADER_TYPE_SUFFIX) ? type : `${type}${HEADER_TYPE_SUFFIX}`;
}

export function basePartType(type: string): string {
  return type.endsWith(HEADER_TYPE_SUFFIX) ? type.slice(0, -HEADER_TYPE_SUFFIX.length) : type;
}

export function headerStripId(count: number): string {
  const n = Math.max(2, Math.min(MAX_STRIP_PINS, count));
  return `kc-1x${String(n).padStart(2, '0')}-p2-54mm-vertical`;
}

function pcbZRange(meta: PartMeta, pinNames: string[]): [number, number] {
  const pinMap = new Map(meta.pins);
  const topZs = pinNames.map(n => pinMap.get(n)?.[2] ?? meta.box[4]);
  const z1 = topZs.reduce((s, v) => s + v, 0) / topZs.length;
  const botZs: number[] = [];
  if (meta.legs) {
    for (const name of pinNames) {
      const leg = meta.legs[name];
      if (leg && leg.pts.length >= 2) {
        botZs.push(Math.min(...leg.pts.map(p => p[2])));
      }
    }
  }
  const z0 = botZs.length > 0
    ? botZs.reduce((s, v) => s + v, 0) / botZs.length
    : Math.max(meta.box[4], z1 - DEFAULT_PCB_THICKNESS_MM);
  return [round3(z0), round3(z1)];
}

/** Splits a sorted sequence of collinear pins into contiguous 2.54 mm runs of length 2..20. */
function splitContiguousRuns(
  axis: 'x' | 'y',
  sorted: { name: string; x: number; y: number; coord: number; cross: number }[],
  meta: PartMeta,
): HeaderRow[] {
  const runs: typeof sorted[] = [];
  let current: typeof sorted = [];
  for (const item of sorted) {
    if (current.length === 0) {
      current.push(item);
      continue;
    }
    const prev = current[current.length - 1];
    const step = item.coord - prev.coord;
    if (Math.abs(step - PITCH_MM) <= PITCH_TOL_MM) {
      current.push(item);
    } else {
      if (current.length >= 2) runs.push(current);
      current = [item];
    }
  }
  if (current.length >= 2) runs.push(current);

  const rows: HeaderRow[] = [];
  for (const run of runs) {
    for (let offset = 0; offset < run.length; offset += MAX_STRIP_PINS) {
      let chunk = run.slice(offset, offset + MAX_STRIP_PINS);
      if (chunk.length === 1 && rows.length > 0 && rows[rows.length - 1].count > 2) {
        // Avoid an orphaned 1-pin tail by balancing the previous strip.
        const prevRun = run.slice(offset - MAX_STRIP_PINS, offset - 1);
        rows[rows.length - 1] = makeRow(axis, prevRun, meta);
        chunk = run.slice(offset - 1, offset + 1);
      }
      if (chunk.length >= 2) rows.push(makeRow(axis, chunk, meta));
    }
  }
  return rows;
}

function makeRow(
  axis: 'x' | 'y',
  chunk: { name: string; x: number; y: number }[],
  meta: PartMeta,
): HeaderRow {
  const pinNames = chunk.map(c => c.name);
  const cx = (chunk[0].x + chunk[chunk.length - 1].x) * 0.5;
  const cy = (chunk[0].y + chunk[chunk.length - 1].y) * 0.5;
  const [pcbZ0, pcbZ1] = pcbZRange(meta, pinNames);
  return {
    axis,
    count: chunk.length,
    headerId: headerStripId(chunk.length),
    center: [round3(cx), round3(cy)],
    pcbZ0,
    pcbZ1,
    pinNames,
  };
}

function findRowsAlongAxis(meta: PartMeta, axis: 'x' | 'y'): HeaderRow[] {
  const groups: { cross: number; items: { name: string; x: number; y: number; coord: number; cross: number }[] }[] = [];
  for (const [name, pt] of meta.pins) {
    const coord = axis === 'x' ? pt[0] : pt[1];
    const cross = axis === 'x' ? pt[1] : pt[0];
    const group = groups.find(g => Math.abs(g.cross - cross) <= ROW_ALIGN_TOL_MM);
    const item = { name, x: pt[0], y: pt[1], coord, cross };
    if (group) group.items.push(item);
    else groups.push({ cross, items: [item] });
  }
  const rows: HeaderRow[] = [];
  for (const group of groups) {
    if (group.items.length < 2) continue;
    group.items.sort((a, b) => a.coord - b.coord);
    rows.push(...splitContiguousRuns(axis, group.items, meta));
  }
  return rows;
}

const rowCache = new WeakMap<PartMeta, HeaderRow[]>();

/** Groups a bare board's plated through-holes into contiguous 2.54 mm straight rows for real KiCad pin headers. */
export function headerRowsForBoard(meta: PartMeta | undefined): HeaderRow[] {
  if (!meta || meta.exit_style !== 'vertical' || meta.pins.length < 2) return [];
  const cached = rowCache.get(meta);
  if (cached) return cached;

  const alongY = findRowsAlongAxis(meta, 'y');
  const alongX = findRowsAlongAxis(meta, 'x');
  const coverY = alongY.reduce((sum, r) => sum + r.count, 0);
  const coverX = alongX.reduce((sum, r) => sum + r.count, 0);
  // Prefer the orientation covering more pins, breaking ties by fewer strips.
  const rows = coverY > coverX || (coverY === coverX && alongY.length <= alongX.length) ? alongY : alongX;
  rowCache.set(meta, rows);
  return rows;
}

/** True for bare boards with plated 2.54 mm through-hole rows that can accept soldered pin headers. */
export function canTakeHeaderPins(meta: PartMeta | undefined): boolean {
  return headerRowsForBoard(meta).length > 0;
}

/** Lists the real KiCad PinHeader_1xNN_P2.54mm_Vertical library IDs needed by all header-enabled boards in `spec`. */
export function headerMeshIdsForSpec(spec: Spec, parts: Parts): string[] {
  const ids = new Set<string>();
  for (const part of spec.parts) {
    if (!part.header_pins) continue;
    for (const row of headerRowsForBoard(parts[part.type])) {
      ids.add(row.headerId);
    }
  }
  return [...ids];
}

const headerMetaCache = new WeakMap<PartMeta, PartMeta>();

/** Derived PartMeta for a bare board with real KiCad 2.54 mm vertical male pin headers soldered into its holes. */
export function withHeaderPinsMeta(meta: PartMeta): PartMeta {
  const cached = headerMetaCache.get(meta);
  if (cached) return cached;
  const rows = headerRowsForBoard(meta);
  if (rows.length === 0) return meta;

  const rowByPin = new Map<string, HeaderRow>();
  for (const row of rows) {
    for (const pin of row.pinNames) rowByPin.set(pin, row);
  }

  let [x0, x1, y0, y1, z0, z1] = meta.box;
  for (const row of rows) {
    const halfLen = row.count * PITCH_MM * 0.5;
    const rx0 = row.center[0] - (row.axis === 'x' ? halfLen : HEADER_HALF_WIDTH_MM);
    const rx1 = row.center[0] + (row.axis === 'x' ? halfLen : HEADER_HALF_WIDTH_MM);
    const ry0 = row.center[1] - (row.axis === 'y' ? halfLen : HEADER_HALF_WIDTH_MM);
    const ry1 = row.center[1] + (row.axis === 'y' ? halfLen : HEADER_HALF_WIDTH_MM);
    x0 = Math.min(x0, rx0);
    x1 = Math.max(x1, rx1);
    y0 = Math.min(y0, ry0);
    y1 = Math.max(y1, ry1);
    z0 = Math.min(z0, row.pcbZ0 - HEADER_PIN_DOWN_MM);
    z1 = Math.max(z1, row.pcbZ0 + HEADER_TAIL_UP_MM);
  }

  const pins: [string, V3][] = meta.pins.map(([name, pt]) => {
    const row = rowByPin.get(name);
    if (!row) return [name, pt];
    return [name, [pt[0], pt[1], round3(row.pcbZ0 - HEADER_PIN_DOWN_MM)]];
  });

  const legs: Record<string, PinLeg> = { ...(meta.legs ?? {}) };
  for (const [name, pt] of meta.pins) {
    const row = rowByPin.get(name);
    if (!row) continue;
    legs[name] = {
      pts: [
        [pt[0], pt[1], round3(row.pcbZ0 - HEADER_PIN_DOWN_MM)],
        [pt[0], pt[1], round3(row.pcbZ0 - HEADER_PLASTIC_MM)],
      ],
      r: HEADER_PIN_HALF_MM,
    };
  }

  const box: PartMeta['box'] = [round3(x0), round3(x1), round3(y0), round3(y1), round3(z0), round3(z1)];
  const derived: PartMeta = {
    ...meta,
    pins,
    legs,
    box,
    footprint: [box[0], box[1], box[2], box[3]],
    top_z: box[5],
    clear_r: round3(minClearR(box)),
    exit_style: 'radial',
  };
  headerMetaCache.set(meta, derived);
  return derived;
}

const minClearR = (b: PartMeta['box']) => Math.min(Math.max(-b[0], b[1]), Math.max(-b[2], b[3]));

/** Combines a bare board mesh with real KiCad PinHeader_1xNN_P2.54mm_Vertical meshes seated against the PCB underside. */
export function mergeBoardWithHeaderMeshes(
  boardMesh: PartMesh,
  meta: PartMeta,
  headerMeshes: Record<string, PartMesh>,
): PartMesh {
  const rows = headerRowsForBoard(meta);
  const strips: { row: HeaderRow; mesh: PartMesh }[] = [];
  for (const row of rows) {
    const hm = headerMeshes[row.headerId];
    if (hm) strips.push({ row, mesh: hm });
  }
  if (strips.length === 0) return boardMesh;

  let totalVerts = boardMesh.pos.length / 3;
  let totalIdx = boardMesh.idx.length;
  for (const { mesh } of strips) {
    totalVerts += mesh.pos.length / 3;
    totalIdx += mesh.idx.length;
  }

  const pos = new Float32Array(totalVerts * 3);
  const idx = new Uint32Array(totalIdx);
  const rgb = new Uint8Array(totalVerts * 3);

  pos.set(boardMesh.pos, 0);
  idx.set(boardMesh.idx, 0);
  rgb.set(boardMesh.rgb, 0);

  let vOff = boardMesh.pos.length / 3;
  let iOff = boardMesh.idx.length;

  for (const { row, mesh } of strips) {
    const nv = mesh.pos.length / 3;
    const [cx, cy] = row.center;
    const zBase = row.pcbZ0;
    for (let k = 0; k < nv; k++) {
      const vx = mesh.pos[k * 3];
      const vy = mesh.pos[k * 3 + 1];
      const vz = mesh.pos[k * 3 + 2];
      const dst = (vOff + k) * 3;
      // Right-handed flips (det = +1) keep triangle winding outward:
      // y-row: 180 deg around X -> (cx + vx, cy - vy, zBase - vz)
      // x-row: 180 deg around X then +90 deg around Z -> (cx + vy, cy + vx, zBase - vz)
      if (row.axis === 'y') {
        pos[dst] = cx + vx;
        pos[dst + 1] = cy - vy;
      } else {
        pos[dst] = cx + vy;
        pos[dst + 1] = cy + vx;
      }
      pos[dst + 2] = zBase - vz;
    }
    rgb.set(mesh.rgb, vOff * 3);
    for (let k = 0; k < mesh.idx.length; k++) {
      idx[iOff + k] = mesh.idx[k] + vOff;
    }
    vOff += nv;
    iOff += mesh.idx.length;
  }

  return { pos, idx, rgb };
}

/** Returns the effective PartMeta for a specific SpecPart (with headers applied when `part.header_pins` is true). */
export function effectivePartMeta(part: Pick<SpecPart, 'type' | 'header_pins'>, parts: Parts): PartMeta | undefined {
  const meta = parts[part.type];
  if (!meta) return undefined;
  return part.header_pins && canTakeHeaderPins(meta) ? withHeaderPinsMeta(meta) : meta;
}

/** Resolves any `part.header_pins` entries into temporary `__headers` variants for engine/guide calls, without mutating `spec`. */
export function applyHeaderPins(
  spec: Spec,
  parts: Parts,
  meshes?: Record<string, PartMesh>,
): { spec: Spec; parts: Parts; meshes?: Record<string, PartMesh>; restore: (built: Built) => Built } {
  const hasAny = spec.parts.some(p => p.header_pins && canTakeHeaderPins(parts[p.type]));
  if (!hasAny) return { spec, parts, meshes, restore: built => built };

  const effParts: Parts = { ...parts };
  const effMeshes: Record<string, PartMesh> | undefined = meshes ? { ...meshes } : undefined;
  const origTypeById = new Map<string, string>();
  const effSpecParts = spec.parts.map(p => {
    const meta = parts[p.type];
    if (!p.header_pins || !meta || !canTakeHeaderPins(meta)) return p;
    const vtype = headerTypeKey(p.type);
    origTypeById.set(p.id, p.type);
    if (!effParts[vtype]) effParts[vtype] = withHeaderPinsMeta(meta);
    if (effMeshes && !effMeshes[vtype] && meshes?.[p.type]) {
      effMeshes[vtype] = mergeBoardWithHeaderMeshes(meshes[p.type], meta, meshes);
    }
    return { ...p, type: vtype };
  });

  const effSpec: Spec = { ...spec, parts: effSpecParts };
  const restore = (built: Built): Built => ({
    ...built,
    parts: built.parts.map(bp => {
      const orig = origTypeById.get(bp.id);
      return orig ? { ...bp, type: orig } : bp;
    }),
  });
  return { spec: effSpec, parts: effParts, meshes: effMeshes, restore };
}
