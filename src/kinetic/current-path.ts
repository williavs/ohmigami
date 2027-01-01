// Purely geometric metallic-continuity current-path walker for moving lights (helicopter blade lights, Ferris wheel seat lights).
// Walks from supply (+) through touching metal (surface-to-surface <= 0.1 mm), verified slip contacts,
// COB light stick (A -> K), series blade/seat resistor (1 -> 2), return slip bearing, and back to supply (-).
// Zero netlist shortcuts: if any wire end, tab, or resistor leg has a > 0.1 mm gap, the walk fails at that link.
import { rotPt } from '../engine/math.ts';
import { segmentClosest3 } from '../engine/obb.ts';
import { basePartType } from '../shelf/headers.ts';
import type { Built, Parts, Spec, V3 } from '../types.ts';
import {
  mountedPartPinGeometries,
  SURFACE_TOUCH_TOL_MM,
  type WorldPinGeometry,
} from './loose-ends.ts';
import type { KineticPose } from './types.ts';

export type MovingLightPathTrace = {
  ok: boolean;
  lightId: string;
  resistorId: string | null;
  supplyPlusPin: string;
  supplyMinusPin: string;
  forwardHops: string[];
  midHops: string[];
  returnHops: string[];
  failure?: string;
};

type MetalNode = {
  id: string;
  kind: 'wire' | 'pin' | 'mpin';
  bodyId?: string;
  radiusMm: number;
  segments: [V3, V3][];
};

const SUPPLY_PLUS: Record<string, string> = {
  'cell18650-tabs': '+',
  'cell18650-tabs-blue': '+',
  'cell18650-tabs-red': '+',
  'cell18650-protected-tabs': '+',
  'kc-batteryholder-18650': '+',
  'holder-18650-open': '+',
  'af-4090-usbc-breakout': 'VBUS',
  'af-2465-powerboost-1000c': '5V',
  power: '5.0V',
};

const SUPPLY_MINUS: Record<string, string> = {
  'cell18650-tabs': '-',
  'cell18650-tabs-blue': '-',
  'cell18650-tabs-red': '-',
  'cell18650-protected-tabs': '-',
  'kc-batteryholder-18650': '-',
  'holder-18650-open': '-',
  'af-4090-usbc-breakout': 'GND',
  'af-2465-powerboost-1000c': 'GND',
  power: 'GND',
};

function isClosedSeriesPart(type: string): [string, string] | null {
  if (
    type === 'kc-fuseholder-tr5-littel' ||
    type.startsWith('kc-ptc-') ||
    type === 'sf-sw-slide-spdt' ||
    type === 'kc-sw-slide-ck-os102011'
  ) {
    return ['1', '2'];
  }
  return null;
}

function segMinDist(a: V3, b: V3, c: V3, d: V3): number {
  return segmentClosest3(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]).dist;
}

function nodesMinSurfaceGap(a: MetalNode, b: MetalNode): number {
  let best = Infinity;
  for (const [a0, a1] of a.segments) {
    for (const [b0, b1] of b.segments) {
      const gap = segMinDist(a0, a1, b0, b1) - a.radiusMm - b.radiusMm;
      if (gap < best) best = gap;
    }
  }
  return best;
}

function polySegments(poly: V3[]): [V3, V3][] {
  const segs: [V3, V3][] = [];
  for (let i = 1; i < poly.length; i++) segs.push([poly[i - 1], poly[i]]);
  return segs;
}

function fixedPinMetalNode(
  bp: Built['parts'][number],
  pinName: string,
  partsMeta: Parts,
): MetalNode | null {
  const meta = partsMeta[basePartType(bp.type)];
  if (!meta) return null;
  const leg = meta.legs?.[pinName];
  const r = leg?.r ?? 0.3;
  const segs: [V3, V3][] = [];
  if (leg && leg.pts.length >= 2) {
    for (let k = 1; k < leg.pts.length; k++) {
      const wa = rotPt(bp.rot, leg.pts[k - 1]);
      const wb = rotPt(bp.rot, leg.pts[k]);
      segs.push([
        [bp.pos[0] + wa[0], bp.pos[1] + wa[1], bp.pos[2] + wa[2]],
        [bp.pos[0] + wb[0], bp.pos[1] + wb[1], bp.pos[2] + wb[2]],
      ]);
    }
  } else {
    const entry = meta.pins.find(([k]) => k === pinName);
    if (!entry) return null;
    const w = rotPt(bp.rot, entry[1]);
    const wp: V3 = [bp.pos[0] + w[0], bp.pos[1] + w[1], bp.pos[2] + w[2]];
    segs.push([wp, wp]);
  }
  return { id: `pin:${bp.id}:${pinName}`, kind: 'pin', radiusMm: r, segments: segs };
}

