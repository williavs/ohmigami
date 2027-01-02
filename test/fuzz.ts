// nice -n 10 node test/fuzz.ts [part/total]
// Seeded engine fuzzer: 1,000 cases across random circuits, positions, turns, styles, wire thicknesses,
// overlapping parts, far-apart parts, fast and full modes.
import assert from 'node:assert/strict';
import { allCircuitFiles, circuitPath } from './circuits.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from '../src/engine/index.ts';
import { dist3, placedBox3, rotPt } from '../src/engine/math.ts';
import { generate } from '../src/generate/index.ts';
import { buildCatalog, decodePartMesh } from '../src/parts-library.ts';
import type { Built, PartMesh, RouterStyle, Spec, SpecNet, SpecPart, V3 } from '../src/types.ts';

const TOTAL_CASES = 1000;
const FULL_TARGET_MS = 4000;
const FULL_WALL_FAIL_MS = FULL_TARGET_MS * 3; // 12000 ms (3x calm-machine target)
const STATIC_MAX_POPS = 2_600_000;            // strictly below engine static cap (2.8M) so hitting cap fails
const KINETIC_MAX_POPS = 3_500_000;           // strictly below engine kinetic cap (3.6M) so hitting cap fails

const own = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
const lib = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
const catalog = buildCatalog(own, lib);
const ownTypes = Object.keys(own);
const libTypes = Object.keys(lib);
const allTypes = [...ownTypes, ...libTypes].filter(t => catalog.metas[t]?.pins.length >= 2);
const readySpecs: Spec[] = allCircuitFiles().map(f => JSON.parse(fs.readFileSync(circuitPath(f.replace('.json', '')), 'utf8')) as Spec);

const meshCache: Record<string, PartMesh> = {};
function meshesFor(spec: Spec): Record<string, PartMesh> {
  const out: Record<string, PartMesh> = {};
  for (const part of spec.parts) {
    if (!meshCache[part.type]) {
      const entry = catalog.byId[part.type];
      if (!entry) continue;
      const bytes = fs.readFileSync(path.join('public', entry.meshUrl));
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      meshCache[part.type] = decodePartMesh(buffer, entry.meta);
    }
    if (meshCache[part.type]) out[part.type] = meshCache[part.type];
  }
  return out;
}

function makeRng(seed: number) {
  let state = (seed * 2654435761) >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

function checkFiniteBuilt(built: Built, label: string): void {
  assert(Number.isFinite(built.ms), `${label}: ms not finite`);
  for (const part of built.parts) {
    for (const v of part.pos) assert(Number.isFinite(v), `${label}: part ${part.id} pos NaN`);
    for (const v of part.rot) assert(Number.isFinite(v), `${label}: part ${part.id} rot NaN`);
    for (const v of part.box) assert(Number.isFinite(v), `${label}: part ${part.id} box NaN`);
  }
  for (const [k, h] of Object.entries(built.heights)) {
    assert(Number.isFinite(h), `${label}: height ${k} NaN`);
  }
  for (const net of built.nets) {
    assert(Number.isFinite(net.dia), `${label}: net ${net.name} dia NaN`);
    for (const path of net.paths) {
      assert(path.length >= 2, `${label}: net ${net.name} has degenerate path of length ${path.length}`);
      for (const pt of path) {
        for (const v of pt) assert(Number.isFinite(v), `${label}: net ${net.name} path NaN`);
      }
    }
    for (const pt of net.joints) {
      for (const v of pt) assert(Number.isFinite(v), `${label}: net ${net.name} joint NaN`);
    }
  }
  for (const sup of built.supports) {
    assert(Number.isFinite(sup.dia), `${label}: support dia NaN`);
    for (const path of sup.paths) {
      for (const pt of path) {
        for (const v of pt) assert(Number.isFinite(v), `${label}: support path NaN`);
      }
    }
    for (const pt of sup.joints) {
      for (const v of pt) assert(Number.isFinite(v), `${label}: support joint NaN`);
    }
  }
  for (const fault of built.faults) {
    if (fault.at) {
      for (const v of fault.at) assert(Number.isFinite(v), `${label}: fault at NaN`);
    }
  }
}

function ptSegDist(p: V3, a: V3, b: V3): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const l2 = dx * dx + dy * dy + dz * dz;
  if (l2 < 1e-12) return dist3(p, a);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy + (p[2] - a[2]) * dz) / l2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy), p[2] - (a[2] + t * dz));
}

