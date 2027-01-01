// Dedicated Web Worker for the wiring planner so main-thread page load stays fast and zero planner code runs until needed.
import type { Parts, Spec } from '../types.ts';
import { planCircuit, rewireExistingSpec } from './plan.ts';
import type { PickItem, WirePlanOptions, WirePlanResult } from './types.ts';

export type WiringWorkerRequest =
  | { id: number; kind: 'plan'; picks: PickItem[]; metas: Parts; options?: WirePlanOptions }
  | {
      id: number;
      kind: 'rewire';
      spec: Spec;
      change: { action: 'add'; type: string } | { action: 'remove'; partId: string };
      metas: Parts;
    };

export type WiringWorkerReply = {
  id: number;
  result: WirePlanResult;
};

self.onmessage = ({ data }: MessageEvent<WiringWorkerRequest>) => {
  const result =
    data.kind === 'plan'
      ? planCircuit(data.picks, data.metas, data.options)
      : rewireExistingSpec(data.spec, data.change, data.metas);
  (self as unknown as Worker).postMessage({ id: data.id, result } satisfies WiringWorkerReply);
};
