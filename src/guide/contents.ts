// What the guide says, sheet by sheet: cover (name, finished picture, draft line, size, run time, tools,
// shopping list), Before you start, parts spacers, plain steps with big pictures and short piece lists,
// then the part map, three-side finished view and 1:1 drafting sheets.
import { frameColours } from '../wire-colour.ts';
import { selfPoweredBoardName } from '../checks/complete.ts';
import { computePowerBudget } from '../checks/power-budget.ts';
import { findClosePowerRuns, WANTED_POWER_GAP_MM } from '../engine/keep-apart.ts';
import { partLegSpec } from '../engine/legs.ts';
import type { Built, ClosePowerRun, Parts, Spec, V3 } from '../types.ts';
import { INSIDE_BEND_RADIUS_MM, type Bend } from './bends.ts';
import type { Area, Drawing } from './canvas.ts';
import type { Design } from './design.ts';
import { element } from './dom.ts';
import {
  chipPinoutDrawing,
  enlargedMapDrawing,
  kineticPieceTemplateDrawing,
  ledPolarityDrawing,
  panelDrawing,
  partName,
  pictureOf,
  realSizeLayoutDrawing,
  sectionDrawing,
  stepPictureDrawing,
  stepPictureSize,
  threeSideViewsDrawing,
  unitMatDrawing,
  type AnyNumberedWire,
  type MatItem,
  LOOKS,
} from './drawings.ts';
import { isCell, type Assembly, type GuideUnit, type NumberedKineticPiece, type Step } from './order.ts';
import type { Piece } from './pieces.ts';
import { draftingBodyArea, draftingDrawingArea, drawingArea, PAPERS, type Chapter, type PaperName } from './sheets.ts';
import {
  circuitTitle,
  plainPartName,
  plainPinName,
  plainStandInNote,
  resistorColourBandsForPart,
  shoppingList,
  shortNetName,
  startNoteFor,
  type ResistorBands,
} from './words.ts';

export const COVER_PICTURE_SIZE: Area = { width: 184, height: 104 };

/** How much a string adds to a guide's word count (used for the before/after table in the tests). */
export const wordsOf = (text: string) => text.split(/\s+/).filter(word => /[A-Za-z0-9]/.test(word)).length;

/** Names the two tinged brasses when power reaches the lights through the sculpture's own frame. */
function frameLegend(built: Built): string {
  const colourOf = frameColours(built);
  const feedsLights = built.kinetic?.stationaryStructures.some(frame => colourOf(frame) === 'red brass');
  return feedsLights ? 'reddish brass frame plus, dark brass frame ground, ' : '';
}

/** Captions printed under the part map and the finished view. */
function mapCaptions({ built, kineticGuide }: Design): string[] {
  const belts = Boolean(kineticGuide && (kineticGuide.beltPaths.length > 0 || kineticGuide.softWires.length > 0));
  return [kineticGuide?.covered
    ? `Red plus, black ground, ${frameLegend(built)}brass other wires${belts ? ', dashed flexible leads' : ''}.`
    : 'Red plus, black ground, brass signal.'];
}

/** 2D shelf best-fit packing of 1:1 drafting cards into pages so tiny templates never spill alone onto an extra sheet. */
function packDraftSheets<T extends { width: number; height: number }>(
  cards: T[],
  pageW: number,
  pageH: number,
  gapX = 3.0,
  gapY = 2.2,
): T[][] {
  const sorted = [...cards].sort((a, b) => b.height - a.height || b.width - a.width);
  type Shelf = { height: number; usedW: number; items: T[] };
  const shelves: Shelf[] = [];
  for (const card of sorted) {
    let bestShelf: Shelf | undefined;
    let bestRem = Infinity;
    for (const sh of shelves) {
      const needW = sh.items.length ? sh.usedW + gapX + card.width : card.width;
      if (needW <= pageW && card.height <= sh.height + 0.5) {
        const rem = pageW - needW;
        if (rem < bestRem) { bestRem = rem; bestShelf = sh; }
      }
    }
    if (bestShelf) {
      bestShelf.usedW += gapX + card.width;
      bestShelf.items.push(card);
    } else {
      shelves.push({ height: card.height, usedW: card.width, items: [card] });
    }
  }
  const pages: { usedH: number; items: T[] }[] = [];
  for (const sh of shelves) {
    let bestPage: { usedH: number; items: T[] } | undefined;
    let bestRem = Infinity;
    for (const pg of pages) {
      const needH = pg.usedH > 0 ? pg.usedH + gapY + sh.height : sh.height;
      if (needH <= pageH) {
        const rem = pageH - needH;
        if (rem < bestRem) { bestRem = rem; bestPage = pg; }
      }
    }
    if (bestPage) {
      bestPage.usedH = bestPage.usedH > 0 ? bestPage.usedH + gapY + sh.height : sh.height;
      bestPage.items.push(...sh.items);
    } else {
      pages.push({ usedH: sh.height, items: [...sh.items] });
    }
  }
  return pages.map(p => p.items);
}
const millimetres = (value: number) => value.toFixed(1);
const paragraph = (text: string, look = '') => element('p', look ? { class: look } : {}, text);
const heading = (text: string) => element('h2', {}, text);
const swatchesNode = (bands: ResistorBands) =>
  element(
    'span',
    { class: 'swatches', title: bands.text },
    ...bands.hexes.map(hex => element('span', { class: 'swatch', style: `background:${hex}` })),
  );

/** The 1803BK motor speed board is in the scene, wired in or mounted on a moving body. */
function hasSpeedBoard(spec: Spec): boolean {
  return spec.parts.some(p => p.type === 'pwm-speed-board-1803bk');
}
function hasDipChip(spec: Spec): boolean {
  return spec.parts.some(p => p.type === 'ne555' || p.type.startsWith('kc-dip-'));
}
function hasLed(spec: Spec): boolean {
  return spec.parts.some(p => p.type === 'led' || p.type.startsWith('kc-led-') || p.type.startsWith('led-filament-'));
}

