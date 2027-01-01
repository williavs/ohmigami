// First-minute hint: one quiet label anchored at a sculpture part for newcomers,
// gone forever as soon as they drag a part for the first time.
import type { Spec } from '../types.ts';

const STORAGE_KEY = 'ohmigami-first-drag-done';

function readDismissed(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeDismissed() {
  try {
    localStorage.setItem(STORAGE_KEY, '1');
  } catch {}
}

export type DragHintContext = {
  getSpec: () => Spec | undefined;
  isHiddenByUi: () => boolean;
  isDragging: () => boolean;
  onScreen: (id: string) => { x: number; y: number; mm: number } | undefined;
  freeBounds: () => { left: number; right: number; top: number; bottom: number };
};

export function createDragHint(element: HTMLElement, context: DragHintContext) {
  let dismissed = readDismissed();

  function choosePartId(spec: Spec): string | undefined {
    const candidates = spec.parts.filter(p => !p.wiring_helper);
    const list = candidates.length > 0 ? candidates : spec.parts;
    if (list.length === 0) return undefined;
    // Prefer a familiar, visually central part (e.g. chip, LED, knob, button, or middle part).
    const preferred = list.find(p => /led|555|button|sw-push|rotary|bourns|pico/i.test(p.type));
    return (preferred ?? list[0]).id;
  }

  function syncPosition() {
    if (dismissed || context.isHiddenByUi() || context.isDragging()) {
      element.hidden = true;
      return;
    }
    const spec = context.getSpec();
    if (!spec) {
      element.hidden = true;
      return;
    }
    const partId = choosePartId(spec);
    if (!partId) {
      element.hidden = true;
      return;
    }
    const pt = context.onScreen(partId);
    if (!pt) {
      element.hidden = true;
      return;
    }
    const bounds = context.freeBounds();
    if (pt.x < bounds.left || pt.x > bounds.right || pt.y < bounds.top + 20 || pt.y > bounds.bottom) {
      element.hidden = true;
      return;
    }
    element.hidden = false;
    const width = element.offsetWidth || 104;
    const height = element.offsetHeight || 36;
    const left = Math.round(Math.min(bounds.right - width - 8, Math.max(bounds.left + 8, pt.x - width / 2)));
    const top = Math.round(Math.min(bounds.bottom - height - 8, Math.max(bounds.top + 6, pt.y - height - 4)));
    element.style.transform = `translate(${left}px, ${top}px)`;
  }

  function markDragged() {
    if (dismissed) return;
    dismissed = true;
    element.hidden = true;
    writeDismissed();
  }

  return {
    syncPosition,
    markDragged,
    isDismissed: () => dismissed,
  };
}
