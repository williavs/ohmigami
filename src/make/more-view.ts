// "More" view inside the picker: plainly labelled model-only parts with real-model tiles,
// an interactive 3D preview when tapped, and one-tap links to named ready-to-wire alternatives.
import type { RoomName } from '../hud/rooms.ts';
import type { CatalogEntry, PartsCatalog } from '../parts-library.ts';
import { formatKindLabel } from '../parts-library.ts';
import { PartPreview } from '../shelf/preview.ts';
import type { PartMesh } from '../types.ts';
import type { CatalogWiringSummary } from '../wiring/index.ts';
import { buildSearchable, matchQueryScore } from '../wiring/synonyms.ts';
import type { ThumbnailCache } from './thumbnails.ts';

const MORE_PAGE_SIZE = 32;

export type MoreViewHandlers = {
  loadMesh: (id: string) => Promise<PartMesh | undefined>;
  onChooseWorkingPart: (partId: string) => void;
};

export class ModelOnlyView {
  private selectedId: string | undefined;
  private limit = MORE_PAGE_SIZE;
  private preview: PartPreview | undefined;
  private room: RoomName = 'walnut';
  private previewReq = 0;

  constructor(
    private readonly catalog: PartsCatalog,
    private readonly thumbnails: ThumbnailCache,
    private readonly handlers: MoreViewHandlers,
  ) {}

  setRoom(room: RoomName) {
    this.room = room;
    this.preview?.setRoom(room);
  }

  resetLimit() {
    this.limit = MORE_PAGE_SIZE;
  }

  render(
    container: HTMLElement,
    summary: CatalogWiringSummary,
    query: string,
    onCleanup: (fn: () => void) => void,
  ) {
    container.replaceChildren();
    this.preview = undefined;

    const note = document.createElement('p');
    note.className = 'more-note';
    note.textContent = 'Model only: 3D shapes the app cannot wire automatically yet. Tap one to inspect it or jump to a working part.';
    container.append(note);

    const allModelOnly = this.catalog.entries
      .filter(entry => summary.byId[entry.id]?.status !== 'works')
      .map(entry => ({
        entry,
        info: summary.byId[entry.id],
        searchable: buildSearchable(
          entry.name,
          entry.kind,
          entry.id,
          `${entry.subtitle ?? ''} ${summary.byId[entry.id]?.reason ?? ''}`,
        ),
      }));

    const matched = query.trim()
      ? allModelOnly
        .map(row => ({ row, score: matchQueryScore(row.searchable, query) }))
        .filter(item => Number.isFinite(item.score))
        .sort((a, b) => a.score - b.score || a.row.entry.name.localeCompare(b.row.entry.name))
        .map(item => item.row)
      : allModelOnly.sort((a, b) => a.entry.name.localeCompare(b.entry.name));

    const detailBox = document.createElement('div');
    detailBox.className = 'more-detail';
    container.append(detailBox);

    const renderSelected = (entry: CatalogEntry) => {
      this.selectedId = entry.id;
      const info = summary.byId[entry.id];
      detailBox.replaceChildren();

      const canvas = document.createElement('canvas');
      canvas.className = 'more-preview-canvas';
      canvas.tabIndex = 0;
      canvas.setAttribute('aria-label', `3D preview of ${entry.name}. Drag to turn.`);

      const preview = new PartPreview(canvas);
      preview.setRoom(this.room);
      this.preview = preview;

      const status = document.createElement('p');
      status.className = 'more-preview-status';
      status.textContent = 'Loading 3D preview';

      const title = document.createElement('strong');
      title.className = 'more-detail-title';
      title.textContent = entry.name;

      const meta = document.createElement('p');
      meta.className = 'more-detail-line';
      const pins = entry.meta.pins.length;
      meta.textContent = `Model only · ${formatKindLabel(entry.kind)}, ${pins} connection${pins === 1 ? '' : 's'}`;

      const reason = document.createElement('p');
      reason.className = 'more-detail-line';
      reason.textContent = entry.unprovenReason
        ? `Not wired yet: ${entry.unprovenReason}`
        : (info?.reason ?? '3D model only.');

      detailBox.append(canvas, status, title, meta, reason);

      if (info?.choices && info.choices.length > 0) {
        const choiceRow = document.createElement('div');
        choiceRow.className = 'more-choice-row';
        for (const choiceId of info.choices) {
          const target = this.catalog.byId[choiceId];
          if (!target) continue;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'variant-chip';
          btn.textContent = target.name;
          btn.onclick = () => this.handlers.onChooseWorkingPart(choiceId);
          choiceRow.append(btn);
        }
        if (choiceRow.childElementCount > 0) detailBox.append(choiceRow);
      }

      if (entry.credit) {
        const credit = document.createElement('p');
        credit.className = 'more-detail-credit';
        credit.textContent = entry.credit;
        detailBox.append(credit);
      }

      const req = ++this.previewReq;
      this.handlers.loadMesh(entry.id).then(mesh => {
        if (req !== this.previewReq || this.preview !== preview) return;
        if (!mesh) {
          status.textContent = '3D mesh could not be loaded.';
          return;
        }
        preview.show(mesh);
        status.textContent = 'Drag the model to turn it.';
      }).catch(() => {
        if (req === this.previewReq) status.textContent = '3D preview unavailable.';
      });
    };

    if (matched.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'shelf-empty';
      empty.textContent = 'No model-only parts match that search.';
      container.append(empty);
      return;
    }

    if (this.selectedId) {
      const active = matched.find(m => m.entry.id === this.selectedId);
      if (active) renderSelected(active.entry);
    }

    const grid = document.createElement('div');
    grid.className = 'picker-grid more-grid';
    const shown = matched.slice(0, this.limit);

    for (const { entry } of shown) {
      const tile = document.createElement('div');
      tile.className = 'picker-tile model-only';
      if (entry.id === this.selectedId) tile.classList.add('active');

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tile-add';
      btn.dataset.modelOnlyPart = entry.id;
      btn.onclick = () => {
        for (const el of grid.querySelectorAll('.picker-tile.active')) el.classList.remove('active');
        tile.classList.add('active');
        renderSelected(entry);
        detailBox.scrollIntoView({ block: 'nearest' });
      };

      const thumbWrap = document.createElement('span');
      thumbWrap.className = 'tile-thumb';
      const img = document.createElement('img');
      img.alt = '';
      img.decoding = 'async';
      const cached = this.thumbnails.get(entry);
      if (cached) {
        img.src = cached;
        img.classList.add('ready');
      } else {
        onCleanup(this.thumbnails.request(entry, url => {
          img.src = url;
          img.classList.add('ready');
        }));
      }
      thumbWrap.append(img);

      const label = document.createElement('span');
      label.className = 'tile-name';
      label.textContent = entry.name;

      const tag = document.createElement('span');
      tag.className = 'tile-model-tag';
      tag.textContent = 'Model only';

      btn.append(thumbWrap, label, tag);
      tile.append(btn);
      grid.append(tile);
    }

    container.append(grid);

    if (matched.length > shown.length) {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'shelf-more';
      moreBtn.textContent = `Show more model-only parts (${matched.length - shown.length} left)`;
      moreBtn.onclick = () => {
        this.limit += MORE_PAGE_SIZE;
        this.render(container, summary, query, onCleanup);
      };
      container.append(moreBtn);
    }
  }
}
