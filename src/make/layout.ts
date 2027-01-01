// Seeded starting layouts + searchFix ranking for generated circuits.
// Pure TypeScript (no DOM, no Three.js) so the worker and tests run the exact same code.
import { dangers } from '../checks/danger.ts';
import { strength, weakParts } from '../checks/strength.ts';
import { build, getPreRoundPaths } from '../engine/index.ts';
import { placedBox3, rotPt } from '../engine/math.ts';
import { searchFix } from '../fix.ts';
import { hasBodyOverlap, spreadApart } from '../spread.ts';
import type { Built, PartMesh, Parts, RouterStyle, Spec, SpecPart, V3 } from '../types.ts';

export const LAYOUTS_PER_BATCH = 3;
export const DEFAULT_SEED_BUDGET_MS = 1800;
/** How long the page keeps trying new seeds after the first batch found nothing clean. */
export const KEEP_SEARCHING_MS = 20000;
const HALF_PITCH = 1.27;
const BEND_WEIGHT_MM = 10;
const BEND_ANGLE_COS = Math.cos((5 * Math.PI) / 180);

export type LayoutCandidate = {
  seed: number;
  spec: Spec;
  built: Built;
  dangerMessages: string[];
  weakMessages: string[];
  faults: number;
  dangers: number;
  weak: number;
  weakControls: number;
  wireLengthMm: number;
  bends: number;
  calmness: number;
};

export type LayoutBatchResult = {
  clean: LayoutCandidate[];
  best: LayoutCandidate;
  tried: LayoutCandidate[];
  nextSeed: number;
};

/** Deterministic Park-Miller PRNG: same seed always gives the same sequence. */
function seededRandom(seed: number): () => number {
  let state = ((Math.abs(Math.floor(seed)) * 16807) % 2147483646) + 1;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

function snapHalfPitch(value: number): number {
  return Math.round(value / HALF_PITCH) * HALF_PITCH;
}

function partArea(part: SpecPart, parts: Parts): number {
  const meta = parts[part.type];
  if (!meta) return 10;
  const [x0, x1, y0, y1] = meta.box;
  return Math.max(1, (x1 - x0) * (y1 - y0));
}

function partSize(part: SpecPart, rot: V3, parts: Parts): [number, number] {
  const meta = parts[part.type];
  if (!meta) return [8, 8];
  const box = placedBox3([0, 0, 0], rot, meta.box);
  return [Math.max(2, box[1] - box[0]), Math.max(2, box[3] - box[2])];
}

function isRailNet(name: string): boolean {
  return /^(gnd|vss|0v|5v|3v3|9v|vcc|vdd|vbus|vsys|pwr|power)/i.test(name);
}

const SUPPLY_CHAIN_IDS = new Set(['power', 'usb1', 'fuse1', 'sw_pwr', 'bat1', 'fuse_cell', 'chg1', 'ptc1']);

/** Splits generated parts into per-block groups (`b1_`, `b2_`, ... or single `b0`) plus optional shared supply chain parts. */
function groupByBlock(spec: Spec): { supplyParts: SpecPart[]; groups: SpecPart[][] } {
  const supplyParts: SpecPart[] = [];
  const byKey = new Map<string, SpecPart[]>();
  for (const part of spec.parts) {
    if (SUPPLY_CHAIN_IDS.has(part.id)) {
      supplyParts.push(part);
      continue;
    }
    const match = part.id.match(/^(b\d+)_/);
    const key = match ? match[1] : 'b0';
    const list = byKey.get(key) ?? [];
    list.push(part);
    byKey.set(key, list);
  }
  return { supplyParts, groups: [...byKey.values()] };
}

/** Builds signal-connection adjacency within a group of parts so coupled parts (e.g. resistor + LED) stay neighbours. */
function buildAdjacency(group: SpecPart[], spec: Spec): Map<string, string[]> {
  const memberIds = new Set(group.map(part => part.id));
  const adj = new Map<string, Set<string>>();
  for (const part of group) adj.set(part.id, new Set());
  for (const net of spec.nets) {
    if (isRailNet(net.name)) continue;
    const ids = [...new Set(net.pins.map(([id]) => id).filter(id => memberIds.has(id)))];
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        adj.get(ids[i])!.add(ids[j]);
        adj.get(ids[j])!.add(ids[i]);
      }
    }
  }
  return new Map([...adj].map(([id, set]) => [id, [...set]]));
}

