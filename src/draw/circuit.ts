// "The frame is the circuit": builds the electrical graph of all brass wires, removes light sticks to find islands,
// tints plus (red) and ground (dark) when exactly two islands exist, or computes extra plus wires and min-cut light suggestions.
import { dot, len, sub } from '../checks/beams.ts';
import type { V3 } from '../types.ts';
import { LIGHT_STICK_LENGTHS_MM } from './format.ts';
import { WOOD_TABLE_Z, type Segment3D } from './raise.ts';

const NODE_TOL_MM = 0.6;

export type WirePolarity = 'brass' | 'pwr' | 'gnd';

export type CircuitAnalysis = {
  lightCount: number;
  resistorCount: number;
  islandCount: number;
  extraWiresNeeded: number;
  /** Polarity tint per segment id ('pwr' red, 'gnd' dark, 'brass' untinted). */
  polarityBySegmentId: Map<string, WirePolarity>;
  /** Brass segment ids that, if turned into lights, would split the frame into two islands with 0 extra wires. */
  suggestedSegmentIds: string[];
  /** Source 2D path ids corresponding to suggestedSegmentIds (for highlighting on the 2D paper sheet). */
  suggestedPathIds: string[];
  /** Plain-English status line for the page. */
  summary: string;
};

type GraphEdge = {
  u: number;
  v: number;
  segmentId: string;
  sourcePathId?: string;
  kind: 'wire' | 'light';
};

function buildWireGraph(segments: readonly Segment3D[]): { nodes: V3[]; edges: GraphEdge[] } {
  const nodes: V3[] = [];
  const getNode = (p: V3): number => {
    for (let i = 0; i < nodes.length; i++) {
      if (len(sub(nodes[i], p)) < NODE_TOL_MM) return i;
    }
    nodes.push([p[0], p[1], p[2]]);
    return nodes.length - 1;
  };

  // Collect all endpoints so T-junctions split segments accurately.
  const endpoints: V3[] = [];
  for (const seg of segments) {
    endpoints.push(seg.a, seg.b);
  }

  const edges: GraphEdge[] = [];
  for (const seg of segments) {
    const v = sub(seg.b, seg.a);
    const L = len(v);
    if (L < 0.1) continue;
    const cuts = [0, 1];
    for (const q of endpoints) {
      const t = dot(sub(q, seg.a), v) / (L * L);
      if (t > NODE_TOL_MM / L && t < 1 - NODE_TOL_MM / L) {
        const proj: V3 = [seg.a[0] + v[0] * t, seg.a[1] + v[1] * t, seg.a[2] + v[2] * t];
        if (len(sub(q, proj)) < NODE_TOL_MM) cuts.push(t);
      }
    }
    cuts.sort((x, y) => x - y);
    const uniqueCuts: number[] = [cuts[0]];
    for (let i = 1; i < cuts.length; i++) {
      if (cuts[i] - uniqueCuts[uniqueCuts.length - 1] > 0.05 / L) uniqueCuts.push(cuts[i]);
    }
    for (let i = 1; i < uniqueCuts.length; i++) {
      const t0 = uniqueCuts[i - 1];
      const t1 = uniqueCuts[i];
      const p0: V3 = [seg.a[0] + v[0] * t0, seg.a[1] + v[1] * t0, seg.a[2] + v[2] * t0];
      const p1: V3 = [seg.a[0] + v[0] * t1, seg.a[1] + v[1] * t1, seg.a[2] + v[2] * t1];
      const u = getNode(p0);
      const w = getNode(p1);
      if (u !== w) {
        edges.push({
          u,
          v: w,
          segmentId: seg.id,
          sourcePathId: seg.sourcePathId,
          kind: seg.kind,
        });
      }
    }
  }
  return { nodes, edges };
}

/** Finds connected components (islands) among nodes using only active brass edges. */
function findIslands(nodeCount: number, brassEdges: readonly GraphEdge[], excludedSegmentIds?: ReadonlySet<string>): {
  islandOf: Int32Array;
  islandCount: number;
} {
  const adj: number[][] = Array.from({ length: nodeCount }, () => []);
  for (const edge of brassEdges) {
    if (excludedSegmentIds?.has(edge.segmentId)) continue;
    adj[edge.u].push(edge.v);
    adj[edge.v].push(edge.u);
  }
  const islandOf = new Int32Array(nodeCount).fill(-1);
  let count = 0;
  for (let start = 0; start < nodeCount; start++) {
    if (islandOf[start] !== -1) continue;
    const queue = [start];
    islandOf[start] = count;
    let head = 0;
    while (head < queue.length) {
      const curr = queue[head++];
      for (const next of adj[curr]) {
        if (islandOf[next] === -1) {
          islandOf[next] = count;
          queue.push(next);
        }
      }
    }
    count++;
  }
  return { islandOf, islandCount: count };
}

