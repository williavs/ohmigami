// Page side of the layout worker: starts a 3-seed layout batch, forwards progress, and supports stopping.
import { unpackBuilt } from '../build-transfer.ts';
import { storeTogetherState } from '../engine/negotiate.ts';
import type { LayoutBatchResult, LayoutCandidate } from './layout.ts';
import type { LayoutJob, LayoutWorkerMessage, PackedLayoutCandidate } from './layout-worker.ts';

export type LayoutRunProgress = {
  completed: number;
  total: number;
  faults: number;
  dangers: number;
};

function unpackCandidate(packed: PackedLayoutCandidate): LayoutCandidate {
  const { packedBuilt, ...rest } = packed;
  const { built, togetherState } = unpackBuilt(packedBuilt);
  if (togetherState) storeTogetherState(built, togetherState);
  return { ...rest, built };
}

export function runLayoutBatch(
  job: LayoutJob,
  onProgress?: (progress: LayoutRunProgress) => void,
): { stop: () => void; result: Promise<LayoutBatchResult | undefined> } {
  const worker = new Worker(new URL('./layout-worker.ts', import.meta.url), { type: 'module' });
  let finished = false;
  let finish: (value: LayoutBatchResult | undefined) => void = () => {};

  const result = new Promise<LayoutBatchResult | undefined>((resolve, reject) => {
    finish = value => {
      if (finished) return;
      finished = true;
      worker.terminate();
      resolve(value);
    };
    worker.onerror = event => {
      if (finished) return;
      finished = true;
      worker.terminate();
      reject(new Error(`Layout search stopped: ${event.message}`));
    };
    worker.onmessage = ({ data }: MessageEvent<LayoutWorkerMessage>) => {
      if (data.kind === 'progress') {
        onProgress?.(data);
      } else if (data.kind === 'done') {
        const clean = data.result.clean.map(unpackCandidate);
        const best = data.result.best ? unpackCandidate(data.result.best) : clean[0];
        finish({
          clean,
          best,
          tried: clean.length > 0 ? clean : [best],
          nextSeed: data.result.nextSeed,
        });
      }
    };
  });

  worker.postMessage(job);
  return {
    stop: () => finish(undefined),
    result,
  };
}
