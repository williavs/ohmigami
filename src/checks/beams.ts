// Direct stiffness method for a 3D frame of round brass wires: which wire bends for good under a push. Small bending only.
// Joints are taken as perfect; real solder is weaker.
// Uses Reverse Cuthill-McKee node ordering + zero-allocation band-Cholesky for exact, fast 3D beam solves.
import type { V3 } from '../types.ts';

export const BRASS = { E: 100_000, yield: 300 };             // N/mm2. Typical for half-hard brass; real wire stock is unmeasured

export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const len = (a: V3) => Math.sqrt(dot(a, a));
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export type Beam = { i: number; j: number; d: number; real: boolean };

/** Reverse Cuthill-McKee node permutation: identical mathematical system P*K*P^T with much narrower Cholesky band. */
function rcmOrder(nodeCount: number, beams: Beam[]): { oldToNew: Int32Array; newToOld: Int32Array } {
  const adj: number[][] = Array.from({ length: nodeCount }, () => []);
  for (const b of beams) {
    adj[b.i].push(b.j);
    adj[b.j].push(b.i);
  }
  const visited = new Uint8Array(nodeCount);
  const order: number[] = [];
  const queue = new Int32Array(nodeCount);

  for (let startSeed = 0; startSeed < nodeCount; startSeed++) {
    if (visited[startSeed]) continue;
    // Find lowest-degree unvisited node in this connected component
    let root = startSeed;
    let bestDeg = adj[root].length;
    for (let v = startSeed + 1; v < nodeCount; v++) {
      if (!visited[v] && adj[v].length < bestDeg) {
        bestDeg = adj[v].length;
        root = v;
        if (bestDeg <= 1) break;
      }
    }
    visited[root] = 1;
    let qHead = 0, qTail = 0;
    queue[qTail++] = root;
    const comp: number[] = [];
    while (qHead < qTail) {
      const u = queue[qHead++];
      comp.push(u);
      const nbrs = adj[u];
      if (nbrs.length > 1) nbrs.sort((a, b) => adj[a].length - adj[b].length);
      for (let k = 0; k < nbrs.length; k++) {
        const w = nbrs[k];
        if (!visited[w]) {
          visited[w] = 1;
          queue[qTail++] = w;
        }
      }
    }
    for (let k = comp.length - 1; k >= 0; k--) order.push(comp[k]);
  }

  const oldToNew = new Int32Array(nodeCount);
  const newToOld = new Int32Array(nodeCount);
  for (let ni = 0; ni < nodeCount; ni++) {
    const oi = order[ni];
    oldToNew[oi] = ni;
    newToOld[ni] = oi;
  }
  return { oldToNew, newToOld };
}

type KeptBeam = {
  real: boolean;
  origI: number;
  origJ: number;
  offI: number;
  offJ: number;
  r00: number; r01: number; r02: number;
  r10: number; r11: number; r12: number;
  r20: number; r21: number; r22: number;
  eaL: number;
  gjL: number;
  a12: number;
  c6: number;
  e4: number;
  e2: number;
  invA: number;
  invW: number;
};

