// Parts Shelf sheet: browse all public/parts and public/lib parts with search, plain kind filter with counts,
// "Can be used now" switch (on by default), honest Works / Fits / Model only status, lazy 3D preview,
// "Use in Make your own" / "Add to this circuit" buttons, and swap actions.
import type { BlockOption } from '../generate/index.ts';
import type { RoomName } from '../hud/rooms.ts';
import {
  circuitsForPart,
  formatKindLabel,
  type CatalogEntry,
  type CircuitUsageEntry,
  type PartsCatalog,
  type UsageResolver,
} from '../parts-library.ts';
import type { PartMesh } from '../types.ts';
import { BASICS_GROUP_ID, HOBBY_BASICS_ORDER, isHobbyBasic } from '../wiring/basics.ts';
import type { CatalogWiringSummary, PartWiringInfo, SearchableItem } from '../wiring/index.ts';
import { PartPreview } from './preview.ts';

const PAGE_SIZE = 60;

type WiringModule = typeof import('../wiring/index.ts');

export type ShelfSwapAction = {
  label: string;
  onApply: () => void;
};

export type ShelfSheetElements = {
  sheet: HTMLElement;
  toggleButton: HTMLButtonElement;
  closeButton: HTMLButtonElement;
  countEl: HTMLElement;
  searchInput: HTMLInputElement;
  kindSelect: HTMLSelectElement;
  usableCheckbox?: HTMLInputElement;
  previewCanvas: HTMLCanvasElement;
  previewStatus: HTMLElement;
  detailBox: HTMLElement;
  listEl: HTMLElement;
};

export type ShelfSheetHandlers = {
  onVisibilityChange: (open: boolean) => void;
  loadMesh: (id: string) => Promise<PartMesh | undefined>;
  resolveHarnessType?: UsageResolver;
  getSwapActions?: (entry: CatalogEntry) => ShelfSwapAction[];
  onUseInMake?: (entry: CatalogEntry) => void;
  onAddToCircuit?: (entry: CatalogEntry) => void;
};

type ShelfRow = {
  entry: CatalogEntry;
  usableIn: string[];
  wiring?: PartWiringInfo;
  searchable?: SearchableItem;
  searchKey: string;
};

export class PartsShelfSheet {
  private openState = false;
  private selectedId: string | undefined;
  private visibleLimit = PAGE_SIZE;
  private filterIds: Set<string> | undefined;
  private filterHeading: string | undefined;
  private usableOnly = true;
  private previewRequestId = 0;
  private rows: ShelfRow[] = [];
  private rowsDirty = true;
  private wiringMod: WiringModule | undefined;
  private wiringSummary: CatalogWiringSummary | undefined;
  private wiringLoading: Promise<void> | undefined;
  private readonly preview: PartPreview;

  constructor(
    private readonly elements: ShelfSheetElements,
    private readonly catalog: PartsCatalog,
    private readonly blocks: readonly BlockOption[],
    private readyCircuits: readonly CircuitUsageEntry[],
    private readonly handlers: ShelfSheetHandlers,
  ) {
    this.preview = new PartPreview(this.elements.previewCanvas);

    this.elements.toggleButton.onclick = () => {
      if (this.openState) this.setOpen(false);
      else this.openAll();
    };
    this.elements.closeButton.onclick = () => this.setOpen(false);
    this.elements.searchInput.oninput = () => {
      this.visibleLimit = PAGE_SIZE;
      this.filterIds = undefined;
      this.filterHeading = undefined;
      this.renderList();
    };
    this.elements.kindSelect.onchange = () => {
      this.visibleLimit = PAGE_SIZE;
      this.filterIds = undefined;
      this.filterHeading = undefined;
      this.renderList();
    };
    if (this.elements.usableCheckbox) {
      this.elements.usableCheckbox.checked = this.usableOnly;
      this.elements.usableCheckbox.onchange = () => {
        this.usableOnly = Boolean(this.elements.usableCheckbox?.checked);
        this.visibleLimit = PAGE_SIZE;
        this.populateKinds();
        this.renderList();
      };
    }

    this.syncOpenAttributes();
  }

  get isOpen(): boolean {
    return this.openState;
  }

  setRoom(room: RoomName) {
    this.preview.setRoom(room);
  }

  setReadyCircuits(circuits: readonly CircuitUsageEntry[]) {
    this.readyCircuits = circuits;
    this.rowsDirty = true;
    if (this.openState) {
      this.rebuildRows();
      this.populateKinds();
      this.renderList();
    }
  }

  refreshActions() {
    if (!this.openState || !this.selectedId) return;
    const row = this.rows.find(item => item.entry.id === this.selectedId);
    if (row) this.renderDetail(row);
  }

  openAll() {
    this.filterIds = undefined;
    this.filterHeading = undefined;
    this.setOpen(true);
  }