const rollText = ({ twist }: Bend) =>
  `roll ${Math.abs(twist).toFixed(0)}° ${twist > 0 ? 'anticlockwise' : 'clockwise'}, looking from A to B`;

/** Builds the unified map of all circuit + kinetic wires for 1:1 flat panel drawings. */
function buildWireMap(pieces: Piece[], kineticPieces: NumberedKineticPiece[]): Map<number, AnyNumberedWire> {
  const map = new Map<number, AnyNumberedWire>();
  for (const p of pieces) {
    map.set(p.number, {
      number: p.number,
      corners: p.corners,
      diameter: p.diameter,
      kind: p.closed && p.bends.length === 0 ? 'ring' : p.bends.length > 0 ? 'bent' : 'straight',
      bends: p.bends,
      radiusMm: p.radius,
      cutLengthMm: p.cutLength,
      colourClass: `wire ${p.kind}`,
    });
  }
  for (const kp of kineticPieces) {
    map.set(kp.number, {
      number: kp.number,
      corners: kp.corners,
      diameter: kp.wireDiameterMm,
      kind: kp.kind,
      bends: kp.bends,
      radiusMm: kp.radiusMm ?? (1.0 + kp.wireDiameterMm * 0.5),
      cutLengthMm: kp.cutLengthMm,
      ringCenter: kp.ringCenter,
      ringRadiusMm: kp.ringRadiusMm,
      colourClass: `wire ${LOOKS[kp.colour]}`,
    });
  }
  return map;
}

/** Deduplicated "Pieces on a mat" items for one named unit. */
function matItemsForUnit(unit: GuideUnit, design: Design, assembly: Assembly, parts: Parts): MatItem[] {
  const pieceByNum = new Map(assembly.pieces.map(p => [p.number, p]));
  const kpByNum = new Map(assembly.kineticPieces.map(kp => [kp.number, kp]));
  const grouped = new Map<string, MatItem>();

  for (const num of unit.circuitPieces) {
    const p = pieceByNum.get(num);
    if (!p) continue;
    const key = `c|${p.kind}|ins=${Boolean(p.insulated)}|L=${Math.round(p.cutLength)}|b=${p.bends.length}`;
    const prev = grouped.get(key);
    if (prev) prev.numbers.push(p.number);
    else {
      grouped.set(key, {
        numbers: [p.number],
        name: shortNetName(design.spec, design.built, p.net, parts),
        cutLengthMm: p.cutLength,
        diameter: p.diameter,
        kind: p.closed && p.bends.length === 0 ? 'ring' : p.bends.length > 0 ? 'bent' : 'straight',
        insulated: p.insulated,
        corners: p.corners,
        colourClass: `wire ${p.kind}`,
      });
    }
  }

  for (const num of unit.kineticPieces) {
    const kp = kpByNum.get(num);
    if (!kp) continue;
    const prev = grouped.get(kp.shapeKey);
    const look = `wire ${LOOKS[kp.colour]}`;
    if (prev) {
      prev.numbers.push(kp.number);
      // Alike pieces on both sides of the lights share one cell: plain brass, the steps show which is which.
      if (prev.colourClass !== look) prev.colourClass = 'wire signal';
    }
    else {
      grouped.set(kp.shapeKey, {
        numbers: [kp.number],
        name: kp.name,
        cutLengthMm: kp.cutLengthMm,
        diameter: kp.wireDiameterMm,
        kind: kp.kind,
        corners: kp.corners,
        ringRadiusMm: kp.ringRadiusMm,
        mandrelDiaMm: kp.mandrelDiaMm,
        colourClass: look,
      });
    }
  }
  return [...grouped.values()];
}

/** Non-panel bent/ring/wound-eye pieces that need standalone 1:1 templates. */
function standaloneTemplatesForUnit(
  unit: GuideUnit,
  assembly: Assembly,
  isMoving: boolean,
): { circuit: { piece: Piece; count: number }[]; kinetic: { piece: NumberedKineticPiece; count: number }[] } {
  const panelNums = new Set(unit.partition.panels.flatMap(p => p.pieceNumbers));
  const pieceByNum = new Map(assembly.pieces.map(p => [p.number, p]));
  const kpByNum = new Map(assembly.kineticPieces.map(kp => [kp.number, kp]));

  const circuitMap = new Map<string, { piece: Piece; count: number }>();
  if (!isMoving) {
    for (const num of unit.circuitPieces) {
      if (panelNums.has(num)) continue;
      const p = pieceByNum.get(num);
      if (!p || p.insulated || (p.bends.length === 0 && !p.closed)) continue;
      const key = `c|${p.kind}|L=${Math.round(p.cutLength * 2)}|b=${p.bends.map(b => `${Math.round(b.distance)}:${Math.round(b.angle)}${b.turn}`).join(',')}`;
      const prev = circuitMap.get(key);
      if (prev) prev.count++;
      else circuitMap.set(key, { piece: p, count: 1 });
    }
  }

  const kineticMap = new Map<string, { piece: NumberedKineticPiece; count: number }>();
  for (const num of unit.kineticPieces) {
    if (panelNums.has(num)) continue;
    const kp = kpByNum.get(num);
    if (!kp || kp.kind === 'straight' || kp.kind === 'wound-eye') continue;
    const prev = kineticMap.get(kp.shapeKey);
    if (prev) prev.count++;
    else kineticMap.set(kp.shapeKey, { piece: kp, count: 1 });
  }
  return { circuit: [...circuitMap.values()], kinetic: [...kineticMap.values()] };
}

