// node test/worker-build.ts: packed worker transfer round-trip, checking status, and file validation.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { circuitIdentity, packBuilt, pickCircuitAssets, unpackBuilt } from '../src/build-transfer.ts';
import { designOf } from '../src/guide/design.ts';
import { packGuideBuilt, unpackGuideBuilt } from '../src/guide/handover.ts';
import { build, getPreRoundPaths } from '../src/engine/index.ts';
import { getTogetherState, storeTogetherState } from '../src/engine/negotiate.ts';
import { wireStatus } from '../src/hud/status.ts';
import { buildCatalog, decodePartMesh } from '../src/parts-library.ts';
import { parseAndValidateSpecText } from '../src/spec-validate.ts';
import type { PartMesh, Spec } from '../src/types.ts';
import { allCircuitFiles, circuitPath } from './circuits.ts';

const own = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
const lib = JSON.parse(fs.readFileSync('public/lib/index.json', 'utf8'));
const catalog = buildCatalog(own, lib);

function loadMeshesFor(spec: Spec): Record<string, PartMesh> {
  const out: Record<string, PartMesh> = {};
  for (const part of spec.parts) {
    if (out[part.type]) continue;
    const entry = catalog.byId[part.type];
    if (!entry) continue;
    const bytes = fs.readFileSync(path.join('public', entry.meshUrl));
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    out[part.type] = decodePartMesh(buffer, entry.meta);
  }
  return out;
}

// 1. Packed transfer round-trip preserves Built + TogetherState exactly, and pickCircuitAssets filters.
for (const name of ['555-blink-3d', 'pico-voice-stacked-3d']) {
  const spec = JSON.parse(fs.readFileSync(circuitPath(name), 'utf8')) as Spec;
  const meshes = loadMeshesFor(spec);
  const full = build(spec, catalog.metas, { meshes, mode: 'full', arrange: false });
  const state = getTogetherState(full);
  assert(state, `${name}: expected TogetherState`);

  const { packed, transfers } = packBuilt(full, state);
  assert.equal(transfers.length, 1);
  assert.equal(transfers[0], packed.coords.buffer);

  const restored = unpackBuilt(packed);
  assert.deepEqual(restored.built, full, `${name}: unpacked Built matches original`);
  assert(restored.togetherState, `${name}: unpacked TogetherState present`);
  assert.deepEqual(restored.togetherState, state, `${name}: unpacked TogetherState matches original`);
  storeTogetherState(restored.built, restored.togetherState);
  assert.deepEqual(
    [...(getPreRoundPaths(restored.built)?.entries() ?? [])],
    [...(getPreRoundPaths(full)?.entries() ?? [])],
    `${name}: pre-round paths preserved`,
  );

  // Warm-start fast drag using the unpacked Built succeeds with valid finite paths on all nets.
  const movedSpec = structuredClone(spec);
  movedSpec.parts[0].pos = [movedSpec.parts[0].pos[0] + 5, movedSpec.parts[0].pos[1], movedSpec.parts[0].pos[2]];
  const fromUnpacked = build(movedSpec, catalog.metas, { meshes, mode: 'fast', arrange: false, prev: restored.built });
  assert.equal(fromUnpacked.nets.length, full.nets.length, `${name}: warm-start fast drag kept all nets`);
  for (const net of fromUnpacked.nets) {
    for (const path of net.paths) {
      assert(path.length >= 2, `${name}: warm-start fast drag path length >= 2`);
      for (const pt of path) assert(pt.every(Number.isFinite), `${name}: warm-start fast drag finite`);
    }
  }

  // Asset filtering keeps only used types and honours skipTypes.
  const usedTypes = new Set(spec.parts.map(p => p.type));
  const picked = pickCircuitAssets(spec, catalog.metas, meshes);
  assert.deepEqual(new Set(Object.keys(picked.parts)), usedTypes);
  assert.deepEqual(new Set(Object.keys(picked.meshes)), usedTypes);
  const delta = pickCircuitAssets(spec, catalog.metas, meshes, usedTypes);
  assert.equal(Object.keys(delta.parts).length, 0);
  assert.equal(Object.keys(delta.meshes).length, 0);
}

// 2. Checking status never says "No faults" or lights the lamp.
{
  const checkingClean = wireStatus({ faults: [] }, [], { checking: true });
  assert.equal(checkingClean.state, 'checking');
  assert.equal(checkingClean.checking, true);
  assert.equal(checkingClean.lampLit, false);
  assert(!/no faults/i.test(checkingClean.summary), `must not say No faults while checking: ${checkingClean.summary}`);
  assert(/checking/i.test(checkingClean.summary));

  const checkingFault = wireStatus(
    { faults: [{ kind: 'short', text: 'Wire A touches wire B.', nets: ['a', 'b'], parts: [] }] },
    [],
    { checking: true },
  );
  assert.equal(checkingFault.state, 'fault');
  assert.equal(checkingFault.checking, true);
  assert.equal(checkingFault.lampLit, false);
  assert(/checking/i.test(checkingFault.summary));

  const checkingDanger = wireStatus({ faults: [] }, ['Bare lithium cell'], { checking: true });
  assert.equal(checkingDanger.state, 'danger');
  assert.equal(checkingDanger.lampLit, false);
  assert(/checking/i.test(checkingDanger.summary));

  const fullClean = wireStatus({ faults: [] }, [], { checking: false });
  assert.equal(fullClean.state, 'clean');
  assert.equal(fullClean.checking, false);
  assert.equal(fullClean.lampLit, true);
  assert.equal(fullClean.summary, 'No faults found');
}

