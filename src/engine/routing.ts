import type { V3 } from '../types.ts';
import { dist3, dot3, pyRound } from './math.ts';

export type Gutter = [0 | 1, number] | null;
export type AvoidY = [number, number] | null;
export type Rect4 = [number, number, number, number]; // x0, y0, x1, y1

const LOCAL_GUTTER_SKIP = 30.0;

/** Prim's MST matching Python heapq tie-breaking on (dist, i, j). */
export function mstEdges(points: V3[]): [number, number][] {
  const n = points.length;
  if (n <= 1) return [];
  const visited = new Uint8Array(n);
  visited[0] = 1;
  let visitedCount = 1;

  // Binary min-heap of [d, i, j]
  const heap: [number, number, number][] = [];
  const lt = (a: [number, number, number], b: [number, number, number]) =>
    a[0] !== b[0] ? a[0] < b[0] : a[1] !== b[1] ? a[1] < b[1] : a[2] < b[2];

  const push = (item: [number, number, number]) => {
    let i = heap.length;
    heap.push(item);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (lt(heap[i], heap[p])) {
        const tmp = heap[i]; heap[i] = heap[p]; heap[p] = tmp;
        i = p;
      } else break;
    }
  };

  const pop = (): [number, number, number] => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      while (true) {
        const l = (i << 1) + 1, r = l + 1;
        let sm = i;
        if (l < heap.length && lt(heap[l], heap[sm])) sm = l;
        if (r < heap.length && lt(heap[r], heap[sm])) sm = r;
        if (sm === i) break;
        const tmp = heap[i]; heap[i] = heap[sm]; heap[sm] = tmp;
        i = sm;
      }
    }
    return top;
  };

  for (let j = 1; j < n; j++) {
    push([dist3(points[0], points[j]), 0, j]);
  }

  const edges: [number, number][] = [];
  while (heap.length > 0 && visitedCount < n) {
    const [, i, j] = pop();
    if (visited[j]) continue;
    visited[j] = 1;
    visitedCount++;
    edges.push([i, j]);
    for (let k = 0; k < n; k++) {
      if (!visited[k]) {
        push([dist3(points[j], points[k]), j, k]);
      }
    }
  }
  return edges;
}

export function routeBetween(a: V3, b: V3, h: number, gutter: Gutter = null, avoidY: AvoidY = null): V3[] {
  const [ax, ay, az] = a;
  const [bx, by, bz] = b;
  const pts: V3[] = [a];
  if (Math.abs(h - az) > 0.01) {
    pts.push([ax, ay, h]);
  }
  if (gutter === null) {
    const yFirst = avoidY !== null && avoidY[0] <= ay && ay <= avoidY[1];
    if (yFirst) {
      if (Math.abs(by - ay) > 0.01) pts.push([ax, by, h]);
      if (Math.abs(bx - ax) > 0.01) pts.push([bx, by, h]);
    } else {
      if (Math.abs(bx - ax) > 0.01) pts.push([bx, ay, h]);
      if (Math.abs(by - ay) > 0.01) pts.push([bx, by, h]);
    }
  } else {
    const [gax, gval] = gutter;
    if (gax === 1) {
      if (Math.abs(gval - ay) > 0.01) pts.push([ax, gval, h]);
      if (Math.abs(bx - ax) > 0.01) pts.push([bx, gval, h]);
      if (Math.abs(by - gval) > 0.01) pts.push([bx, by, h]);
    } else {
      if (Math.abs(gval - ax) > 0.01) pts.push([gval, ay, h]);
      if (Math.abs(by - ay) > 0.01) pts.push([gval, by, h]);
      if (Math.abs(bx - gval) > 0.01) pts.push([bx, by, h]);
    }
  }
  if (pts.length === 0 || dist3(pts[pts.length - 1], [bx, by, bz]) > 0.01) {
    pts.push([bx, by, bz]);
  }
  return pts;
}

