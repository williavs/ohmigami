// Floating on-piece 3D handles (fatter/thinner for the piece's kind, Turn, Lay flat, Lift),
// modeled directly on src/hud/part-bar.ts so controls appear right on the tapped piece.
import { clampDepth, clampSides, type DrawPiece } from './format.ts';
import { isPieceLaidFlat, toggleLayFlat, turnPiece90 } from './orient.ts';

export type PieceHandlesElements = {
  bar: HTMLElement;
  sizeButton: HTMLButtonElement;
  turnButton: HTMLButtonElement;
  flatButton: HTMLButtonElement;
  liftButton: HTMLButtonElement;
};

export type PieceHandlesContext = {
  getPickedPiece: () => DrawPiece | undefined;
  isDragging3D: () => boolean;
  isPhone: () => boolean;
  pieceOnScreen: (pieceId: string) => { x: number; y: number; mm: number } | undefined;
  bounds: () => { left: number; right: number; top: number; bottom: number };
  snapshot: () => string;
  commitUndo: (beforeJson: string) => void;
  onLiveChange: () => void;
  onCommitChange: () => void;
  onOpenPreviews: () => void;
};

type HoldState = {
  pointerId: number;
  kind: 'size' | 'lift';
  startX: number;
  startY: number;
  mmPerPx: number;
  startValue: number;
  beforeJson: string;
  moved: boolean;
};