/** Orders parts inside one block starting from the largest/most-connected anchor, varying sibling order with `random`. */
function orderBlockParts(group: SpecPart[], spec: Spec, parts: Parts, random: () => number): SpecPart[] {
  const byId = new Map(group.map(part => [part.id, part]));
  const adj = buildAdjacency(group, spec);
  const score = (part: SpecPart) => partArea(part, parts) + (adj.get(part.id)?.length ?? 0) * 40;
  const sorted = [...group].sort((a, b) => score(b) - score(a));

  const visited = new Set<string>();
  const ordered: SpecPart[] = [];
  const visitChain = (id: string) => {
    visited.add(id);
    ordered.push(byId.get(id)!);
    const neighbours = (adj.get(id) ?? []).filter(next => !visited.has(next));
    // Shuffle sibling order deterministically so different seeds fan branches in different orders,
    // while following each branch (e.g. resistor -> LED) depth-first so coupled pairs stay adjacent.
    for (let i = neighbours.length - 1; i > 0; i--) {
      const swapWith = Math.floor(random() * (i + 1));
      [neighbours[i], neighbours[swapWith]] = [neighbours[swapWith], neighbours[i]];
    }
    for (const next of neighbours) {
      if (!visited.has(next)) visitChain(next);
    }
  };
  for (const root of sorted) {
    if (!visited.has(root.id)) visitChain(root.id);
  }
  return ordered;
}

function chooseRotation(part: SpecPart, parts: Parts, variant: number, random: () => number): V3 {
  const meta = parts[part.type];
  if (meta?.display) {
    // Pick upright display rotations where the screen stands above the table (z0 >= -5 mm) rather than upside down.
    const candidates: V3[] = [[90, 0, -90], [-90, 0, 0], [90, 0, 90], [-90, 0, 180]];
    const upright = candidates.filter(rot => placedBox3([0, 0, 0], rot, meta.box)[4] >= -5);
    if (upright.length > 0) return upright[variant % upright.length];
    return variant % 2 === 0 ? [90, 0, -90] : [-90, 0, 0];
  }
  if (part.type === 'pico') {
    const turns = [360, 270, 90, 180];
    return [0, 0, turns[variant % turns.length]];
  }
  if (part.type === 'ne555') {
    const turns = [360, 90, 180, 270];
    return [0, 0, turns[variant % turns.length]];
  }
  if (part.type === 'resistor' || part.type === 'led' || part.type === 'ecap' || part.type === 'power') {
    const angles = [360, 90, 180, 270];
    const index = variant === 0 ? 0 : Math.floor(random() * angles.length);
    return [0, 0, angles[index]];
  }
  return [0, 0, 360];
}

function spreadWithOrder(spec: Spec, parts: Parts, room: number, order: string[]): Spec {
  const rank = new Map(order.map((id, index) => [id, index]));
  const reordered: Spec = {
    ...spec,
    parts: [...spec.parts].sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0)),
  };
  const spread = spreadApart(reordered, parts, room);
  const posById = new Map(spread.parts.map(part => [part.id, part.pos]));
  return {
    ...spec,
    parts: spec.parts.map(part => ({ ...part, pos: [...(posById.get(part.id) ?? part.pos)] as V3 })),
  };
}

function isBoardPart(part: SpecPart, parts: Parts): boolean {
  return part.type === 'pico' || parts[part.type]?.kind === 'board';
}