function pinWorldTip(part: Built['parts'][number], pinName: string, leadLen: number): V3 | null {
  const meta = catalog.metas[part.type];
  if (!meta) return null;
  let pt = meta.pins.find(([n]) => n === pinName)?.[1];
  if (!pt && part.type === 'power') {
    pt = /gnd|vss|0v/i.test(pinName) ? [1.27, 0, -leadLen] : [-1.27, 0, -leadLen];
  }
  if (!pt) return null;
  if (leadLen !== 5 && meta.footprint === undefined) {
    if (pt[2] === -5) pt = [pt[0], pt[1], -leadLen];
    else if (pt[2] === 0 && Math.abs(pt[1]) === 7) pt = [pt[0], Math.sign(pt[1]) * (2 + leadLen), 0];
  }
  const r = rotPt(part.rot, pt);
  return [part.pos[0] + r[0], part.pos[1] + r[1], part.pos[2] + r[2]];
}

function checkWireEndsOnPins(spec: Spec, built: Built, label: string): void {
  const openNets = new Set(built.faults.filter(f => f.kind === 'open' || f.kind === 'unknown').flatMap(f => f.nets));
  const leadLen = spec.defaults?.lead_len_mm ?? 5;
  const partMap = new Map(built.parts.map(p => [p.id, p]));
  for (const net of built.nets) {
    if (openNets.has(net.name)) continue;
    const snet = spec.nets.find(n => n.name === net.name);
    if (!snet) continue;
    const tips = snet.pins
      .map(([id, pn]) => {
        const part = partMap.get(id);
        return part ? pinWorldTip(part, pn, leadLen) : null;
      })
      .filter((tip): tip is V3 => tip !== null);
    for (const tip of tips) {
      let best = Infinity;
      for (const path of net.paths) {
        for (let k = 0; k < path.length - 1; k++) {
          const d = ptSegDist(tip, path[k], path[k + 1]);
          if (d < best) best = d;
        }
        if (path.length === 1) best = Math.min(best, dist3(tip, path[0]));
      }
      assert(best < 0.25, `${label}: net ${net.name} pin tip missed by ${best.toFixed(2)} mm`);
    }
  }
}

function boxesOverlap3D(a: readonly number[], b: readonly number[], minOverlap = 0.5): boolean {
  const ox = Math.min(a[1], b[1]) - Math.max(a[0], b[0]);
  const oy = Math.min(a[3], b[3]) - Math.max(a[2], b[2]);
  const oz = Math.min(a[5], b[5]) - Math.max(a[4], b[4]);
  return ox > minOverlap && oy > minOverlap && oz > minOverlap;
}

function randomRot(rng: () => number, kind: number): V3 {
  if (kind === 0) return [0, 0, 360];
  if (kind === 1) return [0, 0, [90, 180, 270, 360][Math.floor(rng() * 4)]];
  if (kind === 2) return [Math.round((rng() - 0.5) * 360), Math.round((rng() - 0.5) * 360), Math.round((rng() - 0.5) * 360)];
  return [0, 0, 0];
}