export function createPieceHandles(elements: PieceHandlesElements, context: PieceHandlesContext) {
  let hold: HoldState | undefined;
  let pendingEvent: PointerEvent | undefined;

  function sizeLabel(piece: DrawPiece): string {
    if (piece.raise.mode === 'double') return `Width ${Math.round(piece.raise.depthMm)} mm`;
    if (piece.raise.mode === 'spin') return `${piece.raise.sides} sides`;
    return 'Make 3D';
  }

  function applySizeValue(piece: DrawPiece, value: number): boolean {
    if (piece.raise.mode === 'double') {
      const next = clampDepth(Math.min(80, value));
      if (next === piece.raise.depthMm) return false;
      piece.raise = { ...piece.raise, depthMm: next };
      return true;
    }
    if (piece.raise.mode === 'spin') {
      const next = clampSides(value);
      if (next === piece.raise.sides) return false;
      piece.raise = { ...piece.raise, sides: next };
      return true;
    }
    return false;
  }

  function applyLiftValue(piece: DrawPiece, value: number): boolean {
    const next = Math.max(0, Math.min(100, Math.round(value)));
    if (next === piece.pose.pos[2]) return false;
    piece.pose.pos = [piece.pose.pos[0], piece.pose.pos[1], next];
    return true;
  }

  function startHold(kind: 'size' | 'lift', x: number, y: number, pointerId: number): HoldState | undefined {
    const piece = context.getPickedPiece();
    if (!piece) return undefined;
    if (kind === 'size' && piece.raise.mode === 'flat') return undefined;
    const screen = context.pieceOnScreen(piece.id);
    const startValue = kind === 'lift'
      ? piece.pose.pos[2]
      : piece.raise.mode === 'double'
        ? piece.raise.depthMm
        : piece.raise.mode === 'spin'
          ? piece.raise.sides
          : 0;
    hold = {
      pointerId,
      kind,
      startX: x,
      startY: y,
      mmPerPx: screen?.mm ?? 0.25,
      startValue,
      beforeJson: context.snapshot(),
      moved: false,
    };
    return hold;
  }

  function carry(x: number, y: number) {
    const piece = context.getPickedPiece();
    if (!hold || !piece) return;
    const dx = x - hold.startX;
    const dy = hold.startY - y; // upward drag is positive
    let changed = false;
    if (hold.kind === 'lift') {
      changed = applyLiftValue(piece, hold.startValue + dy * hold.mmPerPx);
    } else if (piece.raise.mode === 'double') {
      changed = applySizeValue(piece, hold.startValue + (dx + dy) * 0.25);
    } else if (piece.raise.mode === 'spin') {
      changed = applySizeValue(piece, hold.startValue + (dx + dy) / 14);
    }
    if (changed) {
      hold.moved = true;
      syncLabels(piece);
      context.onLiveChange();
    }
  }

  function endHold(pointerId?: number) {
    if (!hold) return;
    if (pointerId !== undefined && hold.pointerId !== pointerId) return;
    const finished = hold;
    if (pendingEvent) {
      carry(pendingEvent.clientX, pendingEvent.clientY);
      pendingEvent = undefined;
    }
    hold = undefined;
    if (finished.moved) {
      context.commitUndo(finished.beforeJson);
      context.onCommitChange();
    }
  }

  function bindDragHandle(button: HTMLButtonElement, kind: 'size' | 'lift') {
    button.onpointerdown = event => {
      if (event.button > 0 || hold) return;
      const piece = context.getPickedPiece();
      if (!piece) return;
      if (kind === 'size' && piece.raise.mode === 'flat') return;
      button.setPointerCapture(event.pointerId);
      startHold(kind, event.clientX, event.clientY, event.pointerId);
    };
    button.onpointermove = event => {
      if (!hold || event.pointerId !== hold.pointerId) return;
      if (!pendingEvent) {
        requestAnimationFrame(() => {
          const ev = pendingEvent;
          pendingEvent = undefined;
          if (ev && hold && ev.pointerId === hold.pointerId) carry(ev.clientX, ev.clientY);
        });
      }
      pendingEvent = event;
    };
    button.onpointerup = button.onpointercancel = event => endHold(event.pointerId);
    button.onkeydown = event => {
      const piece = context.getPickedPiece();
      if (!piece || hold) return;
      const delta = event.key === 'ArrowUp' || event.key === 'ArrowRight'
        ? 1
        : event.key === 'ArrowDown' || event.key === 'ArrowLeft'
          ? -1
          : 0;
      if (!delta) return;
      if (kind === 'size' && piece.raise.mode === 'flat') return;
      event.preventDefault();
      const before = context.snapshot();
      let changed = false;
      if (kind === 'lift') changed = applyLiftValue(piece, piece.pose.pos[2] + delta * 2);
      else if (piece.raise.mode === 'double') changed = applySizeValue(piece, piece.raise.depthMm + delta * 2);
      else if (piece.raise.mode === 'spin') changed = applySizeValue(piece, piece.raise.sides + delta);
      if (changed) {
        context.commitUndo(before);
        syncLabels(piece);
        context.onCommitChange();
      }
    };
  }

  bindDragHandle(elements.sizeButton, 'size');
  bindDragHandle(elements.liftButton, 'lift');

  // Tap on size handle: opens 3 previews when flat; otherwise steps cleanly if it wasn't dragged.
  elements.sizeButton.onclick = () => {
    const piece = context.getPickedPiece();
    if (!piece) return;
    if (piece.raise.mode === 'flat') {
      context.onOpenPreviews();
    }
  };

  elements.turnButton.onclick = () => {
    const piece = context.getPickedPiece();
    if (!piece) return;
    const before = context.snapshot();
    piece.pose.rot = turnPiece90(piece.pose.rot, 1);
    context.commitUndo(before);
    syncLabels(piece);
    context.onCommitChange();
  };

  elements.flatButton.onclick = () => {
    const piece = context.getPickedPiece();
    if (!piece) return;
    const before = context.snapshot();
    piece.pose.rot = toggleLayFlat(piece.pose.rot);
    context.commitUndo(before);
    syncLabels(piece);
    context.onCommitChange();
  };

  function syncLabels(piece: DrawPiece) {
    elements.sizeButton.textContent = sizeLabel(piece);
    elements.sizeButton.classList.toggle('drag-handle', piece.raise.mode !== 'flat');
    elements.flatButton.textContent = isPieceLaidFlat(piece.pose.rot) ? 'Stand up' : 'Lay flat';
    elements.liftButton.textContent = `Lift ${Math.round(piece.pose.pos[2])} mm`;
  }

  function syncPosition() {
    const piece = context.getPickedPiece();
    const phone = context.isPhone();
    const screen = piece && (!context.isDragging3D() || phone) ? context.pieceOnScreen(piece.id) : undefined;
    const visible = Boolean(piece && (phone || screen));
    elements.bar.hidden = !visible;
    if (!piece || !visible) return;

    syncLabels(piece);

    if (phone) {
      elements.bar.style.transform = '';
      return;
    }
    if (hold || !screen) return;
    const bounds = context.bounds();
    const width = elements.bar.offsetWidth || 260;
    const height = elements.bar.offsetHeight || 52;
    const left = Math.round(Math.min(bounds.right - width - 10, Math.max(bounds.left + 10, screen.x - width * 0.5)));
    const top = Math.round(Math.min(bounds.bottom - height - 10, Math.max(bounds.top + 10, screen.y - height - 14)));
    elements.bar.style.transform = `translate(${left}px, ${top}px)`;
  }

  return {
    syncPosition,
    cancel: () => {
      hold = undefined;
      pendingEvent = undefined;
    },
  };
}
