import type { V3 } from '../types.ts';
import type { Box6 } from './math.ts';
import { dist3, pyRoundInt } from './math.ts';

export const GRID_RES = 1.5;
export const GRID_MARGIN = 12.0;

/**
 * Exact port of pathfinding3d AStarFinder(diagonal_movement=DiagonalMovement.never)
 * with SimpleHeap tie-breaking (f, push_order) using typed arrays.
 */
function astar3d(
  mat: Uint8Array,
  nx: number,
  ny: number,
  nz: number,
  sx: number, sy: number, sz: number,
  ex: number, ey: number, ez: number,
): [number, number, number][] | null {
  const total = nx * ny * nz;
  const strideX = ny * nz;
  const strideY = nz;
  const idx = (x: number, y: number, z: number) => x * strideX + y * strideY + z;

  const startId = idx(sx, sy, sz);
  const endId = idx(ex, ey, ez);

  const gScore = new Float64Array(total);
  const hScore = new Float64Array(total);
  const opened = new Uint8Array(total);
  const closed = new Uint8Array(total);
  const parent = new Int32Array(total);
  parent.fill(-1);

  // Binary min-heap ordered by (f, pushOrder) — matches SimpleHeap
  let cap = 1024;
  let heapF = new Float64Array(cap);
  let heapOrd = new Int32Array(cap);
  let heapNode = new Int32Array(cap);
  let heapLen = 0;
  let numPushed = 0;

  const push = (f: number, ord: number, nodeId: number) => {
    if (heapLen >= cap) {
      cap *= 2;
      const nf = new Float64Array(cap); nf.set(heapF); heapF = nf;
      const no = new Int32Array(cap); no.set(heapOrd); heapOrd = no;
      const nn = new Int32Array(cap); nn.set(heapNode); heapNode = nn;
    }
    let i = heapLen++;
    heapF[i] = f;
    heapOrd[i] = ord;
    heapNode[i] = nodeId;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapF[i] < heapF[p] || (heapF[i] === heapF[p] && heapOrd[i] < heapOrd[p])) {
        const tf = heapF[i]; heapF[i] = heapF[p]; heapF[p] = tf;
        const to = heapOrd[i]; heapOrd[i] = heapOrd[p]; heapOrd[p] = to;
        const tn = heapNode[i]; heapNode[i] = heapNode[p]; heapNode[p] = tn;
        i = p;
      } else {
        break;
      }
    }
  };

  const pop = (): number => {
    const top = heapNode[0];
    heapLen--;
    if (heapLen > 0) {
      heapF[0] = heapF[heapLen];
      heapOrd[0] = heapOrd[heapLen];
      heapNode[0] = heapNode[heapLen];
      let i = 0;
      while (true) {
        const l = (i << 1) + 1;
        const r = l + 1;
        let smallest = i;
        if (l < heapLen && (heapF[l] < heapF[smallest] || (heapF[l] === heapF[smallest] && heapOrd[l] < heapOrd[smallest]))) {
          smallest = l;
        }
        if (r < heapLen && (heapF[r] < heapF[smallest] || (heapF[r] === heapF[smallest] && heapOrd[r] < heapOrd[smallest]))) {
          smallest = r;
        }
        if (smallest === i) break;
        const tf = heapF[i]; heapF[i] = heapF[smallest]; heapF[smallest] = tf;
        const to = heapOrd[i]; heapOrd[i] = heapOrd[smallest]; heapOrd[smallest] = to;
        const tn = heapNode[i]; heapNode[i] = heapNode[smallest]; heapNode[smallest] = tn;
        i = smallest;
      }
    }
    return top;
  };

  // Exact Grid.neighbors order for DiagonalMovement.never: -y, +x, +y, -x, +z, -z
  const dxs = [0, 1, 0, -1, 0, 0];
  const dys = [-1, 0, 1, 0, 0, 0];
  const dzs = [0, 0, 0, 0, 1, -1];

  opened[startId] = 1;
  push(0, 0, startId);

  while (heapLen > 0) {
    const nodeId = pop();
    closed[nodeId] = 1;

    if (nodeId === endId) {
      const path: [number, number, number][] = [];
      let cur = endId;
      while (cur !== -1) {
        const z = cur % nz;
        const rem = (cur - z) / nz;
        const y = rem % ny;
        const x = (rem - y) / ny;
        path.push([x, y, z]);
        cur = parent[cur];
      }
      path.reverse();
      return path;
    }

    const z = nodeId % nz;
    const rem = (nodeId - z) / nz;
    const y = rem % ny;
    const x = (rem - y) / ny;
    const ng = gScore[nodeId] + 1;

    for (let d = 0; d < 6; d++) {
      const nx2 = x + dxs[d];
      const ny2 = y + dys[d];
      const nz2 = z + dzs[d];
      if (nx2 < 0 || nx2 >= nx || ny2 < 0 || ny2 >= ny || nz2 < 0 || nz2 >= nz) continue;
      const nb = nx2 * strideX + ny2 * strideY + nz2;
      if (mat[nb] === 0 || closed[nb] !== 0) continue;

      if (opened[nb] === 0 || ng < gScore[nb]) {
        gScore[nb] = ng;
        if (hScore[nb] === 0) {
          hScore[nb] = Math.abs(nx2 - ex) + Math.abs(ny2 - ey) + Math.abs(nz2 - ez);
        }
        const nf = ng + hScore[nb];
        parent[nb] = nodeId;
        opened[nb] = 1;
        numPushed++;
        push(nf, numPushed, nb);
      }
    }
  }

  return null;
}