function makeRandomSpec(
  caseIndex: number,
  rng: () => number,
): { spec: Spec; expectOverlap: boolean; scenario: string; mode: 'fast' | 'full'; style: RouterStyle; warmDrag: boolean } {
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)];
  const style: RouterStyle = rng() < 0.55 ? 'minimal' : 'arcs';
  const wireDia = pick([1.0, 1.2, 1.5, 2.0, 2.5, 3.0]);
  const mode: 'fast' | 'full' = caseIndex % 3 === 0 ? 'fast' : 'full';
  const warmDrag = caseIndex % 7 === 0;
  const scenarioRoll = caseIndex % 6;

  let spec: Spec;
  let scenario: string;
  let expectOverlap = false;

  if (scenarioRoll === 0) {
    // Random synthetic circuit with harness + library parts
    const count = 2 + Math.floor(rng() * 14);
    const parts: SpecPart[] = [];
    for (let i = 0; i < count; i++) {
      const type = rng() < 0.7 ? pick(ownTypes) : pick(allTypes);
      const spread = 20 + rng() * 90;
      parts.push({
        id: `p${i}`,
        type,
        pos: [
          Math.round((rng() - 0.5) * 2 * spread * 2) / 2,
          Math.round((rng() - 0.5) * 2 * spread * 2) / 2,
          Math.round((rng() * 30 - 5) * 2) / 2,
        ],
        rot: randomRot(rng, Math.floor(rng() * 4)),
      });
    }
    const allPins: [string, string][] = [];
    for (const part of parts) {
      const meta = catalog.metas[part.type];
      if (!meta) continue;
      for (const [pinName] of meta.pins) allPins.push([part.id, pinName]);
    }
    // Shuffle pins
    for (let i = allPins.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [allPins[i], allPins[j]] = [allPins[j], allPins[i]];
    }
    const nets: SpecNet[] = [];
    const netNames = ['GND', 'VCC', 'SIG1', 'SIG2', 'SIG3', 'SIG4', 'SIG5', 'SIG6', 'SIG7', 'SIG8'];
    let cursor = 0;
    const netCount = Math.min(netNames.length, Math.max(1, Math.floor(allPins.length / 2)));
    for (let n = 0; n < netCount && cursor < allPins.length; n++) {
      const take = Math.min(allPins.length - cursor, n < 2 ? 2 + Math.floor(rng() * 5) : 2 + Math.floor(rng() * 2));
      if (take < 2) break;
      nets.push({ name: netNames[n], pins: allPins.slice(cursor, cursor + take) });
      cursor += take;
    }
    spec = {
      title: `fuzz-synth-${caseIndex}`,
      defaults: { wire_dia_mm: wireDia },
      config: { placed: true, style },
      parts,
      nets,
    };
    scenario = `synth(${count}p,${nets.length}n)`;
  } else if (scenarioRoll === 1) {
    // Parts intentionally stacked right on top of each other -> overlap MUST be reported
    const base = structuredClone(pick(readySpecs));
    const idxA = Math.floor(rng() * base.parts.length);
    let idxB = (idxA + 1 + Math.floor(rng() * Math.max(1, base.parts.length - 1))) % base.parts.length;
    if (idxB === idxA && base.parts.length > 1) idxB = (idxA + 1) % base.parts.length;
    base.parts[idxB].pos = [...base.parts[idxA].pos];
    base.parts[idxB].rot = [0, 0, 360];
    base.parts[idxA].rot = [0, 0, 360];
    // Verify their boxes genuinely overlap (both parts have real volume)
    const metaA = catalog.metas[base.parts[idxA].type];
    const metaB = catalog.metas[base.parts[idxB].type];
    if (metaA && metaB) {
      const boxA = placedBox3(base.parts[idxA].pos, base.parts[idxA].rot!, metaA.box);
      const boxB = placedBox3(base.parts[idxB].pos, base.parts[idxB].rot!, metaB.box);
      expectOverlap = boxesOverlap3D(boxA, boxB, 0.5);
    }
    base.defaults = { ...base.defaults, wire_dia_mm: wireDia };
    base.config = { ...base.config, placed: true, style };
    spec = base;
    scenario = `overlap(${base.parts.length}p)`;
  } else if (scenarioRoll === 2) {
    // Parts far apart (up to +/- 300 mm, matching drag limits, and occasionally +/- 1000 mm)
    const base = structuredClone(pick(readySpecs));
    const farSpan = rng() < 0.65 ? 300 : rng() < 0.85 ? 600 : 1000;
    const movers = 1 + Math.floor(rng() * Math.min(3, base.parts.length));
    for (let k = 0; k < movers; k++) {
      const p = base.parts[Math.floor(rng() * base.parts.length)];
      p.pos = [
        Math.round((rng() < 0.5 ? -1 : 1) * (150 + rng() * (farSpan - 150))),
        Math.round((rng() < 0.5 ? -1 : 1) * (150 + rng() * (farSpan - 150))),
        Math.round(rng() * 120),
      ];
      p.rot = randomRot(rng, Math.floor(rng() * 3));
    }
    base.defaults = { ...base.defaults, wire_dia_mm: wireDia };
    base.config = { ...base.config, placed: true, style };
    spec = base;
    scenario = `far(${farSpan}mm,${base.parts.length}p)`;
  } else if (scenarioRoll === 3) {
    // Arbitrary 3D tilts and height shifts on a real spec
    const base = structuredClone(pick(readySpecs));
    for (const part of base.parts) {
      if (rng() < 0.6) {
        part.pos = [
          part.pos[0] + Math.round((rng() - 0.5) * 40),
          part.pos[1] + Math.round((rng() - 0.5) * 40),
          Math.max(-8, Math.round(part.pos[2] + (rng() - 0.3) * 40)),
        ];
        part.rot = randomRot(rng, 2);
      }
    }
    base.defaults = { ...base.defaults, wire_dia_mm: wireDia };
    base.config = { ...base.config, placed: true, style };
    spec = base;
    scenario = `tilted(${base.parts.length}p)`;
  } else if (scenarioRoll === 4) {
    // Large generated circuit (20 to 45 parts) with random moves
    const blockCount = 2 + Math.floor(rng() * 3);
    const blocks = [];
    const colours: ('red' | 'orange' | 'yellow' | 'green')[] = ['red', 'orange', 'yellow', 'green'];
    for (let b = 0; b < blockCount; b++) {
      if (b % 2 === 0) {
        const ledCount = 2 + Math.floor(rng() * 3);
        blocks.push({
          block: 'ne555-blinker' as const,
          ledCount,
          ledColours: Array.from({ length: ledCount }, (_, i) => colours[i % colours.length]),
          speed: pick(['slow', 'medium', 'fast'] as const),
        });
      } else {
        const ledCount = 2 + Math.floor(rng() * 5);
        blocks.push({
          block: 'led' as const,
          ledCount,
          ledColours: Array.from({ length: ledCount }, (_, i) => colours[i % colours.length]),
        });
      }
    }
    const generated = generate({ supply: 'usb-5v', blocks }, catalog.metas);
    assert(generated.ok, `fuzz generate failed: ${!generated.ok ? generated.error : ''}`);
    spec = generated.spec;
    // Spread parts on a rough grid so positions are defined
    const cols = Math.ceil(Math.sqrt(spec.parts.length));
    spec.parts.forEach((part, idx) => {
      part.pos = [
        (idx % cols) * 18 + Math.round((rng() - 0.5) * 10),
        Math.floor(idx / cols) * 18 + Math.round((rng() - 0.5) * 10),
        Math.round(rng() * 12),
      ];
      part.rot = randomRot(rng, Math.floor(rng() * 2));
    });
    spec.defaults = { ...spec.defaults, wire_dia_mm: wireDia };
    spec.config = { ...spec.config, placed: true, style };
    scenario = `large(${spec.parts.length}p)`;
  } else {
    // Pile-up: all parts compressed near origin with tight spacing + random turns
    const base = structuredClone(pick(readySpecs));
    for (const part of base.parts) {
      part.pos = [
        Math.round((rng() - 0.5) * 12),
        Math.round((rng() - 0.5) * 12),
        Math.round(rng() * 8),
      ];
      part.rot = randomRot(rng, Math.floor(rng() * 4));
    }
    base.defaults = { ...base.defaults, wire_dia_mm: wireDia };
    base.config = { ...base.config, placed: true, style };
    spec = base;
    scenario = `pileup(${base.parts.length}p)`;
  }

  return { spec, expectOverlap, scenario, mode, style, warmDrag };
}

