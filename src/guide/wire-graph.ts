// Turns the drawn lines of one net into runs, each of which one wire can follow. Metal drawn twice in the same place counts once.
import { dot, sub } from '../checks/beams.ts';
import type { V3 } from '../types.ts';
import { centrelineRadius, cornerOffset, STRAIGHT_WITHIN_DEGREES, tangentLength, turnAngle } from './bends.ts';
import { distanceBetween, plus, times } from './vector.ts';

/** The engine calls two wires joined when they come this close (isNetConnected). */
export const SAME_SPOT_MM = 0.08;
const SHARPEST_BEND_DEGREES = 138;
/** A wire that passes a joint may bend there by up to this. */
const SHARPEST_BEND_AT_JOINT_DEGREES = 90.5;

export type Edge = [number, number];
export type Graph = { points: V3[]; edges: Edge[]; edgesAt: number[][] };
/** Point numbers from one end to the other. */
export type Run = number[];
export type Runs = { points: V3[]; runs: Run[] };

export const otherEnd = (edge: Edge, point: number) => (edge[0] === point ? edge[1] : edge[0]);

/** Where the middle parts of two lines cross, if they do. */
function crossing(a: V3, b: V3, c: V3, d: V3): V3 | undefined {
  const u = sub(b, a), v = sub(d, c), w = sub(a, c), uu = dot(u, u), uv = dot(u, v), vv = dot(v, v), below = uu * vv - uv * uv;
  if (below < 1e-9 * uu * vv) return undefined;                                                     // parallel
  const s = (uv * dot(v, w) - vv * dot(u, w)) / below, t = (uu * dot(v, w) - uv * dot(u, w)) / below;
  if (s <= 0 || s >= 1 || t <= 0 || t >= 1) return undefined;
  const onFirst = plus(a, times(u, s));
  return distanceBetween(onFirst, plus(c, times(v, t))) < SAME_SPOT_MM ? onFirst : undefined;
}

export function buildGraph(paths: V3[][]): Graph {
  const points: V3[] = [];
  const numberOf = (point: V3) => { const known = points.findIndex(other => distanceBetween(other, point) < SAME_SPOT_MM); return known >= 0 ? known : points.push([...point]) - 1; };
  const lines = paths.flatMap(path => path.slice(1).map((point, index): Edge => [numberOf(path[index]), numberOf(point)])).filter(([from, to]) => from !== to);
  lines.forEach(([a, b], index) => { for (const [c, d] of lines.slice(index + 1)) { const spot = crossing(points[a], points[b], points[c], points[d]); if (spot) numberOf(spot); } });

  const edges = new Map<string, Edge>();
  for (const [from, to] of lines) {
    const start = points[from], along = sub(points[to], start), squared = dot(along, along);
    const onLine = points.map((point, number) => ({ number, share: dot(sub(point, start), along) / squared, point }))
      .filter(({ number, share, point }) => number === from || number === to || (share > 0 && share < 1 && distanceBetween(point, plus(start, times(along, share))) < SAME_SPOT_MM))
      .sort((a, b) => a.share - b.share);
    onLine.slice(1).forEach(({ number }, index) => { const edge: Edge = [onLine[index].number, number]; edges.set([...edge].sort((a, b) => a - b).join(), edge); });
  }
  const list = [...edges.values()], edgesAt: number[][] = points.map(() => []);
  list.forEach((edge, index) => edge.forEach(point => edgesAt[point].push(index)));
  return { points, edges: list, edgesAt };
}

