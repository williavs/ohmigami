// Layout composer: arranges parts so wires are short, aligned, balanced, and free of loops around chips.
// Searches with build() in 'fast' mode and verifies candidates in 'full' mode with real meshes.
import { dangers } from './checks/danger.ts';
import { weakParts } from './checks/strength.ts';
import { build, getPreRoundPaths } from './engine/index.ts';
import { placedBox3, rotPt } from './engine/math.ts';
import { countRawBends, pathsLengthMm } from './engine/round.ts';
import type { Built, PartMesh, Parts, RouterStyle, Spec, V3 } from './types.ts';

const PITCH_MM = 2.54;
const BODY_GAP_MM = 2.0;
const LINE_TOL_MM = 1.3;
const SHARED_LINE_TOL_MM = 0.5;
const CHIP_MIN_PINS = 4;
const CHIP_BAND_MM = 6.0;
const FULL_TURN: V3 = [0, 0, 360];

const WEIGHT = {
  fault: 2000,
  wireMm: 1.0,
  bend: 7.0,
  wireLevel: 6.0,
  bodyLine: 8.0,
  sharedLine: 2.5,
  chipLoop: 28.0,
  detourMm: 0.4,
  widthMm: 0.5,
  depthMm: 2.0,
  balanceMm: 1.5,
};

export type Pose = { id: string; pos: V3; rot: V3 };

export type LayoutMetrics = {
  cost: number;
  wireMm: number;
  bends: number;
  faults: number;
  dangers: number;
  weak: number;
};

export type ComposeOptions = {
  style?: RouterStyle;
  milliseconds?: number;
  seeds?: number[];
  meshes?: Record<string, PartMesh>;
};

export type ComposeResult = {
  spec: Spec;
  built: Built;
  before: LayoutMetrics;
  after: LayoutMetrics;
  accepted: boolean;
};

type BodyBox = { low: V3; high: V3; middle: V3; area: number };

function bodyBoxOf(part: { type: string; pos: V3; rot: V3 }, parts: Parts): BodyBox {
  const box = placedBox3(part.pos, part.rot, parts[part.type].box);
  const low: V3 = [box[0], box[2], box[4]];
  const high: V3 = [box[1], box[3], box[5]];
  const middle: V3 = [(box[0] + box[1]) * 0.5, (box[2] + box[3]) * 0.5, (box[4] + box[5]) * 0.5];
  return { low, high, middle, area: (box[1] - box[0]) * (box[3] - box[2]) };
}

function bodiesCollide(a: BodyBox, b: BodyBox): boolean {
  return (
    a.low[0] < b.high[0] + BODY_GAP_MM && b.low[0] < a.high[0] + BODY_GAP_MM &&
    a.low[1] < b.high[1] + BODY_GAP_MM && b.low[1] < a.high[1] + BODY_GAP_MM &&
    a.low[2] < b.high[2] + 0.5 && b.low[2] < a.high[2] + 0.5
  );
}

function distinctLines(values: number[], tolMm: number): number {
  const buckets = new Set<number>();
  for (const val of values) buckets.add(Math.round(val / tolMm));
  return buckets.size;
}

function specWithPoses(base: Spec, poses: Pose[]): Spec {
  const byId = new Map(poses.map(pose => [pose.id, pose]));
  return {
    ...base,
    config: { ...base.config, placed: true },
    parts: base.parts.map(part => {
      const pose = byId.get(part.id);
      if (!pose) return part;
      const rot: V3 = pose.rot.some(v => v !== 0) ? [pose.rot[0], pose.rot[1], pose.rot[2]] : [...FULL_TURN];
      return { ...part, pos: [pose.pos[0], pose.pos[1], pose.pos[2]] as V3, rot };
    }),
  };
}

function measureWireStats(built: Built): { wireMm: number; bends: number; rawAll: V3[][] } {
  const rawMap = getPreRoundPaths(built);
  let wireMm = 0;
  let bends = 0;
  const rawAll: V3[][] = [];
  for (const net of built.nets) {
    wireMm += pathsLengthMm(net.paths);
    const raw = net.rawPaths ?? rawMap?.get(net.name) ?? net.paths;
    bends += countRawBends(raw);
    for (const poly of raw) rawAll.push(poly);
  }
  return { wireMm, bends, rawAll };
}

