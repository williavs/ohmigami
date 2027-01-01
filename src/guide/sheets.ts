// Lays blocks out on sheets of paper in real millimetres. Every page carries the piece name (left) and the
// page number (right). Real-size drafting sheets carry a thin 8 mm border, the 100 mm check line, a
// 50 x 50 mm check square, and a title block (nothing real-size within 8 mm of the paper edge on Letter or A4).
import type { Area } from './canvas.ts';
import { drawn, element } from './dom.ts';

export type PaperName = 'letter' | 'a4';
export const PAPERS: Record<PaperName, Area & { cssName: string }> = {
  letter: { width: 215.9, height: 279.4, cssName: 'letter' },
  a4: { width: 210, height: 297, cssName: 'A4' },
};
/** Same numbers as in guide.css. */
const SIDE_MARGIN_MM = 12, TOP_MM = 24, BOTTOM_MM = 20;
const DRAFT_BORDER_MM = 8, DRAFT_PAD_MM = 2, DRAFT_FURNITURE_H_MM = 56, DRAFT_CAPTION_MM = 12;
const CHECK_LINE_MM = 100, CHECK_TICK_MM = 10, CHECK_SQUARE_MM = 50;

export type Chapter = {
  title: string;
  repeated?: HTMLElement;
  blocks: HTMLElement[];
  /** When true, may continue on the previous sheet if it is not full (keeps the guide short). */
  flow?: boolean;
  /** When true, renders as 1:1 CAD drafting sheet(s) with 8 mm border, title block, 100 mm line, and 50 x 50 mm square. */
  realSize?: boolean;
  /** Label printed in the drafting title block. */
  unitName?: string;
  /** Wire diameter printed in the drafting title block. */
  wireDiaMm?: number;
};

const bodyArea = ({ width, height }: Area): Area => ({ width: width - 2 * SIDE_MARGIN_MM, height: height - TOP_MM - BOTTOM_MM });
/** Room for one standard (non-drafting) drawing. */
export const drawingArea = (paper: PaperName): Area => { const { width, height } = bodyArea(PAPERS[paper]); return { width, height: height - DRAFT_CAPTION_MM }; };

/** Clear 1:1 drawing area inside a real-size drafting sheet (strictly >= 8 mm from every paper edge, above the furniture band). */
export const draftingDrawingArea = (paper: PaperName): Area => {
  const { width, height } = PAPERS[paper];
  return {
    width: width - 2 * (DRAFT_BORDER_MM + DRAFT_PAD_MM) - 4,
    height: height - 2 * DRAFT_BORDER_MM - DRAFT_FURNITURE_H_MM - 2 * DRAFT_PAD_MM - DRAFT_CAPTION_MM - 8,
  };
};

/** Inner area of a drafting sheet's .draft-body: the room a 1:1 card takes, caption included in its own height. */
export const draftingBodyArea = (paper: PaperName): Area => {
  const { width, height } = PAPERS[paper];
  return {
    width: width - 2 * (DRAFT_BORDER_MM + DRAFT_PAD_MM) - 4,
    height: height - 2 * DRAFT_BORDER_MM - DRAFT_FURNITURE_H_MM - 2 * DRAFT_PAD_MM,
  };
};

/** Exact 100.0 mm check line with 10 mm ticks and 0 / 50 / 100 mm labels. */
function checkLine(): SVGElement {
  const ticks = Array.from({ length: CHECK_LINE_MM / CHECK_TICK_MM + 1 }, (_, index) => index * CHECK_TICK_MM);
  return drawn('svg', { class: 'check-line', 'data-check-mm': '100', width: `${CHECK_LINE_MM + 14}mm`, height: '11mm', viewBox: `-6 0 ${CHECK_LINE_MM + 14} 11` },
    drawn('path', { 'data-check-line': '100', d: `M 0 5.5 H ${CHECK_LINE_MM} ${ticks.map(at => `M ${at} ${at % 50 ? 3.8 : 2.0} V 5.5`).join(' ')}` }),
    ...[0, 50, 100].map(at => drawn('text', { x: at, y: 9.8, 'text-anchor': 'middle', 'font-size': 3.0 }, at ? `${at} mm` : '0')));
}

/** Exact 50.0 x 50.0 mm calibration check square printed on every real-size drafting sheet. */
function checkSquare(): SVGElement {
  return drawn('svg', { class: 'check-square', 'data-check-square-mm': '50', width: '52mm', height: '52mm', viewBox: '-1 -1 52 52' },
    drawn('rect', { x: '0', y: '0', width: String(CHECK_SQUARE_MM), height: String(CHECK_SQUARE_MM), class: 'check-square-box' }),
    drawn('line', { x1: '0', y1: '25', x2: '50', y2: '25', class: 'check-square-cross' }),
    drawn('line', { x1: '25', y1: '0', x2: '25', y2: '50', class: 'check-square-cross' }),
    drawn('text', { x: '25', y: '22', 'text-anchor': 'middle', 'font-size': 3.0 }, '50 x 50 mm'),
    drawn('text', { x: '25', y: '29.5', 'text-anchor': 'middle', 'font-size': 3.0 }, 'check square'));
}

