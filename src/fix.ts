// Auto fix: finds the smallest part moves that remove faults. Moves parts only; the netlist never changes.
// Four stages: make room (push crowded parts apart, no wiring needed for that), greedy (best improvement per mm),
// annealing (bolder random moves when greedy is stuck), give back (undo unneeded moves).
import { build } from './engine/index.ts';
import { rotPt } from './engine/math.ts';
import { dangers } from './checks/danger.ts';
import { effectivePartMeta } from './shelf/headers.ts';
import { hasBodyOverlap, spreadApart } from './spread.ts';
import type { Built, PartMesh, Parts, Spec, V3 } from './types.ts';

const HOLE_PITCH = 2.54, HALF_PITCH = HOLE_PITCH / 2;
const GREEDY_STEPS = [HALF_PITCH, HOLE_PITCH, 2 * HOLE_PITCH, 4 * HOLE_PITCH];
const KINETIC_GREEDY_STEPS = [2 * HOLE_PITCH, 4 * HOLE_PITCH, HOLE_PITCH, HALF_PITCH];
const DIRECTIONS: V3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1]];
const ROOM_BETWEEN_PARTS = [2, 4, 6, 9, 13];     // mm, tried from tight to wide
const SERIOUS = new Set(['short', 'touch', 'overlap', 'open', 'loose']);
const ANNEALING_SHARE = 0.75;         // of the time greedy leaves over
const RESTART_EVERY = 400;            // tries, then annealing goes back to the best layout
const MM_PER_POINT = 40;              // this much movement weighs as much as one small fault

export type FixProgress = { spec: Spec; faultsBefore: number; faultsAfter: number; moved: { id: string; mm: number }[]; tries: number; reason?: string };
type Part = Spec['parts'][number];
type Pose = { pos: V3; rot: V3 };
type Layout = { spec: Spec; built: Built; penalty: number };

const poseOf = (part: Part): Pose => ({ pos: [...part.pos!] as V3, rot: [...(part.rot ?? [0, 0, 0])] as V3 });
const placed = (spec: Spec, id: string, pose: Pose): Spec => ({ ...spec, parts: spec.parts.map(part => (part.id === id ? { ...part, ...pose } : part)) });
const shifted = (pos: V3, by: V3, mm = 1): V3 => [pos[0] + by[0] * mm, pos[1] + by[1] * mm, pos[2] + by[2] * mm];

/** Kinetic mechanical anchors (motor, servo, gate contact posts) whose positions define the moving mechanism. */
function kineticAnchorIds(spec: Spec): Set<string> {
  const out = new Set<string>();
  const k = spec.kinetic as Record<string, unknown> | undefined;
  if (!k || typeof k !== 'object') return out;
  for (const key of ['motorPartId', 'servoHeaderPartId', 'hingeFeedPartId', 'contactPostPartId']) {
    if (typeof k[key] === 'string') out.add(k[key] as string);
  }
  return out;
}

function closeRunsPenalty(built: Built): number {
  let total = 0;
  for (const run of built.closeRuns ?? []) {
    total += 0.12 + run.lengthMm / 25 + (run.overhang ? 0.35 : 0);
  }
  return total;
}

const hasWidenableCloseRun = (built: Built) =>
  (built.closeRuns ?? []).some(run => run.lengthMm >= 5.0 || run.overhang);

/** Dangers weigh most, then serious faults, then other faults, then close plus/ground stretches. */
function penaltyOf(spec: Spec, built: Built): number {
  return (
    built.faults.length +
    10 * built.faults.filter(fault => SERIOUS.has(fault.kind)).length +
    20 * dangers(spec, built).length +
    closeRunsPenalty(built)
  );
}

/** Missing feet or purely electrical motor-drive faults are not cured by moving parts. */
const hasMovableFault = (layout: Layout) =>
  layout.built.faults.some(fault => fault.kind !== 'stand' && fault.kind !== 'power');

/** Distance from point p to the nearest vertex in a net's routed paths (Infinity if empty). */
function minPinDistToNet(p: V3, paths: V3[][]): number {
  let best = Infinity;
  for (const poly of paths) {
    for (const q of poly) {
      const d = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
      if (d < best) best = d;
    }
  }
  return best;
}