/** Count how many routed wires wrap around three or more sides of a multi-pin chip/board. */
function countChipLoops(built: Built, parts: Parts, rawPolys: V3[][]): { loops: number; detourMm: number } {
  const chips: [number, number, number, number][] = [];
  for (const p of built.parts) {
    const meta = parts[p.type];
    if (!meta || meta.pins.length < CHIP_MIN_PINS) continue;
    chips.push([p.box[0], p.box[1], p.box[2], p.box[3]]);
  }

  let loops = 0;
  let detourMm = 0;
  for (const poly of rawPolys) {
    if (poly.length < 2) continue;
    const start = poly[0];
    const end = poly[poly.length - 1];
    // Skip closed rings (frame loop)
    if (Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2]) < 0.1) continue;

    const manhattan = Math.abs(end[0] - start[0]) + Math.abs(end[1] - start[1]) + Math.abs(end[2] - start[2]);
    let polyLen = 0;
    for (let i = 1; i < poly.length; i++) {
      polyLen += Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1], poly[i][2] - poly[i - 1][2]);
    }
    if (polyLen > manhattan + 6.0) detourMm += polyLen - manhattan - 6.0;

    if (poly.length < 4 || chips.length === 0) continue;
    for (const [x0, x1, y0, y1] of chips) {
      let mask = 0;
      for (let i = 1; i < poly.length; i++) {
        const mx = (poly[i - 1][0] + poly[i][0]) * 0.5;
        const my = (poly[i - 1][1] + poly[i][1]) * 0.5;
        if (mx < x0 - CHIP_BAND_MM || mx > x1 + CHIP_BAND_MM || my < y0 - CHIP_BAND_MM || my > y1 + CHIP_BAND_MM) continue;
        if (mx < x0) mask |= 1;
        else if (mx > x1) mask |= 2;
        if (my < y0) mask |= 4;
        else if (my > y1) mask |= 8;
      }
      const sides = ((mask & 1) ? 1 : 0) + ((mask & 2) ? 1 : 0) + ((mask & 4) ? 1 : 0) + ((mask & 8) ? 1 : 0);
      if (sides >= 3) loops++;
    }
  }
  return { loops, detourMm };
}

/** Score a routed layout: lower is calmer, shorter, better aligned, and freer of chip loops. */
export function scoreLayout(spec: Spec, parts: Parts, built: Built): { cost: number; wireMm: number; bends: number } {
  const bodies = built.parts.filter(p => parts[p.type]).map(p => bodyBoxOf(p, parts));
  const { wireMm, bends, rawAll } = measureWireStats(built);

  const levels = new Set<number>();
  const sharedXs: number[] = [];
  const sharedYs: number[] = [];

  for (const p of built.parts) {
    const meta = parts[p.type];
    if (!meta) continue;
    for (const [, localPt] of meta.pins) {
      const w = rotPt(p.rot, localPt);
      sharedXs.push(p.pos[0] + w[0]);
      sharedYs.push(p.pos[1] + w[1]);
    }
  }

  for (const poly of rawAll) {
    for (let i = 1; i < poly.length; i++) {
      const a = poly[i - 1], b = poly[i];
      if (Math.abs(a[2] - b[2]) < 0.05) {
        levels.add(Math.round(a[2]));
        const dx = Math.abs(b[0] - a[0]);
        const dy = Math.abs(b[1] - a[1]);
        if (dx > 0.5 && dy < 0.05) sharedYs.push(a[1]);
        else if (dy > 0.5 && dx < 0.05) sharedXs.push(a[0]);
      }
    }
  }

  const { loops, detourMm } = countChipLoops(built, parts, rawAll);

  const minX = Math.min(...bodies.map(b => b.low[0]));
  const maxX = Math.max(...bodies.map(b => b.high[0]));
  const minY = Math.min(...bodies.map(b => b.low[1]));
  const maxY = Math.max(...bodies.map(b => b.high[1]));
  const largest = bodies.reduce((a, b) => (b.area > a.area ? b : a));
  const centreX = (minX + maxX) * 0.5;

  const cost =
    WEIGHT.fault * built.faults.length +
    WEIGHT.wireMm * wireMm +
    WEIGHT.bend * bends +
    WEIGHT.wireLevel * levels.size +
    WEIGHT.bodyLine * (distinctLines(bodies.map(b => b.middle[0]), LINE_TOL_MM) + 2 * distinctLines(bodies.map(b => b.middle[1]), LINE_TOL_MM)) +
    WEIGHT.sharedLine * (distinctLines(sharedXs, SHARED_LINE_TOL_MM) + distinctLines(sharedYs, SHARED_LINE_TOL_MM)) +
    WEIGHT.chipLoop * loops +
    WEIGHT.detourMm * detourMm +
    WEIGHT.widthMm * (maxX - minX) +
    WEIGHT.depthMm * (maxY - minY) +
    WEIGHT.balanceMm * Math.abs(largest.middle[0] - centreX);

  return { cost, wireMm, bends };
}

function fullMetricsOf(spec: Spec, parts: Parts, built: Built): LayoutMetrics {
  const { cost, wireMm, bends } = scoreLayout(spec, parts, built);
  return {
    cost,
    wireMm,
    bends,
    faults: built.faults.length,
    dangers: dangers(spec, built).length,
    weak: weakParts(spec, parts, built).length,
  };
}