/** At every point straight wires pass straight through (including 4-way cross-joints like a vertical post crossing a horizontal spine); other side wires end there and are soldered on. */
function choosePassingWires(
  { points, edges, edgesAt }: Graph,
  diameter: number,
  bendableVertices: ReadonlySet<number> = new Set(),
  pinVertices: ReadonlySet<number> = new Set(),
  bendRadius?: number,
  flexible = false,
): Map<number, Edge[]> {
  const radius = bendRadius ?? centrelineRadius(diameter);
  const turnBetween = (point: number, a: number, b: number) => turnAngle(points[otherEnd(edges[a], point)], points[point], points[otherEnd(edges[b], point)]);
  const straightLength = (point: number, edge: number, seen = new Set<number>()): number => {
    if (seen.has(edge)) return 0;
    seen.add(edge);
    const next = otherEnd(edges[edge], point), onward = edgesAt[next].find(other => other !== edge && turnBetween(next, edge, other) < STRAIGHT_WITHIN_DEGREES);
    return distanceBetween(points[point], points[next]) + (onward === undefined ? 0 : straightLength(next, onward, seen));
  };
  const endsAtBendable = (point: number, edge: number): boolean => {
    const seen = new Set<number>([point]);
    let prev = point, curr = otherEnd(edges[edge], point);
    while (edgesAt[curr].length === 2 && !bendableVertices.has(curr) && !seen.has(curr)) {
      seen.add(curr);
      const nextEdge = edgesAt[curr].find(e => otherEnd(edges[e], curr) !== prev);
      if (nextEdge === undefined) break;
      prev = curr;
      curr = otherEnd(edges[nextEdge], curr);
    }
    return bendableVertices.has(curr);
  };
  const passing = new Map<number, Edge[]>();
  edgesAt.forEach((here, point) => {
    const hasSolderSpot = here.length > 2 || pinVertices.has(point);
    const limit = flexible ? 170 : hasSolderSpot ? SHARPEST_BEND_AT_JOINT_DEGREES : SHARPEST_BEND_DEGREES;
    const lengths = new Map(here.map(edge => [edge, straightLength(point, edge)]));
    const bendableBranch = new Map(here.map(edge => [edge, endsAtBendable(point, edge)]));
    const pairs = here.flatMap((a, index) => here.slice(index + 1).map(b => ({ pair: [a, b] as Edge, turn: turnBetween(point, a, b), length: lengths.get(a)! + lengths.get(b)! })))
      .filter(({ turn }) => turn <= limit && (flexible || !hasSolderSpot || cornerOffset(turn, radius) < diameter));   // else a wire soldered at the corner would not touch it
    const straight = pairs.filter(({ turn }) => turn < STRAIGHT_WITHIN_DEGREES).sort((a, b) => b.length - a.length);
    const rigidOrphans = ([a, b]: Edge) => here.filter(edge => edge !== a && edge !== b && lengths.get(edge)! < 10.0 && !bendableBranch.get(edge)).length;
    const minArmOk = ([a, b]: Edge) =>
      distanceBetween(points[point], points[otherEnd(edges[a], point)]) >= 3.4 &&
      distanceBetween(points[point], points[otherEnd(edges[b], point)]) >= 3.4;

    if (straight.length) {
      // Never break a straight spine or rigid straight run; only yield when one side of the straight pair
      // is a bendable component leg AND going straight would strand a < 10 mm rigid chip stub.
      const topStraight = straight[0];
      const topHasBendable = bendableBranch.get(topStraight.pair[0]) || bendableBranch.get(topStraight.pair[1]);
      const rescue = topHasBendable && rigidOrphans(topStraight.pair) > 0
        ? pairs.filter(c => rigidOrphans(c.pair) < rigidOrphans(topStraight.pair) && minArmOk(c.pair)).sort((a, b) => b.length - a.length)[0]
        : undefined;
      if (rescue) { passing.set(point, [rescue.pair]); return; }

      const chosen: Edge[] = [];
      const usedHere = new Set<number>();
      for (const cand of straight) {
        if (usedHere.has(cand.pair[0]) || usedHere.has(cand.pair[1])) continue;
        chosen.push(cand.pair);
        usedHere.add(cand.pair[0]);
        usedHere.add(cand.pair[1]);
      }
      const leftover = here.filter(edge => !usedHere.has(edge));
      if (leftover.length === 2) {
        const turn = turnBetween(point, leftover[0], leftover[1]);
        if (turn <= 45 && cornerOffset(turn, radius) < diameter) {
          chosen.push([leftover[0], leftover[1]]);
        }
      }
      if (chosen.length) passing.set(point, chosen);
      return;
    }
    // At a non-straight T-junction, avoid stranding a < 10 mm rigid stub (a bendable branch can be absorbed by that part's own leg).
    const anyOrphans = ([a, b]: Edge) => here.filter(edge => edge !== a && edge !== b && lengths.get(edge)! < 10.0).length;
    const best = pairs.sort((a, b) =>
      (rigidOrphans(a.pair) - rigidOrphans(b.pair)) ||
      (minArmOk(a.pair) !== minArmOk(b.pair) ? Number(minArmOk(b.pair)) - Number(minArmOk(a.pair)) : 0) ||
      (anyOrphans(a.pair) - anyOrphans(b.pair)) ||
      (b.length - a.length),
    )[0];
    if (best) passing.set(point, [best.pair]);
  });
  return passing;
}