// Parse optional shard argument "part/total" (1-indexed), e.g. "1/4".
const shardArg = process.argv[2] ?? '1/1';
const match = /^(\d+)\/(\d+)$/.exec(shardArg);
assert(match, `Invalid shard "${shardArg}": use part/total, e.g. 1/4`);
const shardPart = Number(match[1]);
const shardTotal = Number(match[2]);
assert(shardPart >= 1 && shardPart <= shardTotal, `Invalid shard range ${shardArg}`);

const startIdx = Math.floor(((shardPart - 1) * TOTAL_CASES) / shardTotal);
const endIdx = Math.floor((shardPart * TOTAL_CASES) / shardTotal);

let maxFastMs = 0;
let maxFullMs = 0;
let slowestFast = '';
let slowestFull = '';
const startedAll = performance.now();

for (let i = startIdx; i < endIdx; i++) {
  const rng = makeRng(i + 1);
  const { spec, expectOverlap, scenario, mode, style, warmDrag } = makeRandomSpec(i, rng);
  const meshes = meshesFor(spec);
  const label = `case ${i + 1} (${scenario} ${mode} ${style} dia=${spec.defaults?.wire_dia_mm})`;

  const t0 = performance.now();
  const built = build(spec, catalog.metas, { meshes, mode, arrange: false, style });
  const elapsed = performance.now() - t0;

  if (mode === 'fast') {
    if (elapsed > maxFastMs) { maxFastMs = elapsed; slowestFast = label; }
    assert((built.work?.astarPops ?? 0) <= 13_000, `${label}: fast build used ${built.work?.astarPops} pops > 13000`);
  } else {
    if (elapsed > maxFullMs) { maxFullMs = elapsed; slowestFull = label; }
    assert(!built.timedOut, `${label}: full build hit 20 s safety timeout`);
    const maxPops = spec.kinetic ? KINETIC_MAX_POPS : STATIC_MAX_POPS;
    assert(
      (built.work?.astarPops ?? 0) < maxPops,
      `${label}: full build used ${built.work?.astarPops} pops >= ${maxPops} (${spec.kinetic ? 'kinetic' : 'static'} limit)`,
    );
    assert(
      elapsed <= FULL_WALL_FAIL_MS,
      `${label}: full build took ${elapsed.toFixed(0)} ms > ${FULL_WALL_FAIL_MS} ms (3x ${FULL_TARGET_MS} ms target, load=${os.loadavg()[0].toFixed(1)})`,
    );
  }

  checkFiniteBuilt(built, label);
  checkWireEndsOnPins(spec, built, label);

  if (expectOverlap) {
    assert(
      built.faults.some(fault => fault.kind === 'overlap'),
      `${label}: overlapping parts produced no overlap fault (faults: ${built.faults.map(f => f.kind).join(',')})`,
    );
  }

  if (warmDrag && spec.parts.length > 0) {
    const moved = structuredClone(spec);
    const mover = moved.parts[Math.floor(rng() * moved.parts.length)];
    mover.pos = [mover.pos[0] + Math.round((rng() - 0.5) * 40), mover.pos[1] + Math.round((rng() - 0.5) * 40), mover.pos[2]];
    const td = performance.now();
    const fastDragged = build(moved, catalog.metas, { meshes, mode: 'fast', arrange: false, style, prev: built });
    const dragMs = performance.now() - td;
    if (dragMs > maxFastMs) { maxFastMs = dragMs; slowestFast = `${label} [drag]`; }
    assert((fastDragged.work?.astarPops ?? 0) <= 13_000, `${label} [drag]: fast drag used ${fastDragged.work?.astarPops} pops > 13000`);
    checkFiniteBuilt(fastDragged, `${label} [drag]`);
  }
}

const totalSec = ((performance.now() - startedAll) / 1000).toFixed(1);
console.log(
  `fuzz ${shardPart}/${shardTotal}: ${endIdx - startIdx} cases passed in ${totalSec}s (load=${os.loadavg()[0].toFixed(1)}, max fast ${maxFastMs.toFixed(0)} ms [${slowestFast}], max full ${maxFullMs.toFixed(0)} ms [${slowestFull}], target <= ${FULL_TARGET_MS} ms)`,
);