function bfsPath(adj: Map<string, Set<string>>, start: string, goal: string): string[] | null {
  if (start === goal) return [start];
  const prev = new Map<string, string | null>([[start, null]]);
  const queue: string[] = [start];
  for (let qi = 0; qi < queue.length; qi++) {
    const cur = queue[qi];
    for (const next of adj.get(cur) ?? []) {
      if (prev.has(next)) continue;
      prev.set(next, cur);
      if (next === goal) {
        const out: string[] = [];
        let x: string | null = goal;
        while (x !== null) {
          out.push(x);
          x = prev.get(x) ?? null;
        }
        return out.reverse();
      }
      queue.push(next);
    }
  }
  return null;
}

/**
 * Walks the physical metal-to-metal current path for every moving light on `built` (evaluated at `pose` or `restPose`).
 * Every hop in the returned trace is either:
 *   - touching metal within `SURFACE_TOUCH_TOL_MM` (0.1 mm surface-to-surface),
 *   - a verified slip-contact bearing/wiper/eyelet within its radial play tolerance, or
 *   - an internal conduction bridge across a closed supply fuse/switch/PTC (with LED sticks & blade/seat resistors walked explicitly).
 */
export function walkMovingLightCurrentPaths(
  spec: Spec,
  built: Built,
  partsMeta: Parts,
  poseOverride?: KineticPose,
): MovingLightPathTrace[] {
  if (!built.kinetic) return [];
  const pose = poseOverride ?? built.kinetic.restPose;

  // Locate supply + and - pins
  let supplyPlusId = '';
  let supplyMinusId = '';
  for (const bp of built.parts) {
    const plus = SUPPLY_PLUS[bp.type];
    const minus = SUPPLY_MINUS[bp.type];
    if (plus && minus) {
      supplyPlusId = `pin:${bp.id}:${plus}`;
      supplyMinusId = `pin:${bp.id}:${minus}`;
      break;
    }
  }
  if (!supplyPlusId || !supplyMinusId) {
    return [{
      ok: false,
      lightId: '*',
      resistorId: null,
      supplyPlusPin: '',
      supplyMinusPin: '',
      forwardHops: [],
      midHops: [],
      returnHops: [],
      failure: 'No supply part found in spec.',
    }];
  }

  const nodes: MetalNode[] = [];
  const nodeById = new Map<string, MetalNode>();
  const addNode = (n: MetalNode) => {
    nodes.push(n);
    nodeById.set(n.id, n);
  };

  // 1. Routed circuit net wires
  for (const net of built.nets) {
    const r = net.dia * 0.5;
    net.paths.forEach((poly, i) => {
      const segs = polySegments(poly);
      if (segs.length) addNode({ id: `net:${net.name}[${i}]`, kind: 'wire', radiusMm: r, segments: segs });
    });
  }

  // 2. Stationary conductive kinetic structures
  for (const st of built.kinetic.stationaryStructures) {
    if (st.material === 'belt' || !st.netName) continue;
    const r = st.wireDiameterMm * 0.5;
    st.paths.forEach((poly, i) => {
      const segs = polySegments(poly);
      if (segs.length) addNode({ id: `stat:${st.id}[${i}]`, kind: 'wire', bodyId: st.id, radiusMm: r, segments: segs });
    });
  }

  // 3. Moving conductive kinetic bodies
  const mountedLights: { id: string; pins: WorldPinGeometry[] }[] = [];
  const mountedResistors: { id: string; pins: WorldPinGeometry[] }[] = [];
  for (const mb of pose.movingBodies) {
    if (mb.material === 'belt') continue;
    const r = mb.wireDiameterMm * 0.5;
    mb.paths.forEach((poly, i) => {
      const segs = polySegments(poly);
      if (segs.length) addNode({ id: `move:${mb.id}[${i}]`, kind: 'wire', bodyId: mb.id, radiusMm: r, segments: segs });
    });
    for (const ml of mb.mountedLeds ?? []) {
      const { used } = mountedPartPinGeometries({ ...ml, partType: ml.partType ?? 'led' }, partsMeta);
      mountedLights.push({ id: ml.id, pins: used });
      for (const pin of used) {
        addNode({ id: `mpin:${ml.id}:${pin.pinName}`, kind: 'mpin', radiusMm: pin.radiusMm, segments: pin.segments });
      }
    }
    for (const mp of mb.mountedParts ?? []) {
      const { used } = mountedPartPinGeometries(mp, partsMeta);
      mountedResistors.push({ id: mp.id, pins: used });
      for (const pin of used) {
        addNode({ id: `mpin:${mp.id}:${pin.pinName}`, kind: 'mpin', radiusMm: pin.radiusMm, segments: pin.segments });
      }
    }
  }

  // 4. Fixed part pins used in spec.nets
  const seenFixedPins = new Set<string>();
  const bpMap = new Map(built.parts.map(bp => [bp.id, bp]));
  for (const snet of spec.nets) {
    for (const [pid, pinName] of snet.pins) {
      const key = `${pid}\0${pinName}`;
      if (seenFixedPins.has(key)) continue;
      seenFixedPins.add(key);
      const bp = bpMap.get(pid);
      if (!bp) continue;
      const n = fixedPinMetalNode(bp, pinName, partsMeta);
      if (n) addNode(n);
    }
  }

  // Build adjacency strictly from physical surface-to-surface touch (<= 0.1 mm)
  const adj = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    let sa = adj.get(a); if (!sa) { sa = new Set(); adj.set(a, sa); }
    let sb = adj.get(b); if (!sb) { sb = new Set(); adj.set(b, sb); }
    sa.add(b);
    sb.add(a);
  };

  // Precompute slip-contact body pairs + their real radial bearing/eyelet bore clearance
  const slipPairTol = new Map<string, number>();
  const addSlipPair = (b1: string, b2: string, tolMm: number) => {
    const key = b1 < b2 ? `${b1}\0${b2}` : `${b2}\0${b1}`;
    slipPairTol.set(key, Math.max(slipPairTol.get(key) ?? 0, tolMm));
  };
  const bodyRadiusById = new Map<string, number>();
  for (const st of built.kinetic.stationaryStructures) bodyRadiusById.set(st.id, st.wireDiameterMm * 0.5);
  for (const mb of pose.movingBodies) bodyRadiusById.set(mb.id, mb.wireDiameterMm * 0.5);
  const allContacts = [...built.kinetic.intentionalContacts, ...(pose.poseContacts ?? [])];
  for (const ic of allContacts) {
    if (ic.kind !== 'slip-contact') continue;
    const matchBearing = built.kinetic.bearings.find(b =>
      Math.hypot(b.center[0] - ic.point[0], b.center[1] - ic.point[1], b.center[2] - ic.point[2]) <= ic.zoneRadiusMm + 1.0,
    );
    const minBodyR = Math.min(bodyRadiusById.get(ic.bodyIds[0]) ?? 0.5, bodyRadiusById.get(ic.bodyIds[1]) ?? 0.5);
    // For a rotating shaft inside a stationary bearing eyelet, radial clearance is innerRadius - drawnShaftRadius (or radialPlayMm)
    const play = matchBearing
      ? (matchBearing.innerRadiusMm > 3.0
          ? matchBearing.radialPlayMm + SURFACE_TOUCH_TOL_MM
          : Math.max(matchBearing.radialPlayMm, matchBearing.innerRadiusMm - minBodyR) + SURFACE_TOUCH_TOL_MM)
      : 0.4;
    addSlipPair(ic.bodyIds[0], ic.bodyIds[1], play);
  }

  // Pairwise geometric surface-to-surface touch check
  for (let i = 0; i < nodes.length; i++) {
    const na = nodes[i];
    for (let j = i + 1; j < nodes.length; j++) {
      const nb = nodes[j];
      // Do not directly short two pins of the same part
      if (na.kind === 'mpin' && nb.kind === 'mpin' && na.id.split(':')[1] === nb.id.split(':')[1]) continue;
      if (na.kind === 'pin' && nb.kind === 'pin' && na.id.split(':')[1] === nb.id.split(':')[1]) continue;
      let tol = SURFACE_TOUCH_TOL_MM;
      if (na.bodyId && nb.bodyId && na.bodyId !== nb.bodyId) {
        const key = na.bodyId < nb.bodyId ? `${na.bodyId}\0${nb.bodyId}` : `${nb.bodyId}\0${na.bodyId}`;
        const slipTol = slipPairTol.get(key);
        if (slipTol !== undefined) tol = Math.max(tol, slipTol);
      }
      if (nodesMinSurfaceGap(na, nb) <= tol) {
        link(na.id, nb.id);
      }
    }
  }

  // Closed stationary supply series components (fuse, closed switch, PTC polyfuse)
  for (const bp of built.parts) {
    const pair = isClosedSeriesPart(bp.type);
    if (!pair) continue;
    const idA = `pin:${bp.id}:${pair[0]}`;
    const idB = `pin:${bp.id}:${pair[1]}`;
    if (nodeById.has(idA) && nodeById.has(idB)) link(idA, idB);
  }

  // Walk each moving light:
  //   1. supply + -> light.A
  //   2. light.K -> resistor leg 1 (or 2)
  //   3. resistor other leg -> supply -
  const traces: MovingLightPathTrace[] = [];
  for (const light of mountedLights) {
    const anodePin = light.pins.find(p => /^(A|anode|\+)$/i.test(p.pinName)) ?? light.pins[0];
    const cathodePin = light.pins.find(p => /^(K|cathode|-)$/i.test(p.pinName)) ?? light.pins[1];
    if (!anodePin || !cathodePin) {
      traces.push({
        ok: false,
        lightId: light.id,
        resistorId: null,
        supplyPlusPin: supplyPlusId,
        supplyMinusPin: supplyMinusId,
        forwardHops: [],
        midHops: [],
        returnHops: [],
        failure: `Light ${light.id} missing A/K pin geometry.`,
      });
      continue;
    }

    const anodeNode = `mpin:${light.id}:${anodePin.pinName}`;
    const cathodeNode = `mpin:${light.id}:${cathodePin.pinName}`;
    const forward = bfsPath(adj, supplyPlusId, anodeNode);
    if (!forward) {
      traces.push({
        ok: false,
        lightId: light.id,
        resistorId: null,
        supplyPlusPin: supplyPlusId,
        supplyMinusPin: supplyMinusId,
        forwardHops: [],
        midHops: [],
        returnHops: [],
        failure: `No continuous touching metal path from ${supplyPlusId} through wiper/slip-ring to ${anodeNode}.`,
      });
      continue;
    }

    // Find which mounted resistor connects to cathodeNode on one leg and to supplyMinusId on the other leg
    let matchedResId: string | null = null;
    let bestMid: string[] | null = null;
    let bestReturn: string[] | null = null;
    for (const res of mountedResistors) {
      if (res.pins.length < 2) continue;
      const p0 = `mpin:${res.id}:${res.pins[0].pinName}`;
      const p1 = `mpin:${res.id}:${res.pins[1].pinName}`;
      for (const [inLeg, outLeg] of [[p0, p1], [p1, p0]] as [string, string][]) {
        const mid = bfsPath(adj, cathodeNode, inLeg);
        if (!mid) continue;
        const ret = bfsPath(adj, outLeg, supplyMinusId);
        if (ret) {
          matchedResId = res.id;
          bestMid = mid;
          bestReturn = ret;
          break;
        }
      }
      if (matchedResId) break;
    }

    if (!matchedResId || !bestMid || !bestReturn) {
      // Distinguish open cathode->resistor vs open resistor->supply return
      let partialRes: string | null = null;
      let partialMid: string[] = [];
      for (const res of mountedResistors) {
        if (res.pins.length < 2) continue;
        const p0 = `mpin:${res.id}:${res.pins[0].pinName}`;
        const p1 = `mpin:${res.id}:${res.pins[1].pinName}`;
        const m0 = bfsPath(adj, cathodeNode, p0);
        const m1 = bfsPath(adj, cathodeNode, p1);
        if (m0 || m1) {
          partialRes = res.id;
          partialMid = (m0 ?? m1)!;
          break;
        }
      }
      traces.push({
        ok: false,
        lightId: light.id,
        resistorId: partialRes,
        supplyPlusPin: supplyPlusId,
        supplyMinusPin: supplyMinusId,
        forwardHops: forward,
        midHops: partialMid,
        returnHops: [],
        failure: partialRes
          ? `Connected ${cathodeNode} to ${partialRes}, but no continuous touching metal return path from ${partialRes} back to ${supplyMinusId}.`
          : `Open circuit at ${cathodeNode}: no continuous touching metal path to any blade/seat resistor.`,
      });
      continue;
    }

    // Verify supply+ does NOT short straight to supply- bypassing the light & resistor
    const directShort = bfsPath(adj, supplyPlusId, supplyMinusId);
    if (directShort) {
      traces.push({
        ok: false,
        lightId: light.id,
        resistorId: matchedResId,
        supplyPlusPin: supplyPlusId,
        supplyMinusPin: supplyMinusId,
        forwardHops: forward,
        midHops: bestMid,
        returnHops: bestReturn,
        failure: `Direct metallic short from ${supplyPlusId} to ${supplyMinusId}: ${directShort.join(' -> ')}.`,
      });
      continue;
    }

    traces.push({
      ok: true,
      lightId: light.id,
      resistorId: matchedResId,
      supplyPlusPin: supplyPlusId,
      supplyMinusPin: supplyMinusId,
      forwardHops: forward,
      midHops: bestMid,
      returnHops: bestReturn,
    });
  }

  return traces;
}
