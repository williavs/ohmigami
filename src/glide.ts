// Wires gliding from one route to the next. Pure geometry, no screen.
import type { V3 } from './types.ts';

/** A glide caught halfway starts the next one. Without a limit each start would keep the corners of all routes before it. */
export const MAX_GLIDE_POINTS = 64;

export const distance = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const mix = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Where each corner sits along the path, 0 to 1. */
function along(path: V3[]): number[] {
  const at = [0];
  for (let i = 1; i < path.length; i++) at.push(at[i - 1] + distance(path[i - 1], path[i]));
  const whole = at.at(-1) || 1;
  return at.map(value => value / whole);
}
function pointAt(path: V3[], corners: number[], t: number): V3 {
  if (path.length === 0) return [0, 0, 0];
  if (path.length === 1) return path[0];
  let i = 1;
  while (i < path.length - 1 && corners[i] < t) i++;
  return mix(path[i - 1], path[i], corners[i] > corners[i - 1] ? Math.min(1, Math.max(0, (t - corners[i - 1]) / (corners[i] - corners[i - 1]))) : 1);
}

/** Halfway between two routes, whatever their corner counts. */
export function between(a: V3[], b: V3[], t: number): V3[] {
  if (!a.length) return b;
  if (!b.length) return a;
  if (a.length === b.length) return a.map((point, i) => mix(point, b[i], t));
  const cornersA = along(a), cornersB = along(b), all = [...new Set([...cornersA, ...cornersB])].sort((x, y) => x - y);
  return all.map(at => mix(pointAt(a, cornersA, at), pointAt(b, cornersB, at), t));
}

/** The same path with a bounded number of points: good enough for the few frames a glide lasts. */
export function thinned(path: V3[]): V3[] {
  if (path.length <= MAX_GLIDE_POINTS) return path;
  const corners = along(path);
  return Array.from({ length: MAX_GLIDE_POINTS }, (_, i) => pointAt(path, corners, i / (MAX_GLIDE_POINTS - 1)));
}
