// Packs and unpacks Built + warm-start routing state into one transferable Float64Array
// so full-build worker answers cross postMessage without cloning thousands of [x, y, z] arrays.
import type { TogetherState } from './engine/negotiate.ts';
import type { BuiltKinetic } from './kinetic/types.ts';
import { buildKinetic } from './kinetic/index.ts';
import { headerMeshIdsForSpec } from './shelf/headers.ts';
import type { Built, ClosePowerRun, Fault, Net, PartMesh, Parts, Spec, V3 } from './types.ts';

type PackedNet = {
  name: string;
  kind: Net['kind'];
  dia: number;
  insulated?: boolean;
  pathLengths: number[];
  jointCount: number;
};

type PackedSupport = {
  dia: number;
  pathLengths: number[];
  jointCount: number;
};

type PackedCachedNet = {
  name: string;
  pinKeys: string[];
  tipCount: number;
  entryCount: number;
  rawPathLengths: number[];
  laidLengthMm: number;
  hadFault: boolean;
};

type PackedTogetherState = {
  style: TogetherState['style'];
  frameParams: TogetherState['frameParams'];
  frameConnectCount: number;
  frameNetIndex: number;
  plusFrameConnectCount: number;
  plusFrameNetIndex: number;
  obbs: TogetherState['obbs'];
  nets: PackedCachedNet[];
  frameRawPathLengths: number[];
  plusFrameRawPathLengths: number[];
};

export type PackedBuilt = {
  parts: Built['parts'];
  nets: PackedNet[];
  heights: Record<string, number>;
  supports: PackedSupport[];
  faults: Fault[];
  closeRuns?: ClosePowerRun[];
  kinetic?: BuiltKinetic;
  timedOut?: boolean;
  work?: Built['work'];
  ms: number;
  together?: PackedTogetherState;
  coords: Float64Array;
};

/** Identity of a circuit's parts, netlist pin connections, style, wire gauge, and kinetic config.
 *  Two specs share an identity only if they wire the exact same pins, so rewired circuits never reuse old routes. */
export function circuitIdentity(spec: Spec): string {
  const parts = spec.parts.map(p => `${p.id}:${p.type}${p.header_pins ? ':hdr' : ''}`).sort().join(',');
  const nets = spec.nets
    .map(n => {
      const pins = n.pins.map(([id, pin]) => `${id}.${pin}`).sort().join('+');
      return `${n.name}${n.insulated ? ':ins' : ''}=${pins}`;
    })
    .sort()
    .join(',');
  const style = String(spec.config?.style ?? 'minimal');
  const dia = String(spec.defaults?.wire_dia_mm ?? 1);
  const kin = spec.kinetic ? JSON.stringify(spec.kinetic) : '';
  return `${style}|${dia}|${parts}|${nets}|${kin}`;
}

/** Part types a moving sculpture mounts itself (blade resistors, seat resistors, small LEDs); they are not in the spec. */
export function kineticMountedPartTypes(spec: Spec): string[] {
  const kinetic = buildKinetic(spec);
  if (!kinetic) return [];
  const types = new Set<string>();
  for (const body of kinetic.restPose.movingBodies) {
    for (const mounted of body.mountedParts ?? []) types.add(mounted.partType);
    for (const led of body.mountedLeds ?? []) if (led.partType) types.add(led.partType);
  }
  return [...types];
}

/** Picks only the part metadata and meshes used by `spec`, skipping types already cached in a worker. */
export function pickCircuitAssets(
  spec: Spec,
  allParts: Parts,
  allMeshes: Record<string, PartMesh>,
  skipTypes?: ReadonlySet<string>,
): { parts: Parts; meshes: Record<string, PartMesh> } {
  const parts: Parts = {};
  const meshes: Record<string, PartMesh> = {};
  const seen = new Set<string>();
  for (const type of [...spec.parts.map(p => p.type), ...kineticMountedPartTypes(spec), ...headerMeshIdsForSpec(spec, allParts)]) {
    if (seen.has(type) || skipTypes?.has(type)) continue;
    seen.add(type);
    if (allParts[type]) parts[type] = allParts[type];
    if (allMeshes[type]) meshes[type] = allMeshes[type];
  }
  return { parts, meshes };
}

function countPathsPoints(paths: readonly V3[][]): number {
  let total = 0;
  for (const path of paths) total += path.length;
  return total;
}

