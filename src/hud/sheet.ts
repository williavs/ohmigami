// Details sheet, plain-word danger warning, fault list, and primary action emphasis.
import type { PowerChoiceId, PowerChoiceOption } from '../generate/index.ts';
import type { PartMeta, SpecPart } from '../types.ts';
import type { WireGap, WireStatus } from './status.ts';

export type PowerPanelState = {
  whatItDoes?: string | null;
  selfPoweredNote: string | null;
  summaryLine: string;
  cmos555Note: string | null;
  canSwitch: boolean;
  currentChoice: PowerChoiceId | null;
  choices: readonly PowerChoiceOption[];
  canAddProtection: boolean;
  busy?: boolean;
  error?: string;
  onChoose: (choice: PowerChoiceId) => void;
  onAddProtection: () => void;
};

export type SheetElements = {
  sheet: HTMLElement;
  toggleButton: HTMLButtonElement;
  closeButton: HTMLButtonElement;
  dangerBox: HTMLElement;
  powerPanel: HTMLElement;
  uncheckedEl: HTMLElement;
  weakList: HTMLUListElement;
  spacingDetails: HTMLDetailsElement;
  spacingSummary: HTMLElement;
  spacingList: HTMLUListElement;
  faultsList: HTMLUListElement;
  partBox: HTMLElement;
  fixButton: HTMLButtonElement;
  guideButton: HTMLButtonElement;
  fixedEl: HTMLElement;
};

export type SheetHandlers = {
  onSelectGap: (gap: WireGap) => void;
  onVisibilityChange: (open: boolean) => void;
};

function plainDisplayText(text: string): string {
  return text
    .replace(/\bv5_sw\b/g, 'switched 5 V plus')
    .replace(/\bv5_lim\b/g, 'limited 5 V plus')
    .replace(/\bv5_in\b/g, '5 V plus')
    .replace(/\bv5_boost\b/g, 'boosted 5 V plus')
    .replace(/\bvbus_in\b/g, 'USB 5 V plus')
    .replace(/\bv5\b/g, '5 V plus')
    .replace(/\bv33\b/g, '3.3 V plus')
    .replace(/\bvbat_raw\b/g, 'battery plus')
    .replace(/\bvbat_fused\b/g, 'fused battery plus');
}

export class DetailsSheet {
  private openState = false;
  private activeFaultIndex: number | undefined;
  private currentGaps: WireGap[] = [];
  private isFixing = false;

  constructor(
    private readonly elements: SheetElements,
    private readonly handlers: SheetHandlers,
  ) {
    this.elements.toggleButton.onclick = () => this.setOpen(!this.openState);
    this.elements.closeButton.onclick = () => this.setOpen(false);
    const dangerToggle = this.elements.dangerBox.querySelector<HTMLButtonElement>('#danger-toggle')!;
    dangerToggle.onclick = () => this.setDangerOpen(dangerToggle.getAttribute('aria-expanded') !== 'true');
    this.syncOpenAttributes();
  }

  get isOpen(): boolean {
    return this.openState;
  }

  setFixing(active: boolean, status?: WireStatus) {
    this.isFixing = active;
    if (status) this.syncButtons(status);
  }

  setOpen(open: boolean) {
    if (this.openState === open) return;
    this.openState = open;
    this.syncOpenAttributes();
    this.handlers.onVisibilityChange(open);
  }

  resetNotes() {
    this.elements.spacingDetails.open = false;
    const buildNotes = this.elements.uncheckedEl.parentElement;
    if (buildNotes instanceof HTMLDetailsElement) buildNotes.open = false;
  }

  update(status: WireStatus, options: { uncheckedText: string; weak?: string[]; spacing?: string[] }) {
    this.currentGaps = status.gaps;
    this.syncButtons(status);

    this.showDangers(status.dangers);

    this.elements.uncheckedEl.textContent = !status.checking && status.faultCount === 0 ? options.uncheckedText : '';
    (this.elements.uncheckedEl.parentElement as HTMLElement).hidden = !this.elements.uncheckedEl.textContent;

    if (options.weak) {
      this.elements.weakList.replaceChildren(
        ...options.weak.map(text => Object.assign(document.createElement('li'), { textContent: text })),
      );
    }

    if (options.spacing) {
      const notes = options.spacing;
      this.elements.spacingDetails.hidden = notes.length === 0;
      if (notes.length === 0) {
        this.elements.spacingDetails.open = false;
        this.elements.spacingSummary.textContent = '';
        this.elements.spacingList.replaceChildren();
      } else {
        this.elements.spacingSummary.textContent = `Spacing notes (${notes.length})`;
        this.elements.spacingList.replaceChildren(
          ...notes.map(text => Object.assign(document.createElement('li'), { textContent: text })),
        );
      }
    }

    this.renderFaults(status);
  }