/** Tools list, short: one line, no explanations. */
function toolsList(design: Design, assembly: Assembly): string[] {
  // A drill bit or dowel is listed only when a step really names it: the winding note, or the piece line
  // ("27 mm each on 2.1 mm bit"). The bearing table is not the source; the steps are.
  const bits = new Set<string>();
  const dowels = new Set<string>();
  for (const step of assembly.steps) {
    const text = [step.note, ...step.pieceLines].join(' ');
    for (const m of text.matchAll(/(\d+(?:\.\d+)?) mm (drill bit|bit|dowel)/g)) {
      if (m[2] === 'dowel') dowels.add(`${m[1]} mm dowel`);
      else bits.add(m[1]);
    }
  }
  const sortedBits = [...bits].sort((a, b) => Number(a) - Number(b));
  const list = [
    `pointed pliers (${millimetres(2 * INSIDE_BEND_RADIUS_MM)} mm rod)`,
    'flush wire cutter',
    'paper tape',
    'small square metal block',
    '400-grit sandpaper',
    'hand drill',
    'soldering iron, rosin solder, flux',
    'multimeter',
    ...(sortedBits.length ? [`drill bits (${sortedBits.join(', ')})`] : []),
    ...[...dowels].sort((a, b) => Number.parseFloat(a) - Number.parseFloat(b)),
  ];
  return [list.join(', ')];
}

/* -------------------------------------------------------------------------- */
/* Pure audit bundle + sheet count estimator (zero DOM needed, for tests)     */
/* -------------------------------------------------------------------------- */

export type GuideAuditBundle = {
  title: string;
  /** Every piece of text the guide prints outside the drawings, in reading order. */
  texts: string[];
  /** Text on the cover: title, problems, draft line, caption, size, tools, shopping list and the warning box. */
  coverTexts: string[];
  /** Short lines of "Before you start" (general technique, said once). */
  startLines: string[];
  /** Every heading the printed guide shows: warning titles, section titles and step titles, as printed. */
  headings: string[];
  drawings: { name: string; drawing: Drawing }[];
  realSizeDrawings: { name: string; drawing: Drawing }[];
  stepDrawings: { stepNumber: number; drawing: Drawing }[];
  estimatedSheets: number;
};

/** The lines the builder must know to be safe and succeed, each said exactly once per guide. */
export function mustStayLines(design: Design): { key: string; re: RegExp }[] {
  const { spec } = design;
  const tabbed = spec.parts.some(p => p.type.startsWith('cell18650-') && p.type !== 'cell18650-bare');
  const holder = spec.parts.some(p => p.type === 'kc-batteryholder-18650' || p.type === 'holder-18650-open');
  const coin = spec.parts.some(p => p.type.startsWith('kc-keystone-10') || p.type === 'kc-keystone-500');
  const aa = spec.parts.some(p => p.type === 'kc-keystone-2462-2xaa');
  const ptc = spec.parts.some(p => p.type.startsWith('kc-ptc-'));
  const selfBoard = !tabbed && !holder && !coin && !aa && !ptc ? selfPoweredBoardName(spec) : null;
  const ballast = spec.parts.some(p => p.type === 'kc-r-axial-din0414-l11-9');
  const lines: { key: string; re: RegExp }[] = [];
  if (tabbed) lines.push({ key: 'solder on the nickel tabs only', re: /nickel tabs, never the can/ });
  if (tabbed) lines.push({ key: 'fuse in the plus lead at the tab', re: /fuse in the plus lead at the tab/ });
  else if (holder) lines.push({ key: 'fuse in the plus lead at the holder', re: /fuse in the plus lead at the holder/ });
  else if (coin) lines.push({ key: 'coin cell last', re: /coin cell, plus up, last/ });
  else if (aa) lines.push({ key: 'AA cells last', re: /two AA cells last/ });
  else if (ptc) lines.push({ key: 'resettable PTC fuse in the plus lead', re: /resettable PTC fuse in the plus lead/ });
  if (selfBoard) {
    lines.push({ key: 'USB cable unplugged until the meter shows no short', re: /USB cable unplugged until the meter shows no short/ });
    lines.push({ key: 'plug USB into the board after the meter check', re: /Plug a USB cable into the \S+ only after the meter check/ });
  } else {
    lines.push({ key: 'switch off, fuse out until the meter shows no short', re: /switch off and the fuse out until the meter shows no short/ });
  }
  if (spec.parts.some(p => p.type === 'led' || p.type.startsWith('kc-led-'))) lines.push({ key: 'which way the LED goes', re: /LED long leg is plus/i });
  if (ballast) lines.push({ key: 'what heats up', re: /2 W resistor gets hot at stall/ });
  else if (hasSpeedBoard(spec)) lines.push({ key: 'what heats up', re: /gets? hot[^.]*speed board stays cool/ });
  else if (hasDipChip(spec)) lines.push({ key: 'what heats up', re: /chip and any resistor get hot/ });
  else lines.push({ key: 'what heats up', re: /Any resistor gets hot/ });
  lines.push({ key: 'disconnect at once if something gets hot', re: /at once if anything gets hot/i });
  return lines;
}

/** Close bare plus/ground stretches the builder must sleeve, worst first. */
function closePowerRuns({ spec, built }: Design, parts: Parts): ClosePowerRun[] {
  return built.closeRuns ?? findClosePowerRuns(spec, built, parts);
}

