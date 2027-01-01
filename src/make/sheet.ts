// Unified Quick-Add Parts Picker for both "Make your own" and "Parts" (add to this circuit),
// plus Swap mode and quiet links to "Start from an example" and "Things that move".
import {
  listOptions,
  type GenerateOk,
  type OptionCatalog,
  type Wish,
} from '../generate/index.ts';
import type { RoomName } from '../hud/rooms.ts';
import type { PartsCatalog } from '../parts-library.ts';
import type { PartMesh, Parts, Spec } from '../types.ts';
import type {
  CatalogWiringSummary,
  PickItem,
  WirePlanOk,
  WirePlanRefusal,
  WiringProgram,
} from '../wiring/index.ts';
import {
  initialKineticChoice,
  renderExamplesView,
  renderMovingView,
  type KineticChoiceState,
} from './examples-view.ts';
import {
  PICKER_KINDS,
  buildPartFamilies,
  buildPartSearchIndex,
  findFamilyForPart,
  loadRecentFamilies,
  orderUsualFamilies,
  recordFamilyUse,
  searchPickerTiles,
  type PartFamily,
  type PartSearchIndex,
  type PickerKindId,
} from './families.ts';
import { ModelOnlyView } from './more-view.ts';
import {
  renderPickedTray,
  renderTileGrid,
  type GridTileSpec,
  type TrayItem,
  type VariantDrawerState,
} from './picker-grid.ts';
import { bindPhoneSheetDrag } from './sheet-drag.ts';
import { initialMakeState, type MakeState } from './state.ts';
import { ThumbnailCache } from './thumbnails.ts';

/** Maps legacy harness part types from block examples to real public/lib equivalents when loading into the picker. */
const EXAMPLE_TO_LIB: Readonly<Record<string, string>> = {
  resistor: 'kc-r-axial-din0207-l6-3m',
  led: 'kc-led-d5-0mm',
  cerc: 'kc-c-disc-d5-0mm-w2-5mm',
  ecap: 'kc-cp-radial-d5-0mm-p2-5',
  diode: 'kc-1n4007',
  pot: 'af-562-pot-10k',
  button: 'kc-sw-push-6mm',
  speaker: 'kc-12x9-5rm7-6',
  power: 'af-4090-usbc-breakout',
  pico: 'kc-pico-2-w',
  st7789: 'af-4313-tft-1-3',
  inmp441: 'af-6049-i2s-mic',
  charger: 'af-2465-powerboost-1000c',
};

const LIVE_DEBOUNCE_MS = 60;

type WiringModule = typeof import('../wiring/index.ts');

export type PickerMode = 'make' | 'add' | 'swap';
export type PickerView = 'parts' | 'examples' | 'moving';
export type ActiveFilter = 'usual' | PickerKindId | 'more';

export type MakeSheetElements = {
  sheet: HTMLElement;
  toggleButton: HTMLButtonElement;
  partsButton: HTMLButtonElement;
  closeButton: HTMLButtonElement;
  dragHandle: HTMLButtonElement;
  titleEl: HTMLElement;
  searchInput: HTMLInputElement;
  body: HTMLElement;
  tray: HTMLElement;
};

export type MakeSheetHandlers = {
  isPhone: () => boolean;
  loadMesh: (id: string) => Promise<PartMesh | undefined>;
  onVisibilityChange: (open: boolean, mode: PickerMode) => void;
  onHeightChange?: () => void;
  onMake: (wish: Wish, generated: GenerateOk) => void;
  onMakeKinetic?: (spec: Spec, slug: string) => void;
  /** Debounced live wiring for Make mode (returns refusal if planner declined). */
  onLiveMake: (picks: PickItem[], options: { resistorValue?: string }) => Promise<WirePlanOk | WirePlanRefusal | undefined>;
  /** Clears Make mode back to the scene before Make started (when last item is removed). */
  onClearMake: () => void;
  /** Immediate 1-tap add to existing circuit ("Parts" button). */
  onAddToCurrent: (typeId: string, options: { resistorValue?: string }) => Promise<WirePlanOk | WirePlanRefusal | undefined>;
  /** Removes one instance of a part type from the existing circuit. */
  onRemoveFromCurrent: (typeId: string) => Promise<WirePlanOk | WirePlanRefusal | undefined>;
  /** Swaps the most recently added part in the existing circuit to a variant. */
  onSwapCurrentVariant: (fromTypeId: string, toTypeId: string) => Promise<void>;
  /** Updates resistor label on the active circuit when the user chooses a value chip. */
  onSetResistorValue: (value: string) => void;
  /** Applies a 1-tap swap in Swap mode. */
  onApplySwap: (targetPartId: string, newTypeId: string) => Promise<void>;
  /** Current circuit part counts (used in Add mode so badges reflect what is already standing). */
  getCurrentCircuitPartCounts?: () => Map<string, number>;
};

