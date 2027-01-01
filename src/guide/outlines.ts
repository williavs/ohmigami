// Projects real STEP part meshes into clean shaded 2D technical illustrations with hidden-line removal:
// back-face culled light flat fills in the part's real colour + z-occluded silhouette and sharp feature edges.
// Pure math (zero DOM, zero Three.js), cached per PartMesh so guide drawings render quickly in Node and browser.
import { rotPt } from '../engine/math.ts';
import type { PartMesh, V3 } from '../types.ts';
import type { Point } from './canvas.ts';
import type { Rect } from './labels.ts';

type LocalTri = {
  i0: number;
  i1: number;
  i2: number;
  n: V3;
  rgb: [number, number, number];
  isMetallic: boolean;
};

type LocalEdge = {
  a: number;
  b: number;
  n1: V3;
  n2?: V3;
  lengthMm: number;
  isCrease: boolean;
};

type PreparedMesh = {
  verts: V3[];
  tris: LocalTri[];
  edges: LocalEdge[];
  sizeMm: number;
};

export type PartTone = 'new' | 'cover' | 'prior' | 'ghost' | 'bw-draft';

export type ShadedFaceBatch = {
  fill: string;
  pathD: string;
  bounds: [Point, Point];
};

export type ProjectedPartArt = {
  faces: ShadedFaceBatch[];
  silhouettes: Point[][];
  creases: Point[][];
};

const MESH_CACHE = new WeakMap<PartMesh, PreparedMesh>();

/** Dot threshold for sharp feature edges (~60 degrees between adjacent face normals). */
const CREASE_DOT_MAX = 0.50;
const MIN_EDGE_MM = 0.65;
const MAX_STROKE_SEGMENTS = 180;

/** Inverse of rotPt (Euler XYZ in degrees): transforms a world direction vector into part-local space. */
function invRotDir(rot: V3, v: V3): V3 {
  const [rx, ry, rz] = rot;
  if (!rx && !ry && !rz) return [v[0], v[1], v[2]];
  const rad = Math.PI / 180;
  const cx = Math.cos(rx * rad), sx = Math.sin(rx * rad);
  const cy = Math.cos(ry * rad), sy = Math.sin(ry * rad);
  const cz = Math.cos(rz * rad), sz = Math.sin(rz * rad);
  const r00 = cy * cz, r01 = sx * sy * cz - cx * sz, r02 = cx * sy * cz + sx * sz;
  const r10 = cy * sz, r11 = sx * sy * sz + cx * cz, r12 = cx * sy * sz - sx * cz;
  const r20 = -sy,     r21 = sx * cy,                r22 = cx * cy;
  return [
    r00 * v[0] + r10 * v[1] + r20 * v[2],
    r01 * v[0] + r11 * v[1] + r21 * v[2],
    r02 * v[0] + r12 * v[1] + r22 * v[2],
  ];
}

function unit3(v: V3): V3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  return len > 1e-8 ? [v[0] / len, v[1] / len, v[2] / len] : [0, 0, 1];
}

