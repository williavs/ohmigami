// One wire between two ends: its bends, its cut length, and the way back from the bend list to the shape.
import { dot, len, sub } from '../checks/beams.ts';
import type { V3 } from '../types.ts';
import { cross, distanceBetween, plus, times, turnAround, unit } from './vector.ts';

/** One wire diameter is a common lower limit for half-hard brass; not yet tried on a bench. */
export const INSIDE_BEND_RADIUS_MM = 1.0;
/** Less than this is no bend at all. */
export const STRAIGHT_WITHIN_DEGREES = 0.05;
/** Bends whose planes differ by less than this lie flat on paper together. */
const FLAT_WITHIN_DEGREES = 0.05;
const DEGREES_PER_RADIAN = 180 / Math.PI;

/** `distance`: along the cut wire from end A to the middle of the bend. `turn`: seen from above the drawing, going from A to B.
 *  `twist`: how far the plane of this bend is turned against the plane before it, right-handed around the wire going from A to B. */
export type Bend = { distance: number; angle: number; turn: 'left' | 'right'; twist: number };
/** Where end A sits in the sculpture, which way the wire leaves it, and which way the first drawing faces. */
export type Pose = { start: V3; direction: V3; normal: V3 };
/** A run of bends that lies flat on paper. Neighbouring sections share one straight stretch. */
export type Section = { corners: V3[]; normal: V3; firstBend: number };
export type Shape = { corners: V3[]; pose: Pose; bends: Bend[]; sections: Section[]; cutLength: number; radius: number };

export const centrelineRadius = (diameter: number) => INSIDE_BEND_RADIUS_MM + diameter / 2;
const arcLength = (angle: number, radius: number) => radius * angle / DEGREES_PER_RADIAN;
/** From the sharp corner back to where the bend starts. */
export const tangentLength = (angle: number, radius: number) => radius * Math.tan(angle / DEGREES_PER_RADIAN / 2);
/** How far the rounded wire passes inside the sharp corner. */
export const cornerOffset = (angle: number, radius: number) => radius * (1 / Math.cos(angle / DEGREES_PER_RADIAN / 2) - 1);

/** Degrees between the way in and the way out: 0 is straight on. */
export function turnAngle(before: V3, corner: V3, after: V3): number {
  const inward = unit(sub(corner, before)), outward = unit(sub(after, corner));
  return Math.atan2(len(cross(inward, outward)), dot(inward, outward)) * DEGREES_PER_RADIAN;
}

const segmentLengths = (corners: V3[]) => corners.slice(1).map((corner, index) => distanceBetween(corners[index], corner));
export const polylineLength = (corners: V3[]) => segmentLengths(corners).reduce((sum, length) => sum + length, 0);

/** Cut length = sum of the sharp-cornered lengths - for each bend (2 R tan(angle / 2) - R angle), angle in radians.
 *  R is the radius of the centreline: inside radius + half the diameter. Two tangents are replaced by one shorter arc.
 *  The middle of the wire is taken as keeping its length; in so tight a bend the real wire may differ by about 0.1 mm. */
function cutLengthOf(corners: V3[], angles: number[], radius: number): number {
  return angles.reduce((length, angle) => length - (2 * tangentLength(angle, radius) - arcLength(angle, radius)), polylineLength(corners));
}

function bendDistances(corners: V3[], angles: number[], radius: number): number[] {
  const lengths = segmentLengths(corners);
  let endOfLastBend = 0, lastTangent = 0;
  return angles.map((angle, index) => {
    const tangent = tangentLength(angle, radius), arc = arcLength(angle, radius);
    const startOfBend = endOfLastBend + lengths[index] - lastTangent - tangent;
    endOfLastBend = startOfBend + arc; lastTangent = tangent;
    return startOfBend + arc / 2;
  });
}