export class MakeSheet {
  private openState = false;
  private mode: PickerMode = 'make';
  private view: PickerView = 'parts';
  private activeFilter: ActiveFilter = 'usual';
  private query = '';
  private busy = false;
  private busyMessage = '';
  private nextKey = 2;

  private readonly optionCatalog: OptionCatalog;
  private state: MakeState;
  private kineticChoice: KineticChoiceState = initialKineticChoice();
  private readonly thumbnails: ThumbnailCache;
  private readonly moreView: ModelOnlyView;
  private readonly phoneDrag: ReturnType<typeof bindPhoneSheetDrag>;

  // Lazy-loaded wiring catalog & family index
  private wiringMod: WiringModule | undefined;
  private wiringLoading: Promise<void> | undefined;
  private wiringSummary: CatalogWiringSummary | undefined;
  private families: PartFamily[] = [];
  private partIndex: PartSearchIndex[] = [];
  private recentFamilies: string[] = loadRecentFamilies();

  // Make mode picked pile & optional variant drawer
  private picks = new Map<string, number>();
  private addedSessionPicks = new Map<string, number>();
  private drawer: VariantDrawerState | undefined;
  private preferredResistorValue = 'Auto';
  private lastError: WirePlanRefusal | undefined;
  private lastProgram: WiringProgram | null = null;
  private swapContext: { partId: string; heading: string; candidateIds: string[] } | undefined;

  // Debounce + cleanup handles
  private debounceTimer: number | undefined;
  private thumbCleanups: (() => void)[] = [];
  private contentEl: HTMLElement | undefined;
  private kindStripEl: HTMLElement | undefined;
  private statusEl: HTMLElement | undefined;