/** Place an unplaced spec once with the engine's initial arrangement. */
export function initialPlacedSpec(spec: Spec, parts: Parts, meshes?: Record<string, PartMesh>, style: RouterStyle = 'minimal'): Spec {
  if (spec.config?.placed) return structuredClone(spec);
  const arranged = build(spec, parts, { meshes, mode: 'full', arrange: true, style });
  const poses: Pose[] = arranged.parts.map(p => ({ id: p.id, pos: [...p.pos] as V3, rot: [...p.rot] as V3 }));
  return specWithPoses(spec, poses);
}

/**
 * Search for a calmer, shorter, better-aligned layout using simulated annealing on build(mode: 'fast'),
 * then accept only a candidate verified in build(mode: 'full', meshes) with 0 faults, 0 dangers,
 * no new weak parts, and wire length / bends no worse than before.
 */
export function composeLayout(spec: Spec, parts: Parts, opts: ComposeOptions = {}): ComposeResult {
  const style: RouterStyle = opts.style ?? 'minimal';
  const milliseconds = opts.milliseconds ?? 12_000;
  const seeds = opts.seeds ?? [3, 11, 29, 71];
  const meshes = opts.meshes;

  const baseSpec = initialPlacedSpec(spec, parts, meshes, style);
  const beforeBuilt = build(baseSpec, parts, { meshes, mode: 'full', arrange: false, style });
  const before = fullMetricsOf(baseSpec, parts, beforeBuilt);

  const partTypes = new Map(baseSpec.parts.map(p => [p.id, p.type]));
  const startPoses: Pose[] = beforeBuilt.parts.map(p => ({
    id: p.id,
    pos: [p.pos[0], p.pos[1], p.pos[2]],
    rot: [p.rot[0], p.rot[1], p.rot[2]],
  }));

  const isFlat = (rot: V3) => Math.abs(rot[0]) < 1e-3 && Math.abs(rot[1]) < 1e-3;

  const pinWorldXY = (pose: Pose): [number, number][] => {
    const meta = parts[partTypes.get(pose.id)!];
    if (!meta) return [[pose.pos[0], pose.pos[1]]];
    return meta.pins.map(([, pt]) => {
      const w = rotPt(pose.rot, pt);
      return [pose.pos[0] + w[0], pose.pos[1] + w[1]];
    });
  };

  const fastCost = (poses: Pose[]): number => {
    const bodies = poses.map(p => bodyBoxOf({ type: partTypes.get(p.id)!, pos: p.pos, rot: p.rot }, parts));
    for (let i = 0; i < bodies.length; i++) {
      for (let j = 0; j < i; j++) {
        if (bodiesCollide(bodies[i], bodies[j])) return Infinity;
      }
    }
    const candSpec = specWithPoses(baseSpec, poses);
    const built = build(candSpec, parts, { mode: 'fast', arrange: false, style });
    const { cost, wireMm, bends } = scoreLayout(candSpec, parts, built);
    // Steer search away from layouts longer or more bent than the starting sculpture.
    const lengthOver = Math.max(0, wireMm - before.wireMm);
    const bendsOver = Math.max(0, bends - before.bends);
    return cost + lengthOver * 4.0 + bendsOver * 25.0;
  };

  // Keep a small pool of top distinct candidates discovered across annealing chains for full-mode verification.
  const shortlist: { key: string; poses: Pose[]; fastScore: number }[] = [];
  const remember = (poses: Pose[], fastScore: number): void => {
    if (!Number.isFinite(fastScore)) return;
    const key = poses.map(p => `${p.pos[0].toFixed(1)},${p.pos[1].toFixed(1)},${p.rot[2].toFixed(0)}`).join('|');
    if (shortlist.some(item => item.key === key)) return;
    shortlist.push({ key, poses: poses.map(p => ({ id: p.id, pos: [...p.pos] as V3, rot: [...p.rot] as V3 })), fastScore });
    shortlist.sort((a, b) => a.fastScore - b.fastScore);
    if (shortlist.length > 14) shortlist.length = 14;
  };

  const snap = (value: number) => Math.round(value / PITCH_MM) * PITCH_MM;
  const perRunMs = Math.max(200, milliseconds / seeds.length);

  for (const initialSeed of seeds) {
    let seed = initialSeed;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const jump = (reach: number) => Math.round((random() * 2 - 1) * reach) * PITCH_MM;

    // Seed 0 starts from exact baseline; later seeds start snapped to 2.54 mm pitch if collision-free.
    const first: Pose[] = initialSeed === seeds[0]
      ? startPoses.map(p => ({ id: p.id, pos: [...p.pos] as V3, rot: [...p.rot] as V3 }))
      : startPoses.map(p => ({ id: p.id, pos: [snap(p.pos[0]), snap(p.pos[1]), p.pos[2]], rot: [...p.rot] as V3 }));

    let curPoses = first;
    let curCost = fastCost(curPoses);
    if (!Number.isFinite(curCost)) {
      curPoses = startPoses.map(p => ({ id: p.id, pos: [...p.pos] as V3, rot: [...p.rot] as V3 }));
      curCost = fastCost(curPoses);
    }
    let bestPoses = curPoses;
    let bestCost = curCost;
    remember(bestPoses, bestCost);

    const began = performance.now();
    for (let share = 0; share < 1; share = (performance.now() - began) / perRunMs) {
      const heat = 55 * (1 - share) ** 2 + 0.5;
      const poses = curPoses.map(p => ({ id: p.id, pos: [...p.pos] as V3, rot: [...p.rot] as V3 }));
      const chosen = poses[Math.floor(random() * poses.length)];
      const move = random();
      const reach = 1 + 8 * (1 - share);

      if (move < 0.22 && poses.length > 1) {
        const sameZ = poses.filter(p => p !== chosen && Math.abs(p.pos[2] - chosen.pos[2]) < 1.0);
        const other = sameZ.length > 0 ? sameZ[Math.floor(random() * sameZ.length)] : poses[Math.floor(random() * poses.length)];
        const tmpX = chosen.pos[0], tmpY = chosen.pos[1];
        chosen.pos = [other.pos[0], other.pos[1], chosen.pos[2]];
        other.pos = [tmpX, tmpY, other.pos[2]];
      } else if (move < 0.42 && isFlat(chosen.rot)) {
        const nextZ = ((chosen.rot[2] % 360) + 90 * (1 + Math.floor(random() * 3))) % 360;
        chosen.rot = [0, 0, nextZ === 0 ? 360 : nextZ];
      } else if (move < 0.65 && poses.length > 1) {
        // Align either body centre or a pin leg onto another part's X/Y line so legs and wires share lines.
        const other = poses[Math.floor(random() * poses.length)];
        const axis = random() < 0.65 ? 1 : 0;
        if (random() < 0.5) {
          const myPins = pinWorldXY(chosen);
          const otherPins = pinWorldXY(other);
          const shift = otherPins[Math.floor(random() * otherPins.length)][axis] - myPins[Math.floor(random() * myPins.length)][axis];
          chosen.pos[axis] += shift;
        } else {
          const myBox = bodyBoxOf({ type: partTypes.get(chosen.id)!, pos: chosen.pos, rot: chosen.rot }, parts);
          const otherBox = bodyBoxOf({ type: partTypes.get(other.id)!, pos: other.pos, rot: other.rot }, parts);
          chosen.pos[axis] += otherBox.middle[axis] - myBox.middle[axis];
        }
      } else {
        chosen.pos = [chosen.pos[0] + jump(reach), chosen.pos[1] + jump(reach), chosen.pos[2]];
      }

      const candCost = fastCost(poses);
      if (candCost <= curCost || (Number.isFinite(candCost) && random() < Math.exp((curCost - candCost) / heat))) {
        curPoses = poses;
        curCost = candCost;
      }
      if (candCost < bestCost) {
        bestPoses = poses;
        bestCost = candCost;
        remember(bestPoses, bestCost);
      }
    }
  }

  // Verify shortlisted candidates in 'full' mode with real meshes.
  // Never accept any fault, danger, new weak part, longer wire, or extra bend.
  let bestSpec = baseSpec;
  let bestBuilt = beforeBuilt;
  let bestAfter = before;
  let accepted = false;

  for (const item of shortlist) {
    const candSpec = specWithPoses(baseSpec, item.poses);
    const candBuilt = build(candSpec, parts, { meshes, mode: 'full', arrange: false, style });
    const cand = fullMetricsOf(candSpec, parts, candBuilt);
    if (cand.faults > 0 || cand.dangers > 0) continue;
    if (cand.weak > before.weak) continue;
    if (cand.wireMm > before.wireMm + 0.01 || cand.bends > before.bends) continue;
    const improves = !accepted
      ? cand.cost < before.cost || cand.weak < before.weak || cand.wireMm < before.wireMm - 0.5
      : cand.weak < bestAfter.weak || (cand.weak === bestAfter.weak && cand.cost < bestAfter.cost);
    if (improves) {
      bestSpec = candSpec;
      bestBuilt = candBuilt;
      bestAfter = cand;
      accepted = true;
    }
  }

  return { spec: bestSpec, built: bestBuilt, before, after: bestAfter, accepted };
}