function followWires({ points, edges, edgesAt }: Graph, passing: Map<number, Edge[]>): Run[] {
  const used = new Set<number>(), runs: Run[] = [];
  const pairOf = (point: number, edge: number) => passing.get(point)?.find(pair => pair.includes(edge));
  const passes = (point: number, edge: number) => !!pairOf(point, edge);
  const follow = (start: number, first: number) => {
    const run = [start];
    for (let edge: number | undefined = first; edge !== undefined && !used.has(edge);) {
      used.add(edge);
      const here: number = otherEnd(edges[edge], run.at(-1)!), pair = pairOf(here, edge);
      run.push(here);
      edge = pair ? pair.find(other => other !== edge) : undefined;
    }
    runs.push(run);
  };
  points.forEach((_, point) => { for (const edge of edgesAt[point]) if (!used.has(edge) && !passes(point, edge)) follow(point, edge); });
  // what is left are closed rings: start them on a straight stretch where another wire is soldered on anyway, else at a corner
  const isStraight = (point: number) => {
    const first = passing.get(point)?.[0];
    return !!first && turnAngle(points[otherEnd(edges[first[0]], point)], points[point], points[otherEnd(edges[first[1]], point)]) < STRAIGHT_WITHIN_DEGREES;
  };
  const starts = [...points.keys()].sort((a, b) => Number(isStraight(b)) - Number(isStraight(a)));
  for (const point of starts) {
    for (const pair of passing.get(point) ?? []) {
      const left = pair.find(edge => !used.has(edge));
      if (left !== undefined) follow(point, left);
    }
  }
  return runs;
}

/** Positions in the run where the wire really turns, with both ends. */
export function cornersOf(points: V3[], run: Run): number[] {
  return run.flatMap((point, index) => {
    if (index === 0 || index === run.length - 1) return [index];
    const a = points[run[index - 1]], b = points[point], c = points[run[index + 1]];
    const ang = turnAngle(a, b, c);
    if (ang < STRAIGHT_WITHIN_DEGREES) return [];
    // Treat sub-2-deg micro-kinks with < 0.04 mm lateral deviation (e.g. a 0.3 mm tap on a 60 mm ramp) as straight wire.
    if (ang < 2.0 && Math.min(distanceBetween(a, b), distanceBetween(b, c)) * Math.sin((ang * Math.PI) / 180) < 0.04) {
      return [];
    }
    return [index];
  });
}

/** Two bends too close together cannot both be made: the wire ends at the second corner and a new one starts there. */
function cutWhereBendsDoNotFit(points: V3[], run: Run, radius: number): Run[] {
  const corners = cornersOf(points, run);
  const tangent = (corner: number) => (corner === 0 || corner === corners.length - 1 ? 0 : tangentLength(turnAngle(points[run[corners[corner - 1]]], points[run[corners[corner]]], points[run[corners[corner + 1]]]), radius));
  const cuts: number[] = [];
  let tangentBefore = 0;
  for (let corner = 1; corner < corners.length; corner++) {
    const length = distanceBetween(points[run[corners[corner - 1]]], points[run[corners[corner]]]);
    if (tangentBefore > length) { cuts.push(corners[corner - 1]); tangentBefore = 0; }
    if (tangentBefore + tangent(corner) <= length) tangentBefore = tangent(corner);
    else { cuts.push(corners[corner]); tangentBefore = 0; }
  }
  const edges = [0, ...new Set(cuts.filter(cut => cut > 0 && cut < run.length - 1)), run.length - 1].sort((a, b) => a - b);
  return edges.slice(1).map((end, index) => run.slice(edges[index], end + 1));
}

export function runsOfGraph(
  graph: Graph,
  diameter: number,
  bendableVertices?: ReadonlySet<number>,
  pinVertices?: ReadonlySet<number>,
  bendRadius?: number,
  flexible = false,
): Runs {
  if (!graph.edges.length) return { points: graph.points, runs: [] };
  const passing = choosePassingWires(graph, diameter, bendableVertices, pinVertices, bendRadius, flexible);
  const followed = followWires(graph, passing);
  if (flexible) return { points: graph.points, runs: followed };
  const r = bendRadius ?? centrelineRadius(diameter);
  return { points: graph.points, runs: followed.flatMap(run => cutWhereBendsDoNotFit(graph.points, run, r)) };
}

export function wireRuns(paths: V3[][], diameter: number): Runs {
  return runsOfGraph(buildGraph(paths), diameter);
}