/** The one warning paragraph: power safety in short plain lines. */
export function powerLines(design: Design, parts: Parts = {}): string[] {
  const { spec, built } = design;
  const tabbed = spec.parts.some(p => p.type.startsWith('cell18650-') && p.type !== 'cell18650-bare');
  const holder = spec.parts.some(p => p.type === 'kc-batteryholder-18650' || p.type === 'holder-18650-open');
  const coin = spec.parts.some(p => p.type.startsWith('kc-keystone-10') || p.type === 'kc-keystone-500');
  const aa = spec.parts.some(p => p.type === 'kc-keystone-2462-2xaa');
  const ptc = spec.parts.some(p => p.type.startsWith('kc-ptc-'));
  const selfBoard = !tabbed && !holder && !coin && !aa && !ptc ? selfPoweredBoardName(spec) : null;
  const ballast = spec.parts.some(p => p.type === 'kc-r-axial-din0414-l11-9');
  const lines = selfBoard
    ? ['Leave the USB cable unplugged until the meter shows no short.']
    : ['Switch off and the fuse out until the meter shows no short between plus and ground.'];
  if (tabbed) lines.push('Solder only on the battery nickel tabs, never the can. Keep the fuse in the plus lead at the tab. The cell sits in its brass cradle.');
  else if (holder) lines.push('Fit the 18650 cell last. Keep the fuse in the plus lead at the holder.');
  else if (coin) lines.push('Fit the coin cell, plus up, last.');
  else if (aa) lines.push('Fit the two AA cells last.');
  else if (ptc) lines.push('Keep the resettable PTC fuse in the plus lead. Plug in only after the meter check.');
  else if (selfBoard) lines.push(`Plug a USB cable into the ${selfBoard} only after the meter check.`);
  else lines.push('Plug in only after the meter check.');
  // Only a stretch closer than the keep-apart limit needs a sleeve: a 12 mm gap gets no line.
  for (const run of closePowerRuns(design, parts).filter(run => run.minGapMm < WANTED_POWER_GAP_MM)) {
    const near = run.nearPartId ? `the ${plainPartName(spec, run.nearPartId, parts)}` : 'the supply pins';
    const [x, y, z] = run.at;
    const spot = `${Math.abs(x).toFixed(0)} mm ${x < 0 ? 'left' : 'right'}, ${Math.abs(y).toFixed(0)} mm ${y < 0 ? 'toward you' : 'away'}, ${Math.abs(z).toFixed(0)} mm from the table`;
    const stack = run.overhang ? 'one above the other, ' : '';
    lines.push(`Slide heat-shrink sleeve over the ${millimetres(run.lengthMm)} mm stretch near ${near} where plus and ground run ${millimetres(run.minGapMm)} mm apart, wire surface to surface, ${stack}at ${spot}.`);
  }
  const hasChip = hasDipChip(spec);
  const hasBoard = hasSpeedBoard(spec);
  if (ballast) lines.push('The 2 W resistor gets hot at stall, not when running.');
  else if (hasChip && hasBoard) lines.push('The chip and any resistor get hot; the speed board stays cool.');
  else if (hasChip) lines.push('The chip and any resistor get hot.');
  else if (hasBoard) lines.push('Any resistor gets hot; the speed board stays cool.');
  else lines.push('Any resistor gets hot.');
  lines.push('Disconnect at once if anything gets hot.');
  return lines;
}

/** The size line on the cover: width x depth x height of the finished sculpture. */
export function coverFacts(design: Design): string[] {
  const box = builtBounds(design.built);
  const hours = computePowerBudget(design.spec, design.built).estimatedRuntimeHours;
  const lines = [`Size ${millimetres(box[0])} x ${millimetres(box[1])} x ${millimetres(box[2])} mm`];
  if (hours) lines.push(`Run time about ${hours >= 10 ? Math.round(hours) : hours.toFixed(1)} h`);
  return lines;
}

function builtBounds(built: Built): [number, number, number] {
  const xs: number[] = [], ys: number[] = [], zs: number[] = [];
  for (const p of built.parts) { xs.push(p.box[0], p.box[1]); ys.push(p.box[2], p.box[3]); zs.push(p.box[4], p.box[5]); }
  for (const support of built.supports) for (const path of support.paths) for (const pt of path) { xs.push(pt[0]); ys.push(pt[1]); zs.push(pt[2]); }
  if (!xs.length) return [0, 0, 0];
  return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), Math.max(...zs) - Math.min(...zs)];
}

