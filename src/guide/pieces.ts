// The sculpture as physical brass wire pieces and bent part legs: what to cut, where to bend, what each joint connects.
import { rotPt } from '../engine/math.ts';
import { effectivePartMeta } from '../shelf/headers.ts';
import type { Built, Net, Parts, Spec, V3 } from '../types.ts';
import { distanceAlongWire, polylineLength, shapeOf, type Shape } from './bends.ts';
import { decomposeNetByBuildRules, netPinInfos, type DirectJoin, type LegConnection } from './build-rules.ts';
import { distanceBetween, plus } from './vector.ts';
import { cornersOf, SAME_SPOT_MM, wireRuns, type Run } from './wire-graph.ts';
import { wireColour, type WireColour } from '../wire-colour.ts';

/** Default brass wire diameter (mm), and the engine's own lower limit. */
const WIRE_DIAMETER_MM = 1.0;
/** Wires that miss each other by this little would need solder only (flagged as a violation by build rules). */
const SOLDER_FILLS_MM = 0.25;
export const SUPPORT = 'support';

export type PinName = { part: string; pin: string };
/** One soldered spot, or a loose end. `distance`: along the cut wire from end A. */
export type Joint = { distance: number; point: V3; end?: 'A' | 'B'; pins: PinName[]; pieces: number[]; legs: PinName[]; foot: boolean };
export type Piece = Shape & {
  number: number;
  net: string;
  kind: Net['kind'] | typeof SUPPORT;
  colour: WireColour;
  diameter: number;
  insulated?: boolean;
  centrelineLength: number;                 // sharp-cornered, before the bend correction
  joints: Joint[];
  flat: boolean;                            // false: it cannot be bent lying on paper in one go
  closed: boolean;                          // a ring: its two ends meet
  solderOnly: boolean;                      // so short that only solder would bridge it (forbidden by build rules)
};

export type PhysicalBuild = {
  pieces: Piece[];
  legConnections: LegConnection[];
  directJoins: DirectJoin[];
};


export const wireDiameter = (spec: Spec) => Math.max(WIRE_DIAMETER_MM, spec.defaults?.wire_dia_mm ?? WIRE_DIAMETER_MM);
/** One gauge for everything, but never thicker than the wire the fault check looked at. */
const pieceDiameter = (spec: Spec, checked: number) => Math.min(wireDiameter(spec), checked);

/** The solder point of a pin in the sculpture. */
export function pinPoint(built: Built, parts: Parts, { part, pin }: PinName, spec?: Spec): V3 | undefined {
  const placed = built.parts.find(({ id }) => id === part);
  const specPart = spec?.parts.find(({ id }) => id === part);
  const meta = placed ? (specPart ? effectivePartMeta(specPart, parts) : parts[placed.type]) : undefined;
  const known = meta?.pins;
  if (!placed || !known) return undefined;
  const found = known.find(([name]) => name === pin) ?? (placed.type === 'power' ? known[/gnd|vss|0v/i.test(pin) ? 1 : 0] : undefined);
  return found && plus(rotPt(placed.rot, found[1]), placed.pos);
}

/**
 * The table the piece stands on: the lowest support post or part foot below every body. Wires that sag
 * past the table are not the table. A moving sculpture has no supports, so its ground wires lie on it.
 */
export const tableHeight = (built: Built) => {
  const standing = [
    ...built.parts.map(({ box }) => box[4]),
    ...built.supports.flatMap(({ paths }) => paths.flat().map(point => point[2])),
  ];
  const ground = built.nets.filter(net => net.kind === 'gnd').flatMap(({ paths }) => paths.flat().map(point => point[2]));
  if (built.supports.length > 0) return Math.min(...standing);
  return Math.min(...standing, ...ground, ...built.nets.flatMap(({ paths }) => paths.flat().map(point => point[2])));
};