  openForSwap(heading: string, candidateIds: string[]) {
    this.filterIds = new Set(candidateIds);
    this.filterHeading = heading;
    this.elements.searchInput.value = '';
    this.elements.kindSelect.value = '';
    this.visibleLimit = PAGE_SIZE;
    this.selectedId = candidateIds[0];
    this.setOpen(true);
  }

  setOpen(open: boolean) {
    const changed = this.openState !== open;
    this.openState = open;
    this.syncOpenAttributes();
    if (open) {
      if (this.rowsDirty) {
        this.rebuildRows();
        this.populateKinds();
      }
      this.ensureWiringLoaded().then(() => {
        if (this.openState) {
          this.rebuildRows();
          this.populateKinds();
          this.renderList();
        }
      }).catch(() => {});
      this.renderList();
      if (this.selectedId) this.selectPart(this.selectedId);
    }
    if (changed) this.handlers.onVisibilityChange(open);
  }

  private async ensureWiringLoaded(): Promise<void> {
    if (this.wiringMod) return;
    if (!this.wiringLoading) {
      this.wiringLoading = import('../wiring/index.ts').then(mod => {
        this.wiringMod = mod;
        this.wiringSummary = mod.classifyCatalog(this.catalog);
      });
    }
    await this.wiringLoading;
  }

  private isRowUsable(row: ShelfRow): boolean {
    if (row.entry.unprovenReason) return false;
    if (row.wiring) return row.wiring.status === 'works' || row.usableIn.length > 0;
    return isHobbyBasic(row.entry.id) || row.usableIn.length > 0;
  }

  private rebuildRows() {
    this.rows = this.catalog.entries.map(entry => {
      const usableIn = circuitsForPart(
        entry,
        this.blocks,
        this.readyCircuits,
        this.handlers.resolveHarnessType,
      );
      const wiring = this.wiringSummary?.byId[entry.id];
      const searchable = this.wiringMod
        ? this.wiringMod.buildSearchable(
            entry.name,
            entry.kind,
            entry.id,
            `${entry.subtitle ?? ''} ${wiring?.badge ?? ''} ${wiring?.reason ?? ''} ${usableIn.join(' ')}`,
          )
        : undefined;
      return {
        entry,
        usableIn,
        wiring,
        searchable,
        searchKey: `${entry.name} ${entry.subtitle ?? ''} ${entry.kind} ${entry.id} ${wiring?.badge ?? ''} ${usableIn.join(' ')}`.toLowerCase(),
      };
    });

    // Parts that work / fit a circuit always sort first, then decide, then model-only.
    const rank = (row: ShelfRow) => {
      if (this.isRowUsable(row)) return 0;
      if (row.wiring?.status === 'decide') return 1;
      return 2;
    };
    this.rows.sort((a, b) => {
      const rDiff = rank(a) - rank(b);
      if (rDiff !== 0) return rDiff;
      const kindCmp = formatKindLabel(a.entry.kind).localeCompare(formatKindLabel(b.entry.kind));
      if (kindCmp !== 0) return kindCmp;
      if (a.entry.source !== b.entry.source) return a.entry.source === 'parts' ? -1 : 1;
      return a.entry.name.localeCompare(b.entry.name);
    });
    this.rowsDirty = false;
  }

  private populateKinds() {
    const select = this.elements.kindSelect;
    const prev = select.value;
    const totalByKind = new Map<string, number>();
    const usableByKind = new Map<string, number>();
    let totalUsable = 0;
    let totalBasics = 0;
    let usableBasics = 0;
    for (const row of this.rows) {
      const k = row.entry.kind;
      const basic = isHobbyBasic(row.entry.id);
      totalByKind.set(k, (totalByKind.get(k) ?? 0) + 1);
      if (basic) totalBasics++;
      if (this.isRowUsable(row)) {
        totalUsable++;
        usableByKind.set(k, (usableByKind.get(k) ?? 0) + 1);
        if (basic) usableBasics++;
      }
    }
    select.replaceChildren(
      new Option(`All kinds (${this.usableOnly ? totalUsable : this.rows.length})`, ''),
      new Option(`Basics (${this.usableOnly ? usableBasics : totalBasics})`, BASICS_GROUP_ID),
    );
    for (const kind of this.catalog.kinds) {
      const shown = this.usableOnly ? (usableByKind.get(kind) ?? 0) : (totalByKind.get(kind) ?? 0);
      select.append(new Option(`${formatKindLabel(kind)} (${shown})`, kind));
    }
    if ([...select.options].some(opt => opt.value === prev)) {
      select.value = prev;
    }
  }

