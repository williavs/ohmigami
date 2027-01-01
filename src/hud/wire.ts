// Status wire widget: one brass wire along the dock edge, one gap per fault
// (over 12 collapsed to one long gap with the count), lamp at the end when clean,
// red on danger, and one-by-one gap closing during Fix it.
import type { WireGap, WireStatus } from './status.ts';

const STAGGER_MS = 90;
const CLOSE_MS = 220;

export type WireHandlers = {
  onSelectGap: (gap: WireGap) => void;
  onToggleDetails: () => void;
};

type RenderedItem =
  | { kind: 'gap'; gap: WireGap }
  | { kind: 'closing'; id: string; collapsed: boolean; order: number };

const prefersReducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export class StatusWire {
  private previous: WireStatus | undefined;
  private activeGapId: string | undefined;
  private timers: number[] = [];
  private readonly track: HTMLElement;
  private readonly lamp: HTMLButtonElement;
  private readonly lampState: HTMLElement;
  private readonly countEl: HTMLElement;

  constructor(
    private readonly root: HTMLElement,
    countEl: HTMLElement,
    private readonly handlers: WireHandlers,
  ) {
    this.countEl = countEl;
    this.track = document.createElement('div');
    this.track.className = 'wire-track';

    this.lamp = document.createElement('button');
    this.lamp.type = 'button';
    this.lamp.id = 'status-lamp';
    this.lamp.className = 'wire-lamp';
    this.lamp.onclick = () => this.handlers.onToggleDetails();

    const dot = document.createElement('span');
    dot.className = 'wire-lamp-dot';
    dot.setAttribute('aria-hidden', 'true');

    this.lampState = document.createElement('span');
    this.lampState.className = 'wire-lamp-label';

    this.lamp.append(dot, this.lampState);
    this.root.replaceChildren(this.track, this.lamp);
  }

  reset() {
    this.clearTimers();
    this.previous = undefined;
    this.activeGapId = undefined;
  }

  setActiveGap(gapId: string | undefined) {
    this.activeGapId = gapId;
    for (const button of this.track.querySelectorAll<HTMLButtonElement>('.wire-gap')) {
      const selected = button.dataset.gapId === gapId;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
  }

  update(status: WireStatus, options: { animateClose?: boolean } = {}) {
    const animate = Boolean(options.animateClose) && !prefersReducedMotion();
    const prev = this.previous;
    this.previous = status;
    this.clearTimers();

    this.root.dataset.state = status.state;
    this.root.classList.toggle('danger', status.wireColor === 'fault');
    this.root.classList.toggle('clean', status.lampLit);

    this.countEl.textContent = status.summary;
    this.countEl.className = status.state === 'clean' || status.state === 'checking' ? '' : 'bad';

    this.lamp.classList.toggle('lit', status.lampLit);
    this.lamp.classList.toggle('danger', status.state === 'danger' || status.timedOut);
    this.lamp.setAttribute('aria-label', `${status.summary}. Show details`);
    // One steady word while checking: the count changes many times during a drag.
    const faultText = status.faultCount === 1 ? '1 fault' : `${status.faultCount} faults`;
    this.lampState.textContent = status.checking
      ? 'Checking...'
      : status.timedOut
        ? (status.faultCount ? `Not finished, ${faultText}` : 'Not finished')
        : status.faultCount
          ? faultText
          : (status.state === 'danger' ? 'Not safe' : 'No faults');

    if (this.activeGapId && !status.gaps.some(gap => gap.id === this.activeGapId)) {
      this.activeGapId = undefined;
    }

    const items = this.planItems(prev, status, animate);
    this.renderItems(items, status);
  }

  private planItems(prev: WireStatus | undefined, next: WireStatus, animate: boolean): RenderedItem[] {
    if (!animate || !prev) {
      return next.gaps.map(gap => ({ kind: 'gap', gap }));
    }

    // Collapsed -> clean closes the single long gap smoothly.
    if (prev.collapsed && next.faultCount === 0) {
      return [{ kind: 'closing', id: 'collapsed', collapsed: true, order: 0 }];
    }

    // Individual gaps closing: keep surviving faults in place and animate only the net vanished gaps.
    const closingCount = !prev.collapsed && !next.collapsed ? prev.gaps.length - next.gaps.length : 0;
    if (closingCount <= 0) {
      return next.gaps.map(gap => ({ kind: 'gap', gap }));
    }

    const nextIds = new Set(next.gaps.map(gap => gap.id));
    const vanished = prev.gaps.filter(gap => !nextIds.has(gap.id)).slice(0, closingCount);
    const toClose = new Set(vanished.map(gap => gap.id));
    const items: RenderedItem[] = [];
    let nextCursor = 0;
    let closeOrder = 0;

    for (const oldGap of prev.gaps) {
      if (toClose.has(oldGap.id)) {
        items.push({ kind: 'closing', id: oldGap.id, collapsed: false, order: closeOrder++ });
      } else if (nextCursor < next.gaps.length) {
        items.push({ kind: 'gap', gap: next.gaps[nextCursor++] });
      }
    }
    while (nextCursor < next.gaps.length) {
      items.push({ kind: 'gap', gap: next.gaps[nextCursor++] });
    }
    return items;
  }

  private renderItems(items: RenderedItem[], status: WireStatus) {
    const fragment = document.createDocumentFragment();
    const makeRun = () => {
      const run = document.createElement('span');
      run.className = 'wire-run';
      run.setAttribute('aria-hidden', 'true');
      return run;
    };

    fragment.append(makeRun());

    const closingElements: { button: HTMLButtonElement; run: HTMLSpanElement; order: number }[] = [];
    const gapButtons: HTMLButtonElement[] = [];

    for (const item of items) {
      const runAfter = makeRun();
      if (item.kind === 'gap') {
        const button = this.buildGapButton(item.gap, status);
        gapButtons.push(button);
        fragment.append(button, runAfter);
      } else {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = item.collapsed ? 'wire-gap collapsed closing' : 'wire-gap closing';
        button.disabled = true;
        button.tabIndex = -1;
        button.setAttribute('aria-hidden', 'true');
        const br = document.createElement('span');
        br.className = 'wire-break';
        button.append(br);
        closingElements.push({ button, run: runAfter, order: item.order });
        fragment.append(button, runAfter);
      }
    }

    this.track.replaceChildren(fragment);

    // Arrow keys move focus across gaps on the status wire.
    gapButtons.forEach((button, index) => {
      button.onkeydown = event => {
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
        event.preventDefault();
        const nextIndex = (index + (event.key === 'ArrowRight' ? 1 : -1) + gapButtons.length) % gapButtons.length;
        gapButtons[nextIndex]?.focus();
      };
    });

    if (closingElements.length) {
      // Wait to illuminate the lamp until the final gap finishes closing.
      if (status.lampLit) this.lamp.classList.remove('lit');
      for (const { button, run, order } of closingElements) {
        const startTimer = window.setTimeout(() => {
          button.classList.add('welding');
          const removeTimer = window.setTimeout(() => {
            button.remove();
            run.remove();
          }, CLOSE_MS + 20);
          this.timers.push(removeTimer);
        }, 20 + order * STAGGER_MS);
        this.timers.push(startTimer);
      }
      if (status.lampLit) {
        const lampTimer = window.setTimeout(() => {
          this.lamp.classList.add('lit');
        }, 20 + (closingElements.length - 1) * STAGGER_MS + CLOSE_MS);
        this.timers.push(lampTimer);
      }
    }
  }

  private buildGapButton(gap: WireGap, status: WireStatus): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = gap.collapsed ? 'wire-gap collapsed' : 'wire-gap';
    button.dataset.gapId = gap.id;
    const isActive = gap.id === this.activeGapId;
    button.classList.toggle('active', isActive);
    button.setAttribute('aria-pressed', String(isActive));

    const label = gap.collapsed
      ? `${gap.count} faults. Show all faults`
      : `Fault ${gap.index + 1} of ${status.faultCount}: ${gap.label}`;
    button.setAttribute('aria-label', label);
    button.title = gap.label;

    const br = document.createElement('span');
    br.className = 'wire-break';
    br.setAttribute('aria-hidden', 'true');
    button.append(br);

    if (gap.collapsed) {
      const badge = document.createElement('span');
      badge.className = 'wire-gap-count';
      badge.textContent = `${gap.count} faults`;
      button.append(badge);
    }

    button.onclick = () => this.handlers.onSelectGap(gap);
    return button;
  }

  private clearTimers() {
    for (const timer of this.timers) window.clearTimeout(timer);
    this.timers.length = 0;
  }
}