function prepareMesh(mesh: PartMesh): PreparedMesh {
  const cached = MESH_CACHE.get(mesh);
  if (cached) return cached;

  const { pos, idx, rgb } = mesh;
  const vertCount = pos.length / 3;

  // Weld vertices spatially at 0.02 mm so adjacent triangles share geometric edges even in flat-shaded bins.
  const spatialId = new Int32Array(vertCount);
  const canonicalPos: V3[] = [];
  const seenPos = new Map<string, number>();
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;

  for (let i = 0; i < vertCount; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    const key = `${Math.round(x * 50)},${Math.round(y * 50)},${Math.round(z * 50)}`;
    let cid = seenPos.get(key);
    if (cid === undefined) {
      cid = canonicalPos.length;
      seenPos.set(key, cid);
      canonicalPos.push([x, y, z]);
    }
    spatialId[i] = cid;
  }

  type EdgeAcc = { a: number; b: number; n1: V3; n2?: V3; count: number };
  const edgeMap = new Map<number, EdgeAcc>();
  const stride = canonicalPos.length + 1;
  const tris: LocalTri[] = [];

  for (let t = 0; t + 2 < idx.length; t += 3) {
    const v0 = idx[t], v1 = idx[t + 1], v2 = idx[t + 2];
    const i0 = spatialId[v0];
    const i1 = spatialId[v1];
    const i2 = spatialId[v2];
    if (i0 === i1 || i1 === i2 || i2 === i0) continue;

    const p0 = canonicalPos[i0], p1 = canonicalPos[i1], p2 = canonicalPos[i2];
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-8) continue;
    const normal: V3 = [nx / nLen, ny / nLen, nz / nLen];

    let r = 180, g = 180, b = 180;
    if (rgb && rgb.length >= (Math.max(v0, v1, v2) + 1) * 3) {
      r = Math.round((rgb[v0 * 3] + rgb[v1 * 3] + rgb[v2 * 3]) / 3);
      g = Math.round((rgb[v0 * 3 + 1] + rgb[v1 * 3 + 1] + rgb[v2 * 3 + 1]) / 3);
      b = Math.round((rgb[v0 * 3 + 2] + rgb[v1 * 3 + 2] + rgb[v2 * 3 + 2]) / 3);
    }
    const maxC = Math.max(r, g, b), minC = Math.min(r, g, b);
    const isMetallic = maxC - minC < 28 && (r + g + b) / 3 > 145;
    tris.push({ i0, i1, i2, n: normal, rgb: [r, g, b], isMetallic });

    const triEdges: [number, number][] = [[i0, i1], [i1, i2], [i2, i0]];
    for (const [e0, e1] of triEdges) {
      const lo = e0 < e1 ? e0 : e1;
      const hi = e0 < e1 ? e1 : e0;
      const key = lo * stride + hi;
      const acc = edgeMap.get(key);
      if (!acc) {
        edgeMap.set(key, { a: lo, b: hi, n1: normal, count: 1 });
      } else if (acc.count === 1) {
        acc.n2 = normal;
        acc.count = 2;
      } else {
        acc.count++;
      }
    }
  }

  const edges: LocalEdge[] = [];
  for (const acc of edgeMap.values()) {
    const pa = canonicalPos[acc.a], pb = canonicalPos[acc.b];
    const lengthMm = Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]);
    if (lengthMm < MIN_EDGE_MM) continue;
    if (!acc.n2) {
      edges.push({ a: acc.a, b: acc.b, n1: acc.n1, lengthMm, isCrease: true });
      continue;
    }
    const dotN = acc.n1[0] * acc.n2[0] + acc.n1[1] * acc.n2[1] + acc.n1[2] * acc.n2[2];
    if (dotN > 0.996) continue;
    edges.push({
      a: acc.a,
      b: acc.b,
      n1: acc.n1,
      n2: acc.n2,
      lengthMm,
      isCrease: dotN < CREASE_DOT_MAX,
    });
  }

  const sizeMm = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
  const prepared: PreparedMesh = { verts: canonicalPos, tris, edges, sizeMm };
  MESH_CACHE.set(mesh, prepared);
  return prepared;
}

function hexByte(v: number): string {
  const c = Math.max(0, Math.min(255, Math.round(v / 16) * 16));
  return c.toString(16).padStart(2, '0');
}

function flatShadedHex(
  rgb: [number, number, number],
  dotLight: number,
  tone: PartTone,
): string {
  const lum = (rgb[0] + rgb[1] + rgb[2]) / 3;
  // Lighten dark plastic/IC bodies slightly more so flat faces stay readable under dark linework.
  const baseMix =
    tone === 'ghost' ? 0.88
    : tone === 'prior' ? 0.82
    : lum < 70 ? 0.56
    : 0.42;
  const shade = 0.82 + 0.18 * Math.max(0, Math.min(1, dotLight));
  const lift = (ch: number) => (ch * (1 - baseMix) + 255 * baseMix) * shade + 255 * (1 - shade) * 0.18;
  return `#${hexByte(lift(rgb[0]))}${hexByte(lift(rgb[1]))}${hexByte(lift(rgb[2]))}`;
}