export function guideAuditData(
  design: Design,
  assembly: Assembly,
  parts: Parts,
  paper: PaperName = 'letter',
): GuideAuditBundle {
  const { spec, built, problems, kineticGuide } = design;
  const { pieces, kineticPieces, legConnections, units, steps } = assembly;
  const page = drawingArea(paper);
  const draftPage = draftingDrawingArea(paper);
  const realArea: Area = { width: draftPage.width - 2, height: Math.max(40, draftPage.height - 2) };
  const mapArea: Area = { width: page.width - 6, height: Math.max(40, page.height - 4) };
  const title = circuitTitle(spec);
  const startLine = startNoteFor(spec, Boolean(kineticGuide?.covered));
  const shop = shoppingList(spec, built, pieces, parts, kineticGuide);
  const coverTexts = [
    title,
    ...(problems.length ? ['DO NOT BUILD', ...problems] : []),
    startLine,
    design.kineticGuide?.covered
      ? `Red plus, black ground, ${frameLegend(built)}brass other wires, blue motion arrows.`
      : 'Red plus, black ground, brass signal.',
    ...coverFacts(design),
    `Tools: ${toolsList(design, assembly)[0]}.`,
    ...shop.flatMap(item => [item.name, shortSearch(item)]),
    ...powerLines(design, parts),
  ];
  const startLines = beforeYouStart(design);
  const texts: string[] = [...coverTexts, ...startLines];

  for (const unit of units) {
    if (unit.name) texts.push(unit.name);
    for (const step of unit.steps) {
      texts.push(step.title, step.note, ...step.pieceLines, ...step.partLines);
    }
  }
  texts.push(...mapCaptions(design));

  const wireByNum = buildWireMap(pieces, kineticPieces);
  const coverDrawing = pictureOf(built, pieces, legConnections, COVER_PICTURE_SIZE, design.meshes, kineticPieces, kineticGuide, spec);
  const layoutReal = realSizeLayoutDrawing(spec, built, pieces, legConnections, design.meshes, realArea, kineticPieces);
  const layoutMap = enlargedMapDrawing(spec, built, parts, pieces, legConnections, mapArea, design.meshes);
  const threeSides = threeSideViewsDrawing(built, pieces, legConnections, mapArea, design.meshes, kineticPieces, kineticGuide, spec);

  const drawings: { name: string; drawing: Drawing }[] = [
    { name: 'cover', drawing: coverDrawing },
    { name: 'layout-real-size', drawing: layoutReal },
    { name: 'layout-enlarged-map', drawing: layoutMap },
    { name: 'three-sides-final', drawing: threeSides },
  ];
  const realSizeDrawings: { name: string; drawing: Drawing }[] = [
    { name: 'layout-real-size', drawing: layoutReal },
  ];
  if (hasDipChip(spec)) drawings.push({ name: 'chip-pinout', drawing: chipPinoutDrawing() });
  if (hasLed(spec)) drawings.push({ name: 'led-polarity', drawing: ledPolarityDrawing() });

  const isMoving = Boolean(kineticGuide?.covered);
  const draftCardSizes: Area[] = [];
  for (const unit of units) {
    const matItems = matItemsForUnit(unit, design, assembly, parts);
    if (matItems.length > 0) drawings.push({ name: `mat-${unit.id}`, drawing: unitMatDrawing(matItems, page.width) });
    const panelGroups = new Map<string, typeof unit.partition.panels>();
    if (unit.id !== 'circuit-unit') {
      for (const panel of unit.partition.panels) {
        const arr = panelGroups.get(panel.shapeKey) ?? [];
        arr.push(panel);
        panelGroups.set(panel.shapeKey, arr);
      }
      for (const group of panelGroups.values()) {
        const panel = group[0];
        const pd = panelDrawing(panel, wireByNum, realArea, group.length);
        drawings.push({ name: `panel-${panel.id}`, drawing: pd });
        realSizeDrawings.push({ name: `panel-${panel.id}`, drawing: pd });
        draftCardSizes.push({ width: Math.min(draftPage.width, pd.size.width), height: pd.size.height + 10 });
      }
    }
    const standalone = standaloneTemplatesForUnit(unit, assembly, isMoving);
    for (const { piece, count } of standalone.circuit) {
      for (let sIdx = 0; sIdx < piece.sections.length; sIdx++) {
        const sd = sectionDrawing(piece, sIdx, realArea, spec, parts, count);
        drawings.push({ name: `template-${partName(piece, sIdx)}`, drawing: sd });
        realSizeDrawings.push({ name: `template-${partName(piece, sIdx)}`, drawing: sd });
        draftCardSizes.push({ width: Math.min(draftPage.width, sd.size.width), height: sd.size.height + 10 });
      }
    }
    for (const { piece, count } of standalone.kinetic) {
      const kd = kineticPieceTemplateDrawing(piece, realArea, count);
      drawings.push({ name: `ktemplate-${piece.number}`, drawing: kd });
      realSizeDrawings.push({ name: `ktemplate-${piece.number}`, drawing: kd });
      draftCardSizes.push({ width: Math.min(draftPage.width, kd.size.width), height: kd.size.height + 10 });
    }
  }

  let globalStepNum = 0;
  const stepDrawings: { stepNumber: number; drawing: Drawing }[] = [];
  for (const step of steps) {
    globalStepNum++;
    const picSize = stepPictureSize(step);
    const drawing = stepPictureDrawing(
      spec, built, pieces, legConnections, step, picSize, design.meshes, kineticPieces, kineticGuide, parts,
    );
    drawings.push({ name: `step-${globalStepNum}`, drawing });
    stepDrawings.push({ stepNumber: globalStepNum, drawing });
  }
  // Drawing labels belong to the drawings (marks and colours live there); tests audit those separately.

  const bodyH = PAPERS[paper].height - 50;
  const coverH = 10 + COVER_PICTURE_SIZE.height + 14 + shop.length * 4.5 + (hasDipChip(spec) || hasLed(spec) ? 36 : 0) + 26;
  const partsH = 0;
  const coverAndPartsSheets = Math.max(1, Math.ceil((coverH + partsH) / (bodyH * 0.94)));
  const realTiles = Math.max(1, Math.ceil(layoutReal.size.width / realArea.width) * Math.ceil(layoutReal.size.height / realArea.height));
  const layoutSheets = realTiles + 1;
  const matH = units.reduce((sum, u) => {
    const n = matItemsForUnit(u, design, assembly, parts).length;
    return sum + (n ? Math.ceil(n / Math.min(4, Math.max(2, n))) * 14.4 + 7 : 0);
  }, 0);
  const stepsH = steps.reduce((sum, s) => sum + stepPictureSize(s).height + 4.5, 0);
  const instructionSheets = Math.max(1, Math.ceil((matH + stepsH) / (bodyH * 0.92)));
  const draftBody = draftingBodyArea(paper);
  const packedDraftSheets = draftCardSizes.length > 0
    ? packDraftSheets(draftCardSizes, draftBody.width, draftBody.height).length
    : 0;
  const estimatedSheets = coverAndPartsSheets + layoutSheets + instructionSheets + packedDraftSheets + 1;

  const headings = [
    ...(problems.length ? ['Do not build'] : []),
    ...(hasDipChip(spec) || hasLed(spec) ? ['Warning'] : []),
    'Before you start',
    ...units.flatMap(unit => [...(unit.name ? [unit.name] : []), ...unit.steps.map(step => step.title)]),
    'Part map',
    'Finished',
    'Real-size layout',
    ...(draftCardSizes.length > 0 ? ['Material, 1:1'] : []),
  ];
  return { title, texts, coverTexts, startLines, headings, drawings, realSizeDrawings, stepDrawings, estimatedSheets };
}

