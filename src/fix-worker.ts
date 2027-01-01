// Runs the auto fix away from the page, so dragging, turning and Stop keep working however hard a layout is.
import { searchFix, type FixProgress } from './fix.ts';
import type { PartMesh, Parts, Spec } from './types.ts';

export type FixJob = { spec: Spec; parts: Parts; meshes: Record<string, PartMesh>; budgetMs: number };
export type FixReport = FixProgress & { done: boolean };
const REPORT_EVERY_MS = 200;

self.onmessage = ({ data: { spec, parts, meshes, budgetMs } }: MessageEvent<FixJob>) => {
  const search = searchFix(spec, parts, meshes, budgetMs);
  let shown: Spec | undefined, reported = 0;
  for (;;) {
    const { value, done = false } = search.next();
    if (done || value.spec !== shown || performance.now() - reported > REPORT_EVERY_MS) {
      shown = value.spec; reported = performance.now();
      postMessage({ ...value, done } satisfies FixReport);
    }
    if (done) return;
  }
};
