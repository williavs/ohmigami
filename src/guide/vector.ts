// The few vector steps the guide needs on top of src/checks/beams.ts.
import type { V3 } from '../types.ts';

const RADIANS_PER_DEGREE = Math.PI / 180;

export const plus = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const times = (a: V3, factor: number): V3 => [a[0] * factor, a[1] * factor, a[2] * factor];
export const unit = (a: V3): V3 => times(a, 1 / Math.hypot(...a));
export const distanceBetween = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Right-hand turn of a vector around a unit axis it stands square to. */
export function turnAround(vector: V3, axis: V3, degrees: number): V3 {
  const angle = degrees * RADIANS_PER_DEGREE;
  return plus(times(vector, Math.cos(angle)), times(cross(axis, vector), Math.sin(angle)));
}