/** Places a board's peripheral branches on BOTH header sides of the board, ordered by the board pins they connect to. */
function placeBoardTwoSided(
  anchor: SpecPart,
  anchorRot: V3,
  anchorW: number,
  anchorH: number,
  rest: SpecPart[],
  spec: Spec,
  parts: Parts,
  room: number,
  variant: number,
  random: () => number,
  placed: Map<string, SpecPart>,
) {
  const boardMeta = parts[anchor.type];
  const boardPinPos = new Map<string, V3>();
  if (boardMeta) {
    for (const [name, pt] of boardMeta.pins) {
      boardPinPos.set(name, rotPt(anchorRot, pt));
    }
  }

  // Map every non-board part to the board signal pin positions it touches directly.
  const directPinPts = new Map<string, V3[]>();
  const adj = buildAdjacency([anchor, ...rest], spec);
  for (const net of spec.nets) {
    if (isRailNet(net.name)) continue;
    const bPins = net.pins
      .filter(([id]) => id === anchor.id)
      .map(([, pin]) => boardPinPos.get(pin))
      .filter((pt): pt is V3 => Boolean(pt));
    if (bPins.length === 0) continue;
    for (const [id] of net.pins) {
      if (id === anchor.id) continue;
      const list = directPinPts.get(id) ?? [];
      list.push(...bPins);
      directPinPts.set(id, list);
    }
  }

  // Group rest parts into connected components (branches) excluding the board itself.
  const byId = new Map(rest.map(part => [part.id, part]));
  const seen = new Set<string>();
  const branches: { parts: SpecPart[]; pinX: number; pinY: number; hasPin: boolean }[] = [];

  // Prefer starting each branch at a part directly attached to a board signal pin so helper -> load orders outward.
  const orderedRoots = [...rest].sort((a, b) => {
    const aDirect = directPinPts.has(a.id) ? 1 : 0;
    const bDirect = directPinPts.has(b.id) ? 1 : 0;
    if (aDirect !== bDirect) return bDirect - aDirect;
    return partArea(a, parts) - partArea(b, parts);
  });

  for (const root of orderedRoots) {
    if (seen.has(root.id)) continue;
    const chain: SpecPart[] = [];
    const queue = [root.id];
    seen.add(root.id);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const p = byId.get(cur);
      if (p) chain.push(p);
      for (const nxt of adj.get(cur) ?? []) {
        if (nxt === anchor.id || seen.has(nxt) || !byId.has(nxt)) continue;
        seen.add(nxt);
        queue.push(nxt);
      }
    }
    const pts = chain.flatMap(p => directPinPts.get(p.id) ?? []);
    const pinX = pts.length ? pts.reduce((s, p) => s + p[0], 0) / pts.length : 0;
    const pinY = pts.length ? pts.reduce((s, p) => s + p[1], 0) / pts.length : 0;
    branches.push({ parts: chain, pinX, pinY, hasPin: pts.length > 0 });
  }

  const tallBoard = anchorH >= anchorW;
  const negSide: typeof branches = [];
  const posSide: typeof branches = [];
  for (const br of branches) {
    const coord = tallBoard ? br.pinX : br.pinY;
    if (br.hasPin ? coord < 0 : negSide.length <= posSide.length) negSide.push(br);
    else posSide.push(br);
  }

  // Sort each side monotonically along the board's long axis so wires fan straight out without crossing.
  const sortAlong = (a: (typeof branches)[number], b: (typeof branches)[number]) =>
    tallBoard ? a.pinY - b.pinY : a.pinX - b.pinX;
  negSide.sort(sortAlong);
  posSide.sort(sortAlong);

  const pitch = Math.max(9, room + 3);
  const stepOut = Math.max(9, room + 3);
  const sideGap = (tallBoard ? anchorW : anchorH) / 2 + room + 4;

  const placeSide = (list: typeof branches, dir: -1 | 1) => {
    const n = list.length;
    if (n === 0) return;
    // Compute per-branch slot widths along the long axis so large parts (OLED, relay, motor) get room.
    const spans = list.map(br => {
      let maxAlong = 8;
      for (const p of br.parts) {
        const [pw, ph] = partSize(p, chooseRotation(p, parts, variant, random), parts);
        maxAlong = Math.max(maxAlong, tallBoard ? ph : pw);
      }
      return Math.max(pitch, maxAlong + room * 0.7);
    });
    const total = spans.reduce((s, v) => s + v, 0);
    let cursor = -total / 2;
    for (let i = 0; i < n; i++) {
      const along = cursor + spans[i] / 2;
      cursor += spans[i];
      let outDist = sideGap;
      for (let k = 0; k < brLength(list[i]); k++) {
        const part = list[i].parts[k];
        const rot = chooseRotation(part, parts, variant, random);
        const [pw, ph] = partSize(part, rot, parts);
        const depth = tallBoard ? pw : ph;
        const posOut = dir * (outDist + depth / 2);
        const x = tallBoard ? posOut : along;
        const y = tallBoard ? along : posOut;
        placed.set(part.id, { ...part, pos: [snapHalfPitch(x), snapHalfPitch(y), 0], rot });
        outDist += depth + stepOut * 0.75;
      }
    }
  };
  const brLength = (b: (typeof branches)[number]) => b.parts.length;

  placeSide(negSide, -1);
  placeSide(posSide, 1);
}

