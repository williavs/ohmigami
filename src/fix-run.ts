// The page's side of the auto fix: starts the worker, passes on what it finds, and stops it.
import type { FixProgress } from './fix.ts';
import type { FixJob, FixReport } from './fix-worker.ts';

/** `onProgress` gets the best layout so far; returning false ends the search. Gives back the last layout, or undefined if onProgress ended it. */
export function runFix(job: FixJob, onProgress: (best: FixProgress) => boolean): { stop: () => void; result: Promise<FixProgress | undefined> } {
  const worker = new Worker(new URL('./fix-worker.ts', import.meta.url), { type: 'module' });
  let latest: FixProgress | undefined, finish: (result: FixProgress | undefined) => void = () => {};
  const result = new Promise<FixProgress | undefined>((resolve, reject) => {
    finish = value => { worker.terminate(); resolve(value); };
    worker.onerror = event => { worker.terminate(); reject(new Error(`Fix it stopped: ${event.message}`)); };
    worker.onmessage = ({ data }: MessageEvent<FixReport>) => {
      latest = data;
      if (!onProgress(data)) finish(undefined);
      else if (data.done) finish(data);
    };
  });
  worker.postMessage(job);
  return { stop: () => finish(latest), result };
}
