// The Fix it button: the search runs in a worker (../fix-run.ts); here its findings reach the page and the status wire closes its gaps.
import { pickCircuitAssets } from '../build-transfer.ts';
import { runFix } from '../fix-run.ts';
import type { PartMesh, Parts, Spec } from '../types.ts';

export type FixRunnerContext = {
  button: HTMLButtonElement;
  getSpec: () => Spec;
  setSpec: (spec: Spec) => void;
  getMetas: () => Parts;
  getMeshes: () => Record<string, PartMesh>;
  keep: (snapshot: string) => void;
  onUpdate: (options: { fast: boolean }) => void;
  onStatusText: (text: string) => void;
  onFixingChange: (fixing: boolean) => void;
  onFinished: () => void;
};
const BUDGET_MS = 30_000;

export function bindFixButton(context: FixRunnerContext) {
  let stopSearch: (() => void) | undefined;
  let runToken = 0;

  function stopCurrent() {
    runToken++;
    stopSearch?.();
  }

  context.button.onclick = async () => {
    if (stopSearch) return stopSearch();

    const token = ++runToken;
    const original = context.getSpec(), before = JSON.stringify(original);
    const names = new Map(original.parts.map(part => [part.id, part.label ?? part.id]));
    let mine = before;
    context.button.textContent = 'Stop';
    context.onFixingChange(true);
    context.onStatusText('Trying small moves...');

    const { parts, meshes } = pickCircuitAssets(original, context.getMetas(), context.getMeshes());
    const { stop, result } = runFix({ spec: original, parts, meshes, budgetMs: BUDGET_MS }, best => {
      if (token !== runToken || JSON.stringify(context.getSpec()) !== mine) return false;   // someone moved a part or opened another circuit: theirs wins
      const found = JSON.stringify(best.spec);
      if (found !== mine) {
        context.setSpec(structuredClone(best.spec));
        mine = found;
        context.onUpdate({ fast: true });
      }
      context.onStatusText(`Trying small moves: ${best.faultsBefore} faults, now ${best.faultsAfter}`);
      return true;
    });
    stopSearch = stop;
    const done = await result.finally(() => {
      if (stopSearch === stop) {
        stopSearch = undefined;
        context.button.textContent = 'Fix it';
        context.onFixingChange(false);
        if (token === runToken) context.onStatusText('');
      }
    });

    if (token !== runToken) return;
    const sameCircuit = JSON.stringify(context.getSpec().nets) === JSON.stringify(original.nets);
    if (mine !== before && sameCircuit) context.keep(before);
    if (!done || JSON.stringify(context.getSpec()) !== mine) return;
    context.onUpdate({ fast: false });
    context.onFinished();
    const moves = done.moved.map(move => `${names.get(move.id)} ${move.mm.toFixed(0)} mm`).join(', ');
    context.onStatusText(moves
      ? `Moved ${moves}. ${done.faultsBefore} faults, now ${done.faultsAfter}.${done.faultsAfter ? ' Press Fix it again to search on from here.' : ''} Undo takes it back.`
      : done.faultsBefore ? 'No small move helps here.' : 'Nothing to fix.');
  };

  return { stop: stopCurrent };
}