function layoutBlockLocally(
  group: SpecPart[],
  spec: Spec,
  parts: Parts,
  seed: number,
  room: number,
  random: () => number,
): { parts: SpecPart[]; box: [number, number, number, number] } {
  const variant = Math.abs(seed - 1) % 3;
  const ordered = orderBlockParts(group, spec, parts, random);
  // Keep a controller board as the anchor so peripherals fan around it.
  const boardIdx = ordered.findIndex(part => isBoardPart(part, parts));
  if (boardIdx > 0) {
    const [b] = ordered.splice(boardIdx, 1);
    ordered.unshift(b);
  }
  const anchor = ordered[0];
  const anchorRot = chooseRotation(anchor, parts, variant, random);
  const [anchorW, anchorH] = partSize(anchor, anchorRot, parts);
  const placed = new Map<string, SpecPart>();
  placed.set(anchor.id, { ...anchor, pos: [0, 0, 0], rot: anchorRot });

  const hasBoard = isBoardPart(anchor, parts);
  const hasDisplay = ordered.some(part => parts[part.type]?.display);

  if (hasBoard && hasDisplay && ordered.length === 2) {
    // Board + display: stand the screen facing the board's GPIO side with clear SPI wiring room.
    const other = ordered[1];
    const otherRot = chooseRotation(other, parts, variant, random);
    const [otherW, otherH] = partSize(other, otherRot, parts);
    const gap = Math.max(room + 8, 14);
    const offset = variant === 0
      ? [0, -(anchorH / 2 + otherH / 2 + gap)]
      : variant === 1
        ? [anchorW / 2 + otherW / 2 + gap, 0]
        : [-(anchorW / 2 + otherW / 2 + gap), 4];
    placed.set(other.id, { ...other, pos: [snapHalfPitch(offset[0]), snapHalfPitch(offset[1]), 0], rot: otherRot });
  } else if (hasBoard && ordered.length >= 8) {
    placeBoardTwoSided(anchor, anchorRot, anchorW, anchorH, ordered.slice(1), spec, parts, room, variant, random, placed);
  } else if (hasBoard && ordered.length > 2) {
    // Board + branches (e.g. resistor->LED pairs, buttons, knobs): fan each branch out from the board in paired columns.
    // A display among them stands sideways over the board's pin zone, so the board groups that hold a display
    // (its series resistors and bus) go around it: display kept a full lane clear of the board, the rest of the
    // group beside the board on the far side of the display.
    const rest = ordered.slice(1);
    const display = rest.find(part => parts[part.type]?.display);
    if (display) {
      const gap = Math.max(room + 8, 14);
      const dispRot = chooseRotation(display, parts, variant, random);
      const dispBox = placedBox3([0, 0, 0], dispRot, parts[display.type]!.box);
      const lane = Math.max(dispBox[1] - dispBox[0], dispBox[3] - dispBox[2], dispBox[5] - dispBox[4]) / 2;
      const span = Math.ceil(Math.max(anchorW, anchorH) / 2 + lane + gap);
      // Given a direction d and side s (perpendicular), the display stands at d * span.
      const horizontal = variant !== 2;
      const sign = variant === 0 ? 1 : -1;
      const [dispX, dispY] = horizontal ? [0, sign * span] : [sign * span, 0];
      placed.set(display.id, { ...display, pos: [snapHalfPitch(dispX), snapHalfPitch(dispY), 0], rot: dispRot });
      const adj = buildAdjacency(group, spec);
      const others = rest.filter(part => part.id !== display.id);
      // Side step away from the display's lane, starting opposite the display's own half of the row.
      random(); // same draw count as the plain branch below, so other blocks keep their random sequence
      let along = -lane - 2;
      for (let k = 0; k < others.length; k++) {
        const part = others[k];
        const rot = chooseRotation(part, parts, variant, random);
        const [w, h] = partSize(part, rot, parts);
        const step = Math.max(w, h) + 8;
        along += step / 2 + (adj.get(part.id)?.includes(display.id) ? 0 : lane);
        const across = Math.max(anchorW, anchorH) / 2 + Math.max(w, h) / 2 + Math.max(gap, 12);
        const x = horizontal ? along : sign * across;
        const y = horizontal ? -sign * across : along;
        placed.set(part.id, { ...part, pos: [snapHalfPitch(x), snapHalfPitch(y), 0], rot });
        along += step / 2;
      }
    } else {
      const adj = buildAdjacency(group, spec);
    const branches: SpecPart[][] = [];
    for (const part of rest) {
      const prevBranch = branches[branches.length - 1];
      const prevPart = prevBranch?.[prevBranch.length - 1];
      const connectedToPrev = prevPart && (adj.get(part.id) ?? []).includes(prevPart.id);
      if (connectedToPrev && prevBranch.length < 2) {
        prevBranch.push(part);
      } else {
        branches.push([part]);
      }
    }
    const side = variant === 1 ? -1 : 1;
    const baseY = side * (anchorH / 2 + room + 6);
    const pitch = Math.max(10, room + 5);
    const cols = branches.length;
    for (let colIdx = 0; colIdx < cols; colIdx++) {
      const col = colIdx - (cols - 1) / 2;
      const branch = branches[colIdx];
      for (let row = 0; row < branch.length; row++) {
        const part = branch[row];
        const rot = chooseRotation(part, parts, variant, random);
        const x = variant === 2 ? side * (anchorW / 2 + room + 8 + row * 11) : col * pitch;
        const y = variant === 2 ? col * pitch : baseY + side * row * 10;
        placed.set(part.id, { ...part, pos: [snapHalfPitch(x), snapHalfPitch(y), 0], rot });
      }
    }
    }
  } else {
    // General block (NE555 blinker, LED array, etc.): pair connected parts or ring them around the anchor.
    const rest = ordered.slice(1);
    const baseRadius = Math.max(anchorW, anchorH) / 2 + room + 5;
    const startAngle = random() * Math.PI * 2;
    const cols = Math.max(2, Math.ceil(Math.sqrt(ordered.length)));
    const pitch = Math.max(10, room + 5);

    for (let i = 0; i < rest.length; i++) {
      const part = rest[i];
      const rot = chooseRotation(part, parts, variant, random);
      let x: number;
      let y: number;
      if (variant === 0) {
        const angle = startAngle + (i / Math.max(1, rest.length)) * Math.PI * 2;
        const ring = baseRadius + (i >= 6 ? 12 : 0);
        x = Math.cos(angle) * ring;
        y = Math.sin(angle) * ring;
      } else if (variant === 1) {
        const slot = i + 1;
        const col = slot % cols;
        const row = Math.floor(slot / cols);
        x = (col - (cols - 1) / 2) * pitch;
        y = row * pitch;
      } else {
        const angle = startAngle + i * 2.39996; // golden angle spread for a distinct layout
        const radius = baseRadius + Math.sqrt(i + 1) * (room * 0.55);
        x = Math.cos(angle) * radius;
        y = Math.sin(angle) * radius;
      }
      placed.set(part.id, { ...part, pos: [snapHalfPitch(x), snapHalfPitch(y), 0], rot });
    }
  }

  const localSpec: Spec = {
    ...spec,
    parts: group.map(part => placed.get(part.id)!),
    nets: [],
  };
  const spreadOrder = variant === 2 ? [...ordered].reverse().map(p => p.id) : ordered.map(p => p.id);
  const spread = spreadWithOrder(localSpec, parts, room, spreadOrder);

  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const part of spread.parts) {
    const meta = parts[part.type];
    const box = meta
      ? placedBox3(part.pos, (part.rot ?? [0, 0, 360]) as V3, meta.box)
      : [part.pos[0] - 4, part.pos[0] + 4, part.pos[1] - 4, part.pos[1] + 4, -3, 5];
    x0 = Math.min(x0, box[0]);
    x1 = Math.max(x1, box[1]);
    y0 = Math.min(y0, box[2]);
    y1 = Math.max(y1, box[3]);
  }
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const centered = spread.parts.map(part => ({
    ...part,
    pos: [snapHalfPitch(part.pos[0] - cx), snapHalfPitch(part.pos[1] - cy), 0] as V3,
  }));
  return {
    parts: centered,
    box: [x0 - cx, x1 - cx, y0 - cy, y1 - cy],
  };
}

