// From a spec to the finished layout the guide describes, with everything that forbids building it.
import { dangers } from '../checks/danger.ts';
import { APP_NAME } from '../brand.ts';
import { build } from '../engine/index.ts';
import {
  checkKineticGuideModel,
  isKineticSpec,
  kineticGuideModelOf,
  type KineticGuideFault,
  type KineticGuideModel,
} from '../kinetic/index.ts';
import type { Built, Fault, PartMesh, PartMeta, Parts, Spec } from '../types.ts';
import { checkBuildRules, type BuildViolation, type DirectJoin, type LegConnection } from './build-rules.ts';
import { physicalBuild, pinsWithoutWire, tableHeight, wireDiameter, type Piece } from './pieces.ts';
import { distanceBetween } from './vector.ts';
import { plainNetName, plainPartName, plainPinName, plainProblemText } from './words.ts';

export type Design = {
  spec: Spec;
  built: Built;
  meshes: Record<string, PartMesh>;
  pieces: Piece[];
  legConnections: LegConnection[];
  directJoins: DirectJoin[];
  kineticGuide?: KineticGuideModel;
  kineticFaults: KineticGuideFault[];
  violations: BuildViolation[];
  problems: string[];
};
const FULL_TURN: [number, number, number] = [0, 0, 360];             // the engine turns screens by itself at 0, 0, 0

export function decodeMesh(bytes: ArrayBuffer, { verts, tris }: PartMeta): PartMesh {
  return { pos: new Float32Array(bytes, 0, verts * 3), idx: new Uint32Array(bytes, verts * 12, tris * 3), rgb: new Uint8Array(bytes, verts * 12 + tris * 12, verts * 3) };
}

/** A harness file that was never opened in the studio gets its parts arranged once, as the studio does. */
export function placeParts(spec: Spec, parts: Parts, meshes: Record<string, PartMesh>): Spec {
  const defaults = { ...spec.defaults, wire_dia_mm: wireDiameter(spec) };
  if (spec.config?.placed) return { ...spec, defaults };
  const arranged = build(spec, parts, { meshes, mode: 'fast', arrange: true });
  const place = (part: Spec['parts'][number]) => { const { pos, rot } = arranged.parts.find(({ id }) => id === part.id)!; return { ...part, pos, rot: rot.some(degrees => degrees) ? rot : FULL_TURN }; };
  return { ...spec, defaults, config: { ...spec.config, placed: true }, parts: spec.parts.map(place) };
}

export const partLabel = (spec: Spec, id: string) => { const label = spec.parts.find(part => part.id === id)?.label; return label && label !== id ? `${id} (${label})` : id; };

/** The engine names the wire; this adds the place in plain words. */
function withPlace(spec: Spec, built: Built, parts: Parts, { text, at }: Fault): string {
  const clean = plainProblemText(spec, built, text, parts);
  if (!at) return clean;
  const nearest = [...built.parts].sort((a, b) => distanceBetween(a.pos, at) - distanceBetween(b.pos, at))[0];
  return `${clean} Nearest to the ${plainPartName(spec, nearest.id, parts)}.`;
}

/** Expects placed parts. Uses a precomputed full Built when supplied (e.g. from the build worker). */
export function designOf(spec: Spec, parts: Parts, meshes: Record<string, PartMesh>, prebuilt?: Built): Design {
  const built = prebuilt ?? build(spec, parts, { meshes, mode: 'full', arrange: false });
  const { pieces, legConnections, directJoins } = physicalBuild(spec, built, parts);
  const tableZ = tableHeight(built);
  const isKinetic = isKineticSpec(spec.kinetic);
  const kineticGuide = built.kinetic ? kineticGuideModelOf(spec, built.kinetic) : undefined;
  const kineticFaults =
    built.kinetic && kineticGuide?.covered
      ? checkKineticGuideModel(built.kinetic, kineticGuide)
      : [];
  const uncoveredKinetic = isKinetic && (!kineticGuide || !kineticGuide.covered);
  const violations = isKinetic
    ? []
    : checkBuildRules(
        spec,
        built,
        parts,
        meshes,
        pieces,
        legConnections,
        tableZ,
        id => plainPartName(spec, id, parts),
        netName => plainNetName(spec, built, netName, parts, false),
      );
  const problems = [
    ...(built.timedOut ? [`DO NOT BUILD: routing did not finish within the safety limit. Move parts slightly apart and let ${APP_NAME} finish before printing.`] : []),
    ...(uncoveredKinetic ? ['DO NOT BUILD: this sculpture has moving parts and brass bearings. The bend and solder guide does not cover bearings, slip contacts, or drive belts for this sculpture yet.'] : []),
    ...dangers(spec, built).map(text => plainProblemText(spec, built, text, parts)),
    ...built.faults.map(fault => withPlace(spec, built, parts, fault)),
    ...pinsWithoutWire(spec, pieces, legConnections, directJoins).map(({ part, pin }) => {
      const sp = spec.parts.find(p => p.id === part);
      const pinWord = sp ? plainPinName(sp, pin, false) : pin;
      return `No wire reaches ${pinWord} on the ${plainPartName(spec, part, parts)}.`;
    }),
    ...violations.map(v => v.message),
    ...kineticFaults.map(f => f.message),
  ];
  return { spec, built, meshes, pieces, legConnections, directJoins, kineticGuide, kineticFaults, violations, problems };
}
