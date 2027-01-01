// Page side of the full-build worker: keeps a warm worker when idle, caches part meshes in it,
// and terminates immediately when a newer move cancels an in-flight build.
import { pickCircuitAssets, unpackBuilt } from './build-transfer.ts';
import type { FullBuildJob, FullBuildMessage } from './build-worker.ts';
import { storeTogetherState } from './engine/negotiate.ts';
import type { Built, PartMesh, Parts, Spec } from './types.ts';

export type FullBuildResult = {
  built: Built;
  dangerMessages: string[];
  weakMessages: string[];
};

type PendingJob = {
  id: number;
  resolve: (result: FullBuildResult | undefined) => void;
  reject: (error: Error) => void;
};

export class FullBuildRunner {
  private worker: Worker | undefined;
  private cachedTypes = new Set<string>();
  private busy = false;
  private latestId = 0;
  private pending: PendingJob | undefined;

  /** Cancels any running full build; terminates a busy worker so obsolete routes stop burning CPU. */
  cancel() {
    this.latestId++;
    if (this.pending) {
      const stale = this.pending;
      this.pending = undefined;
      stale.resolve(undefined);
    }
    if (this.busy && this.worker) {
      this.worker.terminate();
      this.worker = undefined;
      this.cachedTypes.clear();
      this.busy = false;
    }
  }

  /** Starts a full build in the worker. Resolves to undefined if cancelled by a newer call. */
  run(
    spec: Spec,
    allParts: Parts,
    allMeshes: Record<string, PartMesh>,
    options?: { guideWireDia?: number; prebuilt?: Built },
  ): Promise<FullBuildResult | undefined> {
    this.cancel();
    const worker = this.ensureWorker();
    const id = ++this.latestId;
    const { parts, meshes } = pickCircuitAssets(spec, allParts, allMeshes, this.cachedTypes);
    for (const type of Object.keys(parts)) this.cachedTypes.add(type);
    for (const type of Object.keys(meshes)) this.cachedTypes.add(type);

    this.busy = true;
    const promise = new Promise<FullBuildResult | undefined>((resolve, reject) => {
      this.pending = { id, resolve, reject };
    });

    const job: FullBuildJob = {
      id,
      spec,
      parts,
      meshes,
      guideWireDia: options?.guideWireDia,
      ...(options?.prebuilt ? { prebuilt: options.prebuilt } : {}),
    };
    worker.postMessage(job);
    return promise;
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./build-worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<FullBuildMessage>) => {
      this.busy = false;
      const pending = this.pending;
      if (!pending || data.id !== pending.id || data.id !== this.latestId) return;
      this.pending = undefined;
      const { built, togetherState } = unpackBuilt(data.packed);
      if (togetherState) storeTogetherState(built, togetherState);
      pending.resolve({
        built,
        dangerMessages: data.dangerMessages,
        weakMessages: data.weakMessages,
      });
    };
    worker.onerror = event => {
      const pending = this.pending;
      this.pending = undefined;
      this.busy = false;
      if (this.worker === worker) {
        this.worker = undefined;
        this.cachedTypes.clear();
      }
      worker.terminate();
      if (pending && pending.id === this.latestId) {
        pending.reject(new Error(`Routing stopped: ${event.message || 'worker error'}`));
      }
    };
    this.worker = worker;
    return worker;
  }
}
