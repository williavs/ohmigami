// Lights and resistors that ride on a moving piece, plus kinetic frames and moving wires against fixed parts:
// no wire may run through a part's real body or touch a lead of another net.
import { placedBox3, rotPt, type Box6 } from '../engine/math.ts';
import { warmMeshBvh, wireMeshOverlap, type SkipLead } from '../engine/mesh.ts';
import { makePartObb, segmentHitsObb, segmentMinDist3 } from '../engine/obb.ts';
import { basePartType } from '../shelf/headers.ts';
import type { Fault, PartMesh, PartMeta, Parts, Spec, V3 } from '../types.ts';
import { rotateAroundAxis } from './geometry.ts';
import { mountedPartPinGeometries } from './loose-ends.ts';
import type { KineticPose, KineticWireGroup } from './types.ts';

const Y_AXIS: V3 = [0, 1, 0];
const MIN_BODY_GAP_MM = 0.3;
const MIN_LEAD_GAP_MM = 0.3;
const THROUGH_VOLUME_LIMIT_MM3 = 0.5;

/** The part's body without its leads: each lead ends where the body starts. */
function bodyWithoutLeads(meta: PartMeta): Box6 {
  const box = [...meta.box] as Box6;
  for (const leg of Object.values(meta.legs ?? {})) {
    const end = leg.pts[leg.pts.length - 1], before = leg.pts[leg.pts.length - 2];
    const into = [0, 1, 2].map(axis => end[axis] - before[axis]);
    const axis = into.reduce((best, step, k) => (Math.abs(step) > Math.abs(into[best]) ? k : best), 0);
    if (into[axis] > 0) box[axis * 2] = Math.max(box[axis * 2], end[axis]);
    else box[axis * 2 + 1] = Math.min(box[axis * 2 + 1], end[axis]);
    // Leads that enter from the side sit on the body's middle line, so the body hangs as far below it as it rises above.
    if (axis !== 2) box[4] = Math.max(box[4], 2 * end[2] - box[5]);
  }
  return box;
}

/** Every wire that runs through a mounted part, or touches one of its leads on another net, in this pose. */
export function findMountedPartClashes(
  pose: KineticPose,
  stationary: KineticWireGroup[],
  partsMeta: Parts,
): Fault[] {
  const faults: Fault[] = [];
  const seen = new Set<string>();
  const report = (fault: Fault) => { if (!seen.has(fault.text)) { seen.add(fault.text); faults.push(fault); } };
  const wires = [...pose.movingBodies, ...stationary];
  for (const carrier of pose.movingBodies) {
    const mounted = [
      ...(carrier.mountedLeds ?? []).map(led => ({ ...led, partType: led.partType ?? 'led', label: led.label ?? 'light' })),
      ...(carrier.mountedParts ?? []),
    ];
    for (const part of mounted) {
      const type = basePartType(part.partType);
      const meta = partsMeta[type];
      if (!meta) continue;
      const rotation = part.rotationDeg ?? [0, 0, 0];
      const localBody = bodyWithoutLeads(meta);
      const body = { ...makePartObb(part.id, part.position, rotation, meta), localBody, worldBody: placedBox3(part.position, rotation, localBody) };
      // The box knows no pendulum swing, so swing the wires back around the part instead.
      const unswing = (point: V3): V3 => part.swingRad ? rotateAroundAxis(point, part.position, Y_AXIS, -part.swingRad) : point;
      const leads = mountedPartPinGeometries(part, partsMeta).used;
      for (const wire of wires) {
        const radius = wire.wireDiameterMm / 2;
        for (const path of wire.paths) {
          for (let i = 1; i < path.length; i++) {
            const a = path[i - 1], b = path[i];
            const at: V3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
            const from = unswing(a), to = unswing(b);
            if (segmentHitsObb(from[0], from[1], from[2], to[0], to[1], to[2], body, radius + MIN_BODY_GAP_MM)) {
              report({ kind: 'through', text: `${wire.label} runs through the ${part.label}.`, nets: wire.netName ? [wire.netName] : [], parts: [], at });
            }
            if (!wire.netName) continue;
            for (const lead of leads) {
              if (!lead.netName || lead.netName === wire.netName) continue;
              const touches = lead.segments.some(([c, d]) =>
                segmentMinDist3(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]) < radius + lead.radiusMm + MIN_LEAD_GAP_MM);
              if (touches) {
                report({ kind: 'short', text: `${wire.label} touches the ${lead.pinName} lead of the ${part.label}.`, nets: [wire.netName, lead.netName], parts: [], at });
              }
            }
          }
        }
      }
    }
  }
  return faults;
}

export type PlacedFixedPart = { id: string; type: string; pos: V3; rot: V3 };

export type PreparedFixedPart = {
  id: string;
  label: string;
  pos: V3;
  rot: V3;
  localBox: Box6;
  worldBox: Box6;
  mesh: PartMesh;
  leadsByNet: Map<string, SkipLead[]>;
};