function pageHeader(design: string, forbidden: boolean): HTMLElement {
  return element('header', {}, element('span', { class: 'design' }, design), forbidden ? element('strong', { class: 'forbidden' }, 'DO NOT BUILD') : '', element('span', { class: 'page-number' }));
}

function newDraftingSheet(design: string, chapter: Chapter, paper: PaperName, forbidden: boolean) {
  const { width, height } = PAPERS[paper];
  const body = element('div', { class: 'draft-body' });
  const wireText = `Wire: Ø ${(chapter.wireDiaMm ?? 1.0).toFixed(1)} mm brass, inside bend R 1.0 mm`;
  const titleBlock = element(
    'div',
    { class: 'draft-title-block' },
    element('div', { class: 'tb-row tb-main' }, element('strong', {}, design), forbidden ? element('strong', { class: 'forbidden' }, 'DO NOT BUILD') : ''),
    element('div', { class: 'tb-row tb-unit' }, element('span', {}, chapter.unitName ?? chapter.title), element('span', { class: 'page-number' }, '')),
    element('div', { class: 'tb-row tb-scale' }, element('span', {}, 'Scale 1:1, print at 100%, no fit-to-page'), element('span', {}, wireText)),
  );
  const checkCol = element(
    'div',
    { class: 'draft-check-col' },
    element('div', { class: 'draft-check-line-row' }, checkLine(), element('span', { class: 'check-note' }, 'Check: 100.0 mm')),
    titleBlock,
  );
  const furniture = element('div', { class: 'draft-furniture' }, checkSquare(), checkCol);
  const frame = element('div', { class: 'draft-border' }, body, furniture);
  const sheet = element(
    'section',
    { class: 'sheet drafting-sheet', 'data-real-size': 'true', style: `width:${width}mm;height:${height}mm` },
    frame,
  );
  return { sheet, body };
}

function newSheet(design: string, chapter: Chapter, paper: PaperName, forbidden: boolean) {
  if (chapter.realSize) return newDraftingSheet(design, chapter, paper, forbidden);
  const { width, height } = PAPERS[paper], body = element('div', { class: 'body' });
  const sheet = element('section', { class: 'sheet', style: `width:${width}mm;height:${height}mm` },
    pageHeader(design, forbidden),
    body,
    element('footer', {}));
  if (chapter.repeated) body.append(chapter.repeated.cloneNode(true));
  return { sheet, body };
}

/** True when the title is already the heading the chapter opens with, so it is not printed twice. */
function sameHeading(body: HTMLElement, title: string): boolean {
  const first = body.firstElementChild;
  return first?.tagName === 'H2' && first.textContent?.trim().toLowerCase() === title.trim().toLowerCase();
}
const YIELD_AFTER_MS = 16;

function usedHeightFraction(body: HTMLElement): number {
  const last = body.lastElementChild as HTMLElement | null;
  if (!last || body.clientHeight <= 0) return 0;
  return (last.offsetTop + last.offsetHeight) / body.clientHeight;
}

function isKeepWithNext(el: HTMLElement): boolean {
  return /^H[1-6]$/.test(el.tagName) || el.classList.contains('head');
}

