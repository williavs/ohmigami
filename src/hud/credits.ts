// Short Credits sheet opened from More, listing the licences for public/lib/, public/parts/, and the font.
import type { CatalogEntry } from '../parts-library.ts';

export type CreditsElements = {
  sheet: HTMLElement;
  openButton: HTMLButtonElement;
  closeButton: HTMLButtonElement;
  summaryList?: HTMLUListElement;
};

export class CreditsSheet {
  private openState = false;

  constructor(
    private readonly elements: CreditsElements,
    private readonly onVisibilityChange: (open: boolean) => void,
  ) {
    this.elements.openButton.onclick = () => this.setOpen(!this.openState);
    this.elements.closeButton.onclick = () => this.setOpen(false);
    this.syncOpenAttributes();
  }

  get isOpen(): boolean {
    return this.openState;
  }

  setPartCredits(entries: readonly CatalogEntry[]) {
    const list = this.elements.summaryList;
    if (!list) return;
    const counts = new Map<string, number>();
    for (const entry of entries) {
      const credit = entry.credit?.trim() || 'Missing credit';
      counts.set(credit, (counts.get(credit) ?? 0) + 1);
    }
    const items = [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([credit, count]) =>
        Object.assign(document.createElement('li'), { textContent: `${credit} (${count} part${count === 1 ? '' : 's'})` }),
      );
    list.replaceChildren(...items);
  }

  setOpen(open: boolean) {
    if (this.openState === open) return;
    this.openState = open;
    this.syncOpenAttributes();
    this.onVisibilityChange(open);
  }

  private syncOpenAttributes() {
    this.elements.sheet.classList.toggle('open', this.openState);
    this.elements.sheet.hidden = !this.openState;
    this.elements.openButton.setAttribute('aria-expanded', String(this.openState));
  }
}
