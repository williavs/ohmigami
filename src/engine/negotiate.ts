import { basePartType } from '../shelf/headers.ts';
import type { Built, BuiltKinetic, BuiltWork, Net, PartMesh, PartMeta, Parts, PinLeg, RouterStyle, Spec, V3 } from '../types.ts';
import { strength } from '../checks/strength.ts';
import type { Box6 } from './math.ts';
import { dist3, rotPt } from './math.ts';
import { wireMeshOverlap } from './mesh.ts';
import type { FrameParams, FrameResult, FrameSegment } from './frame.ts';
import { buildFrame, FLOOR_Z_MM, STYLES } from './frame.ts';
import { alignBendablePinsToNetHeight, cleanBuildablePaths, countBendViolations } from './buildable.ts';
import {
  classifySupplySides,
  edgeKeepApartRateInt,
  KEEP_APART_RATE_SCALE,
  MAX_KEEP_APART_RATE_INT,
  maxParallelCloseLengthMm,
  measureRedBlackProximity,
  OVERHANG_MAX_DZ_MM,
  OVERHANG_XY_GAP_MM,
  parallelKeepApartRateInt,
  WANTED_POWER_GAP_MM,
} from './keep-apart.ts';
import type { PartObb } from './obb.ts';
import { makePartObb, pointInObb, rayExitLocalBox, segmentClosest3, segmentHitsObb, segmentMinDist3 } from './obb.ts';
import type { PartLegGroup, RoundObstacleContext, SegmentBoxGroup } from './round.ts';
import {
  countRawBends,
  dist3Mm,
  pathsLengthMm,
  roundSingleNetPaths,
  simplifyRawPolyline,
  stretchNetPaths,
} from './round.ts';

export { STYLES } from './frame.ts';

/** Single plain object holding every routing cost weight so look/tuning stays in one place. */
export type RouterWeights = {
  lengthPerMm: number;
  bendCost: number;
  offPlaneMult: number;
  heightChangeMult: number;
  contestedMult: number;
  contestedAdd: number;
  historyStep: number;
  foreignLegCost: number;
  reuseDiscount: number;
  parallelDiscount: number;
  alignBendDiscount: number;
};

export const DEFAULT_WEIGHTS: RouterWeights = {
  lengthPerMm: 1.0,
  bendCost: 10.0,
  offPlaneMult: 1.25,
  heightChangeMult: 1.0,
  contestedMult: 1.0,
  contestedAdd: 2.0,
  historyStep: 0.4,
  foreignLegCost: 60.0,
  reuseDiscount: 0.80,
  parallelDiscount: 0.94,
  alignBendDiscount: 0.90,
};

export type PlacedPartInput = {
  id: string;
  type: string;
  pos: V3;
  rot: V3;
  meta: PartMeta | undefined;
};

export type UsableNetInput = {
  name: string;
  kind: Net['kind'];
  resolvedRefs: [string, string][];
  tips: V3[];
};

export type TogetherInput = {
  spec: Spec;
  partsMeta: Parts;
  meshes?: Record<string, PartMesh>;
  placedParts: PlacedPartInput[];
  usableNets: UsableNetInput[];
  supports: Built['supports'];
  sweptObbs?: PartObb[];
  kineticSegments?: FrameSegment[];
  builtKinetic?: BuiltKinetic;
  wireDiaMm: number;
  leadLenMm: number;
  minMetalGapMm: number;
  jointRadiusMm: number;
  mode: 'full' | 'fast';
  style: RouterStyle;
  prevBuilt?: Built;
  weights?: Partial<RouterWeights>;
  /** Skip Stage 9 strength bracing during internal layout-search trials (final build always strengthens). */
  skipStrengthen?: boolean;
  /** True when the engine already detected overlapping part bodies (routing cannot separate bodies). */
  hasBodyOverlap?: boolean;
  /** Wanted surface-to-surface gap (mm) between opposite supply-side wires. Set 0 to switch off. */
  keepApartGapMm?: number;
};

export type TogetherNetResult = {
  name: string;
  kind: Net['kind'];
  dia: number;
  paths: V3[][];
  rawPaths: V3[][];
  joints: V3[];
};

export type RouteWorkCounts = {
  keepApartEdgeChecks: number;
  netsRouted: number;
  netsRounded: number;
};

export type TogetherResult = {
  nets: TogetherNetResult[];
  heights: Record<string, number>;
  state: TogetherState;
  timedOut?: boolean;
  work: BuiltWork;
  counts: RouteWorkCounts;
};

type PitchPair = {
  partId: string;
  pinA: string;
  pinB: string;
  tipA: V3;
  tipB: V3;
  pitchMm: number;
  netA: number;
  netB: number;
};

type PinInfo = {
  partId: string;
  partType: string;
  pinName: string;
  key: string;
  tip: V3;
  entry: V3;
  origEntry: V3;
  needsStub: boolean;
  isLegExtension?: boolean;
  doorDirs: V3[];
  solderLine: V3[];                                             // the bare metal a wire may meet, as the final check measures it
  legs: FrameSegment[];
  netIndex: number;
};

type CachedNetState = {
  name: string;
  pinKeys: string[];
  tips: V3[];
  entries: V3[];
  rawPaths: V3[][];
  laidLengthMm: number;
  hadFault: boolean;
};

type FastNetCache = {
  rawBox: Box6;
  validatedClear: boolean;
  roundedRouted?: V3[][];
  roundedJoints?: V3[];
  roundedBox?: Box6;
};

type FastRouteCache = {
  cachedFrame: FrameResult;
  supportSig: string;
  cleanPairwise: boolean;
  pinLegBoxesByPart: Map<string, Box6>;
  netsByName: Map<string, FastNetCache>;
};

export type TogetherState = {
  style: RouterStyle;
  frameParams: FrameParams | null;
  frameConnect: [V3, V3][];
  frameNetIndex: number;
  plusFrameConnect: [V3, V3][];
  plusFrameNetIndex: number;
  obbs: { id: string; pos: V3; rot: V3; worldBody: Box6 }[];
  nets: CachedNetState[];
  rawPathsByName: Map<string, V3[][]>;
};

const TOGETHER_STATE_CACHE = new WeakMap<Built, TogetherState>();
const FAST_ROUTE_CACHE = new WeakMap<TogetherState, FastRouteCache>();

export function storeTogetherState(built: Built, state: TogetherState): void {
  TOGETHER_STATE_CACHE.set(built, state);
}

export function getTogetherState(built: Built): TogetherState | undefined {
  return TOGETHER_STATE_CACHE.get(built);
}

/** Mark which nets had faults after the engine's fault checks finish so calm dragging knows to fix them. */
export function recordTogetherFaults(built: Built, faultyNetNames: Set<string>): void {
  const state = TOGETHER_STATE_CACHE.get(built);
  if (!state) return;
  for (const cachedNet of state.nets) {
    cachedNet.hadFault = faultyNetNames.has(cachedNet.name);
  }
}

/** Pre-rounded paths for a 'together' build (used to count bends before arc rounding). */
export function getPreRoundPaths(built: Built): Map<string, V3[][]> | undefined {
  return TOGETHER_STATE_CACHE.get(built)?.rawPathsByName;
}

const BODY_WALL_CLEAR_MM = 0.30;
const VALIDATE_BODY_CLEAR_MM = 0.50;
const DOOR_EXIT_EXTRA_MM = 0.08;
const TILTED_STUB_MAX_MM = 1.5;
const TILT_RAMP_SLOPE = 3.5;
const STRETCH_MAX_RATIO = 1.25;
const FAST_STRETCH_MAX_RATIO = 3.0;
const FULL_REPLACE_RATIO = 0.85;
const BEND_SCORE_MM = 5.0;
const EVEN_PITCH_MM = 2.54;
const PARALLEL_PITCH_MIN_MM = 2.0;
const PARALLEL_PITCH_MAX_MM = 3.0;
const FAST_BUDGET_MS = 6;
const FULL_SAFETY_MS = 20_000;
const FULL_MAX_ASTAR_POPS = 300_000;
const FULL_MAX_TOTAL_POPS = 2_800_000;
const FULL_LARGE_MAX_ASTAR_POPS = 140_000;
const FULL_LARGE_MAX_TOTAL_POPS = 700_000;
const KINETIC_MAX_ASTAR_POPS = 800_000;
const KINETIC_MAX_TOTAL_POPS = 3_600_000;
const TRIAL_MAX_ASTAR_POPS = 120_000;
const TRIAL_MAX_TOTAL_POPS = 500_000;
const FULL_CLEAN_MAX_CHECKS = 900;
const FULL_CLEAN_LARGE_MAX_CHECKS = 200;
const FULL_STRENGTH_MAX_EVALS = 140;
const FULL_STRENGTH_LARGE_MAX_EVALS = 10;
const FULL_STRENGTH_MAX_GND_TRIES = 16;
const FULL_STRENGTH_MAX_SUP_TRIES = 12;
const FAST_MAX_ROUNDS = 10;
const FULL_MAX_ROUNDS = 36;
const FAST_STUCK_LIMIT = 3;
const FULL_STUCK_LIMIT = 5;
const PITCH_ZONE_RADIUS_MM = 2.6;
const FAST_REUSE_DISCOUNT = 0.62;
const BOARD_PAD_RADIUS_MM = 0.8;
const DEFAULT_LEG_RADIUS_MM = 0.3;
const GND_POWER_PIN_NAMES = new Set(['GND', 'GND1', 'GND2', 'VSS', '0V']);

function round4(value: number): number {
  return Math.round(value * 1e4) / 1e4;
}

function isAxisAlignedUnit(vec: V3): boolean {
  return Math.max(Math.abs(vec[0]), Math.abs(vec[1]), Math.abs(vec[2])) > 0.999;
}

function snapAxisDir(vec: V3): V3 {
  const ax = Math.abs(vec[0]), ay = Math.abs(vec[1]), az = Math.abs(vec[2]);
  if (ax >= ay && ax >= az) return [vec[0] >= 0 ? 1 : -1, 0, 0];
  if (ay >= az) return [0, vec[1] >= 0 ? 1 : -1, 0];
  return [0, 0, vec[2] >= 0 ? 1 : -1];
}

function normalize3(vec: V3): V3 {
  const len = Math.hypot(vec[0], vec[1], vec[2]);
  if (len < 1e-9) return [0, 0, -1];
  return [vec[0] / len, vec[1] / len, vec[2] / len];
}

function adjustProceduralPoint(pt: V3, leadLenMm: number): V3 {
  if (pt[2] === -5.0) return [pt[0], pt[1], -leadLenMm];
  if (pt[2] === 0.0 && Math.abs(pt[1]) === 7.0) {
    return [pt[0], Math.sign(pt[1]) * (2.0 + leadLenMm), 0.0];
  }
  return pt;
}

function localPinsForPart(meta: PartMeta, leadLenMm: number): [string, V3][] {
  if (leadLenMm === 5.0 || meta.footprint !== undefined) return meta.pins;
  return meta.pins.map(([name, pt]) => [name, adjustProceduralPoint(pt, leadLenMm)]);
}

function localLegForPin(meta: PartMeta, partType: string, pinName: string, leadLenMm: number): PinLeg | null {
  if (!meta.legs) return null;
  let leg = meta.legs[pinName];
  if (!leg && partType === 'power') {
    leg = GND_POWER_PIN_NAMES.has(pinName.toUpperCase()) ? meta.legs['GND'] : meta.legs['5.0V'];
  }
  if (!leg) return null;
  if (leadLenMm === 5.0 || meta.footprint !== undefined) return leg;
  return { r: leg.r, pts: leg.pts.map(pt => adjustProceduralPoint(pt, leadLenMm)) };
}

function outwardFaceNormal(localPt: V3, box: Box6): V3 {
  const faces: [number, V3][] = [
    [Math.abs(localPt[0] - box[0]), [-1, 0, 0]],
    [Math.abs(localPt[0] - box[1]), [1, 0, 0]],
    [Math.abs(localPt[1] - box[2]), [0, -1, 0]],
    [Math.abs(localPt[1] - box[3]), [0, 1, 0]],
    [Math.abs(localPt[2] - box[4]), [0, 0, -1]],
    [Math.abs(localPt[2] - box[5]), [0, 0, 1]],
  ];
  faces.sort((a, b) => a[0] - b[0]);
  return faces[0][1];
}

function localOutwardDirs(meta: PartMeta, partType: string, pinName: string, localTip: V3, localBody: Box6, leadLenMm: number): V3[] {
  if (meta.display) return [[0, 0, -1]];
  if (meta.exit_style === 'vertical') return [[0, 0, -1], [0, 0, 1]];
  const leg = localLegForPin(meta, partType, pinName, leadLenMm);
  if (leg && leg.pts.length >= 2) {
    const tip = leg.pts[0];
    const inward = leg.pts[1];
    return [normalize3([tip[0] - inward[0], tip[1] - inward[1], tip[2] - inward[2]])];
  }
  return [outwardFaceNormal(localTip, localBody)];
}

const OWN_BODY_VOLUME_TOLERANCE_MM3 = 0.5;                       // the same as the final check in index.ts

/** A wire soldered to a part may touch that part at the lead only: true when this piece runs on into the part's real body. */
function entersOwnBody(start: V3, end: V3, wireDiaMm: number, obb: PartObb, ownPins: PinInfo[]): boolean {
  if (!obb.surface || !segmentHitsObb(start[0], start[1], start[2], end[0], end[1], end[2], obb, wireDiaMm * 0.5)) return false;
  const leads = ownPins.map(pin => ({ tip: pin.tip, pts: pin.solderLine }));
  return wireMeshOverlap([[start, end]], wireDiaMm, obb.pos, obb.rot, obb.surface.box, obb.surface.mesh, leads, undefined, undefined, OWN_BODY_VOLUME_TOLERANCE_MM3, 0.35).volume > OWN_BODY_VOLUME_TOLERANCE_MM3;
}

/** Per part shape: which ways out of each pin are open. Turning or moving the part does not change them. */
const OPEN_DOORS = new WeakMap<PartMesh, Map<string, boolean[]>>();

/** Ways out of a pin that do not run through the part's own body; all of them when every way is blocked. */
function openDoors(pin: PinInfo, localTip: V3, obb: PartObb, wireDiaMm: number): V3[] {
  if (!obb.surface) return pin.doorDirs;
  let known = OPEN_DOORS.get(obb.surface.mesh);
  if (!known) OPEN_DOORS.set(obb.surface.mesh, known = new Map());
  const key = `${pin.pinName} ${localTip} ${wireDiaMm}`;
  let isOpen = known.get(key);
  if (!isOpen) {
    const [x0, x1, y0, y1, z0, z1] = obb.surface.box;
    const reach = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
    isOpen = pin.doorDirs.map(dir => !entersOwnBody(pin.tip, [pin.tip[0] + dir[0] * reach, pin.tip[1] + dir[1] * reach, pin.tip[2] + dir[2] * reach], wireDiaMm, obb, [pin]));
    known.set(key, isOpen);
  }
  return isOpen.includes(true) ? pin.doorDirs.filter((_, index) => isOpen[index]) : pin.doorDirs;
}

/** Stage 1: build oriented body boxes and world pin geometry (including along-leg exit stubs for tilted poses). */
function collectPartsAndPins(
  input: TogetherInput,
): { obbs: PartObb[]; obbById: Map<string, PartObb>; pins: PinInfo[]; pinByKey: Map<string, PinInfo> } {
  const { placedParts, usableNets, meshes, leadLenMm, wireDiaMm } = input;
  const wireRadiusMm = wireDiaMm * 0.5;
  const wallMarginMm = wireRadiusMm + BODY_WALL_CLEAR_MM;

  const netOfPin = new Map<string, number>();
  const wantedPinsByPart = new Map<string, string[]>();
  for (let netIdx = 0; netIdx < usableNets.length; netIdx++) {
    for (const [partId, pinName] of usableNets[netIdx].resolvedRefs) {
      netOfPin.set(`${partId}\0${pinName}`, netIdx);
      let list = wantedPinsByPart.get(partId);
      if (!list) { list = []; wantedPinsByPart.set(partId, list); }
      list.push(pinName);
    }
  }

  const obbs: PartObb[] = [];
  const obbById = new Map<string, PartObb>();
  for (const part of placedParts) {
    if (!part.meta) continue;
    const obb = makePartObb(part.id, part.pos, part.rot, part.meta, meshes?.[part.type]);
    obbs.push(obb);
    obbById.set(part.id, obb);
  }

  const pins: PinInfo[] = [];
  const pinByKey = new Map<string, PinInfo>();

  for (const part of placedParts) {
    if (!part.meta) continue;
    const meta = part.meta;
    const obb = obbById.get(part.id)!;
    const toWorld = (localPt: V3): V3 => {
      const rotated = rotPt(part.rot, localPt);
      return [part.pos[0] + rotated[0], part.pos[1] + rotated[1], part.pos[2] + rotated[2]];
    };

    const pinMap = new Map<string, V3>(localPinsForPart(meta, leadLenMm));
    const wanted = wantedPinsByPart.get(part.id) ?? [];
    if (part.type === 'power') {
      for (const pinName of wanted) {
        if (!pinMap.has(pinName)) {
          const isGnd = GND_POWER_PIN_NAMES.has(pinName.toUpperCase());
          pinMap.set(pinName, [isGnd ? 1.27 : -1.27, 0, -leadLenMm]);
        }
      }
    }

    const isHoleBoard = meta.exit_style === 'vertical';
    const boardNormal = rotPt(part.rot, [0, 0, 1]);

    for (const [pinName, localTip] of pinMap) {
      const key = `${part.id}\0${pinName}`;
      const netIndex = netOfPin.get(key) ?? -1;
      const tip = toWorld(localTip);

      const solderLeg = localLegForPin(meta, part.type, pinName, leadLenMm);
      const solderLine = solderLeg && solderLeg.pts.length >= 2 ? solderLeg.pts.map(toWorld) : [tip, localTip[2] < 0 ? toWorld([localTip[0], localTip[1], 0]) : tip];
      let legs: FrameSegment[];
      if (isHoleBoard) {
        const padHalf = 0.6;
        legs = [{
          start: [tip[0] - boardNormal[0] * padHalf, tip[1] - boardNormal[1] * padHalf, tip[2] - boardNormal[2] * padHalf],
          end: [tip[0] + boardNormal[0] * padHalf, tip[1] + boardNormal[1] * padHalf, tip[2] + boardNormal[2] * padHalf],
          radiusMm: BOARD_PAD_RADIUS_MM,
        }];
      } else {
        const leg = solderLeg;
        if (leg && leg.pts.length >= 2) {
          legs = [];
          for (let idx = 0; idx < leg.pts.length - 1; idx++) {
            legs.push({ start: toWorld(leg.pts[idx]), end: toWorld(leg.pts[idx + 1]), radiusMm: leg.r });
          }
        } else {
          legs = [{ start: tip, end: tip, radiusMm: DEFAULT_LEG_RADIUS_MM }];
        }
      }

      const localOuts = localOutwardDirs(meta, part.type, pinName, localTip, obb.localBody, leadLenMm);
      const worldOuts = localOuts.map(dir => normalize3(rotPt(part.rot, dir)));
      const tipInsideOwn = pointInObb(tip, obb, wallMarginMm);
      const allAxisAligned = worldOuts.every(isAxisAlignedUnit);

      let entry: V3 = tip;
      let needsStub = false;
      let doorDirs: V3[] = [];

      if (allAxisAligned && !tipInsideOwn) {
        // Standard upright or 90-degree-turned radial part: tip is already clear of the body.
        entry = tip;
      } else if (allAxisAligned && tipInsideOwn) {
        // Axis-aligned board, display, ky040, or 18650: A* exits straight out along the leg/hole via doors.
        entry = tip;
        doorDirs = worldOuts.map(snapAxisDir);
      } else {
        // Tilted part (non-90-degree pose): leave strictly along the leg via a smooth stub onto the grid.
        const maxAxis = Math.max(Math.abs(worldOuts[0][0]), Math.abs(worldOuts[0][1]), Math.abs(worldOuts[0][2]));
        const tiltSin = Math.sqrt(Math.max(0, 1 - maxAxis * maxAxis));
        const smoothStub = Math.min(TILTED_STUB_MAX_MM, tiltSin * TILT_RAMP_SLOPE);

        let chosenEntry: V3 | null = null;
        for (let dirIdx = 0; dirIdx < worldOuts.length && !chosenEntry; dirIdx++) {
          const wDir = worldOuts[dirIdx];
          const lDir = localOuts[dirIdx];
          const exitDist = rayExitLocalBox(localTip, lDir, obb.localBody, wallMarginMm + DOOR_EXIT_EXTRA_MM);
          const baseLen = Math.max(exitDist, smoothStub);
          if (baseLen < 0.05 && !tipInsideOwn) {
            chosenEntry = tip;
            break;
          }
          const candidates = [baseLen, baseLen + 1.5, Math.max(exitDist, 0.5), baseLen + 3.0];
          for (const stubLen of candidates) {
            const cand: V3 = [
              tip[0] + wDir[0] * stubLen,
              tip[1] + wDir[1] * stubLen,
              tip[2] + wDir[2] * stubLen,
            ];
            let blocked = false;
            for (const otherObb of obbs) {
              if (otherObb.id === part.id) {
                if (pointInObb(cand, otherObb, wallMarginMm)) { blocked = true; break; }
              } else if (segmentHitsObb(tip[0], tip[1], tip[2], cand[0], cand[1], cand[2], otherObb, wallMarginMm)) {
                blocked = true;
                break;
              }
            }
            if (!blocked) {
              chosenEntry = cand;
              break;
            }
          }
        }
        if (!chosenEntry) {
          const wDir = worldOuts[0];
          const exitDist = rayExitLocalBox(localTip, localOuts[0], obb.localBody, wallMarginMm + DOOR_EXIT_EXTRA_MM);
          const fallbackLen = Math.max(exitDist, smoothStub);
          chosenEntry = [
            tip[0] + wDir[0] * fallbackLen,
            tip[1] + wDir[1] * fallbackLen,
            tip[2] + wDir[2] * fallbackLen,
          ];
        }
        entry = chosenEntry;
        needsStub = dist3Mm(tip, entry) > 0.02;
      }

      const info: PinInfo = {
        partId: part.id,
        partType: part.type,
        pinName,
        key,
        tip,
        entry,
        origEntry: [entry[0], entry[1], entry[2]],
        needsStub,
        doorDirs,
        solderLine,
        legs,
        netIndex,
      };
      if (netIndex >= 0 && doorDirs.length > 1) info.doorDirs = openDoors(info, localTip, obb, wireDiaMm);
      pins.push(info);
      pinByKey.set(key, info);
    }
  }

  return { obbs, obbById, pins, pinByKey };
}

/** Stage 2: find pin pairs on one part whose fixed pitch is narrower than wire + joints + clearance. */
function findPitchLimitedPairs(
  pins: PinInfo[],
  wireDiaMm: number,
  jointRadiusMm: number,
  minMetalGapMm: number,
): PitchPair[] {
  const wireRadiusMm = wireDiaMm * 0.5;
  const pinJointR = Math.max(jointRadiusMm, wireRadiusMm);
  const pinsByPart = new Map<string, PinInfo[]>();
  for (const pin of pins) {
    let list = pinsByPart.get(pin.partId);
    if (!list) { list = []; pinsByPart.set(pin.partId, list); }
    list.push(pin);
  }

  const pairs: PitchPair[] = [];
  for (const partPins of pinsByPart.values()) {
    for (let i = 0; i < partPins.length; i++) {
      const pinA = partPins[i];
      for (let j = i + 1; j < partPins.length; j++) {
        const pinB = partPins[j];
        if (pinA.netIndex < 0 && pinB.netIndex < 0) continue;
        if (pinA.netIndex >= 0 && pinA.netIndex === pinB.netIndex) continue;
        const pitchMm = dist3Mm(pinA.tip, pinB.tip);
        const legRA = pinA.legs[0]?.radiusMm ?? DEFAULT_LEG_RADIUS_MM;
        const legRB = pinB.legs[0]?.radiusMm ?? DEFAULT_LEG_RADIUS_MM;

        let unavoidableGap: number;
        if (pinA.netIndex >= 0 && pinB.netIndex >= 0) {
          unavoidableGap = Math.min(
            pitchMm - pinJointR - pinJointR,
            pitchMm - wireRadiusMm - wireRadiusMm,
            pitchMm - pinJointR - legRB,
            pitchMm - pinJointR - legRA,
          );
        } else if (pinA.netIndex >= 0) {
          unavoidableGap = Math.min(pitchMm - pinJointR - legRB, pitchMm - wireRadiusMm - legRB);
        } else {
          unavoidableGap = Math.min(pitchMm - pinJointR - legRA, pitchMm - wireRadiusMm - legRA);
        }

        const isLimited = minMetalGapMm <= 0
          ? unavoidableGap <= 1e-6
          : unavoidableGap < minMetalGapMm - 1e-6;
        if (isLimited) {
          pairs.push({
            partId: pinA.partId,
            pinA: pinA.pinName,
            pinB: pinB.pinName,
            tipA: pinA.tip,
            tipB: pinB.tip,
            pitchMm,
            netA: pinA.netIndex,
            netB: pinB.netIndex,
          });
        }
      }
    }
  }
  return pairs;
}

function isPitchExcusedSegPair(
  aStart: V3, aEnd: V3,
  bStart: V3, bEnd: V3,
  distMm: number,
  midX: number, midY: number, midZ: number,
  netA: number,
  netB: number,
  pitchPairs: PitchPair[],
): boolean {
  for (const pair of pitchPairs) {
    if (!((pair.netA === netA && pair.netB === netB) || (pair.netA === netB && pair.netB === netA))) continue;
    if (distMm < pair.pitchMm - 0.05) continue;
    const tipMidX = (pair.tipA[0] + pair.tipB[0]) * 0.5;
    const tipMidY = (pair.tipA[1] + pair.tipB[1]) * 0.5;
    const tipMidZ = (pair.tipA[2] + pair.tipB[2]) * 0.5;
    if (Math.hypot(midX - tipMidX, midY - tipMidY, midZ - tipMidZ) <= PITCH_ZONE_RADIUS_MM) {
      return true;
    }
  }
  return false;
}

function isPitchExcusedLegHit(
  distMm: number,
  midX: number, midY: number, midZ: number,
  netIdx: number,
  foreignPin: PinInfo,
  pitchPairs: PitchPair[],
): boolean {
  for (const pair of pitchPairs) {
    if (pair.partId !== foreignPin.partId) continue;
    if (!((pair.pinB === foreignPin.pinName && pair.netA === netIdx) || (pair.pinA === foreignPin.pinName && pair.netB === netIdx))) continue;
    if (distMm < pair.pitchMm - 0.05) continue;
    const tipMidX = (pair.tipA[0] + pair.tipB[0]) * 0.5;
    const tipMidY = (pair.tipA[1] + pair.tipB[1]) * 0.5;
    const tipMidZ = (pair.tipA[2] + pair.tipB[2]) * 0.5;
    if (Math.hypot(midX - tipMidX, midY - tipMidY, midZ - tipMidZ) <= PITCH_ZONE_RADIUS_MM) {
      return true;
    }
  }
  return false;
}

function extractSegments(paths: V3[][], radiusMm: number): FrameSegment[] {
  const segs: FrameSegment[] = [];
  for (const poly of paths) {
    for (let idx = 0; idx < poly.length - 1; idx++) {
      if (dist3Mm(poly[idx], poly[idx + 1]) > 1e-4) {
        segs.push({ start: poly[idx], end: poly[idx + 1], radiusMm });
      }
    }
  }
  return segs;
}

function extractWireAndTJointSegments(
  paths: V3[][],
  framePaths: V3[][],
  netPins: PinInfo[],
  wireRadiusMm: number,
  jointRadiusMm: number,
): FrameSegment[] {
  const segs = extractSegments(paths, wireRadiusMm);
  if (framePaths.length > 0) {
    for (const seg of extractSegments(framePaths, wireRadiusMm)) segs.push(seg);
  }
  const blobJointR = Math.max(jointRadiusMm, wireRadiusMm * 1.5);
  for (let i = 0; i < paths.length; i++) {
    const poly = paths[i];
    if (poly.length < 2) continue;
    for (const ep of [poly[0], poly[poly.length - 1]]) {
      const isPin = netPins.some(pin => dist3Mm(pin.tip, ep) < 0.05);
      if (!isPin) {
        segs.push({ start: ep, end: ep, radiusMm: blobJointR });
      }
    }
  }
  return segs;
}

function extractNetMetalSegments(
  paths: V3[][],
  framePaths: V3[][],
  netPins: PinInfo[],
  wireRadiusMm: number,
  jointRadiusMm: number,
): FrameSegment[] {
  const segs = extractSegments(paths, wireRadiusMm);
  if (framePaths.length > 0) {
    for (const seg of extractSegments(framePaths, wireRadiusMm)) segs.push(seg);
  }
  const pinJointR = Math.max(jointRadiusMm, wireRadiusMm);
  for (const pin of netPins) {
    segs.push({ start: pin.tip, end: pin.tip, radiusMm: pinJointR });
  }
  // Include T-joint spheres where a polyline endpoint joins another polyline or the frame.
  const blobJointR = Math.max(jointRadiusMm, wireRadiusMm * 1.5);
  for (let i = 0; i < paths.length; i++) {
    const poly = paths[i];
    if (poly.length < 2) continue;
    for (const ep of [poly[0], poly[poly.length - 1]]) {
      const isPin = netPins.some(pin => dist3Mm(pin.tip, ep) < 0.05);
      if (!isPin) {
        segs.push({ start: ep, end: ep, radiusMm: blobJointR });
      }
    }
  }
  return segs;
}

function segmentsClash(
  segsA: FrameSegment[],
  segsB: FrameSegment[],
  minMetalGapMm: number,
  netA: number,
  netB: number,
  pitchPairs: PitchPair[],
): boolean {
  if (segsA.length === 0 || segsB.length === 0) return false;
  const eps = 1e-4;
  // Cheap net-level AABB reject before quadratic segment checks
  let bx0 = Infinity, bx1 = -Infinity, by0 = Infinity, by1 = -Infinity, bz0 = Infinity, bz1 = -Infinity, maxBR = 0;
  for (let j = 0; j < segsB.length; j++) {
    const b = segsB[j];
    const r = b.radiusMm;
    if (r > maxBR) maxBR = r;
    const x0 = b.start[0] < b.end[0] ? b.start[0] : b.end[0];
    const x1 = b.start[0] > b.end[0] ? b.start[0] : b.end[0];
    const y0 = b.start[1] < b.end[1] ? b.start[1] : b.end[1];
    const y1 = b.start[1] > b.end[1] ? b.start[1] : b.end[1];
    const z0 = b.start[2] < b.end[2] ? b.start[2] : b.end[2];
    const z1 = b.start[2] > b.end[2] ? b.start[2] : b.end[2];
    if (x0 < bx0) bx0 = x0; if (x1 > bx1) bx1 = x1;
    if (y0 < by0) by0 = y0; if (y1 > by1) by1 = y1;
    if (z0 < bz0) bz0 = z0; if (z1 > bz1) bz1 = z1;
  }

  for (let i = 0; i < segsA.length; i++) {
    const a = segsA[i];
    const ax0 = a.start[0] < a.end[0] ? a.start[0] : a.end[0];
    const ax1 = a.start[0] > a.end[0] ? a.start[0] : a.end[0];
    const ay0 = a.start[1] < a.end[1] ? a.start[1] : a.end[1];
    const ay1 = a.start[1] > a.end[1] ? a.start[1] : a.end[1];
    const az0 = a.start[2] < a.end[2] ? a.start[2] : a.end[2];
    const az1 = a.start[2] > a.end[2] ? a.start[2] : a.end[2];
    const netPad = a.radiusMm + maxBR + minMetalGapMm;
    if (bx0 > ax1 + netPad || bx1 < ax0 - netPad) continue;
    if (by0 > ay1 + netPad || by1 < ay0 - netPad) continue;
    if (bz0 > az1 + netPad || bz1 < az0 - netPad) continue;
    for (let j = 0; j < segsB.length; j++) {
      const b = segsB[j];
      const pad = a.radiusMm + b.radiusMm + minMetalGapMm;
      if ((b.start[0] > ax1 + pad && b.end[0] > ax1 + pad) || (b.start[0] < ax0 - pad && b.end[0] < ax0 - pad)) continue;
      if ((b.start[1] > ay1 + pad && b.end[1] > ay1 + pad) || (b.start[1] < ay0 - pad && b.end[1] < ay0 - pad)) continue;
      if ((b.start[2] > az1 + pad && b.end[2] > az1 + pad) || (b.start[2] < az0 - pad && b.end[2] < az0 - pad)) continue;
      const closest = segmentClosest3(
        a.start[0], a.start[1], a.start[2], a.end[0], a.end[1], a.end[2],
        b.start[0], b.start[1], b.start[2], b.end[0], b.end[1], b.end[2],
      );
      if (closest.dist - a.radiusMm - b.radiusMm < minMetalGapMm - eps) {
        if (!isPitchExcusedSegPair(a.start, a.end, b.start, b.end, closest.dist, closest.midX, closest.midY, closest.midZ, netA, netB, pitchPairs)) {
          return true;
        }
      }
    }
  }
  return false;
}