function buildPiecesForNet(
  spec: Spec,
  built: Built,
  parts: Parts,
  net: Net,
  firstNumber: number,
  tableZ: number,
): { pieces: Piece[]; legConnections: LegConnection[]; directJoins: DirectJoin[] } {
  const diameter = pieceDiameter(spec, net.dia);
  const paths = net.rawPaths ?? net.paths;
  const pinInfos = netPinInfos(spec, built, parts, net.name, (b, p, ref) => pinPoint(b, p, ref, spec));
  const flexible = Boolean(net.insulated);
  const { points, brassRuns, legConnections, directJoins } = decomposeNetByBuildRules(
    net.name, net.kind, paths, pinInfos, diameter, tableZ, flexible,
  );

  // Pins already owned by their own bent leg are not claimed a second time by a brass piece.
  const legOwnedPinKeys = new Set(legConnections.map(leg => `${leg.part}\0${leg.pin}`));
  // Pins reached directly by another part's own leg when no brass piece touches them are also tracked so every pin joins once.
  const claimedPins = new Set<string>(legOwnedPinKeys);
  for (const leg of legConnections) {
    // Only claim reached pins that are not touched by any brass piece in this net.
    const kept: PinName[] = [];
    for (const rp of leg.reachesPins) {
      const key = `${rp.part}\0${rp.pin}`;
      if (claimedPins.has(key)) continue;
      const pt = pinPoint(built, parts, rp, spec);
      const touchesBrass = pt && brassRuns.some(run => run.some(v => distanceBetween(points[v], pt) < SAME_SPOT_MM));
      if (!touchesBrass) {
        claimedPins.add(key);
        kept.push(rp);
      }
    }
    leg.reachesPins = kept;
  }

  const piecesAt = (pointIdx: number, self: number) =>
    brassRuns.flatMap((run, index) => (index !== self && run.includes(pointIdx) ? [firstNumber + index] : []));

  const pieces: Piece[] = brassRuns.map((run: Run, index: number): Piece => {
    const cornerIndices = cornersOf(points, run);
    const runCorners = cornerIndices.map(c => points[run[c]]);
    let insideR: number | undefined;
    if (flexible) {
      let minSeg = Infinity;
      for (let i = 1; i < runCorners.length; i++) minSeg = Math.min(minSeg, distanceBetween(runCorners[i - 1], runCorners[i]));
      const maxClR = Number.isFinite(minSeg) ? Math.max(0.02, minSeg * 0.4) : 0.25;
      insideR = Math.min(0.25, maxClR) - diameter * 0.5;
    }
    const shape = shapeOf(runCorners, diameter, insideR);
    const last = run.length - 1;
    const pieceNum = firstNumber + index;

    for (const dj of directJoins) {
      const touchesPiece = dj.corners.some(dc => run.some(v => distanceBetween(points[v], dc) < SAME_SPOT_MM));
      if (touchesPiece && !dj.reachesPieces.includes(pieceNum)) dj.reachesPieces.push(pieceNum);
    }

    const joints: Joint[] = run.flatMap((pointIdx, position): Joint[] => {
      const pt = points[pointIdx];
      // Assign each unclaimed pin at this vertex to THIS first brass piece that reaches it (exact once-per-pin rule).
      const pinsHere: PinName[] = [];
      for (const info of pinInfos) {
        const key = `${info.part}\0${info.pin}`;
        if (claimedPins.has(key)) continue;
        if (distanceBetween(info.point, pt) < SAME_SPOT_MM) {
          claimedPins.add(key);
          pinsHere.push({ part: info.part, pin: info.pin });
        }
      }
      const legsHere: PinName[] = [];
      for (const leg of legConnections) {
        const legEnd = leg.corners[leg.corners.length - 1];
        if (distanceBetween(legEnd, pt) < SAME_SPOT_MM) {
          legsHere.push({ part: leg.part, pin: leg.pin });
          if (!leg.reachesPieces.includes(pieceNum)) leg.reachesPieces.push(pieceNum);
        }
      }
      const otherPieces = piecesAt(pointIdx, index);
      const end = position === 0 ? ('A' as const) : position === last ? ('B' as const) : undefined;
      if (!end && !pinsHere.length && !otherPieces.length && !legsHere.length) return [];
      const segment = Math.min(cornerIndices.findLastIndex(c => c <= position), cornerIndices.length - 2);
      const distance = distanceAlongWire(shape, segment, distanceBetween(shape.corners[segment], pt));
      return [{
        distance,
        point: pt,
        end,
        pins: pinsHere,
        pieces: otherPieces,
        legs: legsHere,
        foot: !!end && pt[2] <= tableZ + SAME_SPOT_MM,
      }];
    });

    const centrelineLength = polylineLength(shape.corners);
    return {
      ...shape,
      number: pieceNum,
      net: net.name,
      kind: net.kind,
      colour: wireColour(net),
      diameter,
      ...(net.insulated ? { insulated: true } : {}),
      joints,
      centrelineLength,
      flat: shape.sections.length === 1,
      closed: run[0] === run[last],
      solderOnly: centrelineLength < diameter + SOLDER_FILLS_MM,
    };
  });

  return { pieces, legConnections, directJoins };
}

