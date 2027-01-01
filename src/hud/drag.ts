// Canvas part picking and ground-plane dragging.
// Camera stays still during a drag and eases back only on release if needed.
import type { V3 } from '../types.ts';

type HitResult = { id: string; z: number; x: number; y: number };
export type DraggableCollection = { parts: { id: string; pos: V3 }[] };

export type DragContext = {
  canvas: HTMLCanvasElement;
  setOrbitEnabled: (enabled: boolean) => void;
  hit: (event: PointerEvent) => HitResult | undefined;
  onPlane: (event: PointerEvent, z: number) => { x: number; y: number } | undefined;
  getSpec: () => DraggableCollection;
  onPick: (id: string | undefined) => void;
  onDragStart: () => void;
  onDragStep: () => void;
  onDrop: (moved: boolean, previousSnapshot: string) => void;
  redraw: () => void;
};

type DragState = {
  pointerId: number;
  id: string;
  z: number;
  dx: number;
  dy: number;
  was: string;
  moved: boolean;
};

export function createPartDrag(context: DragContext) {
  let drag: DragState | undefined;
  let latest: PointerEvent | undefined;
  const activePointers = new Set<number>();

  function follow() {
    const event = latest;
    latest = undefined;
    if (!event || !drag) return;
    const planePoint = context.onPlane(event, drag.z);
    const part = context.getSpec().parts.find(candidate => candidate.id === drag!.id);
    if (!planePoint || !part || !Number.isFinite(planePoint.x) || !Number.isFinite(planePoint.y)) return;
    const snap = (value: number) => Math.round(Math.min(300, Math.max(-300, value)) * 2) / 2;
    const nextPos: V3 = [snap(planePoint.x + drag.dx), snap(planePoint.y + drag.dy), part.pos[2]];
    if (nextPos[0] === part.pos[0] && nextPos[1] === part.pos[1]) return;
    part.pos = nextPos;
    drag.moved = true;
    context.onDragStep();
  }

  function finishDrag(triggerDrop: boolean) {
    if (!drag) return;
    if (triggerDrop) follow();
    else latest = undefined;
    const finished = drag;
    drag = undefined;
    context.setOrbitEnabled(true);
    context.canvas.style.cursor = '';
    if (triggerDrop && finished.moved) {
      context.onDrop(true, finished.was);
    } else if (triggerDrop) {
      context.redraw();                                        // brings the picked-part bar back when the pointer lifts
    }
  }

  function onPointerEnd(event: PointerEvent) {
    activePointers.delete(event.pointerId);
    if (drag && event.pointerId === drag.pointerId) finishDrag(true);
  }

  context.canvas.addEventListener('pointerdown', event => {
    if (event.button) return;
    activePointers.add(event.pointerId);
    if (activePointers.size > 1) {
      if (drag) finishDrag(true);
      return;
    }
    const hit = context.hit(event);
    context.onPick(hit?.id);
    if (!hit) return;
    const part = context.getSpec().parts.find(candidate => candidate.id === hit.id);
    if (!part) return;
    drag = {
      pointerId: event.pointerId,
      id: hit.id,
      z: hit.z,
      dx: part.pos[0] - hit.x,
      dy: part.pos[1] - hit.y,
      was: JSON.stringify(context.getSpec()),
      moved: false,
    };
    context.setOrbitEnabled(false);
    context.onDragStart();
    context.canvas.setPointerCapture(event.pointerId);
    event.stopImmediatePropagation();
  }, { capture: true });

  context.canvas.addEventListener('pointermove', event => {
    if (!drag) {
      if (event.pointerType !== 'touch') {
        context.canvas.style.cursor = !event.buttons && context.hit(event) ? 'grab' : '';
      }
      return;
    }
    if (event.pointerId !== drag.pointerId) return;
    context.canvas.style.cursor = 'grabbing';
    if (!latest) requestAnimationFrame(follow);                // one route per frame for the newest pointer position
    latest = event;
  });

  context.canvas.addEventListener('pointerup', onPointerEnd);
  context.canvas.addEventListener('pointercancel', onPointerEnd);

  return {
    isDragging: () => drag !== undefined,
    cancel: () => {
      activePointers.clear();
      finishDrag(false);
    },
  };
}