/**
 * Builds one deterministic starting layout for a generated Spec.
 * Parts of each block stay near each other; different seeds vary room, rotations, and spreadApart order.
 */
export function buildSeededLayout(spec: Spec, parts: Parts, seed: number): Spec {
  const random = seededRandom(seed);
  const variant = Math.abs(seed - 1) % 3;
  const batch = Math.floor(Math.max(0, seed - 1) / 3);
  const baseRooms = [5, 8, 11];
  const room = baseRooms[variant] + (batch % 3) * 2;

  const { supplyParts, groups } = groupByBlock(spec);
  const laidBlocks = groups.map((group, idx) =>
    layoutBlockLocally(group, spec, parts, seed + idx * 7, room, random),
  );

  // Place block clusters next to each other with clear room between blocks.
  const blockGap = room + 8;
  const horizontal = variant !== 1;
  const positioned = new Map<string, SpecPart>();
  let cursor = 0;
  let allX0 = Infinity, allX1 = -Infinity, allY0 = Infinity, allY1 = -Infinity;

  for (const block of laidBlocks) {
    const width = block.box[1] - block.box[0];
    const height = block.box[3] - block.box[2];
    const shiftX = horizontal ? cursor - block.box[0] : 0;
    const shiftY = horizontal ? 0 : cursor - block.box[2];
    for (const part of block.parts) {
      const next: SpecPart = {
        ...part,
        pos: [snapHalfPitch(part.pos[0] + shiftX), snapHalfPitch(part.pos[1] + shiftY), 0],
      };
      positioned.set(part.id, next);
    }
    allX0 = Math.min(allX0, block.box[0] + shiftX);
    allX1 = Math.max(allX1, block.box[1] + shiftX);
    allY0 = Math.min(allY0, block.box[2] + shiftY);
    allY1 = Math.max(allY1, block.box[3] + shiftY);
    cursor += (horizontal ? width : height) + blockGap;
  }

  if (supplyParts.length > 0) {
    const side = (seed - 1) % 4;
    const edgeGap = room + 5;
    const alongX = side === 1 || side === 3;
    const sizes = supplyParts.map(sp => {
      const rot = chooseRotation(sp, parts, variant, random);
      return { sp, rot, size: partSize(sp, rot, parts) };
    });
    const splitAt = Math.ceil(sizes.length / 2);
    const rows = sizes.length >= 4 ? [sizes.slice(0, splitAt), sizes.slice(splitAt).reverse()] : [sizes];
    const supplyGap = sizes.length >= 4 ? Math.max(4, room - 2) : room + 3;
    let rowDepthOffset = 0;
    for (const rowItems of rows) {
      const totalSpan = rowItems.reduce((sum, item) => sum + (alongX ? item.size[0] : item.size[1]), 0) + (rowItems.length - 1) * supplyGap;
      const maxDepth = Math.max(...rowItems.map(item => (alongX ? item.size[1] : item.size[0])));
      let offset = -totalSpan / 2;
      for (const { sp, rot, size: [pw, ph] } of rowItems) {
        const step = alongX ? pw : ph;
        const mid = offset + step / 2;
        offset += step + supplyGap;
        const depthOut = edgeGap + rowDepthOffset + maxDepth / 2;
        const px = side === 0 ? allX0 - depthOut : side === 2 ? allX1 + depthOut : (allX0 + allX1) / 2 + mid;
        const py = side === 1 ? allY0 - depthOut : side === 3 ? allY1 + depthOut : (allY0 + allY1) / 2 + mid;
        const meta = parts[sp.type];
        const lowZ = sizes.length >= 4
          ? (sp.type.startsWith('kc-ptc-') ? -9.2 : meta && meta.box[4] > -4 && sp.type.includes('fuse') ? -8.2 : 0)
          : 0;
        positioned.set(sp.id, {
          ...sp,
          pos: [snapHalfPitch(px), snapHalfPitch(py), lowZ],
          rot,
        });
      }
      rowDepthOffset += maxDepth + supplyGap;
    }
  }

  // Re-centre the whole layout around (0, 0) and run a final seeded spreadApart pass.
  const allParts = spec.parts.map(part => positioned.get(part.id) ?? { ...part, pos: [0, 0, 0] as V3, rot: [0, 0, 360] as V3 });
  const midX = allParts.reduce((sum, part) => sum + part.pos[0], 0) / Math.max(1, allParts.length);
  const midY = allParts.reduce((sum, part) => sum + part.pos[1], 0) / Math.max(1, allParts.length);
  const centeredSpec: Spec = {
    ...structuredClone(spec),
    config: { ...spec.config, placed: true },
    parts: allParts.map(part => ({
      ...part,
      pos: [snapHalfPitch(part.pos[0] - midX), snapHalfPitch(part.pos[1] - midY), part.pos[2]] as V3,
    })),
  };

  const spreadOrder = centeredSpec.parts.map(part => part.id);
  for (let i = spreadOrder.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [spreadOrder[i], spreadOrder[j]] = [spreadOrder[j], spreadOrder[i]];
  }
  const finalSpread = spreadWithOrder(centeredSpec, parts, room, spreadOrder);
  const snapped: Spec = {
    ...finalSpread,
    parts: finalSpread.parts.map(part => ({
      ...part,
      pos: [snapHalfPitch(part.pos[0]), snapHalfPitch(part.pos[1]), part.pos[2]] as V3,
    })),
  };
  // Never let grid snapping push two bodies back into overlap; separating bodies costs no routing.
  return hasBodyOverlap(snapped, parts, 0.2) ? spreadApart(snapped, parts, Math.max(room, 2.0)) : snapped;
}