/**
 * Edmonds-Karp min-cut on the brass graph separating source nodes S from sink nodes T.
 * Returns the brass segment IDs whose conversion into lights cuts S from T cleanly.
 */
function findMinCutBrassSegments(
  nodeCount: number,
  brassEdges: readonly GraphEdge[],
  sources: readonly number[],
  sinks: readonly number[],
): string[] {
  const sourceSet = new Set(sources);
  const sinkSet = new Set(sinks);
  for (const s of sourceSet) if (sinkSet.has(s)) return [];
  if (!sourceSet.size || !sinkSet.size) return [];

  const superS = nodeCount;
  const superT = nodeCount + 1;
  const totalNodes = nodeCount + 2;

  type ResidualEdge = { to: number; rev: number; cap: number; segmentId?: string };
  const adj: ResidualEdge[][] = Array.from({ length: totalNodes }, () => []);
  const addFlowEdge = (from: number, to: number, cap: number, segmentId?: string) => {
    const fwd: ResidualEdge = { to, rev: adj[to].length, cap, segmentId };
    const bwd: ResidualEdge = { to: from, rev: adj[from].length, cap: 0 };
    adj[from].push(fwd);
    adj[to].push(bwd);
  };

  for (const s of sourceSet) addFlowEdge(superS, s, 1e6);
  for (const t of sinkSet) addFlowEdge(t, superT, 1e6);
  for (const edge of brassEdges) {
    // Undirected unit-capacity brass edge
    addFlowEdge(edge.u, edge.v, 1, edge.segmentId);
    addFlowEdge(edge.v, edge.u, 1, edge.segmentId);
  }

  // Augment flow via BFS
  for (;;) {
    const parentNode = new Int32Array(totalNodes).fill(-1);
    const parentEdge = new Int32Array(totalNodes).fill(-1);
    const queue = [superS];
    parentNode[superS] = superS;
    let head = 0;
    while (head < queue.length && parentNode[superT] === -1) {
      const curr = queue[head++];
      for (let idx = 0; idx < adj[curr].length; idx++) {
        const edge = adj[curr][idx];
        if (edge.cap > 0 && parentNode[edge.to] === -1) {
          parentNode[edge.to] = curr;
          parentEdge[edge.to] = idx;
          queue.push(edge.to);
        }
      }
    }
    if (parentNode[superT] === -1) break;
    let bottleneck = Infinity;
    for (let v = superT; v !== superS; v = parentNode[v]) {
      bottleneck = Math.min(bottleneck, adj[parentNode[v]][parentEdge[v]].cap);
    }
    for (let v = superT; v !== superS; v = parentNode[v]) {
      const u = parentNode[v];
      const e = adj[u][parentEdge[v]];
      e.cap -= bottleneck;
      adj[v][e.rev].cap += bottleneck;
    }
  }

  // Find nodes reachable from superS in the residual graph
  const reachable = new Uint8Array(totalNodes);
  const queue = [superS];
  reachable[superS] = 1;
  let head = 0;
  while (head < queue.length) {
    const curr = queue[head++];
    for (const edge of adj[curr]) {
      if (edge.cap > 0 && !reachable[edge.to]) {
        reachable[edge.to] = 1;
        queue.push(edge.to);
      }
    }
  }

  // Every original brass edge crossing from reachable -> unreachable belongs to the min-cut.
  const cutIds = new Set<string>();
  for (const edge of brassEdges) {
    if (Boolean(reachable[edge.u]) !== Boolean(reachable[edge.v])) {
      cutIds.add(edge.segmentId);
    }
  }
  return [...cutIds];
}

/** Counts brass edges inside each island. */
function brassEdgesPerIsland(islandCount: number, islandOf: Int32Array, brassEdges: readonly GraphEdge[], excluded?: ReadonlySet<string>): Int32Array {
  const counts = new Int32Array(islandCount);
  for (const edge of brassEdges) {
    if (excluded?.has(edge.segmentId)) continue;
    if (islandOf[edge.u] === islandOf[edge.v]) counts[islandOf[edge.u]]++;
  }
  return counts;
}

/**
 * Evaluates whether turning `cutIds` into lights splits the brass frame into exactly two real brass islands
 * (each with at least one brass wire) with every light bridging them.
 */
