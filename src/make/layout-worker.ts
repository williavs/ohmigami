// Runs seeded layout generation + searchFix off the main thread so the page never freezes.
import { packBuilt, type PackedBuilt } from '../build-transfer.ts';
import { getTogetherState } from '../engine/negotiate.ts';
import type { PartMesh, Parts, Spec } from '../types.ts';
import { layoutBatch, type LayoutCandidate } from './layout.ts';

export type LayoutJob = {
  spec: Spec;
  parts: Parts;
  meshes: Record<string, PartMesh>;
  baseSeed: number;
  count?: number;
  budgetMs?: number;
  earlyStop?: boolean;
  keepSearchingMs?: number;
};

export type PackedLayoutCandidate = Omit<LayoutCandidate, 'built'> & {
  packedBuilt: PackedBuilt;
};

export type PackedLayoutBatch = {
  clean: PackedLayoutCandidate[];
  best: PackedLayoutCandidate | null;
  nextSeed: number;
};

export type LayoutWorkerMessage =
  | { kind: 'progress'; completed: number; total: number; faults: number; dangers: number }
  | { kind: 'done'; result: PackedLayoutBatch };

function packCandidate(candidate: LayoutCandidate, transfers: ArrayBuffer[]): PackedLayoutCandidate {
  const { built, ...rest } = candidate;
  const { packed, transfers: candidateTransfers } = packBuilt(built, getTogetherState(built));
  transfers.push(...candidateTransfers);
  return { ...rest, packedBuilt: packed };
}

self.onmessage = ({ data }: MessageEvent<LayoutJob>) => {
  const result = layoutBatch(data.spec, data.parts, data.meshes, {
    baseSeed: data.baseSeed,
    count: data.count,
    budgetMs: data.budgetMs,
    earlyStop: data.earlyStop,
    keepSearchingMs: data.keepSearchingMs,
    onProgress: (completed, total, candidate) => {
      postMessage({
        kind: 'progress',
        completed,
        total,
        faults: candidate.faults,
        dangers: candidate.dangers,
      } satisfies LayoutWorkerMessage);
    },
  });

  const transfers: ArrayBuffer[] = [];
  const clean = result.clean.map(candidate => packCandidate(candidate, transfers));
  // Avoid cloning `best` twice when clean[0] is already the best candidate.
  const best = clean.length > 0 ? null : packCandidate(result.best, transfers);
  const reply: LayoutWorkerMessage = {
    kind: 'done',
    result: { clean, best, nextSeed: result.nextSeed },
  };
  (self as unknown as Worker).postMessage(reply, transfers);
};