/** Parts whose pins on an 'open' net did not get reached by the routed wire (the actual stuck pins). */
function disconnectedPartsOf(spec: Spec, built: Built, partsMeta: Parts, netName: string): string[] {
  const specNet = spec.nets.find(n => n.name === netName);
  const builtNet = built.nets.find(n => n.name === netName);
  if (!specNet || !builtNet || builtNet.paths.length === 0) return [];
  const scored: { id: string; dist: number }[] = [];
  for (const [partId, pinName] of specNet.pins) {
    const part = spec.parts.find(p => p.id === partId);
    const meta = part ? effectivePartMeta(part, partsMeta) : undefined;
    const pinEntry = meta?.pins.find(k => k[0] === pinName);
    if (!part?.pos || !pinEntry) continue;
    const r = rotPt(part.rot ?? [0, 0, 0], pinEntry[1]);
    const worldPin: V3 = [part.pos[0] + r[0], part.pos[1] + r[1], part.pos[2] + r[2]];
    const d = minPinDistToNet(worldPin, builtNet.paths);
    if (d > 0.6) scored.push({ id: partId, dist: d });
  }
  scored.sort((a, b) => b.dist - a.dist);
  return [...new Set(scored.map(s => s.id))];
}

/** Every part named in the fault, or wired to a net named in it. Prioritizes disconnected open pins and parts nearest fault.at first, skipping kinetic anchors when other parts can move. */
function partsBlamed(spec: Spec, built: Built, partsMeta: Parts, faults: Built['faults'], anchors: Set<string>): string[] {
  const wiredTo = (net: string) => spec.nets.find(n => n.name === net)?.pins.map(([id]) => id) ?? [];
  const disconnected = [
    ...new Set(
      faults
        .filter(f => f.kind === 'open')
        .flatMap(f => f.nets.flatMap(n => disconnectedPartsOf(spec, built, partsMeta, n))),
    ),
  ];
  const direct = [...new Set(faults.flatMap(fault => fault.parts))];
  const viaNets = [...new Set(faults.flatMap(fault => fault.nets.flatMap(wiredTo)))];
  const closeDirect = [...new Set((built.closeRuns ?? []).map(r => r.nearPartId).filter((id): id is string => Boolean(id)))];
  const closeViaNets = [
    ...new Set((built.closeRuns ?? []).flatMap(r => [...wiredTo(r.plusNet), ...wiredTo(r.groundNet)])),
  ];
  const all = [...new Set([...disconnected, ...direct, ...viaNets, ...closeDirect, ...closeViaNets])];
  const movable = all.filter(id => !anchors.has(id));
  const pool = movable.length > 0 ? movable : all;

  // Sort non-disconnected parts by proximity to any fault.at (or close-run) coordinate so the actual offender is tried first.
  const faultPts = [
    ...faults.map(f => f.at).filter((p): p is V3 => Boolean(p)),
    ...(faults.length === 0 ? (built.closeRuns ?? []).map(r => r.at) : []),
  ];
  if (faultPts.length === 0) return pool;
  const disSet = new Set(disconnected);
  const partDist = (id: string): number => {
    const pos = spec.parts.find(p => p.id === id)?.pos;
    if (!pos) return Infinity;
    return Math.min(...faultPts.map(fp => Math.hypot(pos[0] - fp[0], pos[1] - fp[1], pos[2] - fp[2])));
  };
  return [...pool].sort((a, b) => {
    const da = disSet.has(a) ? 0 : 1;
    const db = disSet.has(b) ? 0 : 1;
    if (da !== db) return da - db;
    return partDist(a) - partDist(b);
  });
}

/** Seeded, so the same circuit starts with the same moves. */
function randomSource(seed = 7) { return () => (seed = (seed * 48271) % 2147483647) / 2147483647; }

/** Expects a spec with its parts placed. Yields after every try, so the page stays alive and can stop it; the yielded layout is always the best so far. */
const SAFETY_CLOCK_MS = 20_000;
/** Default fixed work cap for the interactive Fix it button so every machine gets the exact same result. */
export const DEFAULT_FIX_MAX_TRIES = 140;