/** Validate a single net's candidate raw paths against bodies, foreign legs, supports, and connectivity. */
function validateNetPaths(
  paths: V3[][],
  netIdx: number,
  netPins: PinInfo[],
  allPins: PinInfo[],
  obbs: PartObb[],
  supportSegments: FrameSegment[],
  framePaths: V3[][],
  wireRadiusMm: number,
  minMetalGapMm: number,
  pitchPairs: PitchPair[],
  bodyClearMm = VALIDATE_BODY_CLEAR_MM,
  touchTolMm = 0.08,
): boolean {
  if (paths.length === 0) return false;
  const allPolys = framePaths.length > 0 ? [...paths, ...framePaths] : paths;

  // Precompute per-polyline AABBs once for tip matching and connectivity BFS
  const polyCount = allPolys.length;
  const polyBoxes = new Float64Array(polyCount * 6);
  for (let pIdx = 0; pIdx < polyCount; pIdx++) {
    const poly = allPolys[pIdx];
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let k = 0; k < poly.length; k++) {
      const pt = poly[k];
      if (pt[0] < x0) x0 = pt[0]; if (pt[0] > x1) x1 = pt[0];
      if (pt[1] < y0) y0 = pt[1]; if (pt[1] > y1) y1 = pt[1];
      if (pt[2] < z0) z0 = pt[2]; if (pt[2] > z1) z1 = pt[2];
    }
    const off = pIdx * 6;
    polyBoxes[off] = x0; polyBoxes[off + 1] = x1;
    polyBoxes[off + 2] = y0; polyBoxes[off + 3] = y1;
    polyBoxes[off + 4] = z0; polyBoxes[off + 5] = z1;
  }

  // Verify every pin tip of this net is reached within 0.01 mm and forms one connected component.
  const tipPolyIdx: number[] = [];
  for (const pin of netPins) {
    const tx = pin.tip[0], ty = pin.tip[1], tz = pin.tip[2];
    let found = -1;
    for (let pIdx = 0; pIdx < polyCount; pIdx++) {
      const off = pIdx * 6;
      if (tx < polyBoxes[off] - 0.01 || tx > polyBoxes[off + 1] + 0.01) continue;
      if (ty < polyBoxes[off + 2] - 0.01 || ty > polyBoxes[off + 3] + 0.01) continue;
      if (tz < polyBoxes[off + 4] - 0.01 || tz > polyBoxes[off + 5] + 0.01) continue;
      const poly = allPolys[pIdx];
      for (let sIdx = 0; sIdx < poly.length - 1; sIdx++) {
        const d = segmentMinDist3(
          tx, ty, tz, tx, ty, tz,
          poly[sIdx][0], poly[sIdx][1], poly[sIdx][2], poly[sIdx + 1][0], poly[sIdx + 1][1], poly[sIdx + 1][2],
        );
        if (d < 0.01) { found = pIdx; break; }
      }
      if (found >= 0) break;
    }
    if (found < 0) return false;
    tipPolyIdx.push(found);
  }
  if (tipPolyIdx.length > 1) {
    const visited = new Uint8Array(polyCount);
    const queue = [tipPolyIdx[0]];
    visited[tipPolyIdx[0]] = 1;
    while (queue.length > 0) {
      const curr = queue.pop()!;
      const polyA = allPolys[curr];
      const aOff = curr * 6;
      const ax0 = polyBoxes[aOff] - touchTolMm, ax1 = polyBoxes[aOff + 1] + touchTolMm;
      const ay0 = polyBoxes[aOff + 2] - touchTolMm, ay1 = polyBoxes[aOff + 3] + touchTolMm;
      const az0 = polyBoxes[aOff + 4] - touchTolMm, az1 = polyBoxes[aOff + 5] + touchTolMm;
      for (let other = 0; other < polyCount; other++) {
        if (visited[other]) continue;
        const bOff = other * 6;
        if (polyBoxes[bOff + 1] < ax0 || polyBoxes[bOff] > ax1) continue;
        if (polyBoxes[bOff + 3] < ay0 || polyBoxes[bOff + 2] > ay1) continue;
        if (polyBoxes[bOff + 5] < az0 || polyBoxes[bOff + 4] > az1) continue;
        const polyB = allPolys[other];
        let touches = false;
        outer: for (let i = 0; i < polyA.length - 1; i++) {
          for (let j = 0; j < polyB.length - 1; j++) {
            const d = segmentMinDist3(
              polyA[i][0], polyA[i][1], polyA[i][2], polyA[i + 1][0], polyA[i + 1][1], polyA[i + 1][2],
              polyB[j][0], polyB[j][1], polyB[j][2], polyB[j + 1][0], polyB[j + 1][1], polyB[j + 1][2],
            );
            if (d < touchTolMm) { touches = true; break outer; }
          }
        }
        if (touches) {
          visited[other] = 1;
          queue.push(other);
        }
      }
    }
    if (!tipPolyIdx.every(idx => visited[idx] === 1)) return false;
  }

  const ownPinsByPart = new Map<string, PinInfo[]>();
  for (const pin of netPins) {
    let list = ownPinsByPart.get(pin.partId);
    if (!list) { list = []; ownPinsByPart.set(pin.partId, list); }
    list.push(pin);
  }

  const bodyMargin = wireRadiusMm + bodyClearMm;
  const segs = extractSegments(paths, wireRadiusMm);
  if (segs.length === 0) return true;

  // Net-level AABB for cheap obstacle filtering
  let nx0 = Infinity, nx1 = -Infinity, ny0 = Infinity, ny1 = -Infinity, nz0 = Infinity, nz1 = -Infinity;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const x0 = s.start[0] < s.end[0] ? s.start[0] : s.end[0];
    const x1 = s.start[0] > s.end[0] ? s.start[0] : s.end[0];
    const y0 = s.start[1] < s.end[1] ? s.start[1] : s.end[1];
    const y1 = s.start[1] > s.end[1] ? s.start[1] : s.end[1];
    const z0 = s.start[2] < s.end[2] ? s.start[2] : s.end[2];
    const z1 = s.start[2] > s.end[2] ? s.start[2] : s.end[2];
    if (x0 < nx0) nx0 = x0; if (x1 > nx1) nx1 = x1;
    if (y0 < ny0) ny0 = y0; if (y1 > ny1) ny1 = y1;
    if (z0 < nz0) nz0 = z0; if (z1 > nz1) nz1 = z1;
  }

  const nearObbs: PartObb[] = [];
  for (let i = 0; i < obbs.length; i++) {
    const obb = obbs[i];
    const wb = obb.worldBody;
    if (wb[1] < nx0 - bodyMargin || wb[0] > nx1 + bodyMargin) continue;
    if (wb[3] < ny0 - bodyMargin || wb[2] > ny1 + bodyMargin) continue;
    if (wb[5] < nz0 - bodyMargin || wb[4] > nz1 + bodyMargin) continue;
    nearObbs.push(obb);
  }

  const nearSupports: FrameSegment[] = [];
  for (let i = 0; i < supportSegments.length; i++) {
    const sup = supportSegments[i];
    const pad = wireRadiusMm + sup.radiusMm + minMetalGapMm;
    if ((sup.start[0] > nx1 + pad && sup.end[0] > nx1 + pad) || (sup.start[0] < nx0 - pad && sup.end[0] < nx0 - pad)) continue;
    if ((sup.start[1] > ny1 + pad && sup.end[1] > ny1 + pad) || (sup.start[1] < ny0 - pad && sup.end[1] < ny0 - pad)) continue;
    if ((sup.start[2] > nz1 + pad && sup.end[2] > nz1 + pad) || (sup.start[2] < nz0 - pad && sup.end[2] < nz0 - pad)) continue;
    nearSupports.push(sup);
  }

  const nearForeignLegs: { pin: PinInfo; leg: FrameSegment; x0: number; x1: number; y0: number; y1: number; z0: number; z1: number; pad: number }[] = [];
  for (let i = 0; i < allPins.length; i++) {
    const pin = allPins[i];
    if (pin.netIndex === netIdx) continue;
    const legs = pin.legs;
    for (let li = 0; li < legs.length; li++) {
      const leg = legs[li];
      const pad = wireRadiusMm + leg.radiusMm + minMetalGapMm;
      const lx0 = leg.start[0] < leg.end[0] ? leg.start[0] : leg.end[0];
      const lx1 = leg.start[0] > leg.end[0] ? leg.start[0] : leg.end[0];
      if (lx0 > nx1 + pad || lx1 < nx0 - pad) continue;
      const ly0 = leg.start[1] < leg.end[1] ? leg.start[1] : leg.end[1];
      const ly1 = leg.start[1] > leg.end[1] ? leg.start[1] : leg.end[1];
      if (ly0 > ny1 + pad || ly1 < ny0 - pad) continue;
      const lz0 = leg.start[2] < leg.end[2] ? leg.start[2] : leg.end[2];
      const lz1 = leg.start[2] > leg.end[2] ? leg.start[2] : leg.end[2];
      if (lz0 > nz1 + pad || lz1 < nz0 - pad) continue;
      nearForeignLegs.push({ pin, leg, x0: lx0, x1: lx1, y0: ly0, y1: ly1, z0: lz0, z1: lz1, pad });
    }
  }

  for (let sIdx = 0; sIdx < segs.length; sIdx++) {
    const seg = segs[sIdx];
    const sx0 = seg.start[0] < seg.end[0] ? seg.start[0] : seg.end[0];
    const sx1 = seg.start[0] > seg.end[0] ? seg.start[0] : seg.end[0];
    const sy0 = seg.start[1] < seg.end[1] ? seg.start[1] : seg.end[1];
    const sy1 = seg.start[1] > seg.end[1] ? seg.start[1] : seg.end[1];
    const sz0 = seg.start[2] < seg.end[2] ? seg.start[2] : seg.end[2];
    const sz1 = seg.start[2] > seg.end[2] ? seg.start[2] : seg.end[2];

    // Check part OBBs (a segment at one of this net's own pins on that part is held to the part's real surface instead)
    for (let i = 0; i < nearObbs.length; i++) {
      const obb = nearObbs[i];
      const wb = obb.worldBody;
      if (wb[1] < sx0 - bodyMargin || wb[0] > sx1 + bodyMargin) continue;
      if (wb[3] < sy0 - bodyMargin || wb[2] > sy1 + bodyMargin) continue;
      if (wb[5] < sz0 - bodyMargin || wb[4] > sz1 + bodyMargin) continue;
      const ownPins = ownPinsByPart.get(obb.id);
      if (ownPins?.some(({ tip }) => dist3Mm(seg.start, tip) < 0.05 || dist3Mm(seg.end, tip) < 0.05)) {
        if (entersOwnBody(seg.start, seg.end, wireRadiusMm * 2, obb, ownPins)) return false;
        continue;
      }
      if (segmentHitsObb(seg.start[0], seg.start[1], seg.start[2], seg.end[0], seg.end[1], seg.end[2], obb, bodyMargin)) {
        return false;
      }
    }
    // Check support posts
    for (let i = 0; i < nearSupports.length; i++) {
      const sup = nearSupports[i];
      const pad = wireRadiusMm + sup.radiusMm + minMetalGapMm;
      if ((sup.start[0] > sx1 + pad && sup.end[0] > sx1 + pad) || (sup.start[0] < sx0 - pad && sup.end[0] < sx0 - pad)) continue;
      if ((sup.start[1] > sy1 + pad && sup.end[1] > sy1 + pad) || (sup.start[1] < sy0 - pad && sup.end[1] < sy0 - pad)) continue;
      if ((sup.start[2] > sz1 + pad && sup.end[2] > sz1 + pad) || (sup.start[2] < sz0 - pad && sup.end[2] < sz0 - pad)) continue;
      const d = segmentMinDist3(
        seg.start[0], seg.start[1], seg.start[2], seg.end[0], seg.end[1], seg.end[2],
        sup.start[0], sup.start[1], sup.start[2], sup.end[0], sup.end[1], sup.end[2],
      );
      if (d - wireRadiusMm - sup.radiusMm < minMetalGapMm - 1e-4) return false;
    }
    // Check foreign pin legs
    for (let i = 0; i < nearForeignLegs.length; i++) {
      const item = nearForeignLegs[i];
      const pad = item.pad;
      if (item.x0 > sx1 + pad || item.x1 < sx0 - pad) continue;
      if (item.y0 > sy1 + pad || item.y1 < sy0 - pad) continue;
      if (item.z0 > sz1 + pad || item.z1 < sz0 - pad) continue;
      const leg = item.leg;
      const closest = segmentClosest3(
        seg.start[0], seg.start[1], seg.start[2], seg.end[0], seg.end[1], seg.end[2],
        leg.start[0], leg.start[1], leg.start[2], leg.end[0], leg.end[1], leg.end[2],
      );
      if (closest.dist - wireRadiusMm - leg.radiusMm < minMetalGapMm - 1e-4) {
        if (!isPitchExcusedLegHit(closest.dist, closest.midX, closest.midY, closest.midZ, netIdx, item.pin, pitchPairs)) {
          return false;
        }
      }
    }
  }
  return true;
}

type RoutingGrid = {
  linesX: Float64Array;
  linesY: Float64Array;
  linesZ: Float64Array;
  nx: number;
  ny: number;
  nz: number;
  nxy: number;
  totalNodes: number;
  edgeCount: number;
  wall: Uint8Array;
  here: Uint8Array;
  past: Float32Array;
  nearRun: Uint8Array;
  keepApartPlus: Int16Array;
  keepApartGround: Int16Array;
  bendCountX: Int16Array;
  bendCountY: Int16Array;
  /** Per-edge pin-leg owner: -128=none, -1=unconnected leg, >=0=single netIndex, -2=multiple owners (in legMulti). */
  legOwner: Int8Array;
  legMulti: Map<number, number[]>;
  doorsByNet: Map<number, Set<number>>;
  planeZMask: Uint8Array;
};

const LEG_NONE = -128;
const LEG_MULTI = -2;

/** Reusable typed-array pool to avoid multi-megabyte per-step allocations and GC pauses during dragging. */
const GRID_POOL = {
  wall: new Uint8Array(0),
  here: new Uint8Array(0),
  past: new Float32Array(0),
  nearRun: new Uint8Array(0),
  keepApartPlus: new Int16Array(0),
  keepApartGround: new Int16Array(0),
  legOwner: new Int8Array(0),
  occStamp: new Int32Array(0),
  nearStamp: new Int32Array(0),
  keepApartStampPlus: new Int32Array(0),
  keepApartStampGround: new Int32Array(0),
  occMark: 0,
  nearMark: 0,
  keepApartMarkPlus: 0,
  keepApartMarkGround: 0,
  gCost: new Float64Array(0),
  parent: new Int32Array(0),
  stamp: new Int32Array(0),
  heapF: new Float64Array(1 << 15),
  heapState: new Int32Array(1 << 15),
  mark: 0,
  fastPopsLeft: 0,
  fullPopsUsed: 0,
};

function ensureGridBuffers(edgeCount: number, clearKeepApart = true): void {
  if (GRID_POOL.wall.length < edgeCount) {
    const cap = edgeCount > 250_000
      ? Math.ceil(edgeCount * 1.1)
      : Math.max(edgeCount, GRID_POOL.wall.length * 2, 1 << 16);
    GRID_POOL.wall = new Uint8Array(cap);
    GRID_POOL.here = new Uint8Array(cap);
    GRID_POOL.past = new Float32Array(cap);
    GRID_POOL.nearRun = new Uint8Array(cap);
    GRID_POOL.keepApartPlus = new Int16Array(cap);
    GRID_POOL.keepApartGround = new Int16Array(cap);
    GRID_POOL.legOwner = new Int8Array(cap);
    GRID_POOL.occStamp = new Int32Array(cap);
    GRID_POOL.nearStamp = new Int32Array(cap);
    GRID_POOL.keepApartStampPlus = new Int32Array(cap);
    GRID_POOL.keepApartStampGround = new Int32Array(cap);
    GRID_POOL.occMark = 0;
    GRID_POOL.nearMark = 0;
    GRID_POOL.keepApartMarkPlus = 0;
    GRID_POOL.keepApartMarkGround = 0;
  }
  GRID_POOL.wall.fill(0, 0, edgeCount);
  GRID_POOL.here.fill(0, 0, edgeCount);
  GRID_POOL.past.fill(0, 0, edgeCount);
  GRID_POOL.nearRun.fill(0, 0, edgeCount);
  if (clearKeepApart) {
    GRID_POOL.keepApartPlus.fill(0, 0, edgeCount);
    GRID_POOL.keepApartGround.fill(0, 0, edgeCount);
  }
  GRID_POOL.legOwner.fill(LEG_NONE, 0, edgeCount);
}

function findNearestIndex(arr: Float64Array, value: number): number {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(arr[lo - 1] - value) < Math.abs(arr[lo] - value)) return lo - 1;
  return lo;
}

