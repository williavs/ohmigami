// Renders the real-model tile grid, the optional slide-out variant chip row under a picked tile,
// and the slim pinned bottom "What I picked" tray. Every interactive button is >= 44 px.
import type { PartsCatalog } from '../parts-library.ts';
import type { WiringProgram } from '../wiring/index.ts';
import type { PartFamily } from './families.ts';
import type { ThumbnailCache } from './thumbnails.ts';

export type GridTileSpec = {
  familyId: string;
  partId: string;
  label: string;
  count: number;
  family?: PartFamily;
};

export type VariantDrawerState = {
  family: PartFamily;
  activePartId: string;
  resistorValue?: string;
};

export type TileGridCallbacks = {
  onAdd: (tile: GridTileSpec) => void;
  onRemove: (tile: GridTileSpec) => void;
  onChooseVariant: (family: PartFamily, fromPartId: string, toPartId: string) => void;
  onChooseResistorValue: (value: string) => void;
  onDismissVariants: () => void;
};

const LED_COLOURS = ['Red', 'Green', 'Blue', 'Yellow', 'White', 'Orange', 'RGB', 'IR'] as const;
const LED_SIZES = ['3 mm', '5 mm', '8 mm', '10 mm'] as const;

function resolveLedVariantId(family: PartFamily, colour: string, size: string): string | undefined {
  if (colour === 'RGB') return family.variants.find(v => v.colour === 'RGB')?.id;
  if (colour === 'IR') {
    return family.variants.find(v => v.colour === 'IR' && v.size === size)?.id
      ?? family.variants.find(v => v.colour === 'IR')?.id;
  }
  return family.variants.find(v => v.colour === colour && v.size === size)?.id
    ?? family.variants.find(v => v.colour === colour)?.id;
}

export function renderVariantChips(
  state: VariantDrawerState,
  callbacks: {
    onChooseVariant: (family: PartFamily, fromPartId: string, toPartId: string) => void;
    onChooseResistorValue?: (value: string) => void;
  },
): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'variant-chips-wrap';
  const { family, activePartId } = state;

  if (family.id === 'led') {
    const activeVar = family.variants.find(v => v.id === activePartId) ?? family.variants[0];
    const activeColour = activeVar?.colour?.replace(/ flat$/, '') ?? 'Red';
    const activeSize = activeVar?.size ?? '5 mm';

    const colourRow = document.createElement('div');
    colourRow.className = 'variant-chip-row';
    colourRow.setAttribute('aria-label', 'LED colour');
    for (const colour of LED_COLOURS) {
      const targetId = resolveLedVariantId(family, colour, activeSize);
      if (!targetId) continue;
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'variant-chip';
      chip.dataset.variantPart = targetId;
      const active = activeColour === colour;
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-pressed', String(active));
      chip.textContent = colour;
      chip.onclick = () => callbacks.onChooseVariant(family, activePartId, targetId);
      colourRow.append(chip);
    }
    wrap.append(colourRow);

    if (activeColour !== 'RGB') {
      const sizeRow = document.createElement('div');
      sizeRow.className = 'variant-chip-row';
      sizeRow.setAttribute('aria-label', 'LED size');
      for (const size of LED_SIZES) {
        const targetId = resolveLedVariantId(family, activeColour, size);
        if (!targetId) continue;
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'variant-chip';
        chip.dataset.variantPart = targetId;
        const active = activeSize === size;
        chip.classList.toggle('active', active);
        chip.setAttribute('aria-pressed', String(active));
        chip.textContent = size;
        chip.onclick = () => callbacks.onChooseVariant(family, activePartId, targetId);
        sizeRow.append(chip);
      }
      if (sizeRow.childElementCount > 1) wrap.append(sizeRow);
    }
    return wrap;
  }

  if (family.resistorValues && callbacks.onChooseResistorValue) {
    const valRow = document.createElement('div');
    valRow.className = 'variant-chip-row';
    valRow.setAttribute('aria-label', 'Resistor value');
    const chosenVal = state.resistorValue ?? 'Auto';
    for (const val of family.resistorValues) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'variant-chip';
      chip.dataset.resistorValue = val;
      const active = chosenVal === val;
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-pressed', String(active));
      chip.textContent = val;
      chip.onclick = () => callbacks.onChooseResistorValue?.(val);
      valRow.append(chip);
    }
    wrap.append(valRow);
  }

  if (family.variants.length > 1) {
    const row = document.createElement('div');
    row.className = 'variant-chip-row';
    row.setAttribute('aria-label', `${family.name} variants`);
    for (const variant of family.variants.slice(0, 14)) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'variant-chip';
      chip.dataset.variantPart = variant.id;
      const active = variant.id === activePartId;
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-pressed', String(active));
      chip.textContent = variant.label;
      chip.onclick = () => callbacks.onChooseVariant(family, activePartId, variant.id);
      row.append(chip);
    }
    wrap.append(row);
  }

  return wrap;
}