  constructor(
    private readonly elements: MakeSheetElements,
    private readonly partsCatalog: PartsCatalog,
    private readonly handlers: MakeSheetHandlers,
  ) {
    this.optionCatalog = listOptions(partsCatalog.metas);
    this.state = initialMakeState(this.optionCatalog);
    this.nextKey = this.state.blocks.length + 1;
    this.thumbnails = new ThumbnailCache(handlers.loadMesh);
    this.moreView = new ModelOnlyView(partsCatalog, this.thumbnails, {
      loadMesh: handlers.loadMesh,
      onChooseWorkingPart: partId => {
        this.activeFilter = 'usual';
        this.query = '';
        this.elements.searchInput.value = '';
        this.handleTileAdd(partId);
        this.renderBody();
      },
    });

    this.phoneDrag = bindPhoneSheetDrag(this.elements.sheet, this.elements.dragHandle, {
      isPhone: handlers.isPhone,
      onHeightChange: handlers.onHeightChange,
      onClose: () => this.setOpen(false),
    });

    this.elements.toggleButton.onclick = () => {
      if (this.openState && this.mode === 'make') this.setOpen(false);
      else this.openInMode('make');
    };
    this.elements.partsButton.onclick = () => {
      if (this.openState && this.mode === 'add') this.setOpen(false);
      else this.openInMode('add');
    };
    this.elements.closeButton.onclick = () => this.setOpen(false);

    this.elements.searchInput.oninput = () => {
      this.query = this.elements.searchInput.value;
      if (this.view !== 'parts') this.view = 'parts';
      this.drawer = undefined;
      this.moreView.resetLimit();
      this.renderGridAndStatus();
    };
    this.elements.searchInput.onkeydown = event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.addFirstVisibleResult();
      } else if (event.key === 'Escape' && this.query) {
        event.preventDefault();
        event.stopPropagation();
        this.query = '';
        this.elements.searchInput.value = '';
        this.renderGridAndStatus();
      }
    };

    this.syncOpenAttributes();
  }

  private get parts(): Parts {
    return this.partsCatalog.metas;
  }

  get isOpen(): boolean {
    return this.openState;
  }

  get currentMode(): PickerMode {
    return this.mode;
  }

  getFamilies(): readonly PartFamily[] {
    return this.families;
  }

  findFamily(partId: string): PartFamily | undefined {
    return findFamilyForPart(this.families, partId);
  }

  setRoom(room: RoomName) {
    this.moreView.setRoom(room);
  }

  /** Quietly preloads wiring metadata and the 16 Usual real-model thumbnails after page boot. */
  prewarm() {
    this.ensureWiringLoaded().catch(() => {});
  }

  getPicksSnapshot(): [string, number][] {
    return [...this.picks.entries()];
  }

  /** Syncs the picker's badges and bottom tray after an Undo or Redo in main.ts. */
  syncPicks(snapshot: [string, number][] | undefined) {
    this.clearDebounce();
    if (snapshot !== undefined) {
      this.picks = new Map(snapshot);
    }
    this.lastError = undefined;
    if (this.openState && this.view === 'parts') {
      this.renderGridAndStatus();
      this.renderTray();
    }
  }

  openInMode(nextMode: PickerMode) {
    this.mode = nextMode;
    this.view = 'parts';
    this.activeFilter = 'usual';
    this.lastError = undefined;
    if (nextMode !== 'swap') this.swapContext = undefined;
    if (nextMode === 'add') {
      this.addedSessionPicks.clear();
    }
    this.drawer = undefined;
    this.query = '';
    this.elements.searchInput.value = '';
    this.syncHeader();
    if (!this.openState) {
      this.setOpen(true);
    } else {
      this.syncOpenAttributes();
      this.renderBody();
      this.focusSearchOnDesktop();
    }
  }

  openForSwap(partId: string, heading: string, candidateIds: string[]) {
    this.swapContext = { partId, heading, candidateIds };
    this.openInMode('swap');
  }

  openMovingTab() {
    this.mode = 'make';
    this.view = 'moving';
    this.syncHeader();
    if (!this.openState) {
      this.setOpen(true);
    } else {
      this.renderBody();
    }
  }

  openWithPart(typeId: string) {
    this.openInMode('make');
    this.handleTileAdd(typeId);
  }

  setOpen(open: boolean) {
    if (this.openState === open) return;
    this.openState = open;
    if (!open) {
      this.clearThumbCleanups();
      this.phoneDrag.reset();
    }
    this.syncOpenAttributes();
    this.syncHeader();
    if (open) {
      this.phoneDrag.reset();
      this.ensureWiringLoaded().then(() => {
        if (this.openState) this.renderBody();
      }).catch(() => {
        if (this.openState) this.renderBody();
      });
      this.renderBody();
      this.focusSearchOnDesktop();
    }
    this.handlers.onVisibilityChange(open, this.mode);
  }

  setBusy(busy: boolean, message = '') {
    this.busy = busy;
    this.busyMessage = message;
    if (this.openState) {
      if (this.view === 'parts') this.renderStatus();
      else this.renderBody();
    }
  }

  showLastWiring(planned: WirePlanOk) {
    this.lastError = undefined;
    this.lastProgram = planned.program;
    if (this.openState && this.view === 'parts') {
      this.renderStatus();
      this.renderTray();
    }
  }

  async ensureWiringLoaded(): Promise<void> {
    if (this.wiringMod) return;
    if (!this.wiringLoading) {
      this.wiringLoading = import('../wiring/index.ts').then(mod => {
        this.wiringMod = mod;
        this.wiringSummary = mod.classifyCatalog(this.partsCatalog);
        this.families = buildPartFamilies(this.partsCatalog, this.wiringSummary);
        this.partIndex = buildPartSearchIndex(this.families, this.partsCatalog, this.wiringSummary);
        const usualEntries = orderUsualFamilies(this.families, this.recentFamilies)
          .map(f => this.partsCatalog.byId[f.defaultId])
          .filter((e): e is NonNullable<typeof e> => Boolean(e));
        this.thumbnails.prewarm(usualEntries);
      });
    }
    await this.wiringLoading;
  }

  private focusSearchOnDesktop() {
    if (this.handlers.isPhone() || this.view !== 'parts' || this.mode === 'swap') return;
    this.elements.searchInput.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      if (this.openState && !this.handlers.isPhone() && this.view === 'parts' && this.mode !== 'swap') {
        this.elements.searchInput.focus({ preventScroll: true });
      }
    });
  }

  private syncOpenAttributes() {
    this.elements.sheet.classList.toggle('open', this.openState);
    this.elements.sheet.hidden = !this.openState;
    this.elements.sheet.dataset.pickerMode = this.mode;
    this.elements.toggleButton.setAttribute('aria-expanded', String(this.openState && this.mode === 'make'));
    this.elements.partsButton.setAttribute('aria-expanded', String(this.openState && this.mode === 'add'));
  }

  private syncHeader() {
    if (this.mode === 'swap' && this.swapContext) {
      this.elements.titleEl.textContent = this.swapContext.heading;
    } else if (this.mode === 'add') {
      this.elements.titleEl.textContent = 'Add a part';
    } else {
      this.elements.titleEl.textContent = 'Make your own';
    }
    const hideSearch = this.view !== 'parts' || this.mode === 'swap';
    this.elements.searchInput.hidden = hideSearch;
  }

  private clearThumbCleanups() {
    for (const fn of this.thumbCleanups) fn();
    this.thumbCleanups = [];
  }

  private clearDebounce() {
    if (this.debounceTimer !== undefined) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }
  }

  private renderBody() {
    this.clearThumbCleanups();
    const body = this.elements.body;
    body.replaceChildren();
    this.contentEl = undefined;
    this.kindStripEl = undefined;
    this.statusEl = undefined;
    this.syncHeader();

    if (this.view === 'moving') {
      this.elements.tray.hidden = true;
      body.append(renderMovingView({
        choice: this.kineticChoice,
        busy: this.busy,
        onChange: next => {
          this.kineticChoice = next;
          this.renderBody();
        },
        onBack: () => {
          this.view = 'parts';
          this.renderBody();
          this.focusSearchOnDesktop();
        },
        onMakeKinetic: this.handlers.onMakeKinetic,
      }));
      return;
    }

    if (this.view === 'examples') {
      this.elements.tray.hidden = true;
      body.append(renderExamplesView({
        state: this.state,
        optionCatalog: this.optionCatalog,
        parts: this.parts,
        busy: this.busy,
        busyMessage: this.busyMessage,
        nextKey: () => this.nextKey++,
        onUpdateState: fn => {
          this.state = fn(this.state);
          this.renderBody();
        },
        getState: () => this.state,
        onBack: () => {
          this.view = 'parts';
          this.renderBody();
          this.focusSearchOnDesktop();
        },
        onMake: this.handlers.onMake,
        onEditInPicker: spec => this.loadExampleIntoPicker(spec),
      }));
      return;
    }

    if (!this.wiringMod || !this.wiringSummary) {
      const loading = document.createElement('p');
      loading.className = 'make-summary';
      loading.textContent = 'Loading parts';
      body.append(loading);
      this.elements.tray.hidden = true;
      return;
    }

    if (this.mode === 'swap' && this.swapContext) {
      this.renderSwapBody(body);
      return;
    }

    const kindStrip = document.createElement('div');
    kindStrip.className = 'kind-strip';
    kindStrip.setAttribute('role', 'tablist');
    kindStrip.setAttribute('aria-label', 'Part kinds');
    this.kindStripEl = kindStrip;
    this.renderKindStrip();

    const status = document.createElement('div');
    status.className = 'picker-status';
    this.statusEl = status;

    const content = document.createElement('div');
    content.className = 'picker-content';
    this.contentEl = content;

    body.append(kindStrip, status, content);
    this.renderGridAndStatus();
    this.renderTray();
  }

  private renderSwapBody(body: HTMLElement) {
    const ctx = this.swapContext!;
    this.elements.tray.hidden = true;

    const note = document.createElement('p');
    note.className = 'more-note';
    note.textContent = 'Tap a matching part to swap it in place.';

    const grid = document.createElement('div');
    grid.className = 'picker-grid';
    const tiles: GridTileSpec[] = ctx.candidateIds
      .map(id => this.partsCatalog.byId[id])
      .filter((e): e is NonNullable<typeof e> => Boolean(e))
      .map(entry => ({
        familyId: findFamilyForPart(this.families, entry.id)?.id ?? entry.kind,
        partId: entry.id,
        label: entry.name,
        count: 0,
      }));

    renderTileGrid({
      container: grid,
      tiles,
      catalog: this.partsCatalog,
      thumbnails: this.thumbnails,
      columns: 4,
      callbacks: {
        onAdd: tile => {
          this.handlers.onApplySwap(ctx.partId, tile.partId).then(() => {
            this.setOpen(false);
          }).catch(err => {
            this.lastError = { ok: false, error: err instanceof Error ? err.message : String(err) };
            this.renderStatus();
          });
        },
        onRemove: () => {},
        onChooseVariant: () => {},
        onChooseResistorValue: () => {},
        onDismissVariants: () => {},
      },
      onCleanup: fn => this.thumbCleanups.push(fn),
    });

    const browseBtn = document.createElement('button');
    browseBtn.type = 'button';
    browseBtn.className = 'picker-quiet-link';
    browseBtn.textContent = 'Browse all parts';
    browseBtn.onclick = () => this.openInMode('add');

    body.append(note, grid, browseBtn);
  }

  private renderKindStrip() {
    const strip = this.kindStripEl;
    if (!strip) return;
    strip.replaceChildren();

    const chips: { id: ActiveFilter; label: string }[] = [
      { id: 'usual', label: 'Usual' },
      ...PICKER_KINDS,
      { id: 'more', label: 'More' },
    ];

    for (const item of chips) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'kind-chip';
      btn.dataset.kindChip = item.id;
      btn.setAttribute('role', 'tab');
      const active = this.activeFilter === item.id && !this.query.trim();
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
      btn.textContent = item.label;
      btn.onclick = () => {
        this.activeFilter = item.id;
        this.query = '';
        this.elements.searchInput.value = '';
        this.drawer = undefined;
        this.moreView.resetLimit();
        this.renderKindStrip();
        this.renderGridAndStatus();
      };
      strip.append(btn);
    }
  }

  private countForFamily(family: PartFamily): number {
    const source = this.activeCountMap();
    let total = 0;
    for (const v of family.variants) total += source.get(v.id) ?? 0;
    return total;
  }

  private activePartForFamily(family: PartFamily): string {
    if (this.drawer && this.drawer.family.id === family.id) return this.drawer.activePartId;
    const source = this.activeCountMap();
    for (const v of family.variants) {
      if ((source.get(v.id) ?? 0) > 0) return v.id;
    }
    return family.defaultId;
  }

  private activeCountMap(): Map<string, number> {
    if (this.mode === 'make') return this.picks;
    return this.handlers.getCurrentCircuitPartCounts?.() ?? this.addedSessionPicks;
  }

  private visibleTiles(): GridTileSpec[] {
    const q = this.query.trim();
    if (q) {
      const hits = searchPickerTiles(this.families, this.partIndex, q, 24);
      const counts = this.activeCountMap();
      return hits.map(hit => {
        const family = this.families.find(f => f.id === hit.familyId);
        const exactCount = counts.get(hit.partId) ?? 0;
        return {
          familyId: hit.familyId,
          partId: hit.partId,
          label: hit.label,
          count: exactCount,
          family,
        };
      });
    }

    const list = this.activeFilter === 'usual'
      ? orderUsualFamilies(this.families, this.recentFamilies)
      : this.families.filter(f => f.kind === this.activeFilter);

    return list.map(family => ({
      familyId: family.id,
      partId: this.activePartForFamily(family),
      label: family.name,
      count: this.countForFamily(family),
      family,
    }));
  }

  private renderGridAndStatus() {
    this.renderStatus();
    const content = this.contentEl;
    if (!content || !this.wiringSummary) return;
    this.clearThumbCleanups();
    content.replaceChildren();

    if (this.activeFilter === 'more' && !this.query.trim()) {
      const moreWrap = document.createElement('div');
      moreWrap.className = 'more-wrap';
      this.moreView.render(moreWrap, this.wiringSummary, '', fn => this.thumbCleanups.push(fn));
      content.append(moreWrap);
      return;
    }

    if (this.activeFilter === 'more' && this.query.trim()) {
      const moreWrap = document.createElement('div');
      moreWrap.className = 'more-wrap';
      this.moreView.render(moreWrap, this.wiringSummary, this.query, fn => this.thumbCleanups.push(fn));
      content.append(moreWrap);
      return;
    }

    const grid = document.createElement('div');
    grid.className = 'picker-grid';
    const tiles = this.visibleTiles();

    renderTileGrid({
      container: grid,
      tiles,
      catalog: this.partsCatalog,
      thumbnails: this.thumbnails,
      drawer: this.drawer,
      columns: 4,
      callbacks: {
        onAdd: tile => this.handleTileAdd(tile.partId, tile.family),
        onRemove: tile => this.handleTileRemove(tile.partId, tile.family),
        onChooseVariant: (family, fromId, toId) => this.handleChooseVariant(family, fromId, toId),
        onChooseResistorValue: val => this.handleChooseResistorValue(val),
        onDismissVariants: () => {
          this.drawer = undefined;
          this.renderGridAndStatus();
        },
      },
      onCleanup: fn => this.thumbCleanups.push(fn),
    });

    content.append(grid);

    // Quiet secondary links sit cleanly below the tiles (never pushing the grid down).
    if (!this.query.trim()) {
      const links = document.createElement('div');
      links.className = 'picker-quiet-links';

      const exLink = document.createElement('button');
      exLink.type = 'button';
      exLink.className = 'picker-quiet-link';
      exLink.dataset.makeTab = 'examples';
      exLink.textContent = 'Start from an example';
      exLink.onclick = () => {
        this.view = 'examples';
        this.renderBody();
      };

      const moveLink = document.createElement('button');
      moveLink.type = 'button';
      moveLink.className = 'picker-quiet-link';
      moveLink.dataset.makeTab = 'moving';
      moveLink.textContent = 'Things that move';
      moveLink.onclick = () => {
        this.view = 'moving';
        this.renderBody();
      };

      links.append(exLink, moveLink);
      content.append(links);
    }
  }

  private renderStatus() {
    const box = this.statusEl;
    if (!box) return;
    box.replaceChildren();

    if (this.lastError) {
      const errEl = document.createElement('p');
      errEl.className = 'make-error';
      errEl.setAttribute('role', 'alert');
      errEl.textContent = this.lastError.error;
      box.append(errEl);

      const quickRow = document.createElement('div');
      quickRow.className = 'pick-quick-row';
      if (this.lastError.suggestedBoard) {
        const addPico = document.createElement('button');
        addPico.type = 'button';
        addPico.className = 'pick-suggest-btn';
        addPico.textContent = 'Add Pico 2 W';
        addPico.onclick = () => this.handleTileAdd('kc-pico-2-w');
        quickRow.append(addPico);
      }
      if (this.lastError.closestPicks && this.lastError.closestPicks.length > 0) {
        const closest = this.lastError.closestPicks;
        const useClosest = document.createElement('button');
        useClosest.type = 'button';
        useClosest.className = 'pick-suggest-btn';
        useClosest.textContent = 'Use closest pile that fits';
        useClosest.onclick = () => {
          this.picks.clear();
          for (const item of closest) this.picks.set(item.type, item.count);
          this.lastError = undefined;
          this.scheduleLiveMake();
          this.renderGridAndStatus();
          this.renderTray();
        };
        quickRow.append(useClosest);
      }
      if (quickRow.childElementCount > 0) box.append(quickRow);
      return;
    }

    if (this.busy && this.busyMessage) {
      const prog = document.createElement('p');
      prog.className = 'make-progress';
      prog.setAttribute('role', 'status');
      prog.textContent = this.busyMessage;
      box.append(prog);
    }
  }

  private renderTray() {
    const source = this.mode === 'make' ? this.picks : this.addedSessionPicks;
    const items: TrayItem[] = [];
    for (const [partId, count] of source.entries()) {
      if (count <= 0) continue;
      const entry = this.partsCatalog.byId[partId];
      items.push({
        partId,
        label: entry?.name ?? partId,
        count,
      });
    }

    renderPickedTray({
      tray: this.elements.tray,
      items,
      showClear: this.mode === 'make' && items.length > 0,
      program: this.mode === 'make' ? this.lastProgram : null,
      onSelectItem: partId => {
        const family = findFamilyForPart(this.families, partId);
        if (family && (family.variants.length > 1 || family.resistorValues)) {
          this.drawer = {
            family,
            activePartId: partId,
            resistorValue: family.resistorValues ? this.preferredResistorValue : undefined,
          };
          if (this.activeFilter === 'more') this.activeFilter = 'usual';
          this.renderGridAndStatus();
        }
      },
      onRemoveOne: partId => this.handleTileRemove(partId),
      onClear: () => {
        this.clearDebounce();
        this.picks.clear();
        this.drawer = undefined;
        this.lastError = undefined;
        this.lastProgram = null;
        this.renderGridAndStatus();
        this.renderTray();
        this.handlers.onClearMake();
      },
    });
  }

  private addFirstVisibleResult() {
    if (this.activeFilter === 'more') return;
    const tiles = this.visibleTiles();
    if (tiles.length === 0) return;
    this.handleTileAdd(tiles[0].partId, tiles[0].family);
  }

  private handleTileAdd(partId: string, familyHint?: PartFamily) {
    const family = familyHint ?? findFamilyForPart(this.families, partId);
    if (family) {
      this.recentFamilies = recordFamilyUse(family.id);
    }

    this.lastError = undefined;
    if (family && (family.variants.length > 1 || family.resistorValues)) {
      this.drawer = {
        family,
        activePartId: partId,
        resistorValue: family.resistorValues ? this.preferredResistorValue : undefined,
      };
    } else {
      this.drawer = undefined;
    }

    if (this.mode === 'make') {
      const next = Math.min(20, (this.picks.get(partId) ?? 0) + 1);
      this.picks.set(partId, next);
      this.renderGridAndStatus();
      this.renderTray();
      this.scheduleLiveMake();
    } else if (this.mode === 'add') {
      const next = Math.min(20, (this.addedSessionPicks.get(partId) ?? 0) + 1);
      this.addedSessionPicks.set(partId, next);
      this.renderGridAndStatus();
      this.renderTray();
      this.handlers.onAddToCurrent(partId, { resistorValue: this.preferredResistorValue })
        .then(result => {
          if (result && !result.ok) {
            const cur = (this.addedSessionPicks.get(partId) ?? 1) - 1;
            if (cur <= 0) this.addedSessionPicks.delete(partId);
            else this.addedSessionPicks.set(partId, cur);
            this.lastError = result;
          }
          if (this.openState && this.view === 'parts') {
            this.renderGridAndStatus();
            this.renderTray();
          }
        })
        .catch(err => {
          this.lastError = { ok: false, error: err instanceof Error ? err.message : String(err) };
          this.renderStatus();
        });
    }
  }

  private handleTileRemove(partId: string, familyHint?: PartFamily) {
    this.lastError = undefined;
    if (this.mode === 'make') {
      let targetId = partId;
      if ((this.picks.get(targetId) ?? 0) <= 0 && familyHint) {
        const present = familyHint.variants.find(v => (this.picks.get(v.id) ?? 0) > 0);
        if (present) targetId = present.id;
      }
      const next = Math.max(0, (this.picks.get(targetId) ?? 0) - 1);
      if (next === 0) this.picks.delete(targetId);
      else this.picks.set(targetId, next);
      if (this.drawer && this.drawer.activePartId === targetId && next === 0) {
        this.drawer = undefined;
      }
      this.renderGridAndStatus();
      this.renderTray();
      if (this.picks.size === 0) {
        this.clearDebounce();
        this.lastProgram = null;
        this.handlers.onClearMake();
      } else {
        this.scheduleLiveMake();
      }
    } else if (this.mode === 'add') {
      let targetId = partId;
      const circuitCounts = this.handlers.getCurrentCircuitPartCounts?.();
      if ((circuitCounts?.get(targetId) ?? 0) <= 0 && familyHint) {
        const present = familyHint.variants.find(v => (circuitCounts?.get(v.id) ?? 0) > 0);
        if (present) targetId = present.id;
      }
      const sessionNext = Math.max(0, (this.addedSessionPicks.get(targetId) ?? 0) - 1);
      if (sessionNext === 0) this.addedSessionPicks.delete(targetId);
      else this.addedSessionPicks.set(targetId, sessionNext);
      this.handlers.onRemoveFromCurrent(targetId)
        .then(result => {
          if (result && !result.ok) this.lastError = result;
          if (this.openState && this.view === 'parts') {
            this.renderGridAndStatus();
            this.renderTray();
          }
        })
        .catch(err => {
          this.lastError = { ok: false, error: err instanceof Error ? err.message : String(err) };
          this.renderStatus();
        });
    }
  }

  private handleChooseVariant(family: PartFamily, fromId: string, toId: string) {
    if (fromId === toId) return;
    this.lastError = undefined;
    this.drawer = {
      family,
      activePartId: toId,
      resistorValue: family.resistorValues ? this.preferredResistorValue : undefined,
    };

    if (this.mode === 'make') {
      const fromCount = this.picks.get(fromId) ?? 0;
      if (fromCount > 0) {
        if (fromCount === 1) this.picks.delete(fromId);
        else this.picks.set(fromId, fromCount - 1);
        this.picks.set(toId, Math.min(20, (this.picks.get(toId) ?? 0) + 1));
      } else {
        this.picks.set(toId, Math.min(20, (this.picks.get(toId) ?? 0) + 1));
      }
      this.renderGridAndStatus();
      this.renderTray();
      this.scheduleLiveMake();
    } else if (this.mode === 'add') {
      const fromCount = this.addedSessionPicks.get(fromId) ?? 0;
      if (fromCount > 0) {
        if (fromCount === 1) this.addedSessionPicks.delete(fromId);
        else this.addedSessionPicks.set(fromId, fromCount - 1);
        this.addedSessionPicks.set(toId, (this.addedSessionPicks.get(toId) ?? 0) + 1);
      }
      this.renderGridAndStatus();
      this.renderTray();
      this.handlers.onSwapCurrentVariant(fromId, toId).catch(err => {
        this.lastError = { ok: false, error: err instanceof Error ? err.message : String(err) };
        this.renderStatus();
      });
    }
  }

  private handleChooseResistorValue(value: string) {
    this.preferredResistorValue = value;
    if (this.drawer) {
      this.drawer = { ...this.drawer, resistorValue: value };
    }
    this.handlers.onSetResistorValue(value);
    this.renderGridAndStatus();
  }

  private scheduleLiveMake() {
    this.clearDebounce();
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = undefined;
      const items: PickItem[] = [...this.picks.entries()]
        .filter(([, count]) => count > 0)
        .map(([type, count]) => ({ type, count }));
      if (items.length === 0) return;

      this.handlers.onLiveMake(items, { resistorValue: this.preferredResistorValue })
        .then(result => {
          if (!result) return;
          if (!result.ok) {
            this.lastError = result;
          } else {
            this.lastError = undefined;
            this.lastProgram = result.program;
          }
          if (this.openState && this.view === 'parts') {
            this.renderStatus();
            this.renderTray();
          }
        })
        .catch(err => {
          this.lastError = { ok: false, error: err instanceof Error ? err.message : String(err) };
          this.renderStatus();
        });
    }, LIVE_DEBOUNCE_MS);
  }

  private loadExampleIntoPicker(spec: Spec) {
    this.picks.clear();
    for (const part of spec.parts) {
      const mapped = EXAMPLE_TO_LIB[part.type] ?? part.type;
      const info = this.wiringSummary?.byId[mapped];
      if (info && info.status === 'works') {
        if (mapped === 'kc-r-axial-din0207-l6-3m') continue;
        this.picks.set(mapped, (this.picks.get(mapped) ?? 0) + 1);
      }
    }
    this.view = 'parts';
    this.lastError = undefined;
    this.renderBody();
    if (this.picks.size > 0) this.scheduleLiveMake();
  }
}