/** First index i in [0, arr.length] with arr[i] >= value. */
function lowerBound(arr: Float64Array, value: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Last index i in [-1, arr.length - 1] with arr[i] <= value. */
function upperBoundInclusive(arr: Float64Array, value: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

function buildAxisLines(
  axis: 0 | 1 | 2,
  pins: PinInfo[],
  obbs: PartObb[],
  obbById: Map<string, PartObb>,
  frame: FrameResult,
  wireDiaMm: number,
  jointRadiusMm: number,
  minMetalGapMm: number,
  mode: 'full' | 'fast',
  keepApartGapMm: number,
): Float64Array {
  const wireRadiusMm = wireDiaMm * 0.5;
  const pinJointR = Math.max(jointRadiusMm, wireRadiusMm);
  const wallMarginMm = wireRadiusMm + BODY_WALL_CLEAR_MM;
  const hardRaw: number[] = [];

  for (const pin of pins) {
    if (pin.netIndex < 0) continue;
    hardRaw.push(round4(pin.entry[axis]));
    if (pin.doorDirs.length > 0) {
      const obb = obbById.get(pin.partId)!;
      for (const dir of pin.doorDirs) {
        if (Math.abs(dir[axis]) < 0.5) continue;
        // Add a grid line immediately outside the part's world body along the door axis.
        let boundary = dir[axis] > 0
          ? obb.worldBody[axis * 2 + 1] + wallMarginMm + DOOR_EXIT_EXTRA_MM
          : obb.worldBody[axis * 2] - wallMarginMm - DOOR_EXIT_EXTRA_MM;
        if (axis === 2 && frame.frameNetIndex === -1 && boundary < FLOOR_Z_MM + 0.7) {
          boundary = FLOOR_Z_MM + 0.7;
        }
        hardRaw.push(round4(boundary));
      }
    }
  }
  for (const [segA, segB] of frame.connectSegments) {
    hardRaw.push(round4(segA[axis]), round4(segB[axis]));
  }
  if (frame.plusFrame) {
    for (const [segA, segB] of frame.plusFrame.connectSegments) {
      hardRaw.push(round4(segA[axis]), round4(segB[axis]));
    }
  }
  if (axis === 2) {
    hardRaw.push(round4(frame.planesMm[0]), round4(frame.planesMm[1]));
  }

  // Deduplicate hard coordinates within 0.001 mm while NEVER discarding any pin's coordinate.
  hardRaw.sort((a, b) => a - b);
  const out: number[] = [];
  for (const val of hardRaw) {
    if (out.length === 0 || val - out[out.length - 1] > 1e-3) out.push(val);
  }

  const softRaw: number[] = [];
  const offNear = wireRadiusMm + minMetalGapMm + 0.05;
  const offFar = wireRadiusMm * 2 + wireDiaMm + 2 * minMetalGapMm + 0.1;
  for (const obb of obbs) {
    const lo = obb.worldBody[axis * 2];
    const hi = obb.worldBody[axis * 2 + 1];
    softRaw.push(lo - offNear, hi + offNear);
    if (mode === 'full') softRaw.push(lo - offFar, hi + offFar);
  }
  const pinOff = wireRadiusMm + pinJointR + minMetalGapMm + 0.05;
  for (const val of out) {
    softRaw.push(val - pinOff, val + pinOff);
    if (mode === 'full' && axis < 2) {
      softRaw.push(val - EVEN_PITCH_MM, val + EVEN_PITCH_MM);
    }
  }
  const axisSpan = out.length >= 2 ? out[out.length - 1] - out[0] : 0;
  if (mode === 'full' && axis < 2 && keepApartGapMm > 0 && axisSpan < 500) {
    const wideOff = keepApartGapMm + wireDiaMm + 0.5;
    for (const [segA, segB] of frame.connectSegments) {
      if (Math.abs(segA[axis] - segB[axis]) < 0.05) {
        softRaw.push(segA[axis] - wideOff, segA[axis] + wideOff);
      }
    }
  }

  let maxSolidZ = 10;
  for (const obb of obbs) {
    if (obb.worldBody[5] > maxSolidZ) maxSolidZ = obb.worldBody[5];
  }
  const minMergeGap = mode === 'fast' || axisSpan >= 500 ? 1.25 : 0.7;
  const maxSpan = mode === 'fast' ? 12.0 : 6.0;
  const subdivTarget = mode === 'fast' ? 10.0 : 5.0;
  const maxEmptySteps = 12;

  for (const cand of softRaw) {
    if (axis === 2 && (cand < FLOOR_Z_MM + 0.7 || cand > maxSolidZ + 8.0)) continue;
    let tooClose = false;
    for (let idx = 0; idx < out.length; idx++) {
      if (Math.abs(out[idx] - cand) <= minMergeGap) { tooClose = true; break; }
    }
    if (!tooClose) out.push(round4(cand));
  }

  out.sort((a, b) => a - b);
  const totalAxisSpan = out.length >= 2 ? out[out.length - 1] - out[0] : 0;
  const effectiveSubdiv = Math.max(subdivTarget, totalAxisSpan / (mode === 'fast' ? 14 : 22));
  const effectiveMaxSpan = Math.max(maxSpan, effectiveSubdiv * 1.15);
  const subdivided: number[] = out.length > 0 ? [out[0]] : [];
  for (let idx = 1; idx < out.length; idx++) {
    const start = out[idx - 1];
    const end = out[idx];
    const span = end - start;
    if (span > effectiveMaxSpan) {
      const wantedSteps = Math.ceil(span / effectiveSubdiv);
      if (wantedSteps <= maxEmptySteps) {
        const stepSize = span / wantedSteps;
        for (let step = 1; step < wantedSteps; step++) {
          subdivided.push(round4(start + stepSize * step));
        }
      } else {
        // Keep one fine turning line near each end of a huge empty gap, and coarse steps across empty air.
        const innerStart = start + effectiveSubdiv;
        const innerEnd = end - effectiveSubdiv;
        subdivided.push(round4(innerStart));
        const midSteps = Math.max(1, maxEmptySteps - 2);
        const midStepSize = (innerEnd - innerStart) / midSteps;
        for (let step = 1; step < midSteps; step++) {
          subdivided.push(round4(innerStart + midStepSize * step));
        }
        subdivided.push(round4(innerEnd));
      }
    }
    subdivided.push(end);
  }

  return Float64Array.from(subdivided);
}

/** Stage 5: build the uneven 3D orthogonal grid with oriented-box walls, doors, and foreign-leg markers. */
function buildRoutingGrid(
  pins: PinInfo[],
  obbs: PartObb[],
  sweptObbs: PartObb[],
  obbById: Map<string, PartObb>,
  supportSegments: FrameSegment[],
  frame: FrameResult,
  pitchPairs: PitchPair[],
  wireDiaMm: number,
  jointRadiusMm: number,
  minMetalGapMm: number,
  mode: 'full' | 'fast',
  deadlineMs: number,
  keepApartGapMm: number,
): RoutingGrid | null {
  const wireRadiusMm = wireDiaMm * 0.5;
  const pinJointR = Math.max(jointRadiusMm, wireRadiusMm);
  const wallMarginMm = wireRadiusMm + BODY_WALL_CLEAR_MM;
  const linesX = buildAxisLines(0, pins, obbs, obbById, frame, wireDiaMm, jointRadiusMm, minMetalGapMm, mode, keepApartGapMm);
  const linesY = buildAxisLines(1, pins, obbs, obbById, frame, wireDiaMm, jointRadiusMm, minMetalGapMm, mode, keepApartGapMm);
  const linesZ = buildAxisLines(2, pins, obbs, obbById, frame, wireDiaMm, jointRadiusMm, minMetalGapMm, mode, keepApartGapMm);

  const nx = linesX.length, ny = linesY.length, nz = linesZ.length;
  const nxy = nx * ny;
  const totalNodes = nxy * nz;
  const edgeCount = 3 * totalNodes;

  ensureGridBuffers(edgeCount, mode === 'full');
  const wall = GRID_POOL.wall;
  const here = GRID_POOL.here;
  const past = GRID_POOL.past;
  const nearRun = GRID_POOL.nearRun;
  const keepApartPlus = GRID_POOL.keepApartPlus;
  const keepApartGround = GRID_POOL.keepApartGround;
  const legOwner = GRID_POOL.legOwner;
  const legMulti = new Map<number, number[]>();
  const bendCountX = new Int16Array(nx);
  const bendCountY = new Int16Array(ny);

  const planeZMask = new Uint8Array(nz);
  for (let zi = 0; zi < nz; zi++) {
    if (
      Math.abs(linesZ[zi] - frame.planesMm[0]) < 0.02 ||
      Math.abs(linesZ[zi] - frame.planesMm[1]) < 0.02
    ) {
      planeZMask[zi] = 1;
    }
  }

  const lines = [linesX, linesY, linesZ];
  const dims = [nx, ny, nz];
  const strides = [1, nx, nxy];

  const visitEdgesInBox = (
    loX: number, hiX: number,
    loY: number, hiY: number,
    loZ: number, hiZ: number,
    visitor: (edgeIdx: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number) => void,
  ): void => {
    const f0 = lowerBound(linesX, loX);
    const t0 = upperBoundInclusive(linesX, hiX);
    const f1 = lowerBound(linesY, loY);
    const t1 = upperBoundInclusive(linesY, hiY);
    const f2 = lowerBound(linesZ, loZ);
    const t2 = upperBoundInclusive(linesZ, hiZ);
    for (let axis = 0; axis < 3; axis++) {
      const ax0 = axis === 0 ? Math.max(0, f0 - 1) : f0;
      const ax1 = axis === 0 ? Math.min(nx - 2, t0) : t0;
      const ay0 = axis === 1 ? Math.max(0, f1 - 1) : f1;
      const ay1 = axis === 1 ? Math.min(ny - 2, t1) : t1;
      const az0 = axis === 2 ? Math.max(0, f2 - 1) : f2;
      const az1 = axis === 2 ? Math.min(nz - 2, t2) : t2;
      if (ax0 > ax1 || ay0 > ay1 || az0 > az1) continue;
      const edgeBase = axis * totalNodes;
      for (let zi = az0; zi <= az1; zi++) {
        const z1 = linesZ[zi];
        const z2 = axis === 2 ? linesZ[zi + 1] : z1;
        const zOff = zi * nxy;
        for (let yi = ay0; yi <= ay1; yi++) {
          const y1 = linesY[yi];
          const y2 = axis === 1 ? linesY[yi + 1] : y1;
          const yzOff = zOff + yi * nx;
          for (let xi = ax0; xi <= ax1; xi++) {
            const x1 = linesX[xi];
            const x2 = axis === 0 ? linesX[xi + 1] : x1;
            visitor(edgeBase + yzOff + xi, x1, y1, z1, x2, y2, z2);
          }
        }
      }
    }
  };

  // Mark oriented part body walls and 360-deg kinetic swept keepouts
  void deadlineMs;
  const wallObbs = sweptObbs.length > 0 ? [...obbs, ...sweptObbs] : obbs;
  for (const obb of wallObbs) {
    const wb = obb.worldBody;
    visitEdgesInBox(
      wb[0] - wallMarginMm, wb[1] + wallMarginMm,
      wb[2] - wallMarginMm, wb[3] + wallMarginMm,
      wb[4] - wallMarginMm, wb[5] + wallMarginMm,
      (edgeIdx, ax, ay, az, bx, by, bz) => {
        if (segmentHitsObb(ax, ay, az, bx, by, bz, obb, wallMarginMm)) {
          wall[edgeIdx] = 1;
        }
      },
    );
  }

  // Mark support posts as hard walls so no wire ever touches a heavy-part support post
  for (const sup of supportSegments) {
    const pad = wireRadiusMm + sup.radiusMm + minMetalGapMm;
    visitEdgesInBox(
      Math.min(sup.start[0], sup.end[0]) - pad, Math.max(sup.start[0], sup.end[0]) + pad,
      Math.min(sup.start[1], sup.end[1]) - pad, Math.max(sup.start[1], sup.end[1]) + pad,
      Math.min(sup.start[2], sup.end[2]) - pad, Math.max(sup.start[2], sup.end[2]) + pad,
      (edgeIdx, ax, ay, az, bx, by, bz) => {
        const d = segmentMinDist3(ax, ay, az, bx, by, bz, sup.start[0], sup.start[1], sup.start[2], sup.end[0], sup.end[1], sup.end[2]);
        if (d < pad - 1e-5) wall[edgeIdx] = 1;
      },
    );
  }

  // Open own-net doors straight out of encased pins (boards, displays, ky040, cell18650)
  // while never opening an edge that enters a DIFFERENT part's body.
  const doorsByNet = new Map<number, Set<number>>();
  for (const pin of pins) {
    if (pin.netIndex < 0 || pin.doorDirs.length === 0) continue;
    const ownObb = obbById.get(pin.partId)!;
    let ownDoors = doorsByNet.get(pin.netIndex);
    if (!ownDoors) { ownDoors = new Set(); doorsByNet.set(pin.netIndex, ownDoors); }
    const startXi = findNearestIndex(linesX, pin.entry[0]);
    const startYi = findNearestIndex(linesY, pin.entry[1]);
    const startZi = findNearestIndex(linesZ, pin.entry[2]);

    for (const dir of pin.doorDirs) {
      const axis = dir[0] !== 0 ? 0 : dir[1] !== 0 ? 1 : 2;
      const sign = dir[axis] > 0 ? 1 : -1;
      const coord = [startXi, startYi, startZi];
      let nodeIdx = startXi + startYi * nx + startZi * nxy;

      for (let step = 0; step < 40; step++) {
        if (coord[axis] + sign < 0 || coord[axis] + sign >= dims[axis]) break;
        const nextNode = nodeIdx + sign * strides[axis];
        const edgeNode = sign > 0 ? nodeIdx : nextNode;
        const edgeIdx = axis * totalNodes + edgeNode;
        if (!wall[edgeIdx]) break;

        // Verify this edge is blocked by the pin's OWN body, not a foreign part's body
        const ax = linesX[edgeNode % nx];
        const ay = linesY[((edgeNode / nx) | 0) % ny];
        const az = linesZ[(edgeNode / nxy) | 0];
        const bx = axis === 0 ? linesX[(edgeNode % nx) + 1] : ax;
        const by = axis === 1 ? linesY[(((edgeNode / nx) | 0) % ny) + 1] : ay;
        const bz = axis === 2 ? linesZ[((edgeNode / nxy) | 0) + 1] : az;

        let hitsForeign = false;
        for (const other of wallObbs) {
          if (other.id === ownObb.id) continue;
          if (segmentHitsObb(ax, ay, az, bx, by, bz, other, wallMarginMm)) {
            hitsForeign = true;
            break;
          }
        }
        if (hitsForeign) break;

        ownDoors.add(edgeIdx);
        coord[axis] += sign;
        nodeIdx = nextNode;
      }
    }
  }

  // Mark edges near every pin's bare-metal legs, solder-joint sphere, and tilted stub so foreign nets stay clear
  const markLegSegment = (seg: FrameSegment, ownerNet: number, ownerPin: PinInfo): void => {
    const pad = wireRadiusMm + seg.radiusMm + minMetalGapMm;
    const padLimit = pad - 1e-5;
    const padLimitSq = padLimit > 0 ? padLimit * padLimit : 0;
    const s0 = seg.start[0], s1 = seg.start[1], s2 = seg.start[2];
    const e0 = seg.end[0], e1 = seg.end[1], e2 = seg.end[2];
    const sx0 = s0 < e0 ? s0 : e0, sx1 = s0 > e0 ? s0 : e0;
    const sy0 = s1 < e1 ? s1 : e1, sy1 = s1 > e1 ? s1 : e1;
    const sz0 = s2 < e2 ? s2 : e2, sz1 = s2 > e2 ? s2 : e2;
    const dxAbs = sx1 - sx0, dyAbs = sy1 - sy0, dzAbs = sz1 - sz0;
    const isAxisAligned =
      (dyAbs < 1e-7 && dzAbs < 1e-7) ||
      (dxAbs < 1e-7 && dzAbs < 1e-7) ||
      (dxAbs < 1e-7 && dyAbs < 1e-7);

    let pinPitchRules: { otherTip: V3; pitchMm: number }[] | null = null;
    for (let i = 0; i < pitchPairs.length; i++) {
      const pair = pitchPairs[i];
      if (pair.partId !== ownerPin.partId) continue;
      const otherTip = pair.pinA === ownerPin.pinName ? pair.tipB : pair.pinB === ownerPin.pinName ? pair.tipA : null;
      if (!otherTip) continue;
      if (!pinPitchRules) pinPitchRules = [];
      pinPitchRules.push({ otherTip, pitchMm: pair.pitchMm });
    }

    const recordOwner = (edgeIdx: number, d: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number): void => {
      if (pinPitchRules) {
        for (let i = 0; i < pinPitchRules.length; i++) {
          const rule = pinPitchRules[i];
          if (d >= rule.pitchMm - 0.05) {
            const ot = rule.otherTip;
            const nearOther =
              Math.hypot(ax - ot[0], ay - ot[1], az - ot[2]) < 0.35 ||
              Math.hypot(bx - ot[0], by - ot[1], bz - ot[2]) < 0.35;
            if (nearOther) return;
          }
        }
      }
      const prevOwner = legOwner[edgeIdx];
      if (prevOwner === LEG_NONE) {
        legOwner[edgeIdx] = ownerNet;
      } else if (prevOwner === ownerNet) {
        // already recorded
      } else if (prevOwner === LEG_MULTI) {
        const list = legMulti.get(edgeIdx)!;
        if (!list.includes(ownerNet)) list.push(ownerNet);
      } else {
        legOwner[edgeIdx] = LEG_MULTI;
        legMulti.set(edgeIdx, [prevOwner, ownerNet]);
      }
    };

    if (isAxisAligned) {
      const f0 = lowerBound(linesX, sx0 - pad);
      const t0 = upperBoundInclusive(linesX, sx1 + pad);
      const f1 = lowerBound(linesY, sy0 - pad);
      const t1 = upperBoundInclusive(linesY, sy1 + pad);
      const f2 = lowerBound(linesZ, sz0 - pad);
      const t2 = upperBoundInclusive(linesZ, sz1 + pad);
      for (let axis = 0; axis < 3; axis++) {
        const ax0 = axis === 0 ? Math.max(0, f0 - 1) : f0;
        const ax1 = axis === 0 ? Math.min(nx - 2, t0) : t0;
        const ay0 = axis === 1 ? Math.max(0, f1 - 1) : f1;
        const ay1 = axis === 1 ? Math.min(ny - 2, t1) : t1;
        const az0 = axis === 2 ? Math.max(0, f2 - 1) : f2;
        const az1 = axis === 2 ? Math.min(nz - 2, t2) : t2;
        if (ax0 > ax1 || ay0 > ay1 || az0 > az1) continue;
        const edgeBase = axis * totalNodes;
        for (let zi = az0; zi <= az1; zi++) {
          const z1 = linesZ[zi];
          const z2 = axis === 2 ? linesZ[zi + 1] : z1;
          const gZ = z2 < sz0 ? sz0 - z2 : z1 > sz1 ? z1 - sz1 : 0;
          const gZ2 = gZ * gZ;
          if (gZ2 >= padLimitSq) continue;
          const zOff = zi * nxy;
          for (let yi = ay0; yi <= ay1; yi++) {
            const y1 = linesY[yi];
            const y2 = axis === 1 ? linesY[yi + 1] : y1;
            const gY = y2 < sy0 ? sy0 - y2 : y1 > sy1 ? y1 - sy1 : 0;
            const gYZ2 = gZ2 + gY * gY;
            if (gYZ2 >= padLimitSq) continue;
            const yzOff = zOff + yi * nx;
            for (let xi = ax0; xi <= ax1; xi++) {
              const x1 = linesX[xi];
              const x2 = axis === 0 ? linesX[xi + 1] : x1;
              const gX = x2 < sx0 ? sx0 - x2 : x1 > sx1 ? x1 - sx1 : 0;
              const dSq = gYZ2 + gX * gX;
              if (dSq < padLimitSq) {
                recordOwner(edgeBase + yzOff + xi, pinPitchRules ? Math.sqrt(dSq) : 0, x1, y1, z1, x2, y2, z2);
              }
            }
          }
        }
      }
      return;
    }

    visitEdgesInBox(
      sx0 - pad, sx1 + pad,
      sy0 - pad, sy1 + pad,
      sz0 - pad, sz1 + pad,
      (edgeIdx, ax, ay, az, bx, by, bz) => {
        const d = segmentMinDist3(ax, ay, az, bx, by, bz, s0, s1, s2, e0, e1, e2);
        if (d < padLimit) {
          recordOwner(edgeIdx, d, ax, ay, az, bx, by, bz);
        }
      },
    );
  };

  for (const pin of pins) {
    for (const leg of pin.legs) {
      markLegSegment(leg, pin.netIndex, pin);
    }
    if (pin.netIndex >= 0) {
      markLegSegment({ start: pin.tip, end: pin.tip, radiusMm: pinJointR }, pin.netIndex, pin);
    }
    if (pin.needsStub && pin.netIndex >= 0) {
      markLegSegment({ start: pin.tip, end: pin.entry, radiusMm: wireRadiusMm }, pin.netIndex, pin);
    }
  }

  return {
    linesX, linesY, linesZ,
    nx, ny, nz, nxy, totalNodes, edgeCount,
    wall, here, past, nearRun, keepApartPlus, keepApartGround, bendCountX, bendCountY,
    legOwner, legMulti, doorsByNet, planeZMask,
  };
}

let activeKeepApartChecks = 0;

function stampKeepApartSegments(
  grid: RoutingGrid,
  segs: readonly FrameSegment[],
  supplySide: number,
  wireRadiusMm: number,
  wantedGapMm: number,
  delta: 1 | -1,
  fastMode = false,
): void {
  if (wantedGapMm <= 0 || supplySide === 0 || segs.length === 0) return;
  const target = supplySide < 0 ? grid.keepApartPlus : grid.keepApartGround;
  const { linesX, linesY, linesZ, nx, ny, nz, nxy, totalNodes } = grid;
  const lines = [linesX, linesY, linesZ];
  const dims = [nx, ny, nz];

  for (let sIdx = 0; sIdx < segs.length; sIdx++) {
    const seg = segs[sIdx];
    const dx = seg.end[0] - seg.start[0];
    const dy = seg.end[1] - seg.start[1];
    const dz = seg.end[2] - seg.start[2];
    const segLen = Math.hypot(dx, dy, dz);
    if (segLen < 0.25) continue;
    const uX = dx / segLen;
    const uY = dy / segLen;
    const uZ = dz / segLen;
    const sumR = seg.radiusMm + wireRadiusMm;
    const padXY = sumR + wantedGapMm + 0.05;
    const padOverXY = sumR + OVERHANG_XY_GAP_MM + 0.05;
    const padZ = sumR + Math.max(wantedGapMm, OVERHANG_MAX_DZ_MM) + 0.05;

    const minSX = Math.min(seg.start[0], seg.end[0]);
    const maxSX = Math.max(seg.start[0], seg.end[0]);
    const minSY = Math.min(seg.start[1], seg.end[1]);
    const maxSY = Math.max(seg.start[1], seg.end[1]);
    const minSZ = Math.min(seg.start[2], seg.end[2]);
    const maxSZ = Math.max(seg.start[2], seg.end[2]);

    // Fast path for axis-aligned segments (X, Y, or Z, >95% of all routed and frame wires):
    // skips segmentMinDist3 / segmentMinDist2D completely and computes rate once per transverse slice.
    const isAxisX = Math.abs(uX) > 0.999;
    const isAxisY = Math.abs(uY) > 0.999;
    const isAxisZ = Math.abs(uZ) > 0.999;
    if (isAxisZ) {
      const segX = 0.5 * (seg.start[0] + seg.end[0]);
      const segY = 0.5 * (seg.start[1] + seg.end[1]);
      let xf = 0; while (xf < nx && linesX[xf] < segX - padXY) xf++;
      let xt = nx - 1; while (xt >= 0 && linesX[xt] > segX + padXY) xt--;
      let yf = 0; while (yf < ny && linesY[yf] < segY - padXY) yf++;
      let yt = ny - 1; while (yt >= 0 && linesY[yt] > segY + padXY) yt--;
      let zf = 0; while (zf < nz && linesZ[zf] < minSZ) zf++;
      zf = Math.max(0, zf - 1);
      let zt = nz - 1; while (zt >= 0 && linesZ[zt] > maxSZ) zt--;
      zt = Math.min(nz - 2, zt);
      const baseZ = 2 * totalNodes;
      for (let yi = yf; yi <= yt; yi++) {
        const dyC = linesY[yi] - segY;
        for (let xi = xf; xi <= xt; xi++) {
          const xyDist = Math.hypot(linesX[xi] - segX, dyC);
          const xyGap = Math.max(0, xyDist - sumR);
          if (xyGap >= wantedGapMm) continue;
          const fullRate = parallelKeepApartRateInt(xyGap, xyGap, 0, wantedGapMm, 1);
          if (fullRate <= 0) continue;
          const xyOff = baseZ + yi * nx + xi;
          for (let zi = zf; zi <= zt; zi++) {
            const z1 = linesZ[zi], z2 = linesZ[zi + 1];
            const ov = Math.min(z2, maxSZ) - Math.max(z1, minSZ);
            if (ov <= 0.05) continue;
            const rateInt = ov >= z2 - z1 - 1e-4
              ? fullRate
              : parallelKeepApartRateInt(xyGap, xyGap, 0, wantedGapMm, Math.min(1, ov / (z2 - z1)));
            if (rateInt > 0) target[xyOff + zi * nxy] += delta * rateInt;
          }
        }
      }
      continue;
    }
    if (isAxisX || isAxisY) {
      const segZ = 0.5 * (seg.start[2] + seg.end[2]);
      const zLo = segZ - padZ, zHi = segZ + padZ;
      let zf = 0; while (zf < nz && linesZ[zf] < zLo) zf++;
      let zt = nz - 1; while (zt >= 0 && linesZ[zt] > zHi) zt--;

      if (isAxisX) {
        const segY = 0.5 * (seg.start[1] + seg.end[1]);
        let yf = 0; while (yf < ny && linesY[yf] < segY - padXY) yf++;
        let yt = ny - 1; while (yt >= 0 && linesY[yt] > segY + padXY) yt--;
        let xf = 0; while (xf < nx && linesX[xf] < minSX) xf++;
        xf = Math.max(0, xf - 1);
        let xt = nx - 1; while (xt >= 0 && linesX[xt] > maxSX) xt--;
        xt = Math.min(nx - 2, xt);

        // Parallel X edges (axis 0)
        for (let zi = zf; zi <= zt; zi++) {
          const vDz = Math.abs(linesZ[zi] - segZ);
          const zOff = zi * nxy;
          for (let yi = yf; yi <= yt; yi++) {
            const xyDist = Math.abs(linesY[yi] - segY);
            const xyGap = Math.max(0, xyDist - sumR);
            if (xyGap >= wantedGapMm) continue;
            if (vDz > padXY && xyGap > OVERHANG_XY_GAP_MM) continue;
            const surfaceGap = Math.max(0, Math.hypot(xyDist, vDz) - sumR);
            const fullRate = parallelKeepApartRateInt(surfaceGap, xyGap, vDz, wantedGapMm, 1);
            if (fullRate <= 0) continue;
            const yzOff = zOff + yi * nx;
            for (let xi = xf; xi <= xt; xi++) {
              const x1 = linesX[xi], x2 = linesX[xi + 1];
              const ov = Math.min(x2, maxSX) - Math.max(x1, minSX);
              if (ov <= 0.05) continue;
              const rateInt = ov >= x2 - x1 - 1e-4
                ? fullRate
                : parallelKeepApartRateInt(surfaceGap, xyGap, vDz, wantedGapMm, Math.min(1, ov / (x2 - x1)));
              if (rateInt > 0) target[yzOff + xi] += delta * rateInt;
            }
          }
        }
        // Perpendicular Y crossings right over seg (axis 1)
        let yfCross = 0; while (yfCross < ny && linesY[yfCross] < segY - padOverXY) yfCross++;
        yfCross = Math.max(0, yfCross - 1);
        let ytCross = ny - 1; while (ytCross >= 0 && linesY[ytCross] > segY + padOverXY) ytCross--;
        ytCross = Math.min(ny - 2, ytCross);
        let xfCross = 0; while (xfCross < nx && linesX[xfCross] < minSX - padOverXY) xfCross++;
        let xtCross = nx - 1; while (xtCross >= 0 && linesX[xtCross] > maxSX + padOverXY) xtCross--;
        const baseY = totalNodes;
        for (let zi = zf; zi <= zt; zi++) {
          const vDz = Math.abs(linesZ[zi] - segZ);
          if (vDz > padXY) continue;
          const clearZ = vDz - sumR;
          const crossRate = clearZ >= 2.0
            ? Math.round(0.35 * KEEP_APART_RATE_SCALE)
            : Math.round((0.8 + 2.4 * Math.max(0, 1 - clearZ / 2.0)) * KEEP_APART_RATE_SCALE);
          if (crossRate <= 0) continue;
          const zOff = baseY + zi * nxy;
          for (let yi = yfCross; yi <= ytCross; yi++) {
            const y1 = linesY[yi], y2 = linesY[yi + 1];
            const dyC = segY < y1 ? y1 - segY : segY > y2 ? segY - y2 : 0;
            if (dyC > padOverXY) continue;
            const yzOff = zOff + yi * nx;
            for (let xi = xfCross; xi <= xtCross; xi++) {
              const x1 = linesX[xi];
              const dxC = x1 < minSX ? minSX - x1 : x1 > maxSX ? x1 - maxSX : 0;
              if (Math.hypot(dxC, dyC) - sumR > OVERHANG_XY_GAP_MM) continue;
              if (Math.hypot(dxC, dyC, vDz) - sumR >= wantedGapMm - 1e-4) continue;
              target[yzOff + xi] += delta * crossRate;
            }
          }
        }
      } else {
        // isAxisY
        const segX = 0.5 * (seg.start[0] + seg.end[0]);
        let xf = 0; while (xf < nx && linesX[xf] < segX - padXY) xf++;
        let xt = nx - 1; while (xt >= 0 && linesX[xt] > segX + padXY) xt--;
        let yf = 0; while (yf < ny && linesY[yf] < minSY) yf++;
        yf = Math.max(0, yf - 1);
        let yt = ny - 1; while (yt >= 0 && linesY[yt] > maxSY) yt--;
        yt = Math.min(ny - 2, yt);

        // Parallel Y edges (axis 1)
        const baseY = totalNodes;
        for (let zi = zf; zi <= zt; zi++) {
          const vDz = Math.abs(linesZ[zi] - segZ);
          const zOff = baseY + zi * nxy;
          for (let xi = xf; xi <= xt; xi++) {
            const xyDist = Math.abs(linesX[xi] - segX);
            const xyGap = Math.max(0, xyDist - sumR);
            if (xyGap >= wantedGapMm) continue;
            if (vDz > padXY && xyGap > OVERHANG_XY_GAP_MM) continue;
            const surfaceGap = Math.max(0, Math.hypot(xyDist, vDz) - sumR);
            const fullRate = parallelKeepApartRateInt(surfaceGap, xyGap, vDz, wantedGapMm, 1);
            if (fullRate <= 0) continue;
            for (let yi = yf; yi <= yt; yi++) {
              const y1 = linesY[yi], y2 = linesY[yi + 1];
              const ov = Math.min(y2, maxSY) - Math.max(y1, minSY);
              if (ov <= 0.05) continue;
              const rateInt = ov >= y2 - y1 - 1e-4
                ? fullRate
                : parallelKeepApartRateInt(surfaceGap, xyGap, vDz, wantedGapMm, Math.min(1, ov / (y2 - y1)));
              if (rateInt > 0) target[zOff + yi * nx + xi] += delta * rateInt;
            }
          }
        }
        // Perpendicular X crossings right over seg (axis 0)
        let xfCross = 0; while (xfCross < nx && linesX[xfCross] < segX - padOverXY) xfCross++;
        xfCross = Math.max(0, xfCross - 1);
        let xtCross = nx - 1; while (xtCross >= 0 && linesX[xtCross] > segX + padOverXY) xtCross--;
        xtCross = Math.min(nx - 2, xtCross);
        let yfCross = 0; while (yfCross < ny && linesY[yfCross] < minSY - padOverXY) yfCross++;
        let ytCross = ny - 1; while (ytCross >= 0 && linesY[ytCross] > maxSY + padOverXY) ytCross--;
        for (let zi = zf; zi <= zt; zi++) {
          const vDz = Math.abs(linesZ[zi] - segZ);
          if (vDz > padXY) continue;
          const clearZ = vDz - sumR;
          const crossRate = clearZ >= 2.0
            ? Math.round(0.35 * KEEP_APART_RATE_SCALE)
            : Math.round((0.8 + 2.4 * Math.max(0, 1 - clearZ / 2.0)) * KEEP_APART_RATE_SCALE);
          if (crossRate <= 0) continue;
          const zOff = zi * nxy;
          for (let yi = yfCross; yi <= ytCross; yi++) {
            const y1 = linesY[yi];
            const dyC = y1 < minSY ? minSY - y1 : y1 > maxSY ? y1 - maxSY : 0;
            if (dyC > padOverXY) continue;
            const yzOff = zOff + yi * nx;
            for (let xi = xfCross; xi <= xtCross; xi++) {
              const x1 = linesX[xi], x2 = linesX[xi + 1];
              const dxC = segX < x1 ? x1 - segX : segX > x2 ? segX - x2 : 0;
              if (Math.hypot(dxC, dyC) - sumR > OVERHANG_XY_GAP_MM) continue;
              if (Math.hypot(dxC, dyC, vDz) - sumR >= wantedGapMm - 1e-4) continue;
              target[yzOff + xi] += delta * crossRate;
            }
          }
        }
      }
      continue;
    }

    // Short tilted pin stubs (< 2 mm) cannot form a parallel run and would otherwise fall through to the slow 3D box loop.
    if (segLen < 2.0) continue;

    const s0 = seg.start[0], s1 = seg.start[1], s2 = seg.start[2];
    const e0 = seg.end[0], e1 = seg.end[1], e2 = seg.end[2];
    const segLen2XY = dx * dx + dy * dy;
    const isHorizDiag = Math.abs(dz) < 1e-4;
    const segMidZ = 0.5 * (s2 + e2);
    const halfSegDz = Math.abs(dz) * 0.5;
    const isHorizSegForCross = Math.abs(uZ) < 0.35;

    // Exact 2D distance squared between horizontal edge [(x1, y1), (x2, y1)] and 2D segment [(s0, s1), (e0, e1)].
    const distSqHorizXToSeg2D = (x1: number, x2: number, y1: number): number => {
      if ((s1 - y1) * (e1 - y1) <= 0 && Math.abs(dy) > 1e-12) {
        const xCross = s0 + ((y1 - s1) / dy) * dx;
        if (xCross >= x1 && xCross <= x2) return 0;
      }
      const dxS = s0 < x1 ? x1 - s0 : s0 > x2 ? s0 - x2 : 0;
      let best = dxS * dxS + (s1 - y1) * (s1 - y1);
      const dxE = e0 < x1 ? x1 - e0 : e0 > x2 ? e0 - x2 : 0;
      const dE = dxE * dxE + (e1 - y1) * (e1 - y1);
      if (dE < best) best = dE;
      if (segLen2XY > 1e-12) {
        let t1 = ((x1 - s0) * dx + (y1 - s1) * dy) / segLen2XY;
        if (t1 < 0) t1 = 0; else if (t1 > 1) t1 = 1;
        const rx1 = x1 - (s0 + t1 * dx), ry1 = y1 - (s1 + t1 * dy);
        const d1 = rx1 * rx1 + ry1 * ry1;
        if (d1 < best) best = d1;
        let t2 = ((x2 - s0) * dx + (y1 - s1) * dy) / segLen2XY;
        if (t2 < 0) t2 = 0; else if (t2 > 1) t2 = 1;
        const rx2 = x2 - (s0 + t2 * dx), ry2 = y1 - (s1 + t2 * dy);
        const d2 = rx2 * rx2 + ry2 * ry2;
        if (d2 < best) best = d2;
      }
      return best;
    };

    // Exact 2D distance squared between vertical-Y edge [(x1, y1), (x1, y2)] and 2D segment [(s0, s1), (e0, e1)].
    const distSqHorizYToSeg2D = (x1: number, y1: number, y2: number): number => {
      if ((s0 - x1) * (e0 - x1) <= 0 && Math.abs(dx) > 1e-12) {
        const yCross = s1 + ((x1 - s0) / dx) * dy;
        if (yCross >= y1 && yCross <= y2) return 0;
      }
      const dyS = s1 < y1 ? y1 - s1 : s1 > y2 ? s1 - y2 : 0;
      let best = (s0 - x1) * (s0 - x1) + dyS * dyS;
      const dyE = e1 < y1 ? y1 - e1 : e1 > y2 ? e1 - y2 : 0;
      const dE = (e0 - x1) * (e0 - x1) + dyE * dyE;
      if (dE < best) best = dE;
      if (segLen2XY > 1e-12) {
        let t1 = ((x1 - s0) * dx + (y1 - s1) * dy) / segLen2XY;
        if (t1 < 0) t1 = 0; else if (t1 > 1) t1 = 1;
        const rx1 = x1 - (s0 + t1 * dx), ry1 = y1 - (s1 + t1 * dy);
        const d1 = rx1 * rx1 + ry1 * ry1;
        if (d1 < best) best = d1;
        let t2 = ((x1 - s0) * dx + (y2 - s1) * dy) / segLen2XY;
        if (t2 < 0) t2 = 0; else if (t2 > 1) t2 = 1;
        const rx2 = x1 - (s0 + t2 * dx), ry2 = y2 - (s1 + t2 * dy);
        const d2 = rx2 * rx2 + ry2 * ry2;
        if (d2 < best) best = d2;
      }
      return best;
    };

    const rateFromPrecomputed = (
      isRightAngle: boolean,
      isHorizEdge: boolean,
      d3: number,
      xyGap: number,
      vDz: number,
      overlapFrac: number,
    ): number => {
      activeKeepApartChecks++;
      const surfaceGap = d3 > sumR ? d3 - sumR : 0;
      const inGap3d = surfaceGap < wantedGapMm - 1e-4;
      const isDirectOverhang =
        !isRightAngle &&
        xyGap <= OVERHANG_XY_GAP_MM &&
        vDz > 0.3 &&
        vDz <= OVERHANG_MAX_DZ_MM;
      if (!inGap3d && !isDirectOverhang) return 0;
      if (isRightAngle) {
        if (xyGap > OVERHANG_XY_GAP_MM) return 0;
        if (isHorizEdge && isHorizSegForCross) {
          const clearZ = vDz - sumR;
          if (clearZ >= 2.0) return Math.round(0.35 * KEEP_APART_RATE_SCALE);
          const tight = Math.max(0, 1 - clearZ / 2.0);
          return Math.round((0.8 + 2.4 * tight) * KEEP_APART_RATE_SCALE);
        }
        if (inGap3d) {
          const closeness = Math.max(0, 1 - surfaceGap / wantedGapMm);
          return Math.round(1.2 * closeness * KEEP_APART_RATE_SCALE);
        }
        return 0;
      }
      return parallelKeepApartRateInt(surfaceGap, xyGap, vDz, wantedGapMm, overlapFrac);
    };

    // Hoist (yi, xi) outside zi for all 3 axes so 2D distance dXY is computed ONCE per XY cell instead of per Z slice.
    for (let axis = 0 as 0 | 1 | 2; axis < 3; axis = (axis + 1) as 0 | 1 | 2) {
      const cosPar = Math.abs(axis === 0 ? uX : axis === 1 ? uY : uZ);
      const isRightAngle = cosPar < 0.35;
      const rXY = isRightAngle ? padOverXY : padXY;
      const rXYSq = rXY * rXY;
      const rZ = isRightAngle ? padXY : padZ;
      const edgeBase = axis * totalNodes;

      if (axis === 0) {
        const azLoAll = lowerBound(linesZ, minSZ - rZ);
        const azHiAll = upperBoundInclusive(linesZ, maxSZ + rZ);
        const ay0 = lowerBound(linesY, minSY - rXY);
        const ay1 = upperBoundInclusive(linesY, maxSY + rXY);
        if (azLoAll > azHiAll || ay0 > ay1) continue;
        for (let yi = ay0; yi <= ay1; yi++) {
          const y1 = linesY[yi];
          let tY0 = 0, tY1 = 1;
          if (Math.abs(dy) < 1e-9) {
            if (Math.abs(s1 - y1) > rXY) continue;
          } else {
            const a = (y1 - rXY - s1) / dy;
            const b = (y1 + rXY - s1) / dy;
            tY0 = Math.max(0, Math.min(a, b));
            tY1 = Math.min(1, Math.max(a, b));
            if (tY0 > tY1) continue;
          }
          const xLo = Math.min(s0 + tY0 * dx, s0 + tY1 * dx) - rXY;
          const xHi = Math.max(s0 + tY0 * dx, s0 + tY1 * dx) + rXY;
          const ax0 = Math.max(0, lowerBound(linesX, xLo) - 1);
          const ax1 = Math.min(nx - 2, upperBoundInclusive(linesX, xHi));
          if (ax0 > ax1) continue;
          const yOff = edgeBase + yi * nx;
          const yProj = (y1 - s1) * uY;
          for (let xi = ax0; xi <= ax1; xi++) {
            const x1 = linesX[xi], x2 = linesX[xi + 1];
            const dXYSq = distSqHorizXToSeg2D(x1, x2, y1);
            if (dXYSq >= rXYSq) continue;
            const dXY = Math.sqrt(dXYSq);
            const xyGap = dXY > sumR ? dXY - sumR : 0;
            if (xyGap >= wantedGapMm) continue;
            if (isRightAngle && xyGap > OVERHANG_XY_GAP_MM) continue;

            if (isHorizDiag) {
              let overlapFrac = 1;
              if (!isRightAngle) {
                const pA = (x1 - s0) * uX + yProj;
                const pB = (x2 - s0) * uX + yProj;
                const loP = pA < pB ? pA : pB;
                const hiP = pA > pB ? pA : pB;
                const ov = Math.min(hiP, segLen) - Math.max(loP, 0);
                if (ov <= 0.05) continue;
                overlapFrac = Math.min(1, ov / Math.max(1e-4, hiP - loP));
              }
              const xyOff = yOff + xi;
              for (let zi = azLoAll; zi <= azHiAll; zi++) {
                const vDz = Math.abs(linesZ[zi] - segMidZ);
                if (vDz > OVERHANG_MAX_DZ_MM + sumR) continue;
                if (xyGap > OVERHANG_XY_GAP_MM && vDz > wantedGapMm + sumR) continue;
                const d3 = Math.hypot(dXY, vDz);
                const rateInt = rateFromPrecomputed(isRightAngle, true, d3, xyGap, vDz, overlapFrac);
                if (rateInt > 0) target[xyOff + zi * nxy] += delta * rateInt;
              }
              continue;
            }

            let az0 = azLoAll, az1 = azHiAll;
            if (isRightAngle || xyGap > OVERHANG_XY_GAP_MM) {
              // d3 < padXY is mandatory: narrow Z via |y(t) - y1| <= padXY and x(t) in [x1 - padXY, x2 + padXY]
              let t3Lo = 0, t3Hi = 1;
              if (Math.abs(dy) < 1e-9) {
                if (Math.abs(s1 - y1) > padXY) continue;
              } else {
                const a = (y1 - padXY - s1) / dy;
                const b = (y1 + padXY - s1) / dy;
                t3Lo = Math.max(t3Lo, Math.min(a, b));
                t3Hi = Math.min(t3Hi, Math.max(a, b));
              }
              if (Math.abs(dx) < 1e-9) {
                if (s0 < x1 - padXY || s0 > x2 + padXY) continue;
              } else {
                const a = (x1 - padXY - s0) / dx;
                const b = (x2 + padXY - s0) / dx;
                t3Lo = Math.max(t3Lo, Math.min(a, b));
                t3Hi = Math.min(t3Hi, Math.max(a, b));
              }
              if (t3Lo > t3Hi) continue;
              const zLo = Math.min(s2 + t3Lo * dz, s2 + t3Hi * dz) - padXY;
              const zHi = Math.max(s2 + t3Lo * dz, s2 + t3Hi * dz) + padXY;
              az0 = Math.max(azLoAll, lowerBound(linesZ, zLo));
              az1 = Math.min(azHiAll, upperBoundInclusive(linesZ, zHi));
              if (az0 > az1) continue;
            }
            const pAxy = (x1 - s0) * uX + yProj;
            const pBxy = (x2 - s0) * uX + yProj;
            const xyOff = yOff + xi;
            for (let zi = az0; zi <= az1; zi++) {
              const z1 = linesZ[zi];
              let overlapFrac = 1;
              if (!isRightAngle) {
                const zProj = (z1 - s2) * uZ;
                const pA = pAxy + zProj;
                const pB = pBxy + zProj;
                const loP = pA < pB ? pA : pB;
                const hiP = pA > pB ? pA : pB;
                const ov = Math.min(hiP, segLen) - Math.max(loP, 0);
                if (ov <= 0.05) continue;
                overlapFrac = Math.min(1, ov / Math.max(1e-4, hiP - loP));
              }
              const vDz = Math.abs(z1 - segMidZ);
              if (vDz > OVERHANG_MAX_DZ_MM + sumR) continue;
              if (xyGap > OVERHANG_XY_GAP_MM && vDz > wantedGapMm + sumR + halfSegDz) continue;
              const d3 = segmentMinDist3(x1, y1, z1, x2, y1, z1, s0, s1, s2, e0, e1, e2);
              const rateInt = rateFromPrecomputed(isRightAngle, true, d3, xyGap, vDz, overlapFrac);
              if (rateInt > 0) target[xyOff + zi * nxy] += delta * rateInt;
            }
          }
        }
      } else if (axis === 1) {
        const azLoAll = lowerBound(linesZ, minSZ - rZ);
        const azHiAll = upperBoundInclusive(linesZ, maxSZ + rZ);
        const ax0 = lowerBound(linesX, minSX - rXY);
        const ax1 = upperBoundInclusive(linesX, maxSX + rXY);
        if (azLoAll > azHiAll || ax0 > ax1) continue;
        for (let xi = ax0; xi <= ax1; xi++) {
          const x1 = linesX[xi];
          let tX0 = 0, tX1 = 1;
          if (Math.abs(dx) < 1e-9) {
            if (Math.abs(s0 - x1) > rXY) continue;
          } else {
            const a = (x1 - rXY - s0) / dx;
            const b = (x1 + rXY - s0) / dx;
            tX0 = Math.max(0, Math.min(a, b));
            tX1 = Math.min(1, Math.max(a, b));
            if (tX0 > tX1) continue;
          }
          const yLo = Math.min(s1 + tX0 * dy, s1 + tX1 * dy) - rXY;
          const yHi = Math.max(s1 + tX0 * dy, s1 + tX1 * dy) + rXY;
          const ay0 = Math.max(0, lowerBound(linesY, yLo) - 1);
          const ay1 = Math.min(ny - 2, upperBoundInclusive(linesY, yHi));
          if (ay0 > ay1) continue;
          const xProj = (x1 - s0) * uX;
          for (let yi = ay0; yi <= ay1; yi++) {
            const y1 = linesY[yi], y2 = linesY[yi + 1];
            const dXYSq = distSqHorizYToSeg2D(x1, y1, y2);
            if (dXYSq >= rXYSq) continue;
            const dXY = Math.sqrt(dXYSq);
            const xyGap = dXY > sumR ? dXY - sumR : 0;
            if (xyGap >= wantedGapMm) continue;
            if (isRightAngle && xyGap > OVERHANG_XY_GAP_MM) continue;

            if (isHorizDiag) {
              let overlapFrac = 1;
              if (!isRightAngle) {
                const pA = xProj + (y1 - s1) * uY;
                const pB = xProj + (y2 - s1) * uY;
                const loP = pA < pB ? pA : pB;
                const hiP = pA > pB ? pA : pB;
                const ov = Math.min(hiP, segLen) - Math.max(loP, 0);
                if (ov <= 0.05) continue;
                overlapFrac = Math.min(1, ov / Math.max(1e-4, hiP - loP));
              }
              const xyOff = edgeBase + yi * nx + xi;
              for (let zi = azLoAll; zi <= azHiAll; zi++) {
                const vDz = Math.abs(linesZ[zi] - segMidZ);
                if (vDz > OVERHANG_MAX_DZ_MM + sumR) continue;
                if (xyGap > OVERHANG_XY_GAP_MM && vDz > wantedGapMm + sumR) continue;
                const d3 = Math.hypot(dXY, vDz);
                const rateInt = rateFromPrecomputed(isRightAngle, true, d3, xyGap, vDz, overlapFrac);
                if (rateInt > 0) target[xyOff + zi * nxy] += delta * rateInt;
              }
              continue;
            }

            let az0 = azLoAll, az1 = azHiAll;
            if (isRightAngle || xyGap > OVERHANG_XY_GAP_MM) {
              let t3Lo = 0, t3Hi = 1;
              if (Math.abs(dx) < 1e-9) {
                if (Math.abs(s0 - x1) > padXY) continue;
              } else {
                const a = (x1 - padXY - s0) / dx;
                const b = (x1 + padXY - s0) / dx;
                t3Lo = Math.max(t3Lo, Math.min(a, b));
                t3Hi = Math.min(t3Hi, Math.max(a, b));
              }
              if (Math.abs(dy) < 1e-9) {
                if (s1 < y1 - padXY || s1 > y2 + padXY) continue;
              } else {
                const a = (y1 - padXY - s1) / dy;
                const b = (y2 + padXY - s1) / dy;
                t3Lo = Math.max(t3Lo, Math.min(a, b));
                t3Hi = Math.min(t3Hi, Math.max(a, b));
              }
              if (t3Lo > t3Hi) continue;
              const zLo = Math.min(s2 + t3Lo * dz, s2 + t3Hi * dz) - padXY;
              const zHi = Math.max(s2 + t3Lo * dz, s2 + t3Hi * dz) + padXY;
              az0 = Math.max(azLoAll, lowerBound(linesZ, zLo));
              az1 = Math.min(azHiAll, upperBoundInclusive(linesZ, zHi));
              if (az0 > az1) continue;
            }
            const pAxy = xProj + (y1 - s1) * uY;
            const pBxy = xProj + (y2 - s1) * uY;
            const xyOff = edgeBase + yi * nx + xi;
            for (let zi = az0; zi <= az1; zi++) {
              const z1 = linesZ[zi];
              let overlapFrac = 1;
              if (!isRightAngle) {
                const zProj = (z1 - s2) * uZ;
                const pA = pAxy + zProj;
                const pB = pBxy + zProj;
                const loP = pA < pB ? pA : pB;
                const hiP = pA > pB ? pA : pB;
                const ov = Math.min(hiP, segLen) - Math.max(loP, 0);
                if (ov <= 0.05) continue;
                overlapFrac = Math.min(1, ov / Math.max(1e-4, hiP - loP));
              }
              const vDz = Math.abs(z1 - segMidZ);
              if (vDz > OVERHANG_MAX_DZ_MM + sumR) continue;
              if (xyGap > OVERHANG_XY_GAP_MM && vDz > wantedGapMm + sumR + halfSegDz) continue;
              const d3 = segmentMinDist3(x1, y1, z1, x1, y2, z1, s0, s1, s2, e0, e1, e2);
              const rateInt = rateFromPrecomputed(isRightAngle, true, d3, xyGap, vDz, overlapFrac);
              if (rateInt > 0) target[xyOff + zi * nxy] += delta * rateInt;
            }
          }
        }
      } else {
        // axis === 2: vertical Z edges have fixed (x1, y1), so compute 2D point-to-segment distance ONCE per (xi, yi).
        const ay0 = lowerBound(linesY, minSY - rXY);
        const ay1 = upperBoundInclusive(linesY, maxSY + rXY);
        const azLoAll = Math.max(0, lowerBound(linesZ, minSZ - rZ) - 1);
        const azHiAll = Math.min(nz - 2, upperBoundInclusive(linesZ, maxSZ + rZ));
        if (ay0 > ay1 || azLoAll > azHiAll) continue;
        for (let yi = ay0; yi <= ay1; yi++) {
          const y1 = linesY[yi];
          let tY0 = 0, tY1 = 1;
          if (Math.abs(dy) < 1e-9) {
            if (Math.abs(s1 - y1) > rXY) continue;
          } else {
            const a = (y1 - rXY - s1) / dy;
            const b = (y1 + rXY - s1) / dy;
            tY0 = Math.max(0, Math.min(a, b));
            tY1 = Math.min(1, Math.max(a, b));
            if (tY0 > tY1) continue;
          }
          const xLo = Math.min(s0 + tY0 * dx, s0 + tY1 * dx) - rXY;
          const xHi = Math.max(s0 + tY0 * dx, s0 + tY1 * dx) + rXY;
          const ax0 = lowerBound(linesX, xLo);
          const ax1 = upperBoundInclusive(linesX, xHi);
          if (ax0 > ax1) continue;
          const yProj = (y1 - s1) * uY;
          for (let xi = ax0; xi <= ax1; xi++) {
            const x1 = linesX[xi];
            const tProj = segLen2XY > 1e-12
              ? Math.max(0, Math.min(1, ((x1 - s0) * dx + (y1 - s1) * dy) / segLen2XY))
              : 0;
            const rx = x1 - (s0 + tProj * dx);
            const ry = y1 - (s1 + tProj * dy);
            const dXYSq = rx * rx + ry * ry;
            if (dXYSq >= rXYSq) continue;
            const dXY = Math.sqrt(dXYSq);
            const xyGap = dXY > sumR ? dXY - sumR : 0;
            if (xyGap >= wantedGapMm) continue;
            if (isRightAngle && xyGap > OVERHANG_XY_GAP_MM) continue;

            if (isHorizDiag) {
              const xyOff = edgeBase + yi * nx + xi;
              for (let zi = azLoAll; zi <= azHiAll; zi++) {
                const z1 = linesZ[zi], z2 = linesZ[zi + 1];
                const vDz = Math.abs(0.5 * (z1 + z2) - segMidZ);
                if (vDz > OVERHANG_MAX_DZ_MM + sumR) continue;
                const dzGap = segMidZ < z1 ? z1 - segMidZ : segMidZ > z2 ? segMidZ - z2 : 0;
                const d3 = Math.hypot(dXY, dzGap);
                const rateInt = rateFromPrecomputed(isRightAngle, false, d3, xyGap, vDz, 1);
                if (rateInt > 0) target[xyOff + zi * nxy] += delta * rateInt;
              }
              continue;
            }

            let az0 = azLoAll, az1 = azHiAll;
            if (isRightAngle || xyGap > OVERHANG_XY_GAP_MM) {
              let t3Lo = 0, t3Hi = 1;
              if (Math.abs(dx) < 1e-9) {
                if (Math.abs(s0 - x1) > padXY) continue;
              } else {
                const a = (x1 - padXY - s0) / dx;
                const b = (x1 + padXY - s0) / dx;
                t3Lo = Math.max(t3Lo, Math.min(a, b));
                t3Hi = Math.min(t3Hi, Math.max(a, b));
              }
              if (Math.abs(dy) < 1e-9) {
                if (Math.abs(s1 - y1) > padXY) continue;
              } else {
                const a = (y1 - padXY - s1) / dy;
                const b = (y1 + padXY - s1) / dy;
                t3Lo = Math.max(t3Lo, Math.min(a, b));
                t3Hi = Math.min(t3Hi, Math.max(a, b));
              }
              if (t3Lo > t3Hi) continue;
              const zLo = Math.min(s2 + t3Lo * dz, s2 + t3Hi * dz) - padXY;
              const zHi = Math.max(s2 + t3Lo * dz, s2 + t3Hi * dz) + padXY;
              az0 = Math.max(azLoAll, lowerBound(linesZ, zLo) - 1);
              az1 = Math.min(azHiAll, upperBoundInclusive(linesZ, zHi));
              if (az0 > az1) continue;
            }
            const xyProj = (x1 - s0) * uX + yProj;
            const xyOff = edgeBase + yi * nx + xi;
            for (let zi = az0; zi <= az1; zi++) {
              const z1 = linesZ[zi], z2 = linesZ[zi + 1];
              let overlapFrac = 1;
              if (!isRightAngle) {
                const pA = xyProj + (z1 - s2) * uZ;
                const pB = xyProj + (z2 - s2) * uZ;
                const loP = pA < pB ? pA : pB;
                const hiP = pA > pB ? pA : pB;
                const ov = Math.min(hiP, segLen) - Math.max(loP, 0);
                if (ov <= 0.05) continue;
                overlapFrac = Math.min(1, ov / Math.max(1e-4, hiP - loP));
              }
              const vDz = Math.abs(0.5 * (z1 + z2) - segMidZ);
              if (vDz > OVERHANG_MAX_DZ_MM + sumR) continue;
              if (xyGap > OVERHANG_XY_GAP_MM && vDz > wantedGapMm + sumR + (z2 - z1) * 0.5 + halfSegDz) continue;
              const d3 = segmentMinDist3(x1, y1, z1, x1, y1, z2, s0, s1, s2, e0, e1, e2);
              const rateInt = rateFromPrecomputed(isRightAngle, false, d3, xyGap, vDz, overlapFrac);
              if (rateInt > 0) target[xyOff + zi * nxy] += delta * rateInt;
            }
          }
        }
      }
    }
  }
}

function occupySegmentsOnGrid(
  grid: RoutingGrid,
  segs: FrameSegment[],
  wireRadiusMm: number,
  minMetalGapMm: number,
  delta: 1 | -1,
  supplySide = 0,
  keepApartGapMm = 0,
  fastMode = false,
): void {
  const { linesX, linesY, linesZ, nx, ny, nz, nxy, totalNodes, here, nearRun } = grid;
  if (GRID_POOL.occMark > 1_000_000_000) {
    GRID_POOL.occStamp.fill(0);
    GRID_POOL.occMark = 0;
  }
  if (GRID_POOL.nearMark > 1_000_000_000) {
    GRID_POOL.nearStamp.fill(0);
    GRID_POOL.nearMark = 0;
  }
  const occMark = ++GRID_POOL.occMark;
  const nearMark = ++GRID_POOL.nearMark;
  const occStamp = GRID_POOL.occStamp;
  const nearStamp = GRID_POOL.nearStamp;

  for (let sIdx = 0; sIdx < segs.length; sIdx++) {
    const seg = segs[sIdx];
    const pad = seg.radiusMm + wireRadiusMm + minMetalGapMm;
    const padLimit = pad - 1e-5;
    const padLimitSq = padLimit > 0 ? padLimit * padLimit : 0;
    const s0 = seg.start[0], s1 = seg.start[1], s2 = seg.start[2];
    const e0 = seg.end[0], e1 = seg.end[1], e2 = seg.end[2];
    const sx0 = s0 < e0 ? s0 : e0, sx1 = s0 > e0 ? s0 : e0;
    const sy0 = s1 < e1 ? s1 : e1, sy1 = s1 > e1 ? s1 : e1;
    const sz0 = s2 < e2 ? s2 : e2, sz1 = s2 > e2 ? s2 : e2;

    const f0 = lowerBound(linesX, sx0 - pad);
    const t0 = upperBoundInclusive(linesX, sx1 + pad);
    const f1 = lowerBound(linesY, sy0 - pad);
    const t1 = upperBoundInclusive(linesY, sy1 + pad);
    const f2 = lowerBound(linesZ, sz0 - pad);
    const t2 = upperBoundInclusive(linesZ, sz1 + pad);

    const dxAbs = sx1 - sx0, dyAbs = sy1 - sy0, dzAbs = sz1 - sz0;
    const isAxisAligned =
      (dyAbs < 1e-7 && dzAbs < 1e-7) ||
      (dxAbs < 1e-7 && dzAbs < 1e-7) ||
      (dxAbs < 1e-7 && dyAbs < 1e-7);

    if (isAxisAligned) {
      // Both the segment and every grid edge are axis-aligned, so exact Euclidean distance is 3D interval gap.
      for (let axis = 0; axis < 3; axis++) {
        const ax0 = axis === 0 ? Math.max(0, f0 - 1) : f0;
        const ax1 = axis === 0 ? Math.min(nx - 2, t0) : t0;
        const ay0 = axis === 1 ? Math.max(0, f1 - 1) : f1;
        const ay1 = axis === 1 ? Math.min(ny - 2, t1) : t1;
        const az0 = axis === 2 ? Math.max(0, f2 - 1) : f2;
        const az1 = axis === 2 ? Math.min(nz - 2, t2) : t2;
        if (ax0 > ax1 || ay0 > ay1 || az0 > az1) continue;
        const edgeBase = axis * totalNodes;
        for (let zi = az0; zi <= az1; zi++) {
          const z1 = linesZ[zi];
          const z2 = axis === 2 ? linesZ[zi + 1] : z1;
          const gZ = z2 < sz0 ? sz0 - z2 : z1 > sz1 ? z1 - sz1 : 0;
          const gZ2 = gZ * gZ;
          if (gZ2 >= padLimitSq) continue;
          const zOff = zi * nxy;
          for (let yi = ay0; yi <= ay1; yi++) {
            const y1 = linesY[yi];
            const y2 = axis === 1 ? linesY[yi + 1] : y1;
            const gY = y2 < sy0 ? sy0 - y2 : y1 > sy1 ? y1 - sy1 : 0;
            const gYZ2 = gZ2 + gY * gY;
            if (gYZ2 >= padLimitSq) continue;
            const yzOff = zOff + yi * nx;
            for (let xi = ax0; xi <= ax1; xi++) {
              const edgeIdx = edgeBase + yzOff + xi;
              if (occStamp[edgeIdx] === occMark) continue;
              const x1 = linesX[xi];
              const x2 = axis === 0 ? linesX[xi + 1] : x1;
              const gX = x2 < sx0 ? sx0 - x2 : x1 > sx1 ? x1 - sx1 : 0;
              if (gYZ2 + gX * gX < padLimitSq) {
                occStamp[edgeIdx] = occMark;
                here[edgeIdx] += delta;
              }
            }
          }
        }
      }
    } else {
      const sdx = e0 - s0, sdy = e1 - s1, sdz = e2 - s2;
      // Exact line-interval narrowing for diagonal segments: any edge within `pad` has a parameter t in [0, 1]
      // simultaneously within `pad` along X, Y, and Z.
      // Axis 0 (X edges, fixed y1 & z1)
      if (f2 <= t2) {
        const edgeBase = 0;
        for (let zi = f2; zi <= t2; zi++) {
          const z1 = linesZ[zi];
          let tZ0 = 0, tZ1 = 1;
          if (Math.abs(sdz) < 1e-9) {
            if (Math.abs(s2 - z1) > pad) continue;
          } else {
            const a = (z1 - pad - s2) / sdz, b = (z1 + pad - s2) / sdz;
            tZ0 = Math.max(0, Math.min(a, b));
            tZ1 = Math.min(1, Math.max(a, b));
            if (tZ0 > tZ1) continue;
          }
          const yA = s1 + tZ0 * sdy, yB = s1 + tZ1 * sdy;
          const ay0 = Math.max(f1, lowerBound(linesY, Math.min(yA, yB) - pad));
          const ay1 = Math.min(t1, upperBoundInclusive(linesY, Math.max(yA, yB) + pad));
          if (ay0 > ay1) continue;
          const zOff = zi * nxy;
          for (let yi = ay0; yi <= ay1; yi++) {
            const y1 = linesY[yi];
            let tY0 = tZ0, tY1 = tZ1;
            if (Math.abs(sdy) < 1e-9) {
              if (Math.abs(s1 - y1) > pad) continue;
            } else {
              const a = (y1 - pad - s1) / sdy, b = (y1 + pad - s1) / sdy;
              tY0 = Math.max(tY0, Math.min(a, b));
              tY1 = Math.min(tY1, Math.max(a, b));
              if (tY0 > tY1) continue;
            }
            const xA = s0 + tY0 * sdx, xB = s0 + tY1 * sdx;
            const ax0 = Math.max(0, lowerBound(linesX, Math.min(xA, xB) - pad) - 1);
            const ax1 = Math.min(nx - 2, upperBoundInclusive(linesX, Math.max(xA, xB) + pad));
            if (ax0 > ax1) continue;
            const yzOff = zOff + yi * nx;
            for (let xi = ax0; xi <= ax1; xi++) {
              const edgeIdx = edgeBase + yzOff + xi;
              if (occStamp[edgeIdx] === occMark) continue;
              const d = segmentMinDist3(linesX[xi], y1, z1, linesX[xi + 1], y1, z1, s0, s1, s2, e0, e1, e2);
              if (d < padLimit) {
                occStamp[edgeIdx] = occMark;
                here[edgeIdx] += delta;
              }
            }
          }
        }
      }
      // Axis 1 (Y edges, fixed x1 & z1)
      if (f2 <= t2) {
        const edgeBase = totalNodes;
        for (let zi = f2; zi <= t2; zi++) {
          const z1 = linesZ[zi];
          let tZ0 = 0, tZ1 = 1;
          if (Math.abs(sdz) < 1e-9) {
            if (Math.abs(s2 - z1) > pad) continue;
          } else {
            const a = (z1 - pad - s2) / sdz, b = (z1 + pad - s2) / sdz;
            tZ0 = Math.max(0, Math.min(a, b));
            tZ1 = Math.min(1, Math.max(a, b));
            if (tZ0 > tZ1) continue;
          }
          const xA = s0 + tZ0 * sdx, xB = s0 + tZ1 * sdx;
          const ax0 = Math.max(f0, lowerBound(linesX, Math.min(xA, xB) - pad));
          const ax1 = Math.min(t0, upperBoundInclusive(linesX, Math.max(xA, xB) + pad));
          if (ax0 > ax1) continue;
          const zOff = edgeBase + zi * nxy;
          for (let xi = ax0; xi <= ax1; xi++) {
            const x1 = linesX[xi];
            let tX0 = tZ0, tX1 = tZ1;
            if (Math.abs(sdx) < 1e-9) {
              if (Math.abs(s0 - x1) > pad) continue;
            } else {
              const a = (x1 - pad - s0) / sdx, b = (x1 + pad - s0) / sdx;
              tX0 = Math.max(tX0, Math.min(a, b));
              tX1 = Math.min(tX1, Math.max(a, b));
              if (tX0 > tX1) continue;
            }
            const yA = s1 + tX0 * sdy, yB = s1 + tX1 * sdy;
            const ay0 = Math.max(0, lowerBound(linesY, Math.min(yA, yB) - pad) - 1);
            const ay1 = Math.min(ny - 2, upperBoundInclusive(linesY, Math.max(yA, yB) + pad));
            if (ay0 > ay1) continue;
            for (let yi = ay0; yi <= ay1; yi++) {
              const edgeIdx = zOff + yi * nx + xi;
              if (occStamp[edgeIdx] === occMark) continue;
              const d = segmentMinDist3(x1, linesY[yi], z1, x1, linesY[yi + 1], z1, s0, s1, s2, e0, e1, e2);
              if (d < padLimit) {
                occStamp[edgeIdx] = occMark;
                here[edgeIdx] += delta;
              }
            }
          }
        }
      }
      // Axis 2 (Z edges, fixed x1 & y1)
      if (f1 <= t1) {
        const edgeBase = 2 * totalNodes;
        for (let yi = f1; yi <= t1; yi++) {
          const y1 = linesY[yi];
          let tY0 = 0, tY1 = 1;
          if (Math.abs(sdy) < 1e-9) {
            if (Math.abs(s1 - y1) > pad) continue;
          } else {
            const a = (y1 - pad - s1) / sdy, b = (y1 + pad - s1) / sdy;
            tY0 = Math.max(0, Math.min(a, b));
            tY1 = Math.min(1, Math.max(a, b));
            if (tY0 > tY1) continue;
          }
          const xA = s0 + tY0 * sdx, xB = s0 + tY1 * sdx;
          const ax0 = Math.max(f0, lowerBound(linesX, Math.min(xA, xB) - pad));
          const ax1 = Math.min(t0, upperBoundInclusive(linesX, Math.max(xA, xB) + pad));
          if (ax0 > ax1) continue;
          for (let xi = ax0; xi <= ax1; xi++) {
            const x1 = linesX[xi];
            let tX0 = tY0, tX1 = tY1;
            if (Math.abs(sdx) < 1e-9) {
              if (Math.abs(s0 - x1) > pad) continue;
            } else {
              const a = (x1 - pad - s0) / sdx, b = (x1 + pad - s0) / sdx;
              tX0 = Math.max(tX0, Math.min(a, b));
              tX1 = Math.min(tX1, Math.max(a, b));
              if (tX0 > tX1) continue;
            }
            const zA = s2 + tX0 * sdz, zB = s2 + tX1 * sdz;
            const az0 = Math.max(0, lowerBound(linesZ, Math.min(zA, zB) - pad) - 1);
            const az1 = Math.min(nz - 2, upperBoundInclusive(linesZ, Math.max(zA, zB) + pad));
            if (az0 > az1) continue;
            const xyOff = edgeBase + yi * nx + xi;
            for (let zi = az0; zi <= az1; zi++) {
              const edgeIdx = xyOff + zi * nxy;
              if (occStamp[edgeIdx] === occMark) continue;
              const d = segmentMinDist3(x1, y1, linesZ[zi], x1, y1, linesZ[zi + 1], s0, s1, s2, e0, e1, e2);
              if (d < padLimit) {
                occStamp[edgeIdx] = occMark;
                here[edgeIdx] += delta;
              }
            }
          }
        }
      }
    }

    // Mark parallel horizontal edges at ~2.54 mm pitch on the same Z plane (Style rule 6)
    const isHorizX = dyAbs < 0.02 && dzAbs < 0.02 && dxAbs > 0.5;
    const isHorizY = dxAbs < 0.02 && dzAbs < 0.02 && dyAbs > 0.5;
    if (isHorizX || isHorizY) {
      const zi = findNearestIndex(linesZ, s2);
      if (Math.abs(linesZ[zi] - s2) < 0.05) {
        const zOff = zi * nxy;
        if (isHorizX) {
          const segY = s1;
          const yiLo = lowerBound(linesY, segY - PARALLEL_PITCH_MAX_MM);
          const yiHi = upperBoundInclusive(linesY, segY + PARALLEL_PITCH_MAX_MM);
          const xiLo = Math.max(0, lowerBound(linesX, sx0 + 0.05) - 1);
          const xiHi = Math.min(nx - 2, upperBoundInclusive(linesX, sx1 - 0.05));
          for (let yi = yiLo; yi <= yiHi; yi++) {
            const dy = Math.abs(linesY[yi] - segY);
            if (dy < PARALLEL_PITCH_MIN_MM || dy > PARALLEL_PITCH_MAX_MM) continue;
            const yzOff = zOff + yi * nx;
            for (let xi = xiLo; xi <= xiHi; xi++) {
              if (linesX[xi + 1] > sx0 + 0.05 && linesX[xi] < sx1 - 0.05) {
                const edgeIdx = yzOff + xi;
                if (nearStamp[edgeIdx] !== nearMark) {
                  nearStamp[edgeIdx] = nearMark;
                  nearRun[edgeIdx] += delta;
                }
              }
            }
          }
        } else {
          const segX = s0;
          const xiLo = lowerBound(linesX, segX - PARALLEL_PITCH_MAX_MM);
          const xiHi = upperBoundInclusive(linesX, segX + PARALLEL_PITCH_MAX_MM);
          const yiLo = Math.max(0, lowerBound(linesY, sy0 + 0.05) - 1);
          const yiHi = Math.min(ny - 2, upperBoundInclusive(linesY, sy1 - 0.05));
          const edgeBase = totalNodes;
          for (let xi = xiLo; xi <= xiHi; xi++) {
            const dx = Math.abs(linesX[xi] - segX);
            if (dx < PARALLEL_PITCH_MIN_MM || dx > PARALLEL_PITCH_MAX_MM) continue;
            for (let yi = yiLo; yi <= yiHi; yi++) {
              if (linesY[yi + 1] > sy0 + 0.05 && linesY[yi] < sy1 - 0.05) {
                const edgeIdx = edgeBase + zOff + yi * nx + xi;
                if (nearStamp[edgeIdx] !== nearMark) {
                  nearStamp[edgeIdx] = nearMark;
                  nearRun[edgeIdx] += delta;
                }
              }
            }
          }
        }
      }
    }
  }
  if (supplySide !== 0 && keepApartGapMm > 0) {
    stampKeepApartSegments(grid, segs, supplySide, wireRadiusMm, keepApartGapMm, delta, fastMode);
  }
}

function updateBendAlignmentCounts(grid: RoutingGrid, paths: V3[][], delta: 1 | -1): void {
  for (const poly of paths) {
    for (let idx = 1; idx < poly.length - 1; idx++) {
      const pt = poly[idx];
      const xi = findNearestIndex(grid.linesX, pt[0]);
      const yi = findNearestIndex(grid.linesY, pt[1]);
      if (Math.abs(grid.linesX[xi] - pt[0]) < 0.05) grid.bendCountX[xi] += delta;
      if (Math.abs(grid.linesY[yi] - pt[1]) < 0.05) grid.bendCountY[yi] += delta;
    }
  }
}

function bumpHistoryAroundSegment(
  grid: RoutingGrid,
  seg: FrameSegment,
  wireRadiusMm: number,
  historyStep: number,
): void {
  const { linesX, linesY, linesZ, nx, ny, nz, nxy, totalNodes, here, past } = grid;
  const lines = [linesX, linesY, linesZ];
  const dims = [nx, ny, nz];
  const isJointSphere = dist3Mm(seg.start, seg.end) < 1e-4;
  const minHere = isJointSphere ? 1 : 2;
  const pad = seg.radiusMm + wireRadiusMm + (isJointSphere ? 0.65 : 0);
  const bump = isJointSphere ? Math.max(historyStep, 4.0) : historyStep;
  const lo = [
    Math.min(seg.start[0], seg.end[0]) - pad,
    Math.min(seg.start[1], seg.end[1]) - pad,
    Math.min(seg.start[2], seg.end[2]) - pad,
  ];
  const hi = [
    Math.max(seg.start[0], seg.end[0]) + pad,
    Math.max(seg.start[1], seg.end[1]) + pad,
    Math.max(seg.start[2], seg.end[2]) + pad,
  ];
  const from = [0, 0, 0];
  const to = [0, 0, 0];
  for (let axis = 0; axis < 3; axis++) {
    const arr = lines[axis];
    const len = dims[axis];
    let f = 0;
    while (f < len && arr[f] < lo[axis]) f++;
    let t = len - 1;
    while (t >= 0 && arr[t] > hi[axis]) t--;
    from[axis] = f;
    to[axis] = t;
  }
  for (let axis = 0; axis < 3; axis++) {
    const ax0 = axis === 0 ? Math.max(0, from[0] - 1) : from[0];
    const ax1 = axis === 0 ? Math.min(nx - 2, to[0]) : to[0];
    const ay0 = axis === 1 ? Math.max(0, from[1] - 1) : from[1];
    const ay1 = axis === 1 ? Math.min(ny - 2, to[1]) : to[1];
    const az0 = axis === 2 ? Math.max(0, from[2] - 1) : from[2];
    const az1 = axis === 2 ? Math.min(nz - 2, to[2]) : to[2];
    const edgeBase = axis * totalNodes;
    for (let zi = az0; zi <= az1; zi++) {
      const z1 = linesZ[zi];
      const z2 = axis === 2 ? linesZ[zi + 1] : z1;
      const zOff = zi * nxy;
      for (let yi = ay0; yi <= ay1; yi++) {
        const y1 = linesY[yi];
        const y2 = axis === 1 ? linesY[yi + 1] : y1;
        const yzOff = zOff + yi * nx;
        for (let xi = ax0; xi <= ax1; xi++) {
          const edgeIdx = edgeBase + yzOff + xi;
          if (here[edgeIdx] < minHere) continue;
          const x1 = linesX[xi];
          const x2 = axis === 0 ? linesX[xi + 1] : x1;
          const d = segmentMinDist3(x1, y1, z1, x2, y2, z2, seg.start[0], seg.start[1], seg.start[2], seg.end[0], seg.end[1], seg.end[2]);
          if (d < pad - 1e-5) past[edgeIdx] += bump;
        }
      }
    }
  }
}

function collectGridNodesOnSegments(grid: RoutingGrid, segments: [V3, V3][]): Set<number> {
  const { linesX, linesY, linesZ, nx, nxy } = grid;
  const strides = [1, nx, nxy];
  const nodes = new Set<number>();

  for (const [segA, segB] of segments) {
    const ax = findNearestIndex(linesX, segA[0]);
    const ay = findNearestIndex(linesY, segA[1]);
    const az = findNearestIndex(linesZ, segA[2]);
    const bx = findNearestIndex(linesX, segB[0]);
    const by = findNearestIndex(linesY, segB[1]);
    const bz = findNearestIndex(linesZ, segB[2]);
    const startNode = ax + ay * nx + az * nxy;
    const endNode = bx + by * nx + bz * nxy;
    if (startNode === endNode) {
      nodes.add(startNode);
      continue;
    }
    const diffs = [bx - ax, by - ay, bz - az];
    const axis = Math.abs(diffs[0]) >= Math.abs(diffs[1]) && Math.abs(diffs[0]) >= Math.abs(diffs[2])
      ? 0
      : Math.abs(diffs[1]) >= Math.abs(diffs[2]) ? 1 : 2;
    const step = diffs[axis] > 0 ? strides[axis] : -strides[axis];
    const count = Math.abs(diffs[axis]);
    let cur = startNode;
    for (let stepIdx = 0; stepIdx <= count; stepIdx++) {
      nodes.add(cur);
      cur += step;
    }
  }
  return nodes;
}

function collectReuseEdges(grid: RoutingGrid, prevPaths: V3[][]): Set<number> {
  const { linesX, linesY, linesZ, nx, nxy, totalNodes } = grid;
  const strides = [1, nx, nxy];
  const edges = new Set<number>();

  for (const poly of prevPaths) {
    for (let idx = 0; idx < poly.length - 1; idx++) {
      const a = poly[idx], b = poly[idx + 1];
      const ax = findNearestIndex(linesX, a[0]);
      const ay = findNearestIndex(linesY, a[1]);
      const az = findNearestIndex(linesZ, a[2]);
      const bx = findNearestIndex(linesX, b[0]);
      const by = findNearestIndex(linesY, b[1]);
      const bz = findNearestIndex(linesZ, b[2]);
      const diffs = [bx - ax, by - ay, bz - az];
      let cur = ax + ay * nx + az * nxy;
      // Walk each axis with non-zero delta so diagonal buildable shortcuts still give A* reuse bias along their corridor.
      for (let axis = 0; axis < 3; axis++) {
        const count = Math.abs(diffs[axis]);
        if (count === 0) continue;
        const step = diffs[axis] > 0 ? strides[axis] : -strides[axis];
        for (let s = 0; s < count; s++) {
          const nxt = cur + step;
          const edgeNode = step > 0 ? cur : nxt;
          edges.add(axis * totalNodes + edgeNode);
          cur = nxt;
        }
      }
    }
  }
  return edges;
}

type AStarScratch = {
  gCost: Float64Array;
  parent: Int32Array;
  stamp: Int32Array;
  heapF: Float64Array;
  heapState: Int32Array;
  mark: number;
  fastPopsLeft: number;
  fullPopsUsed: number;
};

function createAStarScratch(totalNodes: number): AStarScratch {
  const stateCount = totalNodes * 7;
  if (GRID_POOL.gCost.length < stateCount) {
    const cap = stateCount > 500_000
      ? Math.ceil(stateCount * 1.1)
      : Math.max(stateCount, GRID_POOL.gCost.length * 2, 1 << 17);
    GRID_POOL.gCost = new Float64Array(cap);
    GRID_POOL.parent = new Int32Array(cap);
    GRID_POOL.stamp = new Int32Array(cap);
    GRID_POOL.mark = 0;
  }
  if (GRID_POOL.mark > 1_000_000_000) {
    GRID_POOL.stamp.fill(0);
    GRID_POOL.mark = 0;
  }
  return GRID_POOL;
}

type PreparedKeepApartSeg = {
  seg: FrameSegment;
  segLen: number;
  uX: number; uY: number; uZ: number;
  minX: number; maxX: number;
  minY: number; maxY: number;
  minZ: number; maxZ: number;
  padXY: number;
  padZ: number;
};

type LazyKeepApartLookup = {
  get: (edgeIdx: number, axis: 0 | 1 | 2, ax: number, ay: number, az: number, bx: number, by: number, bz: number) => number;
};

const LAZY_KA_CELL_MM = 16.0;

/** 2D XY spatial-hash lazy keep-apart evaluator for fast drags: computes exact edgeKeepApartRateInt only for edges A* visits. */
function createLazyKeepApart(
  segs: readonly FrameSegment[],
  wireRadiusMm: number,
  wantedGapMm: number,
  cacheArr: Int16Array,
  stampArr: Int32Array,
  mark: number,
): LazyKeepApartLookup | undefined {
  if (wantedGapMm <= 0 || segs.length === 0) return undefined;
  const prepared: PreparedKeepApartSeg[] = [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const dx = seg.end[0] - seg.start[0];
    const dy = seg.end[1] - seg.start[1];
    const dz = seg.end[2] - seg.start[2];
    const segLen = Math.hypot(dx, dy, dz);
    if (segLen < 0.25) continue;
    const sumR = seg.radiusMm + wireRadiusMm;
    const padXY = sumR + wantedGapMm + 0.05;
    const padZ = sumR + Math.max(wantedGapMm, OVERHANG_MAX_DZ_MM) + 0.05;
    const sMinX = (seg.start[0] < seg.end[0] ? seg.start[0] : seg.end[0]) - padXY;
    const sMaxX = (seg.start[0] > seg.end[0] ? seg.start[0] : seg.end[0]) + padXY;
    const sMinY = (seg.start[1] < seg.end[1] ? seg.start[1] : seg.end[1]) - padXY;
    const sMaxY = (seg.start[1] > seg.end[1] ? seg.start[1] : seg.end[1]) + padXY;
    const sMinZ = (seg.start[2] < seg.end[2] ? seg.start[2] : seg.end[2]) - padZ;
    const sMaxZ = (seg.start[2] > seg.end[2] ? seg.start[2] : seg.end[2]) + padZ;
    if (sMinX < minX) minX = sMinX; if (sMaxX > maxX) maxX = sMaxX;
    if (sMinY < minY) minY = sMinY; if (sMaxY > maxY) maxY = sMaxY;
    prepared.push({
      seg, segLen, uX: dx / segLen, uY: dy / segLen, uZ: dz / segLen,
      minX: sMinX, maxX: sMaxX, minY: sMinY, maxY: sMaxY, minZ: sMinZ, maxZ: sMaxZ,
      padXY, padZ,
    });
  }
  if (prepared.length === 0) return undefined;
  const invCell = 1 / LAZY_KA_CELL_MM;
  const cols = Math.max(1, Math.min(256, Math.ceil((maxX - minX) * invCell) + 1));
  const rows = Math.max(1, Math.min(256, Math.ceil((maxY - minY) * invCell) + 1));
  const cellCount = cols * rows;
  const counts = new Int32Array(cellCount);
  for (let i = 0; i < prepared.length; i++) {
    const p = prepared[i];
    const c0 = Math.max(0, Math.min(cols - 1, Math.floor((p.minX - minX) * invCell)));
    const c1 = Math.max(0, Math.min(cols - 1, Math.floor((p.maxX - minX) * invCell)));
    const r0 = Math.max(0, Math.min(rows - 1, Math.floor((p.minY - minY) * invCell)));
    const r1 = Math.max(0, Math.min(rows - 1, Math.floor((p.maxY - minY) * invCell)));
    for (let r = r0; r <= r1; r++) {
      const base = r * cols;
      for (let c = c0; c <= c1; c++) counts[base + c]++;
    }
  }
  const starts = new Int32Array(cellCount + 1);
  for (let i = 0; i < cellCount; i++) starts[i + 1] = starts[i] + counts[i];
  const indices = new Int32Array(starts[cellCount]);
  const write = new Int32Array(starts.subarray(0, cellCount));
  for (let i = 0; i < prepared.length; i++) {
    const p = prepared[i];
    const c0 = Math.max(0, Math.min(cols - 1, Math.floor((p.minX - minX) * invCell)));
    const c1 = Math.max(0, Math.min(cols - 1, Math.floor((p.maxX - minX) * invCell)));
    const r0 = Math.max(0, Math.min(rows - 1, Math.floor((p.minY - minY) * invCell)));
    const r1 = Math.max(0, Math.min(rows - 1, Math.floor((p.maxY - minY) * invCell)));
    for (let r = r0; r <= r1; r++) {
      const base = r * cols;
      for (let c = c0; c <= c1; c++) indices[write[base + c]++] = i;
    }
  }
  const segSeen = new Int32Array(prepared.length);
  let segQueryMark = 0;

  return {
    get(edgeIdx, axis, ax, ay, az, bx, by, bz) {
      if (stampArr[edgeIdx] === mark) return cacheArr[edgeIdx];
      let total = 0;
      if (bx >= minX && ax <= maxX && by >= minY && ay <= maxY) {
        const c0 = Math.max(0, Math.min(cols - 1, Math.floor((ax - minX) * invCell)));
        const c1 = Math.max(0, Math.min(cols - 1, Math.floor((bx - minX) * invCell)));
        const r0 = Math.max(0, Math.min(rows - 1, Math.floor((ay - minY) * invCell)));
        const r1 = Math.max(0, Math.min(rows - 1, Math.floor((by - minY) * invCell)));
        const multiCell = c0 !== c1 || r0 !== r1;
        const qm = multiCell ? ++segQueryMark : 0;
        for (let r = r0; r <= r1; r++) {
          const base = r * cols;
          for (let c = c0; c <= c1; c++) {
            const cell = base + c;
            const end = starts[cell + 1];
            for (let k = starts[cell]; k < end; k++) {
              const si = indices[k];
              if (multiCell) {
                if (segSeen[si] === qm) continue;
                segSeen[si] = qm;
              }
              const p = prepared[si];
              if (bx < p.minX || ax > p.maxX || by < p.minY || ay > p.maxY || bz < p.minZ || az > p.maxZ) continue;
              activeKeepApartChecks++;
              const rate = edgeKeepApartRateInt(
                axis, ax, ay, az, bx, by, bz,
                p.seg, p.segLen, p.uX, p.uY, p.uZ,
                wireRadiusMm, wantedGapMm,
              );
              if (rate > 0) {
                total += rate;
                if (total >= MAX_KEEP_APART_RATE_INT) {
                  total = MAX_KEEP_APART_RATE_INT;
                  break;
                }
              }
            }
            if (total >= MAX_KEEP_APART_RATE_INT) break;
          }
          if (total >= MAX_KEEP_APART_RATE_INT) break;
        }
      }
      stampArr[edgeIdx] = mark;
      cacheArr[edgeIdx] = total;
      return total;
    },
  };
}

/** Stage 6a: zero-allocation 3D A* with shared-plane preference, 2.54 mm parallel discount, and bend alignment. */
function findShortestPath(
  grid: RoutingGrid,
  scratch: AStarScratch,
  netIdx: number,
  treeNodes: Set<number>,
  goalNode: number,
  pressure: number,
  weights: RouterWeights,
  reuseEdges: Set<number> | undefined,
  deadlineMs: number,
  fastMode: boolean,
  preferredTreeNodes?: Set<number>,
  maxAstarPops = FULL_MAX_ASTAR_POPS,
  maxTotalPops = FULL_MAX_TOTAL_POPS,
  round = 0,
  keepApartArr?: Int16Array,
  hasGroundFrame = true,
  isKinetic = false,
  isPolishRound = false,
  lazyKeepApart?: LazyKeepApartLookup,
): { path: number[] | null; timedOut: boolean; safetyExpired: boolean } {
  const {
    linesX, linesY, linesZ, nx, ny, nz, nxy, totalNodes,
    wall, here, past, nearRun, bendCountX, bendCountY,
    legOwner, legMulti, doorsByNet, planeZMask,
  } = grid;

  scratch.mark++;
  const mark = scratch.mark;
  const { gCost, parent, stamp } = scratch;
  let heapF = scratch.heapF;
  let heapState = scratch.heapState;
  let heapLen = 0;

  const pushHeap = (fVal: number, state: number): void => {
    if (heapLen === heapF.length) {
      const nextF = new Float64Array(heapLen * 2);
      const nextS = new Int32Array(heapLen * 2);
      nextF.set(heapF);
      nextS.set(heapState);
      heapF = nextF;
      heapState = nextS;
      scratch.heapF = heapF;
      scratch.heapState = heapState;
    }
    let idx = heapLen++;
    while (idx > 0) {
      const par = (idx - 1) >> 1;
      if (heapF[par] <= fVal) break;
      heapF[idx] = heapF[par];
      heapState[idx] = heapState[par];
      idx = par;
    }
    heapF[idx] = fVal;
    heapState[idx] = state;
  };

  const popHeap = (): number => {
    const top = heapState[0];
    const lastF = heapF[--heapLen];
    const lastS = heapState[heapLen];
    let idx = 0;
    for (;;) {
      let child = (idx << 1) + 1;
      if (child >= heapLen) break;
      if (child + 1 < heapLen && heapF[child + 1] < heapF[child]) child++;
      if (heapF[child] >= lastF) break;
      heapF[idx] = heapF[child];
      heapState[idx] = heapState[child];
      idx = child;
    }
    heapF[idx] = lastF;
    heapState[idx] = lastS;
    return top;
  };

  const goalX = linesX[goalNode % nx];
  const goalY = linesY[((goalNode / nx) | 0) % ny];
  const goalZ = linesZ[(goalNode / nxy) | 0];
  const ownDoors = doorsByNet.get(netIdx);

  // Bounded reverse BFS from goalNode (up to 320 nodes, ~0.02 ms):
  // mathematically proves when a pin is trapped inside a walled-off pocket (e.g. thick wire or overlapping body)
  // so A* never floods millions of nodes trying to reach an unreachable goal.
  if (!treeNodes.has(goalNode)) {
    const POCKET_LIMIT = 1200;
    const bfsQueue = new Int32Array(POCKET_LIMIT);
    const bfsSeen = new Set<number>([goalNode]);
    bfsQueue[0] = goalNode;
    let qHead = 0, qTail = 1;
    let escaped = false;
    while (qHead < qTail) {
      const cur = bfsQueue[qHead++];
      const cx = cur % nx;
      const cy = ((cur / nx) | 0) % ny;
      const cz = (cur / nxy) | 0;
      const tryNbr = (axis: number, edgeNode: number, nbr: number) => {
        if (escaped || bfsSeen.has(nbr)) return;
        const eIdx = axis * totalNodes + edgeNode;
        if (wall[eIdx] !== 0 && (ownDoors === undefined || !ownDoors.has(eIdx))) return;
        if (treeNodes.has(nbr) || qTail >= POCKET_LIMIT) {
          escaped = true;
          return;
        }
        bfsSeen.add(nbr);
        bfsQueue[qTail++] = nbr;
      };
      if (cx + 1 < nx) tryNbr(0, cur, cur + 1);
      if (cx > 0) tryNbr(0, cur - 1, cur - 1);
      if (cy + 1 < ny) tryNbr(1, cur, cur + nx);
      if (cy > 0) tryNbr(1, cur - nx, cur - nx);
      if (cz + 1 < nz) tryNbr(2, cur, cur + nxy);
      if (cz > 0) tryNbr(2, cur - nxy, cur - nxy);
      if (escaped) break;
    }
    if (!escaped) return { path: null, timedOut: false, safetyExpired: false };
  }
  // Keep exact admissible heuristic on normal grids (< 60k nodes) for shortest/calmest routes.
  // On large/kinetic grids, focus A* toward the goal (and slightly inflate on congested rip-up rounds)
  // so high congestion penalties never flood hundreds of thousands of empty-air nodes.
  const maxGridSpanMm = Math.max(
    linesX[nx - 1] - linesX[0],
    linesY[ny - 1] - linesY[0],
    linesZ[nz - 1] - linesZ[0],
  );
  const heuristicScale = fastMode
    ? weights.lengthPerMm
    : maxGridSpanMm >= 400
      ? weights.lengthPerMm * (1.28 + 0.15 * Math.min(round, 4))
      : ((round >= 2 && scratch.fullPopsUsed >= 450_000) || (isKinetic && maxGridSpanMm >= 180) || (round >= 1 && maxGridSpanMm >= 240))
        ? weights.lengthPerMm * (1.15 + 0.12 * Math.min(round, 4))
        : keepApartArr && (totalNodes >= 45_000 || maxGridSpanMm >= 200)
          ? weights.lengthPerMm * 1.25
          : keepApartArr && maxGridSpanMm >= 160
            ? weights.lengthPerMm * 1.18
            : keepApartArr && totalNodes >= 10_000
              ? weights.lengthPerMm * 1.12
              : totalNodes >= 100_000
                ? weights.lengthPerMm * (reuseEdges ? 0.9 : 0.95)
                : weights.lengthPerMm * Math.min(1, weights.parallelDiscount) * (reuseEdges ? Math.min(1, weights.reuseDiscount) : 1);

  for (const nodeIdx of treeNodes) {
    const startState = nodeIdx * 7 + 6;
    const seedBias = preferredTreeNodes && preferredTreeNodes.size > 0 && !preferredTreeNodes.has(nodeIdx) ? 18.0 : 0;
    gCost[startState] = seedBias;
    stamp[startState] = mark;
    parent[startState] = -1;
    const tx = linesX[nodeIdx % nx];
    const ty = linesY[((nodeIdx / nx) | 0) % ny];
    const tz = linesZ[(nodeIdx / nxy) | 0];
    const hVal = (Math.abs(tx - goalX) + Math.abs(ty - goalY) + Math.abs(tz - goalZ)) * heuristicScale;
    pushHeap(seedBias + hVal, startState);
  }

  const dirDeltas = [1, -1, nx, -nx, nxy, -nxy];
  let popped = 0;

  while (heapLen > 0) {
    if (fastMode) {
      if (--scratch.fastPopsLeft <= 0) {
        return { path: null, timedOut: true, safetyExpired: false };
      }
    } else {
      popped++;
      scratch.fullPopsUsed++;
      if (popped > maxAstarPops || scratch.fullPopsUsed > maxTotalPops) {
        return { path: null, timedOut: true, safetyExpired: false };
      }
      if ((popped & 4095) === 0 && performance.now() > deadlineMs) {
        return { path: null, timedOut: true, safetyExpired: true };
      }
    }
    const state = popHeap();
    const nodeIdx = (state / 7) | 0;
    const prevDir = state % 7;

    if (nodeIdx === goalNode) {
      const result: number[] = [nodeIdx];
      for (let cursor = parent[state]; cursor >= 0; cursor = parent[cursor]) {
        result.push((cursor / 7) | 0);
      }
      return { path: result, timedOut: false, safetyExpired: false };
    }

    const cx = nodeIdx % nx;
    const cy = ((nodeIdx / nx) | 0) % ny;
    const cz = (nodeIdx / nxy) | 0;
    const onSharedPlane = planeZMask[cz] === 1;
    const bendAligned = bendCountX[cx] > 0 || bendCountY[cy] > 0;
    const baseG = gCost[state];

    for (let dir = 0; dir < 6; dir++) {
      const axis = dir >> 1;
      const forward = (dir & 1) === 0;
      if (axis === 0) {
        if (forward ? cx + 1 >= nx : cx === 0) continue;
      } else if (axis === 1) {
        if (forward ? cy + 1 >= ny : cy === 0) continue;
      } else {
        if (forward ? cz + 1 >= nz : cz === 0) continue;
      }
      if (prevDir < 6 && dir === (prevDir ^ 1)) continue;

      const nextNode = nodeIdx + dirDeltas[dir];
      const edgeIdx = axis * totalNodes + (forward ? nodeIdx : nextNode);
      if (wall[edgeIdx] && (!ownDoors || !ownDoors.has(edgeIdx))) continue;

      let segLen: number;
      let mx = cx, my = cy, mz = cz;
      if (axis === 0) {
        mx = forward ? cx + 1 : cx - 1;
        segLen = Math.abs(linesX[mx] - linesX[cx]);
      } else if (axis === 1) {
        my = forward ? cy + 1 : cy - 1;
        segLen = Math.abs(linesY[my] - linesY[cy]);
      } else {
        mz = forward ? cz + 1 : cz - 1;
        segLen = Math.abs(linesZ[mz] - linesZ[cz]);
      }

      let foreignLegCount = 0;
      const owner = legOwner[edgeIdx];
      if (owner !== LEG_NONE) {
        if (owner === LEG_MULTI) {
          const list = legMulti.get(edgeIdx)!;
          for (let idx = 0; idx < list.length; idx++) {
            if (list[idx] !== netIdx) foreignLegCount++;
          }
        } else if (owner !== netIdx) {
          foreignLegCount = 1;
        }
      }

      const keepApartInt = lazyKeepApart
        ? lazyKeepApart.get(
            edgeIdx,
            axis as 0 | 1 | 2,
            linesX[cx < mx ? cx : mx],
            linesY[cy < my ? cy : my],
            linesZ[cz < mz ? cz : mz],
            linesX[cx > mx ? cx : mx],
            linesY[cy > my ? cy : my],
            linesZ[cz > mz ? cz : mz],
          )
        : keepApartArr
          ? keepApartArr[edgeIdx]
          : 0;
      let edgeMult = weights.lengthPerMm;
      if (axis < 2) {
        if (!onSharedPlane) edgeMult *= weights.offPlaneMult;
        if (nearRun[edgeIdx] > 0 && keepApartInt <= 0) edgeMult *= weights.parallelDiscount;
      } else {
        edgeMult *= weights.heightChangeMult;
      }
      if (reuseEdges && reuseEdges.has(edgeIdx)) edgeMult *= weights.reuseDiscount;

      const presentPenalty = here[edgeIdx] * pressure;
      let stepCost = segLen * edgeMult * (1 + past[edgeIdx]) * (1 + presentPenalty * weights.contestedMult)
        + presentPenalty * weights.contestedAdd
        + foreignLegCount * weights.foreignLegCost;

      if (keepApartInt > 0) {
        const capped = keepApartInt > MAX_KEEP_APART_RATE_INT ? MAX_KEEP_APART_RATE_INT : keepApartInt;
        const scale = fastMode
          ? (reuseEdges && reuseEdges.has(edgeIdx) ? 0.0 : 1.0)
          : isPolishRound
            ? (scratch.fullPopsUsed < 250_000 ? 1.5 : 1.0)
            : (!hasGroundFrame && round >= 1)
              ? 0.0
              : (!isKinetic && scratch.fullPopsUsed >= 550_000)
                ? 0.2
                : round === 0
                  ? 1.0
                  : round === 1
                    ? 0.7
                    : round === 2
                      ? 0.55
                      : 0.35;
        stepCost += segLen * (capped * (scale / KEEP_APART_RATE_SCALE));
      }

      if (prevDir < 6 && dir !== prevDir) {
        stepCost += bendAligned ? weights.bendCost * weights.alignBendDiscount : weights.bendCost;
      }

      const nextState = nextNode * 7 + dir;
      const nextG = baseG + stepCost;
      if (stamp[nextState] !== mark || nextG < gCost[nextState] - 1e-9) {
        stamp[nextState] = mark;
        gCost[nextState] = nextG;
        parent[nextState] = state;
        const hVal = (Math.abs(linesX[mx] - goalX) + Math.abs(linesY[my] - goalY) + Math.abs(linesZ[mz] - goalZ)) * heuristicScale;
        pushHeap(nextG + hVal, nextState);
      }
    }
  }

  return { path: null, timedOut: false, safetyExpired: false };
}

function findNetJoints(paths: V3[][], frameConnect: [V3, V3][], frameJoints: V3[]): V3[] {
  const joints: V3[] = frameJoints.map(pt => [pt[0], pt[1], pt[2]]);
  const addUnique = (pt: V3): void => {
    for (const existing of joints) {
      if (dist3Mm(existing, pt) < 0.08) return;
    }
    joints.push([pt[0], pt[1], pt[2]]);
  };

  for (let i = 0; i < paths.length; i++) {
    const poly = paths[i];
    if (poly.length < 2) continue;
    // Any vertex (endpoint or interior pass-through) touching the ground frame is a solder joint.
    for (const pt of poly) {
      for (const [segA, segB] of frameConnect) {
        const d = segmentMinDist3(pt[0], pt[1], pt[2], pt[0], pt[1], pt[2], segA[0], segA[1], segA[2], segB[0], segB[1], segB[2]);
        if (d < 0.08) { addUnique(pt); break; }
      }
    }
    for (const ep of [poly[0], poly[poly.length - 1]]) {
      // Check if this endpoint forms a T-joint with another polyline of the same net
      for (let j = 0; j < paths.length; j++) {
        if (j === i) continue;
        const other = paths[j];
        for (let k = 0; k < other.length - 1; k++) {
          const d = segmentMinDist3(
            ep[0], ep[1], ep[2], ep[0], ep[1], ep[2],
            other[k][0], other[k][1], other[k][2], other[k + 1][0], other[k + 1][1], other[k + 1][2],
          );
          if (d < 0.08) { addUnique(ep); break; }
        }
      }
    }
  }
  return joints;
}

function makeSegmentBoxGroup(ownerIndex: number, segments: FrameSegment[]): SegmentBoxGroup {
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  let maxRadiusMm = 0;
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (s.radiusMm > maxRadiusMm) maxRadiusMm = s.radiusMm;
    const x0 = s.start[0] < s.end[0] ? s.start[0] : s.end[0];
    const x1 = s.start[0] > s.end[0] ? s.start[0] : s.end[0];
    const y0 = s.start[1] < s.end[1] ? s.start[1] : s.end[1];
    const y1 = s.start[1] > s.end[1] ? s.start[1] : s.end[1];
    const z0 = s.start[2] < s.end[2] ? s.start[2] : s.end[2];
    const z1 = s.start[2] > s.end[2] ? s.start[2] : s.end[2];
    if (x0 < minX) minX = x0; if (x1 > maxX) maxX = x1;
    if (y0 < minY) minY = y0; if (y1 > maxY) maxY = y1;
    if (z0 < minZ) minZ = z0; if (z1 > maxZ) maxZ = z1;
  }
  return { ownerIndex, segments, minX, maxX, minY, maxY, minZ, maxZ, maxRadiusMm };
}

function buildRoundContext(
  obbs: PartObb[],
  pins: PinInfo[],
  netPinsList: PinInfo[][],
  supportSegments: FrameSegment[],
  rawPathsByNet: V3[][][],
  frame: FrameResult,
  pitchPairs: PitchPair[],
  wireRadiusMm: number,
  jointRadiusMm: number,
  minMetalGapMm: number,
): RoundObstacleContext {
  const netCount = rawPathsByNet.length;
  const netSegmentGroups: SegmentBoxGroup[] = rawPathsByNet.map((paths, idx) =>
    makeSegmentBoxGroup(
      idx,
      extractNetMetalSegments(
        paths,
        idx === frame.frameNetIndex ? frame.finalPaths : idx === frame.plusFrame?.netIndex ? frame.plusFrame.finalPaths : [],
        netPinsList[idx],
        wireRadiusMm,
        jointRadiusMm,
      ),
    ),
  );

  const pinTipsByNet: V3[][] = Array.from({ length: netCount }, () => []);
  const legGroupsByPart = new Map<string, PartLegGroup>();
  for (const pin of pins) {
    if (pin.netIndex >= 0 && pin.netIndex < netCount) {
      pinTipsByNet[pin.netIndex].push(pin.tip);
    }
    if (pin.legs.length === 0) continue;
    let grp = legGroupsByPart.get(pin.partId);
    if (!grp) {
      grp = {
        pins: [],
        minX: Infinity, maxX: -Infinity,
        minY: Infinity, maxY: -Infinity,
        minZ: Infinity, maxZ: -Infinity,
        maxRadiusMm: 0,
      };
      legGroupsByPart.set(pin.partId, grp);
    }
    grp.pins.push({ netIndex: pin.netIndex, legs: pin.legs });
    for (const s of pin.legs) {
      if (s.radiusMm > grp.maxRadiusMm) grp.maxRadiusMm = s.radiusMm;
      const x0 = s.start[0] < s.end[0] ? s.start[0] : s.end[0];
      const x1 = s.start[0] > s.end[0] ? s.start[0] : s.end[0];
      const y0 = s.start[1] < s.end[1] ? s.start[1] : s.end[1];
      const y1 = s.start[1] > s.end[1] ? s.start[1] : s.end[1];
      const z0 = s.start[2] < s.end[2] ? s.start[2] : s.end[2];
      const z1 = s.start[2] > s.end[2] ? s.start[2] : s.end[2];
      if (x0 < grp.minX) grp.minX = x0; if (x1 > grp.maxX) grp.maxX = x1;
      if (y0 < grp.minY) grp.minY = y0; if (y1 > grp.maxY) grp.maxY = y1;
      if (z0 < grp.minZ) grp.minZ = z0; if (z1 > grp.maxZ) grp.maxZ = z1;
    }
  }
  const partLegGroups = [...legGroupsByPart.values()];
  const supportGroup = makeSegmentBoxGroup(-1, supportSegments);

  const pitchZonesByNet: { tipA: V3; tipB: V3; pitchMm: number }[][] = Array.from({ length: netCount }, () => []);
  for (const pair of pitchPairs) {
    if (pair.netA >= 0 && pair.netA < netCount) {
      pitchZonesByNet[pair.netA].push({ tipA: pair.tipA, tipB: pair.tipB, pitchMm: pair.pitchMm });
    }
    if (pair.netB >= 0 && pair.netB < netCount) {
      pitchZonesByNet[pair.netB].push({ tipA: pair.tipA, tipB: pair.tipB, pitchMm: pair.pitchMm });
    }
  }

  return {
    obbs,
    partLegGroups,
    supportGroup,
    netSegmentGroups,
    wireRadiusMm,
    minMetalGapMm,
    pinTipsByNet,
    pitchZonesByNet,
  };
}

function samePoint(a: V3, b: V3): boolean {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < 1e-3;
}

function sameConnectSegments(a: [V3, V3][], b: [V3, V3][]): boolean {
  if (a.length !== b.length) return false;
  for (let idx = 0; idx < a.length; idx++) {
    if (!samePoint(a[idx][0], b[idx][0]) || !samePoint(a[idx][1], b[idx][1])) return false;
  }
  return true;
}

function netScoreMm(paths: V3[][]): number {
  return pathsLengthMm(paths) + BEND_SCORE_MM * countRawBends(paths);
}

/** How much longer a red and a black wire may run near each other when that removes a kink too short to bend. */
const KEEP_APART_SLACK_MM = 1.5;

/**
 * Strengthen weak parts so every control holds 10 N and every other part holds 2 N in both wire styles.
 * Priority 1: ground-wire legs/braces (ground first). Priority 2: structural support legs (same gauge)
 * under parts that ground wires alone cannot hold (e.g. tall controls or switches with no ground pin).
 * Every added wire carries ground current or directly holds up a weak part and is checked against
 * final rounded wires, joints, pin legs, bodies, supports, and meshes before acceptance.
 */
function strengthenWeakParts(
  input: TogetherInput,
  frame: FrameResult,
  outNets: TogetherNetResult[],
  rawPathsByName: Map<string, V3[][]>,
  cachedNets: CachedNetState[],
  roundCtx: RoundObstacleContext,
  bendRadiusMm: number,
  obbs: PartObb[],
  pins: PinInfo[],
  netPinsList: PinInfo[][],
  supportSegments: FrameSegment[],
  pitchPairs: PitchPair[],
  wireRadiusMm: number,
  minMetalGapMm: number,
  maxEvals: number,
  safetyDeadlineMs: number,
  supplySides: Int8Array,
  keepApartGapMm: number,
): { safetyExpired: boolean; evalsUsed: number } {
  const gndIdx = frame.frameNetIndex;
  if (gndIdx < 0 || frame.rawPaths.length === 0) return { safetyExpired: false, evalsUsed: 0 };
  let evalsUsed = 0;
  let safetyExpired = false;
  let slowClockSeen = false;

  const builtParts: Built['parts'] = input.placedParts.map(p => ({
    id: p.id,
    type: p.type,
    pos: p.pos,
    rot: p.rot,
    box: p.meta ? obbs.find(o => o.id === p.id)?.worldBody ?? [p.pos[0], p.pos[0], p.pos[1], p.pos[1], p.pos[2], p.pos[2]] : [p.pos[0], p.pos[0], p.pos[1], p.pos[1], p.pos[2], p.pos[2]],
  }));
  const partById = new Map(input.placedParts.map(p => [p.id, p]));
  const blobJointR = Math.max(input.jointRadiusMm, wireRadiusMm * 1.5);
  const gapTol = minMetalGapMm + 0.05;

  // Precompute compact 3-legged floor anchors for parts already cradled by stationary kinetic structures
  // so candidate loop runs in ~0.4 ms/try instead of solving 200+ decorative rib nodes on every try.
  const kineticProxySupports: Built['supports'] = [];
  if (input.builtKinetic) {
    const kinPts = input.builtKinetic.stationaryStructures
      .filter(st => st.material !== 'belt')
      .flatMap(st => st.paths.flat())
      .filter(pt => pt[2] > FLOOR_Z_MM + 0.6);
    for (const p of input.placedParts) {
      if (!p.meta) continue;
      const heldByKin = kinPts.some(kp => {
        const vx = kp[0] - p.pos[0], vy = kp[1] - p.pos[1], vz = kp[2] - p.pos[2];
        const ax0 = rotPt(p.rot, [1, 0, 0]), ax1 = rotPt(p.rot, [0, 1, 0]), ax2 = rotPt(p.rot, [0, 0, 1]);
        const c0 = ax0[0] * vx + ax0[1] * vy + ax0[2] * vz;
        const c1 = ax1[0] * vx + ax1[1] * vy + ax1[2] * vz;
        const c2 = ax2[0] * vx + ax2[1] * vy + ax2[2] * vz;
        const d = Math.hypot(
          Math.max(p.meta!.box[0] - c0, 0, c0 - p.meta!.box[1]),
          Math.max(p.meta!.box[2] - c1, 0, c1 - p.meta!.box[3]),
          Math.max(p.meta!.box[4] - c2, 0, c2 - p.meta!.box[5]),
        );
        return d < 3.0;
      });
      if (heldByKin) {
        const top: V3 = [p.pos[0], p.pos[1], Math.max(FLOOR_Z_MM + 4, p.pos[2] + 0.5)];
        kineticProxySupports.push({
          dia: 1.6,
          paths: [
            [top, [top[0] - 5, top[1] - 4, FLOOR_Z_MM]],
            [top, [top[0] + 5, top[1] - 4, FLOOR_Z_MM]],
            [top, [top[0], top[1] + 5, FLOOR_Z_MM]],
          ],
          joints: [],
        });
      }
    }
  }
  const evalExactStrength = (gndFinalPaths: V3[][], extraSupports: Built['supports'] = []) => {
    evalsUsed++;
    // The clock only reports the timeout; it never changes the bracing chosen (fixed work budgets do that).
    if (performance.now() > safetyDeadlineMs) slowClockSeen = true;
    const allSupports = [...input.supports, ...extraSupports];
    const tempBuilt: Built = {
      parts: builtParts,
      nets: outNets.map((net, idx) => ({
        name: net.name,
        kind: net.kind,
        dia: net.dia,
        paths: idx === gndIdx ? gndFinalPaths : net.paths,
        joints: [],
      })),
      heights: {},
      supports: allSupports,
      ...(input.builtKinetic ? { kinetic: input.builtKinetic } : {}),
      faults: [],
      ms: 0,
    };
    return strength(input.spec, input.partsMeta, tempBuilt);
  };

  // For large circuits (>= 25 parts; below that it picked braces that left parts weak), candidate comparison uses pre-rounded centerlines for non-frame wires
  // (shrinking the O(N^3) FEM matrix ~4x) while always keeping frame.finalPaths intact so floor feet stay exact.
  const useCoarseCandidateFem = builtParts.length >= 25 && !input.builtKinetic;
  const evalStrength = (gndRawPaths: V3[][], gndRoundedPaths: V3[][], extraSupports: Built['supports'] = []) => {
    if (!useCoarseCandidateFem) {
      return evalExactStrength([...frame.finalPaths, ...gndRoundedPaths], extraSupports);
    }
    evalsUsed++;
    if (performance.now() > safetyDeadlineMs) slowClockSeen = true;
    const allSupports = [...input.supports, ...kineticProxySupports, ...extraSupports];
    const tempBuilt: Built = {
      parts: builtParts,
      nets: outNets.map((net, idx) => ({
        name: net.name,
        kind: net.kind,
        dia: net.dia,
        paths: idx === gndIdx
          ? [...frame.finalPaths, ...gndRawPaths]
          : idx === frame.plusFrame?.netIndex
            ? net.paths
            : (rawPathsByName.get(net.name) ?? net.paths),
        joints: [],
      })),
      heights: {},
      supports: allSupports,
      faults: [],
      ms: 0,
    };
    return strength(input.spec, input.partsMeta, tempBuilt);
  };

  let curGndRaw = outNets[gndIdx].rawPaths;
  let curGndRounded = outNets[gndIdx].paths.slice(frame.finalPaths.length);
  let curPress = evalExactStrength(outNets[gndIdx].paths);
  const weakOf = (press: ReturnType<typeof evalStrength>) => press.filter(p => !p.held || p.limit < p.force);
  if (weakOf(curPress).length === 0) return { safetyExpired, evalsUsed };

  // Build final rounded metal segments (wires + pin joints + T-joints) for every net
  const netFinalMetal = (idx: number, paths: V3[][], joints: V3[]): FrameSegment[] => {
    const segs = extractNetMetalSegments(paths, [], netPinsList[idx], wireRadiusMm, input.jointRadiusMm);
    for (const j of joints) segs.push({ start: j, end: j, radiusMm: blobJointR });
    return segs;
  };
  const foreignSegs: FrameSegment[][] = [];
  const foreignNetIndices: number[] = [];
  const plusSideSegs: FrameSegment[] = [];
  for (let idx = 0; idx < outNets.length; idx++) {
    if (idx === gndIdx) continue;
    const metal = netFinalMetal(idx, outNets[idx].paths, outNets[idx].joints);
    const rawP = rawPathsByName.get(outNets[idx].name);
    if (rawP) metal.push(...extractSegments(rawP, wireRadiusMm));
    foreignSegs.push(metal);
    foreignNetIndices.push(idx);
    if (supplySides[idx] === 1) {
      for (const s of extractSegments(outNets[idx].paths, wireRadiusMm)) plusSideSegs.push(s);
    }
  }
  const gndPins = netPinsList[gndIdx];
  const gndPinsByPart = new Map<string, PinInfo[]>();
  for (const pin of gndPins) {
    let list = gndPinsByPart.get(pin.partId);
    if (!list) { list = []; gndPinsByPart.set(pin.partId, list); }
    list.push(pin);
  }

  // Build part adjacency across all nets so weakening on a non-ground part can stiffen its ground-connected neighbour
  const neighboursByPart = new Map<string, Set<string>>();
  for (const net of input.usableNets) {
    const ids = [...new Set(net.resolvedRefs.map(([pid]) => pid))];
    for (const a of ids) {
      let set = neighboursByPart.get(a);
      if (!set) { set = new Set(); neighboursByPart.set(a, set); }
      for (const b of ids) if (b !== a) set.add(b);
    }
  }

  const spineSeg = frame.params?.style === 'minimal' && frame.connectSegments.length > 0 ? frame.connectSegments[0] : null;
  const spineMinX = spineSeg ? Math.min(spineSeg[0][0], spineSeg[1][0]) : 0;
  const spineMaxX = spineSeg ? Math.max(spineSeg[0][0], spineSeg[1][0]) : 0;
  const spineY = spineSeg ? spineSeg[0][1] : 0;
  const spineZ = spineSeg ? spineSeg[0][2] : FLOOR_Z_MM;

  const carrierOf = (w: V3): string => {
    let best = '';
    let far = 3;
    for (const p of input.placedParts) {
      const m = p.meta;
      if (!m) continue;
      const vx = w[0] - p.pos[0], vy = w[1] - p.pos[1], vz = w[2] - p.pos[2];
      const ax0 = rotPt(p.rot, [1, 0, 0]);
      const ax1 = rotPt(p.rot, [0, 1, 0]);
      const ax2 = rotPt(p.rot, [0, 0, 1]);
      const c0 = ax0[0] * vx + ax0[1] * vy + ax0[2] * vz;
      const c1 = ax1[0] * vx + ax1[1] * vy + ax1[2] * vz;
      const c2 = ax2[0] * vx + ax2[1] * vy + ax2[2] * vz;
      const d = Math.hypot(
        Math.max(m.box[0] - c0, 0, c0 - m.box[1]),
        Math.max(m.box[2] - c1, 0, c1 - m.box[3]),
        Math.max(m.box[4] - c2, 0, c2 - m.box[5]),
      );
      if (d < far) { far = d; best = p.id; }
    }
    return best;
  };

  const polyHitsPartBox = (polys: V3[][], partId: string): boolean => {
    const obb = obbs.find(o => o.id === partId);
    if (!obb) return true;
    const pad = input.wireDiaMm + 1.0;
    const wb = obb.worldBody;
    for (const poly of polys) {
      for (let i = 0; i < poly.length - 1; i++) {
        const a = poly[i], b = poly[i + 1];
        if (
          Math.max(a[0], b[0]) >= wb[0] - pad && Math.min(a[0], b[0]) <= wb[1] + pad &&
          Math.max(a[1], b[1]) >= wb[2] - pad && Math.min(a[1], b[1]) <= wb[3] + pad &&
          Math.max(a[2], b[2]) >= wb[4] - pad && Math.min(a[2], b[2]) <= wb[5] + pad
        ) {
          return true;
        }
      }
    }
    return false;
  };

  const gndCandidateClearsAll = (addedPolys: V3[][]): boolean => {
    const bodyMargin = wireRadiusMm + VALIDATE_BODY_CLEAR_MM;
    const addedSegs = extractSegments(addedPolys, wireRadiusMm);
    const addedJoints: FrameSegment[] = [];
    for (const poly of addedPolys) {
      if (poly.length < 2) continue;
      for (const ep of [poly[0], poly[poly.length - 1]]) {
        if (!gndPins.some(p => dist3Mm(p.tip, ep) < 0.05)) {
          addedJoints.push({ start: ep, end: ep, radiusMm: blobJointR });
        }
      }
    }
    for (const seg of addedSegs) {
      for (const obb of obbs) {
        const ownPins = gndPinsByPart.get(obb.id);
        if (ownPins && ownPins.some(ownPin => dist3Mm(seg.start, ownPin.tip) < 0.05 || dist3Mm(seg.end, ownPin.tip) < 0.05)) {
          if (entersOwnBody(seg.start, seg.end, input.wireDiaMm, obb, ownPins)) return false;
          continue;
        }
        if (segmentHitsObb(seg.start[0], seg.start[1], seg.start[2], seg.end[0], seg.end[1], seg.end[2], obb, bodyMargin)) {
          return false;
        }
      }
      for (const sup of supportSegments) {
        const d = segmentMinDist3(
          seg.start[0], seg.start[1], seg.start[2], seg.end[0], seg.end[1], seg.end[2],
          sup.start[0], sup.start[1], sup.start[2], sup.end[0], sup.end[1], sup.end[2],
        );
        if (d - wireRadiusMm - sup.radiusMm < gapTol) return false;
      }
      for (const pin of pins) {
        if (pin.netIndex === gndIdx) continue;
        for (const leg of pin.legs) {
          const closest = segmentClosest3(
            seg.start[0], seg.start[1], seg.start[2], seg.end[0], seg.end[1], seg.end[2],
            leg.start[0], leg.start[1], leg.start[2], leg.end[0], leg.end[1], leg.end[2],
          );
          if (closest.dist - wireRadiusMm - leg.radiusMm < minMetalGapMm - 1e-4) {
            if (!isPitchExcusedLegHit(closest.dist, closest.midX, closest.midY, closest.midZ, gndIdx, pin, pitchPairs)) {
              return false;
            }
          }
        }
      }
    }
    for (const aj of addedJoints) {
      for (const sup of supportSegments) {
        const d = segmentMinDist3(
          aj.start[0], aj.start[1], aj.start[2], aj.end[0], aj.end[1], aj.end[2],
          sup.start[0], sup.start[1], sup.start[2], sup.end[0], sup.end[1], sup.end[2],
        );
        if (d - aj.radiusMm - sup.radiusMm < gapTol) return false;
      }
      for (const pin of pins) {
        if (pin.netIndex === gndIdx) continue;
        for (const leg of pin.legs) {
          const closest = segmentClosest3(
            aj.start[0], aj.start[1], aj.start[2], aj.end[0], aj.end[1], aj.end[2],
            leg.start[0], leg.start[1], leg.start[2], leg.end[0], leg.end[1], leg.end[2],
          );
          if (closest.dist - aj.radiusMm - leg.radiusMm < minMetalGapMm - 1e-4) {
            if (!isPitchExcusedLegHit(closest.dist, closest.midX, closest.midY, closest.midZ, gndIdx, pin, pitchPairs)) {
              return false;
            }
          }
        }
      }
    }
    const addedMetal = [
      ...extractWireAndTJointSegments(addedPolys, [], gndPins, wireRadiusMm, input.jointRadiusMm),
      ...addedJoints,
    ];
    for (let fIdx = 0; fIdx < foreignSegs.length; fIdx++) {
      if (segmentsClash(addedMetal, foreignSegs[fIdx], minMetalGapMm, gndIdx, foreignNetIndices[fIdx], pitchPairs)) {
        return false;
      }
    }
    if (input.meshes) {
      for (const p of input.placedParts) {
        if (!p.meta || !polyHitsPartBox(addedPolys, p.id)) continue;
        const mesh = input.meshes[p.type];
        if (!mesh) continue;
        const ownPins = gndPinsByPart.get(p.id);
        const skipLeads = ownPins
          ? ownPins.map(ownPin => ({ tip: ownPin.tip, pts: ownPin.legs.flatMap(l => [l.start, l.end]) }))
          : undefined;
        const hit = wireMeshOverlap(addedPolys, input.wireDiaMm, p.pos, p.rot, p.meta.box, mesh, skipLeads, undefined, undefined, 0.5, 0.5, false);
        if (hit.volume > 0.5) return false;
      }
    }
    return true;
  };

  // Approach directions for a soldering iron at a table-height joint (top, 45 degrees, shallow sides, level).
  const IRON_DIRECTIONS: V3[] = (() => {
    const unitVec = (v: V3): V3 => { const l = Math.hypot(v[2], v[1], v[0]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
    const dirs: V3[] = [[0, 0, 1]];
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      dirs.push(unitVec([Math.cos(a) * 0.7, Math.sin(a) * 0.7, 0.714]));
      dirs.push(unitVec([Math.cos(a) * 0.985, Math.sin(a) * 0.985, 0.17]));
      dirs.push(unitVec([Math.cos(a), Math.sin(a), 0]));
      dirs.push(unitVec([Math.cos(a) * 0.99, Math.sin(a) * 0.99, -0.12]));
      dirs.push(unitVec([Math.cos(a) * 0.97, Math.sin(a) * 0.97, -0.25]));
    }
    dirs.push([0, 0, -1]);
    return dirs;
  })();

  const supportLegClearsAll = (leg: V3[], ownPartId: string, allNetMetals: FrameSegment[]): boolean => {
    const [topPt, botPt] = leg;
    if (topPt[2] <= FLOOR_Z_MM + 0.6) return false;
    if (carrierOf(topPt) !== ownPartId) return false;
    const ownPart = partById.get(ownPartId);
    const ownMesh = ownPart ? input.meshes?.[basePartType(ownPart.type)] : undefined;
    if (ownPart && ownMesh && ownMesh.idx.length > 0 && ownPart.meta) {
      const [x0, x1, y0, y1] = ownPart.meta.box;
      if (Math.min(x1 - x0, y1 - y0) >= 20) {
        const probeEnd: V3 = [topPt[0], topPt[1], topPt[2] + 0.05];
        if (!wireMeshOverlap([[topPt, probeEnd]], 3.6, ownPart.pos, ownPart.rot, ownPart.meta.box, ownMesh).at) return false;
      }
    }
    const bodyMargin = wireRadiusMm + VALIDATE_BODY_CLEAR_MM;
    for (const obb of obbs) {
      if (obb.id === ownPartId) continue;
      if (segmentHitsObb(topPt[0], topPt[1], topPt[2], botPt[0], botPt[1], botPt[2], obb, bodyMargin)) {
        return false;
      }
    }
    for (const nm of allNetMetals) {
      const dSeg = segmentMinDist3(
        topPt[0], topPt[1], topPt[2], botPt[0], botPt[1], botPt[2],
        nm.start[0], nm.start[1], nm.start[2], nm.end[0], nm.end[1], nm.end[2],
      );
      if (dSeg - wireRadiusMm - nm.radiusMm < gapTol) return false;
      const dFoot = segmentMinDist3(
        botPt[0], botPt[1], botPt[2], botPt[0], botPt[1], botPt[2],
        nm.start[0], nm.start[1], nm.start[2], nm.end[0], nm.end[1], nm.end[2],
      );
      if (dFoot - blobJointR - nm.radiusMm < gapTol) return false;
    }
    for (const pin of pins) {
      for (const pLeg of pin.legs) {
        const d = segmentMinDist3(
          topPt[0], topPt[1], topPt[2], botPt[0], botPt[1], botPt[2],
          pLeg.start[0], pLeg.start[1], pLeg.start[2], pLeg.end[0], pLeg.end[1], pLeg.end[2],
        );
        if (d - wireRadiusMm - pLeg.radiusMm < gapTol) return false;
      }
    }
    for (const sup of supportSegments) {
      const sharesTop = dist3Mm(topPt, sup.start) < 0.1 || dist3Mm(topPt, sup.end) < 0.1;
      if (sharesTop) continue;
      const d = segmentMinDist3(
        topPt[0], topPt[1], topPt[2], botPt[0], botPt[1], botPt[2],
        sup.start[0], sup.start[1], sup.start[2], sup.end[0], sup.end[1], sup.end[2],
      );
      if (d < wireRadiusMm + sup.radiusMm + 0.3) return false;
    }
    if (input.meshes) {
      for (const p of input.placedParts) {
        if (p.id === ownPartId || !p.meta || !polyHitsPartBox([leg], p.id)) continue;
        const mesh = input.meshes[p.type];
        if (!mesh) continue;
        const hit = wireMeshOverlap([leg], input.wireDiaMm, p.pos, p.rot, p.meta.box, mesh, undefined, undefined, undefined, 0.5, 0.5, false);
        if (hit.volume > 0.5) return false;
      }
    }
    return true;
  };

  const scorePress = (press: ReturnType<typeof evalStrength>): { weakControls: number; weakCount: number; worstRatio: number } => {
    let weakControls = 0;
    let weakCount = 0;
    let worstRatio = Infinity;
    for (const p of press) {
      const ratio = p.held ? p.limit / p.force : 0;
      if (!p.held || p.limit < p.force) {
        weakCount++;
        if (p.control) weakControls++;
      }
      if (ratio < worstRatio) worstRatio = ratio;
    }
    return { weakControls, weakCount, worstRatio };
  };

  const existingGndFeet = (): [number, number][] => {
    const feet: [number, number][] = [];
    for (const poly of [...frame.finalPaths, ...curGndRounded]) {
      for (const pt of poly) {
        if (pt[2] <= FLOOR_Z_MM + 0.6) feet.push([pt[0], pt[1]]);
      }
    }
    return feet;
  };

  const nearestPointOnConnect = (pt: V3): V3 | null => {
    let best: V3 | null = null;
    let bestD = Infinity;
    for (const [a, b] of frame.connectSegments) {
      const vx = b[0] - a[0], vy = b[1] - a[1], vz = b[2] - a[2];
      const lenSq = vx * vx + vy * vy + vz * vz;
      const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((pt[0] - a[0]) * vx + (pt[1] - a[1]) * vy + (pt[2] - a[2]) * vz) / lenSq)) : 0;
      const q: V3 = [a[0] + vx * t, a[1] + vy * t, a[2] + vz * t];
      const d = dist3Mm(pt, q);
      if (d < bestD) { bestD = d; best = q; }
    }
    return best;
  };

  const maxSteps = Math.max(10, builtParts.length + 2);
  for (let step = 0; step < maxSteps; step++) {
    if (evalsUsed >= maxEvals || safetyExpired) break;
    // Nearly tied parts (same 0.1 g load within 1e-4 of the push): prefer the one whose ground pin sits
    // highest, because it is the one a floor strap can still brace (a lower pin already has its drop).
    const weakList = weakOf(curPress).sort((a, b) => {
      if (a.control !== b.control) return a.control ? -1 : 1;
      const d = a.limit / a.force - b.limit / b.force;
      if (Math.abs(d) > 1e-4) return d;
      const pa = gndPinsByPart.get(a.part)?.[0]?.tip[2] ?? Infinity;
      const pb = gndPinsByPart.get(b.part)?.[0]?.tip[2] ?? Infinity;
      return pb - pa;
    });
    if (weakList.length === 0) break;

    const target = weakList[0];
    const baseScore = scorePress(curPress);
    const feet = existingGndFeet();
    const nearFoot = (x: number, y: number) => feet.some(([fx, fy]) => Math.hypot(fx - x, fy - y) < 2.0);
    const gndFinalAll = [...frame.finalPaths, ...curGndRounded];

    type GndOption = { kind: 'gnd'; nextRaw: V3[][]; nextRounded: V3[][]; addedRounded: V3[][] };
    type SupOption = { kind: 'support'; legs: V3[][] };
    const gndOptions: GndOption[] = [];
    const supOptions: SupOption[] = [];

    const pushGndSimple = (added: V3[][]) => {
      gndOptions.push({
        kind: 'gnd',
        nextRaw: [...curGndRaw, ...added],
        nextRounded: [...curGndRounded, ...added],
        addedRounded: added,
      });
    };

    const ownGndPins = gndPinsByPart.get(target.part) ?? [];

    // Priority 1a: Spine floor support near the target weak part (minimal style).
    // Skip spine legs for a 10 N control that has no ground pin of its own (it needs direct support legs in Priority 2).
    if (spineSeg && spineZ > FLOOR_Z_MM + 0.5 && !(target.control && ownGndPins.length === 0)) {
      const cx = Math.max(spineMinX + 2.0, Math.min(spineMaxX - 2.0, target.at[0]));
      const dz = spineZ - FLOOR_Z_MM;
      if (dz >= 10.2) {
        if (!nearFoot(cx, spineY)) pushGndSimple([[[cx, spineY, spineZ], [cx, spineY, FLOOR_Z_MM]]]);
      } else if (input.spec.kinetic && dz < 3.4) {
        const footDirection = cx + 11.0 <= spineMaxX ? 1 : -1;
        const diagonalX = Math.sqrt(Math.max(0, 10.8 * 10.8 - dz * dz));
        const footX = cx + footDirection * diagonalX;
        if (!nearFoot(footX, spineY)) pushGndSimple([[[cx, spineY, spineZ], [footX, spineY, FLOOR_Z_MM]]]);
      } else if (!nearFoot(cx, spineY)) {
        const footDir = cx + 8.0 <= spineMaxX ? 1 : -1;
        const footLen = Math.max(7.5, 10.8 - dz);
        const lFootRaw: V3[] = [
          [cx, spineY, spineZ],
          [cx, spineY, FLOOR_Z_MM],
          [cx + footDir * footLen, spineY, FLOOR_Z_MM],
        ];
        const lFootRounded = roundSingleNetPaths([lFootRaw], gndIdx, Math.min(bendRadiusMm, dz * 0.45), roundCtx, frame.connectSegments)[0];
        gndOptions.push({
          kind: 'gnd',
          nextRaw: [...curGndRaw, lFootRaw],
          nextRounded: [...curGndRounded, lFootRounded],
          addedRounded: [lFootRounded],
        });
      }
    }

    // Priority 1b: Ground pins of the target weak part (or its direct neighbours if target has no ground pin)
    const targetGndPins: PinInfo[] = [...ownGndPins];
    if (targetGndPins.length === 0 && !target.control) {
      const seenKey = new Set<string>();
      for (const nbr of neighboursByPart.get(target.part) ?? []) {
        for (const pin of gndPinsByPart.get(nbr) ?? []) {
          if (!seenKey.has(pin.key)) { seenKey.add(pin.key); targetGndPins.push(pin); }
        }
      }
    }

    const splayDirs: [number, number][] = [
      [-6, 0], [6, 0], [0, -6], [0, 6],
      [-5, -5], [5, 5], [-5, 5], [5, -5],
      [-3.5, 0], [3.5, 0], [0, -3.5], [0, 3.5],
    ];
    const cardinalSplay: [number, number][] = [[-6, 0], [6, 0], [0, -6], [0, 6]];
    for (const gndPin of targetGndPins) {
      const tip = gndPin.tip;
      if (tip[2] <= FLOOR_Z_MM + 0.6) continue;
      const polyIdx = curGndRaw.findIndex(
        poly => poly.length >= 2 && (dist3Mm(poly[0], tip) < 0.05 || dist3Mm(poly[poly.length - 1], tip) < 0.05),
      );
      const poly = polyIdx >= 0 ? curGndRaw[polyIdx] : undefined;

      // Vertical floor drop directly under the ground pin, starting from its lowest coaxial elbow so no wire overlaps itself.
      // Only prefer vertical drop first when it is >= 10.2 mm tall; otherwise try splayed >= 10.2 mm braces first.
      const hasStraightFoot = curGndRounded.some(
        p => p.length === 2 && dist3Mm(p[0], tip) < 0.05 && p[1][2] <= FLOOR_Z_MM + 0.1,
      );
      let shortVerticalFoot: V3[] | null = null;
      if (!hasStraightFoot && !nearFoot(tip[0], tip[1])) {
        let lowestZ = tip[2];
        if (poly) {
          for (const pt of poly) {
            if (Math.abs(pt[0] - tip[0]) < 0.05 && Math.abs(pt[1] - tip[1]) < 0.05 && pt[2] < lowestZ) {
              lowestZ = pt[2];
            }
          }
        }
        if (lowestZ - FLOOR_Z_MM >= 10.2) {
          pushGndSimple([[[tip[0], tip[1], lowestZ], [tip[0], tip[1], FLOOR_Z_MM]]]);
        } else if (lowestZ - FLOOR_Z_MM >= 3.6) {
          const footLen = Math.max(4.0, 10.8 - (lowestZ - FLOOR_Z_MM));
          const lRaw: V3[] = [[tip[0], tip[1], lowestZ], [tip[0], tip[1], FLOOR_Z_MM], [tip[0] + footLen, tip[1], FLOOR_Z_MM]];
          shortVerticalFoot = lRaw;
        }
      }

      // Angled ground floor braces from the pin (turns a bending cantilever into a stiff triangle!)
      if (!target.control) {
        const dirs = gndPin.partId === target.part
          ? splayDirs
          : (shortVerticalFoot ? cardinalSplay : []);
        for (const [dx, dy] of dirs) {
          const foot: V3 = [tip[0] + dx, tip[1] + dy, FLOOR_Z_MM];
          if (nearFoot(foot[0], foot[1])) continue;
          if (dist3Mm(tip, foot) >= 10.2) pushGndSimple([[tip, foot]]);
        }
        if (gndPin.partId === target.part) {
          const onFrame = nearestPointOnConnect(tip);
          if (onFrame && dist3Mm(tip, onFrame) >= 10.2 && dist3Mm(tip, onFrame) < 30.0) {
            pushGndSimple([[tip, onFrame]]);
          }
        }
      }
      if (shortVerticalFoot) {
        const lRounded = roundSingleNetPaths([shortVerticalFoot], gndIdx, Math.min(bendRadiusMm, 2.0), roundCtx, frame.connectSegments)[0];
        gndOptions.push({
          kind: 'gnd',
          nextRaw: [...curGndRaw, shortVerticalFoot],
          nextRounded: [...curGndRounded, lRounded],
          addedRounded: [lRounded],
        });
      }

      // Pin-level horizontal brace to spine + floor leg (minimal style)
      if (poly && polyIdx >= 0 && spineSeg && !nearFoot(tip[0], tip[1])) {
        const startsAtTip = dist3Mm(poly[0], tip) < 0.05;
        const farEnd = startsAtTip ? poly[poly.length - 1] : poly[0];
        if (
          Math.abs(farEnd[1] - spineY) < 0.1 &&
          Math.abs(farEnd[2] - spineZ) < 0.1 &&
          Math.abs(tip[1] - spineY) >= 3.5 &&
          tip[2] - FLOOR_Z_MM >= 10.2
        ) {
          const pinLeg: V3[] = [tip, [tip[0], tip[1], FLOOR_Z_MM]];
          const extendToFloor = !nearFoot(farEnd[0], spineY) && spineZ > FLOOR_Z_MM + 0.5;
          const braceRaw: V3[] = simplifyRawPolyline([
            tip,
            [farEnd[0], tip[1], tip[2]],
            [farEnd[0], spineY, tip[2]],
            [farEnd[0], spineY, extendToFloor ? FLOOR_Z_MM : spineZ],
          ]);
          if (countBendViolations(braceRaw, wireRadiusMm * 2) === 0) {
            const braceRounded = roundSingleNetPaths([braceRaw], gndIdx, bendRadiusMm, roundCtx, frame.connectSegments)[0];
            const addedRounded: V3[][] = [pinLeg, braceRounded];
            const nextRaw = curGndRaw.map((p, i) => (i === polyIdx ? braceRaw : p));
            nextRaw.push(pinLeg);
            const nextRounded = curGndRounded.map((p, i) => (i === polyIdx ? braceRounded : p));
            nextRounded.push(pinLeg);
            gndOptions.push({ kind: 'gnd', nextRaw, nextRounded, addedRounded });
          }
        }
      }
    }

    type Winner = {
      option: GndOption | SupOption;
      press: ReturnType<typeof evalStrength>;
      score: ReturnType<typeof scorePress>;
      addedLen: number;
    };

    const targetFixed = (press: ReturnType<typeof evalStrength>) => {
      const p = press.find(entry => entry.part === target.part);
      return Boolean(p && p.held && p.limit >= p.force);
    };

    const pickBetter = (current: Winner | null, cand: Winner): Winner => {
      if (!current) return cand;
      const a = cand.score, b = current.score;
      if (a.weakControls !== b.weakControls) return a.weakControls < b.weakControls ? cand : current;
      if (a.weakCount !== b.weakCount) return a.weakCount < b.weakCount ? cand : current;
      if (a.worstRatio > b.worstRatio + 0.08) return cand;
      if (b.worstRatio > a.worstRatio + 0.08) return current;
      return cand.addedLen < current.addedLen ? cand : current;
    };

    // Evaluate ground options first (ground first!), stopping early once a short ground option fixes the target.
    let bestGnd: Winner | null = null;
    const clearSingleSplays: V3[][] = [];
    let gndTried = 0;
    // Prefer ground braces that keep wide clearance from plus-side wires; only fall back if nothing else clears.
    const gndCandidatesSorted = keepApartGapMm > 0 && plusSideSegs.length > 0
      ? [...gndOptions].sort((a, b) =>
          maxParallelCloseLengthMm(a.addedRounded, wireRadiusMm, plusSideSegs, keepApartGapMm) -
          maxParallelCloseLengthMm(b.addedRounded, wireRadiusMm, plusSideSegs, keepApartGapMm),
        )
      : gndOptions;
    for (const opt of gndCandidatesSorted) {
      if (++gndTried > FULL_STRENGTH_MAX_GND_TRIES || evalsUsed >= maxEvals || safetyExpired) break;
      if (!gndCandidateClearsAll(opt.addedRounded)) continue;
      const closeAddedMm = keepApartGapMm > 0 && plusSideSegs.length > 0
        ? maxParallelCloseLengthMm(opt.addedRounded, wireRadiusMm, plusSideSegs, keepApartGapMm)
        : 0;
      if (bestGnd && closeAddedMm > 2.0) continue;
      if (opt.addedRounded.length === 1 && opt.addedRounded[0].length === 2 && opt.addedRounded[0][1][2] <= FLOOR_Z_MM + 0.1) {
        clearSingleSplays.push(opt.addedRounded[0]);
      }
      const press = evalStrength(opt.nextRaw, opt.nextRounded);
      const sc = scorePress(press);
      const improves =
        sc.weakControls < baseScore.weakControls ||
        sc.weakCount < baseScore.weakCount ||
        (sc.weakCount <= baseScore.weakCount && sc.worstRatio > baseScore.worstRatio + 0.03);
      if (!improves) continue;
      bestGnd = pickBetter(bestGnd, { option: opt, press, score: sc, addedLen: pathsLengthMm(opt.addedRounded) + closeAddedMm * 25 });
      if (sc.weakCount < baseScore.weakCount && targetFixed(press) && closeAddedMm <= 0.5) break;
    }

    // If no single ground leg fixed the target, try one orthogonal 2-leg ground V-brace from the same pin (braces both X and Y).
    const actualSplays = clearSingleSplays.filter(
      leg => Math.hypot(leg[1][0] - leg[0][0], leg[1][1] - leg[0][1]) > 1.0,
    );
    if (!(bestGnd && bestGnd.score.weakCount < baseScore.weakCount && targetFixed(bestGnd.press)) && actualSplays.length >= 2) {
      const first = actualSplays[0];
      const tip = first[0];
      const second = actualSplays.find(cand => {
        if (dist3Mm(cand[0], tip) > 0.05) return false;
        const dx1 = first[1][0] - tip[0], dy1 = first[1][1] - tip[1];
        const dx2 = cand[1][0] - tip[0], dy2 = cand[1][1] - tip[1];
        return Math.abs(dx1 * dy2 - dy1 * dx2) > 4;
      });
      if (second && evalsUsed < maxEvals && !safetyExpired) {
        const pairOpt: GndOption = {
          kind: 'gnd',
          nextRaw: [...curGndRaw, first, second],
          nextRounded: [...curGndRounded, first, second],
          addedRounded: [first, second],
        };
        const press = evalStrength(pairOpt.nextRaw, pairOpt.nextRounded);
        const sc = scorePress(press);
        if (sc.weakCount < baseScore.weakCount || sc.worstRatio > baseScore.worstRatio + 0.05) {
          bestGnd = pickBetter(bestGnd, { option: pairOpt, press, score: sc, addedLen: pathsLengthMm([first, second]) });
        }
      }
    }

    let chosen: Winner | null = null;
    if (bestGnd && bestGnd.score.weakCount < baseScore.weakCount && targetFixed(bestGnd.press)) {
      chosen = bestGnd;
    } else {
      // Priority 2: Own structural legs (1.0 mm / wireDiaMm) for the target weak part
      const allNetMetals: FrameSegment[] = [
        ...netFinalMetal(gndIdx, gndFinalAll, outNets[gndIdx].joints),
        ...foreignSegs.flat(),
      ];
      const part = partById.get(target.part);
      if (part?.meta) {
        const [x0, x1, y0, y1, z0, z1] = part.meta.box;
        const cx = (x0 + x1) * 0.5, cy = (y0 + y1) * 0.5;
        const pcbMinZ = part.meta.exit_style === 'vertical' && part.meta.pins.length > 0
          ? Math.min(...part.meta.pins.map(pin => pin[1][2]))
          : z0;
        const baseAttach = part.type.startsWith('kc-ptc-')
          ? Math.min(z1 - 2.0, z1 * 0.65)
          : part.meta.exit_style === 'vertical' && pcbMinZ > z0 + 1.0
            ? Math.max(z0 + 0.5, pcbMinZ - 0.8)
            : z0 >= 0
              ? z0 + 0.5
              : Math.min(z1 - 0.5, Math.max(z0 + 0.5, 0.2));
        // Keep support posts >= 10.2 mm by attaching higher on low-mounted parts when possible.
        const minLocalZFor10mm = FLOOR_Z_MM + 10.4 - part.pos[2];
        const zAttach = baseAttach < minLocalZFor10mm && z1 - 0.8 > baseAttach
          ? Math.min(z1 - 0.8, minLocalZFor10mm)
          : baseAttach;
        const legBuildable = (leg: V3[]): boolean =>
          dist3Mm(leg[0], leg[leg.length - 1]) >= 10.2;
        const inX = Math.min(1.0, (x1 - x0) * 0.15);
        const inY = Math.min(1.0, (y1 - y0) * 0.15);
        const rimX = Math.min(0.25, (x1 - x0) * 0.05);
        const rimY = Math.min(0.25, (y1 - y0) * 0.05);

        // The top of a strength leg must end ON the part's real solid surface, not at a guessed height
        // inside the box: drop the top onto the mesh underside at its own (x, y).
        const ownMesh = input.meshes?.[basePartType(part.type)];
        const meshWorldZ = (vi: number): V3 => {
          const r = rotPt(part.rot, [ownMesh!.pos[vi * 3], ownMesh!.pos[vi * 3 + 1], ownMesh!.pos[vi * 3 + 2]]);
          return [part.pos[0] + r[0], part.pos[1] + r[1], part.pos[2] + r[2]];
        };
        const meshUndersideAt = (sx: number, sy: number): number | null => {
          if (!ownMesh || ownMesh.idx.length === 0) return null;
          let minZ = Infinity;
          for (let i = 0; i < ownMesh.idx.length; i += 3) {
            const a = meshWorldZ(ownMesh.idx[i]), b = meshWorldZ(ownMesh.idx[i + 1]), c = meshWorldZ(ownMesh.idx[i + 2]);
            if (sx < Math.min(a[0], b[0], c[0]) - 0.15 || sx > Math.max(a[0], b[0], c[0]) + 0.15) continue;
            if (sy < Math.min(a[1], b[1], c[1]) - 0.15 || sy > Math.max(a[1], b[1], c[1]) + 0.15) continue;
            const v0x = b[0] - a[0], v0y = b[1] - a[1], v1x = c[0] - a[0], v1y = c[1] - a[1];
            const denom = v0x * v1y - v1x * v0y;
            if (Math.abs(denom) < 1e-7) continue;
            const qx = sx - a[0], qy = sy - a[1];
            const u = (qx * v1y - v1x * qy) / denom;
            const v = (v0x * qy - qx * v0y) / denom;
            if (u >= -0.05 && v >= -0.05 && u + v <= 1.05) {
              const z = a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]);
              if (z < minZ) minZ = z;
            }
          }
          return Number.isFinite(minZ) ? minZ : null;
        };
        const toWorld = (local: V3): V3 => {
          const r = rotPt(part.rot, local);
          return [part.pos[0] + r[0], part.pos[1] + r[1], part.pos[2] + r[2]];
        };
        // Top point of a leg: on the mesh underside at its own (x, y); null when the real solid has no
        // surface there (empty air under a corner, so that candidate cannot touch the part).
        const topAt = (local: V3): V3 | null => {
          const w = toWorld(local);
          if (ownMesh && ownMesh.idx.length === 0) return w;
          const under = meshUndersideAt(w[0], w[1]);
          if (under === null) return null;
          w[2] = under;
          return w;
        };
        // A support post joint must be reachable with a soldering iron on the table (same rule the guide
        // checks): some approach direction from 2.2 mm out, 22 mm long, clears every part body.
        const ironReachable = (pt: V3): boolean => {
          for (const dir of IRON_DIRECTIONS) {
            if (dir[2] < 0 && pt[2] - FLOOR_Z_MM < 25) continue;
            const sx = pt[0] + dir[0] * 2.2, sy = pt[1] + dir[1] * 2.2, sz = pt[2] + dir[2] * 2.2;
            const ex = pt[0] + dir[0] * 24.2, ey = pt[1] + dir[1] * 24.2, ez = pt[2] + dir[2] * 24.2;
            if (ez < FLOOR_Z_MM + 0.5) continue;
            let blocked = false;
            for (const obb of obbs) {
              if (segmentHitsObb(sx, sy, sz, ex, ey, ez, obb, 0.75)) { blocked = true; break; }
            }
            if (!blocked) return true;
          }
          return false;
        };
        // A box corner can be empty air (a lever overhang, a pin lead): for every part that is not a control,
        // walk inward toward the centre until the real solid starts and attach there. Controls use the
        // scanned reachable points below instead.
        const topNear = (local: V3): V3 | null => {
          const direct = topAt(local);
          if (direct || target.control) return direct;
          for (let f = 0.1; f <= 0.6; f += 0.1) {
            const p: V3 = [local[0] + (cx - local[0]) * f, local[1] + (cy - local[1]) * f, local[2]];
            const hit = topAt(p);
            if (hit) return hit;
          }
          return null;
        };
        const centerW = topNear([cx, cy, zAttach]);
        const cornersLocal: V3[] = [
          [x0 + inX, y0 + inY, zAttach],
          [x1 - inX, y0 + inY, zAttach],
          [x0 + inX, y1 - inY, zAttach],
          [x1 - inX, y1 - inY, zAttach],
        ];
        // A control's stand must end where a soldering iron can reach the joint: scan the body's underside
        // for reachable spots and stand the legs at the four corners of that reachable area.
        if (target.control) {
          const reachable: V3[] = [];
          const steps = 14;
          for (let ix = 0; ix <= steps; ix++) {
            for (let iy = 0; iy <= steps; iy++) {
              const lx = x0 + (x1 - x0) * (0.04 + 0.92 * ix / steps);
              const ly = y0 + (y1 - y0) * (0.04 + 0.92 * iy / steps);
              const hit = topAt([lx, ly, zAttach]);
              if (hit && ironReachable(hit)) reachable.push([lx, ly, zAttach]);
            }
          }
          const extreme = (score: (q: V3) => number): V3 | null => {
            let best: V3 | null = null, bestScore = -Infinity;
            for (const q of reachable) { const v = score(q); if (v > bestScore) { bestScore = v; best = q; } }
            return best;
          };
          const picked: V3[] = [];
          for (const score of [
            (q: V3) => -(q[0] + q[1]), (q: V3) => q[0] + q[1],
            (q: V3) => q[0] - q[1], (q: V3) => q[1] - q[0],
          ]) {
            const q = extreme(score);
            if (q && !picked.some(o => o[0] === q[0] && o[1] === q[1])) picked.push(q);
          }
          if (picked.length >= 2) cornersLocal.splice(0, cornersLocal.length, ...picked);
          else cornersLocal.splice(0, cornersLocal.length);
        }
        const edgesLocal: V3[] = [
          [cx, y0 + rimY, zAttach],
          [cx, y1 - rimY, zAttach],
          [x0 + rimX, cy, zAttach],
          [x1 - rimX, cy, zAttach],
        ];
        const centerRef = toWorld([cx, cy, zAttach]);
        const makeSplayed = (topW: V3, splayMm: number): V3[] => {
          const dx = topW[0] - centerRef[0], dy = topW[1] - centerRef[1];
          const d = Math.hypot(dx, dy);
          if (d < 0.2) return [topW, [topW[0], topW[1], FLOOR_Z_MM]];
          return [topW, [topW[0] + (dx / d) * splayMm, topW[1] + (dy / d) * splayMm, FLOOR_Z_MM]];
        };

        const validCornerSplayed: V3[][] = [];
        const validCornerVert: V3[][] = [];
        const singleClear: V3[][] = [];
        const attachedAtBottom = zAttach <= z0 + 0.6;
        if (centerW) {
          const centerVert: V3[] = [centerW, [centerW[0], centerW[1], FLOOR_Z_MM]];
          if (attachedAtBottom && legBuildable(centerVert) && supportLegClearsAll(centerVert, target.part, allNetMetals)) singleClear.push(centerVert);
        }

        for (const local of cornersLocal) {
          const topW = topNear(local);
          if (!topW) continue;
          const vert: V3[] = [topW, [topW[0], topW[1], FLOOR_Z_MM]];
          if (attachedAtBottom && legBuildable(vert) && supportLegClearsAll(vert, target.part, allNetMetals)) validCornerVert.push(vert);
          for (const splay of [4.5, 6.5, 8.5, 10.5, 2.5]) {
            const splayed = makeSplayed(topW, splay);
            if (legBuildable(splayed) && supportLegClearsAll(splayed, target.part, allNetMetals)) {
              validCornerSplayed.push(splayed);
              break;
            }
          }
        }
        const validEdgeSplayed: V3[][] = [];
        for (const local of edgesLocal) {
          const topW = topNear(local);
          if (!topW) continue;
          const vert: V3[] = [topW, [topW[0], topW[1], FLOOR_Z_MM]];
          if (attachedAtBottom && legBuildable(vert) && supportLegClearsAll(vert, target.part, allNetMetals)) singleClear.push(vert);
          for (const splay of [4.5, 7.5, 10.5]) {
            const splayed = makeSplayed(topW, splay);
            if (legBuildable(splayed) && supportLegClearsAll(splayed, target.part, allNetMetals)) {
              validEdgeSplayed.push(splayed);
              break;
            }
          }
        }

        if (target.control) {
          // Controls need 10 N down & sideways: try full wide-stance cradles first
          if (validCornerSplayed.length >= 2) supOptions.push({ kind: 'support', legs: validCornerSplayed });
          if (validEdgeSplayed.length >= 2) supOptions.push({ kind: 'support', legs: validEdgeSplayed });
          if (validCornerVert.length >= 2) supOptions.push({ kind: 'support', legs: validCornerVert });
          for (const pair of [[edgesLocal[0], edgesLocal[1]], [edgesLocal[2], edgesLocal[3]]] as [V3, V3][]) {
            const aframe: V3[][] = [];
            for (const local of pair) {
              const topW = topNear(local);
              if (!topW) continue;
              const dx = topW[0] - centerRef[0], dy = topW[1] - centerRef[1];
              const d = Math.hypot(dx, dy) || 1;
              const ux = dx / d, uy = dy / d, px = -uy, py = ux;
              for (const s of [-1, 1]) {
                for (const reach of [4.5, 7.0, 9.5]) {
                  const leg: V3[] = [topW, [topW[0] + ux * reach + px * s * reach, topW[1] + uy * reach + py * s * reach, FLOOR_Z_MM]];
                  if (supportLegClearsAll(leg, target.part, allNetMetals)) { aframe.push(leg); break; }
                }
              }
            }
            if (aframe.length >= 2) supOptions.push({ kind: 'support', legs: aframe });
          }
          for (const leg of [...validCornerSplayed.slice(0, 2), ...validEdgeSplayed.slice(0, 2)]) {
            supOptions.push({ kind: 'support', legs: [leg] });
          }
        } else {
          // Non-control parts (2 N): try single short leg first, then two splayed legs
          for (const leg of [...singleClear.slice(0, 2), ...validCornerVert.slice(0, 2), ...validEdgeSplayed.slice(0, 2), ...validCornerSplayed.slice(0, 2)]) {
            supOptions.push({ kind: 'support', legs: [leg] });
          }
          if (validCornerSplayed.length >= 2) {
            supOptions.push({ kind: 'support', legs: [validCornerSplayed[0], validCornerSplayed[validCornerSplayed.length - 1]] });
          }
          if (validEdgeSplayed.length >= 2) {
            supOptions.push({ kind: 'support', legs: [validEdgeSplayed[0], validEdgeSplayed[1]] });
            if (input.spec.kinetic && validEdgeSplayed.length >= 3) {
              supOptions.push({ kind: 'support', legs: [validEdgeSplayed[0], validEdgeSplayed[2]] });
              if (validEdgeSplayed.length >= 4) {
                supOptions.push({ kind: 'support', legs: [validEdgeSplayed[0], validEdgeSplayed[3]] });
              }
            }
          }
        }
      }

      let bestSup: Winner | null = null;
      let supTried = 0;
      for (const opt of supOptions) {
        if (++supTried > FULL_STRENGTH_MAX_SUP_TRIES || evalsUsed >= maxEvals || safetyExpired) break;
        const press = evalStrength(curGndRaw, curGndRounded, [{ paths: opt.legs, joints: opt.legs.map(l => l[1]), dia: input.wireDiaMm }]);
        const sc = scorePress(press);
        const improves =
          sc.weakControls < baseScore.weakControls ||
          sc.weakCount < baseScore.weakCount ||
          (sc.weakCount <= baseScore.weakCount && sc.worstRatio > baseScore.worstRatio + 0.05);
        if (!improves) continue;
        bestSup = pickBetter(bestSup, { option: opt, press, score: sc, addedLen: pathsLengthMm(opt.legs) });
        if (sc.weakCount < baseScore.weakCount && targetFixed(press)) break;
      }

      if (bestSup && (!bestGnd || pickBetter(bestGnd, bestSup) === bestSup)) {
        chosen = bestSup;
      } else {
        chosen = bestGnd;
      }
    }

    if (!chosen) break;
    if (chosen.option.kind === 'gnd') {
      curGndRaw = chosen.option.nextRaw;
      curGndRounded = chosen.option.nextRounded;
      const gndFinal = [...frame.finalPaths, ...curGndRounded];
      outNets[gndIdx].rawPaths = curGndRaw;
      outNets[gndIdx].paths = gndFinal;
      outNets[gndIdx].joints = findNetJoints(curGndRounded, frame.connectSegments, frame.joints);
      rawPathsByName.set(outNets[gndIdx].name, [...frame.rawPaths, ...curGndRaw]);
      cachedNets[gndIdx].rawPaths = curGndRaw;
    } else {
      const legs = chosen.option.legs;
      input.supports.push({ paths: legs, joints: legs.map(l => l[l.length - 1]), dia: input.wireDiaMm });
      for (const seg of extractSegments(legs, wireRadiusMm)) supportSegments.push(seg);
    }
    curPress = useCoarseCandidateFem ? evalExactStrength(outNets[gndIdx].paths) : chosen.press;
  }
  return { safetyExpired, evalsUsed };
}