/** Packs all 3D point lists into one flat Float64Array and returns its buffer for zero-copy transfer. */
export function packBuilt(
  built: Built,
  togetherState?: TogetherState,
): { packed: PackedBuilt; transfers: ArrayBuffer[] } {
  let pointCount = 0;
  for (const net of built.nets) {
    pointCount += countPathsPoints(net.paths) + net.joints.length;
  }
  for (const support of built.supports) {
    pointCount += countPathsPoints(support.paths) + support.joints.length;
  }

  let frameRawPaths: V3[][] = [];
  let plusFrameRawPaths: V3[][] = [];
  if (togetherState) {
    pointCount += togetherState.frameConnect.length * 2;
    pointCount += togetherState.plusFrameConnect.length * 2;
    for (const cached of togetherState.nets) {
      pointCount += cached.tips.length + cached.entries.length + countPathsPoints(cached.rawPaths);
    }
    if (togetherState.frameNetIndex >= 0 && togetherState.frameNetIndex < togetherState.nets.length) {
      const frameNet = togetherState.nets[togetherState.frameNetIndex];
      const allFrameRaw = togetherState.rawPathsByName.get(frameNet.name);
      if (allFrameRaw && allFrameRaw.length > frameNet.rawPaths.length) {
        frameRawPaths = allFrameRaw.slice(0, allFrameRaw.length - frameNet.rawPaths.length);
        pointCount += countPathsPoints(frameRawPaths);
      }
    }
    if (togetherState.plusFrameNetIndex >= 0 && togetherState.plusFrameNetIndex < togetherState.nets.length) {
      const plusNet = togetherState.nets[togetherState.plusFrameNetIndex];
      const allPlusRaw = togetherState.rawPathsByName.get(plusNet.name);
      if (allPlusRaw && allPlusRaw.length > plusNet.rawPaths.length) {
        plusFrameRawPaths = allPlusRaw.slice(0, allPlusRaw.length - plusNet.rawPaths.length);
        pointCount += countPathsPoints(plusFrameRawPaths);
      }
    }
  }

  const coords = new Float64Array(pointCount * 3);
  let cursor = 0;
  const writePoint = (point: V3) => {
    coords[cursor++] = point[0];
    coords[cursor++] = point[1];
    coords[cursor++] = point[2];
  };
  const writePaths = (paths: readonly V3[][]): number[] => {
    const lengths: number[] = new Array(paths.length);
    for (let i = 0; i < paths.length; i++) {
      const path = paths[i];
      lengths[i] = path.length;
      for (let j = 0; j < path.length; j++) writePoint(path[j]);
    }
    return lengths;
  };

  const nets: PackedNet[] = built.nets.map(net => {
    const pathLengths = writePaths(net.paths);
    for (const joint of net.joints) writePoint(joint);
    return {
      name: net.name,
      kind: net.kind,
      dia: net.dia,
      ...(net.insulated ? { insulated: true } : {}),
      pathLengths,
      jointCount: net.joints.length,
    };
  });

  const supports: PackedSupport[] = built.supports.map(support => {
    const pathLengths = writePaths(support.paths);
    for (const joint of support.joints) writePoint(joint);
    return {
      dia: support.dia,
      pathLengths,
      jointCount: support.joints.length,
    };
  });

  let together: PackedTogetherState | undefined;
  if (togetherState) {
    for (const [a, b] of togetherState.frameConnect) {
      writePoint(a);
      writePoint(b);
    }
    for (const [a, b] of togetherState.plusFrameConnect) {
      writePoint(a);
      writePoint(b);
    }
    const cachedNets: PackedCachedNet[] = togetherState.nets.map(cached => {
      for (const tip of cached.tips) writePoint(tip);
      for (const entry of cached.entries) writePoint(entry);
      const rawPathLengths = writePaths(cached.rawPaths);
      return {
        name: cached.name,
        pinKeys: cached.pinKeys,
        tipCount: cached.tips.length,
        entryCount: cached.entries.length,
        rawPathLengths,
        laidLengthMm: cached.laidLengthMm,
        hadFault: cached.hadFault,
      };
    });
    const frameRawPathLengths = writePaths(frameRawPaths);
    const plusFrameRawPathLengths = writePaths(plusFrameRawPaths);
    together = {
      style: togetherState.style,
      frameParams: togetherState.frameParams,
      frameConnectCount: togetherState.frameConnect.length,
      frameNetIndex: togetherState.frameNetIndex,
      plusFrameConnectCount: togetherState.plusFrameConnect.length,
      plusFrameNetIndex: togetherState.plusFrameNetIndex,
      obbs: togetherState.obbs,
      nets: cachedNets,
      frameRawPathLengths,
      plusFrameRawPathLengths,
    };
  }

  return {
    packed: {
      parts: built.parts,
      nets,
      heights: built.heights,
      supports,
      faults: built.faults,
      ...(built.closeRuns?.length ? { closeRuns: built.closeRuns } : {}),
      ...(built.kinetic ? { kinetic: built.kinetic } : {}),
      ...(built.timedOut ? { timedOut: true } : {}),
      ...(built.work ? { work: built.work } : {}),
      ms: built.ms,
      together,
      coords,
    },
    transfers: [coords.buffer],
  };
}