  private filteredRows(): ShelfRow[] {
    const query = this.elements.searchInput.value.trim();
    const kind = this.elements.kindSelect.value;
    const terms = query ? query.toLowerCase().split(/\s+/) : [];
    const mod = this.wiringMod;

    const matched: { row: ShelfRow; score: number }[] = [];
    for (const row of this.rows) {
      if (this.filterIds && !this.filterIds.has(row.entry.id)) continue;
      if (!this.filterIds && this.usableOnly && !this.isRowUsable(row)) continue;
      if (kind === BASICS_GROUP_ID) {
        if (!isHobbyBasic(row.entry.id)) continue;
      } else if (kind && row.entry.kind !== kind) {
        continue;
      }
      if (query) {
        if (mod && row.searchable) {
          const score = mod.matchQueryScore(row.searchable, query);
          if (!Number.isFinite(score)) continue;
          matched.push({ row, score });
        } else {
          if (!terms.every(term => row.searchKey.includes(term))) continue;
          const isNamed = terms.every(term => `${row.entry.name} ${row.entry.kind}`.toLowerCase().includes(term));
          matched.push({ row, score: isNamed ? 0 : 1 });
        }
      } else {
        matched.push({ row, score: 0 });
      }
    }
    if (query) {
      matched.sort((a, b) => a.score - b.score);
    } else if (kind === BASICS_GROUP_ID) {
      matched.sort((a, b) => (HOBBY_BASICS_ORDER.get(a.row.entry.id) ?? 9999) - (HOBBY_BASICS_ORDER.get(b.row.entry.id) ?? 9999));
    }
    return matched.map(item => item.row);
  }