/** Measures wire length (mm) and pre-rounded bend count; smaller score is calmer. */
export function measureCalmness(built: Built): { wireLengthMm: number; bends: number; calmness: number } {
  const preRound = getPreRoundPaths(built);
  const allPaths: V3[][] = [];
  if (preRound) {
    for (const paths of preRound.values()) allPaths.push(...paths);
  } else {
    for (const net of built.nets) allPaths.push(...net.paths);
  }
  for (const support of built.supports) allPaths.push(...support.paths);

  let wireLengthMm = 0;
  let bends = 0;
  for (const path of allPaths) {
    let prevDir: V3 | undefined;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
      const length = Math.hypot(dx, dy, dz);
      if (length < 0.05) continue;
      wireLengthMm += length;
      const dir: V3 = [dx / length, dy / length, dz / length];
      if (prevDir) {
        const dot = prevDir[0] * dir[0] + prevDir[1] * dir[1] + prevDir[2] * dir[2];
        if (dot < BEND_ANGLE_COS) bends++;
      }
      prevDir = dir;
    }
  }
  const roundedLength = Math.round(wireLengthMm * 10) / 10;
  return {
    wireLengthMm: roundedLength,
    bends,
    calmness: Math.round((roundedLength + bends * BEND_WEIGHT_MM) * 10) / 10,
  };
}

