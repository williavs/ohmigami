// node test/mounted-clearance.ts: no wire runs through a light or resistor that rides on a moving piece, or bridges its
// leads, in any ready sculpture, every helicopter size and five ferris sizes. A wire pushed through one, or a frame
// wire pushed through a fixed part's real mesh, must be caught.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { decodeMesh, placeParts } from '../src/guide/design.ts';
import { buildKinetic, isKineticSpec } from '../src/kinetic/index.ts';
import { checkKineticBuildability, evaluateKineticPoseAt } from '../src/kinetic/checks.ts';
import { findMountedPartClashes } from '../src/kinetic/mounted-clearance.ts';
import { makeFerrisWheelSpec, makeHelicopterSpec } from '../src/kinetic/spec-builders.ts';
import type { PartMesh, Parts, Spec } from '../src/types.ts';

const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
const own: Parts = readJson('public/parts/index.json');
const lib: Parts = readJson('public/lib/index.json');
const parts: Parts = { ...own, ...lib };
const meshes: Record<string, PartMesh> = {};
for (const [folder, table] of [['parts', own], ['lib', lib]] as const) {
  for (const [type, meta] of Object.entries(table)) {
    const file = `public/${folder}/${meta.mesh ?? type}.bin`;
    if (!fs.existsSync(file)) continue;
    const raw = fs.readFileSync(file);
    meshes[type] = decodeMesh(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer, meta);
  }
}
const radians = (degrees: number) => (degrees * Math.PI) / 180;

const cases: [string, Spec][] = fs.readdirSync('public/ready')
  .filter(file => file.endsWith('-3d.json'))
  .map((file): [string, Spec] => [file, readJson(`public/ready/${file}`)])
  .filter(([, spec]) => isKineticSpec(spec.kinetic));
for (let rotorRadiusMm = 48; rotorRadiusMm <= 80; rotorRadiusMm++) {
  for (const bladeCount of [2, 3, 4] as const) cases.push([`helicopter ${rotorRadiusMm} mm, ${bladeCount} blades`, makeHelicopterSpec({ rotorRadiusMm, bladeCount })]);
}
for (const wheelDiameterMm of [90, 110, 120, 140, 160]) cases.push([`ferris wheel ${wheelDiameterMm} mm`, makeFerrisWheelSpec({ wheelDiameterMm })]);

let poses = 0, carried = 0;
for (const [name, spec] of cases) {
  const kinetic = spec.kinetic;
  const built = buildKinetic(spec);
  assert(isKineticSpec(kinetic) && built, `${name}: no moving piece`);
  for (let angle = 0; angle < 360; angle += 15) {
    for (const swing of kinetic.kind === 'ferris-wheel' ? [-25, 0, 25] : [0]) {
      const pose = evaluateKineticPoseAt(spec, kinetic, radians(angle), radians(swing));
      poses++;
      carried += pose.movingBodies.reduce((sum, body) => sum + (body.mountedLeds?.length ?? 0) + (body.mountedParts?.length ?? 0), 0);
      assert.deepEqual(findMountedPartClashes(pose, built.stationaryStructures, parts).map(fault => fault.text), [], `${name} at ${angle} degrees`);
    }
  }
}
assert(carried > 1000, `only ${carried} carried parts checked`);

const helicopter = makeHelicopterSpec({ rotorRadiusMm: 64, bladeCount: 4 });
assert(isKineticSpec(helicopter.kinetic));
const broken = evaluateKineticPoseAt(helicopter, helicopter.kinetic, 0);
const resistor = broken.movingBodies.flatMap(body => body.mountedParts ?? [])[0];
const [x, y, z] = resistor.position;
broken.movingBodies[0].paths.push([[x, y, z - 10], [x, y, z + 10]]);
assert(findMountedPartClashes(broken, [], parts).some(fault => fault.kind === 'through'), 'a wire through a resistor must be caught');

// Proof that a stationary frame wire pushed through a fixed part's real mesh is reported by checkKineticBuildability.
const placedHeli = placeParts(helicopter, parts, meshes);
assert(isKineticSpec(placedHeli.kinetic));
const heliBuilt = buildKinetic(placedHeli);
assert(heliBuilt);
const motor = placedHeli.parts.find(part => part.id === placedHeli.kinetic!.motorPartId);
assert(motor);
const placedParts = placedHeli.parts.map(part => ({
  id: part.id,
  type: part.type,
  pos: part.pos,
  rot: part.rot ?? [0, 0, 0] as [number, number, number],
}));
const cleanFaults = checkKineticBuildability({
  spec: placedHeli,
  kineticSpec: placedHeli.kinetic,
  builtKinetic: heliBuilt,
  partsMeta: parts,
  meshes,
  placedParts,
  routedNets: [],
  supports: [],
  mode: 'full',
}).filter(fault => fault.kind === 'through');
assert.deepEqual(cleanFaults, [], 'clean helicopter frame must have no fixed-part through faults');

const [mx, my, mz] = motor.pos;
heliBuilt.stationaryStructures[0].paths.push([[mx - 10, my, mz + 10], [mx + 10, my, mz + 10]]);
const caughtFrameFaults = checkKineticBuildability({
  spec: placedHeli,
  kineticSpec: placedHeli.kinetic,
  builtKinetic: heliBuilt,
  partsMeta: parts,
  meshes,
  placedParts,
  routedNets: [],
  supports: [],
  mode: 'full',
}).filter(fault => fault.kind === 'through' && fault.parts.includes(motor.id));
assert(caughtFrameFaults.length > 0, 'a frame wire pushed through a fixed part must be reported as kind=through');

console.log(`mounted-clearance: ${cases.length} sculptures clear in ${poses} poses, and wires pushed through a resistor or a fixed part are caught`);