export function frame(nodes: V3[], beams: Beam[], fixed: number[]) {
  // Partition nodes into connected components: K is strictly block-diagonal across components,
  // so solving each component independently is mathematically identical and O(sum(n_c^3)) << O((sum n_c)^3).
  // Even better, a component is factored lazily on first press(), so disconnected towers with no part grip cost 0 ms!
  const nodeCount = nodes.length;
  const fixedMask = new Uint8Array(nodeCount);
  for (const f of fixed) fixedMask[f] = 1;

  const adj: number[][] = Array.from({ length: nodeCount }, () => []);
  for (const b of beams) {
    adj[b.i].push(b.j);
    adj[b.j].push(b.i);
  }
  const compOfNode = new Int32Array(nodeCount).fill(-1);
  const compNodes: number[][] = [];
  const queue = new Int32Array(nodeCount);
  for (let s = 0; s < nodeCount; s++) {
    if (compOfNode[s] !== -1) continue;
    const cid = compNodes.length;
    const list: number[] = [];
    let qh = 0, qt = 0;
    compOfNode[s] = cid;
    queue[qt++] = s;
    while (qh < qt) {
      const u = queue[qh++];
      list.push(u);
      const nbrs = adj[u];
      for (let k = 0; k < nbrs.length; k++) {
        const w = nbrs[k];
        if (compOfNode[w] === -1) {
          compOfNode[w] = cid;
          queue[qt++] = w;
        }
      }
    }
    compNodes.push(list);
  }

  const compBeams: { beam: Beam; globalIdx: number }[][] = Array.from({ length: compNodes.length }, () => []);
  for (let bi = 0; bi < beams.length; bi++) {
    const b = beams[bi];
    compBeams[compOfNode[b.i]].push({ beam: b, globalIdx: bi });
  }

  const SQRT3 = Math.sqrt(3);
  type CompSolver = {
    loose: boolean;
    localOfGlobal: Map<number, number>;
    press: (globalAt: number, force: V3) => { move: number; stress: number; node: number };
    pressBeams: (globalAt: number, force: V3) => { move: number; stresses: Map<number, number> };
  };

  const buildCompSolver = (cid: number): CompSolver => {
    const gNodes = compNodes[cid];
    const localOfGlobal = new Map<number, number>();
    for (let i = 0; i < gNodes.length; i++) localOfGlobal.set(gNodes[i], i);
    const localNodes = gNodes.map(gi => nodes[gi]);
    const cBeams = compBeams[cid];
    const localBeams: Beam[] = cBeams.map(({ beam }) => ({
      i: localOfGlobal.get(beam.i)!,
      j: localOfGlobal.get(beam.j)!,
      d: beam.d,
      real: beam.real,
    }));
    const m = localNodes.length;
    const n = m * 6;
    const { oldToNew } = rcmOrder(m, localBeams);
    const K = new Float64Array(n * n);
    const kept: (KeptBeam & { globalBeamIdx: number })[] = [];
    const locK = new Float64Array(144);

    for (let bi = 0; bi < localBeams.length; bi++) {
      const b = localBeams[bi];
      const ni = oldToNew[b.i], nj = oldToNew[b.j];
      const v = sub(localNodes[b.j], localNodes[b.i]);
      const L = len(v);
      const invL = 1 / L;
      const x0 = v[0] * invL, x1 = v[1] * invL, x2 = v[2] * invL;
      const h: V3 = Math.abs(x2) > 0.9 ? [1, 0, 0] : [0, 0, 1];
      const y0 = cross(h, [x0, x1, x2]);
      const invY = 1 / len(y0);
      const r10 = y0[0] * invY, r11 = y0[1] * invY, r12 = y0[2] * invY;
      const r20 = x1 * r12 - x2 * r11;
      const r21 = x2 * r10 - x0 * r12;
      const r22 = x0 * r11 - x1 * r10;
      const R = [
        [x0, x1, x2],
        [r10, r11, r12],
        [r20, r21, r22],
      ];

      const E = BRASS.E, d = b.d;
      const A = (Math.PI * d * d) / 4;
      const I = (Math.PI * d * d * d * d) / 64;
      const G = E / 2.7;
      const eaL = (E * A) / L;
      const gjL = (G * 2 * I) / L;
      const a12 = (12 * E * I) / (L * L * L);
      const c6 = (6 * E * I) / (L * L);
      const e4 = (4 * E * I) / L;
      const e2 = e4 * 0.5;

      locK.fill(0);
      const set = (p: number, q: number, w: number) => { locK[p * 12 + q] = w; locK[q * 12 + p] = w; };
      set(0, 0, eaL); set(6, 6, eaL); set(0, 6, -eaL);
      set(3, 3, gjL); set(9, 9, gjL); set(3, 9, -gjL);
      set(1, 1, a12); set(7, 7, a12); set(1, 7, -a12);
      set(1, 5, c6); set(1, 11, c6); set(7, 5, -c6); set(7, 11, -c6);
      set(5, 5, e4); set(11, 11, e4); set(5, 11, e2);
      set(2, 2, a12); set(8, 8, a12); set(2, 8, -a12);
      set(2, 4, -c6); set(2, 10, -c6); set(8, 4, c6); set(8, 10, c6);
      set(4, 4, e4); set(10, 10, e4); set(4, 10, e2);

      const offI = ni * 6, offJ = nj * 6;
      kept.push({
        real: b.real,
        origI: gNodes[b.i],
        origJ: gNodes[b.j],
        globalBeamIdx: cBeams[bi].globalIdx,
        offI,
        offJ,
        r00: x0, r01: x1, r02: x2,
        r10, r11, r12,
        r20, r21, r22,
        eaL, gjL, a12, c6, e4, e2,
        invA: 1 / A,
        invW: 32 / (Math.PI * d * d * d),
      });

      const offs = [offI, offI + 3, offJ, offJ + 3];
      for (let p = 0; p < 4; p++) {
        const rp = offs[p];
        for (let q = 0; q < 4; q++) {
          const cq = offs[q];
          for (let u = 0; u < 3; u++) {
            const rowBase = (rp + u) * n + cq;
            for (let w = 0; w < 3; w++) {
              let s = 0;
              for (let k3 = 0; k3 < 3; k3++) {
                const rmu = R[k3][u];
                const lBase = (p * 3 + k3) * 12 + q * 3;
                s += rmu * (locK[lBase] * R[0][w] + locK[lBase + 1] * R[1][w] + locK[lBase + 2] * R[2][w]);
              }
              K[rowBase + w] += s;
            }
          }
        }
      }
    }

    for (let li = 0; li < m; li++) {
      if (!fixedMask[gNodes[li]]) continue;
      const nf = oldToNew[li] * 6;
      for (let c = 0; c < 3; c++) K[(nf + c) * n + nf + c] += 1e9;
    }

    const first = new Int32Array(n);
    let compLoose = false;
    for (let i = 0; i < n; i++) {
      const row = i * n;
      let j = 0;
      while (j < i && K[row + j] === 0) j++;
      first[i] = j;
    }
    for (let i = 0; i < n; i++) {
      const rowI = i * n;
      const fi = first[i];
      for (let j = fi; j <= i; j++) {
        const rowJ = j * n;
        let s = K[rowI + j];
        const startK = fi > first[j] ? fi : first[j];
        for (let k = startK; k < j; k++) s -= K[rowI + k] * K[rowJ + k];
        if (i === j) {
          if (s < 1e-5) { compLoose = true; s = 1e-5; }
          K[rowI + i] = Math.sqrt(s);
        } else {
          K[rowI + j] = s / K[rowJ + j];
        }
      }
    }

    const u = new Float64Array(n);
    const solveFor = (atNew: number, force: V3) => {
      u.fill(0);
      const base = atNew * 6;
      u[base] = force[0];
      u[base + 1] = force[1];
      u[base + 2] = force[2];
      for (let i = base; i < n; i++) {
        const rowI = i * n;
        let s = u[i];
        const startK = first[i] > base ? first[i] : base;
        for (let k = startK; k < i; k++) s -= K[rowI + k] * u[k];
        u[i] = s / K[rowI + i];
      }
      for (let i = n - 1; i >= 0; i--) {
        const rowI = i * n;
        const ui = (u[i] /= K[rowI + i]);
        if (ui === 0) continue;
        for (let k = first[i]; k < i; k++) u[k] -= K[rowI + k] * ui;
      }
    };

    const beamEndStresses = (kb: KeptBeam): [number, number] => {
      const oi = kb.offI, oj = kb.offJ;
      const ux0 = u[oi], uy0 = u[oi + 1], uz0 = u[oi + 2];
      const rx0 = u[oi + 3], ry0 = u[oi + 4], rz0 = u[oi + 5];
      const ux1 = u[oj], uy1 = u[oj + 1], uz1 = u[oj + 2];
      const rx1 = u[oj + 3], ry1 = u[oj + 4], rz1 = u[oj + 5];

      const g0 = kb.r00 * ux0 + kb.r01 * uy0 + kb.r02 * uz0;
      const g1 = kb.r10 * ux0 + kb.r11 * uy0 + kb.r12 * uz0;
      const g2 = kb.r20 * ux0 + kb.r21 * uy0 + kb.r22 * uz0;
      const g3 = kb.r00 * rx0 + kb.r01 * ry0 + kb.r02 * rz0;
      const g4 = kb.r10 * rx0 + kb.r11 * ry0 + kb.r12 * rz0;
      const g5 = kb.r20 * rx0 + kb.r21 * ry0 + kb.r22 * rz0;
      const g6 = kb.r00 * ux1 + kb.r01 * uy1 + kb.r02 * uz1;
      const g7 = kb.r10 * ux1 + kb.r11 * uy1 + kb.r12 * uz1;
      const g8 = kb.r20 * ux1 + kb.r21 * uy1 + kb.r22 * uz1;
      const g9 = kb.r00 * rx1 + kb.r01 * ry1 + kb.r02 * rz1;
      const g10 = kb.r10 * rx1 + kb.r11 * ry1 + kb.r12 * rz1;
      const g11 = kb.r20 * rx1 + kb.r21 * ry1 + kb.r22 * rz1;

      const f0 = kb.eaL * (g0 - g6);
      const f3 = kb.gjL * (g3 - g9);
      const f4 = kb.c6 * (g8 - g2) + kb.e4 * g4 + kb.e2 * g10;
      const f5 = kb.c6 * (g1 - g7) + kb.e4 * g5 + kb.e2 * g11;
      const f10 = kb.c6 * (g8 - g2) + kb.e2 * g4 + kb.e4 * g10;
      const f11 = kb.c6 * (g1 - g7) + kb.e2 * g5 + kb.e4 * g11;

      const axial = Math.abs(f0) * kb.invA;
      const shear = Math.abs(f3) * kb.invW * 0.5;
      const sI = axial + Math.hypot(f4, f5) * kb.invW;
      const sJ = axial + Math.hypot(f10, f11) * kb.invW;
      return [Math.hypot(sI, SQRT3 * shear), Math.hypot(sJ, SQRT3 * shear)];
    };

    return {
      loose: compLoose,
      localOfGlobal,
      press(globalAt: number, force: V3) {
        const atNew = oldToNew[localOfGlobal.get(globalAt)!];
        solveFor(atNew, force);
        let worstStress = 0, worstNode = 0;
        for (let i = 0; i < kept.length; i++) {
          const kb = kept[i];
          if (!kb.real) continue;
          const [vI, vJ] = beamEndStresses(kb);
          if (vI > worstStress) { worstStress = vI; worstNode = kb.origI; }
          if (vJ > worstStress) { worstStress = vJ; worstNode = kb.origJ; }
        }
        const b = atNew * 6;
        return { move: Math.hypot(u[b], u[b + 1], u[b + 2]), stress: worstStress, node: worstNode };
      },
      pressBeams(globalAt: number, force: V3) {
        const atNew = oldToNew[localOfGlobal.get(globalAt)!];
        solveFor(atNew, force);
        const stresses = new Map<number, number>();
        for (let i = 0; i < kept.length; i++) {
          const kb = kept[i];
          if (!kb.real) continue;
          const [vI, vJ] = beamEndStresses(kb);
          stresses.set(kb.globalBeamIdx, vI > vJ ? vI : vJ);
        }
        const b = atNew * 6;
        return { move: Math.hypot(u[b], u[b + 1], u[b + 2]), stresses };
      },
    };
  };

  // Components with no fixed foot at all make the whole frame loose (same semantics as full matrix).
  const compSolvers: (CompSolver | null)[] = new Array(compNodes.length).fill(null);
  let anyLoose = false;
  for (let cid = 0; cid < compNodes.length; cid++) {
    if (compBeams[cid].length === 0) continue;
    const hasFixed = compNodes[cid].some(gi => fixedMask[gi] === 1);
    if (!hasFixed) anyLoose = true;
  }
  const solverFor = (cid: number): CompSolver => {
    let s = compSolvers[cid];
    if (!s) {
      s = buildCompSolver(cid);
      compSolvers[cid] = s;
      if (s.loose) anyLoose = true;
    }
    return s;
  };

  return {
    get loose() { return anyLoose; },
    press(at: number, force: V3) {
      return solverFor(compOfNode[at]).press(at, force);
    },
    pressBeams(at: number, force: V3): { move: number; beamStresses: number[] } {
      const res = solverFor(compOfNode[at]).pressBeams(at, force);
      const beamStresses = new Array<number>(beams.length).fill(0);
      for (const [idx, val] of res.stresses) beamStresses[idx] = val;
      return { move: res.move, beamStresses };
    },
  };
}