export const DEFAULT_SEED_MAX_TRIES = 36;

export function layoutSingleSeed(
  spec: Spec,
  parts: Parts,
  meshes: Record<string, PartMesh> | undefined,
  seed: number,
  budgetMs = DEFAULT_SEED_BUDGET_MS,
  style?: RouterStyle,
  maxTries?: number,
): LayoutCandidate {
  const rawStart = spec.kinetic && spec.config?.placed ? structuredClone(spec) : buildSeededLayout(spec, parts, seed);
  const startBase = !rawStart.kinetic && hasBodyOverlap(rawStart, parts, 0.2)
    ? spreadApart(rawStart, parts, 2.5)
    : rawStart;
  const startSpec: Spec = style
    ? { ...startBase, config: { ...startBase.config, style } }
    : startBase;
  let finalSpec = startSpec;
  const deferLargeStrength = startSpec.parts.length >= 25;
  let built = build(startSpec, parts, {
    meshes,
    mode: 'full',
    arrange: false,
    ...(style ? { style } : {}),
    ...(deferLargeStrength ? { skipStrengthen: true } : {}),
  });
  let dangerMessages = dangers(startSpec, built);
  if (built.faults.length > 0 || dangerMessages.length > 0) {
    const budgetTries = Math.max(8, Math.min(DEFAULT_SEED_MAX_TRIES, Math.round(budgetMs / 75)));
    const workLimit = maxTries ?? (
      spec.parts.length >= 25 ? 4 : spec.parts.length >= 14 ? Math.min(14, budgetTries) : budgetTries
    );
    const search = searchFix(startSpec, parts, meshes, budgetMs, workLimit);
    let step = search.next();
    while (!step.done) step = search.next();
    if (step.value.spec !== startSpec) {
      finalSpec = step.value.spec;
      built = build(finalSpec, parts, { meshes, mode: 'full', arrange: false, ...(style ? { style } : {}) });
      dangerMessages = dangers(finalSpec, built);
    }
  } else if (deferLargeStrength) {
    built = build(finalSpec, parts, { meshes, mode: 'full', arrange: false, ...(style ? { style } : {}) });
    dangerMessages = dangers(finalSpec, built);
  }
  const press = strength(finalSpec, parts, built);
  const weakMessages = weakParts(finalSpec, parts, built);
  const weakControls = press.filter(p => p.control && (!p.held || p.limit < p.force)).length;
  const metrics = measureCalmness(built);
  return {
    seed,
    spec: finalSpec,
    built,
    dangerMessages,
    weakMessages,
    faults: built.faults.length,
    dangers: dangerMessages.length,
    weak: weakMessages.length,
    weakControls,
    ...metrics,
  };
}