  /** One line that stays visible while the circuit is unsafe; a tap opens every reason. The old text stays in place while the line slides away. */
  private showDangers(dangers: string[]) {
    const { dangerBox } = this.elements;
    const key = dangers.join('\n');
    if ((dangerBox.dataset.now ?? '') === key) return;
    dangerBox.dataset.now = key;
    dangerBox.hidden = dangers.length === 0;
    if (dangers.length === 0) {
      this.setDangerOpen(false);
      return;
    }
    const reasons = dangers.map(plainDisplayText);
    dangerBox.querySelector('#danger-first')!.textContent = reasons.length === 1 ? reasons[0] : `${reasons.length} reasons`;
    dangerBox.querySelector('ul')!.replaceChildren(
      ...reasons.map(text => Object.assign(document.createElement('li'), { textContent: text })),
    );
  }

  private setDangerOpen(open: boolean) {
    this.elements.dangerBox.querySelector('#danger-toggle')!.setAttribute('aria-expanded', String(open));
  }

  showPower(state: PowerPanelState | undefined) {
    const panel = this.elements.powerPanel;
    panel.replaceChildren();
    if (!state) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;

    if (state.whatItDoes) {
      const what = document.createElement('p');
      what.id = 'details-what-it-does';
      what.className = 'power-what-it-does';
      what.textContent = state.whatItDoes;
      panel.append(what);
    }

    if (state.selfPoweredNote) {
      const note = document.createElement('p');
      note.id = 'details-self-powered';
      note.className = 'power-self-note';
      note.textContent = state.selfPoweredNote;
      panel.append(note);
    }

    if (state.canSwitch && state.choices.length > 0) {
      const field = document.createElement('label');
      field.className = 'make-field';
      field.textContent = 'Power source';
      const select = document.createElement('select');
      select.id = 'details-power';
      select.disabled = Boolean(state.busy);
      for (const opt of state.choices) {
        select.append(new Option(opt.label, opt.id));
      }
      if (state.currentChoice && state.choices.some(o => o.id === state.currentChoice)) {
        select.value = state.currentChoice;
      }
      select.onchange = () => {
        state.onChoose(select.value as PowerChoiceId);
      };
      field.append(select);
      panel.append(field);
    }

    if (state.canAddProtection) {
      const protBtn = document.createElement('button');
      protBtn.type = 'button';
      protBtn.id = 'details-add-protection';
      protBtn.className = 'power-protect-btn';
      protBtn.textContent = 'Add a protection board';
      protBtn.disabled = Boolean(state.busy);
      protBtn.onclick = () => state.onAddProtection();
      panel.append(protBtn);
    }

    if (state.cmos555Note) {
      const cmos = document.createElement('p');
      cmos.className = 'power-note';
      cmos.textContent = state.cmos555Note;
      panel.append(cmos);
    }

    if (state.error) {
      const err = document.createElement('p');
      err.id = 'details-power-error';
      err.className = 'make-error';
      err.setAttribute('role', 'alert');
      err.textContent = state.error;
      panel.append(err);
    }

    const summary = document.createElement('p');
    summary.className = 'power-note';
    summary.textContent = state.summaryLine;
    panel.append(summary);
  }

