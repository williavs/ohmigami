// node test/glide.ts: a wire that is dragged without a pause never gathers points, and always arrives.
import assert from 'node:assert/strict';
import { between, MAX_GLIDE_POINTS, thinned } from '../src/glide.ts';
import type { V3 } from '../src/types.ts';
const route = (corners: number, step: number): V3[] => Array.from({ length: corners }, (_, i) => [i * 3 + step * 0.01, Math.sin(i + step) * 5, (i % 3) * 2]);
let shown = route(5, 0);
for (let step = 1; step <= 5000; step++) {
  const next = route(3 + (step * 7) % 40, step), halfway = between(shown, next, 0.4);
  assert(halfway.length <= MAX_GLIDE_POINTS + next.length, `step ${step}: ${halfway.length} points`);
  assert(halfway.flat().every(Number.isFinite));
  const kept = thinned(halfway);
  assert(kept.length <= MAX_GLIDE_POINTS);
  assert.deepEqual([kept[0], kept.at(-1)].map(p => p!.map(v => +v.toFixed(6))), [halfway[0], halfway.at(-1)].map(p => p!.map(v => +v.toFixed(6))), 'the ends stay on their pins');
  shown = kept;
}
console.log('glide: all passed');
