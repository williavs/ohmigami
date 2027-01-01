// Phone bottom-sheet drag controller: opens at half height so the sculpture stays visible,
// drags smoothly up for more room, snaps back down, or toggles half/tall on tap.

export type SheetHeightMode = 'half' | 'tall';

export function bindPhoneSheetDrag(
  sheet: HTMLElement,
  handle: HTMLButtonElement,
  options: {
    isPhone: () => boolean;
    onHeightChange?: () => void;
    onClose?: () => void;
  },
) {
  let mode: SheetHeightMode = 'half';
  let drag: { pointerId: number; startY: number; startHeight: number; moved: boolean } | undefined;
  let suppressNextClick = false;

  function applyMode(next: SheetHeightMode) {
    mode = next;
    sheet.classList.toggle('sheet-tall', mode === 'tall');
    sheet.style.height = '';
    handle.setAttribute('aria-expanded', String(mode === 'tall'));
    handle.setAttribute('aria-label', mode === 'tall' ? 'Show less of parts picker' : 'Drag up for more parts');
    options.onHeightChange?.();
  }

  function reset() {
    drag = undefined;
    applyMode('half');
  }

  handle.addEventListener('pointerdown', event => {
    if (!options.isPhone() || event.button) return;
    const rect = sheet.getBoundingClientRect();
    drag = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight: rect.height,
      moved: false,
    };
    handle.setPointerCapture(event.pointerId);
  });

  handle.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dy = drag.startY - event.clientY;
    if (Math.abs(dy) > 6) drag.moved = true;
    const minH = Math.round(innerHeight * 0.34);
    const maxH = Math.round(innerHeight * 0.84);
    const nextH = Math.max(minH, Math.min(maxH, Math.round(drag.startHeight + dy)));
    sheet.style.height = `${nextH}px`;
    options.onHeightChange?.();
  });

  const finish = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const currentDrag = drag;
    drag = undefined;
    if (!currentDrag.moved) {
      suppressNextClick = true;
      applyMode(mode === 'half' ? 'tall' : 'half');
      return;
    }
    suppressNextClick = true;
    const rect = sheet.getBoundingClientRect();
    const ratio = rect.height / Math.max(1, innerHeight);
    if (ratio < 0.36 && options.onClose) {
      sheet.style.height = '';
      options.onClose();
      return;
    }
    applyMode(ratio >= 0.63 ? 'tall' : 'half');
  };

  handle.addEventListener('pointerup', finish);
  handle.addEventListener('pointercancel', finish);
  handle.addEventListener('click', () => {
    if (suppressNextClick) {
      suppressNextClick = false;
      return;
    }
    if (!options.isPhone()) return;
    applyMode(mode === 'half' ? 'tall' : 'half');
  });
  handle.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      applyMode(mode === 'half' ? 'tall' : 'half');
    }
  });

  return {
    reset,
    getMode: () => mode,
    setMode: applyMode,
  };
}