export function netPaths(
  points: V3[],
  exits: V3[] | null,
  h: number,
  gutter: Gutter = null,
  avoidY: AvoidY = null,
  prevEdges?: [number, number][],
): { paths: V3[][]; joints: V3[]; edges: [number, number][] } {
  if (points.length < 2) return { paths: [], joints: [], edges: [] };
  const ep = exits && exits.length > 0 ? exits : points;
  const paths: V3[][] = [];
  const joints: V3[] = [];
  if (exits && exits.length > 0) {
    for (let i = 0; i < points.length; i++) {
      if (dist3(points[i], exits[i]) > 0.01) {
        paths.push([points[i], exits[i]]);
      }
    }
  }
  const edges =
    prevEdges && prevEdges.length === ep.length - 1 ? prevEdges : mstEdges(ep);
  // Match Python dict insertion order for `degree`
  const degree = new Map<number, number>();
  for (const [i, j] of edges) {
    degree.set(i, (degree.get(i) ?? 0) + 1);
    degree.set(j, (degree.get(j) ?? 0) + 1);
    let localGutter = gutter;
    if (gutter) {
      const dx = ep[i][0] - ep[j][0];
      const dy = ep[i][1] - ep[j][1];
      if (Math.sqrt(dx * dx + dy * dy) < LOCAL_GUTTER_SKIP) {
        localGutter = null;
      }
    }
    paths.push(routeBetween(ep[i], ep[j], h, localGutter, avoidY));
  }
  for (const [k, d] of degree) {
    if (d >= 2) joints.push(ep[k]);
  }
  return { paths, joints, edges };
}

function modPos(a: number, p: number): number {
  const m = a % p;
  const r = m < 0 ? m + p : m;
  return Math.abs(r - p) < 1e-11 ? 0 : r;
}

function rectT(rect: Rect4, pt: [number, number]): number {
  const [x0, y0, x1, y1] = rect;
  const w = x1 - x0, h = y1 - y0;
  const [x, y] = pt;
  if (Math.abs(y - y0) < 0.01) return x - x0;
  if (Math.abs(x - x1) < 0.01) return w + (y - y0);
  if (Math.abs(y - y1) < 0.01) return w + h + (x1 - x);
  return w + h + w + (y1 - y);
}

function rectPt(rect: Rect4, tIn: number): [number, number] {
  const [x0, y0, x1, y1] = rect;
  const w = x1 - x0, h = y1 - y0;
  const P = 2 * (w + h);
  let t = modPos(tIn, P);
  if (t <= w) return [x0 + t, y0];
  t -= w;
  if (t <= h) return [x1, y0 + t];
  t -= h;
  if (t <= w) return [x1 - t, y1];
  t -= w;
  return [x0, y1 - t];
}

function inSpan(t: number, span: [number, number], P: number): boolean {
  const [lo, hi] = span;
  return modPos(t - lo, P) <= modPos(hi - lo, P);
}

export type FrameNetOpts = {
  legsTo?: number | null;
  lead?: V3 | null;
  closed?: boolean;
  block?: [number, number] | null;
  tapAxes?: ('x' | 'y' | null)[] | null;
  vias?: ([number, number] | null)[] | null;
  /** Optional calm-drag preference: edge id per pin (0=y0, 1=y1, 2=x0, 3=x1). */
  prevTapEdges?: (number | undefined)[];
  /** Optional calm-drag preference: previous open-arc excluded gap midpoint fraction in [0, 1). */
  prevGapFrac?: number;
};