function scoreLightCut(
  cutIds: readonly string[],
  nodes: readonly V3[],
  brassEdges: readonly GraphEdge[],
  lightEdges: readonly GraphEdge[],
  segById: ReadonlyMap<string, Segment3D>,
): number {
  if (!cutIds.length || cutIds.length > 16) return Infinity;
  const cutSet = new Set(cutIds);
  const after = findIslands(nodes.length, brassEdges, cutSet);
  if (after.islandCount !== 2) return Infinity;
  const allLightsBridge =
    lightEdges.every(e => after.islandOf[e.u] !== after.islandOf[e.v]) &&
    brassEdges.filter(e => cutSet.has(e.segmentId)).every(e => after.islandOf[e.u] !== after.islandOf[e.v]);
  if (!allLightsBridge) return Infinity;
  const edgeCounts = brassEdgesPerIsland(2, after.islandOf, brassEdges, cutSet);
  // Both islands should be real brass frames (at least 1 brass wire each) so power clips onto brass, not bare stick leads.
  if (edgeCounts[0] === 0 || edgeCounts[1] === 0) return Infinity;
  let nonStickPenalty = 0;
  for (const id of cutIds) {
    const seg = segById.get(id);
    if (!seg) continue;
    const segLen = len(sub(seg.b, seg.a));
    if (!LIGHT_STICK_LENGTHS_MM.some(target => Math.abs(segLen - target) <= 1.5)) nonStickPenalty += 0.25;
  }
  const balancePenalty = Math.abs(edgeCounts[0] - edgeCounts[1]) * 0.02;
  return cutIds.length + nonStickPenalty + balancePenalty;
}