function chainSegments(segs: { a: Point; b: Point }[]): Point[][] {
  const keyOf = (pt: Point) => `${Math.round(pt[0] * 20)},${Math.round(pt[1] * 20)}`;
  const adj = new Map<string, number[]>();
  segs.forEach((seg, idx) => {
    for (const k of [keyOf(seg.a), keyOf(seg.b)]) {
      let list = adj.get(k);
      if (!list) { list = []; adj.set(k, list); }
      list.push(idx);
    }
  });
  const used = new Uint8Array(segs.length);
  const polylines: Point[][] = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const chain: Point[] = [segs[i].a, segs[i].b];
    const extend = (atEnd: boolean) => {
      for (;;) {
        const tip = atEnd ? chain[chain.length - 1] : chain[0];
        const nextList = adj.get(keyOf(tip));
        if (!nextList) break;
        let picked = -1;
        for (const cand of nextList) {
          if (!used[cand]) { picked = cand; break; }
        }
        if (picked < 0) break;
        used[picked] = 1;
        const seg = segs[picked];
        const matchA = Math.hypot(seg.a[0] - tip[0], seg.a[1] - tip[1]) <= Math.hypot(seg.b[0] - tip[0], seg.b[1] - tip[1]);
        const other = matchA ? seg.b : seg.a;
        if (atEnd) chain.push(other);
        else chain.unshift(other);
      }
    };
    extend(true);
    extend(false);
    polylines.push(chain);
  }
  return polylines;
}

/** LED dome colour tint from a spec part's label so yellow/white/green/blue/orange/red LEDs render in their true colour. */
export function ledTintForLabel(type: string, label?: string): [number, number, number] | undefined {
  if (type !== 'led' && !type.startsWith('kc-led-')) return undefined;
  const text = (label ?? '').toLowerCase();
  if (/yellow/.test(text)) return [244, 198, 32];
  if (/warm white|white/.test(text)) return [236, 238, 244];
  if (/green/.test(text)) return [42, 168, 72];
  if (/blue/.test(text)) return [44, 126, 232];
  if (/orange|amber/.test(text)) return [236, 128, 28];
  if (/red/.test(text)) return [214, 46, 38];
  return undefined;
}

type ProjectedTri = {
  x0: number; y0: number; z0: number;
  x1: number; y1: number; z1: number;
  x2: number; y2: number; z2: number;
  minX: number; maxX: number; minY: number; maxY: number;
  zAvg: number;
  invDenom: number;
  fill: string;
};

/** Sutherland-Hodgman clip of a 2D polygon against axis-aligned rect `r`. */
function clipPolyToRect(poly: Point[], r: Rect): Point[] {
  const clipEdge = (pts: Point[], inside: (p: Point) => boolean, intersect: (a: Point, b: Point) => Point): Point[] => {
    const out: Point[] = [];
    for (let i = 0; i < pts.length; i++) {
      const curr = pts[i];
      const prev = pts[(i + pts.length - 1) % pts.length];
      const cIn = inside(curr), pIn = inside(prev);
      if (cIn) {
        if (!pIn) out.push(intersect(prev, curr));
        out.push(curr);
      } else if (pIn) {
        out.push(intersect(prev, curr));
      }
    }
    return out;
  };
  let pts = poly;
  pts = clipEdge(pts, p => p[0] >= r.x0, (a, b) => { const t = (r.x0 - a[0]) / (b[0] - a[0]); return [r.x0, a[1] + t * (b[1] - a[1])]; });
  if (pts.length < 3) return [];
  pts = clipEdge(pts, p => p[0] <= r.x1, (a, b) => { const t = (r.x1 - a[0]) / (b[0] - a[0]); return [r.x1, a[1] + t * (b[1] - a[1])]; });
  if (pts.length < 3) return [];
  pts = clipEdge(pts, p => p[1] >= r.y0, (a, b) => { const t = (r.y0 - a[1]) / (b[1] - a[1]); return [a[0] + t * (b[0] - a[0]), r.y0]; });
  if (pts.length < 3) return [];
  pts = clipEdge(pts, p => p[1] <= r.y1, (a, b) => { const t = (r.y1 - a[1]) / (b[1] - a[1]); return [a[0] + t * (b[0] - a[0]), r.y1]; });
  return pts.length >= 3 ? pts : [];
}

/**
 * Renders a real STEP part mesh into clean shaded line art:
 * - painter-sorted light flat-shaded faces in the part's real colour (omitted when tone === 'bw-draft')
 * - true hidden-line removal via 2D spatial grid against all front-facing triangles
 * - only visible outer silhouettes and sharp feature creases
 */