  private renderList() {
    const matches = this.filteredRows();
    const counts = this.wiringSummary?.counts;
    this.elements.countEl.textContent = counts
      ? `${matches.length} of ${counts.total} (${counts.works} ready to wire)`
      : `${matches.length} of ${this.rows.length}`;

    if (!this.selectedId || !matches.some(row => row.entry.id === this.selectedId)) {
      this.selectedId = matches[0]?.entry.id;
      if (this.selectedId) this.selectPart(this.selectedId);
      else this.clearSelection();
    } else {
      const current = matches.find(row => row.entry.id === this.selectedId);
      if (current) this.renderDetail(current);
    }

    const fragment = document.createDocumentFragment();
    if (this.filterHeading) {
      const banner = document.createElement('div');
      banner.className = 'shelf-filter-banner';
      const label = document.createElement('span');
      label.textContent = this.filterHeading;
      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'shelf-clear-filter';
      clearBtn.textContent = 'Show all parts';
      clearBtn.onclick = () => {
        this.filterIds = undefined;
        this.filterHeading = undefined;
        this.renderList();
      };
      banner.append(label, clearBtn);
      fragment.append(banner);
    }

    if (matches.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'shelf-empty';
      empty.textContent = 'No parts match that search.';
      fragment.append(empty);
      this.elements.listEl.replaceChildren(fragment);
      return;
    }

    const shown = matches.slice(0, this.visibleLimit);
    for (const row of shown) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'shelf-item';
      button.dataset.partId = row.entry.id;
      const active = row.entry.id === this.selectedId;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));

      const name = document.createElement('span');
      name.className = 'shelf-item-name';
      name.textContent = row.entry.name;

      const meta = document.createElement('span');
      meta.className = 'shelf-item-meta';
      const subText = row.entry.subtitle ?? formatKindLabel(row.entry.kind);
      const statusText = row.wiring
        ? row.wiring.badge
        : row.usableIn.length > 0
          ? `Fits ${row.usableIn.slice(0, 2).join(', ')}`
          : 'Model only';
      meta.textContent = this.isRowUsable(row) ? subText : `${subText} · ${statusText}`;
      if (this.isRowUsable(row)) meta.classList.add('usable');

      button.append(name, meta);
      button.onclick = () => this.selectPart(row.entry.id);
      fragment.append(button);
    }

    if (matches.length > shown.length) {
      const remaining = matches.length - shown.length;
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'shelf-more';
      more.textContent = `Show more (${remaining} remaining)`;
      more.onclick = () => {
        this.visibleLimit += PAGE_SIZE;
        this.renderList();
      };
      fragment.append(more);
    }

    this.elements.listEl.replaceChildren(fragment);
  }

  private clearSelection() {
    this.preview.clear();
    this.elements.previewStatus.textContent = 'No part selected.';
    this.elements.detailBox.replaceChildren();
  }

  private selectPart(id: string) {
    this.selectedId = id;
    const row = this.rows.find(item => item.entry.id === id);
    if (!row) return;

    for (const button of this.elements.listEl.querySelectorAll<HTMLButtonElement>('.shelf-item')) {
      const active = button.dataset.partId === id;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }

    this.renderDetail(row);
    const requestId = ++this.previewRequestId;
    this.elements.previewStatus.textContent = 'Loading 3D preview';
    this.handlers.loadMesh(id).then(mesh => {
      if (requestId !== this.previewRequestId) return;
      if (!mesh) {
        this.preview.clear();
        this.elements.previewStatus.textContent = '3D mesh could not be loaded.';
        return;
      }
      this.preview.show(mesh);
      this.elements.previewStatus.textContent = 'Drag the picture to turn it.';
    }).catch(error => {
      if (requestId !== this.previewRequestId) return;
      this.elements.previewStatus.textContent = `Could not load mesh: ${error instanceof Error ? error.message : String(error)}`;
    });
  }

  private renderDetail(row: ShelfRow) {
    const { entry, usableIn, wiring } = row;
    const box = this.elements.detailBox;
    box.replaceChildren();

    const title = document.createElement('strong');
    title.className = 'shelf-detail-name';
    title.textContent = entry.name;

    box.append(title);

    if (entry.subtitle) {
      const sub = document.createElement('p');
      sub.className = 'shelf-detail-line';
      sub.textContent = entry.subtitle;
      box.append(sub);
    }

    const specs = document.createElement('p');
    specs.className = 'shelf-detail-line';
    const pinCount = entry.meta.pins.length;
    const pinPreview = entry.meta.pins.slice(0, 6).map(([pin]) => pin).join(', ');
    specs.textContent = `${formatKindLabel(entry.kind)}, ${pinCount} connection${pinCount === 1 ? '' : 's'}${pinCount ? ` (${pinPreview}${pinCount > 6 ? `, +${pinCount - 6} more` : ''})` : ''}`;

    const usage = document.createElement('p');
    const usable = this.isRowUsable(row);
    usage.className = usable ? 'shelf-detail-usage usable' : 'shelf-detail-usage';
    if (wiring) {
      usage.textContent = wiring.status === 'works' ? wiring.reason : `${wiring.badge}: ${wiring.reason}`;
    } else if (usableIn.length > 0) {
      usage.textContent = `Can be used in: ${usableIn.join(', ')}.`;
    } else if (entry.unprovenReason) {
      usage.textContent = `Model only (${entry.unprovenReason}).`;
    } else {
      usage.textContent = 'Model only.';
    }

    box.append(specs, usage);

    if (wiring?.choices && wiring.choices.length > 0) {
      const choiceRow = document.createElement('div');
      choiceRow.className = 'shelf-choice-row';
      for (const choiceId of wiring.choices) {
        const target = this.catalog.byId[choiceId];
        if (!target) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'shelf-choice-btn';
        btn.textContent = target.name;
        btn.onclick = () => {
          this.elements.searchInput.value = target.name;
          this.elements.kindSelect.value = '';
          this.usableOnly = true;
          if (this.elements.usableCheckbox) this.elements.usableCheckbox.checked = true;
          this.visibleLimit = PAGE_SIZE;
          this.populateKinds();
          this.selectedId = choiceId;
          this.renderList();
          this.selectPart(choiceId);
        };
        choiceRow.append(btn);
      }
      if (choiceRow.childElementCount > 0) box.append(choiceRow);
    }

    if (usableIn.length > 0) {
      const fits = document.createElement('p');
      fits.className = 'shelf-detail-line';
      fits.textContent = `Fits examples: ${usableIn.slice(0, 4).join(', ')}${usableIn.length > 4 ? ` +${usableIn.length - 4}` : ''}.`;
      box.append(fits);
    }

    const actionWrap = document.createElement('div');
    actionWrap.className = 'shelf-swap-actions';

    if (wiring?.status === 'works' && this.handlers.onUseInMake) {
      const useBtn = document.createElement('button');
      useBtn.type = 'button';
      useBtn.className = 'primary shelf-use-btn';
      useBtn.textContent = 'Use in Make your own';
      useBtn.onclick = () => this.handlers.onUseInMake?.(entry);
      actionWrap.append(useBtn);
    }

    if (wiring?.status === 'works' && this.handlers.onAddToCircuit) {
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'shelf-add-btn';
      addBtn.textContent = 'Add to this circuit';
      addBtn.onclick = () => this.handlers.onAddToCircuit?.(entry);
      actionWrap.append(addBtn);
    }

    const swapActions = this.handlers.getSwapActions?.(entry) ?? [];
    for (const action of swapActions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'shelf-swap-btn';
      button.textContent = action.label;
      button.onclick = action.onApply;
      actionWrap.append(button);
    }

    if (actionWrap.childElementCount > 0) {
      box.append(actionWrap);
    }

    if (entry.credit) {
      const credit = document.createElement('p');
      credit.className = 'shelf-detail-credit';
      credit.textContent = entry.credit;
      box.append(credit);
    }
  }

  private syncOpenAttributes() {
    this.elements.sheet.classList.toggle('open', this.openState);
    this.elements.sheet.hidden = !this.openState;
    this.elements.toggleButton.setAttribute('aria-expanded', String(this.openState));
  }
}