function compareCandidates(a: LayoutCandidate, b: LayoutCandidate): number {
  if (a.dangers !== b.dangers) return a.dangers - b.dangers;
  if (a.faults !== b.faults) return a.faults - b.faults;
  if (a.weakControls !== b.weakControls) return a.weakControls - b.weakControls;
  if (a.weak !== b.weak) return a.weak - b.weak;
  if (a.calmness !== b.calmness) return a.calmness - b.calmness;
  return a.seed - b.seed;
}

/**
 * Runs `count` (default 3) seeded layouts through searchFix, returning only 0-fault 0-danger 0-weak
 * results in `clean` (calmest first), plus the overall `best` fallback if none is clean.
 */
export function layoutBatch(
  spec: Spec,
  parts: Parts,
  meshes: Record<string, PartMesh> | undefined,
  options: {
    baseSeed?: number;
    count?: number;
    budgetMs?: number;
    style?: RouterStyle;
    earlyStop?: boolean;
    /** With this, after the first batch a batch that found nothing clean keeps trying seeds until a clean one appears or this many ms pass. */
    keepSearchingMs?: number;
    onProgress?: (completed: number, total: number, candidate: LayoutCandidate) => void;
  } = {},
): LayoutBatchResult {
  const baseSeed = options.baseSeed ?? 1;
  const count = options.count ?? LAYOUTS_PER_BATCH;
  const budgetMs = options.budgetMs ?? (spec.parts.length >= 14 ? 1100 : DEFAULT_SEED_BUDGET_MS);
  const tried: LayoutCandidate[] = [];

  // The page offers the cleanest of a batch (and a big circuit stops at the first zero-fault layout).
  // When nothing clean has turned up and the caller allows more time, keep trying seeds, one after
  // another, until a clean layout is found or that time runs out.
  const waitsForClean = options.keepSearchingMs !== undefined;
  // The first batch always runs; the extra search time is counted from the end of that batch.
  let deadline = Infinity;
  for (let i = 0; ; i++) {
    const candidate = layoutSingleSeed(spec, parts, meshes, baseSeed + i, budgetMs, options.style);
    tried.push(candidate);
    options.onProgress?.(i + 1, Math.max(count, i + 1), candidate);
    const zeroFault = candidate.faults === 0 && candidate.dangers === 0;
    const clean = zeroFault && candidate.weak === 0 && candidate.weakControls === 0;
    if (clean && (options.earlyStop || waitsForClean)) break;
    if (i + 1 >= count) {
      // A zero-fault layout of a big circuit is good enough for a test batch.
      if (!waitsForClean && options.earlyStop && zeroFault && spec.parts.length >= 14) break;
      if (!waitsForClean) break;
      if (zeroFault && options.earlyStop && spec.parts.length >= 14) break;
      if (deadline === Infinity) deadline = Date.now() + options.keepSearchingMs!;
      if (Date.now() >= deadline) break;
    }
  }

  const sorted = [...tried].sort(compareCandidates);
  const clean = sorted.filter(
    candidate => candidate.faults === 0 && candidate.dangers === 0 && candidate.weak === 0 && candidate.weakControls === 0,
  );
  return {
    clean,
    best: sorted[0],
    tried,
    nextSeed: baseSeed + count,
  };
}
