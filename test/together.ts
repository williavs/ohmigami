import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Built, PartMesh, Parts, RouterStyle, Spec, V3 } from '../src/types.ts';
import { dangers } from '../src/checks/danger.ts';
import { strength, weakParts } from '../src/checks/strength.ts';
import { build, getPreRoundPaths } from '../src/engine/index.ts';
import { rotPt } from '../src/engine/math.ts';
import { segMinDist } from '../src/engine/routing.ts';
import { countRawBends, pathsLengthMm } from '../src/engine/round.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const PARTS_DIR = path.join(ROOT, 'public', 'parts');
const LIB_DIR = path.join(ROOT, 'public', 'lib');
const SPECS_DIR = path.join(ROOT, 'test', 'specs');
const CIRCUITS_DIR = path.join(ROOT, 'test', 'circuits');
const READY_DIR = path.join(ROOT, 'public', 'ready');

const ALL_STYLES: RouterStyle[] = ['minimal', 'arcs'];
const MAX_FULL_MS = 1500;
const LAB_MARGIN = 1.15;
const PIN_REACH_TOL_MM = 0.01;
const POSES_PER_PART_TYPE = 20;
const SHARP_BEND_DEG = 55;
const JOINT_TOL_MM = 0.15;

/** Baseline signal wire length (mm) and bend counts measured from lab/fair.ts on the 14 starting layouts. */
const LAB_SIGNAL_BASELINE: Record<string, { lenMm: number; bends: number }> = {
  '555-blink':          { lenMm: 168, bends: 18 },
  '555-square':         { lenMm: 73,  bends: 12 },
  '555lowduty':         { lenMm: 156, bends: 19 },
  '555saw':             { lenMm: 115, bends: 19 },
  'esp32-pocket':       { lenMm: 489, bends: 33 },
  'led-array':          { lenMm: 68,  bends: 8 },
  'led-flasher':        { lenMm: 214, bends: 25 },
  'multivib-astable':   { lenMm: 169, bends: 22 },
  'multivib-mono':      { lenMm: 178, bends: 22 },
  'npn-driver':         { lenMm: 51,  bends: 5 },
  'pico-screen':        { lenMm: 398, bends: 21 },
  'pico-triple-blink':  { lenMm: 161, bends: 14 },
  'pico-voice-gadget':  { lenMm: 626, bends: 31 },
  'pico-voice-stacked': { lenMm: 338, bends: 30 },
};

function loadParts(): { parts: Parts; meshes: Record<string, PartMesh> } {
  const parts: Parts = JSON.parse(fs.readFileSync(path.join(PARTS_DIR, 'index.json'), 'utf8'));
  const meshes: Record<string, PartMesh> = {};
  for (const [typeName, meta] of Object.entries(parts)) {
    const raw = fs.readFileSync(path.join(PARTS_DIR, `${typeName}.bin`));
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const posBytes = meta.verts * 3 * 4;
    const idxBytes = meta.tris * 3 * 4;
    meshes[typeName] = {
      pos: new Float32Array(ab, 0, meta.verts * 3),
      idx: new Uint32Array(ab, posBytes, meta.tris * 3),
      rgb: new Uint8Array(ab, posBytes + idxBytes, meta.verts * 3),
    };
  }
  return { parts, meshes };
}

function faultsByKind(built: Built): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const fault of built.faults) {
    counts[fault.kind] = (counts[fault.kind] ?? 0) + 1;
  }
  return counts;
}

function formatFaultCounts(counts: Record<string, number>): string {
  const entries = Object.entries(counts).sort((a, b) => a[0].localeCompare(b[0]));
  return entries.length === 0 ? 'none' : entries.map(([k, v]) => `${k}:${v}`).join(' ');
}

