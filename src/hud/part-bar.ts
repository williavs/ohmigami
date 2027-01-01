// Picked-part toolbar: Turn, Height, Tilt, Upright, and the picked part's name.
// Floats beside the part on desktop/iPad; docks in the tool row on a phone.
import type { Built, Spec, SpecPart, V3 } from '../types.ts';

export type PartBarContext = {
  getSpec: () => Spec | undefined;
  getBuilt: () => Built | undefined;
  getPicked: () => string | undefined;
  isDragging: () => boolean;
  isPhone: () => boolean;
  tableHeight: number;
  lowOf: (id: string, rot: V3) => number;
  onScreen: (id: string) => { x: number; y: number; mm: number } | undefined;
  roll: (id: string, pos: V3, rot: V3, dx: number, dy: number) => { pos: V3; rot: V3 };
  pose: (part: SpecPart, pos: V3, rot: V3) => void;
  turnPicked: () => void;
  keep: (snapshot: string) => void;
  update: (fast?: boolean, glide?: boolean) => void;
  onRelease: () => void;
  freeBounds: () => { left: number; right: number; top: number; bottom: number };
  canSwap?: (part: SpecPart) => boolean;
  onSwap?: (part: SpecPart) => void;
};

export type PartBarElements = {
  bar: HTMLElement;
  nameEl: HTMLElement;
  turnButton: HTMLButtonElement;
  liftButton: HTMLButtonElement;
  tiltButton: HTMLButtonElement;
  uprightButton: HTMLButtonElement;
  swapButton?: HTMLButtonElement;
  highEl: HTMLElement;
};

type HoldState = {
  pointerId: number;
  how: 'lift' | 'tilt';
  x: number;
  y: number;
  mm: number;
  pos: V3;
  rot: V3;
  was: string;
  moved: boolean;
};

export function createPartBar(elements: PartBarElements, context: PartBarContext) {
  let hold: HoldState | undefined;
  let newest: PointerEvent | undefined;

  function currentPart(): { spec: Spec; part: SpecPart; builtPart: Built['parts'][number] } | undefined {
    const spec = context.getSpec();
    const built = context.getBuilt();
    const id = context.getPicked();
    if (!spec || !built || !id) return undefined;
    const part = spec.parts.find(candidate => candidate.id === id);
    const builtPart = built.parts.find(candidate => candidate.id === id);
    if (!part || !builtPart) return undefined;
    return { spec, part, builtPart };
  }

  function grab(how: 'lift' | 'tilt', x: number, y: number, pointerId = -1): HoldState | undefined {
    const current = currentPart();
    if (!current) return undefined;
    const mm = context.onScreen(current.part.id)?.mm;
    hold = {
      pointerId,
      how,
      x,
      y,
      mm: mm && Number.isFinite(mm) && mm > 0 ? mm : 0.2,
      pos: [...current.part.pos],
      rot: [...current.builtPart.rot],
      was: JSON.stringify(current.spec),
      moved: false,
    };
    return hold;
  }

  function carry(x: number, y: number) {
    const current = currentPart();
    if (!hold || !current) return;
    const before = JSON.stringify([current.part.pos, current.part.rot]);
    if (hold.how === 'lift') {
      const nextZ = Math.round((hold.pos[2] + (hold.y - y) * hold.mm) * 2) / 2;
      context.pose(current.part, [hold.pos[0], hold.pos[1], nextZ], hold.rot);
    } else {
      const rolled = context.roll(current.part.id, hold.pos, hold.rot, (x - hold.x) / 2, (y - hold.y) / 2);
      context.pose(current.part, rolled.pos, rolled.rot);
    }
    if (JSON.stringify([current.part.pos, current.part.rot]) !== before) {
      hold.moved = true;
      context.update(true);
    }
  }

  function letGo(pointerId?: number) {
    if (!hold) return;
    if (pointerId !== undefined && hold.pointerId !== pointerId) return;
    const finished = hold;
    if (newest) {
      carry(newest.clientX, newest.clientY);
      newest = undefined;
    }
    hold = undefined;
    if (finished.moved) {
      context.keep(finished.was);
      context.update(false, true);
      context.onRelease();
    }
  }

  for (const [how, button] of [['lift', elements.liftButton], ['tilt', elements.tiltButton]] as const) {
    button.onpointerdown = event => {
      if (event.button || hold) return;
      button.setPointerCapture(event.pointerId);
      grab(how, event.clientX, event.clientY, event.pointerId);
    };
    button.onpointermove = event => {
      if (!hold || event.pointerId !== hold.pointerId) return;
      if (!newest) {
        requestAnimationFrame(() => {
          const pending = newest;
          newest = undefined;
          if (pending && hold && pending.pointerId === hold.pointerId) carry(pending.clientX, pending.clientY);
        });
      }
      newest = event;
    };
    button.onpointerup = button.onpointercancel = event => letGo(event.pointerId);
    button.onkeydown = event => {
      const step = ({ ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] } as Record<string, number[]>)[event.key];
      if (!step || hold) return;
      event.preventDefault();
      const started = grab(how, 0, 0);
      if (!started) return;
      const scale = how === 'lift' ? 1 / started.mm : 30;      // 1 mm, or 15 degrees
      carry(step[0] * scale, step[1] * scale);
      letGo();
    };
  }

  elements.turnButton.onclick = () => context.turnPicked();

  if (elements.swapButton) {
    elements.swapButton.onclick = () => {
      const current = currentPart();
      if (current) context.onSwap?.(current.part);
    };
  }

  elements.uprightButton.onclick = () => {
    const current = currentPart();
    if (!current) return;
    context.keep(JSON.stringify(current.spec));
    current.part.rot = [0, 0, 0];
    context.update(true, true);                                // screens get their own standing turn from the engine
    const builtAfter = context.getBuilt()?.parts.find(candidate => candidate.id === current.part.id);
    if (builtAfter) {
      const minZ = context.tableHeight - context.lowOf(current.part.id, builtAfter.rot);
      if (current.part.pos[2] < minZ) {
        current.part.pos = [current.part.pos[0], current.part.pos[1], minZ];
      }
    }
    context.update(false, true);
    context.onRelease();
  };

  function syncPosition() {
    const current = currentPart();
    const phone = context.isPhone();
    const screen = current && (!context.isDragging() || phone) ? context.onScreen(current.part.id) : undefined;
    const visible = Boolean(current && (phone || screen));
    elements.bar.hidden = !visible;
    elements.turnButton.disabled = !current;
    if (!current || !visible) return;

    elements.nameEl.textContent = current.part.label ?? current.part.id;
    const heightMm = Math.max(0, current.part.pos[2] + context.lowOf(current.part.id, current.builtPart.rot) - context.tableHeight);
    elements.highEl.textContent = `${heightMm.toFixed(1)} mm`;
    if (elements.swapButton) {
      elements.swapButton.hidden = !(context.canSwap?.(current.part) ?? false);
    }

    if (phone) {
      elements.bar.style.transform = '';
      return;
    }
    if (hold || !screen) return;                               // stays steady under the pointer while held
    const bounds = context.freeBounds();
    const width = elements.bar.offsetWidth;
    const height = elements.bar.offsetHeight;
    const left = Math.round(Math.min(bounds.right - width - 8, Math.max(bounds.left + 8, screen.x - width / 2)));
    const top = Math.round(Math.min(bounds.bottom - height - 8, Math.max(bounds.top + 8, screen.y - height - 14)));
    elements.bar.style.transform = `translate(${left}px, ${top}px)`;
  }

  return {
    syncPosition,
    cancel: () => { hold = undefined; newest = undefined; },
  };
}
