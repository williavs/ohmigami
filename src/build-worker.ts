// Runs full routing and all circuit checks (dangers, power warnings, strength) off the page thread.
import { circuitIdentity, packBuilt, type PackedBuilt } from './build-transfer.ts';
import { closePowerRunNotes, dangers, powerWarnings } from './checks/danger.ts';
import { computePowerBudget } from './checks/power-budget.ts';
import { weakParts } from './checks/strength.ts';
import { build } from './engine/index.ts';
import { getTogetherState } from './engine/negotiate.ts';
import type { Built, PartMesh, Parts, Spec } from './types.ts';

export type FullBuildJob = {
  id: number;
  spec: Spec;
  parts: Parts;
  meshes: Record<string, PartMesh>;
  guideWireDia?: number;
  prebuilt?: Built;
};

export type FullBuildMessage = {
  id: number;
  packed: PackedBuilt;
  dangerMessages: string[];
  weakMessages: string[];
};

const cachedParts: Parts = {};
const cachedMeshes: Record<string, PartMesh> = {};
let lastCircuitSig = '';
let lastBuilt: ReturnType<typeof build> | undefined;

self.onmessage = ({ data }: MessageEvent<FullBuildJob>) => {
  Object.assign(cachedParts, data.parts);
  Object.assign(cachedMeshes, data.meshes);

  const identity = circuitIdentity(data.spec);
  const prev = data.guideWireDia === undefined && !data.prebuilt && identity === lastCircuitSig ? lastBuilt : undefined;
  const built = data.prebuilt ?? build(data.spec, cachedParts, {
    meshes: cachedMeshes,
    mode: 'full',
    arrange: false,
    ...(prev ? { prev } : {}),
  });
  if (data.guideWireDia === undefined && !built.timedOut) {
    lastCircuitSig = identity;
    lastBuilt = built;
  }
  const dangerMessages = dangers(data.spec, built);
  const strengthBuilt = data.guideWireDia === undefined
    ? built
    : {
      ...built,
      nets: built.nets.map(net => ({ ...net, dia: Math.min(net.dia, data.guideWireDia!) })),
      supports: built.supports.map(support => ({ ...support, dia: Math.min(support.dia, data.guideWireDia!) })),
      ...(built.kinetic
        ? { kinetic: { ...built.kinetic, stationaryStructures: built.kinetic.stationaryStructures.map(st => st.material === 'belt' ? st : { ...st, wireDiameterMm: Math.min(st.wireDiameterMm, data.guideWireDia!) }) } }
        : {}),
    };
  const weakMessages = data.guideWireDia === undefined
    ? [
      computePowerBudget(data.spec, built).summaryLine,
      ...closePowerRunNotes(built),
      ...powerWarnings(data.spec, built),
      ...weakParts(data.spec, cachedParts, strengthBuilt),
    ]
    : weakParts(data.spec, cachedParts, strengthBuilt);
  const { packed, transfers } = packBuilt(built, getTogetherState(built));
  const reply: FullBuildMessage = {
    id: data.id,
    packed,
    dangerMessages,
    weakMessages,
  };
  (self as unknown as Worker).postMessage(reply, transfers);
};
