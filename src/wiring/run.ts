// Lazy-loaded worker bridge for the wiring planner.
// The worker is spawned only on the first plan/rewire call (when the picker opens or user adds/removes a part).
import type { Parts, Spec } from '../types.ts';
import type { PickItem, WirePlanOptions, WirePlanResult } from './types.ts';
import type { WiringWorkerReply, WiringWorkerRequest } from './worker.ts';

export class WiringWorkerClient {
  private worker: Worker | undefined;
  private nextId = 1;
  private pending = new Map<number, { resolve: (r: WirePlanResult) => void; reject: (e: Error) => void }>();

  private ensureWorker(): Worker {
    if (!this.worker) {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<WiringWorkerReply>) => {
        const entry = this.pending.get(data.id);
        if (!entry) return;
        this.pending.delete(data.id);
        entry.resolve(data.result);
      };
      worker.onerror = event => {
        const err = new Error(`Wiring planner stopped: ${event.message}`);
        for (const entry of this.pending.values()) entry.reject(err);
        this.pending.clear();
        worker.terminate();
        this.worker = undefined;
      };
      this.worker = worker;
    }
    return this.worker;
  }

  plan(picks: PickItem[], metas: Parts, options?: WirePlanOptions): Promise<WirePlanResult> {
    const id = this.nextId++;
    const worker = this.ensureWorker();
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, kind: 'plan', picks, metas, options } satisfies WiringWorkerRequest);
    });
  }

  rewire(
    spec: Spec,
    change: { action: 'add'; type: string } | { action: 'remove'; partId: string },
    metas: Parts,
  ): Promise<WirePlanResult> {
    const id = this.nextId++;
    const worker = this.ensureWorker();
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, kind: 'rewire', spec, change, metas } satisfies WiringWorkerRequest);
    });
  }

  dispose() {
    this.worker?.terminate();
    this.worker = undefined;
    this.pending.clear();
  }
}