/** Fills sheet after sheet, yielding to the browser between slices so large guides never freeze the page. */
export async function layOut(
  target: HTMLElement,
  design: string,
  chapters: Chapter[],
  paper: PaperName,
  forbidden: boolean,
  isStale?: () => boolean,
) {
  target.replaceChildren();
  let sliceStarted = performance.now();
  let sheetCount = 0;
  let current: ReturnType<typeof newSheet> | undefined;
  let currentIsRealSize = false;
  let filled = 0;

  for (const chapter of chapters.filter(({ blocks }) => blocks.length)) {
    const start = () => {
      current = newSheet(design, chapter, paper, forbidden);
      currentIsRealSize = Boolean(chapter.realSize);
      sheetCount++;
      target.append(current.sheet);
      filled = 0;
      return current;
    };
    const overflows = (body: HTMLElement) => body.scrollHeight > body.clientHeight + 1 || body.scrollWidth > body.clientWidth + 1;

    // Never mix standard sheets and real-size drafting sheets on the same page.
    const flowLimit = chapter.realSize ? 0.94 : 0.96;
    const canFlow = Boolean(
      chapter.flow &&
      current &&
      currentIsRealSize === Boolean(chapter.realSize) &&
      !chapter.repeated &&
      usedHeightFraction(current.body) < flowLimit,
    );
    let pendingLead: HTMLElement[] = [];
    if (!canFlow) {
      current = undefined;
      filled = 0;
    } else if (current && !chapter.realSize && !sameHeading(current.body, chapter.title)) {
      const divider = element('h2', { class: 'unit-divider' }, chapter.title);
      current.body.append(divider);
      pendingLead = [divider];
    }

    for (let bIdx = 0; bIdx < chapter.blocks.length; bIdx++) {
      const block = chapter.blocks[bIdx];
      if (isStale?.()) return;
      // The unit divider just printed stands for the chapter's own first heading.
      if (bIdx === 0 && pendingLead[0]?.classList.contains('unit-divider') && block.tagName === 'H2' &&
        block.textContent?.trim().toLowerCase() === chapter.title.trim().toLowerCase()) continue;
      const forceNewPage = block.dataset.ownSheet === 'true';
      if (forceNewPage && filled) {
        current = undefined;
        filled = 0;
        pendingLead = [];
      }
      let { body } = current ?? start();
      body.append(block);
      if (overflows(body) && filled) {
        block.remove();
        // Pull any stranded heading, table header row, or unit divider onto the new sheet with its content.
        const carry: HTMLElement[] = [];
        for (const pre of pendingLead) {
          if (pre.parentElement === body) {
            pre.remove();
            if (!pre.classList.contains('unit-divider')) carry.push(pre);
          }
        }
        pendingLead = [];
        body = start().body;
        for (const item of carry) {
          body.append(item);
          if (isKeepWithNext(item)) pendingLead.push(item);
          filled++;
        }
        body.append(block);
      }
      if (overflows(body)) throw new Error(`"${chapter.title}" has a block that is larger than the page.`);
      if (isKeepWithNext(block)) pendingLead.push(block);
      else pendingLead = [];
      filled++;
      if (performance.now() - sliceStarted > YIELD_AFTER_MS) {
        await new Promise(resolve => setTimeout(resolve, 0));
        if (isStale?.()) return;
        sliceStarted = performance.now();
      }
    }
  }

  // A sheet holding one step alone (the last step of a section, pushed over by a heading or a keep-together):
  // pull it onto the sheet before it when it fits there, after the steps already on it; when it does not fit,
  // leave it on its own sheet.
  {
    const pages = [...target.children] as HTMLElement[];
    for (let i = pages.length - 1; i > 0; i--) {
      const page = pages[i], before = pages[i - 1];
      if (page.classList.contains('drafting-sheet') || before.classList.contains('drafting-sheet')) continue;
      const body = page.querySelector<HTMLElement>('.body'), prior = before.querySelector<HTMLElement>('.body');
      if (!body || !prior) continue;
      const steps = [...body.children].filter(el => el.matches('article.step'));
      if (steps.length !== 1) continue;
      const divider = [...body.children].find(el => el.classList.contains('unit-divider'));
      const rest = [...body.children].filter(el => el !== steps[0] && el !== divider);
      if (rest.length > 0) continue;
      const carry = divider ? [divider, steps[0]] : [steps[0]];
      prior.append(...carry);
      if (prior.scrollHeight > prior.clientHeight + 1 || prior.scrollWidth > prior.clientWidth + 1) {
        body.prepend(...carry);
        continue;
      }
      page.remove();
      pages.splice(i, 1);
    }
  }

  const sheets = [...target.children] as HTMLElement[];
  const total = sheets.length;
  // Map tiled drawing group IDs -> sheet number for each tile index so "join to sheet n" names the exact page.
  const groupTileToSheet = new Map<string, Map<number, number>>();
  sheets.forEach((sheet, idx) => {
    const pageNum = idx + 1;
    const isDraft = sheet.classList.contains('drafting-sheet');
    for (const pageNode of sheet.querySelectorAll('.page-number')) pageNode.textContent = isDraft ? `Sheet ${pageNum} of ${total}` : `${pageNum} / ${total}`;
    for (const fig of sheet.querySelectorAll<HTMLElement>('[data-tile-group]')) {
      const grp = fig.dataset.tileGroup!;
      const tIdx = Number(fig.dataset.tileIndex ?? '0');
      let map = groupTileToSheet.get(grp);
      if (!map) { map = new Map(); groupTileToSheet.set(grp, map); }
      map.set(tIdx, pageNum);
    }
  });
  for (const sheet of sheets) {
    for (const fig of sheet.querySelectorAll<HTMLElement>('[data-tile-group]')) {
      const map = groupTileToSheet.get(fig.dataset.tileGroup!);
      if (!map) continue;
      for (const lbl of fig.querySelectorAll<SVGTextElement>('text[data-join-tile]')) {
        const nbrTile = Number(lbl.getAttribute('data-join-tile'));
        const seam = lbl.getAttribute('data-join-seam') ?? '';
        const targetSheet = map.get(nbrTile);
        if (targetSheet) lbl.textContent = `join to sheet ${targetSheet}${seam ? ` (${seam})` : ''}`;
      }
    }
  }
}