export function projectedPartIllustration(
  mesh: PartMesh,
  partPos: V3,
  partRot: V3,
  viewDir: V3,
  map3: (pt: V3) => Point,
  options: {
    tone?: PartTone;
    tintRgb?: [number, number, number];
    includeCreases?: boolean;
    minProjectedEdgeMm?: number;
    maxSilhouettes?: number;
    maxCreases?: number;
    clip?: Rect;
  } = {},
): ProjectedPartArt {
  const tone = options.tone ?? 'new';
  const includeCreases = options.includeCreases ?? (tone !== 'prior' && tone !== 'ghost');
  const minProjectedEdgeMm = options.minProjectedEdgeMm ?? (tone === 'prior' || tone === 'ghost' ? 1.05 : tone === 'cover' ? 0.85 : 0.70);
  const maxSilhouettes = options.maxSilhouettes ?? 240;
  const maxCreases = options.maxCreases ?? 110;

  const prepared = prepareMesh(mesh);
  const vDir = unit3(viewDir);
  const localView = invRotDir(partRot, vDir);
  const worldLight = unit3([vDir[0] * 0.72 + 0.36, vDir[1] * 0.72 - 0.32, vDir[2] * 0.72 + 0.54]);
  const localLight = invRotDir(partRot, worldLight);

  const nVerts = prepared.verts.length;
  const px = new Float64Array(nVerts);
  const py = new Float64Array(nVerts);
  const pz = new Float64Array(nVerts);

  let bbMinX = Infinity, bbMaxX = -Infinity, bbMinY = Infinity, bbMaxY = -Infinity;
  for (let i = 0; i < nVerts; i++) {
    const r = rotPt(partRot, prepared.verts[i]);
    const p2 = map3([partPos[0] + r[0], partPos[1] + r[1], partPos[2] + r[2]]);
    px[i] = p2[0];
    py[i] = p2[1];
    pz[i] = r[0] * vDir[0] + r[1] * vDir[1] + r[2] * vDir[2];
    if (p2[0] < bbMinX) bbMinX = p2[0];
    if (p2[0] > bbMaxX) bbMaxX = p2[0];
    if (p2[1] < bbMinY) bbMinY = p2[1];
    if (p2[1] > bbMaxY) bbMaxY = p2[1];
  }

  const frontTris: ProjectedTri[] = [];
  const wantFaces = tone !== 'bw-draft';

  for (const tri of prepared.tris) {
    const dotV = tri.n[0] * localView[0] + tri.n[1] * localView[1] + tri.n[2] * localView[2];
    if (dotV <= 0.01) continue;
    const x0 = px[tri.i0], y0 = py[tri.i0], z0 = pz[tri.i0];
    const x1 = px[tri.i1], y1 = py[tri.i1], z1 = pz[tri.i1];
    const x2 = px[tri.i2], y2 = py[tri.i2], z2 = pz[tri.i2];
    const denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
    const area2 = Math.abs(denom);
    if (area2 < 0.04) continue;
    const dotL = tri.n[0] * localLight[0] + tri.n[1] * localLight[1] + tri.n[2] * localLight[2];
    const baseRgb = options.tintRgb && !tri.isMetallic ? options.tintRgb : tri.rgb;
    const fill = wantFaces ? flatShadedHex(baseRgb, dotL, tone) : '';
    frontTris.push({
      x0, y0, z0, x1, y1, z1, x2, y2, z2,
      minX: Math.min(x0, x1, x2), maxX: Math.max(x0, x1, x2),
      minY: Math.min(y0, y1, y2), maxY: Math.max(y0, y1, y2),
      zAvg: (z0 + z1 + z2) / 3,
      invDenom: 1 / denom,
      fill,
    });
  }

  // Sort front-facing triangles back-to-front in 24 depth slices and group by flat fill per slice
  // (preserves painter's occlusion while keeping SVG DOM ~20x smaller and cleaner).
  const faces: ShadedFaceBatch[] = [];
  if (wantFaces && frontTris.length > 0) {
    const clip = options.clip;
    let minZ = Infinity, maxZ = -Infinity;
    for (const t of frontTris) {
      if (t.zAvg < minZ) minZ = t.zAvg;
      if (t.zAvg > maxZ) maxZ = t.zAvg;
    }
    const SLICES = 24;
    const zSpan = Math.max(1e-3, maxZ - minZ);
    const slices: Map<string, { partsD: string[]; minX: number; minY: number; maxX: number; maxY: number }>[] =
      Array.from({ length: SLICES }, () => new Map());

    for (const t of frontTris) {
      if (clip && (t.maxX < clip.x0 || t.minX > clip.x1 || t.maxY < clip.y0 || t.minY > clip.y1)) continue;
      let poly: Point[] = [[t.x0, t.y0], [t.x1, t.y1], [t.x2, t.y2]];
      if (clip && (t.minX < clip.x0 || t.maxX > clip.x1 || t.minY < clip.y0 || t.maxY > clip.y1)) {
        poly = clipPolyToRect(poly, clip);
        if (poly.length < 3) continue;
      }
      const sIdx = Math.max(0, Math.min(SLICES - 1, Math.floor(((t.zAvg - minZ) / zSpan) * SLICES)));
      const map = slices[sIdx];
      let acc = map.get(t.fill);
      if (!acc) {
        acc = { partsD: [], minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
        map.set(t.fill, acc);
      }
      acc.partsD.push(
        `M${poly[0][0].toFixed(2)} ${poly[0][1].toFixed(2)}${poly.slice(1).map(p => `L${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join('')}Z`,
      );
      for (const p of poly) {
        if (p[0] < acc.minX) acc.minX = p[0];
        if (p[1] < acc.minY) acc.minY = p[1];
        if (p[0] > acc.maxX) acc.maxX = p[0];
        if (p[1] > acc.maxY) acc.maxY = p[1];
      }
    }
    for (const map of slices) {
      for (const [fill, acc] of map) {
        faces.push({ fill, pathD: acc.partsD.join(' '), bounds: [[acc.minX, acc.minY], [acc.maxX, acc.maxY]] });
      }
    }
  }

  // Build 16x16 2D spatial grid of front-facing triangles for fast exact hidden-line removal
  const GRID = 16;
  const spanX = Math.max(1e-3, bbMaxX - bbMinX);
  const spanY = Math.max(1e-3, bbMaxY - bbMinY);
  const cells: number[][] = Array.from({ length: GRID * GRID }, () => []);
  const cellOf = (x: number, y: number): [number, number] => [
    Math.max(0, Math.min(GRID - 1, Math.floor(((x - bbMinX) / spanX) * GRID))),
    Math.max(0, Math.min(GRID - 1, Math.floor(((y - bbMinY) / spanY) * GRID))),
  ];
  for (let ti = 0; ti < frontTris.length; ti++) {
    const t = frontTris[ti];
    const [cx0, cy0] = cellOf(t.minX, t.minY);
    const [cx1, cy1] = cellOf(t.maxX, t.maxY);
    for (let cy = cy0; cy <= cy1; cy++) {
      const row = cy * GRID;
      for (let cx = cx0; cx <= cx1; cx++) cells[row + cx].push(ti);
    }
  }

  const isOccluded = (x: number, y: number, z: number): boolean => {
    const [cx, cy] = cellOf(x, y);
    const bucket = cells[cy * GRID + cx];
    for (let k = 0; k < bucket.length; k++) {
      const t = frontTris[bucket[k]];
      if (x < t.minX || x > t.maxX || y < t.minY || y > t.maxY) continue;
      if (Math.max(t.z0, t.z1, t.z2) <= z + 0.16) continue;
      const w0 = ((t.y1 - t.y2) * (x - t.x2) + (t.x2 - t.x1) * (y - t.y2)) * t.invDenom;
      if (w0 <= 0.002) continue;
      const w1 = ((t.y2 - t.y0) * (x - t.x2) + (t.x0 - t.x2) * (y - t.y2)) * t.invDenom;
      if (w1 <= 0.002) continue;
      const w2 = 1 - w0 - w1;
      if (w2 <= 0.002) continue;
      const zTri = w0 * t.z0 + w1 * t.z1 + w2 * t.z2;
      if (zTri > z + 0.16) return true;
    }
    return false;
  };

  const dotV = (n: V3) => n[0] * localView[0] + n[1] * localView[1] + n[2] * localView[2];
  type Seg2 = { a: Point; b: Point; len: number };
  const silSegs: Seg2[] = [];
  const creaseSegs: Seg2[] = [];

  for (const edge of prepared.edges) {
    const d1 = dotV(edge.n1);
    const d2 = edge.n2 ? dotV(edge.n2) : -1;
    const isSilhouette = !edge.n2 || (d1 > 1e-4 && d2 <= 1e-4) || (d2 > 1e-4 && d1 <= 1e-4);
    const isVisibleCrease = includeCreases && edge.isCrease && d1 > 0.02 && d2 > 0.02;
    if (!isSilhouette && !isVisibleCrease) continue;

    const ax = px[edge.a], ay = py[edge.a], az = pz[edge.a];
    const bx = px[edge.b], by = py[edge.b], bz = pz[edge.b];
    const projLen = Math.hypot(bx - ax, by - ay);
    const minLen = isSilhouette ? minProjectedEdgeMm : minProjectedEdgeMm * 1.45;
    if (projLen < minLen) continue;

    const steps = Math.max(1, Math.min(8, Math.ceil(projLen / 1.2)));
    let runStart = -1;
    const emitRun = (s0: number, s1: number) => {
      const t0 = s0 / steps, t1 = s1 / steps;
      const p0: Point = [ax + (bx - ax) * t0, ay + (by - ay) * t0];
      const p1: Point = [ax + (bx - ax) * t1, ay + (by - ay) * t1];
      const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      if (len < minLen * 0.65) return;
      if (isSilhouette) silSegs.push({ a: p0, b: p1, len });
      else creaseSegs.push({ a: p0, b: p1, len });
    };
    for (let s = 0; s < steps; s++) {
      const tm = (s + 0.5) / steps;
      const mx = ax + (bx - ax) * tm;
      const my = ay + (by - ay) * tm;
      const mz = az + (bz - az) * tm;
      const visible = !isOccluded(mx, my, mz);
      if (visible) {
        if (runStart < 0) runStart = s;
      } else if (runStart >= 0) {
        emitRun(runStart, s);
        runStart = -1;
      }
    }
    if (runStart >= 0) emitRun(runStart, steps);
  }

  const keptSil = silSegs.length > maxSilhouettes
    ? silSegs.sort((u, v) => v.len - u.len).slice(0, maxSilhouettes)
    : silSegs;
  const keptCrease = creaseSegs.length > maxCreases
    ? creaseSegs.sort((u, v) => v.len - u.len).slice(0, maxCreases)
    : creaseSegs;

  return {
    faces,
    silhouettes: chainSegments(keptSil),
    creases: chainSegments(keptCrease),
  };
}

/**
 * Projects a placed part mesh into separate silhouette and main-crease polyline layers (with HLR).
 */
export function projectedPartOutlineLayers(
  mesh: PartMesh,
  partPos: V3,
  partRot: V3,
  viewDir: V3,
  map3: (pt: V3) => Point,
  options: { includeCreases?: boolean; maxSilhouettes?: number; maxCreases?: number; minProjectedMm?: number } = {},
): { silhouettes: Point[][]; creases: Point[][] } {
  const art = projectedPartIllustration(mesh, partPos, partRot, viewDir, map3, {
    tone: 'bw-draft',
    includeCreases: options.includeCreases,
    maxSilhouettes: options.maxSilhouettes,
    maxCreases: options.maxCreases,
    minProjectedEdgeMm: options.minProjectedMm,
  });
  return { silhouettes: art.silhouettes, creases: art.creases };
}

/**
 * Projects a placed part mesh into clean 2D HLR polylines (silhouettes + visible sharp creases).
 */
export function projectedPartPolylines(
  mesh: PartMesh,
  partPos: V3,
  partRot: V3,
  viewDir: V3,
  map3: (pt: V3) => Point,
  options: { includeCreases?: boolean; maxSegments?: number; minProjectedMm?: number } = {},
): Point[][] {
  const maxSegments = options.maxSegments ?? MAX_STROKE_SEGMENTS;
  const layers = projectedPartOutlineLayers(mesh, partPos, partRot, viewDir, map3, {
    includeCreases: options.includeCreases,
    maxSilhouettes: Math.ceil(maxSegments * 0.65),
    maxCreases: Math.floor(maxSegments * 0.35),
    minProjectedMm: options.minProjectedMm,
  });
  return [...layers.silhouettes, ...layers.creases];
}