export function frameNet(
  points: V3[],
  exits: V3[],
  rect: Rect4,
  zRail: number,
  opts: FrameNetOpts = {},
): { paths: V3[][]; joints: V3[]; tapEdges: number[]; gapFrac?: number } {
  const {
    legsTo = null,
    lead = null,
    closed = true,
    block = null,
    tapAxes = null,
    vias = null,
    prevTapEdges,
    prevGapFrac,
  } = opts;
  const [x0, y0, x1, y1] = rect;
  const P = 2 * ((x1 - x0) + (y1 - y0));
  const paths: V3[][] = [];
  const joints: V3[] = [];
  const tapTs: number[] = [];
  const tapEdges: number[] = [];

  for (let i = 0; i < points.length; i++) {
    const tip = points[i];
    const ex = exits[i];
    const [px, py, pz] = ex;
    const via = vias ? vias[i] : null;
    const axis = tapAxes ? tapAxes[i] : null;
    const [vx, vy] = via !== null ? via : [px, py];
    const cx = Math.min(Math.max(vx, x0), x1);
    const cy = Math.min(Math.max(vy, y0), y1);

    let cands: { pt: [number, number]; edge: number }[];
    if (axis === 'y') {
      cands = [{ pt: [cx, y0], edge: 0 }, { pt: [cx, y1], edge: 1 }];
    } else if (axis === 'x') {
      cands = [{ pt: [x0, cy], edge: 2 }, { pt: [x1, cy], edge: 3 }];
    } else {
      cands = [
        { pt: [cx, y0], edge: 0 },
        { pt: [cx, y1], edge: 1 },
        { pt: [x0, cy], edge: 2 },
        { pt: [x1, cy], edge: 3 },
      ];
    }
    if (block !== null) {
      const ok = cands.filter(c => !inSpan(rectT(rect, c.pt), block, P));
      if (ok.length > 0) cands = ok;
    }

    let chosen = cands[0];
    const prevEdge = prevTapEdges ? prevTapEdges[i] : undefined;
    const prevHit = prevEdge !== undefined ? cands.find(c => c.edge === prevEdge) : undefined;
    if (prevHit) {
      chosen = prevHit;
    } else {
      let bestD = Infinity;
      for (const c of cands) {
        const d = Math.abs(vx - c.pt[0]) + Math.abs(vy - c.pt[1]);
        if (d < bestD) {
          bestD = d;
          chosen = c;
        }
      }
    }
    const [tx, ty] = chosen.pt;
    tapEdges.push(chosen.edge);

    const path: V3[] = [tip];
    if (dist3(tip, ex) > 0.01) path.push(ex);
    if (via !== null) {
      if (Math.abs(vx - px) > 0.01 || Math.abs(vy - py) > 0.01) {
        path.push([vx, vy, pz]);
      }
      if (Math.abs(pz - zRail) > 0.01) {
        path.push([vx, vy, zRail]);
      }
      if (Math.abs(vx - tx) > 0.01 && Math.abs(vy - ty) > 0.01) {
        path.push([tx, vy, zRail]);
      }
      path.push([tx, ty, zRail]);
    } else {
      path.push([px, py, zRail]);
      if (Math.abs(px - tx) > 0.01 && Math.abs(py - ty) > 0.01) {
        path.push([tx, py, zRail]);
      }
      path.push([tx, ty, zRail]);
    }
    paths.push(path);
    joints.push([tx, ty, zRail]);
    tapTs.push(rectT(rect, [tx, ty]));
  }

  if (lead !== null) {
    tapTs.push(rectT(rect, [lead[0], y0]));
  }

  let gapFrac: number | undefined;
  if (closed) {
    paths.unshift([
      [x0, y0, zRail], [x1, y0, zRail], [x1, y1, zRail], [x0, y1, zRail], [x0, y0, zRail],
    ]);
  } else if (tapTs.length > 0) {
    const ts = [...tapTs].sort((a, b) => a - b);
    const gaps = ts.map((tk, k) => {
      const g = modPos(ts[(k + 1) % ts.length] - tk, P);
      return g === 0 ? P : g;
    });
    let kMax = 0;
    for (let k = 1; k < ts.length; k++) {
      if (gaps[k] > gaps[kMax]) kMax = k;
    }
    if (block !== null) {
      const bMid = modPos(block[0] + modPos(block[1] - block[0], P) / 2.0, P);
      for (let k = 0; k < ts.length; k++) {
        if (inSpan(bMid, [ts[k], ts[k] + gaps[k]], P)) {
          kMax = k;
          break;
        }
      }
    } else if (prevGapFrac !== undefined) {
      const targetT = prevGapFrac * P;
      for (let k = 0; k < ts.length; k++) {
        if (gaps[k] > 8.0 && inSpan(targetT, [ts[k], ts[k] + gaps[k]], P)) {
          kMax = k;
          break;
        }
      }
    }
    gapFrac = modPos(ts[kMax] + gaps[kMax] / 2.0, P) / P;
    const tStart = modPos(ts[(kMax + 1) % ts.length] - 4.0, P);
    const arcLen = (P - gaps[kMax]) + 8.0;
    const p0 = rectPt(rect, tStart);
    const arc: V3[] = [[p0[0], p0[1], zRail]];
    let t = tStart;
    let remaining = arcLen;
    const corners = [...new Set([0.0, x1 - x0, (x1 - x0) + (y1 - y0), 2 * (x1 - x0) + (y1 - y0)])].sort((a, b) => a - b);
    while (remaining > 0) {
      let nxt = remaining;
      let found = false;
      for (const c of corners) {
        const dc = modPos(c - t, P);
        if (dc > 0.01 && (!found || dc < nxt)) {
          nxt = dc;
          found = true;
        }
      }
      const step = Math.min(nxt, remaining);
      t = modPos(t + step, P);
      const pt = rectPt(rect, t);
      arc.push([pt[0], pt[1], zRail]);
      remaining -= step;
    }
    paths.unshift(arc);
  }

  if (legsTo !== null) {
    const legCorners: [number, number][] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    for (const cxy of legCorners) {
      paths.push([[cxy[0], cxy[1], zRail], [cxy[0], cxy[1], legsTo]]);
      joints.push([cxy[0], cxy[1], legsTo]);
    }
  }

  if (lead !== null) {
    const [lx, lyEnd, lzEnd] = lead;
    const path: V3[] = [[lx, y0, zRail]];
    if (Math.abs(zRail - lzEnd) > 0.01) {
      path.push([lx, y0 - 6.0, zRail]);
      path.push([lx, y0 - 6.0, lzEnd]);
    }
    path.push([lx, lyEnd, lzEnd]);
    paths.push(path);
    joints.push([lx, lyEnd, lzEnd]);
  }

  return { paths, joints, tapEdges, gapFrac };
}

