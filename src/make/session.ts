// Manages generated layout batches and the "Another one" queue.
import { pickCircuitAssets } from '../build-transfer.ts';
import { microPythonFor, type GeneratedProgram } from '../generate/index.ts';
import type { PartMesh, Parts, Spec } from '../types.ts';
import { KEEP_SEARCHING_MS, LAYOUTS_PER_BATCH, type LayoutCandidate } from './layout.ts';
import { runLayoutBatch } from './layout-run.ts';

const MAX_QUEUED_LAYOUTS = 24;

export type MakeSessionHandlers = {
  getMetas: () => Parts;
  getMeshes: () => Record<string, PartMesh>;
  ensureMeshes: (types: string[]) => Promise<void>;
  onBusyChange: (busy: boolean, message: string) => void;
  onShowFirst: (candidate: LayoutCandidate, slug: string, note: string) => Promise<void>;
  onShowAnother: (candidate: LayoutCandidate, note: string) => void;
  onStatusText: (text: string) => void;
  onError: (error: unknown) => void;
};

type ActiveGeneration = {
  baseSpec: Spec;
  slug: string;
  program: GeneratedProgram | null;
  clean: LayoutCandidate[];
  index: number;
  nextSeed: number;
};

function layoutKey(spec: Spec): string {
  return spec.parts
    .map(part => `${part.id}:${part.pos.map(v => v.toFixed(1)).join(',')}:${(part.rot ?? [0, 0, 0]).join(',')}`)
    .join('|');
}

function cleanNote(candidate: LayoutCandidate, index: number, total: number): string {
  return `Option ${index + 1} of ${total} (${candidate.wireLengthMm.toFixed(0)} mm wire, ${candidate.bends} bends).`;
}

export class MakeSession {
  private active: ActiveGeneration | undefined;
  private stopWorker: (() => void) | undefined;
  private working = false;
  private sessionToken = 0;
  private readonly savePyButton: HTMLButtonElement | undefined;