// 3. File validation rejects broken/empty/picture/malformed files in plain words.
const badFiles: [string, string][] = [
  ['empty', ''],
  ['whitespace', '   \n\t  '],
  ['broken json', '{ "parts": ['],
  ['png bytes', '\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR'],
  ['array json', '[]'],
  ['no parts', '{"parts":[],"nets":[]}'],
  ['null part', '{"parts":[null],"nets":[]}'],
  ['nan pos', '{"parts":[{"id":"r1","type":"resistor","pos":[1,null,0]}],"nets":[]}'],
  ['dup id', '{"parts":[{"id":"r1","type":"resistor","pos":[0,0,0]},{"id":"r1","type":"resistor","pos":[10,0,0]}],"nets":[]}'],
  ['bad rot', '{"parts":[{"id":"r1","type":"resistor","pos":[0,0,0],"rot":[0,0]}],"nets":[]}'],
  ['bad net', '{"parts":[{"id":"r1","type":"resistor","pos":[0,0,0]}],"nets":[{"name":"n1","pins":["r1"]}]}'],
  ['unknown part', '{"parts":[{"id":"x1","type":"nonexistent_part","pos":[0,0,0]}],"nets":[]}'],
];
for (const [label, content] of badFiles) {
  assert.throws(
    () => parseAndValidateSpecText(content, catalog),
    (err: unknown) => err instanceof Error && err.message.length > 5 && !/TypeError|Cannot read/i.test(err.message),
    `expected plain-word error for ${label}`,
  );
}

const validText = fs.readFileSync('test/circuits/555-blink-3d.json', 'utf8');
const parsed = parseAndValidateSpecText(validText, catalog);
assert(parsed.parts.length > 0);

// 4. circuitIdentity must change when any net's pins, insulation, or kinetic config changes.
{
  const baseId = circuitIdentity(parsed);
  const rewired = structuredClone(parsed);
  rewired.nets[0].pins = [...rewired.nets[0].pins.slice(0, -1)];
  assert.notEqual(circuitIdentity(rewired), baseId, 'rewired net pins must change circuitIdentity');

  const movedOnly = structuredClone(parsed);
  movedOnly.parts[0].pos = [movedOnly.parts[0].pos[0] + 10, movedOnly.parts[0].pos[1], movedOnly.parts[0].pos[2]];
  assert.equal(circuitIdentity(movedOnly), baseId, 'moving a part without rewiring must keep circuitIdentity');

  const insulated = structuredClone(parsed);
  insulated.nets[0].insulated = true;
  assert.notEqual(circuitIdentity(insulated), baseId, 'changing net insulation must change circuitIdentity');
}

// 5. Guide handover preserves exact on-screen wires across every ready circuit even after dragging out and back.
{
  const readyFiles = allCircuitFiles();
  let checked = 0;
  for (const file of readyFiles) {
    const spec: Spec = JSON.parse(fs.readFileSync(circuitPath(file.replace('.json', '')), 'utf8'));
    const assets = pickCircuitAssets(spec, catalog.metas, loadMeshesFor(spec));
    const startBuilt = build(spec, assets.parts, { meshes: assets.meshes, mode: 'full', arrange: false });
    const dragged = structuredClone(spec);
    const origPos = [...dragged.parts[0].pos] as [number, number, number];
    dragged.parts[0].pos = [origPos[0] + 8, origPos[1] - 6, origPos[2]];
    const midFast = build(dragged, assets.parts, { mode: 'fast', arrange: false, prev: startBuilt });
    dragged.parts[0].pos = origPos;
    const screenBuilt = build(dragged, assets.parts, { meshes: assets.meshes, mode: 'full', arrange: false, prev: midFast });

    const handedRaw = packGuideBuilt(dragged, screenBuilt);
    const handed = unpackGuideBuilt(dragged, handedRaw);
    assert(handed, `${file}: unpackGuideBuilt returned undefined for matching spec`);
    const stale = unpackGuideBuilt(
      { ...dragged, parts: dragged.parts.map((p, i) => (i === 0 ? { ...p, pos: [p.pos[0] + 1, p.pos[1], p.pos[2]] } : p)) },
      handedRaw,
    );
    assert.equal(stale, undefined, `${file}: unpackGuideBuilt must reject mismatched spec`);

    const design = designOf(dragged, assets.parts, assets.meshes, handed);
    assert.equal(
      JSON.stringify(design.built.nets),
      JSON.stringify(screenBuilt.nets),
      `${file}: guide nets differed from on-screen nets after drag there and back`,
    );
    assert.equal(
      JSON.stringify(design.built.supports),
      JSON.stringify(screenBuilt.supports),
      `${file}: guide supports differed from on-screen supports after drag there and back`,
    );
    checked++;
  }
  assert(checked >= 15, `expected >= 15 ready circuits checked, got ${checked}`);
}

console.log('worker-build: all passed');