function pathsBounds(paths: readonly V3[][]): Box6 | null {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  let any = false;
  for (const poly of paths) {
    for (const pt of poly) {
      any = true;
      if (pt[0] < x0) x0 = pt[0];
      if (pt[0] > x1) x1 = pt[0];
      if (pt[1] < y0) y0 = pt[1];
      if (pt[1] > y1) y1 = pt[1];
      if (pt[2] < z0) z0 = pt[2];
      if (pt[2] > z1) z1 = pt[2];
    }
  }
  return any ? [x0, x1, y0, y1, z0, z1] : null;
}

function boundsOverlap(a: Box6, b: Box6, pad: number): boolean {
  return (
    a[0] <= b[1] + pad && b[0] <= a[1] + pad &&
    a[2] <= b[3] + pad && b[2] <= a[3] + pad &&
    a[4] <= b[5] + pad && b[4] <= a[5] + pad
  );
}

/** Precomputes BVHs, world AABBs, and per-net lead polylines for fixed parts so kinetic mesh checks stay fast. */
export function prepareFixedPartMeshes(
  placedParts: readonly PlacedFixedPart[],
  spec: Spec,
  partsMeta: Parts,
  meshes: Record<string, PartMesh>,
): PreparedFixedPart[] {
  const specLabelById = new Map(spec.parts.map(part => [part.id, part.label ?? part.id]));
  const netsByPart = new Map<string, Map<string, string[]>>();
  for (const net of spec.nets) {
    for (const [partId, pinName] of net.pins) {
      let byNet = netsByPart.get(partId);
      if (!byNet) {
        byNet = new Map();
        netsByPart.set(partId, byNet);
      }
      let pins = byNet.get(net.name);
      if (!pins) {
        pins = [];
        byNet.set(net.name, pins);
      }
      pins.push(pinName);
    }
  }

  const prepared: PreparedFixedPart[] = [];
  for (const part of placedParts) {
    const resolvedType = meshes[part.type] ? part.type : basePartType(part.type);
    const meta = partsMeta[part.type] ?? partsMeta[resolvedType];
    const mesh = meshes[part.type] ?? meshes[resolvedType];
    if (!meta || !mesh) continue;
    warmMeshBvh(mesh);

    const toWorld = (localPt: V3): V3 => {
      const rotated = rotPt(part.rot, localPt);
      return [part.pos[0] + rotated[0], part.pos[1] + rotated[1], part.pos[2] + rotated[2]];
    };

    const leadsByNet = new Map<string, SkipLead[]>();
    const partNets = netsByPart.get(part.id);
    if (partNets) {
      for (const [netName, pinNames] of partNets) {
        const leads: SkipLead[] = [];
        for (const pinName of pinNames) {
          const leg = meta.legs?.[pinName];
          if (leg && leg.pts.length >= 2) {
            const worldPts = leg.pts.map(toWorld);
            leads.push({ tip: worldPts[0], pts: worldPts });
            continue;
          }
          const pinEntry = meta.pins.find(([name]) => name === pinName);
          if (!pinEntry) continue;
          const localTip = pinEntry[1];
          const tip = toWorld(localTip);
          const mount = localTip[2] < 0 ? toWorld([localTip[0], localTip[1], 0]) : tip;
          leads.push({ tip, pts: [tip, mount] });
        }
        if (leads.length > 0) leadsByNet.set(netName, leads);
      }
    }

    prepared.push({
      id: part.id,
      label: specLabelById.get(part.id) ?? part.id,
      pos: part.pos,
      rot: part.rot,
      localBox: meta.box,
      worldBox: placedBox3(part.pos, part.rot, meta.box),
      mesh,
      leadsByNet,
    });
  }
  return prepared;
}

/**
 * Checks stationary kinetic frames or moving wire bodies against the real meshes of fixed parts,
 * excusing a net's own leads within 1.5 mm just as circuit wires do in src/engine/index.ts.
 */
export function findFixedPartMeshClashes(
  wires: readonly KineticWireGroup[],
  preparedParts: readonly PreparedFixedPart[],
  opts: { stopAfterFirst?: boolean } = {},
): Fault[] {
  if (preparedParts.length === 0) return [];
  const faults: Fault[] = [];
  const seen = new Set<string>();
  for (const wire of wires) {
    if (wire.material === 'soft' || wire.material === 'belt') continue;
    const wireBox = pathsBounds(wire.paths);
    if (!wireBox) continue;
    const pad = wire.wireDiameterMm * 0.5 + 0.5;
    for (const part of preparedParts) {
      if (!boundsOverlap(wireBox, part.worldBox, pad)) continue;
      const ownLeads = wire.netName ? part.leadsByNet.get(wire.netName) : undefined;
      const hit = wireMeshOverlap(
        wire.paths,
        wire.wireDiameterMm,
        part.pos,
        part.rot,
        part.localBox,
        part.mesh,
        ownLeads,
        undefined,
        undefined,
        THROUGH_VOLUME_LIMIT_MM3,
        0.35,
        false,
      );
      if (hit.volume > THROUGH_VOLUME_LIMIT_MM3) {
        const text = `${wire.label} runs through ${part.label}.`;
        if (!seen.has(text)) {
          seen.add(text);
          faults.push({
            kind: 'through',
            extra: true,
            text,
            nets: wire.netName ? [wire.netName] : [],
            parts: [part.id],
            at: hit.at,
          });
          if (opts.stopAfterFirst) return faults;
        }
      }
    }
  }
  return faults;
}