function measureBuilt(built: Built): {
  totalLenMm: number;
  signalLenMm: number;
  signalBends: number;
  totalBends: number;
} {
  const rawMap = getPreRoundPaths(built);
  let totalLenMm = 0;
  let signalLenMm = 0;
  let signalBends = 0;
  let totalBends = 0;

  for (const net of built.nets) {
    const len = pathsLengthMm(net.paths);
    const raw = rawMap?.get(net.name) ?? net.paths;
    const bends = countRawBends(raw);
    totalLenMm += len;
    totalBends += bends;
    if (net.kind === 'signal') {
      signalLenMm += len;
      signalBends += bends;
    }
  }
  return { totalLenMm, signalLenMm, signalBends, totalBends };
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function resolveWorldPinTip(
  specPart: { id: string; type: string; pos: V3; rot: V3 },
  pinName: string,
  parts: Parts,
): V3 | null {
  const meta = parts[specPart.type];
  if (!meta) return null;
  let local: V3 | null = null;
  for (const [name, pt] of meta.pins) {
    if (name === pinName) { local = pt; break; }
  }
  if (!local && specPart.type === 'power') {
    const gndNames = new Set(['GND', 'GND1', 'GND2', 'VSS', '0V']);
    local = gndNames.has(pinName.toUpperCase()) ? [1.27, 0, -5] : [-1.27, 0, -5];
  }
  if (!local) return null;
  const w = rotPt(specPart.rot, local);
  return [specPart.pos[0] + w[0], specPart.pos[1] + w[1], specPart.pos[2] + w[2]];
}

function checkRoundedAndModern(
  spec: Spec,
  built: Built,
  parts: Parts,
  label: string,
  failures: string[],
): void {
  const expectedDia = Math.max(1, spec.defaults?.wire_dia_mm ?? 1);
  if (!getPreRoundPaths(built)) {
    failures.push(`${label}: missing together-router state (possible old router fallback)`);
  }
  const partById = new Map(built.parts.map(p => [p.id, p]));
  for (const net of built.nets) {
    if (Math.abs(net.dia - expectedDia) > 1e-6) {
      failures.push(`${label}/${net.name}: dia=${net.dia} != ${expectedDia} (old thick bus rail?)`);
    }
    // Collect all solder joints of this net (pin tips, explicit joints, and polyline endpoints)
    const solderSpots: V3[] = [...net.joints];
    const specNet = spec.nets.find(n => n.name === net.name);
    if (specNet) {
      for (const [pid, pinName] of specNet.pins) {
        const placed = partById.get(pid);
        if (!placed) continue;
        const tip = resolveWorldPinTip(placed, pinName, parts);
        if (tip) solderSpots.push(tip);
      }
    }
    for (const poly of net.paths) {
      if (poly.length >= 2) {
        solderSpots.push(poly[0], poly[poly.length - 1]);
      }
    }
    const atSolderJoint = (pt: V3): boolean =>
      solderSpots.some(spot => Math.hypot(pt[0] - spot[0], pt[1] - spot[1], pt[2] - spot[2]) <= JOINT_TOL_MM);

    for (let pIdx = 0; pIdx < net.paths.length; pIdx++) {
      const poly = net.paths[pIdx];
      for (let i = 1; i < poly.length - 1; i++) {
        const prev = poly[i - 1], curr = poly[i], next = poly[i + 1];
        const ux = curr[0] - prev[0], uy = curr[1] - prev[1], uz = curr[2] - prev[2];
        const vx = next[0] - curr[0], vy = next[1] - curr[1], vz = next[2] - curr[2];
        const uLen = Math.hypot(ux, uy, uz);
        const vLen = Math.hypot(vx, vy, vz);
        if (uLen < 1e-4 || vLen < 1e-4) continue;
        const cosAngle = Math.max(-1, Math.min(1, (ux * vx + uy * vy + uz * vz) / (uLen * vLen)));
        const turnDeg = Math.acos(cosAngle) * (180 / Math.PI);
        if (turnDeg > SHARP_BEND_DEG && !atSolderJoint(curr)) {
          failures.push(
            `${label}/${net.name}: unrounded ${turnDeg.toFixed(1)} deg bend at ${curr.map(v => v.toFixed(2))} (not a solder joint)`,
          );
        }
      }
    }
  }
}

function checkRandomPoses(parts: Parts, meshes: Record<string, PartMesh>, failures: string[]): void {
  const baseSpec: Spec = JSON.parse(fs.readFileSync(path.join(SPECS_DIR, '555-blink-3d.json'), 'utf8'));
  const placedBase = build(baseSpec, parts, { meshes, mode: 'full', arrange: true, style: 'minimal' });
  const rng = mulberry32(20261228);

  // Pick one representative part per distinct part type in 555-blink
  const repByType = new Map<string, string>();
  for (const part of baseSpec.parts) {
    if (!repByType.has(part.type)) repByType.set(part.type, part.id);
  }

  let totalPoses = 0;
  let openPoses = 0;
  let maxPinErrorMm = 0;

  console.log('\n=== RANDOM 3D POSES ON 555-BLINK (20 poses/type, any rotation, z 0..40) ===');
  for (const [partType, partId] of repByType) {
    let typeMaxErr = 0;
    let typeOpens = 0;
    for (let poseIdx = 0; poseIdx < POSES_PER_PART_TYPE; poseIdx++) {
      totalPoses++;
      const spec: Spec = structuredClone(baseSpec);
      spec.config = { ...(spec.config ?? {}), placed: true };
      for (const sp of spec.parts) {
        const bp = placedBase.parts.find(q => q.id === sp.id)!;
        sp.pos = [...bp.pos];
        sp.rot = [...bp.rot];
      }
      const target = spec.parts.find(sp => sp.id === partId)!;
      target.rot = [
        Math.round(rng() * 360 * 10) / 10,
        Math.round(rng() * 360 * 10) / 10,
        Math.round(rng() * 360 * 10) / 10,
      ];
      target.pos = [target.pos[0], target.pos[1], Math.round(rng() * 40 * 10) / 10];

      const built = build(spec, parts, { meshes, mode: 'full', arrange: false, style: 'minimal' });
      const openNetNames = new Set(built.faults.filter(f => f.kind === 'open').flatMap(f => f.nets));
      if (openNetNames.size > 0) {
        typeOpens++;
        openPoses++;
      }

      const partById = new Map(built.parts.map(p => [p.id, p]));
      for (const specNet of spec.nets) {
        if (openNetNames.has(specNet.name)) continue;
        const builtNet = built.nets.find(n => n.name === specNet.name);
        if (!builtNet) {
          failures.push(`pose ${partType}#${poseIdx}: net ${specNet.name} missing without open fault`);
          continue;
        }
        for (const [pid, pinName] of specNet.pins) {
          const placed = partById.get(pid);
          if (!placed) continue;
          const tip = resolveWorldPinTip(placed, pinName, parts);
          if (!tip) continue;
          let minDist = Infinity;
          for (const poly of builtNet.paths) {
            for (let k = 0; k < poly.length - 1; k++) {
              const d = segMinDist(tip, tip, poly[k], poly[k + 1]);
              if (d < minDist) minDist = d;
            }
          }
          if (minDist > typeMaxErr) typeMaxErr = minDist;
          if (minDist > maxPinErrorMm) maxPinErrorMm = minDist;
          if (minDist > PIN_REACH_TOL_MM) {
            failures.push(
              `pose ${partType}(${partId})#${poseIdx} rot=${JSON.stringify(target.rot)} z=${target.pos[2]}: ` +
                `net ${specNet.name} misses ${pid}.${pinName} by ${minDist.toFixed(4)} mm with no open fault`,
            );
          }
        }
      }
    }
    console.log(`  ${partType.padEnd(10)} (${partId.padEnd(5)}): ${POSES_PER_PART_TYPE} poses, open=${typeOpens}, maxPinErr=${typeMaxErr.toFixed(5)} mm`);
  }
  console.log(`  TOTAL: ${totalPoses} poses, open=${openPoses}, maxPinErr=${maxPinErrorMm.toFixed(5)} mm`);
}

function checkMultiCellPowerFault(parts: Parts, meshes: Record<string, PartMesh>, failures: string[]): void {
  const espSpec: Spec = JSON.parse(fs.readFileSync(path.join(SPECS_DIR, 'esp32-pocket-3d.json'), 'utf8'));
  const twoCell: Spec = structuredClone(espSpec);
  twoCell.parts.push({ id: 'bat2', type: 'cell18650', pos: [-33.6, -35, 0] });
  for (const modeOpt of [{ routing: 'harness' as const }, { style: 'minimal' as const }]) {
    const built = build(twoCell, parts, { meshes, mode: 'full', arrange: true, ...modeOpt });
    const powerFaults = built.faults.filter(f => f.kind === 'power');
    const hasMulti = powerFaults.some(f => f.text === 'More than one lithium cell is not supported yet.');
    if (powerFaults.length !== 3 || !hasMulti) {
      failures.push(`two-cell power check (${JSON.stringify(modeOpt)}): expected 3 power faults including multi-cell, got ${JSON.stringify(powerFaults)}`);
    }
  }
}

function checkMenuAndComposed(parts: Parts, meshes: Record<string, PartMesh>, failures: string[]): void {
  const index: { name: string; faults: number; dangers: number }[] = JSON.parse(
    fs.readFileSync(path.join(READY_DIR, 'index.json'), 'utf8'),
  );
  if (index.length === 0) {
    failures.push('menu index.json is empty');
    return;
  }
  const menuNames = new Set(index.map(e => e.name));
  const libParts: Parts = JSON.parse(fs.readFileSync(path.join(LIB_DIR, 'index.json'), 'utf8'));
  const allParts: Parts = { ...parts, ...libParts };
  const allMeshes: Record<string, PartMesh> = { ...meshes };
  const ensureLibMeshes = (spec: Spec) => {
    for (const p of spec.parts) {
      if (allMeshes[p.type] || !libParts[p.type]) continue;
      const meta = libParts[p.type];
      const stem = meta.mesh ?? p.type;
      const raw = fs.readFileSync(path.join(LIB_DIR, `${stem}.bin`));
      const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
      const { verts, tris } = meta;
      allMeshes[p.type] = {
        pos: new Float32Array(ab, 0, verts * 3),
        idx: new Uint32Array(ab, verts * 12, tris * 3),
        rgb: new Uint8Array(ab, verts * 12 + tris * 12, verts * 3),
      };
    }
  };
  console.log(`\n=== MENU & COMPOSED LAYOUTS (${index.length} in menu) ===`);
  const circuitFiles = [
    ...fs.readdirSync(READY_DIR).filter(f => f.endsWith('-3d.json')).sort(),
    ...fs.readdirSync(CIRCUITS_DIR).filter(f => f.endsWith('-3d.json')).sort(),
  ];
  for (const file of circuitFiles) {
    const name = file.replace('.json', '');
    const dir = fs.existsSync(path.join(READY_DIR, file)) ? READY_DIR : CIRCUITS_DIR;
    const readySpec: Spec = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    ensureLibMeshes(readySpec);
    const readyBuilt = build(readySpec, allParts, { meshes: allMeshes, mode: 'full', arrange: false });
    const readyM = measureBuilt(readyBuilt);
    const readyDangers = dangers(readySpec, readyBuilt).length;
    const readySt = strength(readySpec, allParts, readyBuilt);
    const stands = readySt.length > 0 && readySt[0].held && !readyBuilt.faults.some(f => f.kind === 'stand');
    const readyWeak = weakParts(readySpec, allParts, readyBuilt).length;

    if (menuNames.has(name)) {
      if (readyBuilt.faults.length !== 0) {
        failures.push(`menu ${name}: expected 0 faults, got ${readyBuilt.faults.length}`);
      }
      if (readyDangers !== 0) {
        failures.push(`menu ${name}: expected 0 dangers, got ${readyDangers}`);
      }
      if (!stands) {
        failures.push(`menu ${name}: does not stand`);
      }
      if (readyWeak !== 0) {
        failures.push(`menu ${name}: expected 0 weak parts, got ${readyWeak}`);
      }
    }
    const startPath = path.join(SPECS_DIR, file);
    if (menuNames.has(name) && fs.existsSync(startPath)) {
      const startSpec: Spec = JSON.parse(fs.readFileSync(startPath, 'utf8'));
      const startBuilt = build(startSpec, allParts, { meshes: allMeshes, mode: 'full', arrange: true });
      const startM = measureBuilt(startBuilt);
      const startWeak = weakParts(startSpec, allParts, startBuilt).length;
      if (startSpec.parts.length !== readySpec.parts.length) {
        // The ready file carries different parts (the 18650 supply was added), so the totals are not like
        // for like. Still check what holds regardless of count: the ready file must stand and stay whole.
        if (readyWeak > startWeak) {
          failures.push(`composed ${name}: more weak parts than before (${readyWeak} > ${startWeak})`);
        }
        console.log(`start layout skipped for ${name}: start file has ${startSpec.parts.length} parts, ready has ${readySpec.parts.length}; wire ${startM.totalLenMm.toFixed(1)} -> ${readyM.totalLenMm.toFixed(1)} mm checked only for 0 weak parts`);
        continue;
      }
      if (readyM.totalLenMm > startM.totalLenMm + 0.01) {
        failures.push(`composed ${name}: longer than before (${readyM.totalLenMm.toFixed(1)} > ${startM.totalLenMm.toFixed(1)} mm)`);
      }
      if (readyM.totalBends > startM.totalBends) {
        failures.push(`composed ${name}: more bent than before (${readyM.totalBends} > ${startM.totalBends})`);
      }
      if (readyWeak > startWeak) {
        failures.push(`composed ${name}: more weak parts than before (${readyWeak} > ${startWeak})`);
      }
    }
  }
}

function main(): void {
  const filters = process.argv.slice(2);
  const { parts, meshes } = loadParts();
  const specFiles = fs
    .readdirSync(SPECS_DIR)
    .filter(f => f.endsWith('.json'))
    .filter(f => filters.length === 0 || filters.some(q => f.includes(q)))
    .sort();

  assert.ok(specFiles.length > 0, `No specs matched filters: ${filters.join(', ')}`);

  const failures: string[] = [];

  // Run legacy harness baseline once per spec (explicit opt-in)
  const harnessBySpec = new Map<string, { built: Built; metrics: ReturnType<typeof measureBuilt>; counts: Record<string, number> }>();
  for (const file of specFiles) {
    const specName = file.replace('-3d.json', '');
    const spec: Spec = JSON.parse(fs.readFileSync(path.join(SPECS_DIR, file), 'utf8'));
    const built = build(spec, parts, { meshes, mode: 'full', arrange: true, routing: 'harness' });
    harnessBySpec.set(specName, { built, metrics: measureBuilt(built), counts: faultsByKind(built) });

    // Power fault check on harness router
    const powerFaults = built.faults.filter(f => f.kind === 'power');
    if (specName === 'esp32-pocket') {
      if (powerFaults.length !== 1 || !powerFaults[0].extra) {
        failures.push(`harness ${specName}: expected 1 extra power fault, got ${powerFaults.length}`);
      }
    } else if (powerFaults.length !== 0) {
      failures.push(`harness ${specName}: unexpected power fault(s): ${powerFaults.map(f => f.text).join('; ')}`);
    }

    // Transistor pitch fault check on harness router
    const npnIds = spec.parts.filter(p => p.type === 'npn').map(p => p.id);
    const pitchFaults = built.faults.filter(f => f.kind === 'close' && f.extra && f.text.includes('bend them apart first.'));
    if (pitchFaults.length !== npnIds.length) {
      failures.push(`harness ${specName}: expected ${npnIds.length} transistor pitch faults, got ${pitchFaults.length}`);
    }
  }

  for (const style of ALL_STYLES) {
    console.log(`\n=== TOGETHER ROUTER: style=${style} ===`);
    console.log(
      'spec'.padEnd(20) +
      'totMm'.padStart(6) +
      'sigMm'.padStart(6) +
      'labMm'.padStart(6) +
      'sigB'.padStart(5) +
      'labB'.padStart(5) +
      'ms'.padStart(6) +
      '  faults',
    );

    let sumSigLen = 0;
    let sumSigBends = 0;
    let sumLabLen = 0;
    let sumLabBends = 0;

    for (const file of specFiles) {
      const specName = file.replace('-3d.json', '');
      const spec: Spec = JSON.parse(fs.readFileSync(path.join(SPECS_DIR, file), 'utf8'));
      const built = build(spec, parts, { meshes, mode: 'full', arrange: true, ...(style === 'minimal' ? {} : { style }) });
      const builtFast = build(spec, parts, { meshes, mode: 'fast', arrange: true, ...(style === 'minimal' ? {} : { style }) });
      checkRoundedAndModern(spec, built, parts, `${style}/full/${specName}`, failures);
      checkRoundedAndModern(spec, builtFast, parts, `${style}/fast/${specName}`, failures);
      const metrics = measureBuilt(built);
      const counts = faultsByKind(built);
      const lab = LAB_SIGNAL_BASELINE[specName];
      const harness = harnessBySpec.get(specName)!;

      sumSigLen += metrics.signalLenMm;
      sumSigBends += metrics.signalBends;
      if (lab) {
        sumLabLen += lab.lenMm;
        sumLabBends += lab.bends;
      }

      console.log(
        specName.padEnd(20) +
        metrics.totalLenMm.toFixed(0).padStart(6) +
        metrics.signalLenMm.toFixed(0).padStart(6) +
        String(lab?.lenMm ?? '-').padStart(6) +
        String(metrics.signalBends).padStart(5) +
        String(lab?.bends ?? '-').padStart(5) +
        built.ms.toFixed(0).padStart(6) +
        '  ' + formatFaultCounts(counts),
      );

      // Core assertions
      if ((counts.touch ?? 0) > 0) failures.push(`${style}/${specName}: touch=${counts.touch}`);
      if ((counts.short ?? 0) > 0) {
        const texts = built.faults.filter(f => f.kind === 'short').map(f => f.text).join(' | ');
        failures.push(`${style}/${specName}: short=${counts.short} (${texts})`);
      }
      if ((counts.open ?? 0) > 0) {
        const texts = built.faults.filter(f => f.kind === 'open').map(f => f.text).join(' | ');
        failures.push(`${style}/${specName}: open=${counts.open} (${texts})`);
      }

      const harnessThrough = harness.counts.through ?? 0;
      const togetherThrough = counts.through ?? 0;
      if (togetherThrough > harnessThrough) {
        const texts = built.faults.filter(f => f.kind === 'through').map(f => f.text).join(' | ');
        failures.push(`${style}/${specName}: through=${togetherThrough} > harness ${harnessThrough} (${texts})`);
      }

      if (lab) {
        const maxLen = lab.lenMm * LAB_MARGIN;
        const maxBends = Math.ceil(lab.bends * LAB_MARGIN);
        if (metrics.signalLenMm > maxLen) {
          failures.push(`${style}/${specName}: signal length ${metrics.signalLenMm.toFixed(1)} mm > ${maxLen.toFixed(1)} mm (lab ${lab.lenMm} + 15%)`);
        }
        if (metrics.signalBends > maxBends) {
          failures.push(`${style}/${specName}: signal bends ${metrics.signalBends} > ${maxBends} (lab ${lab.bends} + 15%)`);
        }
      }

      if (built.timedOut) {
        failures.push(`${style}/${specName}: hit 20 s safety timeout`);
      }
      if ((built.work?.astarPops ?? 0) > 2_000_000) {
        failures.push(`${style}/${specName}: excessive A* work (${built.work?.astarPops} pops)`);
      }

      // Lithium-cell power fault & no-frame check
      const powerFaults = built.faults.filter(f => f.kind === 'power');
      if (specName === 'esp32-pocket') {
        if (powerFaults.length !== 1 || !powerFaults[0].extra) {
          failures.push(`${style}/${specName}: expected 1 extra power fault, got ${powerFaults.length}`);
        }
        const gndNet = built.nets.find(n => n.kind === 'gnd');
        const gndReachesFloor = gndNet?.paths.some(poly => poly.some(pt => pt[2] <= -11.4)) ?? false;
        if (gndReachesFloor) {
          failures.push(`${style}/${specName}: ground net touching cell18650 must not build a frame`);
        }
      } else if (powerFaults.length !== 0) {
        failures.push(`${style}/${specName}: unexpected power fault(s)`);
      }

      // Transistor pitch fault check
      const npnIds = spec.parts.filter(p => p.type === 'npn').map(p => p.id);
      const pitchFaults = built.faults.filter(f => f.kind === 'close' && f.extra && f.text.includes('bend them apart first.'));
      if (pitchFaults.length !== npnIds.length) {
        failures.push(`${style}/${specName}: expected ${npnIds.length} transistor pitch faults, got ${pitchFaults.length}`);
      }
    }

    console.log(
      'TOTAL'.padEnd(20) +
      ''.padStart(6) +
      sumSigLen.toFixed(0).padStart(6) +
      sumLabLen.toFixed(0).padStart(6) +
      String(sumSigBends).padStart(5) +
      String(sumLabBends).padStart(5),
    );
  }

  // Print old vs new comparison table (minimal style)
  console.log('\n=== OLD (harness) vs NEW (together, minimal) ===');
  console.log(
    'spec'.padEnd(20) +
    'oldTot'.padStart(7) + 'oldSig'.padStart(7) + 'oldB'.padStart(5) + '  oldFaults'.padEnd(24) +
    ' | ' +
    'newTot'.padStart(7) + 'newSig'.padStart(7) + 'newB'.padStart(5) + '  newFaults',
  );
  for (const file of specFiles) {
    const specName = file.replace('-3d.json', '');
    const spec: Spec = JSON.parse(fs.readFileSync(path.join(SPECS_DIR, file), 'utf8'));
    const oldEntry = harnessBySpec.get(specName)!;
    const newBuilt = build(spec, parts, { meshes, mode: 'full', arrange: true });
    const newM = measureBuilt(newBuilt);
    const newC = faultsByKind(newBuilt);
    console.log(
      specName.padEnd(20) +
      oldEntry.metrics.totalLenMm.toFixed(0).padStart(7) +
      oldEntry.metrics.signalLenMm.toFixed(0).padStart(7) +
      String(oldEntry.metrics.signalBends).padStart(5) +
      ('  ' + formatFaultCounts(oldEntry.counts)).padEnd(24) +
      ' | ' +
      newM.totalLenMm.toFixed(0).padStart(7) +
      newM.signalLenMm.toFixed(0).padStart(7) +
      String(newM.signalBends).padStart(5) +
      '  ' + formatFaultCounts(newC),
    );
  }

  if (filters.length === 0) {
    checkRandomPoses(parts, meshes, failures);
    checkMultiCellPowerFault(parts, meshes, failures);
    checkMenuAndComposed(parts, meshes, failures);
  }

  if (failures.length > 0) {
    console.log(`\nFAILURES (${failures.length}):`);
    for (const msg of failures) console.log(`  - ${msg}`);
    process.exit(1);
  }

  console.log('\nALL TOGETHER TESTS PASSED');
}

main();