/* -------------------------------------------------------------------------- */
/* DOM chapter builders for guide.html                                        */
/* -------------------------------------------------------------------------- */

const card = (title: string, drawing: Node, caption = '', look = '', attrs: Record<string, string> = {}) =>
  element('figure', { ...(look ? { class: look } : {}), ...attrs }, element('figcaption', {}, title ? element('b', {}, title) : '', caption ? element('span', {}, caption) : ''), drawing);

let tileGroupCounter = 0;
const tiled = (pictures: SVGElement[], title: string, caption: string, look = '') => {
  const groupId = pictures.length > 1 ? `tg-${++tileGroupCounter}` : '';
  return pictures.map((picture, index) => {
    const el = card(
      pictures.length > 1 ? `${title}, part ${index + 1}` : title,
      picture,
      caption,
      look,
      groupId ? { 'data-tile-group': groupId, 'data-tile-index': String(index), 'data-own-sheet': 'true' } : {},
    );
    // The caption wraps inside the drawing's width, so the card is never wider than its drawing.
    const cap = el.firstElementChild as HTMLElement;
    const w = picture.getAttribute('width');
    if (w) cap.style.maxWidth = w;
    return el;
  });
};

function fittedSvg(svg: SVGElement, area: Area): SVGElement {
  const w = parseFloat(svg.getAttribute('width') ?? '0');
  const h = parseFloat(svg.getAttribute('height') ?? '0');
  if (w > 0 && h > 0 && (w > area.width || h > area.height)) {
    const scale = Math.min(area.width / w, area.height / h);
    svg.setAttribute('width', `${(w * scale).toFixed(2)}mm`);
    svg.setAttribute('height', `${(h * scale).toFixed(2)}mm`);
  }
  return svg;
}

/** "Before you start": the general technique, said once, at most eight short lines. */
export function beforeYouStart(design: Design): string[] {
  const { spec, kineticGuide } = design;
  const lines = [
    'Check that the 100 mm line on the 1:1 sheets measures 100 mm before you start.',
    'Straighten coiled brass in a drill. Tape flat pieces over their 1:1 drawing.',
    'Cut and bend all pieces of a shape together, then compare them in your hand.',
    'Hold uprights and feet square against a small metal block while you solder.',
    'Slide the sleeve on before you solder.',
    'Touch the iron to chip and LED legs 2 seconds at most.',
  ];
  if (hasLed(spec)) lines.push('LED long leg is plus. The flat side is minus.');
  if (hasDipChip(spec)) lines.push('Chip notch marks pin 1.');
  if (kineticGuide?.covered) lines.push('Test every shaft by hand before you couple the motor.');
  return lines.slice(0, 8);
}

function cover(design: Design, assembly: Assembly, parts: Parts): Chapter {
  const { spec, built, problems, kineticGuide } = design;
  const { pieces, kineticPieces, legConnections } = assembly;
  const title = circuitTitle(spec);
  const startLine = startNoteFor(spec, Boolean(kineticGuide?.covered));
  const shop = shoppingList(spec, built, pieces, parts, kineticGuide);
  const shopRows = shop.map(item =>
    element(
      'tr',
      {},
      element('td', { class: 'num' }, String(item.qty)),
      element('td', {}, item.bands ? element('span', {}, swatchesNode(item.bands), item.name) : item.name),
      element('td', {}, shortSearch(item)),
    ),
  );
  const diagrams: HTMLElement[] = [];
  if (hasDipChip(spec)) diagrams.push(element('figure', {}, chipPinoutDrawing().toSvg()));
  if (hasLed(spec)) diagrams.push(element('figure', {}, ledPolarityDrawing().toSvg()));
  const facts = coverFacts(design);
  const belts = Boolean(kineticGuide && (kineticGuide.beltPaths.length > 0 || kineticGuide.softWires.length > 0));
  const caption = kineticGuide?.covered
    ? `Red plus, black ground, ${frameLegend(built)}brass other wires${belts ? ', dashed flexible leads' : ''}, blue motion arrows.`
    : 'Red plus, black ground, brass signal.';

  return {
    title,
    flow: true,
    blocks: [
      element('h1', {}, title),
      ...(problems.length
        ? [element('div', { class: 'warning' }, heading('Do not build'), ...problems.map(problem => paragraph(problem)))]
        : []),
      paragraph(startLine),
      element('div', { class: 'picture' }, pictureOf(built, pieces, legConnections, COVER_PICTURE_SIZE, design.meshes, kineticPieces, kineticGuide, spec).toSvg()),
      paragraph(caption, 'caption'),
      element('div', { class: 'cover-facts' },
        element('p', {}, facts.join('. ') + (facts.length ? '.' : '')),
        element('p', {}, `Tools: ${toolsList(design, assembly)[0]}.`)),
      heading('Shopping list'),
      element('table', { class: 'table' },
        element('thead', {}, element('tr', {}, element('th', {}, 'Qty'), element('th', {}, 'Part'), element('th', {}, 'Search for'))),
        element('tbody', {}, ...shopRows)),
      ...(diagrams.length ? [element('div', { class: 'diagrams-row' }, ...diagrams)] : []),
      element('div', { class: 'warning' }, heading('Warning'), ...powerLines(design, parts).map(line => paragraph(line))),
    ],
  };
}

