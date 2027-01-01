// Starting layouts for the menu, using composed layouts when clean and auto-fix otherwise. node tools/prefix.ts [seconds per circuit]
// Reads test/specs (never changed, the parity test needs them) and public/layouts, writes public/ready/<name>.json and public/ready/index.json.
import fs from 'node:fs';
import { dangers } from '../src/checks/danger.ts';
import { weakParts } from '../src/checks/strength.ts';
import { build } from '../src/engine/index.ts';
import { searchFix } from '../src/fix.ts';
import type { PartMesh, Parts, Spec, V3 } from '../src/types.ts';

const secondsEach = Number(process.argv[2] ?? 3), READY = 'public/ready', LAYOUTS = 'public/layouts';
const parts: Parts = JSON.parse(fs.readFileSync('public/parts/index.json', 'utf8'));
const meshes = Object.fromEntries(Object.entries(parts).map(([type, { verts, tris }]): [string, PartMesh] => {
  const file = fs.readFileSync(`public/parts/${type}.bin`), data = file.buffer.slice(file.byteOffset, file.byteOffset + file.length) as ArrayBuffer;
  return [type, { pos: new Float32Array(data, 0, verts * 3), idx: new Uint32Array(data, verts * 12, tris * 3), rgb: new Uint8Array(data, verts * 12 + tris * 12, verts * 3) }];
}));

function placed(spec: Spec): Spec {
  const start = build(spec, parts, { meshes, mode: 'full', arrange: true });
  return {
    ...spec,
    config: { ...spec.config, placed: true },
    parts: spec.parts.map(part => {
      const { pos, rot } = start.parts.find(({ id }) => id === part.id)!;
      return { ...part, pos: [...pos], rot: rot.some(turn => turn) ? [...rot] : [0, 0, 360] };
    }),
  } as Spec;
}

function applySavedLayout(spec: Spec, file: string): Spec | null {
  const layoutPath = `${LAYOUTS}/${file.replace('-3d.json', '')}.minimal.json`;
  if (!fs.existsSync(layoutPath)) return null;
  const saved: { id: string; pos: V3; rot?: V3 }[] = JSON.parse(fs.readFileSync(layoutPath, 'utf8'));
  const byId = new Map(saved.map(p => [p.id, p]));
  if (!spec.parts.every(p => byId.has(p.id))) return null;
  return {
    ...spec,
    config: { ...spec.config, placed: true },
    parts: spec.parts.map(part => {
      const pose = byId.get(part.id)!;
      const rot: V3 = pose.rot && pose.rot.some(v => v !== 0) ? [...pose.rot] : [0, 0, 360];
      return { ...part, pos: [...pose.pos], rot };
    }),
  };
}

fs.mkdirSync(READY, { recursive: true });
const index = fs.readdirSync('test/specs').filter(f => f.endsWith('.json')).sort().map(file => {
  const raw: Spec = JSON.parse(fs.readFileSync(`test/specs/${file}`, 'utf8'));
  const composed = applySavedLayout(raw, file);
  let chosenSpec: Spec;
  let faultsBefore = 0;

  if (composed) {
    const checkBuilt = build(composed, parts, { meshes, mode: 'full', arrange: false });
    if (checkBuilt.faults.length === 0 && dangers(composed, checkBuilt).length === 0) {
      chosenSpec = composed;
    } else {
      const search = searchFix(placed(raw), parts, meshes, secondsEach * 1000);
      let step = search.next(); while (!step.done) step = search.next();
      chosenSpec = step.value.spec;
      faultsBefore = step.value.faultsBefore;
    }
  } else {
    const search = searchFix(placed(raw), parts, meshes, secondsEach * 1000);
    let step = search.next(); while (!step.done) step = search.next();
    chosenSpec = step.value.spec;
    faultsBefore = step.value.faultsBefore;
  }

  const built = build(chosenSpec, parts, { meshes, mode: 'full', arrange: false });
  const entry = {
    name: file.replace('.json', ''),
    faults: built.faults.length,
    dangers: dangers(chosenSpec, built).length,
  };
  const weak = weakParts(chosenSpec, parts, built).length;
  fs.writeFileSync(`${READY}/${file}`, JSON.stringify(chosenSpec));
  console.log(entry.name.padEnd(24), `${faultsBefore} -> ${entry.faults} faults, ${entry.dangers} dangers, ${weak} weak`);
  return entry;
});
// Only clean circuits reach the menu.
fs.writeFileSync(`${READY}/index.json`, JSON.stringify(index.filter(circuit => !circuit.faults && !circuit.dangers), null, 1));