/** Exact port of circuit_gen._grid_reroute. */
export function gridReroute(
  pts: V3[],
  exits: V3[],
  bodyBoxes: Box6[],
  otherPolys: V3[][],
): V3[][] | null {
  if (exits.length < 2) return null;

  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;

  const feed = (x: number, y: number, z: number) => {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  };

  for (const e of exits) feed(e[0], e[1], e[2]);
  for (const b of bodyBoxes) {
    feed(b[0], b[2], b[4]);
    feed(b[1], b[3], b[5]);
  }
  for (const poly of otherPolys) {
    for (const p of poly) feed(p[0], p[1], p[2]);
  }

  const RES = GRID_RES;
  const x0 = minX - GRID_MARGIN, x1 = maxX + GRID_MARGIN;
  const y0 = minY - GRID_MARGIN, y1 = maxY + GRID_MARGIN;
  const z0 = Math.min(0.0, minZ) - 2.0, z1 = maxZ + GRID_MARGIN;
  const nx = Math.trunc((x1 - x0) / RES) + 1;
  const ny = Math.trunc((y1 - y0) / RES) + 1;
  const nz = Math.trunc((z1 - z0) / RES) + 1;

  const w2c = (x: number, y: number, z: number): [number, number, number] => [
    Math.min(Math.max(pyRoundInt((x - x0) / RES), 0), nx - 1),
    Math.min(Math.max(pyRoundInt((y - y0) / RES), 0), ny - 1),
    Math.min(Math.max(pyRoundInt((z - z0) / RES), 0), nz - 1),
  ];

  const c2w = (cx: number, cy: number, cz: number): V3 => [
    x0 + cx * RES,
    y0 + cy * RES,
    z0 + cz * RES,
  ];

  const strideX = ny * nz;
  const strideY = nz;
  const mat = new Uint8Array(nx * ny * nz);
  mat.fill(1);

  for (const b of bodyBoxes) {
    const a = w2c(b[0], b[2], b[4]);
    const c = w2c(b[1], b[3], b[5]);
    for (let ix = a[0]; ix <= c[0]; ix++) {
      for (let iy = a[1]; iy <= c[1]; iy++) {
        const base = ix * strideX + iy * strideY;
        for (let iz = a[2]; iz <= c[2]; iz++) {
          mat[base + iz] = 0;
        }
      }
    }
  }

  for (const poly of otherPolys) {
    for (let s = 0; s < poly.length - 1; s++) {
      const a = poly[s], b = poly[s + 1];
      const steps = Math.max(1, Math.trunc(dist3(a, b) / RES) + 1);
      for (let t = 0; t <= steps; t++) {
        const f = t / steps;
        const [cx, cy, cz] = w2c(
          a[0] + (b[0] - a[0]) * f,
          a[1] + (b[1] - a[1]) * f,
          a[2] + (b[2] - a[2]) * f,
        );
        mat[cx * strideX + cy * strideY + cz] = 0;
      }
    }
  }

  const cells = exits.map(e => w2c(e[0], e[1], e[2]));
  for (const [cx, cy, cz] of cells) {
    const xa = Math.max(0, cx - 3), xb = Math.min(nx - 1, cx + 3);
    const ya = Math.max(0, cy - 3), yb = Math.min(ny - 1, cy + 3);
    const za = Math.max(0, cz - 3), zb = Math.min(nz - 1, cz + 3);
    for (let ix = xa; ix <= xb; ix++) {
      for (let iy = ya; iy <= yb; iy++) {
        const base = ix * strideX + iy * strideY;
        for (let iz = za; iz <= zb; iz++) {
          mat[base + iz] = 1;
        }
      }
    }
  }

  const polylines: V3[][] = [];
  for (let k = 0; k < cells.length - 1; k++) {
    const path = astar3d(
      mat, nx, ny, nz,
      cells[k][0], cells[k][1], cells[k][2],
      cells[k + 1][0], cells[k + 1][1], cells[k + 1][2],
    );
    if (!path || path.length === 0) return null;
    const gpts = path.map(([cx, cy, cz]) => c2w(cx, cy, cz));
    polylines.push([pts[k], exits[k], ...gpts, exits[k + 1], pts[k + 1]]);
    for (const [cx, cy, cz] of path) {
      mat[cx * strideX + cy * strideY + cz] = 0;
    }
  }
  return polylines;
}