/** The searchable words on a shopping line: the quoted search if there is one, else the detail without advice. */
export function shortSearch(item: { name: string; detail: string }): string {
  const quoted = /search\s+"([^"]+)"/i.exec(item.detail)?.[1];
  if (quoted) return quoted;
  const wire = /^(\d+(?:\.\d+)?) mm half-hard brass wire$/.exec(item.name);
  if (wire) return `${wire[1]} mm half hard brass wire`;
  if (/^24 AWG insulated hookup wire/.test(item.name)) return '24 AWG hookup wire and heat-shrink tube';
  const resistor = /^(\d+(?:\.\d+)?[kKmM]?\s*(?:ohm|Ω)?)\s*(\d+ W )?resistor$/.exec(item.name);
  if (resistor) {
    const value = resistor[1].replace(/\s+/g, ' ').trim();
    return resistor[2] ? `${value} ${resistor[2]}wirewound resistor` : `${value} 1/4 W carbon film resistor`;
  }
  const led = /^((?:\d+ mm )?)(red|green|blue|yellow|orange|white|warm white)(?: \d+)? LED$/.exec(item.name);
  if (led) return `${led[1] || '5 mm '}LED ${led[2]}`;
  if (/capacitor/.test(item.name)) return `${item.name.replace(/ capacitor$/, '')} through-hole capacitor`;
  if (/tabbed/i.test(item.name)) return '18650 lithium cell, spot-welded solder tabs';
  // Kinetic hardware lines explain the part in the detail: a short searchable name from it.
  const plainDetail = item.detail.replace(/^search\s+/i, '').split(/[—(]/)[0].trim();
  if (/^(Insulates|The )/.test(plainDetail)) return item.name.replace(/\s*\(.*$/, '');
  if (plainDetail && plainDetail.toLowerCase() !== item.name.toLowerCase()) return plainDetail;
  return item.name;
}

function enlargedMapChapter({ spec, built, meshes }: Design, { pieces, legConnections }: Assembly, parts: Parts, page: Area): Chapter {
  const mapArea: Area = { width: page.width - 6, height: Math.max(40, page.height - 4) };
  const enlarged = enlargedMapDrawing(spec, built, parts, pieces, legConnections, mapArea, meshes);
  return {
    title: 'Part map',
    blocks: [card('Part map', fittedSvg(enlarged.toSvg(), mapArea), '', 'map-card')],
  };
}

function realSizeLayoutChapter({ spec, built, meshes }: Design, { pieces, kineticPieces, legConnections }: Assembly, draftPage: Area, wireDiaMm: number): Chapter {
  const realArea: Area = { width: draftPage.width - 2, height: Math.max(40, draftPage.height - 2) };
  const realSize = realSizeLayoutDrawing(spec, built, pieces, legConnections, meshes, realArea, kineticPieces);
  const realPictures = realSize.pictures(realArea);
  return {
    title: 'Real-size layout',
    realSize: true,
    unitName: 'Real-size layout',
    wireDiaMm,
    blocks: tiled(realPictures, 'Real-size layout', 'Tape this sheet flat to the table. Twist the wire on the drawing.', 'draft-card'),
  };
}

function stepCard(
  design: Design,
  assembly: Assembly,
  parts: Parts,
  step: Step,
  globalIndex: number,
): HTMLElement {
  const { spec, built, kineticGuide } = design;
  const { pieces, kineticPieces, legConnections } = assembly;
  const picSize = stepPictureSize(step);
  const stepPic = fittedSvg(
    stepPictureDrawing(
      spec, built, pieces, legConnections, step, picSize, design.meshes, kineticPieces, kineticGuide, parts,
    ).toSvg(),
    picSize,
  );
  const lines = [...step.pieceLines, ...step.partLines];
  return element(
    'article',
    { class: `step ${step.kind}` },
    element(
      'div',
      { class: 'step-grid', style: `--pic-w:${picSize.width}mm` },
      element('div', { class: 'step-pic' }, stepPic),
      element(
        'div',
        { class: 'step-text' },
        element('div', { class: 'step-head' }, element('span', { class: 'step-number' }, String(globalIndex)), element('h3', {}, step.title)),
        ...(step.note ? [element('p', { class: 'step-note' }, step.note)] : []),
        ...(lines.length ? [element('ul', { class: 'piece-list' }, ...lines.map(d => element('li', {}, d)))] : []),
      ),
    ),
  );
}

/** Builds one named Unit: mat picture (new work only), flat panels (1:1), step cards, and 1:1 bend templates. */
type SizedDraftCard = { el: HTMLElement; width: number; height: number; ownSheet: boolean };

function buildUnitContent(
  unit: GuideUnit,
  design: Design,
  assembly: Assembly,
  parts: Parts,
  page: Area,
  draftPage: Area,
  wireByNum: Map<number, AnyNumberedWire>,
  stepCounter: { value: number },
): { stepChapter: Chapter; draftCards: SizedDraftCard[] } {
  const blocks: HTMLElement[] = [];
  const draftCards: SizedDraftCard[] = [];
  const draftArea: Area = { width: draftPage.width - 2, height: Math.max(40, draftPage.height - 2) };
  const addDraftDrawing = (drawing: Drawing, title: string, caption: string, look: string) => {
    const pics = drawing.pictures(draftArea);
    const els = tiled(pics, title, caption, look);
    for (const el of els) {
      draftCards.push({
        el,
        width: Math.min(draftPage.width, drawing.size.width),
        height: drawing.size.height + 10,
        ownSheet: el.dataset.ownSheet === 'true',
      });
    }
  };

  const matItems = matItemsForUnit(unit, design, assembly, parts);
  if (matItems.length > 0) {
    const mat = unitMatDrawing(matItems, page.width);
    blocks.push(
      card(
        unit.name ? `${unit.name} pieces` : 'Pieces',
        fittedSvg(mat.toSvg(), { width: page.width, height: page.height - 16 }),
        '',
        'mat-card',
      ),
    );
  }

  const panelGroups = new Map<string, typeof unit.partition.panels>();
  if (unit.id !== 'circuit-unit') {
    for (const panel of unit.partition.panels) {
      const arr = panelGroups.get(panel.shapeKey) ?? [];
      arr.push(panel);
      panelGroups.set(panel.shapeKey, arr);
    }
  }
  for (const group of panelGroups.values()) {
    const rep = group[0];
    const count = group.length;
    const pd = panelDrawing(rep, wireByNum, draftArea, count);
    const title = count > 1 ? `Make ${count} the same, 1:1` : '1:1 drawing';
    addDraftDrawing(pd, title, 'Bend the wires on the outlines. Solder every crossed circle flat.', 'panel-card draft-card');
  }

  for (const step of unit.steps) {
    stepCounter.value++;
    blocks.push(stepCard(design, assembly, parts, step, stepCounter.value));
  }

  const standalone = standaloneTemplatesForUnit(unit, assembly, Boolean(design.kineticGuide?.covered));
  for (const { piece, count } of standalone.circuit) {
    for (let sIdx = 0; sIdx < piece.sections.length; sIdx++) {
      const title = `Piece #${partName(piece, sIdx)}, 1:1${count > 1 ? `, make ${count}` : ''}`;
      const caption = sIdx === 0
        ? `${shortNetName(design.spec, design.built, piece.net, parts)}, cut ${millimetres(piece.cutLength)} mm`
        : `first ${rollText(piece.bends[piece.sections[sIdx].firstBend])}`;
      addDraftDrawing(sectionDrawing(piece, sIdx, draftArea, design.spec, parts, count), title, caption, 'tpl-card draft-card');
    }
  }
  for (const { piece, count } of standalone.kinetic) {
    const title = `Piece #${piece.number}, 1:1${count > 1 ? `, make ${count}` : ''}`;
    const caption = piece.kind === 'wound-eye'
      ? `Cut ${millimetres(piece.cutLengthMm)} mm, wind 2 turns on ${(piece.mandrelDiaMm ?? 1.5).toFixed(1)} mm drill bit.`
      : `Cut ${millimetres(piece.cutLengthMm)} mm${piece.kind === 'ring' ? ', close the ring at the crossed circle' : ''}.`;
    addDraftDrawing(kineticPieceTemplateDrawing(piece, draftArea, count), title, caption, 'tpl-card draft-card');
  }

  return { stepChapter: { title: unit.name, flow: true, blocks }, draftCards };
}

const tiltText = ([x, y]: V3) =>
  x % 360 || y % 360
    ? ` (tilted ${Math.round(x % 360)}° around X, ${Math.round(y % 360)}° around Y)`
    : '';

function beforeYouStartChapter(design: Design): Chapter {
  return {
    title: 'Before you start',
    flow: true,
    blocks: [
      heading('Before you start'),
      element('ul', { class: 'plain-list' }, ...beforeYouStart(design).map(line => element('li', {}, line))),
    ],
  };
}

function finalThreeSides({ spec, built, meshes, kineticGuide }: Design, { pieces, kineticPieces, legConnections }: Assembly, page: Area): Chapter {
  const area: Area = { width: page.width - 8, height: Math.max(40, page.height - 22) };
  const hasBelts = Boolean(kineticGuide && (kineticGuide.beltPaths.length > 0 || kineticGuide.softWires.length > 0));
  return {
    title: 'Finished',
    blocks: [
      card(
        'Finished, three sides',
        fittedSvg(threeSideViewsDrawing(built, pieces, legConnections, area, meshes, kineticPieces, kineticGuide, spec).toSvg(), area),
        kineticGuide?.covered
          ? `Red plus, black ground, ${frameLegend(built)}brass other wires${hasBelts ? ', dashed flexible leads' : ''}.`
          : 'Red plus, black ground, brass signal.',
      ),
    ],
  };
}

export function chaptersOf(
  design: Design,
  assembly: Assembly,
  parts: Parts,
  paper: PaperName,
  precomputedWeak?: string[],
): Chapter[] {
  void precomputedWeak;
  const page = drawingArea(paper);
  const draftPage = draftingDrawingArea(paper);
  const wireDiaMm = design.spec.defaults?.wire_dia_mm ?? 1.0;
  const wireByNum = buildWireMap(assembly.pieces, assembly.kineticPieces);
  const stepCounter = { value: 0 };

  const builtUnits = assembly.units.map(u =>
    buildUnitContent(u, design, assembly, parts, page, draftPage, wireByNum, stepCounter),
  );
  const stepChapters = builtUnits.map(u => u.stepChapter);
  const allDraftCards = builtUnits.flatMap(u => u.draftCards);
  const draftBody = draftingBodyArea(paper);
  const packedSheets = packDraftSheets(allDraftCards.filter(c => !c.ownSheet), draftBody.width, draftBody.height);
  const multiTileCards = allDraftCards.filter(c => c.ownSheet);
  const packedDraftBlocks = [...packedSheets.flat().map(c => c.el), ...multiTileCards.map(c => c.el)];
  return [
    cover(design, assembly, parts),
    beforeYouStartChapter(design),
    ...stepChapters,
    enlargedMapChapter(design, assembly, parts, page),
    finalThreeSides(design, assembly, page),
    realSizeLayoutChapter(design, assembly, draftPage, wireDiaMm),
    ...(packedDraftBlocks.length > 0
      ? [{
          title: '1:1 drawings',
          unitName: '1:1 drawings and templates',
          wireDiaMm,
          realSize: true,
          flow: true,
          blocks: packedDraftBlocks,
        }]
      : []),
  ];
}