function buildPiecesForSupport(
  spec: Spec,
  support: Built['supports'][number],
  firstNumber: number,
  tableZ: number,
): Piece[] {
  const diameter = pieceDiameter(spec, support.dia);
  const { points, runs } = wireRuns(support.paths, diameter);
  const piecesAt = (pointIdx: number, self: number) =>
    runs.flatMap((run, index) => (index !== self && run.includes(pointIdx) ? [firstNumber + index] : []));

  return runs.map((run, index): Piece => {
    const cornerIndices = cornersOf(points, run);
    const shape = shapeOf(cornerIndices.map(c => points[run[c]]), diameter);
    const last = run.length - 1;
    const joints: Joint[] = run.flatMap((pointIdx, position): Joint[] => {
      const pt = points[pointIdx];
      const otherPieces = piecesAt(pointIdx, index);
      const end = position === 0 ? ('A' as const) : position === last ? ('B' as const) : undefined;
      if (!end && !otherPieces.length) return [];
      const segment = Math.min(cornerIndices.findLastIndex(c => c <= position), cornerIndices.length - 2);
      const distance = distanceAlongWire(shape, segment, distanceBetween(shape.corners[segment], pt));
      return [{
        distance,
        point: pt,
        end,
        pins: [],
        pieces: otherPieces,
        legs: [],
        foot: !!end && pt[2] <= tableZ + SAME_SPOT_MM,
      }];
    });
    const centrelineLength = polylineLength(shape.corners);
    return {
      ...shape,
      number: firstNumber + index,
      net: SUPPORT,
      kind: SUPPORT,
      colour: 'brass',
      diameter,
      joints,
      centrelineLength,
      flat: shape.sections.length === 1,
      closed: run[0] === run[last],
      solderOnly: centrelineLength < diameter + SOLDER_FILLS_MM,
    };
  });
}

/** Decomposes the built sculpture into cut brass wire pieces, bendable part-leg connections, and sub-8 mm direct joins. */
export function physicalBuild(spec: Spec, built: Built, parts: Parts): PhysicalBuild {
  const tableZ = tableHeight(built);
  const pieces: Piece[] = [];
  const legConnections: LegConnection[] = [];
  const directJoins: DirectJoin[] = [];

  for (const net of built.nets) {
    const res = buildPiecesForNet(spec, built, parts, net, pieces.length + 1, tableZ);
    pieces.push(...res.pieces);
    legConnections.push(...res.legConnections);
    directJoins.push(...res.directJoins);
  }
  for (const support of built.supports) {
    pieces.push(...buildPiecesForSupport(spec, support, pieces.length + 1, tableZ));
  }
  return { pieces, legConnections, directJoins };
}

export function physicalPieces(spec: Spec, built: Built, parts: Parts): Piece[] {
  return physicalBuild(spec, built, parts).pieces;
}

/** Pins of the circuit that no brass piece, bent part leg, or direct solder join reaches. */
export function pinsWithoutWire(
  spec: Spec,
  pieces: Piece[],
  legConnections: LegConnection[] = [],
  directJoins: DirectJoin[] = [],
): PinName[] {
  const reached = new Set<string>();
  for (const piece of pieces) {
    for (const joint of piece.joints) {
      for (const { part, pin } of joint.pins) reached.add(`${piece.net}\0${part}\0${pin}`);
    }
  }
  for (const leg of legConnections) {
    reached.add(`${leg.net}\0${leg.part}\0${leg.pin}`);
    for (const { part, pin } of leg.reachesPins) reached.add(`${leg.net}\0${part}\0${pin}`);
  }
  for (const dj of directJoins) {
    for (const { part, pin } of dj.pins) reached.add(`${dj.net}\0${part}\0${pin}`);
  }
  return spec.nets.flatMap(net =>
    net.pins
      .filter(([part, pin]) => !reached.has(`${net.name}\0${part}\0${pin}`))
      .map(([part, pin]) => ({ part, pin })),
  );
}