/** Horizontal wires are drawn as seen from above, so they match the layout sheet. */
const facingUp = (normal: V3): V3 => (normal[2] < -0.999 ? times(normal, -1) : normal);
function normalOfStraight(direction: V3): V3 {
  const sideways: V3 = Math.abs(direction[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
  return unit(sub(sideways, times(direction, dot(sideways, direction))));
}

function planesOf(corners: V3[]): { normals: V3[]; turns: Bend['turn'][]; twists: number[] } {
  const directions = corners.slice(1).map((corner, index) => unit(sub(corner, corners[index])));
  const normals: V3[] = [], turns: Bend['turn'][] = [], twists: number[] = [];
  for (let index = 1; index < directions.length; index++) {
    const along = directions[index - 1], axis = unit(cross(along, directions[index]));
    let normal = normals.at(-1) ?? facingUp(axis), twist = 0;
    const between = Math.atan2(dot(cross(normal, axis), along), dot(normal, axis)) * DEGREES_PER_RADIAN;
    const smallest = between > 90 ? between - 180 : between <= -90 ? between + 180 : between;      // a drawing may be read from either side
    if (normals.length && Math.abs(smallest) > FLAT_WITHIN_DEGREES) { twist = smallest; normal = turnAround(normal, along, twist); }
    normals.push(normal); twists.push(twist); turns.push(dot(normal, axis) > 0 ? 'left' : 'right');
  }
  return { normals, turns, twists };
}

function flatSections(corners: V3[], normals: V3[], twists: number[], normalIfStraight: V3): Section[] {
  if (!normals.length) return [{ corners, normal: normalIfStraight, firstBend: 0 }];
  const starts = twists.flatMap((twist, index) => (index === 0 || twist !== 0 ? [index] : []));
  return starts.map((start, index) => ({ corners: corners.slice(start, (starts[index + 1] ?? normals.length) + 2), normal: normals[start], firstBend: start }));
}

/** `corners`: end A, every real corner, end B. Optional `insideRadius` overrides the 1.0 mm brass radius (e.g. thin tinned-copper part legs). */
export function shapeOf(corners: V3[], diameter: number, insideRadius = INSIDE_BEND_RADIUS_MM): Shape {
  const radius = insideRadius + diameter / 2, direction = unit(sub(corners[1], corners[0]));
  const angles = corners.slice(1, -1).map((corner, index) => turnAngle(corners[index], corner, corners[index + 2]));
  const { normals, turns, twists } = planesOf(corners), distances = bendDistances(corners, angles, radius);
  const normal = normals[0] ?? normalOfStraight(direction);
  return {
    corners, radius, pose: { start: corners[0], direction, normal },
    bends: angles.map((angle, index) => ({ distance: distances[index], angle, turn: turns[index], twist: twists[index] })),
    sections: flatSections(corners, normals, twists, normal), cutLength: cutLengthOf(corners, angles, radius),
  };
}

/** Bends a straight wire again from the list alone and says where the point at `distance` from end A lands. */
export function pointOnWire({ pose, bends, radius }: Pick<Shape, 'pose' | 'bends' | 'radius'>, distance: number): V3 {
  let { start: point, direction, normal } = pose, travelled = 0;
  for (const bend of bends) {
    const arc = arcLength(bend.angle, radius), startOfBend = bend.distance - arc / 2;
    if (distance <= startOfBend) break;
    point = plus(point, times(direction, startOfBend - travelled));
    normal = turnAround(normal, direction, bend.twist);
    const sign = bend.turn === 'left' ? 1 : -1, share = Math.min(1, (distance - startOfBend) / arc);
    const toCentre = times(cross(normal, direction), sign * radius), centre = plus(point, toCentre);
    point = plus(centre, turnAround(times(toCentre, -1), normal, sign * bend.angle * share));
    direction = turnAround(direction, normal, sign * bend.angle * share);
    travelled = startOfBend + arc * share;
    if (share < 1) return point;
  }
  return plus(point, times(direction, distance - travelled));
}

/** Where a spot on the sharp-cornered line ends up along the cut wire. A spot inside a bend gets the nearest place on the arc. */
export function distanceAlongWire(shape: Shape, segment: number, fromCorner: number): number {
  const { corners, bends, radius, cutLength } = shape, before = bends[segment - 1], after = bends[segment];
  const beforeLimit = before ? before.distance : 0, afterLimit = after ? after.distance : cutLength;
  const startOfStraight = before ? before.distance + arcLength(before.angle, radius) / 2 - tangentLength(before.angle, radius) : 0;
  const length = distanceBetween(corners[segment], corners[segment + 1]);
  if (before && fromCorner < tangentLength(before.angle, radius) / 2) return beforeLimit;
  if (after && length - fromCorner < tangentLength(after.angle, radius) / 2) return afterLimit;
  return Math.min(afterLimit, Math.max(beforeLimit, startOfStraight + fromCorner));
}
