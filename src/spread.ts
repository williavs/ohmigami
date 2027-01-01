// Pushes crowded parts apart on the table until every pair has some room. Pure geometry: no wiring, so it takes well under a millisecond.
import { placedBox3 } from './engine/math.ts';
import { effectivePartMeta } from './shelf/headers.ts';
import type { Parts, Spec, V3 } from './types.ts';

const ROUNDS = 200, NUDGE = 0.01;              // mm more than needed, so a pair does not touch again by rounding

/** True if any two parts overlap (or come closer than `minGapMm`) in 3D. Pure geometry, no routing. */
export function hasBodyOverlap(spec: Spec, parts: Parts, minGapMm = 0): boolean {
  const boxes = spec.parts.map(part => {
    const meta = effectivePartMeta(part, parts);
    return meta ? placedBox3(part.pos, (part.rot ?? [0, 0, 0]) as V3, meta.box) : undefined;
  });
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    if (!a) continue;
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j];
      if (!b) continue;
      if (a[4] >= b[5] || b[4] >= a[5]) continue;
      const ox = Math.min(a[1], b[1]) - Math.max(a[0], b[0]) + minGapMm;
      const oy = Math.min(a[3], b[3]) - Math.max(a[2], b[2]) + minGapMm;
      if (ox > 0 && oy > 0) return true;
    }
  }
  return false;
}

/** Moves both parts of a crowded pair half the way each, along the axis that needs the least. Parts at different heights do not crowd each other. */
export function spreadApart(spec: Spec, parts: Parts, room: number): Spec {
  const moved = spec.parts.map(part => ({ ...part, pos: [...part.pos!] as V3 }));
  const boxes = moved.map(part => {
    const meta = effectivePartMeta(part, parts);
    return meta ? placedBox3(part.pos, (part.rot ?? [0, 0, 0]) as V3, meta.box) : undefined;
  });
  for (let round = 0, crowded = true; crowded && round < ROUNDS; round++) {
    crowded = false;
    for (let i = 0; i < moved.length; i++) for (let j = 0; j < i; j++) {
      const a = boxes[i], b = boxes[j];
      if (!a || !b || a[4] >= b[5] || b[4] >= a[5]) continue;
      const missing = [0, 1].map(axis => Math.min(a[2 * axis + 1], b[2 * axis + 1]) - Math.max(a[2 * axis], b[2 * axis]) + room);
      if (missing[0] <= 0 || missing[1] <= 0) continue;
      crowded = true;
      const axis = missing[0] < missing[1] ? 0 : 1, half = missing[axis] / 2 + NUDGE;
      const side = a[2 * axis] + a[2 * axis + 1] >= b[2 * axis] + b[2 * axis + 1] ? 1 : -1;
      for (const [index, by] of [[i, side * half], [j, -side * half]]) {
        moved[index].pos[axis] += by; boxes[index]![2 * axis] += by; boxes[index]![2 * axis + 1] += by;
      }
    }
  }
  return { ...spec, parts: moved } as Spec;
}