  constructor(
    private readonly anotherButton: HTMLButtonElement,
    private readonly handlers: MakeSessionHandlers,
  ) {
    this.anotherButton.onclick = () => {
      this.showAnother().catch(this.handlers.onError);
    };
    if (typeof document !== 'undefined' && this.anotherButton.parentElement) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'save-py';
      btn.textContent = 'Save .py';
      btn.title = 'Save MicroPython program matching these pins (not run on a real board)';
      btn.hidden = true;
      btn.onclick = () => this.saveProgram();
      this.anotherButton.insertAdjacentElement('afterend', btn);
      this.savePyButton = btn;
    }
    this.syncButton();
  }

  private saveProgram() {
    const program = this.active?.program;
    if (!program) return;
    const blob = new Blob([program.code], { type: 'text/x-python' });
    const url = URL.createObjectURL(blob);
    const link = Object.assign(document.createElement('a'), { href: url, download: program.filename });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.handlers.onStatusText(`Saved ${program.filename}. ${program.disclaimer}`);
  }

  /** Stops any in-flight layout worker without dropping an already-loaded "Another one" queue. */
  cancelSearch() {
    if (!this.working) return;
    this.sessionToken++;
    this.stopWorker?.();
    this.stopWorker = undefined;
    this.working = false;
    this.handlers.onBusyChange(false, '');
    this.syncButton();
  }

  clear() {
    this.sessionToken++;
    this.stopWorker?.();
    this.stopWorker = undefined;
    this.working = false;
    this.active = undefined;
    this.handlers.onBusyChange(false, '');
    this.syncButton();
  }

  async start(
    baseSpec: Spec,
    options?: { program?: GeneratedProgram | null; notePrefix?: string },
  ): Promise<boolean> {
    this.clear();
    const token = this.sessionToken;
    const slug = (baseSpec.title ?? 'custom-circuit')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'custom-circuit';

    this.working = true;
    this.syncButton();
    this.handlers.onBusyChange(true, 'Loading parts');
    await this.handlers.ensureMeshes(baseSpec.parts.map(part => part.type));
    if (token !== this.sessionToken) return false;

    const batch = await this.runBatch(baseSpec, 1, token, true);
    if (token !== this.sessionToken) return false;
    this.working = false;
    this.handlers.onBusyChange(false, '');
    if (!batch) {
      this.syncButton();
      return false;
    }

    this.active = {
      baseSpec: structuredClone(baseSpec),
      slug,
      program: options?.program !== undefined ? options.program : microPythonFor(baseSpec),
      clean: batch.clean,
      index: 0,
      nextSeed: batch.nextSeed,
    };
    this.syncButton();

    const prefix = options?.notePrefix ? `${options.notePrefix} ` : '';
    if (batch.clean.length > 0) {
      const chosen = batch.clean[0];
      await this.handlers.onShowFirst(chosen, slug, `${prefix}${cleanNote(chosen, 0, batch.clean.length)}`);
    } else {
      const fallback = batch.best;
      const problems = [
        fallback.faults ? `${fallback.faults} fault${fallback.faults === 1 ? '' : 's'}` : '',
        fallback.dangers ? `${fallback.dangers} danger${fallback.dangers === 1 ? '' : 's'}` : '',
        fallback.weak ? `${fallback.weak} weak part${fallback.weak === 1 ? '' : 's'}` : '',
      ].filter(Boolean).join(', ');
      await this.handlers.onShowFirst(
        fallback,
        slug,
        `${prefix}${problems ? `Best layout (${problems}).` : cleanNote(fallback, 0, 1)}`,
      );
    }
    return token === this.sessionToken;
  }

  async showAnother() {
    if (!this.active || this.working) return;
    if (this.active.index + 1 < this.active.clean.length) {
      this.active.index++;
      const chosen = this.active.clean[this.active.index];
      this.handlers.onShowAnother(chosen, cleanNote(chosen, this.active.index, this.active.clean.length));
      this.syncButton();
      return;
    }

    // All queued clean layouts shown: make another batch of 3 with fresh seeds.
    const token = this.sessionToken;
    this.working = true;
    this.syncButton();
    this.handlers.onStatusText('Making more layouts');
    const batch = await this.runBatch(this.active.baseSpec, this.active.nextSeed, token, false);
    if (token !== this.sessionToken || !this.active) {
      this.handlers.onBusyChange(false, '');
      return;
    }
    this.working = false;
    this.handlers.onBusyChange(false, '');
    if (!batch) {
      this.syncButton();
      return;
    }

    this.active.nextSeed = batch.nextSeed;
    const seen = new Set(this.active.clean.map(candidate => layoutKey(candidate.spec)));
    const added = batch.clean.filter(candidate => !seen.has(layoutKey(candidate.spec)));

    if (added.length > 0) {
      this.active.clean.push(...added);
      if (this.active.clean.length > MAX_QUEUED_LAYOUTS) {
        this.active.clean.splice(0, this.active.clean.length - MAX_QUEUED_LAYOUTS);
      }
      this.active.index = this.active.clean.length - added.length;
      const chosen = this.active.clean[this.active.index];
      this.handlers.onShowAnother(chosen, cleanNote(chosen, this.active.index, this.active.clean.length));
    } else if (batch.clean.length > 0) {
      this.active.clean.push(batch.clean[0]);
      if (this.active.clean.length > MAX_QUEUED_LAYOUTS) {
        this.active.clean.splice(0, this.active.clean.length - MAX_QUEUED_LAYOUTS);
      }
      this.active.index = this.active.clean.length - 1;
      const chosen = this.active.clean[this.active.index];
      this.handlers.onShowAnother(chosen, cleanNote(chosen, this.active.index, this.active.clean.length));
    } else {
      this.handlers.onStatusText('No more clean layouts in this batch. Press Another one to try 3 more seeds.');
    }
    this.syncButton();
  }

  private async runBatch(baseSpec: Spec, baseSeed: number, token: number, showSheetBusy: boolean) {
    if (showSheetBusy) this.handlers.onBusyChange(true, 'Laying out option 1 of 3');
    const { parts, meshes } = pickCircuitAssets(baseSpec, this.handlers.getMetas(), this.handlers.getMeshes());
    const { stop, result } = runLayoutBatch(
      {
        spec: baseSpec,
        parts,
        meshes,
        baseSeed,
        earlyStop: baseSpec.parts.length >= 12,
        keepSearchingMs: KEEP_SEARCHING_MS,
      },
      progress => {
        if (token !== this.sessionToken) return;
        // Seed 1..LAYOUTS_PER_BATCH is the first batch; past that the page is still hunting for a clean one.
        const message =
          progress.completed <= LAYOUTS_PER_BATCH && progress.completed < progress.total
            ? `Laying out option ${progress.completed + 1} of ${progress.total}`
            : progress.faults === 0 && progress.dangers === 0
              ? 'Picking the calmest clean layout'
              : progress.completed <= LAYOUTS_PER_BATCH
                ? 'Still finding a clean layout'
                : `Still finding a clean layout (try ${progress.completed})`;
        if (showSheetBusy) this.handlers.onBusyChange(true, message);
        if (this.active) this.handlers.onStatusText(message);
      },
    );
    this.stopWorker = stop;
    try {
      return await result;
    } finally {
      if (this.stopWorker === stop) this.stopWorker = undefined;
    }
  }

  private syncButton() {
    this.anotherButton.hidden = !this.active;
    this.anotherButton.disabled = this.working;
    this.anotherButton.textContent = this.working ? 'Making' : 'Another one';
    if (this.savePyButton) {
      this.savePyButton.hidden = !this.active?.program;
      this.savePyButton.disabled = this.working;
    }
  }
}