/** Exact port of routing._seg_min_dist. */
export function segMinDist(p1: V3, p2: V3, p3: V3, p4: V3): number {
  const d12x = p2[0] - p1[0], d12y = p2[1] - p1[1], d12z = p2[2] - p1[2];
  const d34x = p4[0] - p3[0], d34y = p4[1] - p3[1], d34z = p4[2] - p3[2];
  const rx = p1[0] - p3[0], ry = p1[1] - p3[1], rz = p1[2] - p3[2];
  const a = d12x * d12x + d12y * d12y + d12z * d12z;
  const e = d34x * d34x + d34y * d34y + d34z * d34z;
  const f = d34x * rx + d34y * ry + d34z * rz;

  if (a < 1e-10 && e < 1e-10) {
    return Math.sqrt(rx * rx + ry * ry + rz * rz);
  }
  if (a < 1e-10) {
    const t = Math.max(0.0, Math.min(1.0, f / e));
    const dx = p3[0] + t * d34x - p1[0];
    const dy = p3[1] + t * d34y - p1[1];
    const dz = p3[2] + t * d34z - p1[2];
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
  const c = d12x * rx + d12y * ry + d12z * rz;
  if (e < 1e-10) {
    const s = Math.max(0.0, Math.min(1.0, -c / a));
    const dx = p1[0] + s * d12x - p3[0];
    const dy = p1[1] + s * d12y - p3[1];
    const dz = p1[2] + s * d12z - p3[2];
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
  const b = d12x * d34x + d12y * d34y + d12z * d34z;
  const denom = a * e - b * b;
  let s = Math.abs(denom) > 1e-10 ? Math.max(0.0, Math.min(1.0, (b * f - c * e) / denom)) : 0.0;
  let t = Math.max(0.0, Math.min(1.0, (b * s + f) / e));
  s = Math.max(0.0, Math.min(1.0, (b * t - c) / a));
  t = Math.max(0.0, Math.min(1.0, (b * s + f) / e));
  const dx = p1[0] + s * d12x - (p3[0] + t * d34x);
  const dy = p1[1] + s * d12y - (p3[1] + t * d34y);
  const dz = p1[2] + s * d12z - (p3[2] + t * d34z);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function isVertical(a: V3, b: V3): boolean {
  return Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) < 0.01;
}

function isHorizontal(a: V3, b: V3): boolean {
  return Math.abs(a[2] - b[2]) < 0.01 && dist3(a, b) > 0.01;
}

function detour(path: V3[], k: number, t0In: number, t1In: number, offset: [number, number], lift = 0.0): V3[] | null {
  const a = path[k], b = path[k + 1];
  let ux = b[0] - a[0], uy = b[1] - a[1];
  const length = Math.hypot(ux, uy);
  if (length < 1e-6) return null;
  ux /= length;
  uy /= length;
  const t0 = Math.max(t0In, 0.0);
  const t1 = Math.min(t1In, length);
  if (t1 - t0 < 0.05) return null;
  const z = a[2];
  const e1: V3 = [a[0] + ux * t0, a[1] + uy * t0, z];
  const e2: V3 = [a[0] + ux * t1, a[1] + uy * t1, z];
  const o1: V3 = [e1[0] + offset[0], e1[1] + offset[1], z + lift];
  const o2: V3 = [e2[0] + offset[0], e2[1] + offset[1], z + lift];
  return [...path.slice(0, k + 1), e1, o1, o2, e2, ...path.slice(k + 1)];
}

function segFrame(a: V3, b: V3, p: V3): [number | null, [number, number] | null] {
  let ux = b[0] - a[0], uy = b[1] - a[1];
  const length = Math.hypot(ux, uy);
  if (length < 1e-6) return [null, null];
  ux /= length;
  uy /= length;
  const t = (p[0] - a[0]) * ux + (p[1] - a[1]) * uy;
  const nx = a[0] + ux * t - p[0];
  const ny = a[1] + uy * t - p[1];
  const nLen = Math.hypot(nx, ny);
  if (nLen < 1e-6) return [t, null];
  return [t, [nx / nLen, ny / nLen]];
}

export function mergeCollinear(path: V3[]): V3[] {
  const out: V3[] = [path[0]];
  for (let i = 1; i < path.length; i++) {
    const p = path[i];
    while (true) {
      if (dist3(p, out[out.length - 1]) < 0.01) break;
      if (out.length >= 2) {
        const a = out[out.length - 2], b = out[out.length - 1];
        const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
        const vx = p[0] - b[0], vy = p[1] - b[1], vz = p[2] - b[2];
        const cx = uy * vz - uz * vy;
        const cy = uz * vx - ux * vz;
        const cz = ux * vy - uy * vx;
        if (cx * cx + cy * cy + cz * cz < 1e-6) {
          const d = ux * vx + uy * vy + uz * vz;
          if (d > 0) {
            out[out.length - 1] = p;
            break;
          }
          out.pop();
          continue;
        }
      }
      out.push(p);
      break;
    }
  }
  return out;
}

export function safeSimplify(path: V3[]): V3[] {
  const out: V3[] = [path[0]];
  for (let i = 1; i < path.length; i++) {
    const p = path[i];
    if (dist3(p, out[out.length - 1]) < 0.01) continue;
    if (out.length >= 2) {
      const a = out[out.length - 2], b = out[out.length - 1];
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = p[0] - b[0], vy = p[1] - b[1], vz = p[2] - b[2];
      const cx = uy * vz - uz * vy;
      const cy = uz * vx - ux * vz;
      const cz = ux * vy - uy * vx;
      if (cx * cx + cy * cy + cz * cz < 1e-6 && (ux * vx + uy * vy + uz * vz) > 0) {
        out[out.length - 1] = p;
        continue;
      }
    }
    out.push(p);
  }
  return out;
}

function cornerMove(path: V3[], j: number, riserXY: [number, number], jogOff: number): V3[] | null {
  if (j < 1 || j > path.length - 2) return null;
  const pIn = path[j - 1], c = path[j], pOut = path[j + 1];
  if (Math.abs(pIn[2] - c[2]) > 0.01 || Math.abs(pOut[2] - c[2]) > 0.01) return null;
  let ux = c[0] - pIn[0], uy = c[1] - pIn[1];
  let wx = pOut[0] - c[0], wy = pOut[1] - c[1];
  const ul = Math.hypot(ux, uy), wl = Math.hypot(wx, wy);
  if (ul < 0.05 || wl < 0.05) return null;
  ux /= ul; uy /= ul; wx /= wl; wy /= wl;
  const rx = riserXY[0] - c[0], ry = riserXY[1] - c[1];
  const du = ux * rx + uy * ry;
  let step: number;
  if (du > 0.2) {
    const s = Math.min(jogOff, ul - 0.1);
    if (du > 2.0 || s + du < 1.41) return null;
    step = -s;
  } else {
    step = jogOff;
  }
  const rw = wx * rx + wy * ry;
  const d2 = jogOff + Math.max(0.0, rw);
  if (d2 > wl - 0.1) return null;
  const z = c[2];
  const c1: V3 = [c[0] + ux * step, c[1] + uy * step, z];
  const c2: V3 = [c1[0] + wx * d2, c1[1] + wy * d2, z];
  const c3: V3 = [c[0] + wx * d2, c[1] + wy * d2, z];
  return [...path.slice(0, j), c1, c2, c3, ...path.slice(j + 1)];
}

export type ResolverNet = [string, V3[][], number];
export type CrossingReport = [string, string, number, V3];

type Conflict = ['jog' | 'hop' | 'none', number, number, number, number, V3, V3, number, number];

function scanConflicts(
  nets: ResolverNet[],
  margin: number,
  diaOverride: number | null = null,
  skipPair?: (ai: number, bi: number) => boolean,
): Conflict[] {
  const out: Conflict[] = [];
  const netCount = nets.length;
  const netBoxes = new Float64Array(netCount * 6);
  const polyBoxes: Float64Array[] = new Array(netCount);

  for (let ni = 0; ni < netCount; ni++) {
    const paths = nets[ni][1];
    const pBoxes = new Float64Array(paths.length * 6);
    polyBoxes[ni] = pBoxes;
    let nx0 = Infinity, nx1 = -Infinity, ny0 = Infinity, ny1 = -Infinity, nz0 = Infinity, nz1 = -Infinity;
    for (let pi = 0; pi < paths.length; pi++) {
      const poly = paths[pi];
      let px0 = Infinity, px1 = -Infinity, py0 = Infinity, py1 = -Infinity, pz0 = Infinity, pz1 = -Infinity;
      for (let k = 0; k < poly.length; k++) {
        const pt = poly[k];
        if (pt[0] < px0) px0 = pt[0]; if (pt[0] > px1) px1 = pt[0];
        if (pt[1] < py0) py0 = pt[1]; if (pt[1] > py1) py1 = pt[1];
        if (pt[2] < pz0) pz0 = pt[2]; if (pt[2] > pz1) pz1 = pt[2];
      }
      const pOff = pi * 6;
      pBoxes[pOff] = px0; pBoxes[pOff + 1] = px1;
      pBoxes[pOff + 2] = py0; pBoxes[pOff + 3] = py1;
      pBoxes[pOff + 4] = pz0; pBoxes[pOff + 5] = pz1;
      if (px0 < nx0) nx0 = px0; if (px1 > nx1) nx1 = px1;
      if (py0 < ny0) ny0 = py0; if (py1 > ny1) ny1 = py1;
      if (pz0 < nz0) nz0 = pz0; if (pz1 > nz1) nz1 = pz1;
    }
    const nOff = ni * 6;
    netBoxes[nOff] = nx0; netBoxes[nOff + 1] = nx1;
    netBoxes[nOff + 2] = ny0; netBoxes[nOff + 3] = ny1;
    netBoxes[nOff + 4] = nz0; netBoxes[nOff + 5] = nz1;
  }

  for (let bi = 0; bi < netCount; bi++) {
    const [, bpaths, bdia] = nets[bi];
    const bOff = bi * 6;
    const bnx0 = netBoxes[bOff], bnx1 = netBoxes[bOff + 1];
    const bny0 = netBoxes[bOff + 2], bny1 = netBoxes[bOff + 3];
    const bnz0 = netBoxes[bOff + 4], bnz1 = netBoxes[bOff + 5];
    if (bnx0 > bnx1) continue;

    // Collect candidate foreign nets whose AABB overlaps net bi within clear
    const nearNets: number[] = [];
    for (let ai = 0; ai < netCount; ai++) {
      if (ai === bi) continue;
      if (skipPair && skipPair(ai, bi)) continue;
      const aOff = ai * 6;
      const anx0 = netBoxes[aOff], anx1 = netBoxes[aOff + 1];
      if (anx0 > anx1) continue;
      const clear = diaOverride !== null ? diaOverride + margin : (bdia + nets[ai][2]) / 2 + margin;
      if (anx0 > bnx1 + clear || anx1 < bnx0 - clear) continue;
      if (netBoxes[aOff + 2] > bny1 + clear || netBoxes[aOff + 3] < bny0 - clear) continue;
      if (netBoxes[aOff + 4] > bnz1 + clear || netBoxes[aOff + 5] < bnz0 - clear) continue;
      nearNets.push(ai);
    }
    if (nearNets.length === 0) continue;

    for (let bpI = 0; bpI < bpaths.length; bpI++) {
      const bpath = bpaths[bpI];
      for (let k = 0; k < bpath.length - 1; k++) {
        const a = bpath[k], b = bpath[k + 1];
        if (dist3(a, b) < 0.01) continue;
        // Fast AABB of (a, b)
        const ax0 = a[0] < b[0] ? a[0] : b[0], ax1 = a[0] > b[0] ? a[0] : b[0];
        const ay0 = a[1] < b[1] ? a[1] : b[1], ay1 = a[1] > b[1] ? a[1] : b[1];
        const az0 = a[2] < b[2] ? a[2] : b[2], az1 = a[2] > b[2] ? a[2] : b[2];
        for (let ni = 0; ni < nearNets.length; ni++) {
          const ai = nearNets[ni];
          const [, apaths, adia] = nets[ai];
          const clear = diaOverride !== null ? diaOverride + margin : (bdia + adia) / 2 + margin;
          const aOff = ai * 6;
          if (netBoxes[aOff] > ax1 + clear || netBoxes[aOff + 1] < ax0 - clear) continue;
          if (netBoxes[aOff + 2] > ay1 + clear || netBoxes[aOff + 3] < ay0 - clear) continue;
          if (netBoxes[aOff + 4] > az1 + clear || netBoxes[aOff + 5] < az0 - clear) continue;
          const apBoxes = polyBoxes[ai];
          for (let apI = 0; apI < apaths.length; apI++) {
            const pOff = apI * 6;
            if (apBoxes[pOff] > ax1 + clear || apBoxes[pOff + 1] < ax0 - clear) continue;
            if (apBoxes[pOff + 2] > ay1 + clear || apBoxes[pOff + 3] < ay0 - clear) continue;
            if (apBoxes[pOff + 4] > az1 + clear || apBoxes[pOff + 5] < az0 - clear) continue;
            const apath = apaths[apI];
            for (let m = 0; m < apath.length - 1; m++) {
              const c = apath[m], d = apath[m + 1];
              // AABB prune (exact mathematical bound: if 1D gap >= clear then 3D dist >= clear)
              if ((c[0] > ax1 + clear && d[0] > ax1 + clear) || (c[0] < ax0 - clear && d[0] < ax0 - clear)) continue;
              if ((c[1] > ay1 + clear && d[1] > ay1 + clear) || (c[1] < ay0 - clear && d[1] < ay0 - clear)) continue;
              if ((c[2] > az1 + clear && d[2] > az1 + clear) || (c[2] < az0 - clear && d[2] < az0 - clear)) continue;
              if (dist3(c, d) < 0.01) continue;
              const dd = segMinDist(a, b, c, d);
              if (dd >= clear) continue;
              if (isHorizontal(a, b) && isVertical(c, d)) {
                out.push(['jog', bi, bpI, k, ai, c, d, dd, clear]);
              } else if (isHorizontal(a, b) && isHorizontal(c, d) && Math.abs(a[2] - c[2]) < clear && bi > ai) {
                out.push(['hop', bi, bpI, k, ai, c, d, dd, clear]);
              } else if (bi > ai) {
                out.push(['none', bi, bpI, k, ai, c, d, dd, clear]);
              }
            }
          }
        }
      }
    }
  }
  return out;
}

export function reportCrossings(
  nets: ResolverNet[],
  skipPair?: (ai: number, bi: number) => boolean,
): CrossingReport[] {
  const margin = 0.4;
  const seen = new Set<string>();
  const final: CrossingReport[] = [];
  for (const [, bi, bpI, k, ai, c, , dd, clear] of scanConflicts(nets, margin, null, skipPair)) {
    if (dd >= clear - margin - 0.15) continue;
    const a = nets[bi][1][bpI][k];
    const mid: V3 = [
      pyRound((a[0] + c[0]) / 2, 1),
      pyRound((a[1] + c[1]) / 2, 1),
      pyRound((a[2] + c[2]) / 2, 1),
    ];
    const n1 = nets[ai][0], n2 = nets[bi][0];
    const key = (n1 <= n2 ? `${n1}\0${n2}` : `${n2}\0${n1}`) + `\0${mid[0]},${mid[1]},${mid[2]}`;
    if (!seen.has(key)) {
      seen.add(key);
      final.push([nets[bi][0], nets[ai][0], pyRound(dd, 2), mid]);
    }
  }
  return final;
}

export function resolveCrossings(
  nets: ResolverNet[],
  wireDia: number,
  passes = 6,
  budget = 120,
): CrossingReport[] {
  const margin = 0.4;
  const jogLen = wireDia * 2.0;
  const jogOff = wireDia + 0.8;
  const hop = wireDia + 0.8;

  let spent = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let ni = 0; ni < nets.length; ni++) {
      const paths = nets[ni][1];
      for (let i = 0; i < paths.length; i++) {
        if (paths[i].length > 2) {
          paths[i] = mergeCollinear(paths[i]);
        }
      }
    }
    const conflicts = scanConflicts(nets, margin, wireDia);
    if (conflicts.length === 0) break;
    const applied = new Set<string>();
    let progressed = false;
    for (const [kind, bi, bpI, k, , c, d, dd, clear] of conflicts) {
      const key = `${bi}:${bpI}`;
      if (kind === 'none' || applied.has(key) || spent >= budget) continue;
      const path = nets[bi][1][bpI];
      const a = path[k], b = path[k + 1];
      let newPath: V3[] | null = null;
      if (kind === 'jog') {
        let [t, perp] = segFrame(a, b, c);
        if (t !== null) {
          const ux = b[0] - a[0], uy = b[1] - a[1];
          const ln = Math.hypot(ux, uy);
          if (0.1 < t && t < ln - 0.1) {
            if (perp === null) {
              perp = [-uy / ln, ux / ln];
            }
            const move = Math.max(0.3, clear + 0.15 - dd);
            newPath = detour(path, k, t - jogLen, t + jogLen, [perp[0] * move, perp[1] * move]);
          } else {
            const j = t >= ln - 0.1 ? k + 1 : k;
            newPath = cornerMove(path, j, [c[0], c[1]], jogOff);
          }
        }
      } else {
        const [tc] = segFrame(a, b, c);
        const [td] = segFrame(a, b, d);
        if (tc !== null && td !== null) {
          const t0 = Math.min(tc, td) - jogLen;
          const t1 = Math.max(tc, td) + jogLen;
          newPath = detour(path, k, t0, t1, [0.0, 0.0], hop);
        }
      }
      if (newPath !== null) {
        nets[bi][1][bpI] = newPath;
        applied.add(key);
        spent++;
        progressed = true;
      }
    }
    if (!progressed) break;
  }

  return reportCrossings(nets);
}