export function renderTileGrid(options: {
  container: HTMLElement;
  tiles: readonly GridTileSpec[];
  catalog: PartsCatalog;
  thumbnails: ThumbnailCache;
  drawer?: VariantDrawerState;
  columns: number;
  callbacks: TileGridCallbacks;
  onCleanup: (fn: () => void) => void;
}) {
  const { container, tiles, catalog, thumbnails, drawer, columns, callbacks, onCleanup } = options;
  const frag = document.createDocumentFragment();

  if (tiles.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'shelf-empty';
    empty.textContent = 'No parts match that search.';
    frag.append(empty);
    container.replaceChildren(frag);
    return;
  }

  // Find which tile index should display the slide-out variant drawer right after its row.
  const drawerTileIndex = drawer
    ? tiles.findIndex(t => t.familyId === drawer.family.id)
    : -1;
  const cols = Math.max(1, columns);
  const insertDrawerAfter = drawerTileIndex >= 0
    ? Math.min(tiles.length - 1, Math.floor(drawerTileIndex / cols) * cols + cols - 1)
    : -1;

  for (let i = 0; i < tiles.length; i++) {
    const tile = tiles[i];
    const entry = catalog.byId[tile.partId];
    const card = document.createElement('div');
    card.className = 'picker-tile';
    card.dataset.pickPart = tile.partId;
    card.dataset.pickFamily = tile.familyId;
    if (tile.count > 0) card.classList.add('picked');
    if (drawer && drawer.family.id === tile.familyId) card.classList.add('expanded');

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'tile-add';
    addBtn.dataset.pickPlus = tile.partId;
    addBtn.setAttribute('aria-label', `Add ${tile.label}`);
    addBtn.onclick = () => callbacks.onAdd(tile);

    const thumbWrap = document.createElement('span');
    thumbWrap.className = 'tile-thumb';
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    if (entry) {
      const cached = thumbnails.get(entry);
      if (cached) {
        img.src = cached;
        img.classList.add('ready');
      } else {
        onCleanup(thumbnails.request(entry, url => {
          img.src = url;
          img.classList.add('ready');
        }));
      }
    }
    thumbWrap.append(img);

    const name = document.createElement('span');
    name.className = 'tile-name';
    name.textContent = tile.label;

    addBtn.append(thumbWrap, name);
    card.append(addBtn);

    if (tile.count > 0) {
      const badge = document.createElement('span');
      badge.className = 'tile-count';
      badge.textContent = String(tile.count);
      badge.setAttribute('aria-hidden', 'true');

      const minusBtn = document.createElement('button');
      minusBtn.type = 'button';
      minusBtn.className = 'tile-minus';
      minusBtn.dataset.pickMinus = tile.partId;
      minusBtn.setAttribute('aria-label', `Remove one ${tile.label}`);
      minusBtn.onclick = event => {
        event.stopPropagation();
        callbacks.onRemove(tile);
      };
      const glyph = document.createElement('span');
      glyph.className = 'tile-minus-glyph';
      glyph.textContent = '−';
      glyph.setAttribute('aria-hidden', 'true');
      minusBtn.append(glyph);

      card.append(badge, minusBtn);
    }

    frag.append(card);

    if (drawer && i === insertDrawerAfter && (drawer.family.variants.length > 1 || drawer.family.resistorValues)) {
      const drawerEl = document.createElement('div');
      drawerEl.className = 'variant-drawer';
      drawerEl.dataset.variantFamily = drawer.family.id;

      const head = document.createElement('div');
      head.className = 'variant-drawer-head';
      const title = document.createElement('span');
      title.className = 'variant-drawer-title';
      title.textContent = `${drawer.family.name} options`;
      const doneBtn = document.createElement('button');
      doneBtn.type = 'button';
      doneBtn.className = 'variant-done-btn';
      doneBtn.textContent = 'Done';
      doneBtn.onclick = () => callbacks.onDismissVariants();
      head.append(title, doneBtn);

      const chips = renderVariantChips(drawer, {
        onChooseVariant: callbacks.onChooseVariant,
        onChooseResistorValue: callbacks.onChooseResistorValue,
      });

      drawerEl.append(head, chips);
      frag.append(drawerEl);
    }
  }

  container.replaceChildren(frag);
}

export type TrayItem = {
  partId: string;
  label: string;
  count: number;
};

export function renderPickedTray(options: {
  tray: HTMLElement;
  items: readonly TrayItem[];
  showClear: boolean;
  program?: WiringProgram | null;
  onSelectItem: (partId: string) => void;
  onRemoveOne: (partId: string) => void;
  onClear: () => void;
}) {
  const { tray, items, showClear, program, onSelectItem, onRemoveOne, onClear } = options;
  tray.replaceChildren();
  const hasItems = items.length > 0;
  tray.hidden = !hasItems;
  if (!hasItems) return;

  const scroller = document.createElement('div');
  scroller.className = 'tray-chips';
  scroller.setAttribute('aria-label', 'Picked parts');

  for (const item of items) {
    const chip = document.createElement('div');
    chip.className = 'tray-chip';
    chip.dataset.trayPart = item.partId;

    const labelBtn = document.createElement('button');
    labelBtn.type = 'button';
    labelBtn.className = 'tray-chip-label';
    labelBtn.textContent = item.count > 1 ? `${item.label} ×${item.count}` : item.label;
    labelBtn.onclick = () => onSelectItem(item.partId);

    const minusBtn = document.createElement('button');
    minusBtn.type = 'button';
    minusBtn.className = 'tray-chip-minus';
    minusBtn.dataset.trayMinus = item.partId;
    minusBtn.setAttribute('aria-label', `Remove one ${item.label}`);
    minusBtn.textContent = '−';
    minusBtn.onclick = () => onRemoveOne(item.partId);

    chip.append(labelBtn, minusBtn);
    scroller.append(chip);
  }

  if (program) {
    const savePy = document.createElement('button');
    savePy.type = 'button';
    savePy.id = 'wire-save-py';
    savePy.className = 'tray-action-btn';
    savePy.textContent = 'Save .py';
    savePy.title = program.disclaimer;
    savePy.onclick = () => {
      const blob = new Blob([program.code], { type: 'text/x-python' });
      const url = URL.createObjectURL(blob);
      const link = Object.assign(document.createElement('a'), { href: url, download: program.filename });
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    scroller.append(savePy);
  }

  if (showClear) {
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'tray-action-btn pick-clear-btn';
    clearBtn.textContent = 'Clear';
    clearBtn.onclick = onClear;
    scroller.append(clearBtn);
  }

  tray.append(scroller);
}