export function* searchFix(
  spec: Spec,
  parts: Parts,
  meshes: Record<string, PartMesh> | undefined,
  _budgetMs = 15_000,
  maxTries = DEFAULT_FIX_MAX_TRIES,
): Generator<FixProgress, FixProgress> {
  void _budgetMs;
  const deadline = performance.now() + SAFETY_CLOCK_MS;
  const home = new Map(spec.parts.map(part => [part.id, poseOf(part)]));
  const anchors = kineticAnchorIds(spec);
  const isKinetic = Boolean(spec.kinetic);
  const pinAnchors = (candidate: Spec): Spec =>
    anchors.size === 0
      ? candidate
      : { ...candidate, parts: candidate.parts.map(p => (anchors.has(p.id) ? { ...p, ...home.get(p.id)! } : p)) };
  let tries = 0, faultsAllowed = Infinity;

  const evaluate = (candidate: Spec): Layout => {
    const built = build(candidate, parts, { meshes, mode: 'full', arrange: false, skipStrengthen: true });
    tries++;
    return { spec: candidate, built, penalty: built.faults.length > faultsAllowed ? Infinity : penaltyOf(candidate, built) };
  };
  const distanceMoved = (part: Part) => { const from = home.get(part.id)!.pos; return Math.hypot(...part.pos!.map((value: number, axis: number) => value - from[axis])); };
  const totalMoved = (layout: Layout) => layout.spec.parts.reduce((sum, part) => sum + distanceMoved(part), 0);

  let best = evaluate(spec);
  const faultsBefore = best.built.faults.length;
  const widenOnly = faultsBefore === 0 && hasWidenableCloseRun(best.built);
  const effectiveMaxTries = widenOnly ? Math.min(maxTries, 36) : maxTries;
  const movingCanHelp = (layout: Layout) =>
    widenOnly ? hasWidenableCloseRun(layout.built) : (hasMovableFault(layout) || dangers(layout.spec, layout.built).length > 0);
  faultsAllowed = faultsBefore;
  const outOfBudget = () => tries >= effectiveMaxTries || performance.now() > deadline;
  // No wire route cures overlapping bodies: start the search from the separated layout, unless that is worse.
  if (hasBodyOverlap(spec, parts, 0.2)) {
    const separated = evaluate(pinAnchors(spreadApart(spec, parts, 2.5)));
    if (separated.penalty < best.penalty) best = separated;
  }
  const explainRemaining = (): string | undefined => {
    if (best.built.faults.length === 0) return undefined;
    if (!movingCanHelp(best)) return best.built.faults[0]?.text ?? 'Remaining fault cannot be fixed by moving parts.';
    if (outOfBudget()) return `Reached search limit after ${tries} tries; remaining: ${best.built.faults[0]?.text ?? `${best.built.faults.length} fault(s)`}`;
    return best.built.faults[0]?.text;
  };
  const progress = (): FixProgress => ({
    spec: best.spec, faultsBefore, faultsAfter: best.built.faults.length, tries,
    moved: best.spec.parts.map(part => ({ id: part.id, mm: distanceMoved(part) })).filter(move => move.mm > 0.01),
    ...(best.built.faults.length > 0 ? { reason: explainRemaining() } : {}),
  });

  function* makeRoom() {
    // Only spread wholesale when there are real faults (or body overlaps), never just to widen a close power stretch.
    if (best.built.faults.length === 0) return;
    if (isKinetic && !hasBodyOverlap(best.spec, parts, 0.2)) return;
    for (const room of ROOM_BETWEEN_PARTS) {
      if (!movingCanHelp(best) || outOfBudget()) return;
      const candidate = evaluate(pinAnchors(spreadApart(spec, parts, room)));
      if (candidate.penalty < best.penalty) best = candidate;
      yield progress();
    }
  }

  function* greedy(step: number) {
    for (let improved = true; improved && movingCanHelp(best);) {
      improved = false;
      let winner: Layout | undefined, winnerGain = 0;
      for (const id of partsBlamed(best.spec, best.built, parts, best.built.faults, anchors)) for (const direction of DIRECTIONS) {
        if (outOfBudget()) return;
        const { pos, rot } = poseOf(best.spec.parts.find(part => part.id === id)!);
        const nextSpec = placed(best.spec, id, { pos: shifted(pos, direction, step), rot });
        if (hasBodyOverlap(nextSpec, parts, 0.1)) continue;
        const candidate = evaluate(nextSpec);
        const gainPerMm = (best.penalty - candidate.penalty) / (1 + distanceMoved(candidate.spec.parts.find(part => part.id === id)!));
        if (gainPerMm > winnerGain) { winner = candidate; winnerGain = gainPerMm; }
        yield progress();
        // On expensive kinetic builds, accept an immediate 0-fault win right away without scanning remaining directions!
        if (isKinetic && candidate.built.faults.length === 0) {
          best = candidate;
          return;
        }
      }
      if (winner) { best = winner; improved = true; }
    }
  }

  function* anneal() {
    if (widenOnly) return;
    const random = randomSource(), pick = <T>(list: T[]): T => list[Math.floor(random() * list.length)];
    const jump = () => Math.round((random() + random() - 1) * 8) * HALF_PITCH;
    const cost = (layout: Layout) => layout.penalty + totalMoved(layout) / MM_PER_POINT;
    const annealStartTries = tries;
    const annealMaxTries = Math.max(0, Math.floor((effectiveMaxTries - annealStartTries) * ANNEALING_SHARE));
    let current = best;
    let skipped = 0;
    const movableAll = current.spec.parts.map(part => part.id).filter(id => !anchors.has(id));
    while (movingCanHelp(best) && tries - annealStartTries < annealMaxTries && skipped < annealMaxTries * 8 + 40 && performance.now() <= deadline) {
      const frac = annealMaxTries > 0 ? Math.min(1, (tries - annealStartTries) / annealMaxTries) : 1;
      const heat = 6 * (1 - frac) + 0.2;
      const blamed = partsBlamed(
        current.spec,
        current.built,
        parts,
        current.built.faults.length ? [pick(current.built.faults)] : [],
        anchors,
      );
      const id = pick(blamed.length ? blamed : (movableAll.length ? movableAll : current.spec.parts.map(part => part.id)));
      const { pos, rot } = poseOf(current.spec.parts.find(part => part.id === id)!), upright = !rot[0] && !rot[1];
      const pose: Pose = upright && random() < 0.15
        ? { pos, rot: [0, 0, (rot[2] % 360) + 90 || 360] }                 // 360, not 0: the engine turns screens by itself at 0
        : { pos: [pos[0] + jump(), pos[1] + jump(), Math.max(home.get(id)!.pos[2], pos[2] + (random() < 0.3 ? jump() : 0))], rot };
      const nextSpec = placed(current.spec, id, pose);
      if (hasBodyOverlap(nextSpec, parts, 0.1)) { skipped++; continue; }
      const candidate = evaluate(nextSpec), worse = cost(candidate) - cost(current);
      if (worse <= 0 || random() < Math.exp(-worse / heat)) current = candidate;
      if (candidate.penalty < best.penalty || (candidate.penalty === best.penalty && totalMoved(candidate) < totalMoved(best))) best = candidate;
      if (tries % RESTART_EVERY === 0) current = best;
      yield progress();
    }
  }

  function* giveBack() {
    for (const { id } of progress().moved.sort((a, b) => b.mm - a.mm)) for (const share of [1, 0.5]) {
      if (tries >= effectiveMaxTries + 6 || performance.now() > deadline) return;
      const { pos, rot } = poseOf(best.spec.parts.find(part => part.id === id)!), from = home.get(id)!.pos;
      const nextSpec = placed(best.spec, id, { pos: shifted(pos, [from[0] - pos[0], from[1] - pos[1], from[2] - pos[2]], share), rot });
      if (hasBodyOverlap(nextSpec, parts, 0.1)) continue;
      const candidate = evaluate(nextSpec);
      yield progress();
      if (candidate.penalty <= best.penalty) { best = candidate; break; }
    }
  }

  yield* makeRoom();
  const steps = isKinetic ? KINETIC_GREEDY_STEPS : [...GREEDY_STEPS, ...GREEDY_STEPS];
  for (const step of steps) yield* greedy(step);
  yield* anneal();
  yield* giveBack();
  return progress();
}