  showPart(
    part: SpecPart | undefined,
    meta: PartMeta | undefined,
    options?: {
      canSwap?: boolean;
      onSwap?: () => void;
      canHeaderPins?: boolean;
      onToggleHeaderPins?: (enabled: boolean) => void;
      variantsEl?: HTMLElement;
    },
  ) {
    const box = this.elements.partBox;
    box.replaceChildren();
    if (!part) return;
    const label = part.label ?? part.id;
    const partName = meta?.name;
    const heading = partName && partName !== label ? `${label} — ${partName}` : label;
    const title = Object.assign(document.createElement('strong'), { textContent: heading });
    box.append(title);
    if (meta?.sub) {
      box.append(Object.assign(document.createElement('span'), { textContent: meta.sub }));
    }
    if (meta?.gap) {
      box.append(Object.assign(document.createElement('span'), { textContent: meta.gap }));
    }
    if (part.type === 'pwm-speed-board-1803bk') {
      box.append(Object.assign(document.createElement('span'), {
        textContent: 'Check the labels printed under your board before you solder.',
      }));
    } else if (part.type === 'n20-gearmotor') {
      box.append(Object.assign(document.createElement('span'), {
        textContent: 'No polarity on tab_a / tab_b: swap the two wires to reverse the motor.',
      }));
    } else if (part.type === 'cell18650-bare') {
      box.append(Object.assign(document.createElement('span'), {
        textContent: 'Bare 18650 cell: for holders only — never solder on the bare can. Use a factory-tabbed cell (cell18650-tabs) or a battery holder.',
      }));
    } else if (part.type.startsWith('cell18650-') || part.type === 'kc-batteryholder-18650' || part.type === 'holder-18650-open' || part.type === 'cell18650') {
      box.append(Object.assign(document.createElement('span'), {
        textContent: 'Use only cells with factory spot-welded tabs (never solder on the can itself). Put a fast fuse in the sleeved + lead right at the tab on an unprotected cell, or use the protected tabbed cell. Hot-glue in small dots on the middle of the wrap, not on the ends.',
      }));
    }
    if (options?.canHeaderPins && options.onToggleHeaderPins) {
      const label = document.createElement('label');
      label.className = 'part-headers-toggle';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.id = 'part-header-pins';
      checkbox.checked = Boolean(part.header_pins);
      checkbox.onchange = () => options.onToggleHeaderPins?.(checkbox.checked);
      const text = Object.assign(document.createElement('span'), { textContent: 'Header pins' });
      label.append(checkbox, text);
      box.append(label);
    }
    if (options?.variantsEl) {
      box.append(options.variantsEl);
    }
    if (options?.canSwap && options.onSwap) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'part-swap-btn';
      button.textContent = 'Swap part';
      button.onclick = options.onSwap;
      box.append(button);
    }
  }

  openForGap(gap: WireGap) {
    this.activeFaultIndex = gap.collapsed ? 0 : gap.index;
    this.setOpen(true);
    this.highlightActiveFault(true);
  }

  clearActiveFault() {
    this.activeFaultIndex = undefined;
    this.highlightActiveFault(false);
  }

  setFixedMessage(message: string) {
    this.elements.fixedEl.textContent = message;
  }

  private syncButtons(status: WireStatus) {
    const { fixButton, guideButton } = this.elements;
    fixButton.hidden = !status.showFixIt && !this.isFixing;
    fixButton.classList.toggle('primary', status.primaryAction === 'fix' || this.isFixing);
    guideButton.classList.toggle('primary', status.primaryAction === 'guide' && !this.isFixing);
  }

  private renderFaults(status: WireStatus) {
    const list = this.elements.faultsList;
    if (status.faultCount === 0) {
      this.activeFaultIndex = undefined;
      list.replaceChildren();
      return;
    }

    const faults = status.collapsed ? status.gaps[0].faults : status.gaps.map(gap => gap.faults[0]);
    const items = faults.map((fault, index) => {
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'fault-item';
      button.dataset.faultIndex = String(index);
      button.textContent = plainDisplayText(fault.text);
      button.onclick = () => {
        this.activeFaultIndex = index;
        this.highlightActiveFault(false);
        const gap: WireGap = status.collapsed
          ? { id: `fault-${index}`, index, count: 1, collapsed: false, label: fault.text, faults: [fault], at: fault.at, parts: [...fault.parts] }
          : (this.currentGaps[index] ?? status.gaps[0]);
        this.handlers.onSelectGap(gap);
      };
      li.append(button);
      return li;
    });

    list.replaceChildren(...items);
    if (this.activeFaultIndex !== undefined && this.activeFaultIndex >= faults.length) {
      this.activeFaultIndex = undefined;
    }
    this.highlightActiveFault(false);
  }

  private highlightActiveFault(scrollIntoView: boolean) {
    for (const button of this.elements.faultsList.querySelectorAll<HTMLButtonElement>('.fault-item')) {
      const active = this.activeFaultIndex !== undefined && Number(button.dataset.faultIndex) === this.activeFaultIndex;
      button.classList.toggle('active', active);
      if (active) {
        button.setAttribute('aria-current', 'true');
        if (scrollIntoView) button.scrollIntoView({ block: 'nearest' });
      } else {
        button.removeAttribute('aria-current');
      }
    }
  }

  private syncOpenAttributes() {
    this.elements.sheet.classList.toggle('open', this.openState);
    this.elements.sheet.hidden = !this.openState;
    this.elements.toggleButton.setAttribute('aria-expanded', String(this.openState));
  }
}