export function analyzeCircuit(segments: readonly Segment3D[]): CircuitAnalysis {
  const polarityBySegmentId = new Map<string, WirePolarity>();
  for (const seg of segments) polarityBySegmentId.set(seg.id, 'brass');

  const lightSegments = segments.filter(s => s.kind === 'light');
  const lightCount = lightSegments.length;
  const resistorCount = lightCount;

  if (!segments.length) {
    return {
      lightCount: 0,
      resistorCount: 0,
      islandCount: 0,
      extraWiresNeeded: 0,
      polarityBySegmentId,
      suggestedSegmentIds: [],
      suggestedPathIds: [],
      summary: 'Draw wire or light sticks to start.',
    };
  }

  const { nodes, edges } = buildWireGraph(segments);
  const brassEdges = edges.filter(e => e.kind === 'wire');
  const lightEdges = edges.filter(e => e.kind === 'light');
  const { islandOf, islandCount } = findIslands(nodes.length, brassEdges);

  if (lightCount === 0) {
    return {
      lightCount: 0,
      resistorCount: 0,
      islandCount,
      extraWiresNeeded: 0,
      polarityBySegmentId,
      suggestedSegmentIds: [],
      suggestedPathIds: [],
      summary: 'No lights yet. Use Light pen to make the frame a circuit.',
    };
  }

  // Check if taking all lights out leaves exactly two brass islands and every light bridges them.
  const allLightsBridge = lightEdges.length > 0 && lightEdges.every(e => islandOf[e.u] !== islandOf[e.v]);
  if (islandCount === 2 && allLightsBridge) {
    // Ground island = the one touching the wood table (lowest min Z), plus = the other.
    const minZByIsland = [Infinity, Infinity];
    for (let i = 0; i < nodes.length; i++) {
      const isl = islandOf[i];
      if (nodes[i][2] < minZByIsland[isl]) minZByIsland[isl] = nodes[i][2];
    }
    const groundIsland = minZByIsland[0] <= minZByIsland[1] ? 0 : 1;
    const plusIsland = 1 - groundIsland;
    for (const edge of brassEdges) {
      const isl = islandOf[edge.u];
      polarityBySegmentId.set(edge.segmentId, isl === plusIsland ? 'pwr' : 'gnd');
    }
    return {
      lightCount,
      resistorCount,
      islandCount: 2,
      extraWiresNeeded: 0,
      polarityBySegmentId,
      suggestedSegmentIds: [],
      suggestedPathIds: [],
      summary: `No extra wire needed (${resistorCount} inline ${resistorCount === 1 ? 'resistor' : 'resistors'} in model).`,
    };
  }

  // Otherwise, choose the ground island (most wood-contact nodes, tie-break largest island).
  const woodCount = new Int32Array(islandCount);
  const sizeCount = new Int32Array(islandCount);
  for (let i = 0; i < nodes.length; i++) {
    const isl = islandOf[i];
    sizeCount[isl]++;
    if (nodes[i][2] <= WOOD_TABLE_Z + 1.0) woodCount[isl]++;
  }
  let groundIsland = 0;
  for (let isl = 1; isl < islandCount; isl++) {
    if (woodCount[isl] > woodCount[groundIsland] || (woodCount[isl] === woodCount[groundIsland] && sizeCount[isl] > sizeCount[groundIsland])) {
      groundIsland = isl;
    }
  }

  // Count how many extra plus wires are required.
  const sameIslandLights = new Set<string>();
  const bridgingNonGroundIslands = new Set<number>();
  for (const edge of lightEdges) {
    const iu = islandOf[edge.u];
    const iv = islandOf[edge.v];
    if (iu === iv) {
      sameIslandLights.add(edge.segmentId);
    } else {
      if (iu !== groundIsland) bridgingNonGroundIslands.add(iu);
      if (iv !== groundIsland) bridgingNonGroundIslands.add(iv);
    }
  }
  // If every light is on the same island, each shorted light needs a plus wire; extra disconnected plus islands need (count - 1) jumpers.
  const extraWiresNeeded = Math.max(
    1,
    sameIslandLights.size + Math.max(0, bridgingNonGroundIslands.size - 1),
  );

  // Compute min-cut brass lines that, if turned into lights, would split the frame into 2 real brass islands with 0 extra wires.
  const segById = new Map(segments.map(s => [s.id, s]));
  let suggestedSegmentIds: string[] = [];
  if (sameIslandLights.size > 0) {
    const baseSources: number[] = [];
    const baseSinks: number[] = [];
    for (const le of lightEdges) {
      const low = nodes[le.u][2] <= nodes[le.v][2] ? le.u : le.v;
      const high = low === le.u ? le.v : le.u;
      baseSources.push(low);
      baseSinks.push(high);
    }

    const adjNodes: number[][] = Array.from({ length: nodes.length }, () => []);
    for (const edge of brassEdges) {
      adjNodes[edge.u].push(edge.v);
      adjNodes[edge.v].push(edge.u);
    }

    const candidateSeeds: [number[], number[]][] = [[baseSources, baseSinks]];
    // Also try expanding sources/sinks by 1-hop brass neighbors or same-height planes so cuts don't isolate a bare single vertex.
    const sameZSources = nodes
      .map((p, idx) => ({ p, idx }))
      .filter(({ p, idx }) => !baseSinks.includes(idx) && baseSources.some(s => Math.abs(p[2] - nodes[s][2]) < 1.0))
      .map(({ idx }) => idx);
    const sameZSinks = nodes
      .map((p, idx) => ({ p, idx }))
      .filter(({ p, idx }) => !baseSources.includes(idx) && baseSinks.some(t => Math.abs(p[2] - nodes[t][2]) < 1.0))
      .map(({ idx }) => idx);
    if (sameZSources.length && sameZSinks.length && sameZSources.every(s => !sameZSinks.includes(s))) {
      candidateSeeds.push([sameZSources, sameZSinks]);
    }
    for (const s of baseSources) {
      for (const nb of adjNodes[s]) {
        if (!baseSinks.includes(nb)) candidateSeeds.push([[...baseSources, nb], baseSinks]);
      }
    }
    for (const t of baseSinks) {
      for (const nb of adjNodes[t]) {
        if (!baseSources.includes(nb)) candidateSeeds.push([baseSources, [...baseSinks, nb]]);
      }
    }

    let bestScore = Infinity;
    for (const [src, snk] of candidateSeeds) {
      const cut = findMinCutBrassSegments(nodes.length, brassEdges, src, snk);
      const score = scoreLightCut(cut, nodes, brassEdges, lightEdges, segById);
      if (score < bestScore) {
        bestScore = score;
        suggestedSegmentIds = cut;
      }
    }
  }

  const suggestedPathIds = [
    ...new Set(
      suggestedSegmentIds
        .map(id => segById.get(id)?.sourcePathId)
        .filter((pid): pid is string => Boolean(pid)),
    ),
  ];

  const wireWord = extraWiresNeeded === 1 ? 'plus wire' : 'plus wires';
  const suggestClause = suggestedSegmentIds.length
    ? ` Turn the ${suggestedSegmentIds.length} marked ${suggestedSegmentIds.length === 1 ? 'wire' : 'wires'} into lights to need none.`
    : '';

  return {
    lightCount,
    resistorCount,
    islandCount,
    extraWiresNeeded,
    polarityBySegmentId,
    suggestedSegmentIds,
    suggestedPathIds,
    summary: `Needs ${extraWiresNeeded} ${wireWord} (${resistorCount} inline ${resistorCount === 1 ? 'resistor' : 'resistors'}).${suggestClause}`,
  };
}