/**
 * Negotiated 3D router ('together'): routes all nets simultaneously with style frames, shared run planes,
 * oriented body boxes, calm drag stretching, clearance-aware arc rounding, and strict time budgets.
 */
export function routeTogether(input: TogetherInput): TogetherResult {
  const tStart = performance.now();
  const weights: RouterWeights = { ...DEFAULT_WEIGHTS, ...input.weights };
  const wireDiaMm = input.wireDiaMm;
  const wireRadiusMm = wireDiaMm * 0.5;
  const minMetalGapMm = input.minMetalGapMm;
  const keepApartGapMm = input.keepApartGapMm ?? WANTED_POWER_GAP_MM;
  const supplySides = classifySupplySides(input.spec, input.usableNets, input.partsMeta);
  const styleSpec = STYLES[input.style];
  const prevState = input.prevBuilt ? TOGETHER_STATE_CACHE.get(input.prevBuilt) : undefined;
  const prevFast = prevState ? FAST_ROUTE_CACHE.get(prevState) : undefined;
  const canWarmStart = Boolean(prevState && prevState.style === input.style);

  // Extract support post segments and stationary kinetic frame/belt segments once
  const supportSegments: FrameSegment[] = [...(input.kineticSegments ?? [])];
  for (const sup of input.supports) {
    for (const seg of extractSegments(sup.paths, sup.dia * 0.5)) supportSegments.push(seg);
    const supJointR = Math.max(input.jointRadiusMm, sup.dia * 0.75);
    for (const pt of sup.joints) supportSegments.push({ start: pt, end: pt, radiusMm: supJointR });
  }

  // Stage 1: oriented boxes and world pins
  const { obbs, obbById, pins, pinByKey } = collectPartsAndPins(input);
  const sweptObbs = input.sweptObbs ?? [];
  const obstacleObbs = sweptObbs.length > 0 ? [...obbs, ...sweptObbs] : obbs;

  // Stage 2: pitch-limited pin pairs (e.g. TO-92 at 1.27 mm)
  const pitchPairs = findPitchLimitedPairs(pins, wireDiaMm, input.jointRadiusMm, minMetalGapMm);

  // Stage 3: live ground frame with 5 mm quantization + hysteresis
  const netPinsList: PinInfo[][] = input.usableNets.map(net =>
    net.resolvedRefs.map(([pid, pn]) => pinByKey.get(`${pid}\0${pn}`)).filter((p): p is PinInfo => p !== undefined),
  );
  const frameNetSummaries = input.usableNets.map((net, idx) => ({
    name: net.name,
    kind: net.kind,
    pinCount: netPinsList[idx].length,
    touchesCell18650: netPinsList[idx].some(pin => pin.partType === 'cell18650'),
  }));

  // Compute per-part pin-leg boxes and detect which parts actually moved since prevBuilt
  const box6Overlaps = (a: Box6, b: Box6, pad: number): boolean =>
    a[0] <= b[1] + pad && b[0] <= a[1] + pad &&
    a[2] <= b[3] + pad && b[2] <= a[3] + pad &&
    a[4] <= b[5] + pad && b[4] <= a[5] + pad;
  const boxOfPaths = (paths: readonly V3[][]): Box6 => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let pi = 0; pi < paths.length; pi++) {
      const poly = paths[pi];
      for (let k = 0; k < poly.length; k++) {
        const pt = poly[k];
        if (pt[0] < x0) x0 = pt[0]; if (pt[0] > x1) x1 = pt[0];
        if (pt[1] < y0) y0 = pt[1]; if (pt[1] > y1) y1 = pt[1];
        if (pt[2] < z0) z0 = pt[2]; if (pt[2] > z1) z1 = pt[2];
      }
    }
    return [x0, x1, y0, y1, z0, z1];
  };
  const pinLegBoxesByPart = new Map<string, Box6>();
  for (let i = 0; i < obbs.length; i++) {
    const obb = obbs[i];
    pinLegBoxesByPart.set(obb.id, [...obb.worldBody] as Box6);
  }
  for (let i = 0; i < pins.length; i++) {
    const pin = pins[i];
    const box = pinLegBoxesByPart.get(pin.partId);
    if (!box) continue;
    for (let li = 0; li < pin.legs.length; li++) {
      const leg = pin.legs[li];
      const r = leg.radiusMm;
      const lx0 = (leg.start[0] < leg.end[0] ? leg.start[0] : leg.end[0]) - r;
      const lx1 = (leg.start[0] > leg.end[0] ? leg.start[0] : leg.end[0]) + r;
      const ly0 = (leg.start[1] < leg.end[1] ? leg.start[1] : leg.end[1]) - r;
      const ly1 = (leg.start[1] > leg.end[1] ? leg.start[1] : leg.end[1]) + r;
      const lz0 = (leg.start[2] < leg.end[2] ? leg.start[2] : leg.end[2]) - r;
      const lz1 = (leg.start[2] > leg.end[2] ? leg.start[2] : leg.end[2]) + r;
      if (lx0 < box[0]) box[0] = lx0; if (lx1 > box[1]) box[1] = lx1;
      if (ly0 < box[2]) box[2] = ly0; if (ly1 > box[3]) box[3] = ly1;
      if (lz0 < box[4]) box[4] = lz0; if (lz1 > box[5]) box[5] = lz1;
    }
  }
  const supportSig = supportSegments.length === 0
    ? ''
    : supportSegments.map(s => `${round4(s.start[0])},${round4(s.start[1])},${round4(s.start[2])}:${round4(s.end[0])},${round4(s.end[1])},${round4(s.end[2])}`).join(';');
  const supportsSame = Boolean(canWarmStart && prevFast && prevFast.supportSig === supportSig);

  const movedPartIds = new Set<string>();
  const movedNewBoxes: Box6[] = [];
  const movedOldAndNewBoxes: Box6[] = [];
  let canUseMovedDiff = false;
  if (canWarmStart && prevState && prevState.obbs.length === obbs.length) {
    const prevObbMap = new Map(prevState.obbs.map(o => [o.id, o]));
    canUseMovedDiff = true;
    for (let i = 0; i < obbs.length; i++) {
      const obb = obbs[i];
      const po = prevObbMap.get(obb.id);
      if (!po) { canUseMovedDiff = false; break; }
      if (!samePoint(obb.pos, po.pos) || !samePoint(obb.rot, po.rot)) {
        movedPartIds.add(obb.id);
        const curBox = pinLegBoxesByPart.get(obb.id) ?? obb.worldBody;
        movedNewBoxes.push(curBox);
        movedOldAndNewBoxes.push(curBox);
        movedOldAndNewBoxes.push(prevFast?.pinLegBoxesByPart.get(obb.id) ?? po.worldBody);
      }
    }
  }

  // Fast-mode frame reuse (lighthouse only, where rebuilding 20+ lattice masts takes ~3 ms/step):
  // if no grounded LED moved, supports are unchanged, and every moved part stays strictly inside the
  // existing frame box (so quantized extents cannot change) and clear of all frame wires, reuse prevFrame.
  let reusedFrame: FrameResult | null = null;
  if (
    input.mode === 'fast' &&
    input.style === 'lighthouse' &&
    canWarmStart &&
    canUseMovedDiff &&
    supportsSame &&
    !input.spec.kinetic &&
    prevFast?.cachedFrame &&
    prevState?.frameParams
  ) {
    const prevFrame = prevFast.cachedFrame;
    const fp = prevState.frameParams;
    const sameFrameNet =
      prevFrame.frameNetIndex >= 0 &&
      prevFrame.frameNetIndex < frameNetSummaries.length &&
      frameNetSummaries[prevFrame.frameNetIndex].kind === 'gnd';
    const isLedMoved = pins.some(
      pin => movedPartIds.has(pin.partId) && (pin.partType === 'led' || pin.partType.startsWith('kc-led-')),
    );
    if (sameFrameNet && !isLedMoved) {
      let ok = true;
      const frameClearPad = wireDiaMm + minMetalGapMm + 1.5;
      // Keep moved parts strictly inside the interior of the existing quantized frame bounds
      const boundInset = 10.0;
      for (const pid of movedPartIds) {
        const obb = obbById.get(pid);
        if (!obb) { ok = false; break; }
        const wb = pinLegBoxesByPart.get(pid) ?? obb.worldBody;
        if (
          wb[0] < fp.x0Mm + boundInset || wb[1] > fp.x1Mm - boundInset ||
          wb[2] < fp.y0Mm + boundInset || wb[3] > fp.y1Mm - boundInset
        ) {
          ok = false; break;
        }
        // Check moved part's OBB + legs against all previous frame segments
        const checkFramePolys = (polys: V3[][]): boolean => {
          for (let pi = 0; pi < polys.length; pi++) {
            const poly = polys[pi];
            for (let k = 0; k < poly.length - 1; k++) {
              const a = poly[k], b = poly[k + 1];
              if ((a[0] > wb[1] + frameClearPad && b[0] > wb[1] + frameClearPad) || (a[0] < wb[0] - frameClearPad && b[0] < wb[0] - frameClearPad)) continue;
              if ((a[1] > wb[3] + frameClearPad && b[1] > wb[3] + frameClearPad) || (a[1] < wb[2] - frameClearPad && b[1] < wb[2] - frameClearPad)) continue;
              if ((a[2] > wb[5] + frameClearPad && b[2] > wb[5] + frameClearPad) || (a[2] < wb[4] - frameClearPad && b[2] < wb[4] - frameClearPad)) continue;
              return false;
            }
          }
          return true;
        };
        if (!checkFramePolys(prevFrame.rawPaths)) { ok = false; break; }
        if (prevFrame.plusFrame && !checkFramePolys(prevFrame.plusFrame.rawPaths)) { ok = false; break; }
      }
      if (ok) reusedFrame = prevFrame;
    }
  }

  const frame = reusedFrame ?? buildFrame({
    style: input.style,
    obbs,
    pins: pins.map(pin => ({
      partId: pin.partId,
      partType: pin.partType,
      pinName: pin.pinName,
      netIndex: pin.netIndex,
      tip: pin.tip,
      legs: pin.legs,
    })),
    nets: frameNetSummaries,
    supportSegments,
    wireDiaMm,
    minMetalGapMm,
    prevParams: canWarmStart ? prevState?.frameParams : null,
    isKinetic: Boolean(input.spec.kinetic),
  });

  // Stage 3b: in full mode (static sculptures), let bendable part legs reach straight down to their net's shared height.
  // Moving sculptures keep their routed heights so red/black clearances never shrink before Stage 7b cleanup.
  // In fast drag mode, carry over the previous aligned entry ONLY for unmoved pins so static nets never mismatch step 0.
  if (input.mode === 'full' && !input.spec.kinetic) {
    const pitchPinKeys = new Set<string>();
    for (const pair of pitchPairs) {
      pitchPinKeys.add(`${pair.partId}\0${pair.pinA}`);
      pitchPinKeys.add(`${pair.partId}\0${pair.pinB}`);
    }
    alignBendablePinsToNetHeight(
      netPinsList, frame.frameNetIndex, input.partsMeta, pins, obstacleObbs, supportSegments,
      pitchPinKeys, wireDiaMm, input.jointRadiusMm, minMetalGapMm,
    );
  } else if (input.mode === 'fast' && !input.spec.kinetic && canWarmStart && prevState) {
    const prevByPinKey = new Map<string, { tip: V3; entry: V3 }>();
    for (const cached of prevState.nets) {
      for (let i = 0; i < cached.pinKeys.length; i++) {
        prevByPinKey.set(cached.pinKeys[i], { tip: cached.tips[i], entry: cached.entries[i] });
      }
    }
    for (const pin of pins) {
      const prevPin = prevByPinKey.get(pin.key);
      if (!prevPin) continue;
      if (samePoint(pin.tip, prevPin.tip) && !samePoint(pin.entry, prevPin.entry)) {
        pin.entry = [prevPin.entry[0], prevPin.entry[1], prevPin.entry[2]];
        pin.needsStub = dist3Mm(pin.tip, pin.entry) > 0.05;
        pin.isLegExtension = true;
      }
    }
  }

  const netCount = input.usableNets.length;
  const plusFrameIdx = frame.plusFrame?.netIndex ?? -1;
  const frameRawPathsByNet: V3[][][] = Array.from({ length: netCount }, (_, idx) =>
    idx === frame.frameNetIndex ? frame.rawPaths : idx === plusFrameIdx ? frame.plusFrame!.rawPaths : [],
  );
  const frameConnectByNet: [V3, V3][][] = Array.from({ length: netCount }, (_, idx) =>
    idx === frame.frameNetIndex ? frame.connectSegments : idx === plusFrameIdx ? frame.plusFrame!.connectSegments : [],
  );

  // Stage 4: calm dragging steps (a) keep unchanged nets, (b) stretch moved nets up to +25%
  const keptOrStretched: (V3[][] | null)[] = new Array(netCount).fill(null);
  const stretchedFallback: (V3[][] | null)[] = new Array(netCount).fill(null);
  const keptLaidLen: number[] = new Array(netCount).fill(0);
  const stretchRatio: number[] = new Array(netCount).fill(1.0);
  const isUnchangedNet: boolean[] = new Array(netCount).fill(false);
  const prevByName = canWarmStart && prevState
    ? new Map(prevState.nets.map(cached => [cached.name, cached]))
    : null;

  if (canWarmStart && prevState && prevByName) {
    const oldFrameNetIdx = prevState.frameNetIndex;
    const oldPlusNetIdx = prevState.plusFrameNetIndex;
    const frameUnchanged =
      oldFrameNetIdx === frame.frameNetIndex &&
      sameConnectSegments(prevState.frameConnect, frame.connectSegments);
    const plusFrameUnchanged =
      oldPlusNetIdx === plusFrameIdx &&
      sameConnectSegments(prevState.plusFrameConnect, frame.plusFrame?.connectSegments ?? []);

    for (let netIdx = 0; netIdx < netCount; netIdx++) {
      const net = input.usableNets[netIdx];
      const prevNet = prevByName.get(net.name);
      if (!prevNet || prevNet.rawPaths.length === 0) continue;

      const curPins = netPinsList[netIdx];
      if (curPins.length !== prevNet.pinKeys.length) continue;
      if (!curPins.every((pin, idx) => pin.key === prevNet.pinKeys[idx])) continue;

      const curTips = curPins.map(pin => pin.tip);
      const curEntries = curPins.map(pin => pin.entry);
      const ownFrameRaw = frameRawPathsByNet[netIdx];
      const tipTouchesOwnFrame = (tip: V3): boolean =>
        ownFrameRaw.some(poly => poly.some(pt => dist3Mm(pt, tip) < 0.05));
      const pinsUnchanged = curTips.every((tip, idx) =>
        (samePoint(tip, prevNet.tips[idx]) && samePoint(curEntries[idx], prevNet.entries[idx])) ||
        (netIdx === frame.frameNetIndex && tipTouchesOwnFrame(tip)),
      );
      const ownFrameSame =
        (netIdx !== frame.frameNetIndex || frameUnchanged) &&
        (netIdx !== plusFrameIdx || plusFrameUnchanged);

      // Step (a): unchanged net keeps its wire verbatim if still clear of moved parts/legs.
      // In fast mode, do not waste time rerouting an unchanged net because of an earlier non-blocking fault.
      if (pinsUnchanged && ownFrameSame && (input.mode === 'fast' || !prevNet.hadFault)) {
        const cloned = prevNet.rawPaths.map(poly => poly.map(pt => [pt[0], pt[1], pt[2]] as V3));
        stretchedFallback[netIdx] = cloned;
        const prevFastNet = prevFast?.netsByName.get(net.name);
        const fastClearByBox =
          input.mode === 'fast' &&
          canUseMovedDiff &&
          supportsSame &&
          prevFastNet?.validatedClear === true &&
          !movedNewBoxes.some(mb => box6Overlaps(prevFastNet.rawBox, mb, wireRadiusMm + VALIDATE_BODY_CLEAR_MM + minMetalGapMm + 1.0));
        if (
          fastClearByBox ||
          validateNetPaths(
            cloned, netIdx, curPins, pins, obstacleObbs, supportSegments,
            frameRawPathsByNet[netIdx], wireRadiusMm, minMetalGapMm, pitchPairs,
          )
        ) {
          keptOrStretched[netIdx] = cloned;
          keptLaidLen[netIdx] = prevNet.laidLengthMm;
          isUnchangedNet[netIdx] = true;
        }
        continue;
      }

      // Step (b): moved pin or shifted frame -> try stretching old path first
      const stretched = stretchNetPaths({
        oldRawPaths: prevNet.rawPaths,
        oldTips: prevNet.tips,
        oldEntries: prevNet.entries,
        newTips: curTips,
        newEntries: curEntries,
        oldFrameConnect:
          netIdx === oldFrameNetIdx
            ? prevState.frameConnect
            : netIdx === oldPlusNetIdx
              ? prevState.plusFrameConnect
              : [],
        newFrameConnect: frameConnectByNet[netIdx],
      });
      if (stretched) {
        stretchedFallback[netIdx] = stretched;
        const stretchedLen = pathsLengthMm(stretched);
        const maxRatio = input.mode === 'fast' ? FAST_STRETCH_MAX_RATIO : STRETCH_MAX_RATIO;
        if (
          (input.mode === 'fast' || !prevNet.hadFault) &&
          stretchedLen <= prevNet.laidLengthMm * maxRatio &&
          validateNetPaths(
            stretched, netIdx, curPins, pins, obstacleObbs, supportSegments,
            frameRawPathsByNet[netIdx], wireRadiusMm, minMetalGapMm, pitchPairs,
          )
        ) {
          keptOrStretched[netIdx] = stretched;
          keptLaidLen[netIdx] = prevNet.laidLengthMm;
          stretchRatio[netIdx] = prevNet.laidLengthMm > 1e-6 ? stretchedLen / prevNet.laidLengthMm : 1.0;
        }
      }
    }

    // Check pairwise clashes (wires + joints) among kept/stretched nets and the frame.
    // When a moved net clashes with an unchanged net, evict only the moved net so unchanged wires stay rock-solid.
    const keptSegs = keptOrStretched.map((paths, idx) =>
      paths
        ? extractNetMetalSegments(paths, frameRawPathsByNet[idx], netPinsList[idx], wireRadiusMm, input.jointRadiusMm)
        : null,
    );
    const frameJointR = Math.max(input.jointRadiusMm, wireRadiusMm);
    const frameOnlySegs = frame.frameNetIndex >= 0
      ? [...extractSegments(frame.rawPaths, wireRadiusMm), ...frame.joints.map(j => ({ start: j, end: j, radiusMm: frameJointR }))]
      : [];
    const skipUnchangedPairs = input.mode === 'fast' && Boolean(prevFast?.cleanPairwise);
    for (let i = 0; i < netCount; i++) {
      if (!keptSegs[i]) continue;
      if (i !== frame.frameNetIndex && frameOnlySegs.length > 0 && !(skipUnchangedPairs && isUnchangedNet[i] && frameUnchanged)) {
        if (segmentsClash(keptSegs[i]!, frameOnlySegs, minMetalGapMm, i, frame.frameNetIndex, pitchPairs)) {
          keptOrStretched[i] = null;
          keptSegs[i] = null;
          continue;
        }
      }
      for (let j = i + 1; j < netCount; j++) {
        if (!keptSegs[j]) continue;
        if (skipUnchangedPairs && isUnchangedNet[i] && isUnchangedNet[j]) continue;
        if (segmentsClash(keptSegs[i]!, keptSegs[j]!, minMetalGapMm, i, j, pitchPairs)) {
          if (isUnchangedNet[i] && !isUnchangedNet[j]) {
            keptOrStretched[j] = null;
            keptSegs[j] = null;
          } else if (!isUnchangedNet[i] && isUnchangedNet[j]) {
            keptOrStretched[i] = null;
            keptSegs[i] = null;
            break;
          } else if (stretchRatio[i] > stretchRatio[j] + 1e-6) {
            keptOrStretched[i] = null;
            keptSegs[i] = null;
            break;
          } else {
            keptOrStretched[j] = null;
            keptSegs[j] = null;
          }
        }
      }
    }
  }

  const safetyDeadlineMs = tStart + FULL_SAFETY_MS;
  // The clock only has to report a slow build (timedOut); the routes themselves come from the work budgets,
  // so on a slow machine the pin is retried once with the clock off and the result stays identical.
  let relaxedClock = false;
  let safetyExpired = false;
  let slowClockSeen = false;
  let totalAstarPops = 0;
  let totalRounds = 0;
  let totalCleanChecks = 0;
  let totalStrengthEvals = 0;
  let totalNetsRouted = 0;
  let totalNetsRounded = 0;
  activeKeepApartChecks = 0;
  const allKept = keptOrStretched.every(paths => paths !== null);
  let chosenRawPaths: V3[][][];
  let chosenLaidLen: number[];
  let routingClean = true;

  if (allKept && input.mode === 'fast') {
    // Fast-drag short-circuit: zero grid allocation, zero A*, ~1 ms total!
    chosenRawPaths = keptOrStretched as V3[][][];
    chosenLaidLen = keptLaidLen;
  } else {
    // Stage 5 & 6: build 3D grid and run negotiated routing.
    // Fast mode uses a tight wall clock; full mode uses fixed work counts with a 20 s last-resort safety clock.
    const deadlineMs = input.mode === 'fast' ? tStart + FAST_BUDGET_MS : safetyDeadlineMs;
    const bodiesOverlap = input.mode === 'full' && Boolean(input.hasBodyOverlap);
    const isLargeStatic = !input.builtKinetic && input.placedParts.length >= 25;
    const maxAstarPops = input.builtKinetic
      ? KINETIC_MAX_ASTAR_POPS
      : input.skipStrengthen
        ? TRIAL_MAX_ASTAR_POPS
        : isLargeStatic
          ? FULL_LARGE_MAX_ASTAR_POPS
          : FULL_MAX_ASTAR_POPS;
    const baseTotalPops = input.builtKinetic
      ? KINETIC_MAX_TOTAL_POPS
      : input.skipStrengthen
        ? TRIAL_MAX_TOTAL_POPS
        : isLargeStatic
          ? FULL_LARGE_MAX_TOTAL_POPS
          : FULL_MAX_TOTAL_POPS;
    const maxTotalPops = bodiesOverlap ? Math.min(baseTotalPops, 800_000) : baseTotalPops;
    const baseRounds = input.mode === 'fast'
      ? FAST_MAX_ROUNDS
      : input.builtKinetic
        ? FULL_MAX_ROUNDS
        : input.skipStrengthen
          ? 14
          : FULL_MAX_ROUNDS;
    const maxRounds = bodiesOverlap ? Math.min(baseRounds, 6) : baseRounds;
    const stuckLimit = input.mode === 'fast'
      ? FAST_STUCK_LIMIT
      : input.builtKinetic
        ? FULL_STUCK_LIMIT
        : input.skipStrengthen
          ? 3
          : FULL_STUCK_LIMIT;

    const grid = buildRoutingGrid(
      pins, obbs, sweptObbs, obbById, supportSegments, frame, pitchPairs,
      wireDiaMm, input.jointRadiusMm, minMetalGapMm, input.mode, deadlineMs, keepApartGapMm,
    );
    if (!grid) {
      // Fast-mode time budget reached while preparing grid: keep stretched wires and let fault checks report issues.
      chosenRawPaths = Array.from({ length: netCount }, (_, idx) =>
        keptOrStretched[idx] ?? stretchedFallback[idx] ?? [],
      );
      chosenLaidLen = chosenRawPaths.map((paths, idx) =>
        keptOrStretched[idx] ? keptLaidLen[idx] : pathsLengthMm(paths),
      );
    } else {
    const maxGridSpanMm = Math.max(
      grid.linesX[grid.nx - 1] - grid.linesX[0],
      grid.linesY[grid.ny - 1] - grid.linesY[0],
      grid.linesZ[grid.nz - 1] - grid.linesZ[0],
    );
    const effectiveMaxTotalPops = !input.builtKinetic && maxGridSpanMm >= 240
      ? Math.min(maxTotalPops, 1_800_000)
      : maxTotalPops;
    const scratch = createAStarScratch(grid.totalNodes);
    scratch.fastPopsLeft = 12_000;
    scratch.fullPopsUsed = 0;
    const nodeOf = (pt: V3): number =>
      findNearestIndex(grid.linesX, pt[0]) +
      findNearestIndex(grid.linesY, pt[1]) * grid.nx +
      findNearestIndex(grid.linesZ, pt[2]) * grid.nxy;
    const posOf = (nodeIdx: number): V3 => [
      grid.linesX[nodeIdx % grid.nx],
      grid.linesY[((nodeIdx / grid.nx) | 0) % grid.ny],
      grid.linesZ[(nodeIdx / grid.nxy) | 0],
    ];

    const reuseEdgesByNet: (Set<number> | undefined)[] = Array.from({ length: netCount }, (_, idx) => {
      const prevNet = prevByName?.get(input.usableNets[idx].name);
      return prevNet && prevNet.rawPaths.length > 0 ? collectReuseEdges(grid, prevNet.rawPaths) : undefined;
    });

    // In full mode with prevState, negotiate a clean fresh candidate first so release hysteresis can compare honestly.
    const seedKept = input.mode === 'fast';
    const workPaths: V3[][][] = Array.from({ length: netCount }, (_, idx) =>
      seedKept && keptOrStretched[idx] ? keptOrStretched[idx]! : [],
    );
    const workBad = new Uint8Array(netCount);
    const workOpen = new Uint8Array(netCount);

    // Occupy frame paths and their solder joints first (ground frame + optional box plus crown)
    const frameJointR = Math.max(input.jointRadiusMm, wireRadiusMm);
    const frameSegs = frame.frameNetIndex >= 0
      ? [...extractSegments(frame.rawPaths, wireRadiusMm), ...frame.joints.map(j => ({ start: j, end: j, radiusMm: frameJointR }))]
      : [];
    const plusFrameSegs = plusFrameIdx >= 0
      ? [...extractSegments(frame.plusFrame!.rawPaths, wireRadiusMm), ...frame.plusFrame!.joints.map(j => ({ start: j, end: j, radiusMm: frameJointR }))]
      : [];
    const frameSide = frame.frameNetIndex >= 0 ? supplySides[frame.frameNetIndex] : 0;
    const plusFrameSide = plusFrameIdx >= 0 ? supplySides[plusFrameIdx] : 0;

    // In full mode, lazily stamp keepApartPlus / keepApartGround eagerly on first use.
    // In fast mode, build a 2D XY spatial hash and evaluate keepApart ONLY on the grid edges A* actually expands.
    let keepApartPlusStamped = false;
    let keepApartGroundStamped = false;
    let lazyKeepApartPlus: LazyKeepApartLookup | undefined;
    let lazyKeepApartGround: LazyKeepApartLookup | undefined;
    let lazyPlusDirty = true;
    let lazyGroundDirty = true;

    const getLazyKeepApartForSide = (side: number): LazyKeepApartLookup | undefined => {
      if (!seedKept || keepApartGapMm <= 0 || side === 0) return undefined;
      if (side === 1) {
        if (lazyPlusDirty) {
          lazyPlusDirty = false;
          const oppSegs: FrameSegment[] = [];
          if (frameSegs.length > 0 && frameSide === -1) for (const s of frameSegs) oppSegs.push(s);
          if (plusFrameSegs.length > 0 && plusFrameSide === -1) for (const s of plusFrameSegs) oppSegs.push(s);
          for (let idx = 0; idx < netCount; idx++) {
            if (supplySides[idx] === -1 && workPaths[idx].length > 0) {
              for (const s of extractWireAndTJointSegments(workPaths[idx], [], netPinsList[idx], wireRadiusMm, input.jointRadiusMm)) {
                oppSegs.push(s);
              }
            }
          }
          if (GRID_POOL.keepApartMarkPlus > 1_000_000_000) {
            GRID_POOL.keepApartStampPlus.fill(0);
            GRID_POOL.keepApartMarkPlus = 0;
          }
          lazyKeepApartPlus = createLazyKeepApart(
            oppSegs, wireRadiusMm, keepApartGapMm,
            grid.keepApartPlus, GRID_POOL.keepApartStampPlus, ++GRID_POOL.keepApartMarkPlus,
          );
        }
        return lazyKeepApartPlus;
      }
      if (lazyGroundDirty) {
        lazyGroundDirty = false;
        const oppSegs: FrameSegment[] = [];
        if (frameSegs.length > 0 && frameSide === 1) for (const s of frameSegs) oppSegs.push(s);
        if (plusFrameSegs.length > 0 && plusFrameSide === 1) for (const s of plusFrameSegs) oppSegs.push(s);
        for (let idx = 0; idx < netCount; idx++) {
          if (supplySides[idx] === 1 && workPaths[idx].length > 0) {
            for (const s of extractWireAndTJointSegments(workPaths[idx], [], netPinsList[idx], wireRadiusMm, input.jointRadiusMm)) {
              oppSegs.push(s);
            }
          }
        }
        if (GRID_POOL.keepApartMarkGround > 1_000_000_000) {
          GRID_POOL.keepApartStampGround.fill(0);
          GRID_POOL.keepApartMarkGround = 0;
        }
        lazyKeepApartGround = createLazyKeepApart(
          oppSegs, wireRadiusMm, keepApartGapMm,
          grid.keepApartGround, GRID_POOL.keepApartStampGround, ++GRID_POOL.keepApartMarkGround,
        );
      }
      return lazyKeepApartGround;
    };

    const ensureKeepApartForSide = (side: number): void => {
      if (seedKept || keepApartGapMm <= 0 || side === 0) return;
      if (side === 1 && !keepApartPlusStamped) {
        keepApartPlusStamped = true;
        if (frameSegs.length > 0 && frameSide === -1) {
          stampKeepApartSegments(grid, frameSegs, -1, wireRadiusMm, keepApartGapMm, 1, seedKept);
        }
        if (plusFrameSegs.length > 0 && plusFrameSide === -1) {
          stampKeepApartSegments(grid, plusFrameSegs, -1, wireRadiusMm, keepApartGapMm, 1, seedKept);
        }
        for (let idx = 0; idx < netCount; idx++) {
          if (supplySides[idx] === -1 && workPaths[idx].length > 0) {
            stampKeepApartSegments(
              grid,
              extractWireAndTJointSegments(workPaths[idx], [], netPinsList[idx], wireRadiusMm, input.jointRadiusMm),
              -1, wireRadiusMm, keepApartGapMm, 1, seedKept,
            );
          }
        }
      } else if (side === -1 && !keepApartGroundStamped) {
        keepApartGroundStamped = true;
        if (frameSegs.length > 0 && frameSide === 1) {
          stampKeepApartSegments(grid, frameSegs, 1, wireRadiusMm, keepApartGapMm, 1, seedKept);
        }
        if (plusFrameSegs.length > 0 && plusFrameSide === 1) {
          stampKeepApartSegments(grid, plusFrameSegs, 1, wireRadiusMm, keepApartGapMm, 1, seedKept);
        }
        for (let idx = 0; idx < netCount; idx++) {
          if (supplySides[idx] === 1 && workPaths[idx].length > 0) {
            stampKeepApartSegments(
              grid,
              extractWireAndTJointSegments(workPaths[idx], [], netPinsList[idx], wireRadiusMm, input.jointRadiusMm),
              1, wireRadiusMm, keepApartGapMm, 1, seedKept,
            );
          }
        }
      }
    };

    if (frameSegs.length > 0) {
      occupySegmentsOnGrid(grid, frameSegs, wireRadiusMm, minMetalGapMm, 1, 0, 0, seedKept);
    }
    if (plusFrameSegs.length > 0) {
      occupySegmentsOnGrid(grid, plusFrameSegs, wireRadiusMm, minMetalGapMm, 1, 0, 0, seedKept);
    }
    // Occupy any fast-mode kept/stretched nets (wire segments + T-joints; pin joints are guarded by legsAtEdge)
    for (let idx = 0; idx < netCount; idx++) {
      if (workPaths[idx].length > 0) {
        occupySegmentsOnGrid(
          grid,
          extractWireAndTJointSegments(workPaths[idx], [], netPinsList[idx], wireRadiusMm, input.jointRadiusMm),
          wireRadiusMm,
          minMetalGapMm,
          1,
          0,
          0,
          seedKept,
        );
        updateBendAlignmentCounts(grid, workPaths[idx], 1);
      } else {
        workBad[idx] = 1;
      }
    }

    const activeWeights: RouterWeights = input.mode === 'fast'
      ? { ...weights, reuseDiscount: Math.min(weights.reuseDiscount, FAST_REUSE_DISCOUNT) }
      : weights;

    const layNet = (netIdx: number, pressure: number, allowReuse: boolean, round = 0, isPolishRound = false): boolean => {
      totalNetsRouted++;
      const side = supplySides[netIdx];
      ensureKeepApartForSide(side);
      const stampOwnKeepApart = (side === -1 && keepApartPlusStamped) || (side === 1 && keepApartGroundStamped);
      if (workPaths[netIdx].length > 0) {
        occupySegmentsOnGrid(
          grid,
          extractWireAndTJointSegments(workPaths[netIdx], [], netPinsList[netIdx], wireRadiusMm, input.jointRadiusMm),
          wireRadiusMm,
          minMetalGapMm,
          -1,
          stampOwnKeepApart ? side : 0,
          stampOwnKeepApart ? keepApartGapMm : 0,
          seedKept,
        );
        updateBendAlignmentCounts(grid, workPaths[netIdx], -1);
      }
      const ownFrameConnect = frameConnectByNet[netIdx];
      const ownFrameSegs = netIdx === frame.frameNetIndex ? frameSegs : netIdx === plusFrameIdx ? plusFrameSegs : [];
      if (ownFrameSegs.length > 0) {
        // Only clear `here` / `nearRun`: ownFrameSegs stamps the OPPOSITE supply's keepApart array, which this net never reads.
        occupySegmentsOnGrid(grid, ownFrameSegs, wireRadiusMm, minMetalGapMm, -1, 0, 0, seedKept);
      }

      workPaths[netIdx] = [];
      workOpen[netIdx] = 0;
      const curPins = netPinsList[netIdx];
      if (curPins.length < 2) {
        if (ownFrameSegs.length > 0) {
          occupySegmentsOnGrid(grid, ownFrameSegs, wireRadiusMm, minMetalGapMm, 1, 0, 0, seedKept);
        }
        return false;
      }

      const treeNodes = ownFrameConnect.length > 0
        ? collectGridNodesOnSegments(grid, ownFrameConnect)
        : new Set<number>([nodeOf(curPins[0].entry)]);

      // During fast drags, keep unmoved ground pins' frame branches & floor legs intact so other parts stay calm.
      const reachedPinKeys = new Set<string>();
      const preferredRingNodesByPinKey = new Map<string, Set<number>>();
      if (
        input.mode === 'fast' &&
        allowReuse &&
        netIdx === frame.frameNetIndex &&
        frame.connectSegments.length > 0 &&
        prevState &&
        prevState.frameNetIndex === frame.frameNetIndex
      ) {
        const frameSame = sameConnectSegments(prevState.frameConnect, frame.connectSegments);
        const prevNet = prevByName?.get(input.usableNets[netIdx].name);
        if (prevNet && prevNet.pinKeys.length === curPins.length) {
          const unmovedPins = new Map<string, PinInfo>();
          for (let idx = 0; idx < curPins.length; idx++) {
            const pTip = prevNet.tips[idx];
            if (
              curPins[idx].key === prevNet.pinKeys[idx] &&
              samePoint(curPins[idx].tip, pTip) &&
              samePoint(curPins[idx].entry, prevNet.entries[idx])
            ) {
              unmovedPins.set(curPins[idx].key, curPins[idx]);
            }
            // Record which ring edge this pin tapped onto previously (for hysteresis when re-routing)
            if (frame.connectSegments.length > 1 && prevState.frameConnect.length === frame.connectSegments.length) {
              for (const oldPoly of prevNet.rawPaths) {
                if (oldPoly.length < 2) continue;
                const otherEnd = dist3Mm(oldPoly[0], pTip) < 0.05
                  ? oldPoly[oldPoly.length - 1]
                  : dist3Mm(oldPoly[oldPoly.length - 1], pTip) < 0.05
                    ? oldPoly[0]
                    : null;
                if (!otherEnd) continue;
                const edgeIdx = prevState.frameConnect.findIndex(
                  ([a, b]) => segmentMinDist3(otherEnd[0], otherEnd[1], otherEnd[2], otherEnd[0], otherEnd[1], otherEnd[2], a[0], a[1], a[2], b[0], b[1], b[2]) < 0.1,
                );
                if (edgeIdx >= 0) {
                  preferredRingNodesByPinKey.set(
                    curPins[idx].key,
                    collectGridNodesOnSegments(grid, [frame.connectSegments[edgeIdx]]),
                  );
                  break;
                }
              }
            }
          }
          const touchesFrame = (pt: V3): boolean =>
            frame.connectSegments.some(
              ([a, b]) => segmentMinDist3(pt[0], pt[1], pt[2], pt[0], pt[1], pt[2], a[0], a[1], a[2], b[0], b[1], b[2]) < 0.08,
            );
          for (const oldPoly of prevNet.rawPaths) {
            if (oldPoly.length < 2) continue;
            const ep0 = oldPoly[0], ep1 = oldPoly[oldPoly.length - 1];
            const landsOnFloor = ep0[2] <= FLOOR_Z_MM + 0.1 || ep1[2] <= FLOOR_Z_MM + 0.1;
            if (!landsOnFloor && !frameSame) continue;
            let ownerPin: PinInfo | undefined;
            for (const pin of unmovedPins.values()) {
              const ok0 = dist3Mm(ep0, pin.tip) < 0.02 && (landsOnFloor ? ep1[2] <= FLOOR_Z_MM + 0.1 : touchesFrame(ep1));
              const ok1 = dist3Mm(ep1, pin.tip) < 0.02 && (landsOnFloor ? ep0[2] <= FLOOR_Z_MM + 0.1 : touchesFrame(ep0));
              if (ok0 || ok1) {
                ownerPin = pin;
                break;
              }
            }
            if (!ownerPin) continue;
            if (!validateNetPaths(
              [oldPoly], netIdx, [ownerPin], pins, obstacleObbs, supportSegments,
              frame.rawPaths, wireRadiusMm, minMetalGapMm, pitchPairs,
            )) continue;
            const polyCopy = oldPoly.map(pt => [pt[0], pt[1], pt[2]] as V3);
            workPaths[netIdx].push(polyCopy);
            if (!landsOnFloor) reachedPinKeys.add(ownerPin.key);
            const segPairs: [V3, V3][] = [];
            for (let k = 0; k < polyCopy.length - 1; k++) segPairs.push([polyCopy[k], polyCopy[k + 1]]);
            for (const n of collectGridNodesOnSegments(grid, segPairs)) treeNodes.add(n);
          }
        }
      } else if (
        input.mode === 'fast' &&
        allowReuse &&
        ownFrameConnect.length === 0 &&
        curPins.length >= 5 &&
        prevState
      ) {
        // Keep unmoved branches of multi-pin non-frame nets (e.g. vcc / out) intact during fast drags
        // so only the moved pin(s) run A* into the existing calm trunk.
        const prevNet = prevByName?.get(input.usableNets[netIdx].name);
        if (prevNet && prevNet.pinKeys.length === curPins.length && prevNet.rawPaths.length >= 2) {
          const movedTips: V3[] = [];
          const unmovedPins: PinInfo[] = [];
          for (let idx = 0; idx < curPins.length; idx++) {
            const pTip = prevNet.tips[idx];
            if (
              curPins[idx].key === prevNet.pinKeys[idx] &&
              samePoint(curPins[idx].tip, pTip) &&
              samePoint(curPins[idx].entry, prevNet.entries[idx])
            ) {
              unmovedPins.push(curPins[idx]);
            } else {
              movedTips.push(pTip);
            }
          }
          if (unmovedPins.length >= 2 && movedTips.length > 0) {
            const keptPolys: V3[][] = [];
            for (let pi = 0; pi < prevNet.rawPaths.length; pi++) {
              const oldPoly = prevNet.rawPaths[pi];
              if (oldPoly.length < 2) continue;
              const ep0 = oldPoly[0], ep1 = oldPoly[oldPoly.length - 1];
              let touchesMoved = false;
              for (let mi = 0; mi < movedTips.length; mi++) {
                if (dist3Mm(ep0, movedTips[mi]) < 0.05 || dist3Mm(ep1, movedTips[mi]) < 0.05) {
                  touchesMoved = true;
                  break;
                }
              }
              if (touchesMoved) continue;
              keptPolys.push(oldPoly);
            }
            if (keptPolys.length > 0) {
              // Prune any polyline with a dangling endpoint (neither on an unmoved pin nor touching another kept polyline)
              // so keeping unmoved branches can never leave a loose mid-air stub.
              const alive = new Uint8Array(keptPolys.length).fill(1);
              const kBoxesInit = keptPolys.map(p => boxOfPaths([p]));
              const endAttached = (pt: V3, skipIdx: number): boolean => {
                for (let ui = 0; ui < unmovedPins.length; ui++) {
                  if (dist3Mm(pt, unmovedPins[ui].tip) < 0.05) return true;
                }
                for (let j = 0; j < keptPolys.length; j++) {
                  if (j === skipIdx || !alive[j]) continue;
                  const b = kBoxesInit[j];
                  if (pt[0] < b[0] - 0.08 || pt[0] > b[1] + 0.08 || pt[1] < b[2] - 0.08 || pt[1] > b[3] + 0.08 || pt[2] < b[4] - 0.08 || pt[2] > b[5] + 0.08) continue;
                  const poly = keptPolys[j];
                  for (let s = 0; s < poly.length - 1; s++) {
                    if (segmentMinDist3(pt[0], pt[1], pt[2], pt[0], pt[1], pt[2], poly[s][0], poly[s][1], poly[s][2], poly[s + 1][0], poly[s + 1][1], poly[s + 1][2]) < 0.08) {
                      return true;
                    }
                  }
                }
                return false;
              };
              let pruned = true;
              while (pruned) {
                pruned = false;
                for (let i = 0; i < keptPolys.length; i++) {
                  if (!alive[i]) continue;
                  const poly = keptPolys[i];
                  if (!endAttached(poly[0], i) || !endAttached(poly[poly.length - 1], i)) {
                    alive[i] = 0;
                    pruned = true;
                  }
                }
              }
              const cleanKept: V3[][] = [];
              for (let i = 0; i < keptPolys.length; i++) if (alive[i]) cleanKept.push(keptPolys[i]);

              // Keep the largest connected component of unmoved polylines so treeNodes stays connected
              const kCount = cleanKept.length;
              const kBoxes = cleanKept.map(p => boxOfPaths([p]));
              const comp = new Int32Array(kCount).fill(-1);
              let bestCompId = -1;
              let bestCompPins = 0;
              let compId = 0;
              const compPinLists: PinInfo[][] = [];
              for (let i = 0; i < kCount; i++) {
                if (comp[i] >= 0) continue;
                const cid = compId++;
                const queue = [i];
                comp[i] = cid;
                while (queue.length > 0) {
                  const u = queue.pop()!;
                  const pa = cleanKept[u];
                  for (let v = 0; v < kCount; v++) {
                    if (comp[v] >= 0 || !box6Overlaps(kBoxes[u], kBoxes[v], 0.08)) continue;
                    const pb = cleanKept[v];
                    let touch = false;
                    outerK: for (let a = 0; a < pa.length - 1; a++) {
                      for (let b = 0; b < pb.length - 1; b++) {
                        if (segmentMinDist3(pa[a][0], pa[a][1], pa[a][2], pa[a + 1][0], pa[a + 1][1], pa[a + 1][2], pb[b][0], pb[b][1], pb[b][2], pb[b + 1][0], pb[b + 1][1], pb[b + 1][2]) < 0.08) {
                          touch = true; break outerK;
                        }
                      }
                    }
                    if (touch) { comp[v] = cid; queue.push(v); }
                  }
                }
                const cPins: PinInfo[] = [];
                for (let ui = 0; ui < unmovedPins.length; ui++) {
                  const tip = unmovedPins[ui].tip;
                  let hit = false;
                  for (let m = 0; m < kCount && !hit; m++) {
                    if (comp[m] !== cid) continue;
                    const b = kBoxes[m];
                    if (tip[0] < b[0] - 0.02 || tip[0] > b[1] + 0.02 || tip[1] < b[2] - 0.02 || tip[1] > b[3] + 0.02 || tip[2] < b[4] - 0.02 || tip[2] > b[5] + 0.02) continue;
                    const poly = cleanKept[m];
                    for (let s = 0; s < poly.length - 1; s++) {
                      if (segmentMinDist3(tip[0], tip[1], tip[2], tip[0], tip[1], tip[2], poly[s][0], poly[s][1], poly[s][2], poly[s + 1][0], poly[s + 1][1], poly[s + 1][2]) < 0.02) {
                        hit = true; break;
                      }
                    }
                  }
                  if (hit) cPins.push(unmovedPins[ui]);
                }
                compPinLists.push(cPins);
                if (cPins.length > bestCompPins) {
                  bestCompPins = cPins.length;
                  bestCompId = cid;
                }
              }
              if (bestCompId >= 0 && bestCompPins >= 2) {
                const chosenPolys: V3[][] = [];
                for (let i = 0; i < kCount; i++) {
                  if (comp[i] === bestCompId) chosenPolys.push(cleanKept[i].map(pt => [pt[0], pt[1], pt[2]] as V3));
                }
                const chosenBox = boxOfPaths(chosenPolys);
                const prevFastNet = prevFast?.netsByName.get(input.usableNets[netIdx].name);
                const clearOfMoved =
                  canUseMovedDiff &&
                  supportsSame &&
                  prevFastNet?.validatedClear === true &&
                  !movedNewBoxes.some(mb => box6Overlaps(chosenBox, mb, wireRadiusMm + VALIDATE_BODY_CLEAR_MM + minMetalGapMm + 1.0));
                if (
                  clearOfMoved ||
                  validateNetPaths(
                    chosenPolys, netIdx, compPinLists[bestCompId], pins, obstacleObbs, supportSegments,
                    [], wireRadiusMm, minMetalGapMm, pitchPairs,
                  )
                ) {
                  treeNodes.clear();
                  for (let i = 0; i < chosenPolys.length; i++) {
                    workPaths[netIdx].push(chosenPolys[i]);
                    const poly = chosenPolys[i];
                    for (let k = 0; k < poly.length - 1; k++) {
                      const a = poly[k], b = poly[k + 1];
                      const nonZero =
                        (Math.abs(b[0] - a[0]) > 0.05 ? 1 : 0) +
                        (Math.abs(b[1] - a[1]) > 0.05 ? 1 : 0) +
                        (Math.abs(b[2] - a[2]) > 0.05 ? 1 : 0);
                      if (nonZero <= 1) {
                        for (const n of collectGridNodesOnSegments(grid, [[a, b]])) {
                          const pt = posOf(n);
                          if (segmentMinDist3(pt[0], pt[1], pt[2], pt[0], pt[1], pt[2], a[0], a[1], a[2], b[0], b[1], b[2]) < 0.05) {
                            treeNodes.add(n);
                          }
                        }
                      } else {
                        const na = nodeOf(a), nb = nodeOf(b);
                        if (dist3Mm(posOf(na), a) < 0.05) treeNodes.add(na);
                        if (dist3Mm(posOf(nb), b) < 0.05) treeNodes.add(nb);
                      }
                    }
                  }
                  if (treeNodes.size === 0) treeNodes.add(nodeOf(curPins[0].entry));
                  for (const rp of compPinLists[bestCompId]) reachedPinKeys.add(rp.key);
                }
              }
            }
          }
        }
      }

      // Track which pin owns each entry node so exact pin tips & stubs are attached cleanly.
      const pinByEntryNode = new Map<number, PinInfo>();
      for (const pin of curPins) {
        pinByEntryNode.set(nodeOf(pin.entry), pin);
      }
      // Pins already welded directly onto the style's own frame (e.g. lighthouse mast apex) need no second ground wire
      if (netIdx === frame.frameNetIndex && frame.rawPaths.length > 0) {
        for (const pin of curPins) {
          if (frame.rawPaths.some(poly => poly.some(pt => dist3Mm(pt, pin.tip) < 0.05))) {
            reachedPinKeys.add(pin.key);
            treeNodes.add(nodeOf(pin.entry));
          }
        }
      }
      const remaining = curPins.filter(pin => !reachedPinKeys.has(pin.key) && !treeNodes.has(nodeOf(pin.entry)));
      let timedOut = false;

      // If starting from curPins[0] on a tilted pin that already equals treeNodes[0], its stub must be connected
      // to the first branch leaving it.
      const startPin = ownFrameConnect.length > 0 || reachedPinKeys.size > 0 ? null : curPins[0];
      let startStubAttached = !startPin || !startPin.needsStub;

      // Maintain per-pin minimum Manhattan distance to treeNodes incrementally instead of rescanning all treeNodes per pin.
      const remMinDist: number[] = new Array(remaining.length).fill(Infinity);
      const recomputeRemMinDist = () => {
        for (let rIdx = 0; rIdx < remaining.length; rIdx++) {
          const pinPt = remaining[rIdx].entry;
          let best = Infinity;
          for (const tNode of treeNodes) {
            const tx = grid.linesX[tNode % grid.nx];
            const ty = grid.linesY[((tNode / grid.nx) | 0) % grid.ny];
            const tz = grid.linesZ[(tNode / grid.nxy) | 0];
            const d = Math.abs(tx - pinPt[0]) + Math.abs(ty - pinPt[1]) + Math.abs(tz - pinPt[2]);
            if (d < best) best = d;
          }
          remMinDist[rIdx] = best;
        }
      };
      recomputeRemMinDist();

      while (remaining.length > 0) {
        // Choose nearest unreached pin to the current tree (allows T-joints anywhere along existing runs).
        let bestRemIdx = 0;
        let bestDist = Infinity;
        for (let rIdx = 0; rIdx < remaining.length; rIdx++) {
          const d = remMinDist[rIdx];
          if (d < bestDist) {
            bestDist = d;
            bestRemIdx = rIdx;
          }
        }
        const targetPin = remaining.splice(bestRemIdx, 1)[0];
        remMinDist.splice(bestRemIdx, 1);
        const goalNode = nodeOf(targetPin.entry);
        const keepApartArr = !seedKept && keepApartGapMm > 0
          ? (side === 1 ? grid.keepApartPlus : side === -1 ? grid.keepApartGround : undefined)
          : undefined;
        const lazyKA = getLazyKeepApartForSide(side);
        const search = findShortestPath(
          grid, scratch, netIdx, treeNodes, goalNode, pressure,
          activeWeights, allowReuse ? reuseEdgesByNet[netIdx] : undefined, relaxedClock ? Infinity : deadlineMs, input.mode === 'fast',
          allowReuse ? preferredRingNodesByPinKey.get(targetPin.key) : undefined,
          maxAstarPops,
          effectiveMaxTotalPops,
          round,
          keepApartArr,
          frame.frameNetIndex >= 0,
          Boolean(input.builtKinetic),
          isPolishRound,
          lazyKA,
        );
        if (search.timedOut) {
          timedOut = true;
          if (search.safetyExpired) safetyExpired = true;
          if (!relaxedClock && input.mode === 'full') { relaxedClock = true; continue; }
          workOpen[netIdx] = 1;
          break;
        }
        if (!search.path) {
          workOpen[netIdx] = 1;
          continue;
        }
        const newlyAdded: number[] = [];
        for (const wNode of search.path) {
          if (!treeNodes.has(wNode)) {
            treeNodes.add(wNode);
            newlyAdded.push(wNode);
          }
        }

        // Convert grid nodes to world polyline and snap exact pin tips + tilted stubs.
        const rawPts: V3[] = search.path.map(posOf);
        const simplified = simplifyRawPolyline(rawPts);
        if (simplified.length === 1) {
          simplified.push([simplified[0][0], simplified[0][1], simplified[0][2]]);
        }
        // search.path[0] is goalNode (targetPin.entry), search.path[last] is on treeNodes
        simplified[0] = [targetPin.entry[0], targetPin.entry[1], targetPin.entry[2]];
        if (targetPin.needsStub) {
          // If the routed path immediately doubles back toward tip, drop the 180-degree foldback at entry.
          if (simplified.length >= 2) {
            const dx0 = targetPin.entry[0] - targetPin.tip[0], dy0 = targetPin.entry[1] - targetPin.tip[1], dz0 = targetPin.entry[2] - targetPin.tip[2];
            const dx1 = simplified[1][0] - simplified[0][0], dy1 = simplified[1][1] - simplified[0][1], dz1 = simplified[1][2] - simplified[0][2];
            const l0 = Math.hypot(dx0, dy0, dz0), l1 = Math.hypot(dx1, dy1, dz1);
            if (l0 > 1e-4 && l1 > 1e-4 && (dx0 * dx1 + dy0 * dy1 + dz0 * dz1) / (l0 * l1) < -0.95) {
              simplified[0] = [targetPin.tip[0], targetPin.tip[1], targetPin.tip[2]];
            } else {
              simplified.unshift([targetPin.tip[0], targetPin.tip[1], targetPin.tip[2]]);
            }
          } else {
            simplified.unshift([targetPin.tip[0], targetPin.tip[1], targetPin.tip[2]]);
          }
        } else {
          simplified[0] = [targetPin.tip[0], targetPin.tip[1], targetPin.tip[2]];
        }

        const tailNode = search.path[search.path.length - 1];
        const tailPin = pinByEntryNode.get(tailNode);
        if (tailPin && dist3Mm(simplified[simplified.length - 1], tailPin.entry) < 0.05) {
          simplified[simplified.length - 1] = [tailPin.entry[0], tailPin.entry[1], tailPin.entry[2]];
          if (tailPin.needsStub) {
            if (simplified.length >= 2) {
              const prev = simplified[simplified.length - 2];
              const dx0 = tailPin.tip[0] - tailPin.entry[0], dy0 = tailPin.tip[1] - tailPin.entry[1], dz0 = tailPin.tip[2] - tailPin.entry[2];
              const dx1 = tailPin.entry[0] - prev[0], dy1 = tailPin.entry[1] - prev[1], dz1 = tailPin.entry[2] - prev[2];
              const l0 = Math.hypot(dx0, dy0, dz0), l1 = Math.hypot(dx1, dy1, dz1);
              if (l0 > 1e-4 && l1 > 1e-4 && (dx0 * dx1 + dy0 * dy1 + dz0 * dz1) / (l0 * l1) < -0.95) {
                simplified[simplified.length - 1] = [tailPin.tip[0], tailPin.tip[1], tailPin.tip[2]];
              } else {
                simplified.push([tailPin.tip[0], tailPin.tip[1], tailPin.tip[2]]);
              }
            } else {
              simplified.push([tailPin.tip[0], tailPin.tip[1], tailPin.tip[2]]);
            }
            if (startPin && tailPin.key === startPin.key) startStubAttached = true;
          } else {
            simplified[simplified.length - 1] = [tailPin.tip[0], tailPin.tip[1], tailPin.tip[2]];
          }
        }
        workPaths[netIdx].push(simplified);

        // A dropped foldback leaves no metal between tip and entry: later branches must not join there.
        let deletedAny = false;
        for (const pin of [targetPin, tailPin]) {
          if (!pin?.needsStub) continue;
          for (const node of collectGridNodesOnSegments(grid, [[pin.tip, pin.entry]])) {
            const at = posOf(node);
            const onMetal = workPaths[netIdx].some(poly => poly.some((end, k) => k > 0 &&
              segmentMinDist3(at[0], at[1], at[2], at[0], at[1], at[2], poly[k - 1][0], poly[k - 1][1], poly[k - 1][2], end[0], end[1], end[2]) < 0.05));
            if (!onMetal && treeNodes.delete(node)) deletedAny = true;
          }
        }
        if (deletedAny) {
          recomputeRemMinDist();
        } else if (newlyAdded.length > 0 && remaining.length > 0) {
          for (let nIdx = 0; nIdx < newlyAdded.length; nIdx++) {
            const tNode = newlyAdded[nIdx];
            const tx = grid.linesX[tNode % grid.nx];
            const ty = grid.linesY[((tNode / grid.nx) | 0) % grid.ny];
            const tz = grid.linesZ[(tNode / grid.nxy) | 0];
            for (let rIdx = 0; rIdx < remaining.length; rIdx++) {
              const pinPt = remaining[rIdx].entry;
              const d = Math.abs(tx - pinPt[0]) + Math.abs(ty - pinPt[1]) + Math.abs(tz - pinPt[2]);
              if (d < remMinDist[rIdx]) remMinDist[rIdx] = d;
            }
          }
        }
      }

      // Ensure startPin's tilted stub is always included even if all branches attached further along the tree
      if (!startStubAttached && startPin) {
        workPaths[netIdx].push([
          [startPin.tip[0], startPin.tip[1], startPin.tip[2]],
          [startPin.entry[0], startPin.entry[1], startPin.entry[2]],
        ]);
      }

      // Also attach stubs for any ground pins whose entry already landed directly on the frame
      if (ownFrameConnect.length > 0) {
        for (const pin of curPins) {
          if (pin.needsStub && treeNodes.has(nodeOf(pin.entry))) {
            const already = workPaths[netIdx].some(
              poly => dist3Mm(poly[0], pin.tip) < 0.02 || dist3Mm(poly[poly.length - 1], pin.tip) < 0.02,
            );
            if (!already) {
              workPaths[netIdx].push([[pin.tip[0], pin.tip[1], pin.tip[2]], [pin.entry[0], pin.entry[1], pin.entry[2]]]);
            }
          }
        }
      }

      if (workPaths[netIdx].length > 0) {
        occupySegmentsOnGrid(
          grid,
          extractWireAndTJointSegments(workPaths[netIdx], [], netPinsList[netIdx], wireRadiusMm, input.jointRadiusMm),
          wireRadiusMm,
          minMetalGapMm,
          1,
          stampOwnKeepApart ? side : 0,
          stampOwnKeepApart ? keepApartGapMm : 0,
          seedKept,
        );
        updateBendAlignmentCounts(grid, workPaths[netIdx], 1);
      }
      if (seedKept && side !== 0) {
        if (side === -1) lazyPlusDirty = true;
        else lazyGroundDirty = true;
      }
      if (ownFrameSegs.length > 0) {
        occupySegmentsOnGrid(grid, ownFrameSegs, wireRadiusMm, minMetalGapMm, 1, 0, 0, seedKept);
      }
      return timedOut;
    };

    const countClashesAndUpdateHistory = (): { shortClashes: number; closeClashes: number } => {
      const segsByNet = workPaths.map((paths, idx) =>
        extractNetMetalSegments(paths, frameRawPathsByNet[idx], netPinsList[idx], wireRadiusMm, input.jointRadiusMm),
      );
      const netBoxes = new Float64Array(netCount * 6);
      const netMaxR = new Float64Array(netCount);
      for (let i = 0; i < netCount; i++) {
        const list = segsByNet[i];
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity, maxR = 0;
        for (let k = 0; k < list.length; k++) {
          const s = list[k];
          if (s.radiusMm > maxR) maxR = s.radiusMm;
          const sx0 = s.start[0] < s.end[0] ? s.start[0] : s.end[0];
          const sx1 = s.start[0] > s.end[0] ? s.start[0] : s.end[0];
          const sy0 = s.start[1] < s.end[1] ? s.start[1] : s.end[1];
          const sy1 = s.start[1] > s.end[1] ? s.start[1] : s.end[1];
          const sz0 = s.start[2] < s.end[2] ? s.start[2] : s.end[2];
          const sz1 = s.start[2] > s.end[2] ? s.start[2] : s.end[2];
          if (sx0 < x0) x0 = sx0; if (sx1 > x1) x1 = sx1;
          if (sy0 < y0) y0 = sy0; if (sy1 > y1) y1 = sy1;
          if (sz0 < z0) z0 = sz0; if (sz1 > z1) z1 = sz1;
        }
        const off = i * 6;
        netBoxes[off] = x0; netBoxes[off + 1] = x1;
        netBoxes[off + 2] = y0; netBoxes[off + 3] = y1;
        netBoxes[off + 4] = z0; netBoxes[off + 5] = z1;
        netMaxR[i] = maxR;
      }
      workBad.fill(0);
      let shortClashes = 0;
      let closeClashes = 0;
      for (let i = 0; i < netCount; i++) {
        const listA = segsByNet[i];
        if (listA.length === 0) continue;
        const aOff = i * 6;
        const anx0 = netBoxes[aOff], anx1 = netBoxes[aOff + 1];
        const any0 = netBoxes[aOff + 2], any1 = netBoxes[aOff + 3];
        const anz0 = netBoxes[aOff + 4], anz1 = netBoxes[aOff + 5];
        const aMaxR = netMaxR[i];
        for (let j = i + 1; j < netCount; j++) {
          const listB = segsByNet[j];
          if (listB.length === 0) continue;
          const bOff = j * 6;
          const netPad = aMaxR + netMaxR[j] + minMetalGapMm;
          if (netBoxes[bOff] > anx1 + netPad || netBoxes[bOff + 1] < anx0 - netPad) continue;
          if (netBoxes[bOff + 2] > any1 + netPad || netBoxes[bOff + 3] < any0 - netPad) continue;
          if (netBoxes[bOff + 4] > anz1 + netPad || netBoxes[bOff + 5] < anz0 - netPad) continue;
          const bnx0 = netBoxes[bOff], bnx1 = netBoxes[bOff + 1];
          const bny0 = netBoxes[bOff + 2], bny1 = netBoxes[bOff + 3];
          const bnz0 = netBoxes[bOff + 4], bnz1 = netBoxes[bOff + 5];
          const bMaxR = netMaxR[j];
          for (let aIdx = 0; aIdx < listA.length; aIdx++) {
            const a = listA[aIdx];
            const ax0 = a.start[0] < a.end[0] ? a.start[0] : a.end[0];
            const ax1 = a.start[0] > a.end[0] ? a.start[0] : a.end[0];
            const ay0 = a.start[1] < a.end[1] ? a.start[1] : a.end[1];
            const ay1 = a.start[1] > a.end[1] ? a.start[1] : a.end[1];
            const az0 = a.start[2] < a.end[2] ? a.start[2] : a.end[2];
            const az1 = a.start[2] > a.end[2] ? a.start[2] : a.end[2];
            const segNetPad = a.radiusMm + bMaxR + minMetalGapMm;
            if (bnx0 > ax1 + segNetPad || bnx1 < ax0 - segNetPad) continue;
            if (bny0 > ay1 + segNetPad || bny1 < ay0 - segNetPad) continue;
            if (bnz0 > az1 + segNetPad || bnz1 < az0 - segNetPad) continue;
            for (let bIdx = 0; bIdx < listB.length; bIdx++) {
              const b = listB[bIdx];
              const pad = a.radiusMm + b.radiusMm + minMetalGapMm;
              if ((b.start[0] > ax1 + pad && b.end[0] > ax1 + pad) || (b.start[0] < ax0 - pad && b.end[0] < ax0 - pad)) continue;
              if ((b.start[1] > ay1 + pad && b.end[1] > ay1 + pad) || (b.start[1] < ay0 - pad && b.end[1] < ay0 - pad)) continue;
              if ((b.start[2] > az1 + pad && b.end[2] > az1 + pad) || (b.start[2] < az0 - pad && b.end[2] < az0 - pad)) continue;
              const closest = segmentClosest3(
                a.start[0], a.start[1], a.start[2], a.end[0], a.end[1], a.end[2],
                b.start[0], b.start[1], b.start[2], b.end[0], b.end[1], b.end[2],
              );
              const gap = closest.dist - a.radiusMm - b.radiusMm;
              if (gap < minMetalGapMm - 1e-4) {
                if (isPitchExcusedSegPair(a.start, a.end, b.start, b.end, closest.dist, closest.midX, closest.midY, closest.midZ, i, j, pitchPairs)) continue;
                if (gap <= 1e-4) shortClashes++;
                else closeClashes++;
                workBad[i] = 1;
                workBad[j] = 1;
                const histBump = gap <= 1e-4 ? weights.historyStep * 2.0 : weights.historyStep;
                bumpHistoryAroundSegment(grid, a, wireRadiusMm, histBump);
                bumpHistoryAroundSegment(grid, b, wireRadiusMm, histBump);
              }
            }
          }
        }
      }
      return { shortClashes, closeClashes };
    };

    // Route signal nets (shortest span first) before power/ground on round 0 so signals claim
    // clean direct runs on the upper shared plane without unnecessary detours around supply wires.
    const netSpan = (netIdx: number): number => {
      const nPins = netPinsList[netIdx];
      let maxD = 0;
      for (let a = 0; a < nPins.length; a++) {
        for (let b = a + 1; b < nPins.length; b++) {
          const d = dist3Mm(nPins[a].tip, nPins[b].tip);
          if (d > maxD) maxD = d;
        }
      }
      return maxD;
    };
    const netOrder = Array.from({ length: netCount }, (_, idx) => idx).sort((a, b) => {
      const sideRank = (idx: number) => (supplySides[idx] === 0 ? 0 : supplySides[idx] === 1 ? 1 : 2);
      const ka = sideRank(a);
      const kb = sideRank(b);
      if (ka !== kb) return ka - kb;
      return netSpan(a) - netSpan(b);
    });

    const totalOppositeCloseMm = (pathsByNet: readonly V3[][][]): number => {
      if (keepApartGapMm <= 0) return 0;
      const gndSegs: FrameSegment[] = [];
      for (let i = 0; i < netCount; i++) {
        if (supplySides[i] !== -1) continue;
        for (const s of extractSegments(pathsByNet[i], wireRadiusMm)) gndSegs.push(s);
        for (const s of extractSegments(frameRawPathsByNet[i], wireRadiusMm)) gndSegs.push(s);
      }
      if (gndSegs.length === 0) return 0;
      let total = 0;
      for (let i = 0; i < netCount; i++) {
        if (supplySides[i] !== 1) continue;
        const allP = frameRawPathsByNet[i].length > 0 ? [...frameRawPathsByNet[i], ...pathsByNet[i]] : pathsByNet[i];
        total += maxParallelCloseLengthMm(allP, wireRadiusMm, gndSegs, keepApartGapMm);
      }
      return total;
    };

    const runNegotiationPass = (useReuse: boolean): {
      bestPaths: V3[][][] | null;
      bestOpen: Uint8Array;
      bestRank: number;
      timedOut: boolean;
    } => {
      let pressure = 0.3;
      let bestRank = Infinity;
      let bestCloseMm = Infinity;
      let bestPaths: V3[][][] | null = null;
      let bestOpen = new Uint8Array(netCount);
      let roundsSinceImprove = 0;
      let timedOut = false;
      let didKeepApartPolish = false;
      let isPolishNow = false;

      for (let round = 0; round < maxRounds; round++) {
        totalRounds++;
        const allowReuse = useReuse && (input.mode === 'fast' || round < 2);
        for (const netIdx of netOrder) {
          if (netPinsList[netIdx].length < 2) continue;
          if (round === 0 ? workPaths[netIdx].length === 0 : workBad[netIdx] === 1) {
            if (layNet(netIdx, pressure, allowReuse, round, isPolishNow)) {
              timedOut = true;
              break;
            }
          }
        }
        isPolishNow = false;
        if (timedOut) break;

        const { shortClashes, closeClashes } = countClashesAndUpdateHistory();
        const openCount = workOpen.reduce((sum, val) => sum + val, 0);
        const rank = openCount * 100000 + shortClashes * 100 + closeClashes;
        const curCloseMm = rank === 0 && input.mode === 'full' && keepApartGapMm > 0 ? totalOppositeCloseMm(workPaths) : Infinity;
        if (rank < bestRank || (rank === 0 && bestRank === 0 && curCloseMm < bestCloseMm - 0.5)) {
          bestRank = rank;
          bestCloseMm = curCloseMm;
          roundsSinceImprove = 0;
          bestPaths = workPaths.map(paths => paths.map(poly => poly.map(pt => [pt[0], pt[1], pt[2]] as V3)));
          bestOpen = Uint8Array.from(workOpen);
        } else {
          roundsSinceImprove++;
        }
        if (shortClashes === 0 && closeClashes === 0 && openCount === 0) {
          // One bounded keep-apart polish round in full mode so plus-side wires laid before ground-side taps
          // see the full ground geometry and separate cleanly.
          if (
            input.mode === 'full' &&
            keepApartGapMm > 0 &&
            !didKeepApartPolish &&
            (curCloseMm > 11.5 || (curCloseMm > 7.5 && scratch.fullPopsUsed < 120_000)) &&
            scratch.fullPopsUsed < effectiveMaxTotalPops * 0.6 &&
            !safetyExpired
          ) {
            didKeepApartPolish = true;
            isPolishNow = true;
            workBad.fill(0);
            for (let i = 0; i < netCount; i++) {
              if (supplySides[i] === 1) workBad[i] = 1;
            }
            pressure = Math.max(pressure, 2.0);
            continue;
          }
          break;
        }
        if (input.mode === 'fast' ? scratch.fastPopsLeft <= 0 : (scratch.fullPopsUsed >= effectiveMaxTotalPops || safetyExpired)) {
          timedOut = true;
          break;
        }
        // Stop immediately when an unreachable (open) net fails to improve for 2 rounds:
        // raising congestion pressure cannot cure a blocked pin or overlapping body.
        if (openCount > 0 && roundsSinceImprove >= 2) break;
        if (roundsSinceImprove >= (shortClashes <= 2 && openCount === 0 ? 3 : 2) && scratch.fullPopsUsed >= 900_000) break;
        if (roundsSinceImprove >= 1 && scratch.fullPopsUsed >= 1_600_000) break;
        if (maxGridSpanMm >= 240 && scratch.fullPopsUsed >= 1_800_000) break;
        if (roundsSinceImprove > stuckLimit) break;
        pressure = Math.min(pressure * 1.5, 200);
      }
      return { bestPaths, bestOpen, bestRank, timedOut };
    };

    let pass = runNegotiationPass(Boolean(prevByName));
    totalAstarPops += input.mode === 'fast' ? (12_000 - scratch.fastPopsLeft) : scratch.fullPopsUsed;

    // On full-mode release: if warm reuse ended with a clash/open, retry once cleanly without reuse bias
    // so releasing a drag never leaves a fault that a fresh build of the same layout does not have.
    if (input.mode === 'full' && canWarmStart && pass.bestRank > 0 && !safetyExpired) {
      scratch.fullPopsUsed = 0;
      grid.here.fill(0, 0, grid.edgeCount);
      grid.past.fill(0, 0, grid.edgeCount);
      grid.nearRun.fill(0, 0, grid.edgeCount);
      grid.keepApartPlus.fill(0, 0, grid.edgeCount);
      grid.keepApartGround.fill(0, 0, grid.edgeCount);
      keepApartPlusStamped = false;
      keepApartGroundStamped = false;
      grid.bendCountX.fill(0);
      grid.bendCountY.fill(0);
      if (frameSegs.length > 0) occupySegmentsOnGrid(grid, frameSegs, wireRadiusMm, minMetalGapMm, 1, 0, 0);
      if (plusFrameSegs.length > 0) occupySegmentsOnGrid(grid, plusFrameSegs, wireRadiusMm, minMetalGapMm, 1, 0, 0);
      for (let idx = 0; idx < netCount; idx++) {
        workPaths[idx] = [];
        workBad[idx] = 1;
        workOpen[idx] = 0;
      }
      const cleanPass = runNegotiationPass(false);
      totalAstarPops += scratch.fullPopsUsed;
      if (cleanPass.bestRank < pass.bestRank) pass = cleanPass;
    }

    const { bestPaths, bestOpen, bestRank, timedOut } = pass;
    routingClean = bestRank === 0;

    // Time-budget fallback (Requirement 5): in fast drag mode, if a step could not finish cleanly in time,
    // keep the last good wires stretched to the pins so wires never jump to half-routed collisions
    // and the fault checks honestly show any issue. Full mode never substitutes a stale colliding path.
    const timedOutDirty = input.mode === 'fast' && timedOut && bestRank > 0;
    const negotiatedPaths = bestPaths ?? workPaths;
    chosenRawPaths = negotiatedPaths.map((paths, idx) => {
      if (
        (timedOutDirty && !keptOrStretched[idx] && stretchedFallback[idx]) ||
        (input.mode === 'fast' && timedOut && (paths.length === 0 || bestOpen[idx] === 1) && stretchedFallback[idx])
      ) {
        return stretchedFallback[idx]!;
      }
      return paths;
    });
    chosenLaidLen = chosenRawPaths.map((paths, idx) =>
      seedKept && keptOrStretched[idx] ? keptLaidLen[idx] : pathsLengthMm(paths),
    );

    // Stage 7: full-mode release hysteresis — only replace a valid old wire if the new one is >= 15% shorter
    // in (length + 5 mm per bend) or removes a fault.
    if (input.mode === 'full' && canWarmStart) {
      const segsByNet = chosenRawPaths.map((paths, idx) =>
        extractNetMetalSegments(paths, frameRawPathsByNet[idx], netPinsList[idx], wireRadiusMm, input.jointRadiusMm),
      );
      for (let idx = 0; idx < netCount; idx++) {
        const oldPaths = keptOrStretched[idx];
        if (!oldPaths) continue;
        const freshScore = netScoreMm(chosenRawPaths[idx]);
        const oldScore = netScoreMm(oldPaths);
        if (freshScore <= oldScore * FULL_REPLACE_RATIO) continue;

        // Verify keeping oldPaths does not clash (wire or solder joint) or worsen close power runs
        const oldSegs = extractNetMetalSegments(oldPaths, frameRawPathsByNet[idx], netPinsList[idx], wireRadiusMm, input.jointRadiusMm);
        let clashes = false;
        for (let other = 0; other < netCount; other++) {
          if (other === idx) continue;
          if (segmentsClash(oldSegs, segsByNet[other], minMetalGapMm, idx, other, pitchPairs)) {
            clashes = true;
            break;
          }
        }
        if (!clashes && keepApartGapMm > 0 && supplySides[idx] !== 0) {
          const oppSegs: FrameSegment[] = [];
          for (let other = 0; other < netCount; other++) {
            if (supplySides[other] !== -supplySides[idx]) continue;
            for (const s of extractSegments(chosenRawPaths[other], wireRadiusMm)) oppSegs.push(s);
            for (const s of extractSegments(frameRawPathsByNet[other], wireRadiusMm)) oppSegs.push(s);
          }
          if (oppSegs.length > 0) {
            const freshClose = maxParallelCloseLengthMm(chosenRawPaths[idx], wireRadiusMm, oppSegs, keepApartGapMm);
            const oldClose = maxParallelCloseLengthMm(oldPaths, wireRadiusMm, oppSegs, keepApartGapMm);
            if (oldClose > freshClose + 0.5) clashes = true;
          }
        }
        if (!clashes) {
          chosenRawPaths[idx] = oldPaths;
          chosenLaidLen[idx] = keptLaidLen[idx];
          segsByNet[idx] = oldSegs;
        }
      }
    }
    }
  }

  // Stage 7b: buildable-shape cleanup (only when routing succeeded without clashes/opens).
  if (input.mode === 'full' && !safetyExpired && routingClean) {
    const maxCleanChecks = input.placedParts.length >= 25 ? FULL_CLEAN_LARGE_MAX_CHECKS : FULL_CLEAN_MAX_CHECKS;
    const cleanGapMm = minMetalGapMm;
    const segsByNet = chosenRawPaths.map((paths, idx) =>
      extractNetMetalSegments(paths, frameRawPathsByNet[idx], netPinsList[idx], wireRadiusMm, input.jointRadiusMm),
    );
    const frameJointR = Math.max(input.jointRadiusMm, wireRadiusMm);
    const frameOnlySegs = frame.frameNetIndex >= 0
      ? [...extractSegments(frame.rawPaths, wireRadiusMm), ...frame.joints.map(j => ({ start: j, end: j, radiusMm: frameJointR }))]
      : [];
    const plusFrameOnlySegs = plusFrameIdx >= 0
      ? [...extractSegments(frame.plusFrame!.rawPaths, wireRadiusMm), ...frame.plusFrame!.joints.map(j => ({ start: j, end: j, radiusMm: frameJointR }))]
      : [];
    const initialCloseByNet: number[] = Array.from({ length: netCount }, (_, idx) => {
      if (keepApartGapMm <= 0 || supplySides[idx] === 0) return 0;
      const oppSegs: FrameSegment[] = [];
      for (let other = 0; other < netCount; other++) {
        if (supplySides[other] !== -supplySides[idx]) continue;
        for (const s of extractSegments(chosenRawPaths[other], wireRadiusMm)) oppSegs.push(s);
        for (const s of extractSegments(frameRawPathsByNet[other], wireRadiusMm)) oppSegs.push(s);
      }
      return oppSegs.length > 0 ? maxParallelCloseLengthMm(chosenRawPaths[idx], wireRadiusMm, oppSegs, keepApartGapMm) : 0;
    });
    const groundSupportSegments: FrameSegment[] = input.spec.kinetic
      ? input.supports
          .filter(sup => sup.material === 'gnd')
          .flatMap(sup => extractSegments(sup.paths, sup.dia * 0.5))
      : [];
    const redBlackProximityFor = (overrideIdx?: number, overridePaths?: V3[][]) => {
      const redPaths: V3[][] = [];
      const blackSegments: FrameSegment[] = [...groundSupportSegments];
      for (let idx = 0; idx < netCount; idx++) {
        const paths = idx === overrideIdx && overridePaths ? overridePaths : chosenRawPaths[idx];
        const kind = input.usableNets[idx].kind;
        if (kind === 'pwr' || supplySides[idx] > 0) {
          for (const poly of paths) redPaths.push(poly);
          for (const poly of frameRawPathsByNet[idx]) redPaths.push(poly);
        } else if (kind === 'gnd') {
          for (const seg of extractSegments(paths, wireRadiusMm)) blackSegments.push(seg);
          for (const seg of extractSegments(frameRawPathsByNet[idx], wireRadiusMm)) blackSegments.push(seg);
        }
      }
      return measureRedBlackProximity(redPaths, blackSegments, wireRadiusMm);
    };
    const baselineRedBlack = input.spec.kinetic ? redBlackProximityFor() : null;
    const cleanRes = cleanBuildablePaths({
      chosenRawPaths,
      netPinsList,
      frame,
      wireDiaMm,
      maxChecks: maxCleanChecks,
      safetyDeadlineMs,
      isKinetic: Boolean(input.spec.kinetic),
      isCandidateClear: (netIdx, candidatePaths) => {
        if (!validateNetPaths(
          candidatePaths, netIdx, netPinsList[netIdx], pins, obstacleObbs, supportSegments,
          frameRawPathsByNet[netIdx], wireRadiusMm, cleanGapMm, pitchPairs, BODY_WALL_CLEAR_MM, 0.02,
        )) return false;
        const candSegs = extractNetMetalSegments(
          candidatePaths, frameRawPathsByNet[netIdx], netPinsList[netIdx], wireRadiusMm, input.jointRadiusMm,
        );
        if (netIdx !== frame.frameNetIndex && frameOnlySegs.length > 0) {
          if (segmentsClash(candSegs, frameOnlySegs, cleanGapMm, netIdx, frame.frameNetIndex, pitchPairs)) {
            return false;
          }
        }
        if (plusFrameIdx >= 0 && netIdx !== plusFrameIdx && plusFrameOnlySegs.length > 0) {
          if (segmentsClash(candSegs, plusFrameOnlySegs, cleanGapMm, netIdx, plusFrameIdx, pitchPairs)) {
            return false;
          }
        }
        for (let other = 0; other < netCount; other++) {
          if (other === netIdx) continue;
          if (segmentsClash(candSegs, segsByNet[other], cleanGapMm, netIdx, other, pitchPairs)) {
            return false;
          }
        }
        if (keepApartGapMm > 0 && supplySides[netIdx] !== 0) {
          const oppSegs: FrameSegment[] = [];
          for (let other = 0; other < netCount; other++) {
            if (supplySides[other] !== -supplySides[netIdx]) continue;
            for (const s of extractSegments(chosenRawPaths[other], wireRadiusMm)) oppSegs.push(s);
            for (const s of extractSegments(frameRawPathsByNet[other], wireRadiusMm)) oppSegs.push(s);
          }
          if (oppSegs.length > 0) {
            const candClose = maxParallelCloseLengthMm(candidatePaths, wireRadiusMm, oppSegs, keepApartGapMm);
            // Earlier nets' cleanup has already changed the opposite wires, so measure against the net as it stands now too.
            const currentClose = maxParallelCloseLengthMm(chosenRawPaths[netIdx], wireRadiusMm, oppSegs, keepApartGapMm);
            const maxAllowedClose = input.spec.kinetic
              ? Math.max(Math.max(initialCloseByNet[netIdx], currentClose) + KEEP_APART_SLACK_MM, 4.5)
              : Math.max(initialCloseByNet[netIdx], currentClose) + KEEP_APART_SLACK_MM;
            if (candClose > maxAllowedClose) return false;
          }
        }
        if (
          baselineRedBlack &&
          (input.usableNets[netIdx].kind === 'pwr' || input.usableNets[netIdx].kind === 'gnd' || supplySides[netIdx] > 0)
        ) {
          const candProximity = redBlackProximityFor(netIdx, candidatePaths);
          const minGapFloor = Math.min(baselineRedBlack.minGapMm - 0.02, 3.5);
          if (candProximity.minGapMm < minGapFloor) return false;
          if (candProximity.close3Mm > baselineRedBlack.close3Mm + 0.25) return false;
          if (candProximity.close5Mm > baselineRedBlack.close5Mm + 0.25) return false;
        }
        return true;
      },
      onAccept: (netIdx, acceptedPaths) => {
        segsByNet[netIdx] = extractNetMetalSegments(
          acceptedPaths, frameRawPathsByNet[netIdx], netPinsList[netIdx], wireRadiusMm, input.jointRadiusMm,
        );
      },
    });
    totalCleanChecks += cleanRes.checksUsed;
    if (cleanRes.safetyExpired) safetyExpired = true;
  }

  // Stage 8: clearance-aware circular arc rounding of all routed paths
  const rawBoxes: Box6[] = chosenRawPaths.map(paths => boxOfPaths(paths));
  const changedRoundBoxes: Box6[] = [];
  const canReuseRounded = input.mode === 'fast' && canWarmStart && canUseMovedDiff && supportsSame && prevByName !== null;
  if (canReuseRounded) {
    for (let i = 0; i < movedOldAndNewBoxes.length; i++) changedRoundBoxes.push(movedOldAndNewBoxes[i]);
    const polyKey = (poly: V3[]): string => {
      let s = `${poly.length}`;
      for (let k = 0; k < poly.length; k++) s += `|${poly[k][0]},${poly[k][1]},${poly[k][2]}`;
      return s;
    };
    const pushPolySegBoxes = (poly: readonly V3[]): void => {
      for (let k = 0; k < poly.length - 1; k++) {
        const a = poly[k], b = poly[k + 1];
        changedRoundBoxes.push([
          a[0] < b[0] ? a[0] : b[0], a[0] > b[0] ? a[0] : b[0],
          a[1] < b[1] ? a[1] : b[1], a[1] > b[1] ? a[1] : b[1],
          a[2] < b[2] ? a[2] : b[2], a[2] > b[2] ? a[2] : b[2],
        ]);
      }
    };
    const pushDiffPolyBoxes = (prevPolys: readonly V3[][] | undefined, curPolys: readonly V3[][] | undefined): void => {
      const a = prevPolys ?? [];
      const b = curPolys ?? [];
      if (a.length === 0 && b.length === 0) return;
      const prevKeys = new Set(a.map(polyKey));
      const curKeys = new Set<string>();
      for (let pi = 0; pi < b.length; pi++) {
        const k = polyKey(b[pi]);
        curKeys.add(k);
        if (!prevKeys.has(k)) pushPolySegBoxes(b[pi]);
      }
      for (let pi = 0; pi < a.length; pi++) {
        const k = polyKey(a[pi]);
        if (!curKeys.has(k)) pushPolySegBoxes(a[pi]);
      }
    };
    if (!reusedFrame) {
      if (prevFast?.cachedFrame) {
        pushDiffPolyBoxes(prevFast.cachedFrame.rawPaths, frame.rawPaths);
        pushDiffPolyBoxes(prevFast.cachedFrame.plusFrame?.rawPaths, frame.plusFrame?.rawPaths);
      } else {
        if (frame.rawPaths.length > 0) changedRoundBoxes.push(boxOfPaths(frame.rawPaths));
        if (frame.plusFrame && frame.plusFrame.rawPaths.length > 0) changedRoundBoxes.push(boxOfPaths(frame.plusFrame.rawPaths));
      }
    }
    for (let netIdx = 0; netIdx < netCount; netIdx++) {
      if (!isUnchangedNet[netIdx]) {
        const curPolys = chosenRawPaths[netIdx];
        const pn = prevByName!.get(input.usableNets[netIdx].name);
        if (!pn || pn.rawPaths.length === 0) {
          if (curPolys.length > 0) changedRoundBoxes.push(rawBoxes[netIdx]);
          continue;
        }
        pushDiffPolyBoxes(pn.rawPaths, curPolys);
      }
    }
  }
  const roundReusePad = styleSpec.bendRadiusMm + wireRadiusMm + minMetalGapMm + 1.0;
  const needRoundNet: boolean[] = Array.from({ length: netCount }, (_, netIdx) => {
    if (!canReuseRounded || !isUnchangedNet[netIdx]) return true;
    const pfn = prevFast?.netsByName.get(input.usableNets[netIdx].name);
    if (!pfn?.roundedRouted || !pfn.roundedJoints || !pfn.roundedBox) return true;
    for (let bi = 0; bi < changedRoundBoxes.length; bi++) {
      if (box6Overlaps(pfn.roundedBox, changedRoundBoxes[bi], roundReusePad)) return true;
    }
    return false;
  });
  const anyNeedRound = needRoundNet.some(Boolean);
  const roundCtx = anyNeedRound
    ? buildRoundContext(
        obstacleObbs, pins, netPinsList, supportSegments, chosenRawPaths, frame, pitchPairs, wireRadiusMm, input.jointRadiusMm, minMetalGapMm,
      )
    : null;
  const outNets: TogetherNetResult[] = [];
  const rawPathsByName = new Map<string, V3[][]>();
  const cachedNets: CachedNetState[] = [];
  const nextFastNetsByName = new Map<string, FastNetCache>();

  for (let netIdx = 0; netIdx < netCount; netIdx++) {
    const net = input.usableNets[netIdx];
    const rawPaths = chosenRawPaths[netIdx];
    const isFrameNet = netIdx === frame.frameNetIndex;
    const isPlusFrameNet = netIdx === plusFrameIdx;
    let roundedRouted: V3[][];
    let joints: V3[];
    let roundedBox: Box6;
    if (!needRoundNet[netIdx]) {
      const pfn = prevFast!.netsByName.get(net.name)!;
      roundedRouted = pfn.roundedRouted!;
      joints = pfn.roundedJoints!;
      roundedBox = pfn.roundedBox!;
    } else {
      totalNetsRounded++;
      roundedRouted = roundSingleNetPaths(
        rawPaths,
        netIdx,
        styleSpec.bendRadiusMm,
        roundCtx!,
        isFrameNet ? frame.connectSegments : isPlusFrameNet ? frame.plusFrame!.connectSegments : [],
      );
      joints = findNetJoints(
        roundedRouted,
        isFrameNet ? frame.connectSegments : isPlusFrameNet ? frame.plusFrame!.connectSegments : [],
        isFrameNet ? frame.joints : isPlusFrameNet ? frame.plusFrame!.joints : [],
      );
      roundedBox = boxOfPaths(roundedRouted);
    }
    const finalPaths = isFrameNet
      ? [...frame.finalPaths, ...roundedRouted]
      : isPlusFrameNet
        ? [...frame.plusFrame!.finalPaths, ...roundedRouted]
        : roundedRouted;

    const rawWithFrame = isFrameNet
      ? [...frame.rawPaths, ...rawPaths]
      : isPlusFrameNet
        ? [...frame.plusFrame!.rawPaths, ...rawPaths]
        : rawPaths;
    rawPathsByName.set(net.name, rawWithFrame);

    outNets.push({
      name: net.name,
      kind: net.kind,
      dia: wireDiaMm,
      paths: finalPaths,
      rawPaths,
      joints,
    });

    const curPins = netPinsList[netIdx];
    cachedNets.push({
      name: net.name,
      pinKeys: curPins.map(pin => pin.key),
      tips: curPins.map(pin => [pin.tip[0], pin.tip[1], pin.tip[2]]),
      entries: curPins.map(pin => [pin.entry[0], pin.entry[1], pin.entry[2]]),
      rawPaths,
      laidLengthMm: chosenLaidLen[netIdx],
      hadFault: false,
    });
    nextFastNetsByName.set(net.name, {
      rawBox: rawBoxes[netIdx],
      validatedClear: routingClean || isUnchangedNet[netIdx],
      roundedRouted,
      roundedJoints: joints,
      roundedBox,
    });
  }

  // Stage 9: strengthen weak controls (10 N) and other parts (2 N) on the final rounded geometry (full mode only).
  // Always reserve a fixed work budget so larger circuits get deterministic bracing on every machine.
  if (input.mode === 'full' && !input.skipStrengthen && frame.frameNetIndex >= 0 && !safetyExpired && (routingClean || input.placedParts.length < 25)) {
    const maxStrengthEvals = input.placedParts.length >= 30
      ? FULL_STRENGTH_LARGE_MAX_EVALS
      : FULL_STRENGTH_MAX_EVALS;
    const strRes = strengthenWeakParts(
      input, frame, outNets, rawPathsByName, cachedNets, roundCtx!, styleSpec.bendRadiusMm,
      obstacleObbs, pins, netPinsList, supportSegments, pitchPairs,
      wireRadiusMm, minMetalGapMm, maxStrengthEvals, safetyDeadlineMs,
      supplySides, keepApartGapMm,
    );
    totalStrengthEvals += strRes.evalsUsed;
    if (strRes.safetyExpired) safetyExpired = true;
    const gndCached = cachedNets[frame.frameNetIndex];
    const gndFast = gndCached ? nextFastNetsByName.get(gndCached.name) : undefined;
    if (gndCached && gndFast) {
      gndFast.rawBox = boxOfPaths(gndCached.rawPaths);
      gndFast.roundedRouted = undefined;
      gndFast.roundedJoints = undefined;
      gndFast.roundedBox = undefined;
    }
  }

  const heights: Record<string, number> = {};
  for (const net of outNets) {
    if (net.kind === 'signal') heights[net.name] = frame.planesMm[0];
  }

  const state: TogetherState = {
    style: input.style,
    frameParams: frame.params,
    frameConnect: frame.connectSegments,
    frameNetIndex: frame.frameNetIndex,
    plusFrameConnect: frame.plusFrame?.connectSegments ?? [],
    plusFrameNetIndex: plusFrameIdx,
    obbs: obbs.map(obb => ({
      id: obb.id,
      pos: [obb.pos[0], obb.pos[1], obb.pos[2]],
      rot: [obb.rot[0], obb.rot[1], obb.rot[2]],
      worldBody: [...obb.worldBody] as Box6,
    })),
    nets: cachedNets,
    rawPathsByName,
  };
  FAST_ROUTE_CACHE.set(state, {
    cachedFrame: frame,
    supportSig,
    cleanPairwise: routingClean,
    pinLegBoxesByPart,
    netsByName: nextFastNetsByName,
  });

  return {
    nets: outNets,
    heights,
    state,
    ...(safetyExpired || slowClockSeen ? { timedOut: true } : {}),
    work: {
      astarPops: totalAstarPops,
      rounds: totalRounds,
      cleanChecks: totalCleanChecks,
      strengthEvals: totalStrengthEvals,
    },
    counts: {
      keepApartEdgeChecks: activeKeepApartChecks,
      netsRouted: totalNetsRouted,
      netsRounded: totalNetsRounded,
    },
  };
}