/** Restores Built and optional warm-start TogetherState from a packed worker answer. */
export function unpackBuilt(packed: PackedBuilt): { built: Built; togetherState?: TogetherState } {
  const { coords } = packed;
  let cursor = 0;
  const readPoint = (): V3 => [coords[cursor++], coords[cursor++], coords[cursor++]];
  const readPoints = (count: number): V3[] => {
    const out: V3[] = new Array(count);
    for (let i = 0; i < count; i++) out[i] = readPoint();
    return out;
  };
  const readPaths = (lengths: readonly number[]): V3[][] => {
    const out: V3[][] = new Array(lengths.length);
    for (let i = 0; i < lengths.length; i++) out[i] = readPoints(lengths[i]);
    return out;
  };

  const nets: Net[] = packed.nets.map(net => ({
    name: net.name,
    kind: net.kind,
    dia: net.dia,
    ...(net.insulated ? { insulated: true } : {}),
    paths: readPaths(net.pathLengths),
    joints: readPoints(net.jointCount),
  }));

  const supports: Built['supports'] = packed.supports.map(support => ({
    dia: support.dia,
    paths: readPaths(support.pathLengths),
    joints: readPoints(support.jointCount),
  }));

  let togetherState: TogetherState | undefined;
  if (packed.together) {
    const frameConnect: [V3, V3][] = new Array(packed.together.frameConnectCount);
    for (let i = 0; i < packed.together.frameConnectCount; i++) {
      frameConnect[i] = [readPoint(), readPoint()];
    }
    const plusFrameConnect: [V3, V3][] = new Array(packed.together.plusFrameConnectCount);
    for (let i = 0; i < packed.together.plusFrameConnectCount; i++) {
      plusFrameConnect[i] = [readPoint(), readPoint()];
    }
    const cachedNets = packed.together.nets.map(cached => ({
      name: cached.name,
      pinKeys: cached.pinKeys,
      tips: readPoints(cached.tipCount),
      entries: readPoints(cached.entryCount),
      rawPaths: readPaths(cached.rawPathLengths),
      laidLengthMm: cached.laidLengthMm,
      hadFault: cached.hadFault,
    }));
    const frameRawPaths = readPaths(packed.together.frameRawPathLengths);
    const plusFrameRawPaths = readPaths(packed.together.plusFrameRawPathLengths);
    const rawPathsByName = new Map<string, V3[][]>();
    cachedNets.forEach((cached, index) => {
      const fullRaw = index === packed.together!.frameNetIndex && frameRawPaths.length > 0
        ? [...frameRawPaths, ...cached.rawPaths]
        : index === packed.together!.plusFrameNetIndex && plusFrameRawPaths.length > 0
          ? [...plusFrameRawPaths, ...cached.rawPaths]
          : cached.rawPaths;
      rawPathsByName.set(cached.name, fullRaw);
    });
    for (const net of nets) {
      const raw = rawPathsByName.get(net.name);
      if (raw) net.rawPaths = raw;
    }
    togetherState = {
      style: packed.together.style,
      frameParams: packed.together.frameParams,
      frameConnect,
      frameNetIndex: packed.together.frameNetIndex,
      plusFrameConnect,
      plusFrameNetIndex: packed.together.plusFrameNetIndex,
      obbs: packed.together.obbs,
      nets: cachedNets,
      rawPathsByName,
    };
  }

  return {
    built: {
      parts: packed.parts,
      nets,
      heights: packed.heights,
      supports,
      faults: packed.faults,
      ...(packed.closeRuns?.length ? { closeRuns: packed.closeRuns } : {}),
      ...(packed.kinetic ? { kinetic: packed.kinetic } : {}),
      ...(packed.timedOut ? { timedOut: true } : {}),
      ...(packed.work ? { work: packed.work } : {}),
      ms: packed.ms,
    },
    togetherState,
  };
}
